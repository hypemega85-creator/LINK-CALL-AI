import type { VoiceAudioEngine } from './audioEngine';
import type { EnvironmentAudioEngine } from './environmentAudioEngine';
import type { EnvironmentId } from '../config/environments';
import { apiUrl } from '../config/runtimeConfig';

export interface BankSceneCallbacks {
  getVoiceId: () => string;
  getEnvironmentId: () => EnvironmentId;
  isCallActive: () => boolean;
  isReadyToInterrupt: () => boolean;
  isConnectionOnline: () => boolean;
  onSceneStateChange: (active: boolean) => void;
  onAppendTranscript: (speaker: 'user' | 'ai', text: string) => void;
  onStatusChange: (status: 'listening' | 'talking') => void;
  onSendContextNote: (text: string) => void;
}

interface BankSceneStreamEvent {
  type:
    | 'hold'
    | 'scene_start'
    | 'turn_start'
    | 'audio'
    | 'scene_end'
    | 'return'
    | 'done'
    | 'error';
  phase?: 'hold' | 'scene' | 'return';
  speaker?: 'elizabeth' | 'customer';
  line?: string;
  scenarioId?: string;
  customerName?: string;
  title?: string;
  data?: string;
  error?: string;
  durationSec?: number;
}

export class BankSceneController {
  private audioEngine: VoiceAudioEngine;
  private envAudio: EnvironmentAudioEngine;
  private callbacks: BankSceneCallbacks;

  private callActive = false;
  private sceneRunning = false;
  private timerId: number | null = null;
  private abortController: AbortController | null = null;
  private lastScenarioId: string | undefined;
  private lastHoldLine: string | undefined;
  private lastReturnLine: string | undefined;

  constructor(
    audioEngine: VoiceAudioEngine,
    envAudio: EnvironmentAudioEngine,
    callbacks: BankSceneCallbacks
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
    // First customer interaction naturally arrives ~55–90s into an active office call
    this.scheduleNext(55_000 + Math.floor(Math.random() * 35_000), true);
  }

  triggerNow(): void {
    if (!this.callActive || this.sceneRunning) return;
    this.clearTimer();
    void this.runCustomerScene();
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
        this.callbacks.isConnectionOnline() &&
        this.callbacks.getEnvironmentId() === 'office-meeting';

      if (!eligible) {
        this.scheduleNext(45_000 + Math.floor(Math.random() * 30_000));
        return;
      }

      if (!isFirstWindow && Math.random() < 0.28) {
        this.scheduleNext(180_000 + Math.floor(Math.random() * 140_000));
        return;
      }

      if (!this.callbacks.isReadyToInterrupt()) {
        this.scheduleNext(5_000 + Math.floor(Math.random() * 3_500), isFirstWindow);
        return;
      }

      void this.runCustomerScene();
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

  private async runCustomerScene(): Promise<void> {
    if (this.sceneRunning || !this.callActive) return;

    this.sceneRunning = true;
    const abort = new AbortController();
    this.abortController = abort;
    this.callbacks.onSceneStateChange(true);

    let customerName = 'a customer';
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

      const response = await fetch(apiUrl('/api/bank-scene/stream'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          voiceName: this.callbacks.getVoiceId(),
          excludeScenarioId: this.lastScenarioId,
          lastHoldLine: this.lastHoldLine,
          lastReturnLine: this.lastReturnLine,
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
            let ev: BankSceneStreamEvent | null = null;
            try {
              ev = JSON.parse(line) as BankSceneStreamEvent;
            } catch {
              ev = null;
            }
            if (!ev) {
              nl = buffer.indexOf('\n');
              continue;
            }

            if (ev.type === 'hold' && ev.line) {
              holdLineText = ev.line;
              this.lastHoldLine = ev.line;
              if (ev.scenarioId) this.lastScenarioId = ev.scenarioId;
              if (ev.customerName) customerName = ev.customerName;
            } else if (ev.type === 'scene_start') {
              if (ev.customerName) customerName = ev.customerName;
              const waitMs = Math.max(0, this.audioEngine.getSpatialRemainingMs() - 600);
              scheduleEffect(() => {
                this.envAudio.setCustomerSceneActive(true);
                this.envAudio.playCustomerFootsteps('approach');
              }, waitMs);
              // Brief natural beat as Elizabeth turns toward the desk
              this.audioEngine.advanceSpatialCursor(0.55);
            } else if (ev.type === 'turn_start') {
              if (ev.phase === 'scene') {
                if (firstSceneTurnSeen) {
                  // Crisp natural alternating rhythm (subtle 0.14s–0.3s turn pacing)
                  this.audioEngine.advanceSpatialCursor(
                    0.14 + Math.random() * 0.16
                  );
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
                ev.phase === 'scene'
                  ? ev.speaker === 'customer'
                    ? 'counter_customer'
                    : 'counter_elizabeth'
                  : 'phone';
              this.audioEngine.enqueueSpatialPcm(ev.data, spatialMode);
            } else if (ev.type === 'scene_end') {
              if (ev.line) {
                returnLineText = ev.line;
                this.lastReturnLine = ev.line;
              }
              const waitMs = Math.max(0, this.audioEngine.getSpatialRemainingMs() - 350);
              scheduleEffect(() => {
                this.envAudio.playCustomerFootsteps('depart');
                this.envAudio.setCustomerSceneActive(false);
              }, waitMs);
              // Short pause while customer walks away and Elizabeth picks the phone back up
              this.audioEngine.advanceSpatialCursor(0.75);
            } else if (ev.type === 'return' && ev.line) {
              returnLineText = ev.line;
              this.lastReturnLine = ev.line;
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
        await this.waitForPlaybackIdle(abort.signal, 75_000);
        if (!abort.signal.aborted) {
          this.callbacks.onSendContextNote(
            `You just stepped away for under a minute to help an elderly bank customer named ${customerName} at your counter, and you just told the caller "${returnLineText}" Continue the conversation warmly without repeating the apology.`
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
      this.envAudio.setCustomerSceneActive(false);
      this.sceneRunning = false;
      this.callbacks.onSceneStateChange(false);
      if (this.callActive && !abort.signal.aborted) {
        this.callbacks.onStatusChange('listening');
        // Next customer window ~3.5 to 6 minutes later
        this.scheduleNext(210_000 + Math.floor(Math.random() * 150_000));
      }
    }
  }
}
