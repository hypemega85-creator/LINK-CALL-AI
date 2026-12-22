import crypto from 'crypto';
import {
  EndSensitivity,
  LiveServerMessage,
  Modality,
  StartSensitivity,
  ThinkingLevel,
} from '@google/genai';
import type { WebSocket } from 'ws';
import {
  ELIZABETH_IDENTITY_CORE,
  getLiveAiClient,
  getStandardAiClient,
  SERVER_CONFIG,
} from './config.ts';
import { assistantStore } from './assistantStore.ts';
import {
  ENGLISH_LOCALE,
  ENGLISH_ONLY_SYSTEM_RULE,
  stripThoughtPrefix,
} from '../src/utils/englishOnly.ts';
import type {
  ActiveAssistantCall,
  AssistantCallMode,
  AssistantCallRecord,
  AssistantTranscriptEntry,
} from '../src/types/assistant.ts';

type LiveSessionHandle = Awaited<
  ReturnType<ReturnType<typeof getLiveAiClient>['live']['connect']>
>;

interface InternalActiveCall {
  id: string;
  lineId: string;
  callerName: string;
  callerNumber: string;
  mode: AssistantCallMode;
  startedAt: number;
  answeredAt: number | null;
  takenOverAt: number | null;
  isTrustedCaller: boolean;
  autoAnswerAt: number | null;
  ownerMicMuted: boolean;
  isCompanionBridge: boolean;
  connectImmediately: boolean;
  transcript: AssistantTranscriptEntry[];
  callerWs: WebSocket | null;
  aiSession: LiveSessionHandle | null;
  autoAnswerTimer: ReturnType<typeof setTimeout> | null;
  ringTimeoutTimer: ReturnType<typeof setTimeout> | null;
  finalized: boolean;
}

const MAX_CALLER_WAIT_MS = 90_000;

