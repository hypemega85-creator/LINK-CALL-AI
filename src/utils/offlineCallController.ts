import type { EnvironmentId } from '../config/environments';
import type { RelationshipState, TranscriptLine } from '../types/call';
import type { VoiceAudioEngine } from './audioEngine';
import {
  extractLocalFactsAndKnowledge,
  offlineBrain,
} from './offlineBrain';
import type { OfflineSpeechEngine } from './offlineSpeech';
import {
  ENGLISH_LOCALE,
  ENGLISH_ONLY_REPLY,
  ENGLISH_ONLY_SWITCH_REQUEST_REPLY,
  isPredominantlyNonEnglish,
  isRequestingOtherLanguage,
  isUserGoodbyeIntent,
} from './englishOnly';
import { evaluateTurnRelationshipDelta } from './relationshipEngine';
import {
  isGarbledOrEmptySpeech,
  pickNonRepeatingClarification,
} from './clarification';

interface BrowserSpeechRecognition extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal?: boolean }> }) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

export interface OfflineCallCallbacks {
  getTranscript: () => TranscriptLine[];
  getUserMemories: () => string[];
  getOfflineKnowledge: () => string[];
  getEnvironmentId: () => EnvironmentId;
  getRelationshipState: () => RelationshipState;
  getCallerName: () => string;
  onUpdateRelationshipState: (next: RelationshipState) => void;
  onSaveMemoryAndKnowledge: (memories: string[], knowledge: string[]) => void;
  onAppendTranscript: (speaker: 'user' | 'ai', text: string) => void;
  onStatusChange: (status: 'listening' | 'talking') => void;
  onRequestEndCall: () => void;
  isConnectionOnline: () => boolean;
}

const FRAME_SAMPLES = 640; // 40ms @ 16kHz
const PREROLL_FRAMES = 8; // 320ms pre-roll
const SPEECH_START_RMS = 0.018;
const BARGE_IN_RMS = 0.045;
const SILENCE_END_RMS = 0.013;
const MIN_SPEECH_FRAMES = 8; // 320ms
const SILENCE_HOLD_FRAMES = 18; // 720ms
const MAX_UTTERANCE_FRAMES = 350; // 14s

export class OfflineCallController {
  private audioEngine: VoiceAudioEngine;
  private speechEngine: OfflineSpeechEngine;
  private callbacks: OfflineCallCallbacks;

  private active = false;
  private muted = false;
  private turnGen = 0;
  private isProcessingTurn = false;
  private hasWarnedMissingPack = false;

  private preRoll: Float32Array[] = [];
  private activeFrames: Float32Array[] = [];
  private isCapturingSpeech = false;
  private onsetCounter = 0;
  private silenceCounter = 0;

  private nativeRec: BrowserSpeechRecognition | null = null;
  private nativeTranscriptBuffer = '';
  private silenceCheckTimer: number | null = null;
  private silenceCheckedForStretch = false;
  private ambientNoisy = false;
  private distantResetTimer: number | null = null;
  private lastAudioClarifyAt = 0;
  private unclearStreak = 0;

  constructor(
    audioEngine: VoiceAudioEngine,
    speechEngine: OfflineSpeechEngine,
    callbacks: OfflineCallCallbacks
  ) {
    this.audioEngine = audioEngine;
    this.speechEngine = speechEngine;
    this.callbacks = callbacks;
  }

