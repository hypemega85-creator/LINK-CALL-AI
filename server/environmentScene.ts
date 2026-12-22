import {
  LiveServerMessage,
  Modality,
  ThinkingLevel,
} from '@google/genai';
import {
  sanitizeEnvironmentId,
  type EnvironmentId,
} from '../src/config/environments.ts';
import { ENGLISH_LOCALE, ENGLISH_ONLY_SYSTEM_RULE } from '../src/utils/englishOnly.ts';
import { getLiveAiClient, getStandardAiClient, SERVER_CONFIG } from './config.ts';
import { streamBankCustomerScene } from './customerScene.ts';

export type CharacterRoleRequest =
  | 'auto'
  | 'colleague'
  | 'customer';

export type SpatialMode =
  | 'phone'
  | 'counter_elizabeth'
  | 'counter_customer'
  | 'character_left'
  | 'character_right';

export type SceneCueName =
  | 'footsteps_approach'
  | 'footsteps_depart'
  | 'phone_ring';

interface CharacterDef {
  id: string;
  label: string;
  voiceId: string;
  spatialMode: SpatialMode;
  voiceStyle: string;
}

interface SceneLine {
  speaker: string;
  text: string;
  cue?: SceneCueName;
}

interface EnvironmentScenarioBlueprint {
  id: string;
  envId: EnvironmentId;
  title: string;
  elizabethMoodNote: string;
  skipHold?: boolean;
  holdLine: string;
  returnLine: string;
  startCue?: SceneCueName;
  characters: CharacterDef[];
  promptBrief: string;
  fallbackLines: SceneLine[];
}

const CHARACTERS = {
  marcus: {
    id: 'ColleagueM',
    label: 'Marcus',
    voiceId: 'en-us-podcaster-1',
    spatialMode: 'character_right' as SpatialMode,
    voiceStyle:
      'Friendly easygoing 31-year-old male bank coworker of Elizabeth, casual office banter, warm approachable voice',
  },
  sarah: {
    id: 'ColleagueF',
    label: 'Sarah',
    voiceId: 'en-us-fola',
    spatialMode: 'character_left' as SpatialMode,
    voiceStyle:
      'Warm practical 32-year-old female bank coworker, pleasant natural conversational rhythm',
  },
};

