import type { VoiceAudioEngine } from './audioEngine';
import type {
  EnvironmentAudioEngine,
  EnvironmentCueType,
} from './environmentAudioEngine';
import type { EnvironmentId } from '../config/environments';
import { apiUrl } from '../config/runtimeConfig';

export type RequestedCharacterRole =
  | 'auto'
  | 'father'
  | 'mother'
  | 'parents'
  | 'male_friend'
  | 'female_friend'
  | 'colleague'
  | 'customer';

export interface EnvironmentSceneCallbacks {
  getVoiceId: () => string;
  getEnvironmentId: () => EnvironmentId;
  getCallerName: () => string;
  isCallActive: () => boolean;
  isReadyToInterrupt: () => boolean;
  isConnectionOnline: () => boolean;
  onSceneStateChange: (active: boolean) => void;
  onAppendTranscript: (speaker: 'user' | 'ai', text: string) => void;
  onStatusChange: (status: 'listening' | 'talking') => void;
  onSendContextNote: (text: string) => void;
}

interface EnvSceneStreamEvent {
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
  spatialMode?:
    | 'phone'
    | 'counter_elizabeth'
    | 'counter_customer'
    | 'character_left'
    | 'character_right'
    | 'pa_announcement';
  cue?: EnvironmentCueType;
  line?: string;
  scenarioId?: string;
  envId?: EnvironmentId;
  title?: string;
  participants?: string[];
  data?: string;
  error?: string;
  durationSec?: number;
}

export class EnvironmentSceneController {
  private audioEngine: VoiceAudioEngine;
  private envAudio: EnvironmentAudioEngine;
  private callbacks: EnvironmentSceneCallbacks;

  private callActive = false;
  private sceneRunning = false;
  private timerId: number | null = null;
  private abortController: AbortController | null = null;
  private lastScenarioId: string | undefined;
  private lastTriggerAt = 0;

  constructor(
    audioEngine: VoiceAudioEngine,
    envAudio: EnvironmentAudioEngine,
    callbacks: EnvironmentSceneCallbacks
  ) {
    this.audioEngine = audioEngine;
    this.envAudio = envAudio;
    this.callbacks = callbacks;
  }

  isRunning(): boolean {
    return this.sceneRunning;
  }

  startCall(): void {
    if (this.callActive) return;
    this.callActive = true;
    // First spontaneous nearby interaction enters ~18–28s after call starts
    this.scheduleNext(18_000 + Math.floor(Math.random() * 10_000), true);
  }

  onEnvironmentChanged(_envId: EnvironmentId): void {
    if (!this.callActive) return;
    if (!this.sceneRunning) {
      this.scheduleNext(14_000 + Math.floor(Math.random() * 8_000), true);
    }
  }

  triggerIntroduction(role: RequestedCharacterRole = 'auto'): void {
    if (!this.callActive || this.sceneRunning) return;
    if (!this.callbacks.isConnectionOnline()) return;
    const now = Date.now();
    if (now - this.lastTriggerAt < 10_000) return;
    this.clearTimer();
    void this.runScene('introduce', role);
  }

  triggerAmbientNow(): void {
    if (!this.callActive || this.sceneRunning) return;
    if (!this.callbacks.isConnectionOnline()) return;
    this.clearTimer();
    void this.runScene('ambient', 'auto');
  }

  stopCall(): void {
    this.callActive = false;
    this.clearTimer();
    this.abortActiveScene();
  }

  private clearTimer(): void {
    if (this.timerId !== null) {
      window.clearTimeout(this.timerId);
      this.timerId = null;
    }
  }

  private scheduleNext(delayMs: number, isFirstWindow = false): void {
    this.clearTimer();
    if (!this.callActive) return;

    this.timerId = window.setTimeout(() => {
      this.timerId = null;
      if (!this.callActive || this.sceneRunning) return;

      const eligible =
        this.callbacks.isCallActive() &&
        this.callbacks.isConnectionOnline();

      if (!eligible) {
        this.scheduleNext(40_000 + Math.floor(Math.random() * 25_000));
        return;
      }

      if (!isFirstWindow && Math.random() < 0.2) {
        this.scheduleNext(135_000 + Math.floor(Math.random() * 90_000));
        return;
      }

      if (!this.callbacks.isReadyToInterrupt()) {
        this.scheduleNext(4_000 + Math.floor(Math.random() * 3_000), isFirstWindow);
        return;
      }

      void this.runScene('ambient', 'auto');
    }, delayMs);
  }

  private abortActiveScene(): void {
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
    if (this.sceneRunning) {
      this.sceneRunning = false;
      this.audioEngine.setSpatialPerspective('phone');
      this.audioEngine.interruptPlayback();
      this.envAudio.setChatterSuppressed(false);
      this.envAudio.setCustomerSceneActive(false);
      this.callbacks.onSceneStateChange(false);
    }
  }

  private async waitForPlaybackIdle(
    signal: AbortSignal,
    maxWaitMs: number
  ): Promise<void> {
    const start = Date.now();
    while (!signal.aborted && Date.now() - start < maxWaitMs) {
      if (
        !this.audioEngine.hasPendingPlayback() &&
        this.audioEngine.getSpatialRemainingMs() <= 80
      ) {
        return;
      }
      await new Promise((r) => window.setTimeout(r, 120));
    }
  }

