import { ENVIRONMENT_MAP, type EnvironmentId } from '../config/environments';
import { apiUrl } from '../config/runtimeConfig';

export type EnvironmentCueType =
  | 'footsteps_approach'
  | 'footsteps_depart'
  | 'phone_ring';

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
}

interface ActiveScene {
  id: EnvironmentId;
  sceneGain: GainNode;
  audioEl: HTMLAudioElement | null;
  cleanup: () => void;
}

const OFFICE_AUDIO_URL =
  '/assets/aistudio/freesound_community-office-environment-61733_c3d93dcd.mp3';
const CHATTER_SAMPLE_RATE = 24000;

function createSoftNoiseBuffer(ctx: AudioContext, seconds = 4): AudioBuffer {
  const rate = ctx.sampleRate;
  const length = Math.floor(rate * seconds);
  const buffer = ctx.createBuffer(1, length, rate);
  const data = buffer.getChannelData(0);
  let last = 0;
  for (let i = 0; i < length; i++) {
    const white = Math.random() * 2 - 1;
    last = (last + 0.04 * white) / 1.04;
    data[i] = last * 2.2;
  }
  return buffer;
}

function createPinkNoiseBuffer(ctx: AudioContext, seconds = 5): AudioBuffer {
  const rate = ctx.sampleRate;
  const length = Math.floor(rate * seconds);
  const buffer = ctx.createBuffer(2, length, rate);
  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    let b4 = 0;
    let b5 = 0;
    let b6 = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.969 * b2 + white * 0.153852;
      b3 = 0.8665 * b3 + white * 0.3104856;
      b4 = 0.55 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.016898;
      data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.07;
      b6 = white * 0.115926;
    }
  }
  return buffer;
}

function decodePcm16Base64ToAudioBuffer(
  ctx: AudioContext,
  base64Pcm24k: string
): AudioBuffer | null {
  try {
    const binary = atob(base64Pcm24k);
    const len = binary.length;
    if (len < 64) return null;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    const sampleCount = Math.floor(bytes.length / 2);
    if (sampleCount <= 0) return null;

    const float32 = new Float32Array(sampleCount);
    const view = new DataView(bytes.buffer);
    for (let i = 0; i < sampleCount; i++) {
      float32[i] = view.getInt16(i * 2, true) / 32768;
    }

    const fadeSamples = Math.min(48, Math.floor(sampleCount / 6));
    for (let i = 0; i < fadeSamples; i++) {
      const g = i / fadeSamples;
      float32[i] *= g;
      float32[sampleCount - 1 - i] *= g;
    }

    const buf = ctx.createBuffer(1, sampleCount, CHATTER_SAMPLE_RATE);
    buf.getChannelData(0).set(float32);
    return buf;
  } catch {
    return null;
  }
}

export class EnvironmentAudioEngine {
  private ctx: AudioContext | null = null;
  private voicePocketNode: BiquadFilterNode | null = null;
  private subCutNode: BiquadFilterNode | null = null;
  private duckGainNode: GainNode | null = null;
  private chatterGroupGainNode: GainNode | null = null;
  private masterGainNode: GainNode | null = null;
  private softNoiseBuffer: AudioBuffer | null = null;
  private pinkNoiseBuffer: AudioBuffer | null = null;

  private activeScene: ActiveScene | null = null;
  private desiredEnvId: EnvironmentId = 'office-meeting';
  private envVolume = 0.38;
  private speakerEnabled = true;
  private isPlaying = false;
  private isVoiceDucking = false;
  private isCustomerSceneActive = false;
  private isChatterSuppressed = false;

  private chatterLoopToken = 0;
  private chatterLoopTimer: number | null = null;
  private chatterAbortController: AbortController | null = null;
  private activeChatterSources = new Set<AudioBufferSourceNode>();
  private activeChatterNodes = new Set<AudioNode>();
  private localVignetteCache = new Map<string, BackgroundChatterVignette[]>();
  private playedVignetteIds = new Map<string, string[]>();
  private onChatterActivityListener: ((summary: string) => void) | null = null;