  start(autoGreet: boolean, isResumingFromOnline: boolean): void {
    if (this.active) return;
    this.active = true;
    this.turnGen += 1;
    this.isProcessingTurn = false;
    this.hasWarnedMissingPack = false;
    this.resetVad();

    this.speechEngine.setOnSpeakingChange((speaking) => {
      if (!this.active) return;
      this.audioEngine.setOfflineSpeechActive(speaking);
      this.callbacks.onStatusChange(speaking ? 'talking' : 'listening');
      if (speaking) {
        this.clearSilenceCheck();
      } else {
        this.armSilenceCheck();
      }
    });

    this.audioEngine.setRaw16kFrameListener((samples, rms) => {
      this.handleMicFrame(samples, rms);
    });

    // If ONNX neural ASR isn't cached yet, also attach native offline SpeechRecognition as zero-wait backup
    if (!offlineBrain.isModelCached()) {
      this.startNativeFallbackRecognition();
    }

    if (autoGreet && !isResumingFromOnline) {
      const greeting = "Hey, it's Elizabeth. Still right here.";
      this.callbacks.onAppendTranscript('ai', greeting);
      void this.speechEngine.speak(greeting);
    } else {
      this.callbacks.onStatusChange('listening');
      this.armSilenceCheck();
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted) {
      this.resetVad();
      this.clearSilenceCheck();
      this.stopNativeFallbackRecognition();
    } else if (this.active) {
      this.armSilenceCheck();
      if (!offlineBrain.isModelCached()) {
        this.startNativeFallbackRecognition();
      }
    }
  }

  setAmbientNoisy(noisy: boolean): void {
    this.ambientNoisy = noisy;
  }

  isBusySpeakingOrThinking(): boolean {
    return this.isProcessingTurn || this.speechEngine.isCurrentlySpeaking();
  }

  stop(): void {
    this.active = false;
    this.turnGen += 1;
    this.isProcessingTurn = false;
    this.clearSilenceCheck();
    this.silenceCheckedForStretch = false;
    if (this.distantResetTimer !== null) {
      window.clearTimeout(this.distantResetTimer);
      this.distantResetTimer = null;
    }
    this.lastAudioClarifyAt = 0;
    this.unclearStreak = 0;
    this.audioEngine.setSpatialPerspective('phone');
    this.resetVad();
    this.audioEngine.setRaw16kFrameListener(null);
    this.audioEngine.setOfflineSpeechActive(false);
    this.speechEngine.setOnSpeakingChange(null);
    this.speechEngine.stop();
    this.stopNativeFallbackRecognition();
  }

  private clearSilenceCheck(): void {
    if (this.silenceCheckTimer !== null) {
      window.clearTimeout(this.silenceCheckTimer);
      this.silenceCheckTimer = null;
    }
  }

  private armSilenceCheck(): void {
    this.clearSilenceCheck();
    if (!this.active || this.muted || this.silenceCheckedForStretch) return;
    if (this.isProcessingTurn || this.speechEngine.isCurrentlySpeaking()) return;

    const waitMs = 5500 + Math.floor(Math.random() * 4000);
    this.silenceCheckTimer = window.setTimeout(() => {
      this.silenceCheckTimer = null;
      if (
        !this.active ||
        this.muted ||
        this.isProcessingTurn ||
        this.speechEngine.isCurrentlySpeaking() ||
        this.isCapturingSpeech ||
        this.silenceCheckedForStretch
      ) {
        return;
      }
      this.silenceCheckedForStretch = true;
      const line =
        Math.random() < 0.75
          ? 'Hello, are you still there?'
          : 'Hey, are you still there?';
      this.callbacks.onAppendTranscript('ai', line);
      void this.speechEngine.speak(line);
    }, waitMs);
  }

  private resetVad(): void {
    this.preRoll = [];
    this.activeFrames = [];
    this.isCapturingSpeech = false;
    this.onsetCounter = 0;
    this.silenceCounter = 0;
  }

