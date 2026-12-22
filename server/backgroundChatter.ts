import {
  LiveServerMessage,
  Modality,
  ThinkingLevel,
} from '@google/genai';
import {
  sanitizeEnvironmentId,
  type EnvironmentId,
} from '../src/config/environments.ts';
import { ENGLISH_LOCALE } from '../src/utils/englishOnly.ts';
import { getLiveAiClient, getStandardAiClient, SERVER_CONFIG } from './config.ts';

interface ChatterSpeakerProfile {
  id: string;
  gender: 'male' | 'female';
  voiceId: string;
  languageCode?: string;
  accentLabel: string;
  styleNote: string;
  panOffset: number;
}

export interface ChatterTurnAudio {
  speakerIdx: number;
  gender: 'male' | 'female';
  accent: string;
  panOffset: number;
  gapMs: number;
  text: string;
  pcm24kBase64: string;
}

export interface BackgroundChatterVignette {
  id: string;
  envId: EnvironmentId;
  summary: string;
  turns: ChatterTurnAudio[];
  durationMs: number;
  createdAt: number;
}

// Curated verified Gemini Live voices for realistic bank office colleagues
// (Never includes Elizabeth's voice en-us-tavi so coworkers always sound distinct)
const VOICE_PALETTE: Record<string, Omit<ChatterSpeakerProfile, 'id' | 'panOffset'>> = {
  us_guy_1: {
    gender: 'male',
    voiceId: 'en-us-podcaster-1',
    languageCode: 'en-US',
    accentLabel: 'East Coast American',
    styleNote: 'relaxed 30-something American guy, casual everyday office tone and easy laughs',
  },
  us_guy_2: {
    gender: 'male',
    voiceId: 'en-us-knox',
    languageCode: 'en-US',
    accentLabel: 'New York / East Coast American',
    styleNote: 'friendly casual American guy in his late 20s, brisk conversational rhythm',
  },
  us_guy_3: {
    gender: 'male',
    voiceId: 'en-us-arlo',
    languageCode: 'en-US',
    accentLabel: 'Northwest American',
    styleNote: 'laid-back warm American guy, slightly dry humor and natural contractions',
  },
  us_deep_male: {
    gender: 'male',
    voiceId: 'achird',
    languageCode: 'en-US',
    accentLabel: 'General American',
    styleNote: 'warm approachable American male, lively friendly office tone',
  },
  us_woman_1: {
    gender: 'female',
    voiceId: 'aoede',
    languageCode: 'en-US',
    accentLabel: 'General American',
    styleNote: 'breezy light-hearted American woman in her late 20s, quick genuine laugh',
  },
  us_woman_2: {
    gender: 'female',
    voiceId: 'en-us-cleo',
    languageCode: 'en-US',
    accentLabel: 'East Coast American',
    styleNote: 'warm expressive American woman, natural chatty energy',
  },
  us_woman_3: {
    gender: 'female',
    voiceId: 'en-us-fola',
    languageCode: 'en-US',
    accentLabel: 'Northwest American',
    styleNote: 'calm practical approachable American woman, friendly natural pacing',
  },
  uk_man: {
    gender: 'male',
    voiceId: 'en-gb-advisor-2',
    languageCode: 'en-GB',
    accentLabel: 'Manchester British',
    styleNote: 'easygoing Northern English man, warm humorous casual tone',
  },
  in_woman: {
    gender: 'female',
    voiceId: 'en-in-advisor-6',
    languageCode: 'en-IN',
    accentLabel: 'Indian English',
    styleNote: 'friendly warm 30-year-old Indian-English woman, clear lively phrasing',
  },
  au_woman: {
    gender: 'female',
    voiceId: 'en-au-podcaster-1',
    languageCode: 'en-AU',
    accentLabel: 'Australian English',
    styleNote: 'upbeat 28-year-old Australian woman, cheerful laid-back office banter',
  },
};

