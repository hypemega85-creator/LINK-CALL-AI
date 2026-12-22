import {
  GoogleGenAI,
  LiveServerMessage,
  Modality,
  ThinkingLevel,
} from '@google/genai';
import {
  ENGLISH_LOCALE,
  ENGLISH_ONLY_SYSTEM_RULE,
  sanitizeEnglishOutput,
} from '../src/utils/englishOnly.ts';
import {
  buildExpressiveTtsPlan,
  stripMarkupForDisplay,
  type VocalBurstTag,
} from '../src/utils/vocalExpression.ts';
import { getLiveAiClient, PERSONA_PRESETS, SERVER_CONFIG } from './config.ts';

let cachedAudioAiClient: GoogleGenAI | null = null;

function getAudioAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }
  if (!cachedAudioAiClient) {
    // Dedicated v1beta client for Gemini 3.8 TTS streaming PCM & speech_metadata
    cachedAudioAiClient = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedAudioAiClient;
}

const FLAGSHIP_TTS_MODEL = 'gemini-3.8-flash-tts';
const EXPRESSIVE_LIVE_MODEL = SERVER_CONFIG.liveModel;
const FAST_NEURAL_TTS_MODEL = 'gemini-3.8-flash-lite-tts';

// Avoid stalling every request against the flagship model after a 429 free-tier quota response
const FLAGSHIP_COOLDOWN_MS = 5 * 60 * 1000;
let flagshipCooldownUntil = 0;

function sanitizeVoiceId(raw?: unknown): string {
  if (typeof raw !== 'string') return SERVER_CONFIG.defaultVoiceId;
  const trimmed = raw.trim();
  if (!/^[A-Za-z0-9_-]{2,64}$/.test(trimmed)) {
    return SERVER_CONFIG.defaultVoiceId;
  }
  return trimmed;
}

function sanitizePersona(raw?: unknown): string {
  if (typeof raw === 'string' && raw in PERSONA_PRESETS) {
    return raw;
  }
  return SERVER_CONFIG.defaultPersonaId;
}

function adaptTextForLiteTts(
  cleanText: string,
  primaryTag?: VocalBurstTag
): string {
  const base = stripMarkupForDisplay(cleanText);
  if (!base) return '';
  if (primaryTag === 'cough' && !/\bsorry\b/i.test(base)) {
    return `Sorry... ${base}`;
  }
  if (
    (primaryTag === 'laugh' ||
      primaryTag === 'giggle' ||
      primaryTag === 'chuckle') &&
    !/^(?:haha|hehe)/i.test(base)
  ) {
    return `Haha, ${base.charAt(0).toLowerCase()}${base.slice(1)}`;
  }
  if (primaryTag === 'sigh' && !/^(?:ugh|hmm|oh|well|mm)/i.test(base)) {
    return `Hmm... ${base}`;
  }
  return base;
}

/**
 * Tier 2 expressive streaming via gemini-4-live so Elizabeth preserves her exact
 * live voice identity, real giggles, whispers, sleepy/excited tone shifts, emotional
 * trembling, natural breathing, and self-corrections.
 */
async function streamExpressiveViaLiveVoice(params: {
  text: string;
  voiceName: string;
  deliveryCue: string;
  signal?: AbortSignal;
  onChunk: (base64Pcm24k: string) => void;
}): Promise<number> {
  const liveAi = getLiveAiClient();
  let chunks = 0;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let maxTimer: ReturnType<typeof setTimeout> | null = null;

  const connectLive = (includeLanguageLock: boolean, finish: () => void) =>
    liveAi.live.connect({
      model: EXPRESSIVE_LIVE_MODEL,
      config: {
        responseModalities: [Modality.AUDIO],
        temperature: 1.15,
        thinkingConfig: {
          thinkingLevel: ThinkingLevel.MINIMAL,
        },
        speechConfig: {
          ...(includeLanguageLock ? { languageCode: ENGLISH_LOCALE } : {}),
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: params.voiceName },
          },
        },
        systemInstruction: `${ENGLISH_ONLY_SYSTEM_RULE} You are Elizabeth Wilson ("Liz"), a real 29-year-old American woman from Denver. Speak ONLY the exact quoted line asked of you with genuine vocal emotion, relaxed American contractions, natural breathing, smiling/whispering/sleepy/excited/trembling texture as fitting, and ZERO extra intro or commentary.`,
      },
      callbacks: {
        onmessage: (message: LiveServerMessage) => {
          const content = message.serverContent;
          if (!content) return;
          for (const part of content.modelTurn?.parts ?? []) {
            if (part.inlineData?.data && !params.signal?.aborted) {
              chunks += 1;
              params.onChunk(part.inlineData.data);
              if (idleTimer) clearTimeout(idleTimer);
              idleTimer = setTimeout(finish, 3_200);
            }
          }
          if (content.turnComplete) {
            finish();
          }
        },
        onerror: () => finish(),
        onclose: () => finish(),
      },
    });

  await new Promise<void>(async (resolve) => {
    let settled = false;
    let sessionRef: Awaited<ReturnType<typeof liveAi.live.connect>> | null =
      null;
    let onAbort: (() => void) | null = null;

    const finish = () => {
      if (settled) return;
      settled = true;
      if (idleTimer) clearTimeout(idleTimer);
      if (maxTimer) clearTimeout(maxTimer);
      if (params.signal && onAbort) {
        params.signal.removeEventListener('abort', onAbort);
      }
      try {
        sessionRef?.close();
      } catch {
        // ignore
      }
      resolve();
    };

    onAbort = () => finish();
    if (params.signal) {
      if (params.signal.aborted) {
        finish();
        return;
      }
      params.signal.addEventListener('abort', onAbort, { once: true });
    }
    maxTimer = setTimeout(finish, 14_000);

    try {
      try {
        sessionRef = await connectLive(true, finish);
      } catch {
        sessionRef = await connectLive(false, finish);
      }

      if (settled || params.signal?.aborted) {
        finish();
        return;
      }

      idleTimer = setTimeout(finish, 3_200);
      sessionRef.sendClientContent({
        turns: [
          {
            role: 'user',
            parts: [
              {
                text: `Speak ONLY this exact line vocally (${params.deliveryCue})—no extra words before or after: "${params.text}"`,
              },
            ],
          },
        ],
        turnComplete: true,
      });
    } catch {
      finish();
    }
  });

  return chunks;
}