  private handleMicFrame(frame: Float32Array, rms: number): void {
    if (!this.active || this.muted) return;

    const speakingNow = this.speechEngine.isCurrentlySpeaking();
    const startThreshold = speakingNow ? BARGE_IN_RMS : SPEECH_START_RMS;
    const requiredOnsetFrames = speakingNow ? 4 : 3;

    if (!this.isCapturingSpeech) {
      this.preRoll.push(new Float32Array(frame));
      if (this.preRoll.length > PREROLL_FRAMES) {
        this.preRoll.shift();
      }

      if (rms >= startThreshold) {
        this.onsetCounter += 1;
        if (this.onsetCounter >= requiredOnsetFrames) {
          // Instant interruption if Elizabeth was speaking or thinking
          if (speakingNow || this.isProcessingTurn) {
            this.turnGen += 1;
            this.isProcessingTurn = false;
            this.speechEngine.stop();
          }
          this.silenceCheckedForStretch = false;
          this.clearSilenceCheck();
          this.isCapturingSpeech = true;
          this.silenceCounter = 0;
          this.activeFrames = [...this.preRoll];
          this.preRoll = [];
          this.callbacks.onStatusChange('listening');
        }
      } else {
        this.onsetCounter = 0;
      }
      return;
    }

    this.activeFrames.push(new Float32Array(frame));

    if (rms < SILENCE_END_RMS) {
      this.silenceCounter += 1;
    } else {
      this.silenceCounter = 0;
    }

    if (
      this.silenceCounter >= SILENCE_HOLD_FRAMES ||
      this.activeFrames.length >= MAX_UTTERANCE_FRAMES
    ) {
      const frames = this.activeFrames;
      this.resetVad();

      if (frames.length >= MIN_SPEECH_FRAMES + PREROLL_FRAMES) {
        if (offlineBrain.isModelCached() || !this.nativeRec) {
          const merged = new Float32Array(frames.length * FRAME_SAMPLES);
          let offset = 0;
          for (const chunk of frames) {
            merged.set(chunk, offset);
            offset += chunk.length;
          }
          void this.processUserTurn(merged);
        }
      }
    }
  }