function buildBankOfficeAmbientBlueprint(): EnvironmentScenarioBlueprint {
  const roll = Math.random();
  if (roll < 0.38) {
    return {
      id: 'office-colleague-checkin',
      envId: 'office-meeting',
      title: 'Office Desk Check-In',
      elizabethMoodNote:
        'relaxed, smiling bank advisor chatting briefly with colleagues Marcus and Sarah between meetings',
      holdLine: 'Give me one second, Marcus and Sarah just walked over to my desk.',
      returnLine: "Alright, back at my desk—sorry about that!",
      startCue: 'footsteps_approach',
      characters: [CHARACTERS.marcus, CHARACTERS.sarah],
      promptBrief:
        'Colleagues Marcus and Sarah step by Elizabeth’s bank desk between meetings about a client portfolio folder and Thursday pastries, joking warmly and briefly greeting the caller.',
      fallbackLines: [
        {
          speaker: 'ColleagueM',
          text: 'Hey Liz—Dave asked if you saw the updated rate folder before the three o’clock huddle.',
        },
        {
          speaker: 'ColleagueF',
          text: 'Relax Marcus, I already put it on her keyboard. Oh—sorry, didn’t realize you were on a call, Liz!',
        },
        {
          speaker: 'Elizabeth',
          text: 'Oh no worries, literally just taking five minutes—hey, say a quick hi, Marcus.',
        },
        {
          speaker: 'ColleagueM',
          text: "Hey there! Don't let Elizabeth pretend she's working too hard today—catch you after the meeting, Liz!",
        },
      ],
    };
  }

  if (roll < 0.68) {
    return {
      id: 'office-sarah-quick',
      envId: 'office-meeting',
      title: 'Office Desk Pause',
      elizabethMoodNote:
        'warm, casual office voice chatting briefly with Sarah',
      holdLine: 'Sec, Sarah’s waving at me across the desk.',
      returnLine: "Okay, sorry about that—I'm back.",
      startCue: 'footsteps_approach',
      characters: [CHARACTERS.sarah],
      promptBrief:
        'Bank colleague Sarah stops briefly by Elizabeth’s desk with coffee or pastries and chats lightly before Elizabeth gets back on her call.',
      fallbackLines: [
        {
          speaker: 'ColleagueF',
          text: 'Hey Liz, I grabbed an extra almond croissant from the breakroom—want half before Dave steals it?',
        },
        {
          speaker: 'Elizabeth',
          text: 'Sarah, you are literally my favorite person in this branch, thank you!',
        },
        {
          speaker: 'ColleagueF',
          text: 'Haha anytime! Hey to whoever you’re chatting with—have a good afternoon!',
        },
      ],
    };
  }

  // Quick workplace interruption (no long hold)
  const askMarcus = Math.random() < 0.5;
  const coworker = askMarcus ? CHARACTERS.marcus : CHARACTERS.sarah;
  return {
    id: `office-quick-interrupt-${coworker.label.toLowerCase()}`,
    envId: 'office-meeting',
    title: 'Quick Desk Interruption',
    elizabethMoodNote:
      'warm, natural bank advisor quickly answering a nearby coworker interruption without losing the thread of her call',
    skipHold: true,
    holdLine: '',
    returnLine: "Haha sorry about that—okay, what were you saying?",
    startCue: askMarcus ? 'phone_ring' : 'footsteps_approach',
    characters: [coworker],
    promptBrief: `${coworker.label} briefly interrupts Elizabeth at her bank desk with a quick everyday office question (charger, meeting room, or covering a call). Elizabeth answers warmly in one short line and returns right to the caller.`,
    fallbackLines: askMarcus
      ? [
          {
            speaker: 'ColleagueM',
            text: 'Hey Liz, sorry to interrupt—are we meeting in room B or the back office at three?',
            cue: 'footsteps_approach',
          },
          {
            speaker: 'Elizabeth',
            text: 'Room B, Marcus—just saw the invite pop up. Thanks!',
          },
        ]
      : [
          {
            speaker: 'ColleagueF',
            text: 'Psst, Liz—did line two pick up for the Henderson check or should I grab it?',
            cue: 'phone_ring',
          },
          {
            speaker: 'Elizabeth',
            text: 'Oh grab it if you can, Sarah—you’re a lifesaver!',
          },
        ],
  };
}

function buildColleagueIntroductionBlueprint(callerName?: string): EnvironmentScenarioBlueprint {
  const caller = callerName?.trim();
  const greetTarget = caller && caller !== 'My Profile' ? caller : 'my friend';
  const pickMarcus = Math.random() < 0.55;
  const coworker = pickMarcus ? CHARACTERS.marcus : CHARACTERS.sarah;

  return {
    id: `intro-colleague-${coworker.label.toLowerCase()}`,
    envId: 'office-meeting',
    title: `Introducing ${coworker.label}`,
    elizabethMoodNote: 'friendly, upbeat bank coworker banter',
    holdLine: `Oh hold on, ${coworker.label}'s standing right here—say hi!`,
    returnLine: "Haha okay, they headed back to their desk—I'm back.",
    startCue: 'footsteps_approach',
    characters: [coworker],
    promptBrief: `Elizabeth introduces her bank colleague ${coworker.label} to the caller (${greetTarget}). ${coworker.label} warmly says hello, drops one light office joke about Liz, and hands the moment back.`,
    fallbackLines: [
      {
        speaker: 'Elizabeth',
        text: `Hey ${coworker.label}, say a quick hi to ${greetTarget} on my phone.`,
      },
      {
        speaker: coworker.id,
        text: `Hey ${greetTarget === 'my friend' ? 'there' : greetTarget}! Good meeting you—Elizabeth’s actually the best advisor on this floor, don't tell Dave I said that.`,
      },
      {
        speaker: 'Elizabeth',
        text: "Haha, flattery won't get you out of closing shift—go check that folder!",
      },
      {
        speaker: coworker.id,
        text: 'Alright, alright, nice chatting for a second!',
      },
    ],
  };
}

