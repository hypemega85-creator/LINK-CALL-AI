import { ENVIRONMENT_MAP, type EnvironmentId } from '../config/environments';
import { apiUrl } from '../config/runtimeConfig';
import {
  ENGLISH_LOCALE,
  isEnglishLangTag,
  sanitizeEnglishOutput,
} from './englishOnly';
import type { VoiceAudioEngine } from './audioEngine';
import {
  cleanTextForBrowserFallback,
  stripMarkupForDisplay,
} from './vocalExpression';

export interface ProsodySegment {
  text: string;
  pitch: number;
  rate: number;
  volumeScale: number;
  pauseAfterMs: number;
}

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

function splitIntoClauses(rawText: string): string[] {
  const cleaned = cleanTextForBrowserFallback(rawText);
  if (!cleaned) return [];

  // Keep natural sentences flowing instead of chopping every comma into robotic dead-air gaps
  const parts = cleaned
    .replace(/([.!?…]+)(\s+|$)/g, '$1\u0001')
    .replace(/(—|\s--\s)(\s*)/g, '—\u0001')
    .split('\u0001')
    .map((p) => p.trim())
    .filter(Boolean);

  const merged: string[] = [];
  for (const part of parts) {
    const words = part.split(/\s+/).filter(Boolean).length;
    if (
      merged.length > 0 &&
      words <= 2 &&
      !/(?:\.\.\.|…|[?!])$/.test(merged[merged.length - 1]) &&
      merged[merged.length - 1].length < 40
    ) {
      merged[merged.length - 1] = `${merged[merged.length - 1]} ${part}`;
    } else {
      merged.push(part);
    }
  }

  return merged;
}