  setOnChatterActivity(cb: ((summary: string) => void) | null): void {
    this.onChatterActivityListener = cb;
  }

  async initOnUserGesture(): Promise<void> {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      this.ctx = new AudioCtx({ latencyHint: 'playback' });
    }
    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }

    if (!this.masterGainNode) {
      const ctx = this.ctx;

      // Highpass sub-bass cut filter below 45Hz
      this.subCutNode = ctx.createBiquadFilter();
      this.subCutNode.type = 'highpass';
      this.subCutNode.frequency.value = 45;
      this.subCutNode.Q.value = 0.6;

      // Surgical voice pocket notch at 2450Hz (-5.0dB) so office ambience never masks Elizabeth
      this.voicePocketNode = ctx.createBiquadFilter();
      this.voicePocketNode.type = 'peaking';
      this.voicePocketNode.frequency.value = 2450;
      this.voicePocketNode.Q.value = 0.9;
      this.voicePocketNode.gain.value = -5.0;

      // Vocal ducking gain node
      this.duckGainNode = ctx.createGain();
      this.duckGainNode.gain.value = this.isVoiceDucking ? 0.44 : 1.0;

      // Master environment gain node
      this.masterGainNode = ctx.createGain();
      this.masterGainNode.gain.value = this.computeTargetMasterGain();

      // Chatter sub-bus lets us gently pull muted office chatter back during direct colleague scenes
      this.chatterGroupGainNode = ctx.createGain();
      this.chatterGroupGainNode.gain.value = this.isChatterSuppressed ? 0.14 : 1.0;

      this.subCutNode.connect(this.voicePocketNode);
      this.voicePocketNode.connect(this.duckGainNode);
      this.duckGainNode.connect(this.masterGainNode);
      this.masterGainNode.connect(ctx.destination);

      this.chatterGroupGainNode.connect(this.voicePocketNode);
    }

    if (!this.softNoiseBuffer) {
      this.softNoiseBuffer = createSoftNoiseBuffer(this.ctx, 4);
    }
    if (!this.pinkNoiseBuffer) {
      this.pinkNoiseBuffer = createPinkNoiseBuffer(this.ctx, 5);
    }
  }

  private computeTargetMasterGain(): number {
    if (!this.speakerEnabled || !this.isPlaying) {
      return 0;
    }
    const preset = ENVIRONMENT_MAP['office-meeting'];
    const curvedVol =
      this.envVolume === 0 ? 0 : Math.pow(this.envVolume, 1.1);
    return preset.defaultMixGain * curvedVol * 1.38;
  }

  private applyMasterGain(timeConstant = 0.08): void {
    if (!this.masterGainNode || !this.ctx) return;
    this.masterGainNode.gain.setTargetAtTime(
      this.computeTargetMasterGain(),
      this.ctx.currentTime,
      timeConstant
    );
  }

  setVolume(percent: number): void {
    const clamped = Math.min(
      100,
      Math.max(0, Number.isFinite(percent) ? percent : 38)
    );
    this.envVolume = clamped / 100;
    this.applyMasterGain(0.05);
  }

  setSpeakerEnabled(enabled: boolean): void {
    this.speakerEnabled = enabled;
    this.applyMasterGain(0.05);
  }

  setVoiceSpeaking(speaking: boolean): void {
    this.isVoiceDucking = speaking;
    if (this.duckGainNode && this.ctx) {
      const target = this.isCustomerSceneActive
        ? 0.72
        : speaking
          ? 0.44
          : 1.0;
      this.duckGainNode.gain.setTargetAtTime(
        target,
        this.ctx.currentTime,
        speaking ? 0.08 : 0.36
      );
    }
  }

  setCustomerSceneActive(active: boolean): void {
    this.isCustomerSceneActive = active;
    if (this.duckGainNode && this.ctx) {
      const target = active ? 0.72 : this.isVoiceDucking ? 0.44 : 1.0;
      this.duckGainNode.gain.setTargetAtTime(
        target,
        this.ctx.currentTime,
        0.28
      );
    }
  }

  setChatterSuppressed(suppressed: boolean): void {
    this.isChatterSuppressed = suppressed;
    if (this.chatterGroupGainNode && this.ctx) {
      this.chatterGroupGainNode.gain.setTargetAtTime(
        suppressed ? 0.14 : 1.0,
        this.ctx.currentTime,
        0.25
      );
    }
  }

  playCustomerFootsteps(direction: 'approach' | 'depart'): void {
    this.playFootsteps(direction === 'approach' ? 'approach' : 'depart');
  }

  playEnvironmentCue(cue: EnvironmentCueType): void {
    if (!this.ctx || !this.masterGainNode || !this.speakerEnabled) return;
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    const dest = this.activeScene?.sceneGain ?? this.masterGainNode;
    switch (cue) {
      case 'footsteps_approach':
        this.playFootsteps('approach');
        break;
      case 'footsteps_depart':
        this.playFootsteps('depart');
        break;
      case 'phone_ring':
        this.playOfficePhoneRing(dest, 0.13);
        break;
    }
  }

  private playFootsteps(direction: 'approach' | 'depart' | 'passing'): void {
    if (!this.ctx || !this.softNoiseBuffer || !this.masterGainNode) return;
    const ctx = this.ctx;
    const dest = this.activeScene?.sceneGain ?? this.masterGainNode;
    const now = ctx.currentTime;
    const steps = direction === 'passing' ? 6 : 7;
    const interval = direction === 'passing' ? 0.43 : 0.46;
    const passFromLeft = Math.random() < 0.5;

    for (let i = 0; i < steps; i++) {
      const t = now + i * interval;
      const p = steps > 1 ? i / (steps - 1) : 1;
      const pan =
        direction === 'approach'
          ? -0.78 + 1.0 * p
          : direction === 'depart'
            ? 0.22 - 1.0 * p
            : passFromLeft
              ? -0.75 + 1.5 * p
              : 0.75 - 1.5 * p;
      const proximity =
        direction === 'approach'
          ? 0.32 + 0.68 * p
          : direction === 'depart'
            ? 1.0 - 0.7 * p
            : 1 - Math.abs(pan) * 0.45;

      const heel = ctx.createBufferSource();
      heel.buffer = this.softNoiseBuffer;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 340 + Math.random() * 140;
      lp.Q.value = 0.8;

      const g = ctx.createGain();
      const peak = 0.15 * proximity;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(peak, t + 0.014);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.13);

      const panner = ctx.createStereoPanner();
      panner.pan.value = Math.max(-0.9, Math.min(0.9, pan));

      heel.connect(lp);
      lp.connect(g);
      g.connect(panner);
      panner.connect(dest);

      try {
        heel.start(t, Math.random() * 1.4, 0.16);
      } catch {
        // ignore
      }

      if (this.pinkNoiseBuffer) {
        const tap = ctx.createBufferSource();
        tap.buffer = this.pinkNoiseBuffer;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = 1450 + Math.random() * 350;
        bp.Q.value = 1.8;
        const tapGain = ctx.createGain();
        tapGain.gain.setValueAtTime(0.0001, t + 0.035);
        tapGain.gain.linearRampToValueAtTime(0.04 * proximity, t + 0.045);
        tapGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.1);
        tap.connect(bp);
        bp.connect(tapGain);
        tapGain.connect(panner);
        try {
          tap.start(t + 0.035, Math.random() * 2, 0.09);
        } catch {
          // ignore
        }
      }
    }
  }

  private playTypingBurst(dest: AudioNode, level = 0.08): void {
    if (!this.ctx || !this.pinkNoiseBuffer) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const taps = 5 + Math.floor(Math.random() * 7);
    const pan = (Math.random() - 0.5) * 0.72;
    let t = now;
    for (let i = 0; i < taps; i++) {
      const src = ctx.createBufferSource();
      src.buffer = this.pinkNoiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 2100 + Math.random() * 800;
      bp.Q.value = 2.4;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(level * (0.7 + Math.random() * 0.5), t + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.042);
      const p = ctx.createStereoPanner();
      p.pan.value = pan;
      src.connect(bp);
      bp.connect(g);
      g.connect(p);
      p.connect(dest);
      src.start(t, Math.random() * 2, 0.05);
      t += 0.072 + Math.random() * 0.095;
    }
  }

  private playPaperShuffle(dest: AudioNode, level = 0.05): void {
    if (!this.ctx || !this.softNoiseBuffer) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const s = ctx.createBufferSource();
    s.buffer = this.softNoiseBuffer;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1650;
    bp.Q.value = 1.4;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(level, now + 0.05);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.34);
    const p = ctx.createStereoPanner();
    p.pan.value = (Math.random() - 0.5) * 0.7;
    s.connect(bp);
    bp.connect(g);
    g.connect(p);
    p.connect(dest);
    s.start(now, Math.random(), 0.38);
  }

  // Soft distant PBX desk phone ring across the bank floor (two gentle warbled chirps)
  private playOfficePhoneRing(dest: AudioNode, level = 0.1): void {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const pan = (Math.random() < 0.5 ? -1 : 1) * (0.42 + Math.random() * 0.36);
    const ringCount = Math.random() < 0.55 ? 2 : 1;

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 2100;
    const panner = ctx.createStereoPanner();
    panner.pan.value = pan;
    lp.connect(panner);
    panner.connect(dest);

    for (let r = 0; r < ringCount; r++) {
      const start = now + r * 2.15;
      const dur = 0.85;

      const osc1 = ctx.createOscillator();
      osc1.type = 'sine';
      osc1.frequency.setValueAtTime(840 + (r === 0 ? 0 : 0), start);

      const osc2 = ctx.createOscillator();
      osc2.type = 'sine';
      osc2.frequency.setValueAtTime(1060, start);

      // Gentle 18Hz ring modulation warble characteristic of office desk phones
      const lfo = ctx.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.value = 18;
      const lfoGain = ctx.createGain();
      lfoGain.gain.value = 0.42;

      const ringEnv = ctx.createGain();
      ringEnv.gain.setValueAtTime(0.0001, start);
      ringEnv.gain.linearRampToValueAtTime(level, start + 0.03);
      ringEnv.gain.setValueAtTime(level, start + dur - 0.06);
      ringEnv.gain.exponentialRampToValueAtTime(0.0001, start + dur);

      const carrierGain = ctx.createGain();
      carrierGain.gain.value = 0.58;

      lfo.connect(lfoGain);
      lfoGain.connect(carrierGain.gain);

      osc1.connect(carrierGain);
      osc2.connect(carrierGain);
      carrierGain.connect(ringEnv);
      ringEnv.connect(lp);

      osc1.start(start);
      osc2.start(start);
      lfo.start(start);
      osc1.stop(start + dur + 0.04);
      osc2.stop(start + dur + 0.04);
      lfo.stop(start + dur + 0.04);
    }
  }

  private stopAllChatterPlayback(): void {
    this.chatterLoopToken += 1;
    if (this.chatterLoopTimer !== null) {
      window.clearTimeout(this.chatterLoopTimer);
      this.chatterLoopTimer = null;
    }
    if (this.chatterAbortController) {
      this.chatterAbortController.abort();
      this.chatterAbortController = null;
    }
    for (const src of this.activeChatterSources) {
      try {
        src.onended = null;
        src.stop();
        src.disconnect();
      } catch {
        // ignore
      }
    }
    this.activeChatterSources.clear();
    for (const node of this.activeChatterNodes) {
      try {
        node.disconnect();
      } catch {
        // ignore
      }
    }
    this.activeChatterNodes.clear();
  }

  private async fetchChatterVignette(
    envId: EnvironmentId,
    signal: AbortSignal
  ): Promise<BackgroundChatterVignette | null> {
    const exclude = (this.playedVignetteIds.get(envId) ?? []).slice(-6);
    try {
      const qs = new URLSearchParams({ envId });
      if (exclude.length > 0) qs.set('exclude', exclude.join(','));
      const res = await fetch(apiUrl(`/api/environment-chatter?${qs.toString()}`), {
        signal,
      });
      if (res.ok) {
        const data = (await res.json()) as {
          vignette?: BackgroundChatterVignette | null;
        };
        if (data?.vignette && data.vignette.turns?.length > 0) {
          const cached = this.localVignetteCache.get(envId) ?? [];
          if (!cached.some((v) => v.id === data.vignette!.id)) {
            this.localVignetteCache.set(
              envId,
              [...cached, data.vignette].slice(-5)
            );
          }
          return data.vignette;
        }
      }
    } catch {
      // Fall back below if network or abort happened
    }

    const fallbackPool = this.localVignetteCache.get(envId) ?? [];
    if (fallbackPool.length > 0) {
      return fallbackPool[Math.floor(Math.random() * fallbackPool.length)];
    }
    return null;
  }

  private scheduleVignettePlayback(
    vignette: BackgroundChatterVignette,
    mode: 'swell' | 'distant_murmur',
    token: number
  ): number {
    const ctx = this.ctx;
    const bus = this.chatterGroupGainNode;
    if (!ctx || !bus || token !== this.chatterLoopToken) return 0;

    if (ctx.state === 'suspended') {
      void ctx.resume();
    }

    const decodedTurns: Array<{
      buffer: AudioBuffer;
      panOffset: number;
      gapMs: number;
    }> = [];
    for (const t of vignette.turns) {
      const buf = decodePcm16Base64ToAudioBuffer(ctx, t.pcm24kBase64);
      if (buf) {
        decodedTurns.push({
          buffer: buf,
          panOffset: t.panOffset ?? 0,
          gapMs: t.gapMs ?? 130,
        });
      }
    }
    if (decodedTurns.length === 0) return 0;

    let totalSec = 0;
    for (const dt of decodedTurns) {
      totalSec += dt.buffer.duration + dt.gapMs / 1000;
    }

    const startTime = ctx.currentTime + 0.08;
    const basePan =
      mode === 'distant_murmur'
        ? (Math.random() < 0.5 ? -1 : 1) * (0.48 + Math.random() * 0.25)
        : (Math.random() - 0.5) * 0.58;

    // Gentle distance filter + muted gain envelope so colleagues chat naturally behind Elizabeth
    const distHp = ctx.createBiquadFilter();
    distHp.type = 'highpass';
    distHp.frequency.value = mode === 'distant_murmur' ? 245 : 180;
    distHp.Q.value = 0.65;

    const swellLp = ctx.createBiquadFilter();
    swellLp.type = 'lowpass';
    swellLp.Q.value = 0.6;

    const swellGain = ctx.createGain();

    const reflDelay = ctx.createDelay(0.1);
    reflDelay.delayTime.value = mode === 'distant_murmur' ? 0.038 : 0.026;
    const reflLp = ctx.createBiquadFilter();
    reflLp.type = 'lowpass';
    reflLp.frequency.value = 1850;
    const reflGain = ctx.createGain();
    reflGain.gain.value = mode === 'distant_murmur' ? 0.16 : 0.13;

    if (mode === 'distant_murmur') {
      swellLp.frequency.setValueAtTime(1450, startTime);
      swellGain.gain.setValueAtTime(0.001, startTime);
      swellGain.gain.linearRampToValueAtTime(0.17, startTime + 0.9);
      swellGain.gain.setValueAtTime(
        0.15,
        Math.max(startTime + 0.95, startTime + totalSec - 1.1)
      );
      swellGain.gain.exponentialRampToValueAtTime(
        0.001,
        startTime + totalSec + 0.15
      );
    } else {
      // Colleagues chatting audibly yet muted a bit so Elizabeth remains clear and dominant
      const peakStart = Math.min(startTime + 0.95, startTime + totalSec * 0.28);
      const fadeBegin = Math.max(peakStart + 0.25, startTime + totalSec - 1.25);

      swellLp.frequency.setValueAtTime(1800, startTime);
      swellLp.frequency.linearRampToValueAtTime(3650, peakStart);
      swellLp.frequency.setValueAtTime(3400, fadeBegin);
      swellLp.frequency.exponentialRampToValueAtTime(
        1500,
        startTime + totalSec + 0.12
      );

      swellGain.gain.setValueAtTime(0.001, startTime);
      swellGain.gain.linearRampToValueAtTime(0.2, startTime + 0.24);
      swellGain.gain.linearRampToValueAtTime(0.46, peakStart);
      swellGain.gain.linearRampToValueAtTime(0.41, fadeBegin);
      swellGain.gain.exponentialRampToValueAtTime(
        0.001,
        startTime + totalSec + 0.18
      );
    }

    distHp.connect(swellLp);
    swellLp.connect(swellGain);
    swellGain.connect(bus);

    swellGain.connect(reflDelay);
    reflDelay.connect(reflLp);
    reflLp.connect(reflGain);
    reflGain.connect(bus);

    this.activeChatterNodes.add(distHp);
    this.activeChatterNodes.add(swellLp);
    this.activeChatterNodes.add(swellGain);
    this.activeChatterNodes.add(reflDelay);
    this.activeChatterNodes.add(reflLp);
    this.activeChatterNodes.add(reflGain);

    let cursor = startTime;
    for (let idx = 0; idx < decodedTurns.length; idx++) {
      const turn = decodedTurns[idx];
      const src = ctx.createBufferSource();
      src.buffer = turn.buffer;

      const panner = ctx.createStereoPanner();
      panner.pan.value = Math.max(-0.84, Math.min(0.84, basePan + turn.panOffset));

      src.connect(panner);
      panner.connect(distHp);

      this.activeChatterSources.add(src);
      this.activeChatterNodes.add(panner);

      const isLast = idx === decodedTurns.length - 1;
      src.onended = () => {
        this.activeChatterSources.delete(src);
        try {
          src.disconnect();
          panner.disconnect();
        } catch {
          // ignore
        }
        this.activeChatterNodes.delete(panner);
        if (isLast) {
          for (const node of [distHp, swellLp, swellGain, reflDelay, reflLp, reflGain]) {
            try {
              node.disconnect();
            } catch {
              // ignore
            }
            this.activeChatterNodes.delete(node);
          }
        }
      };

      try {
        src.start(cursor);
      } catch {
        // ignore
      }
      cursor += turn.buffer.duration + turn.gapMs / 1000;
    }

    return Math.round(totalSec * 1000);
  }

  private startChatterLoop(envId: EnvironmentId): void {
    this.stopAllChatterPlayback();
    const token = this.chatterLoopToken;

    void fetch(apiUrl('/api/environment-chatter/warmup'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ environmentId: envId }),
    }).catch(() => {});

    const runCycle = async () => {
      if (!this.isPlaying || token !== this.chatterLoopToken) {
        return;
      }

      const abort = new AbortController();
      this.chatterAbortController = abort;
      const vignette = await this.fetchChatterVignette(envId, abort.signal);
      if (abort.signal.aborted || !this.isPlaying || token !== this.chatterLoopToken) {
        return;
      }

      if (!vignette) {
        this.chatterLoopTimer = window.setTimeout(() => {
          void runCycle();
        }, 5000);
        return;
      }

      const played = this.playedVignetteIds.get(envId) ?? [];
      this.playedVignetteIds.set(envId, [...played, vignette.id].slice(-6));

      const dest = this.activeScene?.sceneGain ?? this.masterGainNode;
      if (dest && !this.isChatterSuppressed) {
        const roll = Math.random();
        if (roll < 0.48) this.playFootsteps('passing');
        else if (roll < 0.72) this.playOfficePhoneRing(dest, 0.09);
      }

      const playedMs = this.scheduleVignettePlayback(vignette, 'swell', token);
      if (playedMs > 0 && vignette.summary && !this.isChatterSuppressed) {
        this.onChatterActivityListener?.(vignette.summary);
      }

      // Occasionally layer a soft distant second office conversation across the floor
      const cached = this.localVignetteCache.get(envId) ?? [];
      if (cached.length >= 2 && Math.random() < 0.45) {
        const secondary = cached.find((c) => c.id !== vignette.id);
        if (secondary) {
          const offsetMs = Math.min(3000, Math.max(1000, Math.round(playedMs * 0.35)));
          window.setTimeout(() => {
            if (token === this.chatterLoopToken && this.isPlaying) {
              this.scheduleVignettePlayback(secondary, 'distant_murmur', token);
            }
          }, offsetMs);
        }
      }

      const pauseMs = 3800 + Math.floor(Math.random() * 4200);
      this.chatterLoopTimer = window.setTimeout(() => {
        void runCycle();
      }, Math.max(3500, playedMs + pauseMs));
    };

    this.chatterLoopTimer = window.setTimeout(() => {
      void runCycle();
    }, 500);
  }

  async startEnvironment(_envId: EnvironmentId = 'office-meeting'): Promise<void> {
    this.desiredEnvId = 'office-meeting';
    this.isPlaying = true;
    await this.initOnUserGesture();
    if (!this.isPlaying) return;

    if (this.activeScene?.id === 'office-meeting') {
      this.applyMasterGain(0.12);
      return;
    }

    this.fadeOutActiveScene(150);
    this.activeScene = this.buildBankOfficeScene();
    this.applyMasterGain(0.2);
    this.startChatterLoop('office-meeting');
  }

  async switchEnvironment(_envId: EnvironmentId = 'office-meeting'): Promise<void> {
    this.desiredEnvId = 'office-meeting';
    if (this.isPlaying) {
      await this.startEnvironment('office-meeting');
    }
  }

  stop(): void {
    this.isPlaying = false;
    this.stopAllChatterPlayback();
    this.applyMasterGain(0.1);
    this.fadeOutActiveScene(180);
  }

  private fadeOutActiveScene(fadeMs: number): void {
    const scene = this.activeScene;
    if (!scene) return;
    this.activeScene = null;

    if (scene.audioEl) {
      try {
        scene.audioEl.volume = 0;
      } catch {
        // ignore
      }
    }

    window.setTimeout(() => {
      scene.cleanup();
    }, fadeMs + 50);
  }

  async dispose(): Promise<void> {
    this.stop();
    this.onChatterActivityListener = null;
    this.activeScene?.cleanup();
    this.activeScene = null;
    this.subCutNode?.disconnect();
    this.voicePocketNode?.disconnect();
    this.duckGainNode?.disconnect();
    this.chatterGroupGainNode?.disconnect();
    this.masterGainNode?.disconnect();
    this.subCutNode = null;
    this.voicePocketNode = null;
    this.duckGainNode = null;
    this.chatterGroupGainNode = null;
    this.masterGainNode = null;
    this.softNoiseBuffer = null;
    this.pinkNoiseBuffer = null;

    if (this.ctx) {
      try {
        await this.ctx.close();
      } catch {
        // ignore
      }
      this.ctx = null;
    }
  }

  private buildBankOfficeScene(): ActiveScene {
    const ctx = this.ctx!;
    const sceneGain = ctx.createGain();
    sceneGain.gain.setValueAtTime(0.001, ctx.currentTime);
    sceneGain.gain.setTargetAtTime(1.0, ctx.currentTime, 0.14);
    sceneGain.connect(this.subCutNode!);

    let audioEl: HTMLAudioElement | null = null;
    let mediaNode: MediaElementAudioSourceNode | null = null;
    let officeLp: BiquadFilterNode | null = null;
    let stopped = false;
    const timers: number[] = [];
    const activeNodes: AudioNode[] = [];
    const activeSources: Array<{ stop: () => void }> = [];

    const startNoiseLoop = (
      buffer: AudioBuffer | null,
      filterType: BiquadFilterType,
      freq: number,
      q: number,
      gainVal: number
    ) => {
      if (!buffer) return;
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.loop = true;

      const filter = ctx.createBiquadFilter();
      filter.type = filterType;
      filter.frequency.value = freq;
      filter.Q.value = q;

      const g = ctx.createGain();
      g.gain.value = gainVal;

      src.connect(filter);
      filter.connect(g);
      g.connect(sceneGain);
      src.start();
      activeSources.push(src);
      activeNodes.push(src, filter, g);
    };

    const scheduleLoop = (minMs: number, maxMs: number, fn: () => void) => {
      const tick = () => {
        if (stopped || this.activeScene?.sceneGain !== sceneGain) return;
        const delay =
          minMs + Math.floor(Math.random() * Math.max(100, maxMs - minMs));
        const id = window.setTimeout(() => {
          if (stopped || this.activeScene?.sceneGain !== sceneGain) return;
          fn();
          tick();
        }, delay);
        timers.push(id);
      };
      tick();
    };

    try {
      audioEl = new Audio(OFFICE_AUDIO_URL);
      audioEl.loop = true;
      audioEl.crossOrigin = 'anonymous';
      // Gently softened so authentic bank office room murmur sits comfortably under Elizabeth
      audioEl.volume = 0.58;

      mediaNode = ctx.createMediaElementSource(audioEl);
      officeLp = ctx.createBiquadFilter();
      officeLp.type = 'lowpass';
      officeLp.frequency.value = 3800;
      mediaNode.connect(officeLp);
      officeLp.connect(sceneGain);
      audioEl.play().catch(() => {});
    } catch {
      // Fallback soft office airflow below
    }

    // Subtle HVAC room tone
    startNoiseLoop(this.softNoiseBuffer, 'lowpass', 240, 0.6, 0.065);

    // Authentic sporadic office activities: keyboard typing, footsteps, paper flipping, distant phones ringing
    scheduleLoop(4_800, 10_500, () => {
      const r = Math.random();
      if (r < 0.36) this.playTypingBurst(sceneGain, 0.085);
      else if (r < 0.62) this.playFootsteps('passing');
      else if (r < 0.82) this.playPaperShuffle(sceneGain, 0.05);
      else this.playOfficePhoneRing(sceneGain, 0.095);
    });

    // Dedicated occasional distant desk phone ring loop so phones feel naturally present
    scheduleLoop(18_000, 34_000, () => {
      if (!this.isChatterSuppressed) {
        this.playOfficePhoneRing(sceneGain, 0.095);
      }
    });

    const cleanup = () => {
      stopped = true;
      for (const id of timers) window.clearTimeout(id);
      for (const s of activeSources) {
        try {
          s.stop();
        } catch {
          // ignore
        }
      }
      for (const n of activeNodes) {
        try {
          n.disconnect();
        } catch {
          // ignore
        }
      }
      if (audioEl) {
        try {
          audioEl.pause();
          audioEl.src = '';
        } catch {
          // ignore
        }
      }
      if (officeLp) {
        try {
          officeLp.disconnect();
        } catch {
          // ignore
        }
      }
      if (mediaNode) {
        try {
          mediaNode.disconnect();
        } catch {
          // ignore
        }
      }
      try {
        sceneGain.disconnect();
      } catch {
        // ignore
      }
    };

    return { id: 'office-meeting', sceneGain, audioEl, cleanup };
  }
}