function cleanSpokenText(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, '')
    .replace(/\|([^|]+)\|/g, '$1')
    .replace(/\[[^\]]+\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

async function generateSceneScript(
  blueprint: EnvironmentScenarioBlueprint,
  timeoutMs = 3_200
): Promise<SceneLine[]> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const speakerIds = ['Elizabeth', ...blueprint.characters.map((c) => c.id)];

  try {
    const ai = getStandardAiClient();
    const charList = blueprint.characters
      .map((c) => `${c.id} (${c.label}: ${c.voiceStyle})`)
      .join('; ');
    const request = ai.interactions.create({
      model: SERVER_CONFIG.memoryModel,
      generation_config: { thinking_level: 'low' },
      input: [
        'Write a crisp, deeply realistic 15 to 34 second multi-voice scene inside a local bank branch office.',
        `Elizabeth's vibe: ${blueprint.elizabethMoodNote}.`,
        `Other speakers present: ${charList}.`,
        `Scenario: ${blueprint.promptBrief}`,
        `Rules: STRICTLY ${blueprint.skipHold ? '2 to 3' : '4 to 6'} short natural turns total. Allowed speaker values: ${speakerIds.join(', ')}. Make ALL listed speakers actually speak audibly. Everyday American English only, natural interruptions, contractions, zero brackets/stage tags, zero robotic formalities.`,
      ].join('\n'),
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            lines: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  speaker: { type: 'string', enum: speakerIds },
                  text: { type: 'string' },
                },
                required: ['speaker', 'text'],
              },
            },
          },
          required: ['lines'],
        },
      },
    });
    const timeoutPromise = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs);
    });
    const interaction = await Promise.race([request, timeoutPromise]);
    if (interaction) {
      const parsed = JSON.parse(interaction.output_text?.trim() || '{}') as {
        lines?: Array<{ speaker?: string; text?: string }>;
      };
      const valid = (parsed.lines ?? [])
        .filter(
          (l): l is { speaker: string; text: string } =>
            typeof l.speaker === 'string' &&
            speakerIds.includes(l.speaker) &&
            typeof l.text === 'string'
        )
        .map((l) => ({
          speaker: l.speaker,
          text: cleanSpokenText(l.text),
        }))
        .filter((l) => l.text.length >= 6)
        .slice(0, 6);

      const minLines = blueprint.skipHold ? 2 : 4;
      const allCharactersPresent = blueprint.characters.every((c) =>
        valid.some((l) => l.speaker === c.id)
      );
      if (valid.length >= minLines && allCharactersPresent) {
        return valid;
      }
    }
  } catch {
    // Use curated fallback script below
  } finally {
    if (timer) clearTimeout(timer);
  }
  return blueprint.fallbackLines.map((l) => ({
    ...l,
    text: cleanSpokenText(l.text),
  }));
}

interface LiveSpeakerHandle {
  speak: (
    line: string,
    deliveryNote: string,
    onChunk: (base64Pcm24k: string) => void,
    signal?: AbortSignal,
    timeoutMs?: number
  ) => Promise<number>;
  close: () => void;
}