export interface StreamTtsOptions {
  text: string;
  voiceName?: unknown;
  personaId?: unknown;
  environmentId?: unknown;
  recentTags?: unknown;
  signal?: AbortSignal;
  onChunk: (base64Pcm24k: string) => void;
}

export async function streamExpressiveTts(
  options: StreamTtsOptions
): Promise<{
  usedTag?: string;
  voiceName: string;
  chunks: number;
  model: string;
}> {
  const audioAi = getAudioAiClient();
  const cleanEnglish = sanitizeEnglishOutput(options.text);
  if (!cleanEnglish) {
    return {
      voiceName: sanitizeVoiceId(options.voiceName),
      chunks: 0,
      model: EXPRESSIVE_LIVE_MODEL,
    };
  }

  const voiceName = sanitizeVoiceId(options.voiceName);
  const personaId = sanitizePersona(options.personaId);
  const recentTags = Array.isArray(options.recentTags)
    ? options.recentTags
        .filter((t): t is string => typeof t === 'string')
        .slice(-4)
    : [];

  const envShortHint =
    'seated at a realistic local bank branch office with softly muted background coworkers, typing, and occasional distant phones';

  const plan = buildExpressiveTtsPlan(cleanEnglish, {
    recentTags,
    personaId,
    environmentHint: envShortHint,
  });

  const enrichedStyle = `${plan.style}; real casual 29-year-old American woman, natural pitch swings, relaxed contractions, soft breathing, unscripted everyday phone rhythm—not a narrator or AI assistant`;

  const runModelStream = async (
    model: string,
    selectedVoice: string,
    spokenText: string,
    emitChunk: (data: string) => void
  ) => {
    const stream = await audioAi.interactions.create({
      model,
      input: [
        {
          type: 'text',
          text: spokenText,
          annotations: [
            {
              type: 'speech_metadata',
              style: enrichedStyle,
            },
          ],
        },
      ],
      response_format: { type: 'audio' },
      generation_config: {
        speech_config: [
          {
            language: ENGLISH_LOCALE,
            voice: selectedVoice,
          },
        ],
      },
      stream: true,
      store: false,
    });

    let chunks = 0;
    for await (const event of stream) {
      if (options.signal?.aborted) break;
      if (
        event.event_type === 'step.delta' &&
        event.delta?.type === 'audio' &&
        event.delta?.data
      ) {
        chunks += 1;
        emitChunk(event.delta.data);
      }
    }
    return chunks;
  };

  const runWithVoiceFallback = async (
    model: string,
    spokenText: string,
    emitChunk: (data: string) => void
  ): Promise<{ chunks: number; finalVoice: string }> => {
    try {
      const chunks = await runModelStream(
        model,
        voiceName,
        spokenText,
        emitChunk
      );
      return { chunks, finalVoice: voiceName };
    } catch (err) {
      if (options.signal?.aborted) {
        return { chunks: 0, finalVoice: voiceName };
      }
      const msg = err instanceof Error ? err.message : '';
      const isVoiceError = /voice|not found|invalid/i.test(msg);
      if (isVoiceError && voiceName !== SERVER_CONFIG.defaultVoiceId) {
        const chunks = await runModelStream(
          model,
          SERVER_CONFIG.defaultVoiceId,
          spokenText,
          emitChunk
        );
        return { chunks, finalVoice: SERVER_CONFIG.defaultVoiceId };
      }
      throw err;
    }
  };

  // Tier 1: Flagship gemini-3.8-flash-tts (true <laugh>/<giggle>/<sigh>/<cough>/<sob> vocal bursts)
  if (Date.now() >= flagshipCooldownUntil) {
    let flagshipTimer: ReturnType<typeof setTimeout> | null = null;
    let flagshipSuperseded = false;
    let flagshipStartedStreaming = false;
    const clearFlagshipTimer = () => {
      if (flagshipTimer) {
        clearTimeout(flagshipTimer);
        flagshipTimer = null;
      }
    };
    try {
      const attempt = runWithVoiceFallback(
        FLAGSHIP_TTS_MODEL,
        plan.taggedText,
        (data) => {
          if (flagshipSuperseded) return;
          if (!flagshipStartedStreaming) {
            flagshipStartedStreaming = true;
            clearFlagshipTimer();
          }
          options.onChunk(data);
        }
      );
      const timeoutGuard = new Promise<never>((_resolve, reject) => {
        flagshipTimer = setTimeout(() => {
          if (!flagshipStartedStreaming) {
            flagshipSuperseded = true;
            reject(new Error('Flagship TTS attempt timed out'));
          }
        }, 2_600);
      });
      attempt.catch(() => {});
      const { chunks, finalVoice } = await Promise.race([
        attempt,
        timeoutGuard,
      ]);
      if (chunks > 0 || options.signal?.aborted) {
        return {
          usedTag: plan.primaryTag,
          voiceName: finalVoice,
          chunks,
          model: FLAGSHIP_TTS_MODEL,
        };
      }
    } catch (err) {
      if (options.signal?.aborted) {
        return {
          usedTag: plan.primaryTag,
          voiceName,
          chunks: 0,
          model: FLAGSHIP_TTS_MODEL,
        };
      }
      const msg = err instanceof Error ? err.message : '';
      if (/429|rate limit|resource_exhausted|quota|timed out/i.test(msg)) {
        flagshipCooldownUntil = Date.now() + FLAGSHIP_COOLDOWN_MS;
      }
      if (flagshipStartedStreaming) {
        return {
          usedTag: plan.primaryTag,
          voiceName,
          chunks: 0,
          model: FLAGSHIP_TTS_MODEL,
        };
      }
    } finally {
      clearFlagshipTimer();
    }
  }

  // Tier 2: Genuinely expressive gemini-4-live streaming preserving exact female voice identity,
  // real whispers, giggles, sleepy/excited shifts, emotional trembling, breathing, and slips
  const liveChunks = await streamExpressiveViaLiveVoice({
    text: stripMarkupForDisplay(cleanEnglish),
    voiceName,
    deliveryCue: plan.deliveryCue,
    signal: options.signal,
    onChunk: options.onChunk,
  });
  if (liveChunks > 0 || options.signal?.aborted) {
    return {
      usedTag: plan.primaryTag,
      voiceName,
      chunks: liveChunks,
      model: EXPRESSIVE_LIVE_MODEL,
    };
  }

  // Tier 3: Fast neural safety backup
  const liteText = adaptTextForLiteTts(cleanEnglish, plan.primaryTag);
  const { chunks, finalVoice } = await runWithVoiceFallback(
    FAST_NEURAL_TTS_MODEL,
    liteText,
    options.onChunk
  );

  return {
    usedTag: plan.primaryTag,
    voiceName: finalVoice,
    chunks,
    model: FAST_NEURAL_TTS_MODEL,
  };
}

export async function generateExpressivePreview(
  rawVoiceName?: unknown,
  rawPersonaId?: unknown,
  rawEnvironmentId?: unknown
): Promise<{
  audio: string;
  mimeType: string;
  voiceName: string;
  model: string;
}> {
  const pcmChunks: Buffer[] = [];
  const sampleLine =
    "Haha, hey—it's Elizabeth Wilson. Just taking a quick breather at my desk.";

  const { voiceName, model } = await streamExpressiveTts({
    text: sampleLine,
    voiceName: rawVoiceName,
    personaId: rawPersonaId,
    environmentId: rawEnvironmentId,
    onChunk: (base64) => {
      pcmChunks.push(Buffer.from(base64, 'base64'));
    },
  });

  if (pcmChunks.length === 0) {
    throw new Error('Expressive voice preview returned no audio.');
  }

  return {
    audio: Buffer.concat(pcmChunks).toString('base64'),
    mimeType: 'audio/pcm;rate=24000',
    voiceName,
    model,
  };
}