  private async processUserTurn(audio16k: Float32Array): Promise<void> {
    if (!this.active) return;
    const myGen = ++this.turnGen;
    this.isProcessingTurn = true;

    try {
      let transcript = '';
      const localOnly = !this.callbacks.isConnectionOnline();

      if (offlineBrain.isModelCached() || !localOnly) {
        try {
          transcript = await offlineBrain.transcribeAudio(audio16k, localOnly);
        } catch {
          transcript = '';
        }
      }

      if (!transcript && this.nativeTranscriptBuffer.trim()) {
        transcript = this.nativeTranscriptBuffer.trim();
      }
      this.nativeTranscriptBuffer = '';

      if (!this.active || this.turnGen !== myGen) return;
      const speechFramesCount = Math.floor(audio16k.length / FRAME_SAMPLES);
      if (!transcript || isGarbledOrEmptySpeech(transcript)) {
        if (
          localOnly &&
          !offlineBrain.isModelCached() &&
          !this.nativeRec &&
          !this.hasWarnedMissingPack
        ) {
          this.hasWarnedMissingPack = true;
          const notice =
            'My offline voice pack is not downloaded yet. Connect once and tap Download in Settings.';
          this.callbacks.onAppendTranscript('ai', notice);
          await this.speechEngine.speak(notice);
          return;
        }
        const canAskForClarification =
          speechFramesCount >= 16 &&
          (offlineBrain.isModelCached() || !localOnly || Boolean(this.nativeRec)) &&
          Date.now() - this.lastAudioClarifyAt >= 4500 &&
          this.unclearStreak < 2;

        if (canAskForClarification) {
          this.lastAudioClarifyAt = Date.now();
          this.unclearStreak += 1;
          const recentAiTexts = this.callbacks
            .getTranscript()
            .filter((t) => t.speaker === 'ai')
            .slice(-6)
            .map((t) => t.text);
          const clarifyLine = pickNonRepeatingClarification(
            'audio_missed',
            recentAiTexts,
            this.unclearStreak
          );
          this.callbacks.onAppendTranscript('ai', clarifyLine);
          await this.speechEngine.speak(clarifyLine);
        }
        return;
      }

      this.unclearStreak = 0;
      this.silenceCheckedForStretch = false;
      this.clearSilenceCheck();
      this.callbacks.onAppendTranscript('user', transcript);

      let replyText = '';
      if (isRequestingOtherLanguage(transcript)) {
        replyText = ENGLISH_ONLY_SWITCH_REQUEST_REPLY;
      } else if (isPredominantlyNonEnglish(transcript)) {
        replyText = ENGLISH_ONLY_REPLY;
      } else {
        const extracted = extractLocalFactsAndKnowledge(
          transcript,
          this.callbacks.getUserMemories(),
          this.callbacks.getOfflineKnowledge()
        );

        if (
          extracted.memories !== this.callbacks.getUserMemories() ||
          extracted.knowledge !== this.callbacks.getOfflineKnowledge()
        ) {
          this.callbacks.onSaveMemoryAndKnowledge(
            extracted.memories,
            extracted.knowledge
          );
        }

        const nextRelationship = evaluateTurnRelationshipDelta(
          transcript,
          this.callbacks.getRelationshipState()
        );
        this.callbacks.onUpdateRelationshipState(nextRelationship);

        replyText =
          extracted.savedNoteReply ??
          (await offlineBrain.generateReply({
            userText: transcript,
            transcript: this.callbacks.getTranscript(),
            userMemories: extracted.memories,
            offlineKnowledge: extracted.knowledge,
            localOnly,
            environmentId: this.callbacks.getEnvironmentId(),
            relationshipState: nextRelationship,
            callerName: this.callbacks.getCallerName(),
            isCallerEnvironmentNoisy: this.ambientNoisy,
          }));
      }

      if (!this.active || this.turnGen !== myGen) return;
      if (!replyText) return;

      const shouldHangUp = isUserGoodbyeIntent(transcript);
      if (
        /(?:grabbing my mug|reaching for my|across the desk|stepped back)/i.test(
          replyText
        )
      ) {
        if (this.distantResetTimer !== null) {
          window.clearTimeout(this.distantResetTimer);
        }
        this.audioEngine.setSpatialPerspective('distant');
        this.distantResetTimer = window.setTimeout(() => {
          this.distantResetTimer = null;
          if (this.active) {
            this.audioEngine.setSpatialPerspective('phone');
          }
        }, 3200);
      }
      this.callbacks.onAppendTranscript('ai', replyText);
      await this.speechEngine.speak(replyText);

      if (shouldHangUp && this.active && this.turnGen === myGen) {
        await new Promise((r) => window.setTimeout(r, 350));
        if (this.active && this.turnGen === myGen) {
          this.callbacks.onRequestEndCall();
        }
      }
    } finally {
      if (this.turnGen === myGen) {
        this.isProcessingTurn = false;
      }
    }
  }

  private startNativeFallbackRecognition(): void {
    if (typeof window === 'undefined' || this.nativeRec) return;
    const SpeechRecCtor =
      (
        window as unknown as {
          SpeechRecognition?: new () => BrowserSpeechRecognition;
          webkitSpeechRecognition?: new () => BrowserSpeechRecognition;
        }
      ).SpeechRecognition ||
      (
        window as unknown as {
          webkitSpeechRecognition?: new () => BrowserSpeechRecognition;
        }
      ).webkitSpeechRecognition;

    if (!SpeechRecCtor) return;

    try {
      const rec = new SpeechRecCtor();
      rec.lang = ENGLISH_LOCALE;
      rec.continuous = true;
      rec.interimResults = false;

      rec.onresult = (event) => {
        const idx = event.results.length - 1;
        if (idx >= 0 && event.results[idx]?.[0]?.transcript) {
          const piece = event.results[idx][0].transcript.trim();
          if (piece) {
            this.nativeTranscriptBuffer = `${this.nativeTranscriptBuffer} ${piece}`.trim();
            // If ONNX ASR isn't cached and VAD hasn't kicked in or ended yet, process immediately when final result lands
            if (!offlineBrain.isModelCached() && !this.isCapturingSpeech) {
              const readyText = this.nativeTranscriptBuffer;
              this.nativeTranscriptBuffer = '';
              void this.processTextTurnOnly(readyText);
            }
          }
        }
      };

      rec.onerror = () => {
        // Ignore network/no-speech errors gracefully
      };

      rec.onend = () => {
        if (this.active && !this.muted && !offlineBrain.isModelCached()) {
          try {
            rec.start();
          } catch {
            // ignore restart race
          }
        }
      };

      this.nativeRec = rec;
      rec.start();
    } catch {
      this.nativeRec = null;
    }
  }