interface FallbackChatterTemplate {
  summary: string;
  speakers: Array<keyof typeof VOICE_PALETTE>;
  lines: Array<{ speakerIdx: number; text: string; gapMs?: number }>;
}

const BANK_OFFICE_SEED: {
  scenePrompt: string;
  voicePairs: Array<Array<keyof typeof VOICE_PALETTE>>;
  fallbacks: FallbackChatterTemplate[];
} = {
  scenePrompt:
    'Softly overheard background chatter inside a realistic local bank branch office: coworkers chatting casually between desks and meeting rooms, distant client phone calls, asking about compliance folders or account sheets, joking about coffee or Dave moving meetings, gentle laughter, and quick workplace interruptions.',
  voicePairs: [
    ['us_guy_1', 'us_woman_3'],
    ['us_deep_male', 'in_woman'],
    ['uk_man', 'us_woman_2'],
    ['us_guy_2', 'au_woman'],
    ['us_guy_3', 'us_woman_1'],
  ],
  fallbacks: [
    {
      summary: 'two bank colleagues down the hall joking about Dave rescheduling a meeting',
      speakers: ['us_guy_1', 'us_woman_3'],
      lines: [
        { speakerIdx: 0, text: 'Wait, did Dave seriously push the three o’clock review back again?', gapMs: 140 },
        { speakerIdx: 1, text: 'Yep, haha—classic Dave. Grab more coffee while we still have time!', gapMs: 130 },
        { speakerIdx: 0, text: 'Best news all morning honestly, meet you in conference room B.', gapMs: 0 },
      ],
    },
    {
      summary: 'coworkers walking past exchanging quick compliance folder questions',
      speakers: ['us_deep_male', 'in_woman'],
      lines: [
        { speakerIdx: 0, text: 'Hey, did you happen to see the signed compliance folder on the printer?', gapMs: 150 },
        { speakerIdx: 1, text: 'Oh yes, I put it right on your chair ten minutes ago!', gapMs: 130 },
        { speakerIdx: 0, text: 'Lifesaver—thanks so much!', gapMs: 0 },
      ],
    },
    {
      summary: 'colleagues laughing briefly near the breakroom coffee machine',
      speakers: ['uk_man', 'us_woman_2'],
      lines: [
        { speakerIdx: 0, text: 'Wait, who brought the maple donuts? Because I’ve already had two.', gapMs: 140 },
        { speakerIdx: 1, text: 'Haha, guilty—celebrating getting through Monday before noon!', gapMs: 130 },
        { speakerIdx: 0, text: 'You’re a hero, honestly.', gapMs: 0 },
      ],
    },
    {
      summary: 'a bank advisor wrapping up a distant phone call with a coworker checking in',
      speakers: ['us_guy_2', 'au_woman'],
      lines: [
        { speakerIdx: 0, text: 'Yep, I’ll double-check that wire confirmation and email it right over. Thanks for calling.', gapMs: 180 },
        { speakerIdx: 1, text: 'Hey—was that the Henderson account? You need the updated rate sheet?', gapMs: 130 },
        { speakerIdx: 0, text: 'Oh yeah, if it’s handy, toss it my way—appreciate it.', gapMs: 0 },
      ],
    },
    {
      summary: 'two colleagues chuckling over the jammed branch printer',
      speakers: ['us_guy_3', 'us_woman_1'],
      lines: [
        { speakerIdx: 0, text: 'Okay, who upset the printer this time? It says tray two again.', gapMs: 140 },
        { speakerIdx: 1, text: 'Haha, give it a gentle tap on the side—it works forty percent of the time.', gapMs: 140 },
        { speakerIdx: 0, text: 'Solid banking technology right there.', gapMs: 0 },
      ],
    },
    {
      summary: 'colleagues softly coordinating front desk coverage for lunch',
      speakers: ['us_woman_3', 'us_guy_1'],
      lines: [
        { speakerIdx: 0, text: 'Are you heading to lunch at twelve thirty or pushing till one?', gapMs: 130 },
        { speakerIdx: 1, text: 'Twelve thirty if you can cover the desk for twenty minutes.', gapMs: 130 },
        { speakerIdx: 0, text: 'Yeah, totally—just wave when you head out.', gapMs: 0 },
      ],
    },
    {
      summary: 'distant office banter about weekend plans across the desks',
      speakers: ['in_woman', 'us_guy_3'],
      lines: [
        { speakerIdx: 0, text: 'Did you end up hiking Saturday or did the rain win?', gapMs: 140 },
        { speakerIdx: 1, text: 'Haha, rain totally won—coffee shop and couch instead.', gapMs: 120 },
        { speakerIdx: 0, text: 'Honestly, that sounds even better.', gapMs: 0 },
      ],
    },
  ],
};