  private async runScene(
    triggerMode: 'ambient' | 'introduce',
    requestedRole: RequestedCharacterRole
  ): Promise<void> {
    if (this.sceneRunning || !this.callActive) return;

    this.lastTriggerAt = Date.now();
    this.sceneRunning = true;
    const abort = new AbortController();
    this.abortController = abort;
    this.callbacks.onSceneStateChange(true);

    const envId = this.callbacks.getEnvironmentId();
    let participants: string[] = [];
    let holdLineText = '';
    let returnLineText = "Sorry about that, I'm back.";
    let receivedAnyAudio = false;
    const effectTimers: number[] = [];

    const scheduleEffect = (fn: () => void, delayMs: number) => {
      const id = window.setTimeout(() => {
        if (!abort.signal.aborted) fn();
      }, Math.max(0, delayMs));
      effectTimers.push(id);
    };

    try {
      await this.audioEngine.initPlaybackOnUserGesture();
      await this.envAudio.initOnUserGesture();
      if (abort.signal.aborted) return;

      const response = await fetch(apiUrl('/api/environment-scene/stream'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          environmentId: envId,
          voiceName: this.callbacks.getVoiceId(),
          triggerMode,
          requestedRole,
          callerName: this.callbacks.getCallerName(),
          excludeScenarioId: this.lastScenarioId,
        }),
        signal: abort.signal,
      });

      if (!response.ok || !response.body) {
        return;
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let firstSceneTurnSeen = false;

      while (!abort.signal.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let nl = buffer.indexOf('\n');
        while (nl !== -1 && !abort.signal.aborted) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (line) {
            let ev: EnvSceneStreamEvent | null = null;
            try {
              ev = JSON.parse(line) as EnvSceneStreamEvent;
            } catch {
              ev = null;
            }
            if (!ev) {
              nl = buffer.indexOf('\n');
              continue;
            }

            if (ev.type === 'hold' && ev.line) {
              holdLineText = ev.line;
              if (ev.scenarioId) this.lastScenarioId = ev.scenarioId;
              if (ev.participants) participants = ev.participants;
            } else if (ev.type === 'scene_start') {
              if (ev.scenarioId) this.lastScenarioId = ev.scenarioId;
              if (ev.participants) participants = ev.participants;
              const waitMs = Math.max(0, this.audioEngine.getSpatialRemainingMs() - 450);
              const startCue = ev.cue;
              scheduleEffect(() => {
                this.envAudio.setChatterSuppressed(true);
                this.envAudio.setCustomerSceneActive(true);
                if (startCue) {
                  this.envAudio.playEnvironmentCue(startCue);
                }
              }, waitMs);
              this.audioEngine.advanceSpatialCursor(0.35);
            } else if (ev.type === 'turn_start') {
              if (ev.phase === 'scene') {
                if (ev.cue) {
                  const cue = ev.cue;
                  const waitMs = Math.max(0, this.audioEngine.getSpatialRemainingMs() - 180);
                  scheduleEffect(() => {
                    this.envAudio.playEnvironmentCue(cue);
                  }, waitMs);
                }
                if (firstSceneTurnSeen) {
                  this.audioEngine.advanceSpatialCursor(0.14 + Math.random() * 0.14);
                }
                firstSceneTurnSeen = true;
              }
            } else if (ev.type === 'audio' && ev.data) {
              if (!receivedAnyAudio) {
                receivedAnyAudio = true;
                this.callbacks.onStatusChange('talking');
                if (holdLineText) {
                  this.callbacks.onAppendTranscript('ai', holdLineText);
                }
              }
              const spatialMode =
                ev.spatialMode ??
                (ev.phase === 'scene'
                  ? ev.speaker === 'elizabeth'
                    ? 'counter_elizabeth'
                    : 'character_left'
                  : 'phone');
              this.audioEngine.enqueueSpatialPcm(ev.data, spatialMode);
            } else if (ev.type === 'scene_end') {
              if (ev.line) returnLineText = ev.line;
              const waitMs = Math.max(0, this.audioEngine.getSpatialRemainingMs() - 300);
              scheduleEffect(() => {
                if (participants.length === 1) {
                  this.envAudio.playEnvironmentCue('footsteps_depart');
                }
                this.envAudio.setChatterSuppressed(false);
                this.envAudio.setCustomerSceneActive(false);
              }, waitMs);
              this.audioEngine.advanceSpatialCursor(0.45);
            } else if (ev.type === 'return' && ev.line) {
              returnLineText = ev.line;
              const waitMs = Math.max(0, this.audioEngine.getSpatialRemainingMs() - 50);
              scheduleEffect(() => {
                this.callbacks.onAppendTranscript('ai', returnLineText);
              }, waitMs);
            } else if (ev.type === 'error' && !receivedAnyAudio) {
              break;
            }
          }
          nl = buffer.indexOf('\n');
        }
      }

      if (receivedAnyAudio && !abort.signal.aborted) {
        await this.waitForPlaybackIdle(abort.signal, 70_000);
        if (!abort.signal.aborted) {
          const who =
            participants.length > 0 ? participants.join(' and ') : 'someone nearby';
          this.callbacks.onSendContextNote(
            `You just paused for a moment in the bank office with ${who}, and you just told the caller "${returnLineText}" Continue naturally without repeating the apology.`
          );
        }
      }
    } catch {
      // Ignore abort / transient failure gracefully
    } finally {
      for (const id of effectTimers) window.clearTimeout(id);
      if (this.abortController === abort) {
        this.abortController = null;
      }
      this.audioEngine.setSpatialPerspective('phone');
      this.envAudio.setChatterSuppressed(false);
      this.envAudio.setCustomerSceneActive(false);
      this.sceneRunning = false;
      this.callbacks.onSceneStateChange(false);
      if (this.callActive && !abort.signal.aborted) {
        this.callbacks.onStatusChange('listening');
        // Next spontaneous environment interaction ~65s to 120s later
        this.scheduleNext(65_000 + Math.floor(Math.random() * 55_000));
      }
    }
  }
}
