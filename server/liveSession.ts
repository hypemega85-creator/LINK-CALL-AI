import {
  EndSensitivity,
  LiveServerMessage,
  Modality,
  StartSensitivity,
  ThinkingLevel,
} from '@google/genai';
import type { WebSocket } from 'ws';
import {
  buildSystemInstruction,
  getLiveAiClient,
  OFFICE_INTERACTION_CUES,
  PERSONA_PRESETS,
  SERVER_CONFIG,
} from './config.ts';
import {
  ENVIRONMENT_MAP,
  sanitizeEnvironmentId,
} from '../src/config/environments.ts';
import {
  ENGLISH_LOCALE,
  isUserGoodbyeIntent,
  stripThoughtPrefix,
} from '../src/utils/englishOnly.ts';
import { SPONTANEOUS_HUMAN_MOMENTS } from '../src/config/elizabethPersona.ts';
import {
  isClarificationUtterance,
  pickNonRepeatingClarification,
} from '../src/utils/clarification.ts';
import { buildRelationshipPromptDirective } from '../src/utils/relationshipEngine.ts';
import type { RelationshipState } from '../src/types/call.ts';

interface ClientStartPayload {
  type: 'start';
  voiceName?: string;
  personaId?: string;
  environmentId?: string;
  autoGreet?: boolean;
  resumeContext?: string;
  memoryContext?: string;
  userMemories?: string[];
  userName?: string;
  relationshipState?: Partial<RelationshipState>;
  resumptionHandle?: string;
}

interface ClientAudioPayload {
  type: 'audio';
  data: string;
}

interface ClientEnvironmentPayload {
  type: 'environment';
  environmentId?: string;
}

interface ClientSilenceCheckPayload {
  type: 'silence_check';
}

interface ClientContextNotePayload {
  type: 'context_note';
  text?: string;
}

interface ClientAmbientNoisePayload {
  type: 'ambient_noise';
  noisy?: boolean;
  level?: number;
}

interface ClientEndPayload {
  type: 'end';
}

type ClientMessage =
  | ClientStartPayload
  | ClientAudioPayload
  | ClientEnvironmentPayload
  | ClientSilenceCheckPayload
  | ClientContextNotePayload
  | ClientAmbientNoisePayload
  | ClientEndPayload;

function sendJson(ws: WebSocket, payload: Record<string, unknown>): void {
  if (ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function sanitizeVoiceName(raw?: unknown): string {
  if (typeof raw !== 'string') return SERVER_CONFIG.defaultVoiceId;
  const trimmed = raw.trim();
  if (!/^[A-Za-z0-9_-]{2,64}$/.test(trimmed)) {
    return SERVER_CONFIG.defaultVoiceId;
  }
  return trimmed;
}

function sanitizePersonaId(raw?: unknown): string {
  if (typeof raw === 'string' && raw in PERSONA_PRESETS) {
    return raw;
  }
  return SERVER_CONFIG.defaultPersonaId;
}

function sanitizeTextBlock(raw?: unknown, maxLen = 1400): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().slice(0, maxLen);
  return trimmed.length > 0 ? trimmed : null;
}

function sanitizeMemoriesList(raw?: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is string => typeof item === 'string')
    .map((s) => s.trim().slice(0, 180))
    .filter((s) => s.length > 0)
    .slice(0, 20);
}

const CALL_PICKUP_CUES = [
  'You are Elizabeth Wilson picking up a casual call. Say one super short, relaxed, slightly imperfect hello in English only (like "Hey—what\'s up?", "Hey, hold on—okay hey!", or "Hey there!").',
  'You are Elizabeth Wilson answering your phone mid-break. Give one quick, natural everyday American hello in 2 to 5 words—zero formality.',
  'You are Elizabeth Wilson picking up casually from your bank desk. Say one brief warm hello in English only with a relaxed smile in your voice.',
];

function pickPickupCue(): string {
  return CALL_PICKUP_CUES[Math.floor(Math.random() * CALL_PICKUP_CUES.length)];
}