async function openLiveSpeaker(params: {
  voiceName: string;
  systemInstruction: string;
  temperature?: number;
  signal?: AbortSignal;
}): Promise<LiveSpeakerHandle> {
  const liveAi = getLiveAiClient();
  let activeAudioHandler: ((base64: string) => void) | null = null;
  let activeTurnResolver: (() => void) | null = null;
  let closed = false;

  const finishTurn = () => {
    const resolve = activeTurnResolver;
    activeTurnResolver = null;
    activeAudioHandler = null;
    resolve?.();
  };

  const connectOnce = (includeLanguageLock: boolean) =>
    liveAi.live.connect({
      model: SERVER_CONFIG.liveModel,
      config: {
        responseModalities: [Modality.AUDIO],
        temperature: params.temperature ?? 1.05,
        thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
        speechConfig: {
          ...(includeLanguageLock ? { languageCode: ENGLISH_LOCALE } : {}),
          voiceConfig: { prebuiltVoiceConfig: { voiceName: params.voiceName } },
        },
        systemInstruction: `${ENGLISH_ONLY_SYSTEM_RULE} ${params.systemInstruction}`,
      },
      callbacks: {
        onmessage: (message: LiveServerMessage) => {
          const content = message.serverContent;
          if (!content) return;
          for (const part of content.modelTurn?.parts ?? []) {
            if (part.inlineData?.data && activeAudioHandler) {
              activeAudioHandler(part.inlineData.data);
            }
          }
          if (content.turnComplete) finishTurn();
        },
        onerror: () => finishTurn(),
        onclose: () => {
          closed = true;
          finishTurn();
        },
      },
    });

  let session;
  try {
    session = await connectOnce(true);
  } catch {
    session = await connectOnce(false);
  }

  return {
    speak: async (line, deliveryNote, onChunk, signal, timeoutMs = 18_000) => {
      if (closed || signal?.aborted) return 0;
      let totalBytes = 0;
      let idleTimer: ReturnType<typeof setTimeout> | null = null;
      let maxTimer: ReturnType<typeof setTimeout> | null = null;
      let onAbort: (() => void) | null = null;

      await new Promise<void>((resolve) => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          if (idleTimer) clearTimeout(idleTimer);
          if (maxTimer) clearTimeout(maxTimer);
          if (signal && onAbort) signal.removeEventListener('abort', onAbort);
          activeAudioHandler = null;
          activeTurnResolver = null;
          resolve();
        };
        const bumpIdle = () => {
          if (idleTimer) clearTimeout(idleTimer);
          idleTimer = setTimeout(done, 4_200);
        };
        activeTurnResolver = done;
        activeAudioHandler = (base64: string) => {
          if (settled || signal?.aborted) return;
          totalBytes += Buffer.from(base64, 'base64').length;
          onChunk(base64);
          bumpIdle();
        };
        onAbort = () => done();
        if (signal) signal.addEventListener('abort', onAbort, { once: true });
        maxTimer = setTimeout(done, timeoutMs);
        bumpIdle();
        try {
          session.sendClientContent({
            turns: [
              {
                role: 'user',
                parts: [
                  {
                    text: `Speak ONLY this exact quoted line aloud naturally in English, zero extra words (${deliveryNote}): "${line}"`,
                  },
                ],
              },
            ],
            turnComplete: true,
          });
        } catch {
          done();
        }
      });
      return totalBytes;
    },
    close: () => {
      closed = true;
      finishTurn();
      try {
        session.close();
      } catch {
        // ignore
      }
    },
  };
}

export interface EnvironmentSceneStreamEvent {
  type:
    | 'hold'
    | 'scene_start'
    | 'turn_start'
    | 'audio'
    | 'cue'
    | 'scene_end'
    | 'return'
    | 'done'
    | 'error';
  phase?: 'hold' | 'scene' | 'return';
  speaker?: string;
  speakerLabel?: string;
  spatialMode?: SpatialMode;
  cue?: SceneCueName;
  line?: string;
  scenarioId?: string;
  envId?: EnvironmentId;
  title?: string;
  participants?: string[];
  data?: string;
  durationSec?: number;
  error?: string;
}