  private async processTextTurnOnly(userText: string): Promise<void> {
    if (!this.active || !userText.trim()) return;
    const myGen = ++this.turnGen;
    this.isProcessingTurn = true;
    try {
      if (this.speechEngine.isCurrentlySpeaking()) {
        this.speechEngine.stop();
      }
      this.silenceCheckedForStretch = false;
      this.clearSilenceCheck();
      this.callbacks.onAppendTranscript('user', userText);
      let replyText = '';
      if (isRequestingOtherLanguage(userText)) {
        replyText = ENGLISH_ONLY_SWITCH_REQUEST_REPLY;
      } else if (isPredominantlyNonEnglish(userText)) {
        replyText = ENGLISH_ONLY_REPLY;
      } else {
        const extracted = extractLocalFactsAndKnowledge(
          userText,
          this.callbacks.getUserMemories(),
          this.callbacks.getOfflineKnowledge()
        );
        this.callbacks.onSaveMemoryAndKnowledge(
          extracted.memories,
          extracted.knowledge
        );
        const nextRelationship = evaluateTurnRelationshipDelta(
          userText,
          this.callbacks.getRelationshipState()
        );
        this.callbacks.onUpdateRelationshipState(nextRelationship);

        replyText =
          extracted.savedNoteReply ??
          (await offlineBrain.generateReply({
            userText,
            transcript: this.callbacks.getTranscript(),
            userMemories: extracted.memories,
            offlineKnowledge: extracted.knowledge,
            localOnly: !this.callbacks.isConnectionOnline(),
            environmentId: this.callbacks.getEnvironmentId(),
            relationshipState: nextRelationship,
            callerName: this.callbacks.getCallerName(),
            isCallerEnvironmentNoisy: this.ambientNoisy,
          }));
      }
      if (!this.active || this.turnGen !== myGen) return;
      const shouldHangUp = isUserGoodbyeIntent(userText);
      if (
        /(?:grabbing my mug|reaching for my|across the desk|stepped back)/i.test(
          replyText
        )
      ) {
        if (this.distantResetTimer !== null) {
          window.clearTimeout(this.distantResetTimer);
        }
        this.audioEngine.setSpatialPerspective('distant');
        this.distantResetTimer = window.setTimeout(() => {
          this.distantResetTimer = null;
          if (this.active) {
            this.audioEngine.setSpatialPerspective('phone');
          }
        }, 3200);
      }
      this.callbacks.onAppendTranscript('ai', replyText);
      await this.speechEngine.speak(replyText);

      if (shouldHangUp && this.active && this.turnGen === myGen) {
        await new Promise((r) => window.setTimeout(r, 350));
        if (this.active && this.turnGen === myGen) {
          this.callbacks.onRequestEndCall();
        }
      }
    } finally {
      if (this.turnGen === myGen) {
        this.isProcessingTurn = false;
      }
    }
  }

  private stopNativeFallbackRecognition(): void {
    if (this.nativeRec) {
      try {
        this.nativeRec.onend = null;
        this.nativeRec.onresult = null;
        this.nativeRec.onerror = null;
        this.nativeRec.stop();
      } catch {
        // ignore
      }
      this.nativeRec = null;
    }
    this.nativeTranscriptBuffer = '';
  }
}