const MAX_CACHE_PER_ENV = 5;
const vignettePool = new Map<EnvironmentId, BackgroundChatterVignette[]>();
const inFlightGeneration = new Map<EnvironmentId, Promise<BackgroundChatterVignette | null>>();

function cleanSpokenText(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, '')
    .replace(/\|([^|]+)\|/g, '$1')
    .replace(/\[[^\]]+\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

async function generateSpontaneousChatterScript(
  speakerProfiles: ChatterSpeakerProfile[],
  timeoutMs = 2_800
): Promise<{
  summary: string;
  lines: Array<{ speakerIdx: number; text: string; gapMs: number }>;
} | null> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const ai = getStandardAiClient();
    const speakerGuide = speakerProfiles
      .map((s, idx) => `Speaker ${idx}: ${s.gender} (${s.accentLabel}, ${s.styleNote})`)
      .join('; ');

    const req = ai.interactions.create({
      model: SERVER_CONFIG.memoryModel,
      generation_config: { thinking_level: 'low' },
      input: [
        'Write a crisp, natural, overheard 3-line background conversation inside a realistic local bank branch office.',
        `Context: ${BANK_OFFICE_SEED.scenePrompt}`,
        `Speakers: ${speakerGuide}.`,
        'Rules: STRICTLY 3 short spontaneous spoken lines (~26 to 46 words total). Keep it authentic to a real bank office—soft workplace banter, brief light laughter ("haha"), quick questions about folders/schedules/coffee, or wrapping up a client phone call. English only. Zero brackets, zero stage tags, zero narration.',
      ].join('\n'),
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            summary: {
              type: 'string',
              description: 'Short 6-10 word plain description of who is chatting/laughing in the office.',
            },
            lines: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  speakerIdx: { type: 'integer' },
                  text: { type: 'string' },
                },
                required: ['speakerIdx', 'text'],
              },
            },
          },
          required: ['summary', 'lines'],
        },
      },
    });

    const timeoutPromise = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs);
    });
    const res = await Promise.race([req, timeoutPromise]);
    if (!res) return null;

    const parsed = JSON.parse(res.output_text?.trim() || '{}') as {
      summary?: string;
      lines?: Array<{ speakerIdx?: number; text?: string }>;
    };
    const valid = (parsed.lines ?? [])
      .filter(
        (l): l is { speakerIdx: number; text: string } =>
          typeof l.speakerIdx === 'number' &&
          l.speakerIdx >= 0 &&
          l.speakerIdx < speakerProfiles.length &&
          typeof l.text === 'string'
      )
      .map((l) => ({
        speakerIdx: l.speakerIdx,
        text: cleanSpokenText(l.text),
        gapMs: 120 + Math.floor(Math.random() * 90),
      }))
      .filter((l) => l.text.length >= 6)
      .slice(0, 4);

    if (valid.length >= 2 && new Set(valid.map((v) => v.speakerIdx)).size >= 2) {
      return {
        summary: cleanSpokenText(parsed.summary || 'colleagues chatting quietly in the office'),
        lines: valid,
      };
    }
    return null;
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function synthesizeOneTurnPcm(params: {
  profile: ChatterSpeakerProfile;
  text: string;
  timeoutMs?: number;
}): Promise<Buffer | null> {
  const attempt = async (includeLang: boolean): Promise<Buffer | null> => {
    const liveAi = getLiveAiClient();
    const chunks: Buffer[] = [];
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    let maxTimer: ReturnType<typeof setTimeout> | null = null;
    let sessionRef: Awaited<ReturnType<typeof liveAi.live.connect>> | null = null;
    let settled = false;

    await new Promise<void>((resolve) => {
      const done = () => {
        if (settled) return;
        settled = true;
        if (idleTimer) clearTimeout(idleTimer);
        if (maxTimer) clearTimeout(maxTimer);
        try {
          sessionRef?.close();
        } catch {
          // ignore
        }
        resolve();
      };

      maxTimer = setTimeout(done, params.timeoutMs ?? 16_000);
      idleTimer = setTimeout(done, 9_500);

      liveAi.live
        .connect({
          model: SERVER_CONFIG.liveModel,
          config: {
            responseModalities: [Modality.AUDIO],
            temperature: 1.06,
            thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
            speechConfig: {
              ...(includeLang
                ? { languageCode: params.profile.languageCode || ENGLISH_LOCALE }
                : {}),
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: params.profile.voiceId },
              },
            },
            systemInstruction: `Speak ONLY in English. You are a real coworker in a calm local bank office (${params.profile.styleNote}). Speak ONLY the exact quoted line naturally at a relaxed indoor office volume, with brief natural chuckles if written, and zero extra words before or after.`,
          },
          callbacks: {
            onmessage: (message: LiveServerMessage) => {
              const content = message.serverContent;
              if (!content) return;
              for (const part of content.modelTurn?.parts ?? []) {
                if (part.inlineData?.data && !settled) {
                  chunks.push(Buffer.from(part.inlineData.data, 'base64'));
                  if (idleTimer) clearTimeout(idleTimer);
                  idleTimer = setTimeout(done, 2_500);
                }
              }
              if (content.turnComplete) done();
            },
            onerror: () => done(),
            onclose: () => done(),
          },
        })
        .then((sess) => {
          sessionRef = sess;
          if (settled) {
            try {
              sess.close();
            } catch {
              // ignore
            }
            return;
          }
          sess.sendClientContent({
            turns: [
              {
                role: 'user',
                parts: [
                  {
                    text: `Speak ONLY this exact line aloud softly and casually (${params.profile.styleNote}): "${params.text}"`,
                  },
                ],
              },
            ],
            turnComplete: true,
          });
        })
        .catch(() => done());
    });

    if (chunks.length === 0) return null;
    return Buffer.concat(chunks);
  };

  const first = await attempt(true);
  if (first && first.length >= 4800) return first;
  const retry = await attempt(false);
  if (retry && retry.length >= 4800) return retry;
  return null;
}