function pickNonRepeating(
  pool: readonly string[],
  lastIndex: number
): { cue: string; index: number } {
  if (pool.length <= 1) {
    return { cue: pool[0], index: 0 };
  }
  let idx = Math.floor(Math.random() * pool.length);
  if (idx === lastIndex) {
    idx = (idx + 1) % pool.length;
  }
  return { cue: pool[idx], index: idx };
}

export function attachLiveCallHandler(clientWs: WebSocket): void {
  let liveSession: Awaited<
    ReturnType<ReturnType<typeof getLiveAiClient>['live']['connect']>
  > | null = null;
  let isClosing = false;
  let isStarting = false;
  let isAlive = true;
  let currentEnvId = sanitizeEnvironmentId('none');
  let ambientMomentTimer: ReturnType<typeof setTimeout> | null = null;
  let lastOfficeCueIndex = -1;
  let lastHumanCueIndex = -1;
  let currentUserUtterance = '';
  let farewellEmittedForTurn = false;
  let lastAmbientNoiseSentAt = 0;
  let lastAmbientNoiseState: boolean | null = null;
  let lastSpatialTriggerAt = 0;
  let lastEnvIntroTriggerAt = 0;
  let recentClarifications: string[] = [];
  let currentOutputTurnBuffer = '';
  let lastClarifyVarietyHintAt = 0;

  const stopAmbientMomentScheduler = () => {
    if (ambientMomentTimer) {
      clearTimeout(ambientMomentTimer);
      ambientMomentTimer = null;
    }
  };

  const scheduleNextAmbientMoment = () => {
    stopAmbientMomentScheduler();
    if (isClosing || !liveSession) return;
    // Unpredictable organic spacing (42s to 105s) with occasional silent skips so moments feel natural, never timed
    const delayMs = 42_000 + Math.floor(Math.random() * 63_000);
    ambientMomentTimer = setTimeout(() => {
      ambientMomentTimer = null;
      if (isClosing || !liveSession) return;
      const shouldSkip = Math.random() < 0.22;
      if (!shouldSkip) {
        const useOfficeCue = Math.random() < 0.62;
        let cue: string;
        if (useOfficeCue) {
          const picked = pickNonRepeating(
            OFFICE_INTERACTION_CUES,
            lastOfficeCueIndex
          );
          lastOfficeCueIndex = picked.index;
          cue = picked.cue;
        } else {
          const picked = pickNonRepeating(
            SPONTANEOUS_HUMAN_MOMENTS,
            lastHumanCueIndex
          );
          lastHumanCueIndex = picked.index;
          cue = picked.cue;
        }
        try {
          liveSession.sendClientContent({
            turns: [
              {
                role: 'user',
                parts: [
                  {
                    text: `[Performance direction for your voice only—do NOT read this aloud: ${cue}]`,
                  },
                ],
              },
            ],
            turnComplete: false,
          });
        } catch {
          // Ignore transient send errors
        }
      }
      scheduleNextAmbientMoment();
    }, delayMs);
  };

  const heartbeat = setInterval(() => {
    if (clientWs.readyState !== clientWs.OPEN) {
      clearInterval(heartbeat);
      return;
    }
    if (!isAlive) {
      cleanup();
      clientWs.terminate();
      return;
    }
    isAlive = false;
    try {
      clientWs.ping();
    } catch {
      cleanup();
    }
  }, SERVER_CONFIG.wsHeartbeatIntervalMs);

  clientWs.on('pong', () => {
    isAlive = true;
  });

  const cleanup = () => {
    if (isClosing) return;
    isClosing = true;
    clearInterval(heartbeat);
    stopAmbientMomentScheduler();
    if (liveSession) {
      try {
        liveSession.close();
      } catch {
        // Ignore close errors on already-closed sessions
      }
      liveSession = null;
    }
  };

  const startLiveSession = async (config: ClientStartPayload) => {
    if (isStarting || liveSession || isClosing) return;
    isStarting = true;

    try {
      const liveAi = getLiveAiClient();
      const voiceName = sanitizeVoiceName(config.voiceName);
      const personaId = sanitizePersonaId(config.personaId);
      const environmentId = sanitizeEnvironmentId(config.environmentId);
      currentEnvId = environmentId;
      const resumeContext = sanitizeTextBlock(config.resumeContext, 1200);
      const memoryContext = sanitizeTextBlock(config.memoryContext, 1500);
      const userMemories = sanitizeMemoriesList(config.userMemories);
      const userName = sanitizeTextBlock(config.userName, 40) ?? undefined;
      const resumptionHandle = sanitizeTextBlock(config.resumptionHandle, 512);

      let systemInstruction = buildSystemInstruction(personaId, environmentId);
      const hour = new Date().getHours();
      if (hour >= 21 || hour < 6) {
        systemInstruction +=
          ' Late-hour mood nuance: it is getting late, so let a slightly softer, cozy, relaxed evening warmth slip into your voice when natural.';
      } else if (hour >= 6 && hour < 9) {
        systemInstruction +=
          ' Morning mood nuance: early cozy morning feel—warm, softly waking up, relaxed coffee mood.';
      }
      systemInstruction += ` ${buildRelationshipPromptDirective(config.relationshipState, userName)}`;
      if (userMemories.length > 0) {
        systemInstruction += ` Remembered facts, preferences & emotional memories specific to this caller (reference naturally and tenderly when relevant, including how they felt): ${userMemories.join('; ')}.`;
      }
      if (memoryContext) {
        systemInstruction += ` Emotional & conversation threads from recent calls with this caller (callback naturally when it fits without repeating): ${memoryContext}`;
      }
      if (resumeContext) {
        systemInstruction += ` Immediate context right before a brief signal reconnect (continue seamlessly without mentioning any disconnect): ${resumeContext}`;
      }

      const connectOnce = (
        includeLanguageLocks: boolean,
        includeProactivity = true
      ) =>
        liveAi.live.connect({
          model: SERVER_CONFIG.liveModel,
          config: {
            responseModalities: [Modality.AUDIO],
            temperature: 1.18,
            thinkingConfig: {
              thinkingLevel: ThinkingLevel.MINIMAL,
            },
            ...(includeProactivity
              ? { proactivity: { proactiveAudio: true } }
              : {}),
            realtimeInputConfig: {
              automaticActivityDetection: {
                startOfSpeechSensitivity:
                  StartSensitivity.START_SENSITIVITY_HIGH,
                endOfSpeechSensitivity: EndSensitivity.END_SENSITIVITY_HIGH,
                prefixPaddingMs: 200,
                silenceDurationMs: 620,
              },
            },
            contextWindowCompression: {
              slidingWindow: {},
            },
            ...(resumptionHandle
              ? { sessionResumption: { handle: resumptionHandle } }
              : { sessionResumption: {} }),
            speechConfig: {
              ...(includeLanguageLocks ? { languageCode: ENGLISH_LOCALE } : {}),
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName },
              },
            },
            inputAudioTranscription: includeLanguageLocks
              ? { languageCodes: [ENGLISH_LOCALE] }
              : {},
            outputAudioTranscription: includeLanguageLocks
              ? { languageCodes: [ENGLISH_LOCALE] }
              : {},
            systemInstruction,
          },
          callbacks: {
            onopen: () => {
              sendJson(clientWs, { type: 'ready', voiceName, personaId });
            },
            onmessage: (message: LiveServerMessage) => {
              if (message.sessionResumptionUpdate?.newHandle) {
                sendJson(clientWs, {
                  type: 'resumption_handle',
                  handle: message.sessionResumptionUpdate.newHandle,
                });
              }

              const content = message.serverContent;
              if (!content) return;

              if (content.interrupted) {
                currentUserUtterance = '';
                currentOutputTurnBuffer = '';
                farewellEmittedForTurn = false;
                sendJson(clientWs, { type: 'interrupted' });
              }

              if (content.inputTranscription?.text) {
                const piece = content.inputTranscription.text;
                currentUserUtterance = `${currentUserUtterance} ${piece}`.trim().slice(-240);
                if (!farewellEmittedForTurn && isUserGoodbyeIntent(currentUserUtterance)) {
                  farewellEmittedForTurn = true;
                  sendJson(clientWs, {
                    type: 'farewell_detected',
                    text: currentUserUtterance,
                  });
                }
                const now = Date.now();
                if (
                  now - lastEnvIntroTriggerAt > 20_000 &&
                  /\b(?:introduce|say hi to|say hello to|meet your|let me meet|put .* on|talk to your|speak to your)\b/i.test(
                    currentUserUtterance
                  )
                ) {
                  let role: string | null = null;
                  if (/\b(?:parents|mom and dad|dad and mom|both of them)\b/i.test(currentUserUtterance)) {
                    role = 'parents';
                  } else if (/\b(?:dad|father)\b/i.test(currentUserUtterance)) {
                    role = 'father';
                  } else if (/\b(?:mom|mother)\b/i.test(currentUserUtterance)) {
                    role = 'mother';
                  } else if (/\b(?:colleague|coworker|marcus|sarah)\b/i.test(currentUserUtterance)) {
                    role = 'colleague';
                  } else if (/\b(?:priya|girlfriend|female friend|sister|hannah)\b/i.test(currentUserUtterance)) {
                    role = 'female_friend';
                  } else if (/\b(?:jake|sam|guy friend|male friend|buddy)\b/i.test(currentUserUtterance)) {
                    role = 'male_friend';
                  } else if (/\bfriend\b/i.test(currentUserUtterance)) {
                    role = 'male_friend';
                  }
                  if (role) {
                    lastEnvIntroTriggerAt = now;
                    sendJson(clientWs, {
                      type: 'trigger_env_scene',
                      triggerMode: 'introduce',
                      requestedRole: role,
                    });
                  }
                }
                sendJson(clientWs, {
                  type: 'input_transcript',
                  text: piece,
                });
              }

              if (content.outputTranscription?.text) {
                const cleanOut = stripThoughtPrefix(content.outputTranscription.text);
                if (cleanOut) {
                  currentOutputTurnBuffer = `${currentOutputTurnBuffer} ${cleanOut}`
                    .trim()
                    .slice(-240);
                  if (
                    Date.now() - lastSpatialTriggerAt > 18_000 &&
                    /(?:grabbing my|reaching for|stepped away|across the desk|one sec—just|—oh hey|—yeah,?\s*he's in|checking over here)/i.test(
                      cleanOut
                    )
                  ) {
                    lastSpatialTriggerAt = Date.now();
                    sendJson(clientWs, {
                      type: 'spatial_perspective',
                      mode: 'distant',
                      durationMs: 3600,
                    });
                  }
                  if (
                    Date.now() - lastEnvIntroTriggerAt > 25_000 &&
                    /(?:come say (?:hi|hello)|say hi (?:to|real quick)|put my (?:mom|dad|mother|father|friend|coworker)|this is my (?:mom|dad|friend|coworker|colleague)|meet (?:marcus|sarah|priya|jake|chloe|sam))/i.test(
                      currentOutputTurnBuffer
                    )
                  ) {
                    const role = /\b(?:mom|mother)\b/i.test(currentOutputTurnBuffer)
                      ? /\b(?:dad|father)\b/i.test(currentOutputTurnBuffer)
                        ? 'parents'
                        : 'mother'
                      : /\b(?:dad|father)\b/i.test(currentOutputTurnBuffer)
                        ? 'father'
                        : /\b(?:marcus|sarah|coworker|colleague)\b/i.test(currentOutputTurnBuffer)
                          ? 'colleague'
                          : /\b(?:jake|sam)\b/i.test(currentOutputTurnBuffer)
                            ? 'male_friend'
                            : 'female_friend';
                    lastEnvIntroTriggerAt = Date.now();
                    sendJson(clientWs, {
                      type: 'trigger_env_scene',
                      triggerMode: 'introduce',
                      requestedRole: role,
                    });
                  }
                  sendJson(clientWs, {
                    type: 'output_transcript',
                    text: cleanOut,
                  });
                }
              }

              for (const part of content.modelTurn?.parts ?? []) {
                if (part.inlineData?.data) {
                  sendJson(clientWs, {
                    type: 'audio',
                    data: part.inlineData.data,
                  });
                }
              }

              if (content.turnComplete) {
                const finishedOut = currentOutputTurnBuffer.trim();
                currentOutputTurnBuffer = '';
                if (finishedOut && isClarificationUtterance(finishedOut)) {
                  recentClarifications = [...recentClarifications.slice(-5), finishedOut];
                  const now = Date.now();
                  if (liveSession && now - lastClarifyVarietyHintAt > 3500) {
                    lastClarifyVarietyHintAt = now;
                    const altAudio = pickNonRepeatingClarification(
                      'audio_missed',
                      recentClarifications,
                      recentClarifications.length
                    );
                    const altMeaning = pickNonRepeatingClarification(
                      'meaning_unclear',
                      recentClarifications,
                      recentClarifications.length
                    );
                    try {
                      liveSession.sendClientContent({
                        turns: [
                          {
                            role: 'user',
                            parts: [
                              {
                                text: `[Conversation note: You just said "${finishedOut}". Never repeat recent clarification phrases (${recentClarifications.slice(-3).join(' / ')}). If you miss audio or don't understand later, vary naturally—like "${altAudio}" or "${altMeaning}".]`,
                              },
                            ],
                          },
                        ],
                        turnComplete: false,
                      });
                    } catch {
                      // Ignore transient send error
                    }
                  }
                }
                currentUserUtterance = '';
                farewellEmittedForTurn = false;
                sendJson(clientWs, { type: 'turn_complete' });
              }
            },
            onerror: (err: unknown) => {
              const msg =
                err instanceof Error
                  ? err.message
                  : 'Live voice connection encountered an error.';
              sendJson(clientWs, { type: 'error', message: msg });
            },
            onclose: (event?: { reason?: string; code?: number }) => {
              if (!isClosing) {
                sendJson(clientWs, {
                  type: 'closed',
                  reason: event?.reason || 'Voice session ended',
                });
                cleanup();
                if (clientWs.readyState === clientWs.OPEN) {
                  clientWs.close(1012, 'Upstream session closed');
                }
              }
            },
          },
        });

      let session;
      try {
        session = await connectOnce(true, true);
      } catch (firstErr) {
        const msg = firstErr instanceof Error ? firstErr.message : '';
        const isTransient = !/API_KEY|PERMISSION_DENIED|403|401|not configured/i.test(
          msg
        );
        if (!isTransient || isClosing) throw firstErr;
        const rejectLangField = /language.?code|unknown name|invalid.*transcription|invalid.*speech/i.test(
          msg
        );
        const rejectProactivity = /proactiv/i.test(msg);
        await new Promise((r) => setTimeout(r, 350));
        if (isClosing) return;
        session = await connectOnce(!rejectLangField, !rejectProactivity);
      }

      if (isClosing) {
        session.close();
        return;
      }

      liveSession = session;

      scheduleNextAmbientMoment();

      if (!resumeContext && !resumptionHandle && config.autoGreet !== false) {
        session.sendRealtimeInput({
          text: pickPickupCue(),
        });
      }
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : 'Unable to establish real-time voice session. Verify GEMINI_API_KEY in Settings > Secrets.';
      const fatal =
        /API_KEY|PERMISSION_DENIED|403|401|not configured/i.test(message);
      sendJson(clientWs, { type: 'error', message, fatal });
      cleanup();
      if (clientWs.readyState === clientWs.OPEN) {
        clientWs.close(fatal ? 4001 : 1011, 'Live connection failed');
      }
    } finally {
      isStarting = false;
    }
  };

  clientWs.on('message', (rawData) => {
    isAlive = true;
    if (isClosing) return;

    let parsed: ClientMessage;
    try {
      parsed = JSON.parse(rawData.toString()) as ClientMessage;
    } catch {
      return;
    }

    if (!parsed || typeof parsed.type !== 'string') return;

    if (parsed.type === 'start') {
      void startLiveSession(parsed);
      return;
    }

    if (parsed.type === 'audio') {
      if (
        liveSession &&
        typeof parsed.data === 'string' &&
        parsed.data.length > 0 &&
        parsed.data.length <= SERVER_CONFIG.maxAudioChunkBase64Bytes
      ) {
        try {
          liveSession.sendRealtimeInput({
            audio: {
              data: parsed.data,
              mimeType: 'audio/pcm;rate=16000',
            },
          });
        } catch {
          // Session may be closing
        }
      }
      return;
    }

    if (parsed.type === 'environment') {
      const nextEnvId = sanitizeEnvironmentId(parsed.environmentId);
      currentEnvId = nextEnvId;
      if (liveSession) {
        scheduleNextAmbientMoment();
      }
      if (liveSession) {
        const preset = ENVIRONMENT_MAP[nextEnvId];
        const toneCue = `[Environment update: ${preset.onlineToneInstruction} Colleagues around the bank office are chatting softly in the background while phones ring and people walk past. Stay focused on the caller as clear foreground speaker, but react briefly and naturally if a nearby colleague speaks to you or interrupts—zero robotic announcements.]`;
        try {
          liveSession.sendClientContent({
            turns: [{ role: 'user', parts: [{ text: toneCue }] }],
            turnComplete: false,
          });
        } catch {
          // Ignore transient send error
        }
      }
      return;
    }

    if (parsed.type === 'silence_check') {
      if (liveSession) {
        const checkInCues = [
          'Hello, are you still there?',
          'Hello, are you still there?',
          'Hey, are you still there?',
        ];
        const phrase =
          checkInCues[Math.floor(Math.random() * checkInCues.length)];
        try {
          liveSession.sendRealtimeInput({
            text: `[The caller has been quiet for several seconds. Say "${phrase}" casually and warmly, and stop right there.]`,
          });
        } catch {
          // Ignore transient send error
        }
      }
      return;
    }

    if (parsed.type === 'context_note') {
      if (liveSession && typeof parsed.text === 'string' && parsed.text.trim()) {
        try {
          liveSession.sendClientContent({
            turns: [
              {
                role: 'user',
                parts: [{ text: `[${parsed.text.trim().slice(0, 420)}]` }],
              },
            ],
            turnComplete: false,
          });
        } catch {
          // Ignore transient send error
        }
      }
      return;
    }

    if (parsed.type === 'ambient_noise') {
      const noisy = Boolean(parsed.noisy);
      const now = Date.now();
      if (
        liveSession &&
        (lastAmbientNoiseState !== noisy || now - lastAmbientNoiseSentAt >= 45_000) &&
        now - lastAmbientNoiseSentAt >= 12_000
      ) {
        lastAmbientNoiseState = noisy;
        lastAmbientNoiseSentAt = now;
        const note = noisy
          ? '[Audio context: The caller\'s background sounds noticeably noisy/busy right now. Speak a tiny bit clearer or occasionally mention/check in naturally if they can hear you okay.]'
          : '[Audio context: The caller\'s background just settled down and sounds quiet again. Relax back into your easy close-up conversational tone.]';
        try {
          liveSession.sendClientContent({
            turns: [{ role: 'user', parts: [{ text: note }] }],
            turnComplete: false,
          });
        } catch {
          // Ignore transient send error
        }
      }
      return;
    }

    if (parsed.type === 'end') {
      cleanup();
      if (clientWs.readyState === clientWs.OPEN) {
        clientWs.close(1000, 'Call ended by user');
      }
    }
  });

  clientWs.on('close', cleanup);
  clientWs.on('error', cleanup);
}