export function buildProsodySegments(
  rawText: string,
  jitterFn: () => number = Math.random,
  environmentId: EnvironmentId = 'office-meeting'
): ProsodySegment[] {
  const clauses = splitIntoClauses(rawText);
  if (clauses.length === 0) return [];
  const envShift = ENVIRONMENT_MAP[environmentId]?.prosodyShift ?? {
    pitchOffset: 0,
    rateOffset: 0,
    volumeScale: 1,
  };

  return clauses.map((clause, index) => {
    const isLast = index === clauses.length - 1;
    const lower = clause.toLowerCase();
    const wordCount = clause.split(/\s+/).filter(Boolean).length;

    let pitch = 1.07;
    let rate = 1.01;
    let volumeScale = 0.97;
    let pauseAfterMs = 0;

    const isQuietSelfTalk =
      /\b(?:where(?:'d| did) i put|okay liz|focus\.\.\.|what was i|oh,?\s*right there|note to self|under my breath)\b/i.test(
        lower
      );
    const isDistantSpeech =
      /\b(?:grabbing my mug|reaching for my|across the desk|stepped back|—oh hey|—yeah,?\s*he's in)\b/i.test(
        lower
      );
    const isBusyMultitask =
      /\b(?:sec[—–\s]+just|just signing|busy morning|hang on,?\s*reaching)\b/i.test(
        lower
      );
    const isWhisperOrShy =
      /\b(?:between us|shh+|quietly|don't tell|making me blush|a little shy|secretly|come here|caught me off guard)\b/i.test(
        lower
      );
    const isSleepy =
      /\b(?:half asleep|sleepy|need a nap|brain is fried|barely awake|bedtime|don't yawn)\b/i.test(
        lower
      );
    const isSelfCorrection =
      /\b(?:actually no|scratch that|changed my mind|wait[—–,\s]+no|actually wait|i meant[—–,\s]+|no wait|what was i saying)\b/i.test(
        lower
      );
    const isUpsetOrHurt =
      /\b(?:that kinda hurt|actually hurt|rubbed me the wrong way|talked to like that|not in the mood|crossed a line|pretty harsh|wasn't fair)\b/i.test(
        lower
      );
    const isDisappointed =
      /\b(?:that (?:kinda|really) sucks|aw[.…,\s]+man|was really hoping|what a bummer|oh man, really|fell through)\b/i.test(
        lower
      );
    const isReluctant =
      /\b(?:kinda hesitant|honestly i dunno|not really thrilled|i'm not sure about|well\.\.\.\s*maybe|ehh?\s*i dunno)\b/i.test(
        lower
      );
    const isReassurance =
      /\b(?:take a breath|you're gonna be okay|you've got this|don't stress|we'll figure it out|it's gonna work out|you're okay)\b/i.test(
        lower
      );
    const isAwkwardOrTeasePause =
      /\b(?:really now\??|sure it was|sure you did|well that got awkward|sounded way less weird|yikes)\b/i.test(
        lower
      );
    const isTenderEmotional =
      /\b(?:daniel|broke my heart|still stings|tearing up|misty|give me a second|drifted away|completely alone|tear up|hard to talk|lonely|heartbreak)\b/i.test(
        lower
      );
    const isCoughApology =
      /\b(?:quick cough|excuse me|tickle in my throat|noisy printer|dropped my pen)\b/i.test(
        lower
      );
    const isHesitation =
      /^(?:hmm+|uhm+|umm+|er+|well|let's see|let me think)\b/i.test(lower) ||
      /(?:\.\.\.|…)$/.test(clause);
    const isQuestion = /\?$/.test(clause);
    const isLaughOrExcite =
      /\b(?:haha+|hehe+|oh god|ooh+|yay|love that|oh wow|no way|awesome|amazing|seriously|omg|so excited)\b/i.test(
        lower
      ) || /!$/.test(clause);
    const isEmpathyOrSoft =
      /\b(?:ugh+|aw+|aww+|oh man|i'm sorry|sorry|heavy|tired|rough|honestly|yeah i feel)\b/i.test(
        lower
      );
    const isQuickReaction =
      wordCount <= 4 &&
      /^(?:oh|wait|no way|honestly|actually|okay|right|stop)\b/i.test(lower);

    if (isQuietSelfTalk) {
      pitch = 1.01;
      rate = 1.05;
      volumeScale = 0.58;
      pauseAfterMs = isLast ? 0 : 210;
    } else if (isDistantSpeech) {
      pitch = 1.04;
      rate = 1.03;
      volumeScale = 0.62;
      pauseAfterMs = isLast ? 0 : 180;
    } else if (isBusyMultitask) {
      pitch = 1.09;
      rate = 1.07;
      volumeScale = 0.94;
      pauseAfterMs = isLast ? 0 : 150;
    } else if (isWhisperOrShy) {
      pitch = 1.04;
      rate = 0.9;
      volumeScale = 0.72;
      pauseAfterMs = isLast ? 0 : 240;
    } else if (isSleepy) {
      pitch = 0.99;
      rate = 0.87;
      volumeScale = 0.82;
      pauseAfterMs = isLast ? 0 : 290;
    } else if (isSelfCorrection) {
      pitch = 1.08;
      rate = 1.02;
      volumeScale = 0.95;
      pauseAfterMs = isLast ? 0 : 185;
    } else if (isUpsetOrHurt) {
      pitch = 0.96;
      rate = 0.92;
      volumeScale = 0.88;
      pauseAfterMs = isLast ? 0 : 320;
    } else if (isDisappointed) {
      pitch = 0.96;
      rate = 0.88;
      volumeScale = 0.85;
      pauseAfterMs = isLast ? 0 : 300;
    } else if (isReluctant) {
      pitch = 1.0;
      rate = 0.87;
      volumeScale = 0.87;
      pauseAfterMs = isLast ? 0 : 280;
    } else if (isReassurance) {
      pitch = 1.0;
      rate = 0.92;
      volumeScale = 0.91;
      pauseAfterMs = isLast ? 0 : 240;
    } else if (isAwkwardOrTeasePause) {
      pitch = 1.03;
      rate = 0.94;
      volumeScale = 0.92;
      pauseAfterMs = isLast ? 0 : 320;
    } else if (isTenderEmotional) {
      pitch = 0.98;
      rate = 0.87;
      volumeScale = 0.83;
      pauseAfterMs = isLast ? 0 : 380;
    } else if (isCoughApology) {
      pitch = 1.01;
      rate = 0.96;
      volumeScale = 0.86;
      pauseAfterMs = isLast ? 0 : 230;
    } else if (isHesitation) {
      pitch = 1.02;
      rate = 0.9;
      volumeScale = 0.89;
      pauseAfterMs = isLast ? 0 : 260;
    } else if (isLaughOrExcite && isQuestion) {
      pitch = 1.16;
      rate = 1.07;
      volumeScale = 1.0;
      pauseAfterMs = isLast ? 0 : 180;
    } else if (isLaughOrExcite) {
      pitch = 1.14;
      rate = 1.07;
      volumeScale = 1.0;
      pauseAfterMs = isLast ? 0 : 170;
    } else if (isQuestion) {
      pitch = 1.13;
      rate = 1.03;
      volumeScale = 0.98;
      pauseAfterMs = isLast ? 0 : 195;
    } else if (isEmpathyOrSoft) {
      pitch = 1.01;
      rate = 0.92;
      volumeScale = 0.88;
      pauseAfterMs = isLast ? 0 : 240;
    } else if (isQuickReaction) {
      pitch = 1.12;
      rate = 1.06;
      volumeScale = 0.99;
      pauseAfterMs = isLast ? 0 : 130;
    } else if (!isLast) {
      if (clause.endsWith(',')) pauseAfterMs = 95;
      else if (clause.endsWith('—')) pauseAfterMs = 150;
      else pauseAfterMs = 195;
    }

    // Subtle organic human jitter so consecutive clauses never feel robotic
    const pitchJitter = (jitterFn() - 0.5) * 0.036;
    const rateJitter = (jitterFn() - 0.5) * 0.05;

    return {
      text: clause,
      pitch: Number(
        clamp(pitch + envShift.pitchOffset + pitchJitter, 0.92, 1.21).toFixed(3)
      ),
      rate: Number(
        clamp(rate + envShift.rateOffset + rateJitter, 0.81, 1.15).toFixed(3)
      ),
      volumeScale: Number(
        clamp(volumeScale * envShift.volumeScale, 0.54, 1.0).toFixed(3)
      ),
      pauseAfterMs,
    };
  });
}

export interface ServerTtsConfig {
  audioEngine: VoiceAudioEngine;
  getVoiceId: () => string;
  getPersonaId: () => string;
  canUseServerTts: () => boolean;
}

export class OfflineSpeechEngine {
  private volume = 0.85;
  private speakerEnabled = true;
  private environmentId: EnvironmentId = 'office-meeting';
  private isSpeaking = false;
  private activeUtterance: SpeechSynthesisUtterance | null = null;
  private activeTimer: number | null = null;
  private activeAbort: AbortController | null = null;
  private usingServerPcm = false;
  private recentTags: string[] = [];
  private serverTtsConfig: ServerTtsConfig | null = null;
  private onSpeakingChange: ((speaking: boolean) => void) | null = null;
  private speechGeneration = 0;
  private selectedVoiceUri: string | null = null;

  configureServerTts(config: ServerTtsConfig | null): void {
    this.serverTtsConfig = config;
  }

  setEnvironment(envId: EnvironmentId): void {
    this.environmentId = envId;
  }

  setOnSpeakingChange(cb: ((speaking: boolean) => void) | null): void {
    this.onSpeakingChange = cb;
  }

  setVolume(percent: number): void {
    const clamped = Math.min(100, Math.max(0, Number.isFinite(percent) ? percent : 85));
    this.volume = clamped / 100;
  }

  setSpeakerEnabled(enabled: boolean): void {
    this.speakerEnabled = enabled;
    if (!enabled && this.isSpeaking) {
      this.stop();
    }
  }

  isCurrentlySpeaking(): boolean {
    return this.isSpeaking;
  }

  private pickFemaleEnglishVoice(): SpeechSynthesisVoice | null {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      return null;
    }
    const voices = window.speechSynthesis.getVoices();
    if (!voices || voices.length === 0) return null;

    if (this.selectedVoiceUri) {
      const existing = voices.find(
        (v) => v.voiceURI === this.selectedVoiceUri && isEnglishLangTag(v.lang)
      );
      if (existing) return existing;
      this.selectedVoiceUri = null;
    }

    const englishVoices = voices.filter((v) => isEnglishLangTag(v.lang));
    if (englishVoices.length === 0) {
      return null;
    }

    const usEnglishVoices = englishVoices.filter((v) =>
      v.lang.toLowerCase().startsWith('en-us')
    );
    const pool = usEnglishVoices.length > 0 ? usEnglishVoices : englishVoices;

    const preferredPatterns = [
      /google us english/i,
      /samantha|ava|allison|victoria|karen|tessa/i,
      /aria|jenny|zira|michelle|natasha|libby|sonia/i,
      /female|woman/i,
      /en-us/i,
    ];

    let chosen: SpeechSynthesisVoice | null = null;
    for (const pattern of preferredPatterns) {
      const match = pool.find((v) => pattern.test(`${v.name} ${v.lang}`));
      if (match) {
        chosen = match;
        break;
      }
    }

    if (!chosen) {
      chosen = pool.find((v) => v.localService) ?? pool[0] ?? null;
    }

    if (chosen) {
      this.selectedVoiceUri = chosen.voiceURI;
    }
    return chosen;
  }

  private waitPause(ms: number, myGen: number): Promise<boolean> {
    if (ms <= 0 || this.speechGeneration !== myGen) {
      return Promise.resolve(this.speechGeneration === myGen);
    }
    return new Promise((resolve) => {
      this.activeTimer = window.setTimeout(() => {
        this.activeTimer = null;
        resolve(this.speechGeneration === myGen);
      }, ms);
    });
  }

  private speakSegment(
    segment: ProsodySegment,
    voice: SpeechSynthesisVoice | null,
    myGen: number
  ): Promise<void> {
    if (this.speechGeneration !== myGen) return Promise.resolve();

    return new Promise((resolve) => {
      const synth = window.speechSynthesis;
      const utterance = new SpeechSynthesisUtterance(segment.text);
      if (voice && isEnglishLangTag(voice.lang)) {
        utterance.voice = voice;
      }
      utterance.lang =
        voice && isEnglishLangTag(voice.lang) ? voice.lang : ENGLISH_LOCALE;
      utterance.volume = this.speakerEnabled
        ? Math.min(1, this.volume * segment.volumeScale)
        : 0;
      utterance.rate = segment.rate;
      utterance.pitch = segment.pitch;

      let settled = false;
      const safetyTimeout = window.setTimeout(() => {
        finish();
      }, Math.max(3500, segment.text.length * 140));

      const finish = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(safetyTimeout);
        if (this.activeUtterance === utterance) {
          this.activeUtterance = null;
        }
        resolve();
      };

      utterance.onend = finish;
      utterance.onerror = finish;

      this.activeUtterance = utterance;
      try {
        synth.speak(utterance);
      } catch {
        finish();
      }
    });
  }

  private async trySpeakViaServerTts(
    cleanText: string,
    myGen: number
  ): Promise<boolean> {
    const cfg = this.serverTtsConfig;
    if (!cfg || !cfg.canUseServerTts() || !this.speakerEnabled || this.volume === 0) {
      return false;
    }

    const abort = new AbortController();
    this.activeAbort = abort;
    let receivedAudio = false;
    let resolvePlaybackDone: (() => void) | null = null;
    const playbackDone = new Promise<void>((resolve) => {
      resolvePlaybackDone = resolve;
    });

    try {
      await cfg.audioEngine.initPlaybackOnUserGesture();
      if (this.speechGeneration !== myGen || abort.signal.aborted) {
        return true;
      }

      const response = await fetch(apiUrl('/api/tts/stream'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: cleanText,
          voiceName: cfg.getVoiceId(),
          personaId: cfg.getPersonaId(),
          environmentId: this.environmentId,
          recentTags: this.recentTags.slice(-3),
        }),
        signal: abort.signal,
      });

      if (!response.ok || !response.body) {
        return false;
      }

      this.usingServerPcm = true;
      cfg.audioEngine.setOnPlaybackChange((playing) => {
        if (this.speechGeneration !== myGen) return;
        if (playing && !this.isSpeaking) {
          this.isSpeaking = true;
          this.onSpeakingChange?.(true);
        } else if (!playing && receivedAudio) {
          resolvePlaybackDone?.();
        }
      });

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done || this.speechGeneration !== myGen || abort.signal.aborted) {
          break;
        }
        buffer += decoder.decode(value, { stream: true });
        let nl = buffer.indexOf('\n');
        while (nl !== -1) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (line) {
            try {
              const event = JSON.parse(line) as {
                type?: string;
                data?: string;
                usedTag?: string | null;
              };
              if (event.type === 'audio' && event.data) {
                receivedAudio = true;
                if (!this.isSpeaking) {
                  this.isSpeaking = true;
                  this.onSpeakingChange?.(true);
                }
                cfg.audioEngine.enqueueOutputAudio(event.data);
              } else if (event.type === 'done' && event.usedTag) {
                this.recentTags = [...this.recentTags.slice(-3), event.usedTag];
              } else if (event.type === 'error' && !receivedAudio) {
                return false;
              }
            } catch {
              // ignore malformed stream line
            }
          }
          nl = buffer.indexOf('\n');
        }
      }

      if (!receivedAudio || this.speechGeneration !== myGen || abort.signal.aborted) {
        return receivedAudio;
      }

      cfg.audioEngine.flushTurnPlayback();

      if (cfg.audioEngine.hasPendingPlayback()) {
        await Promise.race([
          playbackDone,
          new Promise<void>((resolve) => {
            this.activeTimer = window.setTimeout(() => {
              this.activeTimer = null;
              resolve();
            }, 18_000);
          }),
        ]);
      }

      if (this.activeTimer !== null) {
        window.clearTimeout(this.activeTimer);
        this.activeTimer = null;
      }

      return true;
    } catch {
      return receivedAudio;
    } finally {
      if (this.activeAbort === abort) {
        this.activeAbort = null;
      }
      if (this.usingServerPcm && this.speechGeneration === myGen) {
        this.usingServerPcm = false;
        cfg.audioEngine.setOnPlaybackChange(null);
      }
    }
  }

  async speak(text: string): Promise<void> {
    const clean = sanitizeEnglishOutput(stripMarkupForDisplay(text));
    if (!clean) return;

    this.stop();
    const myGen = ++this.speechGeneration;

    // Primary path when server is reachable: real gemini-3.8-flash-tts streaming PCM
    // with audible laughs, giggles, coughs, sighs, breaths, whispers & emotional texture
    const spokeViaServer = await this.trySpeakViaServerTts(clean, myGen);
    if (spokeViaServer) {
      if (this.speechGeneration === myGen && this.isSpeaking) {
        this.isSpeaking = false;
        this.onSpeakingChange?.(false);
      }
      return;
    }

    if (this.speechGeneration !== myGen) return;

    // True zero-connectivity fallback: smoothed browser speechSynthesis
    const segments = buildProsodySegments(clean, Math.random, this.environmentId);
    if (segments.length === 0) return;

    if (
      typeof window === 'undefined' ||
      !('speechSynthesis' in window) ||
      !this.speakerEnabled ||
      this.volume === 0
    ) {
      this.isSpeaking = true;
      this.onSpeakingChange?.(true);
      const durationMs = Math.min(4800, Math.max(900, clean.length * 48));
      await this.waitPause(durationMs, myGen);
      if (this.speechGeneration === myGen && this.isSpeaking) {
        this.isSpeaking = false;
        this.onSpeakingChange?.(false);
      }
      return;
    }

    const synth = window.speechSynthesis;
    const voice = this.pickFemaleEnglishVoice();

    try {
      synth.cancel();
    } catch {
      // ignore
    }

    this.isSpeaking = true;
    this.onSpeakingChange?.(true);

    for (const segment of segments) {
      if (this.speechGeneration !== myGen) break;
      await this.speakSegment(segment, voice, myGen);
      if (this.speechGeneration !== myGen) break;
      if (segment.pauseAfterMs > 0) {
        const cont = await this.waitPause(segment.pauseAfterMs, myGen);
        if (!cont) break;
      }
    }

    if (this.speechGeneration === myGen && this.isSpeaking) {
      this.isSpeaking = false;
      this.onSpeakingChange?.(false);
    }
  }

  stop(): void {
    this.speechGeneration += 1;
    if (this.activeAbort) {
      this.activeAbort.abort();
      this.activeAbort = null;
    }
    if (this.usingServerPcm && this.serverTtsConfig) {
      this.usingServerPcm = false;
      this.serverTtsConfig.audioEngine.setOnPlaybackChange(null);
      this.serverTtsConfig.audioEngine.interruptPlayback();
    }
    if (this.activeTimer !== null) {
      window.clearTimeout(this.activeTimer);
      this.activeTimer = null;
    }
    this.activeUtterance = null;
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
    if (this.isSpeaking) {
      this.isSpeaking = false;
      this.onSpeakingChange?.(false);
    }
  }
}