async function createChatterVignette(
  envId: EnvironmentId
): Promise<BackgroundChatterVignette | null> {
  const useFallbackScript = Math.random() < 0.4;
  const fallback =
    BANK_OFFICE_SEED.fallbacks[
      Math.floor(Math.random() * BANK_OFFICE_SEED.fallbacks.length)
    ];

  const pairKeys = useFallbackScript
    ? fallback.speakers
    : BANK_OFFICE_SEED.voicePairs[
        Math.floor(Math.random() * BANK_OFFICE_SEED.voicePairs.length)
      ];

  const panOffsets = [-0.36, 0.34];
  const speakerProfiles: ChatterSpeakerProfile[] = pairKeys.map((key, idx) => {
    const base = VOICE_PALETTE[key] ?? VOICE_PALETTE.us_guy_1;
    return {
      ...base,
      id: key,
      panOffset: panOffsets[idx] ?? 0,
    };
  });

  let script = useFallbackScript
    ? null
    : await generateSpontaneousChatterScript(speakerProfiles, 2_800);

  if (!script) {
    script = {
      summary: fallback.summary,
      lines: fallback.lines.map((l) => ({
        speakerIdx: Math.min(l.speakerIdx, speakerProfiles.length - 1),
        text: l.text,
        gapMs: l.gapMs ?? 130,
      })),
    };
  }

  const pcmBuffers = await Promise.all(
    script.lines.map((line) =>
      synthesizeOneTurnPcm({
        profile: speakerProfiles[line.speakerIdx],
        text: line.text,
      })
    )
  );

  const turns: ChatterTurnAudio[] = [];
  let totalBytes = 0;
  for (let i = 0; i < script.lines.length; i++) {
    const buf = pcmBuffers[i];
    if (!buf || buf.length < 4800) continue;
    const prof = speakerProfiles[script.lines[i].speakerIdx];
    totalBytes += buf.length;
    turns.push({
      speakerIdx: script.lines[i].speakerIdx,
      gender: prof.gender,
      accent: prof.accentLabel,
      panOffset: prof.panOffset,
      gapMs: script.lines[i].gapMs,
      text: script.lines[i].text,
      pcm24kBase64: buf.toString('base64'),
    });
  }

  if (turns.length < 2) return null;

  const durationMs =
    Math.round((totalBytes / 48_000) * 1000) +
    turns.reduce((acc, t) => acc + t.gapMs, 0);

  return {
    id: `${envId}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    envId,
    summary: script.summary,
    turns,
    durationMs,
    createdAt: Date.now(),
  };
}

function enqueuePoolRefill(envId: EnvironmentId): void {
  const current = vignettePool.get(envId) ?? [];
  if (current.length >= MAX_CACHE_PER_ENV || inFlightGeneration.has(envId)) {
    return;
  }
  const job = createChatterVignette(envId)
    .then((v) => {
      if (v) {
        const list = vignettePool.get(envId) ?? [];
        vignettePool.set(envId, [...list, v].slice(-MAX_CACHE_PER_ENV));
      }
      return v;
    })
    .catch(() => null)
    .finally(() => {
      inFlightGeneration.delete(envId);
    });
  inFlightGeneration.set(envId, job);
}

export async function getBackgroundChatterVignette(
  rawEnvId: unknown,
  excludeIds: string[] = []
): Promise<BackgroundChatterVignette | null> {
  const envId = sanitizeEnvironmentId(rawEnvId);
  const excluded = new Set(excludeIds);
  const pool = vignettePool.get(envId) ?? [];
  const candidateIdx = pool.findIndex((item) => !excluded.has(item.id));

  if (candidateIdx !== -1) {
    const picked = pool[candidateIdx];
    const remaining = [...pool.slice(0, candidateIdx), ...pool.slice(candidateIdx + 1)];
    if (remaining.length >= MAX_CACHE_PER_ENV - 1) {
      vignettePool.set(envId, remaining);
    } else {
      vignettePool.set(envId, [...remaining, picked]);
    }
    enqueuePoolRefill(envId);
    return picked;
  }

  if (pool.length > 0) {
    enqueuePoolRefill(envId);
    return pool[0];
  }

  const activeJob = inFlightGeneration.get(envId);
  if (activeJob) {
    return await activeJob;
  }

  const job = createChatterVignette(envId)
    .then((v) => {
      if (v) {
        const list = vignettePool.get(envId) ?? [];
        vignettePool.set(envId, [...list, v].slice(-MAX_CACHE_PER_ENV));
      }
      return v;
    })
    .catch(() => null)
    .finally(() => {
      inFlightGeneration.delete(envId);
    });
  inFlightGeneration.set(envId, job);

  const generated = await job;
  enqueuePoolRefill(envId);
  return generated;
}

export function warmBackgroundChatter(rawEnvId?: unknown): void {
  const envId = sanitizeEnvironmentId(rawEnvId);
  enqueuePoolRefill(envId);
}