export async function generateVoicePreview(
  rawVoiceName?: unknown,
  rawPersonaId?: unknown,
  rawEnvironmentId?: unknown
): Promise<{ audio: string; mimeType: string; voiceName: string }> {
  const liveAi = getLiveAiClient();
  const voiceName = sanitizeVoiceName(rawVoiceName);
  const personaId = sanitizePersonaId(rawPersonaId);
  const environmentId = sanitizeEnvironmentId(rawEnvironmentId);

  const chunks: Buffer[] = [];
  let finished = false;
  let sessionRef: Awaited<ReturnType<typeof liveAi.live.connect>> | null = null;

  return await new Promise((resolve, reject) => {
    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    const finishSuccess = () => {
      if (finished) return;
      finished = true;
      if (timeoutId) clearTimeout(timeoutId);
      try {
        sessionRef?.close();
      } catch {
        // ignore
      }
      if (chunks.length === 0) {
        reject(new Error('Voice preview returned no audio.'));
        return;
      }
      resolve({
        audio: Buffer.concat(chunks).toString('base64'),
        mimeType: 'audio/pcm;rate=24000',
        voiceName,
      });
    };

    const finishError = (err: unknown) => {
      if (finished) return;
      finished = true;
      if (timeoutId) clearTimeout(timeoutId);
      try {
        sessionRef?.close();
      } catch {
        // ignore
      }
      reject(err instanceof Error ? err : new Error('Voice preview failed.'));
    };

    timeoutId = setTimeout(() => {
      if (chunks.length > 0) {
        finishSuccess();
      } else {
        finishError(new Error('Voice preview timed out.'));
      }
    }, 10_000);

    const connectPreview = (includeLanguageLocks: boolean) =>
      liveAi.live.connect({
        model: SERVER_CONFIG.liveModel,
        config: {
          responseModalities: [Modality.AUDIO],
          temperature: 1.18,
          thinkingConfig: {
            thinkingLevel: ThinkingLevel.MINIMAL,
          },
          speechConfig: {
            ...(includeLanguageLocks ? { languageCode: ENGLISH_LOCALE } : {}),
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName },
            },
          },
          systemInstruction: buildSystemInstruction(personaId, environmentId),
        },
        callbacks: {
          onmessage: (message: LiveServerMessage) => {
            const content = message.serverContent;
            if (!content) return;
            for (const part of content.modelTurn?.parts ?? []) {
              if (part.inlineData?.data) {
                chunks.push(Buffer.from(part.inlineData.data, 'base64'));
              }
            }
            if (content.turnComplete) {
              finishSuccess();
            }
          },
          onerror: (err: unknown) => {
            finishError(err);
          },
          onclose: (event?: { reason?: string; code?: number }) => {
            if (!finished) {
              if (chunks.length > 0) {
                finishSuccess();
              } else {
                const detail = event?.reason
                  ? `Voice preview connection closed: ${event.reason}`
                  : 'Voice preview connection closed.';
                finishError(new Error(detail));
              }
            }
          },
        },
      });

    (async () => {
      try {
        try {
          sessionRef = await connectPreview(true);
        } catch (firstErr) {
          const msg = firstErr instanceof Error ? firstErr.message : '';
          const isTransient = !/API_KEY|PERMISSION_DENIED|403|401|not configured/i.test(
            msg
          );
          if (!isTransient || finished) throw firstErr;
          const rejectLangField = /language.?code|unknown name|invalid.*speech/i.test(
            msg
          );
          await new Promise((r) => setTimeout(r, 350));
          if (finished) return;
          sessionRef = await connectPreview(!rejectLangField);
        }

        if (finished) {
          sessionRef.close();
          return;
        }

        sessionRef.sendRealtimeInput({
          text: "Say one quick, super casual, smiling greeting in everyday American English only as Elizabeth Wilson—like you're just picking up the phone on a break. Keep it under 12 words.",
        });
      } catch (err) {
        finishError(err);
      }
    })();
  });
}