export async function streamEnvironmentScene(params: {
  environmentId?: unknown;
  voiceName?: unknown;
  triggerMode?: 'ambient' | 'introduce';
  requestedRole?: string;
  callerName?: string;
  excludeScenarioId?: unknown;
  signal?: AbortSignal;
  emit: (event: EnvironmentSceneStreamEvent) => void;
}): Promise<void> {
  const envId = sanitizeEnvironmentId(params.environmentId);
  const triggerMode = params.triggerMode ?? 'ambient';
  const role = params.requestedRole ?? 'auto';

  // Alternate naturally between bank counter customer scenes (~40%) and colleague interactions (~60%)
  if (
    triggerMode === 'ambient' &&
    (role === 'customer' || (role === 'auto' && Math.random() < 0.38))
  ) {
    await streamBankCustomerScene({
      voiceName: params.voiceName,
      excludeScenarioId: params.excludeScenarioId,
      signal: params.signal,
      emit: (ev) => {
        params.emit({
          type: ev.type,
          phase: ev.phase,
          speaker: ev.speaker,
          speakerLabel: ev.speaker === 'customer' ? ev.customerName : 'Elizabeth',
          spatialMode:
            ev.phase === 'scene'
              ? ev.speaker === 'customer'
                ? 'counter_customer'
                : 'counter_elizabeth'
              : 'phone',
          line: ev.line,
          scenarioId: ev.scenarioId,
          envId,
          title: ev.title,
          participants: ev.customerName ? [ev.customerName] : undefined,
          data: ev.data,
          durationSec: ev.durationSec,
          error: ev.error,
        });
      },
    });
    return;
  }

  const blueprint =
    triggerMode === 'introduce' || role === 'colleague'
      ? buildColleagueIntroductionBlueprint(params.callerName)
      : buildBankOfficeAmbientBlueprint();

  const elizabethVoice =
    typeof params.voiceName === 'string' &&
    /^[A-Za-z0-9_-]{2,64}$/.test(params.voiceName.trim())
      ? params.voiceName.trim()
      : SERVER_CONFIG.defaultVoiceId;

  const scriptPromise = generateSceneScript(blueprint, 3_200);
  const elizabethPromise = openLiveSpeaker({
    voiceName: elizabethVoice,
    temperature: 1.15,
    signal: params.signal,
    systemInstruction: `You are Elizabeth Wilson ("Liz"), a real 29-year-old American woman: ${blueprint.elizabethMoodNote}. Speak ONLY the exact quoted line asked of you with relaxed American speech, natural breathing, giggles/sighs as natural, zero robotic cadence and zero extra words.`,
  });

  const characterHandles = new Map<string, LiveSpeakerHandle>();
  const charPromises = blueprint.characters.map(async (c) => {
    const h = await openLiveSpeaker({
      voiceName: c.voiceId,
      temperature: 1.0,
      signal: params.signal,
      systemInstruction: `You are ${c.label}: ${c.voiceStyle}. Speak ONLY the exact quoted line asked of you in natural, unscripted American English—zero robotic announcer speech and zero extra words.`,
    });
    characterHandles.set(c.id, h);
  });

  let elizabethSpeaker: LiveSpeakerHandle | null = null;
  try {
    elizabethSpeaker = await elizabethPromise;
    if (params.signal?.aborted) return;

    let totalBytes = 0;
    const participantNames = blueprint.characters.map((c) => c.label);

    if (!blueprint.skipHold && blueprint.holdLine) {
      params.emit({
        type: 'hold',
        phase: 'hold',
        speaker: 'elizabeth',
        speakerLabel: 'Elizabeth',
        spatialMode: 'phone',
        line: blueprint.holdLine,
        scenarioId: blueprint.id,
        envId,
        title: blueprint.title,
        participants: participantNames,
      });
      params.emit({
        type: 'turn_start',
        phase: 'hold',
        speaker: 'elizabeth',
        speakerLabel: 'Elizabeth',
        spatialMode: 'phone',
        line: blueprint.holdLine,
      });

      totalBytes += await elizabethSpeaker.speak(
        blueprint.holdLine,
        `warm casual American woman (${blueprint.elizabethMoodNote}) briefly turning to colleagues beside her`,
        (data) =>
          params.emit({
            type: 'audio',
            phase: 'hold',
            speaker: 'elizabeth',
            spatialMode: 'phone',
            data,
          }),
        params.signal,
        12_000
      );
    }

    if (params.signal?.aborted) return;
    const [scriptLines] = await Promise.all([scriptPromise, ...charPromises]);
    if (params.signal?.aborted) return;

    params.emit({
      type: 'scene_start',
      phase: 'scene',
      scenarioId: blueprint.id,
      envId,
      title: blueprint.title,
      participants: participantNames,
      cue: blueprint.startCue,
    });

    const charById = new Map(blueprint.characters.map((c) => [c.id, c]));

    for (let i = 0; i < scriptLines.length; i++) {
      if (params.signal?.aborted) break;
      const turn = scriptLines[i];
      const isLiz = turn.speaker === 'Elizabeth';
      const charDef = !isLiz ? charById.get(turn.speaker) : undefined;
      const handle = isLiz ? elizabethSpeaker : characterHandles.get(turn.speaker);
      if (!handle) continue;

      const spatialMode: SpatialMode = isLiz
        ? 'counter_elizabeth'
        : charDef?.spatialMode ?? 'character_left';

      params.emit({
        type: 'turn_start',
        phase: 'scene',
        speaker: isLiz ? 'elizabeth' : turn.speaker.toLowerCase(),
        speakerLabel: isLiz ? 'Elizabeth' : charDef?.label ?? turn.speaker,
        spatialMode,
        cue: turn.cue,
        line: turn.text,
      });

      const delivery = isLiz
        ? `Elizabeth Wilson (${blueprint.elizabethMoodNote})`
        : `${charDef?.label ?? turn.speaker}: ${charDef?.voiceStyle ?? 'natural warm conversational tone'}`;

      totalBytes += await handle.speak(
        turn.text,
        delivery,
        (data) =>
          params.emit({
            type: 'audio',
            phase: 'scene',
            speaker: isLiz ? 'elizabeth' : turn.speaker.toLowerCase(),
            spatialMode,
            data,
          }),
        params.signal,
        18_000
      );

      if (totalBytes / 48_000 >= 42 && i >= 3) break;
    }

    if (params.signal?.aborted) return;

    params.emit({
      type: 'scene_end',
      phase: 'return',
      scenarioId: blueprint.id,
      envId,
      line: blueprint.returnLine,
      participants: participantNames,
    });
    params.emit({
      type: 'return',
      phase: 'return',
      speaker: 'elizabeth',
      speakerLabel: 'Elizabeth',
      spatialMode: 'phone',
      line: blueprint.returnLine,
    });
    params.emit({
      type: 'turn_start',
      phase: 'return',
      speaker: 'elizabeth',
      speakerLabel: 'Elizabeth',
      spatialMode: 'phone',
      line: blueprint.returnLine,
    });

    totalBytes += await elizabethSpeaker.speak(
      blueprint.returnLine,
      'warm smiling American woman turning straight back to her phone call',
      (data) =>
        params.emit({
          type: 'audio',
          phase: 'return',
          speaker: 'elizabeth',
          spatialMode: 'phone',
          data,
        }),
      params.signal,
      12_000
    );

    if (params.signal?.aborted) return;

    params.emit({
      type: 'done',
      scenarioId: blueprint.id,
      envId,
      participants: participantNames,
      line: blueprint.returnLine,
      durationSec: Number((totalBytes / 48_000).toFixed(2)),
    });
  } finally {
    elizabethSpeaker?.close();
    for (const h of characterHandles.values()) {
      h.close();
    }
  }
}