function sendJson(ws: WebSocket | null, payload: Record<string, unknown>): void {
  if (ws && ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function resample16kBase64To24kBase64(base6416k: string): string {
  const inputBuf = Buffer.from(base6416k, 'base64');
  const inSamples = Math.floor(inputBuf.length / 2);
  if (inSamples === 0) return '';
  if (inSamples === 1) {
    const sample = inputBuf.readInt16LE(0);
    const out = Buffer.allocUnsafe(4);
    out.writeInt16LE(sample, 0);
    out.writeInt16LE(sample, 2);
    return out.toString('base64');
  }

  const ratio = 16000 / 24000; // 2/3
  const outSamples = Math.max(1, Math.floor((inSamples - 1) / ratio) + 1);
  const outBuf = Buffer.allocUnsafe(outSamples * 2);

  for (let i = 0; i < outSamples; i++) {
    const srcPos = i * ratio;
    const idx0 = Math.min(inSamples - 1, Math.floor(srcPos));
    const idx1 = Math.min(inSamples - 1, idx0 + 1);
    const frac = srcPos - idx0;
    const s0 = inputBuf.readInt16LE(idx0 * 2);
    const s1 = inputBuf.readInt16LE(idx1 * 2);
    const interp = Math.max(
      -32768,
      Math.min(32767, Math.round(s0 + (s1 - s0) * frac))
    );
    outBuf.writeInt16LE(interp, i * 2);
  }

  return outBuf.toString('base64');
}

function sanitizeLabel(raw: unknown, fallback: string, maxLen = 48): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.replace(/[\r\n\t]+/g, ' ').trim().slice(0, maxLen);
  return cleaned.length > 0 ? cleaned : fallback;
}

class CallAssistantManager {
  private ownerSockets = new Set<WebSocket>();
  private activeCall: InternalActiveCall | null = null;

  private serializeActiveCall(
    call: InternalActiveCall | null
  ): ActiveAssistantCall | null {
    if (!call) return null;
    return {
      id: call.id,
      lineId: call.lineId,
      callerName: call.callerName,
      callerNumber: call.callerNumber,
      mode: call.mode,
      startedAt: call.startedAt,
      answeredAt: call.answeredAt,
      takenOverAt: call.takenOverAt,
      isTrustedCaller: call.isTrustedCaller,
      autoAnswerAt: call.autoAnswerAt,
      ownerMicMuted: call.ownerMicMuted,
      transcript: [...call.transcript],
    };
  }

  getActiveCallSnapshot(): ActiveAssistantCall | null {
    return this.serializeActiveCall(this.activeCall);
  }

  private broadcastToOwners(payload: Record<string, unknown>): void {
    const serialized = JSON.stringify(payload);
    for (const ws of this.ownerSockets) {
      if (ws.readyState === ws.OPEN) {
        ws.send(serialized);
      }
    }
  }

  private appendTranscript(
    call: InternalActiveCall,
    speaker: 'caller' | 'elizabeth' | 'user',
    text: string
  ): AssistantTranscriptEntry | null {
    const clean = text.trim();
    if (!clean) return null;

    const last = call.transcript[call.transcript.length - 1];
    const now = Date.now();
    if (last && last.speaker === speaker && now - last.timestamp < 7000) {
      const separator =
        last.text.endsWith('-') || /^[.,!?;:]/.test(clean) ? '' : ' ';
      last.text = `${last.text}${separator}${clean}`;
      last.timestamp = now;
      return last;
    }

    const entry: AssistantTranscriptEntry = {
      id: `${now}-${crypto.randomBytes(3).toString('hex')}`,
      speaker,
      text: clean,
      timestamp: now,
    };
    call.transcript.push(entry);
    return entry;
  }

  private buildAssistantInstruction(): string {
    const settings = assistantStore.getSettings();
    const ownerName = settings.ownerName || 'the user';
    const greetingGuidance =
      settings.greetingStyle === 'concise'
        ? `When picking up, give a quick crisp greeting: let them know ${ownerName} can't grab the phone right now, say you're Elizabeth, and ask who's calling.`
        : settings.greetingStyle === 'screening'
          ? `When picking up, screen politely and clearly: tell them you're Elizabeth answering for ${ownerName}, and ask for their name and what they're calling about.`
          : `When picking up, sound warm and natural: say hey, they reached ${ownerName}'s phone and this is Elizabeth helping with calls right now, then casually ask who's calling and what's up.`;

    return [
      ENGLISH_ONLY_SYSTEM_RULE,
      ELIZABETH_IDENTITY_CORE,
      `RIGHT NOW ROLE: You are answering an incoming phone call as ${ownerName}'s personal live call assistant.`,
      greetingGuidance,
      `RULES FOR CALL SCREENING: (1) Always speak in your real, warm, relaxed American female voice ("Elizabeth Wilson"). Never sound automated, scripted, or like customer support. Never claim to be a bot or AI. (2) Keep responses short and phone-natural—usually 1 or 2 brief sentences, under 6 seconds. (3) Find out who is calling and why they're calling so ${ownerName} can see it live and decide whether to take over. (4) If the caller asks for ${ownerName}, let them know ${ownerName} can see the call right now and might hop on in a second, or you can pass along a message. (5) Never reveal private personal data, passwords, addresses, or internal details. (6) If they want to leave a message, confirm what you'll pass along briefly and warmly.`,
    ].join(' ');
  }

  private clearCallTimers(call: InternalActiveCall): void {
    if (call.autoAnswerTimer) {
      clearTimeout(call.autoAnswerTimer);
      call.autoAnswerTimer = null;
    }
    if (call.ringTimeoutTimer) {
      clearTimeout(call.ringTimeoutTimer);
      call.ringTimeoutTimer = null;
    }
  }

  private buildFallbackSummary(
    call: InternalActiveCall,
    finalMode: AssistantCallMode
  ): string {
    if (finalMode === 'declined') {
      return `Declined call from ${call.callerName}.`;
    }
    if (finalMode === 'missed') {
      return `Missed call from ${call.callerName}.`;
    }
    const callerLines = call.transcript.filter((t) => t.speaker === 'caller');
    if (callerLines.length > 0) {
      const firstLine = callerLines[0].text.slice(0, 95);
      return call.takenOverAt
        ? `${call.callerName}: "${firstLine}" (User took over)`
        : `${call.callerName}: "${firstLine}"`;
    }
    if (call.takenOverAt && !call.answeredAt) {
      return `Live call with ${call.callerName}.`;
    }
    if (call.takenOverAt) {
      return `Elizabeth answered ${call.callerName}, then handed off to you.`;
    }
    return `Elizabeth spoke with ${call.callerName}.`;
  }

  private async summarizeCall(
    call: InternalActiveCall,
    finalMode: AssistantCallMode
  ): Promise<string | null> {
    if (
      finalMode === 'declined' ||
      finalMode === 'missed' ||
      call.transcript.length === 0
    ) {
      return null;
    }

    const lines = call.transcript
      .slice(-18)
      .map(
        (t) =>
          `${t.speaker === 'elizabeth' ? 'Elizabeth' : t.speaker === 'user' ? 'User' : call.callerName}: ${t.text}`
      )
      .join('\n');

    try {
      const ai = getStandardAiClient();
      const interaction = await Promise.race([
        ai.interactions.create({
          model: SERVER_CONFIG.memoryModel,
          input: `Summarize this phone call in one crisp, clear English sentence (under 24 words) highlighting who called, what they wanted, and whether a message/takeover happened:\n\n${lines}`,
          store: false,
        }),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 2200)),
      ]);
      const text = interaction?.output_text?.trim();
      return text ? text.slice(0, 180) : null;
    } catch {
      return null;
    }
  }

  private async finalizeCall(
    call: InternalActiveCall,
    finalMode: 'ended' | 'declined' | 'missed',
    reason: string
  ): Promise<void> {
    if (call.finalized) return;
    call.finalized = true;
    call.mode = finalMode;
    this.clearCallTimers(call);

    if (call.aiSession) {
      try {
        call.aiSession.close();
      } catch {
        // ignore
      }
      call.aiSession = null;
    }

    if (this.activeCall?.id === call.id) {
      this.activeCall = null;
    }

    sendJson(call.callerWs, {
      type: 'call_ended',
      callId: call.id,
      mode: finalMode,
      reason,
    });

    const endedAt = Date.now();
    const durationAnchor = call.answeredAt ?? call.takenOverAt;
    const durationSec =
      durationAnchor !== null
        ? Math.max(1, Math.round((endedAt - durationAnchor) / 1000))
        : 0;

    let handledBy: AssistantCallRecord['handledBy'] = 'missed';
    if (finalMode === 'declined') {
      handledBy = 'declined';
    } else if (call.answeredAt && call.takenOverAt) {
      handledBy = call.answeredAt < call.takenOverAt ? 'mixed' : 'user';
    } else if (call.takenOverAt) {
      handledBy = 'user';
    } else if (call.answeredAt) {
      handledBy = 'elizabeth';
    }

    const record: AssistantCallRecord = {
      id: call.id,
      callerName: call.callerName,
      callerNumber: call.callerNumber,
      mode: finalMode,
      startedAt: call.startedAt,
      answeredAt: call.answeredAt,
      takenOverAt: call.takenOverAt,
      endedAt,
      durationSec,
      handledBy,
      summary: this.buildFallbackSummary(call, finalMode),
      transcript: [...call.transcript],
    };

    const updatedCalls = assistantStore.saveCallRecord(record);

    this.broadcastToOwners({
      type: 'call_ended',
      callId: call.id,
      mode: finalMode,
      reason,
      record,
      calls: updatedCalls,
    });

    const refined = await this.summarizeCall(call, finalMode);
    if (refined) {
      const refinedRecord: AssistantCallRecord = {
        ...record,
        summary: refined,
      };
      const callsWithSummary = assistantStore.saveCallRecord(refinedRecord);
      this.broadcastToOwners({
        type: 'call_record_updated',
        callId: call.id,
        record: refinedRecord,
        calls: callsWithSummary,
      });
    }
  }

  private async startElizabethScreening(
    call: InternalActiveCall
  ): Promise<void> {
    if (call.finalized || call.mode !== 'ringing') return;

    this.clearCallTimers(call);
    call.mode = 'ai_handling';
    call.answeredAt = Date.now();
    call.autoAnswerAt = null;
    // Enforce strict user microphone mute while Elizabeth handles the call
    call.ownerMicMuted = true;

    const snapshot = this.serializeActiveCall(call);
    this.broadcastToOwners({
      type: 'call_state',
      call: snapshot,
    });
    sendJson(call.callerWs, {
      type: 'answered_by_ai',
      callId: call.id,
      assistantName: 'Elizabeth Wilson',
    });

    try {
      const liveAi = getLiveAiClient();
      const systemInstruction = this.buildAssistantInstruction();

      const connectSession = (includeLanguageLocks: boolean) =>
        liveAi.live.connect({
          model: SERVER_CONFIG.liveModel,
          config: {
            responseModalities: [Modality.AUDIO],
            temperature: 1.05,
            thinkingConfig: {
              thinkingLevel: ThinkingLevel.MINIMAL,
            },
            contextWindowCompression: {
              slidingWindow: {},
            },
            realtimeInputConfig: {
              automaticActivityDetection: {
                startOfSpeechSensitivity:
                  StartSensitivity.START_SENSITIVITY_HIGH,
                endOfSpeechSensitivity: EndSensitivity.END_SENSITIVITY_HIGH,
                prefixPaddingMs: 180,
                silenceDurationMs: 560,
              },
            },
            speechConfig: {
              ...(includeLanguageLocks ? { languageCode: ENGLISH_LOCALE } : {}),
              voiceConfig: {
                prebuiltVoiceConfig: {
                  voiceName: SERVER_CONFIG.defaultVoiceId,
                },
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
            onmessage: (message: LiveServerMessage) => {
              if (call.finalized || call.mode !== 'ai_handling') return;
              const content = message.serverContent;
              if (!content) return;

              if (content.interrupted) {
                sendJson(call.callerWs, { type: 'ai_interrupted' });
                this.broadcastToOwners({
                  type: 'elizabeth_interrupted',
                  callId: call.id,
                });
              }

              if (content.inputTranscription?.text) {
                const piece = content.inputTranscription.text;
                const entry = this.appendTranscript(call, 'caller', piece);
                if (entry) {
                  this.broadcastToOwners({
                    type: 'transcript',
                    callId: call.id,
                    entry,
                  });
                  sendJson(call.callerWs, {
                    type: 'transcript',
                    speaker: 'caller',
                    text: entry.text,
                  });
                }
              }

              if (content.outputTranscription?.text) {
                const clean = stripThoughtPrefix(
                  content.outputTranscription.text
                );
                if (clean) {
                  const entry = this.appendTranscript(call, 'elizabeth', clean);
                  if (entry) {
                    this.broadcastToOwners({
                      type: 'transcript',
                      callId: call.id,
                      entry,
                    });
                    sendJson(call.callerWs, {
                      type: 'transcript',
                      speaker: 'elizabeth',
                      text: entry.text,
                    });
                  }
                }
              }

              for (const part of content.modelTurn?.parts ?? []) {
                if (part.inlineData?.data && call.mode === 'ai_handling') {
                  sendJson(call.callerWs, {
                    type: 'outbound_audio',
                    source: 'elizabeth',
                    data: part.inlineData.data,
                  });
                  this.broadcastToOwners({
                    type: 'elizabeth_audio',
                    callId: call.id,
                    data: part.inlineData.data,
                  });
                }
              }

              if (content.turnComplete) {
                sendJson(call.callerWs, { type: 'ai_turn_complete' });
                this.broadcastToOwners({
                  type: 'elizabeth_turn_complete',
                  callId: call.id,
                });
              }
            },
            onerror: (err: unknown) => {
              if (call.finalized || call.mode !== 'ai_handling') return;
              const msg =
                err instanceof Error
                  ? err.message
                  : 'Elizabeth voice connection encountered an issue.';
              this.broadcastToOwners({
                type: 'assistant_notice',
                callId: call.id,
                message: msg,
              });
            },
            onclose: () => {
              if (!call.finalized && call.mode === 'ai_handling') {
                this.broadcastToOwners({
                  type: 'assistant_notice',
                  callId: call.id,
                  message:
                    'Elizabeth AI stream disconnected; tap Take Over Call or End Call.',
                });
              }
            },
          },
        });

      let aiSession: LiveSessionHandle;
      try {
        aiSession = await connectSession(true);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        const isTransient =
          !/API_KEY|PERMISSION_DENIED|403|401|not configured/i.test(msg);
        if (!isTransient || call.finalized || call.mode !== 'ai_handling') {
          throw err;
        }
        await new Promise((r) => setTimeout(r, 300));
        aiSession = await connectSession(
          !/language.?code|unknown name|invalid.*speech|invalid.*transcription/i.test(
            msg
          )
        );
      }

      if (call.finalized || call.mode !== 'ai_handling') {
        try {
          aiSession.close();
        } catch {
          // ignore
        }
        return;
      }

      call.aiSession = aiSession;
      const settings = assistantStore.getSettings();
      const ownerName = settings.ownerName || 'the user';
      aiSession.sendRealtimeInput({
        text: `You just answered an incoming phone call from "${call.callerName}" for ${ownerName}. Pick up right now and greet them naturally in 1–2 short sentences using your warm Elizabeth voice.`,
      });
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : 'Unable to start Elizabeth voice screening.';
      this.broadcastToOwners({
        type: 'assistant_error',
        callId: call.id,
        message,
      });
    }
  }

  private async triggerUserTakeOver(call: InternalActiveCall): Promise<void> {
    if (call.finalized) return;
    if (call.mode !== 'ringing' && call.mode !== 'ai_handling') return;

    this.clearCallTimers(call);

    if (call.aiSession) {
      try {
        call.aiSession.close();
      } catch {
        // ignore
      }
      call.aiSession = null;
    }

    const now = Date.now();
    call.mode = 'user_live';
    call.takenOverAt = now;
    if (!call.answeredAt) {
      call.answeredAt = now;
    }
    call.ownerMicMuted = false;

    const snapshot = this.serializeActiveCall(call);
    this.broadcastToOwners({
      type: 'call_state',
      call: snapshot,
    });
    sendJson(call.callerWs, {
      type: 'user_took_over',
      callId: call.id,
      ownerName: assistantStore.getSettings().ownerName || 'User',
    });
  }

  createCallSession(params: {
    callerName: string;
    callerNumber: string;
    callerWs: WebSocket | null;
    isCompanionBridge?: boolean;
    connectImmediately?: boolean;
  }): { call?: InternalActiveCall; busyReason?: string } {
    if (this.activeCall && !this.activeCall.finalized) {
      return { busyReason: 'Line is currently on another active call.' };
    }

    const lineId = assistantStore.getLineId();
    const settings = assistantStore.getSettings();
    const callerName = sanitizeLabel(params.callerName, 'Incoming Caller');
    const callerNumber = sanitizeLabel(params.callerNumber, 'Web Call');
    const isTrustedCaller = assistantStore.isCallerTrusted(
      callerName,
      callerNumber
    );

    const shouldAutoAnswer =
      settings.autoAnswerEnabled &&
      (!settings.screenUnknownOnly || !isTrustedCaller);
    const delayMs = settings.autoAnswerDelaySec * 1000;
    const now = Date.now();

    const call: InternalActiveCall = {
      id: `call-${now}-${crypto.randomBytes(4).toString('hex')}`,
      lineId,
      callerName,
      callerNumber,
      mode: 'ringing',
      startedAt: now,
      answeredAt: null,
      takenOverAt: null,
      isTrustedCaller,
      autoAnswerAt: shouldAutoAnswer && !params.connectImmediately ? now + delayMs : null,
      ownerMicMuted: true,
      isCompanionBridge: Boolean(params.isCompanionBridge),
      connectImmediately: Boolean(params.connectImmediately),
      transcript: [],
      callerWs: params.callerWs,
      aiSession: null,
      autoAnswerTimer: null,
      ringTimeoutTimer: null,
      finalized: false,
    };

    this.activeCall = call;

    if (shouldAutoAnswer && !params.connectImmediately) {
      call.autoAnswerTimer = setTimeout(() => {
        if (!call.finalized && call.mode === 'ringing') {
          void this.startElizabethScreening(call);
        }
      }, delayMs);
    }

    call.ringTimeoutTimer = setTimeout(() => {
      if (!call.finalized && call.mode === 'ringing') {
        void this.finalizeCall(call, 'missed', 'No answer.');
      }
    }, MAX_CALLER_WAIT_MS);

    const snapshot = this.serializeActiveCall(call);
    this.broadcastToOwners({
      type: 'incoming_call',
      call: snapshot,
    });

    return { call };
  }

  attachOwnerSocket(ws: WebSocket): void {
    this.ownerSockets.add(ws);

    let isAlive = true;
    const heartbeat = setInterval(() => {
      if (ws.readyState !== ws.OPEN) {
        clearInterval(heartbeat);
        return;
      }
      if (!isAlive) {
        ws.terminate();
        return;
      }
      isAlive = false;
      try {
        ws.ping();
      } catch {
        clearInterval(heartbeat);
      }
    }, SERVER_CONFIG.wsHeartbeatIntervalMs);

    ws.on('pong', () => {
      isAlive = true;
    });

    sendJson(ws, {
      type: 'snapshot',
      lineId: assistantStore.getLineId(),
      settings: assistantStore.getSettings(),
      activeCall: this.serializeActiveCall(this.activeCall),
      calls: assistantStore.getCalls(),
    });

    ws.on('message', (raw) => {
      isAlive = true;
      let msg: {
        type?: string;
        callId?: string;
        data?: string;
        muted?: boolean;
        text?: string;
      };
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (!msg || typeof msg.type !== 'string') return;

      const call = this.activeCall;
      if (!call || call.finalized) return;
      if (msg.callId && msg.callId !== call.id) return;

      if (msg.type === 'authorize_ai') {
        void this.startElizabethScreening(call);
        return;
      }

      if (msg.type === 'take_over') {
        void this.triggerUserTakeOver(call);
        return;
      }

      if (msg.type === 'decline') {
        if (call.mode === 'ringing') {
          void this.finalizeCall(call, 'declined', 'Call declined.');
        } else {
          void this.finalizeCall(call, 'ended', 'Call ended.');
        }
        return;
      }

      if (msg.type === 'end_call') {
        void this.finalizeCall(call, 'ended', 'Call ended by user.');
        return;
      }

      if (msg.type === 'owner_mute') {
        // Never allow unmuting owner mic while Elizabeth is screening or ringing
        call.ownerMicMuted =
          call.mode !== 'user_live' ? true : Boolean(msg.muted);
        this.broadcastToOwners({
          type: 'call_state',
          call: this.serializeActiveCall(call),
        });
        return;
      }

      if (
        msg.type === 'owner_audio' &&
        typeof msg.data === 'string' &&
        msg.data.length > 0 &&
        msg.data.length <= SERVER_CONFIG.maxAudioChunkBase64Bytes
      ) {
        // STRICT INVARIANT: Drop owner mic audio unless user has taken over AND mic is unmuted
        if (call.mode !== 'user_live' || call.ownerMicMuted) {
          return;
        }
        const upsampled24k = resample16kBase64To24kBase64(msg.data);
        if (upsampled24k) {
          sendJson(call.callerWs, {
            type: 'outbound_audio',
            source: 'user',
            data: upsampled24k,
          });
        }
        return;
      }

      if (msg.type === 'owner_transcript' && typeof msg.text === 'string') {
        if (call.mode !== 'user_live') return;
        const entry = this.appendTranscript(call, 'user', msg.text);
        if (entry) {
          this.broadcastToOwners({
            type: 'transcript',
            callId: call.id,
            entry,
          });
        }
      }
    });

    ws.on('close', () => {
      clearInterval(heartbeat);
      this.ownerSockets.delete(ws);
    });

    ws.on('error', () => {
      clearInterval(heartbeat);
      this.ownerSockets.delete(ws);
    });
  }

  attachCallerSocket(
    ws: WebSocket,
    lineId: string,
    attachCallId?: string,
    isCompanionAuth = false
  ): void {
    if (lineId !== assistantStore.getLineId()) {
      sendJson(ws, {
        type: 'call_error',
        message: 'Line ID not found.',
      });
      ws.close(4004, 'Line not found');
      return;
    }

    let boundCall: InternalActiveCall | null = null;
    if (
      attachCallId &&
      this.activeCall &&
      this.activeCall.id === attachCallId &&
      !this.activeCall.finalized &&
      !this.activeCall.callerWs
    ) {
      boundCall = this.activeCall;
      boundCall.callerWs = ws;
      if (boundCall.isCompanionBridge && boundCall.connectImmediately && isCompanionAuth && boundCall.mode === 'ringing') {
        void this.startElizabethScreening(boundCall);
      } else {
        sendJson(ws, {
          type:
            boundCall.mode === 'ai_handling'
              ? 'answered_by_ai'
              : boundCall.mode === 'user_live'
                ? 'user_took_over'
                : 'ringing',
          callId: boundCall.id,
        });
      }
    }

    let isAlive = true;
    const heartbeat = setInterval(() => {
      if (ws.readyState !== ws.OPEN) {
        clearInterval(heartbeat);
        return;
      }
      if (!isAlive) {
        ws.terminate();
        return;
      }
      isAlive = false;
      try {
        ws.ping();
      } catch {
        clearInterval(heartbeat);
      }
    }, SERVER_CONFIG.wsHeartbeatIntervalMs);

    ws.on('pong', () => {
      isAlive = true;
    });

    ws.on('message', (raw) => {
      isAlive = true;
      let msg: {
        type?: string;
        callerName?: string;
        callerNumber?: string;
        data?: string;
        muted?: boolean;
      };
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (!msg || typeof msg.type !== 'string') return;

      if (msg.type === 'place_call') {
        if (boundCall && !boundCall.finalized) return;
        const { call, busyReason } = this.createCallSession({
          callerName: msg.callerName || 'Caller',
          callerNumber: msg.callerNumber || 'Direct Link',
          callerWs: ws,
        });
        if (!call) {
          sendJson(ws, {
            type: 'call_busy',
            message: busyReason || 'Line is busy.',
          });
          return;
        }
        boundCall = call;
        sendJson(ws, {
          type: 'ringing',
          callId: call.id,
          ownerName: assistantStore.getSettings().ownerName || 'User',
          autoAnswerAt: call.autoAnswerAt,
        });
        return;
      }

      if (!boundCall || boundCall.finalized) return;

      if (
        msg.type === 'caller_audio' &&
        typeof msg.data === 'string' &&
        msg.data.length > 0 &&
        msg.data.length <= SERVER_CONFIG.maxAudioChunkBase64Bytes
      ) {
        // Relay caller live audio to Elizabeth AI session when Elizabeth is handling
        if (boundCall.mode === 'ai_handling' && boundCall.aiSession) {
          try {
            boundCall.aiSession.sendRealtimeInput({
              audio: {
                data: msg.data,
                mimeType: 'audio/pcm;rate=16000',
              },
            });
          } catch {
            // session may be transitioning
          }
        }

        // Relay upsampled 24kHz caller live audio to Owner during ai_handling or user_live
        if (
          boundCall.mode === 'ai_handling' ||
          boundCall.mode === 'user_live'
        ) {
          const upsampled24k = resample16kBase64To24kBase64(msg.data);
          if (upsampled24k) {
            this.broadcastToOwners({
              type: 'caller_audio',
              callId: boundCall.id,
              data: upsampled24k,
            });
          }
        }
        return;
      }

      if (isCompanionAuth && boundCall.isCompanionBridge) {
        if (msg.type === 'connect_ai') {
          void this.startElizabethScreening(boundCall);
          return;
        }
        if (msg.type === 'take_over') {
          void this.triggerUserTakeOver(boundCall);
          return;
        }
        if (msg.type === 'owner_mute') {
          boundCall.ownerMicMuted =
            boundCall.mode !== 'user_live' ? true : Boolean(msg.muted);
          this.broadcastToOwners({
            type: 'call_state',
            call: this.serializeActiveCall(boundCall),
          });
          return;
        }
        if (
          msg.type === 'owner_audio' &&
          typeof msg.data === 'string' &&
          msg.data.length > 0 &&
          msg.data.length <= SERVER_CONFIG.maxAudioChunkBase64Bytes
        ) {
          if (boundCall.mode !== 'user_live' || boundCall.ownerMicMuted) {
            return;
          }
          const upsampled24k = resample16kBase64To24kBase64(msg.data);
          if (upsampled24k) {
            this.broadcastToOwners({
              type: 'caller_audio',
              callId: boundCall.id,
              data: upsampled24k,
            });
          }
          return;
        }
      }

      if (msg.type === 'hangup') {
        const finalStatus =
          boundCall.mode === 'ringing' ? 'missed' : 'ended';
        void this.finalizeCall(
          boundCall,
          finalStatus,
          finalStatus === 'missed' ? 'Caller hung up.' : 'Caller ended the call.'
        );
      }
    });

    const handleCallerDisconnect = () => {
      clearInterval(heartbeat);
      if (boundCall && !boundCall.finalized) {
        boundCall.callerWs = null;
        const finalStatus =
          boundCall.mode === 'ringing' ? 'missed' : 'ended';
        void this.finalizeCall(
          boundCall,
          finalStatus,
          'Caller disconnected.'
        );
      }
    };

    ws.on('close', handleCallerDisconnect);
    ws.on('error', handleCallerDisconnect);
  }
}

export const callAssistantManager = new CallAssistantManager();
