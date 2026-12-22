const TARGET_INPUT_SAMPLE_RATE = 16000;
const MODEL_OUTPUT_SAMPLE_RATE = 24000;

const CAPTURE_WORKLET_CODE = `
class LinkAiPcmCaptureProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (input && input[0] && input[0].length > 0) {
      const channel = input[0];
      const copy = new Float32Array(channel.length);
      copy.set(channel);
      this.port.postMessage(copy, [copy.buffer]);
    }
    return true;
  }
}
registerProcessor('link-ai-pcm-capture', LinkAiPcmCaptureProcessor);
`;

const PLAYER_WORKLET_CODE = `
class LinkAiPcmPlayerProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.modelRate = 24000;
    this.outputRate = options?.processorOptions?.outputRate || sampleRate || 24000;
    this.step = this.modelRate / this.outputRate;

    this.capacity = this.modelRate * 32;
    this.ring = new Float32Array(this.capacity);
    this.readIdx = 0;
    this.writeIdx = 0;
    this.buffered = 0;

    this.initialPrebuffer = Math.floor(this.modelRate * 0.055);
    this.resumePrebuffer = Math.floor(this.modelRate * 0.025);
    this.currentPrebuffer = this.initialPrebuffer;
    this.isBuffering = true;
    this.turnDraining = false;

    this.s0 = 0;
    this.s1 = 0;
    this.s2 = 0;
    this.s3 = 0;
    this.fracPhase = 0;
    this.primed = false;

    this.envelope = 0;
    this.fadeOutRemaining = 0;
    this.fadeOutTotal = 160;
    this.lastOut = 0;
    this.wasPlaying = false;
    this.silenceTailSamples = 0;
    this.idleHoldSamples = Math.floor(this.outputRate * 0.22);

    this.limitKnee = 0.72;
    this.limitHeadroom = 0.26;

    this.port.onmessage = (event) => {
      const msg = event.data;
      if (!msg) return;

      if (msg.type === 'push' && msg.samples) {
        const samples = msg.samples;
        if (this.buffered + samples.length > this.capacity) {
          const overflow = this.buffered + samples.length - this.capacity;
          this.readIdx = (this.readIdx + overflow) % this.capacity;
          this.buffered -= overflow;
        }
        for (let i = 0; i < samples.length; i++) {
          this.ring[this.writeIdx] = samples[i];
          this.writeIdx = (this.writeIdx + 1) % this.capacity;
        }
        this.buffered += samples.length;
        this.turnDraining = false;
        this.silenceTailSamples = 0;
        if (this.isBuffering && this.buffered >= this.currentPrebuffer) {
          this.isBuffering = false;
        }
      } else if (msg.type === 'flush') {
        this.turnDraining = true;
        if (this.buffered > 0) {
          this.isBuffering = false;
        }
      } else if (msg.type === 'clear') {
        this.readIdx = 0;
        this.writeIdx = 0;
        this.buffered = 0;
        this.isBuffering = true;
        this.currentPrebuffer = this.initialPrebuffer;
        this.turnDraining = false;
        this.primed = false;
        this.fracPhase = 0;
        this.s0 = 0;
        this.s1 = 0;
        this.s2 = 0;
        this.s3 = 0;
        this.silenceTailSamples = 0;
        if (this.wasPlaying) {
          this.fadeOutRemaining = this.fadeOutTotal;
        } else {
          this.envelope = 0;
          this.lastOut = 0;
        }
      }
    };
  }

  popSample() {
    if (this.buffered <= 0) return null;
    const val = this.ring[this.readIdx];
    this.readIdx = (this.readIdx + 1) % this.capacity;
    this.buffered--;
    return val;
  }

  hermite(y0, y1, y2, y3, mu) {
    const mu2 = mu * mu;
    const a0 = -0.5 * y0 + 1.5 * y1 - 1.5 * y2 + 0.5 * y3;
    const a1 = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
    const a2 = -0.5 * y0 + 0.5 * y2;
    const a3 = y1;
    return a0 * mu * mu2 + a1 * mu2 + a2 * mu + a3;
  }

  saturate(x) {
    // Transparent below 0.72 so whispers, breaths, and sighs keep natural dynamics;
    // soft-knee limiting above 0.72 prevents harsh clipping on loud laughs or coughs.
    const abs = Math.abs(x);
    if (abs <= this.limitKnee) return x;
    const excess = (abs - this.limitKnee) / this.limitHeadroom;
    const limited = this.limitKnee + this.limitHeadroom * Math.tanh(excess);
    return x < 0 ? -limited : limited;
  }

  process(_inputs, outputs) {
    const out = outputs[0]?.[0];
    if (!out) return true;

    const len = out.length;

    if (this.fadeOutRemaining > 0) {
      for (let i = 0; i < len; i++) {
        if (this.fadeOutRemaining > 0) {
          const ratio = this.fadeOutRemaining / this.fadeOutTotal;
          this.lastOut *= 0.96;
          out[i] = this.lastOut * ratio;
          this.fadeOutRemaining--;
        } else {
          out[i] = 0;
        }
      }
      this.envelope = 0;
      if (this.fadeOutRemaining === 0 && this.wasPlaying) {
        this.wasPlaying = false;
        this.port.postMessage({ type: 'idle' });
      }
      return true;
    }

    if (this.isBuffering && !this.turnDraining) {
      for (let i = 0; i < len; i++) {
        this.lastOut *= 0.9;
        out[i] = Math.abs(this.lastOut) > 1e-5 ? this.lastOut : 0;
      }
      if (this.wasPlaying) {
        this.silenceTailSamples += len;
        if (this.silenceTailSamples >= this.idleHoldSamples) {
          this.wasPlaying = false;
          this.currentPrebuffer = this.initialPrebuffer;
          this.port.postMessage({ type: 'idle' });
        }
      }
      return true;
    }

    if (this.buffered === 0 && !this.primed) {
      for (let i = 0; i < len; i++) {
        this.lastOut *= 0.9;
        out[i] = Math.abs(this.lastOut) > 1e-5 ? this.lastOut : 0;
      }
      this.envelope = 0;
      if (this.wasPlaying) {
        if (this.turnDraining) {
          this.wasPlaying = false;
          this.turnDraining = false;
          this.currentPrebuffer = this.initialPrebuffer;
          this.port.postMessage({ type: 'idle' });
        } else {
          this.silenceTailSamples += len;
          if (this.silenceTailSamples >= this.idleHoldSamples) {
            this.wasPlaying = false;
            this.currentPrebuffer = this.initialPrebuffer;
            this.port.postMessage({ type: 'idle' });
          }
        }
      }
      this.isBuffering = !this.turnDraining;
      return true;
    }

    if (!this.primed) {
      if (this.buffered < 4 && !this.turnDraining) {
        out.fill(0);
        return true;
      }
      this.s0 = this.popSample() ?? 0;
      this.s1 = this.popSample() ?? this.s0;
      this.s2 = this.popSample() ?? this.s1;
      this.s3 = this.popSample() ?? this.s2;
      this.fracPhase = 0;
      this.primed = true;
    }

    this.silenceTailSamples = 0;
    if (!this.wasPlaying) {
      this.wasPlaying = true;
      this.port.postMessage({ type: 'playing' });
    }

    for (let i = 0; i < len; i++) {
      while (this.fracPhase >= 1.0) {
        const next = this.popSample();
        if (next === null) {
          this.primed = false;
          this.envelope = 0;
          this.isBuffering = !this.turnDraining;
          this.currentPrebuffer = this.resumePrebuffer;
          for (let j = i; j < len; j++) {
            this.lastOut *= 0.92;
            out[j] = Math.abs(this.lastOut) > 1e-5 ? this.lastOut : 0;
          }
          if (this.turnDraining && this.wasPlaying) {
            this.wasPlaying = false;
            this.turnDraining = false;
            this.currentPrebuffer = this.initialPrebuffer;
            this.port.postMessage({ type: 'idle' });
          }
          return true;
        }
        this.s0 = this.s1;
        this.s1 = this.s2;
        this.s2 = this.s3;
        this.s3 = next;
        this.fracPhase -= 1.0;
      }

      let sample =
        this.step === 1
          ? this.s1
          : this.hermite(this.s0, this.s1, this.s2, this.s3, this.fracPhase);

      sample = this.saturate(sample);

      if (this.envelope < 1) {
        this.envelope = Math.min(1, this.envelope + 0.03);
        sample *= this.envelope;
      }

      this.lastOut = sample;
      out[i] = sample;
      this.fracPhase += this.step;
    }

    if (this.buffered === 0 && this.turnDraining && this.wasPlaying) {
      this.primed = false;
      this.wasPlaying = false;
      this.turnDraining = false;
      this.isBuffering = true;
      this.currentPrebuffer = this.initialPrebuffer;
      this.port.postMessage({ type: 'idle' });
    }

    return true;
  }
}
registerProcessor('link-ai-pcm-player', LinkAiPcmPlayerProcessor);
`;

function computeRms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    sum += samples[i] * samples[i];
  }
  return Math.sqrt(sum / samples.length);
}

function float32ToPcm16Base64(float32: Float32Array): string {
  const bytes = new Uint8Array(float32.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < float32.length; i++) {
    const clamped = Math.max(-1, Math.min(1, float32[i]));
    const int16 = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
    view.setInt16(i * 2, int16, true);
  }

  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function base64Pcm16ToFloat32(base64: string): Float32Array {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const sampleCount = Math.floor(bytes.length / 2);
  const float32 = new Float32Array(sampleCount);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < sampleCount; i++) {
    float32[i] = view.getInt16(i * 2, true) / 32768;
  }
  return float32;
}

export class VoiceAudioEngine {
  private inputCtx: AudioContext | null = null;
  private outputCtx: AudioContext | null = null;
  private mediaStream: MediaStream | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private micHighpassNode: BiquadFilterNode | null = null;

  private captureWorkletNode: AudioWorkletNode | null = null;
  private scriptNode: ScriptProcessorNode | null = null;
  private silentGainNode: GainNode | null = null;

  private playerWorkletNode: AudioWorkletNode | null = null;
  private monitorWorkletNode: AudioWorkletNode | null = null;
  private monitorFilterNode: BiquadFilterNode | null = null;
  private monitorGainNode: GainNode | null = null;
  private highpassNode: BiquadFilterNode | null = null;
  private warmthNode: BiquadFilterNode | null = null;
  private presenceNode: BiquadFilterNode | null = null;
  private airShelfNode: BiquadFilterNode | null = null;
  private compressorNode: DynamicsCompressorNode | null = null;
  private distanceFilterNode: BiquadFilterNode | null = null;
  private stereoPannerNode: StereoPannerNode | null = null;
  private distanceGainNode: GainNode | null = null;
  private outputGainNode: GainNode | null = null;
  private spatialPerspective: 'phone' | 'counter' | 'distant' = 'phone';
  private audioRouteMode: 'speaker' | 'earpiece' = 'speaker';
  private preferredSinkId = '';

  private inputAnalyser: AnalyserNode | null = null;
  private outputAnalyser: AnalyserNode | null = null;

  private fallbackActiveSources = new Set<AudioBufferSourceNode>();
  private fallbackNextStartTime = 0;
  private monitorActiveSources = new Set<AudioBufferSourceNode>();
  private monitorNextStartTime = 0;

  private isMicMuted = false;
  private isSpeakerOn = true;
  private outputVolume = Math.pow(0.85, 1.35);
  private isPlayingAudio = false;
  private isPlayingMonitorAudio = false;
  private offlineSpeechActive = false;
  private onPlaybackChangeCallback: ((playing: boolean) => void) | null = null;
  private raw16kFrameListener:
    | ((samples16k: Float32Array, rms: number) => void)
    | null = null;
  private speechActivityListener: ((rms: number) => void) | null = null;
  private ambientNoiseListener:
    | ((state: { noisy: boolean; level: number }) => void)
    | null = null;

  private rawInputQueue: number[] = [];
  private rawInputPos = 0;
  private resampled16kQueue: number[] = [];

  private captureBlobUrl: string | null = null;
  private playerBlobUrl: string | null = null;

  private inputFreqData = new Uint8Array(64);
  private outputFreqData = new Uint8Array(64);

  setOnPlaybackChange(cb: ((playing: boolean) => void) | null): void {
    this.onPlaybackChangeCallback = cb;
  }

  setRaw16kFrameListener(
    cb: ((samples16k: Float32Array, rms: number) => void) | null
  ): void {
    this.raw16kFrameListener = cb;
  }

  setSpeechActivityListener(cb: ((rms: number) => void) | null): void {
    this.speechActivityListener = cb;
  }

  setAmbientNoiseListener(
    cb: ((state: { noisy: boolean; level: number }) => void) | null
  ): void {
    this.ambientNoiseListener = cb;
  }

  setOfflineSpeechActive(active: boolean): void {
    this.offlineSpeechActive = active;
  }

  async initPlaybackOnUserGesture(): Promise<void> {
    if (!this.outputCtx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      this.outputCtx = new AudioCtx({
        sampleRate: MODEL_OUTPUT_SAMPLE_RATE,
        latencyHint: 'interactive',
      });
    }
    if (this.outputCtx.state === 'suspended') {
      await this.outputCtx.resume();
    }

    if (!this.outputGainNode || !this.outputAnalyser) {
      const ctx = this.outputCtx;

      // 1. Sub-bass rumble cut while preserving intimate chest warmth
      this.highpassNode = ctx.createBiquadFilter();
      this.highpassNode.type = 'highpass';
      this.highpassNode.frequency.value = 68;
      this.highpassNode.Q.value = 0.65;

      // 2. Natural close-mic vocal body
      this.warmthNode = ctx.createBiquadFilter();
      this.warmthNode.type = 'peaking';
      this.warmthNode.frequency.value = 210;
      this.warmthNode.Q.value = 0.85;
      this.warmthNode.gain.value = 1.5;

      // 3. Clear consonant & giggle articulation without harshness
      this.presenceNode = ctx.createBiquadFilter();
      this.presenceNode.type = 'peaking';
      this.presenceNode.frequency.value = 3100;
      this.presenceNode.Q.value = 0.72;
      this.presenceNode.gain.value = 1.4;

      // 4. Silky breath, sigh, and whisper air shelf
      this.airShelfNode = ctx.createBiquadFilter();
      this.airShelfNode.type = 'highshelf';
      this.airShelfNode.frequency.value = 8500;
      this.airShelfNode.gain.value = 1.8;

      // 5. Gentle transparent leveler keeping whispers delicate and laughs comfortable
      this.compressorNode = ctx.createDynamicsCompressor();
      this.compressorNode.threshold.value = -12;
      this.compressorNode.knee.value = 30;
      this.compressorNode.ratio.value = 1.6;
      this.compressorNode.attack.value = 0.022;
      this.compressorNode.release.value = 0.28;

      // 6. Subtle spatial perspective (close phone vs turned away toward bank counter)
      this.distanceFilterNode = ctx.createBiquadFilter();
      this.distanceFilterNode.type = 'highshelf';
      this.distanceFilterNode.frequency.value = 4600;
      this.distanceFilterNode.gain.value =
        this.spatialPerspective === 'distant'
          ? -6.5
          : this.spatialPerspective === 'counter'
            ? -4.2
            : 0;

      this.stereoPannerNode = ctx.createStereoPanner();
      this.stereoPannerNode.pan.value =
        this.spatialPerspective === 'distant'
          ? -0.22
          : this.spatialPerspective === 'counter'
            ? 0.24
            : 0;

      this.distanceGainNode = ctx.createGain();
      this.distanceGainNode.gain.value =
        this.spatialPerspective === 'distant'
          ? 0.58
          : this.spatialPerspective === 'counter'
            ? 0.78
            : 1.0;

      this.outputGainNode = ctx.createGain();
      this.outputGainNode.gain.value = this.getEffectiveOutputGain();

      this.monitorFilterNode = ctx.createBiquadFilter();
      this.monitorFilterNode.type = 'lowpass';
      this.monitorFilterNode.frequency.value = 5400;
      this.monitorFilterNode.Q.value = 0.7;

      this.monitorGainNode = ctx.createGain();
      this.monitorGainNode.gain.value = 0.94;

      this.outputAnalyser = ctx.createAnalyser();
      this.outputAnalyser.fftSize = 128;
      this.outputAnalyser.smoothingTimeConstant = 0.65;
      this.outputFreqData = new Uint8Array(
        this.outputAnalyser.frequencyBinCount
      );

      this.highpassNode.connect(this.warmthNode);
      this.warmthNode.connect(this.presenceNode);
      this.presenceNode.connect(this.airShelfNode);
      this.airShelfNode.connect(this.compressorNode);
      this.compressorNode.connect(this.distanceFilterNode);
      this.distanceFilterNode.connect(this.stereoPannerNode);
      this.stereoPannerNode.connect(this.distanceGainNode);
      this.distanceGainNode.connect(this.outputGainNode);

      this.monitorFilterNode.connect(this.monitorGainNode);
      this.monitorGainNode.connect(this.outputGainNode);

      this.outputGainNode.connect(this.outputAnalyser);
      this.outputAnalyser.connect(ctx.destination);

      if (this.preferredSinkId) {
        await this.applySinkId(this.preferredSinkId);
      }
    }

    if (
      !this.playerWorkletNode &&
      this.outputCtx.audioWorklet &&
      typeof Blob !== 'undefined'
    ) {
      try {
        const blob = new Blob([PLAYER_WORKLET_CODE], {
          type: 'application/javascript',
        });
        this.playerBlobUrl = URL.createObjectURL(blob);
        await this.outputCtx.audioWorklet.addModule(this.playerBlobUrl);
        this.playerWorkletNode = new AudioWorkletNode(
          this.outputCtx,
          'link-ai-pcm-player',
          {
            numberOfInputs: 0,
            numberOfOutputs: 1,
            outputChannelCount: [1],
            processorOptions: { outputRate: this.outputCtx.sampleRate },
          }
        );
        this.playerWorkletNode.port.onmessage = (
          event: MessageEvent<{ type: 'playing' | 'idle' }>
        ) => {
          if (event.data?.type === 'playing') {
            this.isPlayingAudio = true;
            this.onPlaybackChangeCallback?.(true);
          } else if (event.data?.type === 'idle') {
            this.isPlayingAudio = false;
            this.onPlaybackChangeCallback?.(false);
          }
        };
        if (this.highpassNode) {
          this.playerWorkletNode.connect(this.highpassNode);
        }

        this.monitorWorkletNode = new AudioWorkletNode(
          this.outputCtx,
          'link-ai-pcm-player',
          {
            numberOfInputs: 0,
            numberOfOutputs: 1,
            outputChannelCount: [1],
            processorOptions: { outputRate: this.outputCtx.sampleRate },
          }
        );
        this.monitorWorkletNode.port.onmessage = (
          event: MessageEvent<{ type: 'playing' | 'idle' }>
        ) => {
          if (event.data?.type === 'playing') {
            this.isPlayingMonitorAudio = true;
          } else if (event.data?.type === 'idle') {
            this.isPlayingMonitorAudio = false;
          }
        };
        if (this.monitorFilterNode) {
          this.monitorWorkletNode.connect(this.monitorFilterNode);
        }
      } catch {
        this.playerWorkletNode = null;
        this.monitorWorkletNode = null;
      }
    }

    this.fallbackNextStartTime = this.outputCtx.currentTime;
    this.monitorNextStartTime = this.outputCtx.currentTime;
  }

  async startMicrophone(
    noiseSuppression: boolean,
    onPcmChunk: (base64Pcm16k: string) => void
  ): Promise<void> {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error(
        'Microphone access requires HTTPS or a supported mobile browser.'
      );
    }

    this.mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression,
        autoGainControl: true,
        channelCount: 1,
      },
    });

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;

    this.inputCtx = new AudioCtx({
      sampleRate: TARGET_INPUT_SAMPLE_RATE,
      latencyHint: 'interactive',
    });
    if (this.inputCtx.state === 'suspended') {
      await this.inputCtx.resume();
    }

    this.sourceNode = this.inputCtx.createMediaStreamSource(this.mediaStream);

    // Strip wind, AC rumble, and phone-handling thuds below 95Hz before VAD sees audio
    this.micHighpassNode = this.inputCtx.createBiquadFilter();
    this.micHighpassNode.type = 'highpass';
    this.micHighpassNode.frequency.value = 95;
    this.micHighpassNode.Q.value = 0.7;

    this.inputAnalyser = this.inputCtx.createAnalyser();
    this.inputAnalyser.fftSize = 128;
    this.inputAnalyser.smoothingTimeConstant = 0.65;
    this.inputFreqData = new Uint8Array(this.inputAnalyser.frequencyBinCount);

    this.silentGainNode = this.inputCtx.createGain();
    this.silentGainNode.gain.value = 0;

    this.sourceNode.connect(this.micHighpassNode);
    this.micHighpassNode.connect(this.inputAnalyser);

    const actualSampleRate = this.inputCtx.sampleRate;
    const step = actualSampleRate / TARGET_INPUT_SAMPLE_RATE;
    const samplesPerFrame = Math.floor(TARGET_INPUT_SAMPLE_RATE * 0.04); // 40ms frames
    this.rawInputQueue = [];
    this.rawInputPos = 0;
    this.resampled16kQueue = [];

    // Adaptive ambient noise floor tracker (attenuates stationary fan/room hiss gently)
    let noiseFloor = 0.004;
    const windowRms: number[] = [];
    let noisyStreak = 0;
    let quietStreak = 0;
    let currentlyNoisy = false;

    const handleRawFloatFrame = (frame: Float32Array) => {
      if (this.isMicMuted) return;

      for (let i = 0; i < frame.length; i++) {
        this.rawInputQueue.push(frame[i]);
      }

      if (step === 1) {
        while (this.rawInputQueue.length > 0) {
          this.resampled16kQueue.push(this.rawInputQueue.shift()!);
        }
      } else {
        const halfWin = Math.max(0.5, step * 0.5);
        while (this.rawInputPos + halfWin + 1 < this.rawInputQueue.length) {
          const center = this.rawInputPos;
          const start = Math.max(0, Math.floor(center - halfWin));
          const end = Math.min(
            this.rawInputQueue.length - 1,
            Math.ceil(center + halfWin)
          );
          let sum = 0;
          let weightSum = 0;
          for (let j = start; j <= end; j++) {
            const dist = Math.abs(j - center);
            const w = Math.max(0, 1 - dist / (halfWin + 0.5));
            sum += this.rawInputQueue[j] * w;
            weightSum += w;
          }
          this.resampled16kQueue.push(weightSum > 0 ? sum / weightSum : 0);
          this.rawInputPos += step;
        }
        const consumed = Math.floor(Math.max(0, this.rawInputPos - halfWin));
        if (consumed > 0) {
          this.rawInputQueue.splice(0, consumed);
          this.rawInputPos -= consumed;
        }
      }

      while (this.resampled16kQueue.length >= samplesPerFrame) {
        const slice = new Float32Array(
          this.resampled16kQueue.splice(0, samplesPerFrame)
        );

        const rawRms = computeRms(slice);
        windowRms.push(rawRms);
        if (windowRms.length >= 50) {
          // 50 * 40ms = 2s window; 10th-percentile captures true steady background noise between words
          const sorted = [...windowRms].sort((a, b) => a - b);
          windowRms.length = 0;
          const tenthPctFloor = sorted[4] ?? sorted[0] ?? 0;
          if (tenthPctFloor >= 0.022) {
            noisyStreak += 1;
            quietStreak = 0;
            if (noisyStreak >= 2 && !currentlyNoisy) {
              currentlyNoisy = true;
              this.ambientNoiseListener?.({ noisy: true, level: tenthPctFloor });
            }
          } else if (tenthPctFloor < 0.012) {
            quietStreak += 1;
            noisyStreak = 0;
            if (quietStreak >= 3 && currentlyNoisy) {
              currentlyNoisy = false;
              this.ambientNoiseListener?.({ noisy: false, level: tenthPctFloor });
            }
          }
        }

        if (noiseSuppression) {
          if (rawRms < noiseFloor * 1.4) {
            noiseFloor = noiseFloor * 0.96 + rawRms * 0.04;
            // Gently attenuate stationary background noise without clipping voice onsets
            for (let i = 0; i < slice.length; i++) {
              slice[i] *= 0.25;
            }
          }
        }

        this.raw16kFrameListener?.(slice, rawRms);
        this.speechActivityListener?.(rawRms);
        onPcmChunk(float32ToPcm16Base64(slice));
      }
    };

    if (this.inputCtx.audioWorklet && typeof Blob !== 'undefined') {
      try {
        const blob = new Blob([CAPTURE_WORKLET_CODE], {
          type: 'application/javascript',
        });
        this.captureBlobUrl = URL.createObjectURL(blob);
        await this.inputCtx.audioWorklet.addModule(this.captureBlobUrl);
        this.captureWorkletNode = new AudioWorkletNode(
          this.inputCtx,
          'link-ai-pcm-capture'
        );
        this.captureWorkletNode.port.onmessage = (
          event: MessageEvent<Float32Array>
        ) => {
          handleRawFloatFrame(event.data);
        };
        this.micHighpassNode.connect(this.captureWorkletNode);
        this.captureWorkletNode.connect(this.silentGainNode);
        this.silentGainNode.connect(this.inputCtx.destination);
        return;
      } catch {
        // Fallback below
      }
    }

    const processor = this.inputCtx.createScriptProcessor(1024, 1, 1);
    processor.onaudioprocess = (e) => {
      const channel = e.inputBuffer.getChannelData(0);
      handleRawFloatFrame(channel);
    };
    this.scriptNode = processor;
    this.micHighpassNode.connect(processor);
    processor.connect(this.silentGainNode);
    this.silentGainNode.connect(this.inputCtx.destination);
  }

  enqueueOutputAudio(base64Pcm24k: string): void {
    if (!this.outputCtx) return;
    if (this.outputCtx.state === 'suspended') {
      void this.outputCtx.resume();
    }

    const rawFloat32 = base64Pcm16ToFloat32(base64Pcm24k);
    if (rawFloat32.length === 0) return;

    if (this.playerWorkletNode) {
      this.playerWorkletNode.port.postMessage(
        { type: 'push', samples: rawFloat32 },
        [rawFloat32.buffer]
      );
      return;
    }

    if (!this.highpassNode) return;
    const limitKnee = 0.72;
    const limitHeadroom = 0.26;
    for (let i = 0; i < rawFloat32.length; i++) {
      const x = rawFloat32[i];
      const abs = Math.abs(x);
      if (abs > limitKnee) {
        const limited =
          limitKnee + limitHeadroom * Math.tanh((abs - limitKnee) / limitHeadroom);
        rawFloat32[i] = x < 0 ? -limited : limited;
      }
    }
    const fadeSamples = Math.min(48, Math.floor(rawFloat32.length / 4));
    for (let i = 0; i < fadeSamples; i++) {
      const gain = i / fadeSamples;
      rawFloat32[i] *= gain;
      rawFloat32[rawFloat32.length - 1 - i] *= gain;
    }

    const audioBuffer = this.outputCtx.createBuffer(
      1,
      rawFloat32.length,
      MODEL_OUTPUT_SAMPLE_RATE
    );
    audioBuffer.getChannelData(0).set(rawFloat32);

    const source = this.outputCtx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(this.highpassNode);

    const now = this.outputCtx.currentTime;
    if (this.fallbackNextStartTime < now) {
      this.fallbackNextStartTime = now + 0.025;
    }

    const scheduledAt = this.fallbackNextStartTime;
    this.fallbackNextStartTime = scheduledAt + audioBuffer.duration;

    this.fallbackActiveSources.add(source);
    if (!this.isPlayingAudio) {
      this.isPlayingAudio = true;
      this.onPlaybackChangeCallback?.(true);
    }

    source.onended = () => {
      this.fallbackActiveSources.delete(source);
      if (this.fallbackActiveSources.size === 0) {
        this.isPlayingAudio = false;
        this.onPlaybackChangeCallback?.(false);
      }
    };

    source.start(scheduledAt);
  }

  enqueueSpatialPcm(
    base64Pcm24k: string,
    mode:
      | 'phone'
      | 'counter_elizabeth'
      | 'counter_customer'
      | 'character_left'
      | 'character_right'
      | 'pa_announcement'
  ): void {
    if (!this.outputCtx || !this.highpassNode) return;
    if (this.outputCtx.state === 'suspended') {
      void this.outputCtx.resume();
    }

    const rawFloat32 = base64Pcm16ToFloat32(base64Pcm24k);
    if (rawFloat32.length === 0) return;

    const limitKnee = 0.72;
    const limitHeadroom = 0.26;
    for (let i = 0; i < rawFloat32.length; i++) {
      const x = rawFloat32[i];
      const abs = Math.abs(x);
      if (abs > limitKnee) {
        const limited =
          limitKnee + limitHeadroom * Math.tanh((abs - limitKnee) / limitHeadroom);
        rawFloat32[i] = x < 0 ? -limited : limited;
      }
    }
    const fadeSamples = Math.min(36, Math.floor(rawFloat32.length / 4));
    for (let i = 0; i < fadeSamples; i++) {
      const g = i / fadeSamples;
      rawFloat32[i] *= g;
      rawFloat32[rawFloat32.length - 1 - i] *= g;
    }

    const ctx = this.outputCtx;
    const audioBuffer = ctx.createBuffer(
      1,
      rawFloat32.length,
      MODEL_OUTPUT_SAMPLE_RATE
    );
    audioBuffer.getChannelData(0).set(rawFloat32);

    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;

    const cleanups: AudioNode[] = [source];

    if (mode === 'counter_customer') {
      // Natural across-the-counter perspective:
      // 1. Roll off close-mic proximity bass so they do not sound right against a microphone
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 195;
      hp.Q.value = 0.68;

      // 2. Soft low-pass damping for gentle distance & counter air absorption
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 4100;
      lp.Q.value = 0.62;

      // 3. Subtle mid-clarity lift so speech stays fully understandable at lower volume
      const clarity = ctx.createBiquadFilter();
      clarity.type = 'peaking';
      clarity.frequency.value = 1950;
      clarity.Q.value = 1.05;
      clarity.gain.value = 1.7;

      // 4. Quieter distant level blended naturally inside ambience
      const turnGain = ctx.createGain();
      turnGain.gain.value = 0.46;

      // 5. Gently positioned slightly left across the counter
      const panner = ctx.createStereoPanner();
      panner.pan.value = -0.34;

      // 6. Ultra-subtle short room reflection (26ms) to sit naturally in the room
      const reflDelay = ctx.createDelay(0.1);
      reflDelay.delayTime.value = 0.026;
      const reflFilter = ctx.createBiquadFilter();
      reflFilter.type = 'lowpass';
      reflFilter.frequency.value = 2300;
      const reflGain = ctx.createGain();
      reflGain.gain.value = 0.1;

      source.connect(hp);
      hp.connect(lp);
      lp.connect(clarity);
      clarity.connect(turnGain);
      turnGain.connect(panner);
      panner.connect(this.highpassNode);

      turnGain.connect(reflDelay);
      reflDelay.connect(reflFilter);
      reflFilter.connect(reflGain);
      reflGain.connect(panner);

      cleanups.push(hp, lp, clarity, turnGain, panner, reflDelay, reflFilter, reflGain);
    } else if (mode === 'character_left' || mode === 'character_right') {
      // Nearby friend, colleague, mother, or father speaking right beside Elizabeth
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 118;
      hp.Q.value = 0.7;

      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 6200;
      lp.Q.value = 0.65;

      const clarity = ctx.createBiquadFilter();
      clarity.type = 'peaking';
      clarity.frequency.value = 2200;
      clarity.Q.value = 0.9;
      clarity.gain.value = 1.4;

      const turnGain = ctx.createGain();
      turnGain.gain.value = 0.68;

      const panner = ctx.createStereoPanner();
      panner.pan.value = mode === 'character_left' ? -0.32 : 0.32;

      const reflDelay = ctx.createDelay(0.1);
      reflDelay.delayTime.value = 0.022;
      const reflFilter = ctx.createBiquadFilter();
      reflFilter.type = 'lowpass';
      reflFilter.frequency.value = 2800;
      const reflGain = ctx.createGain();
      reflGain.gain.value = 0.08;

      source.connect(hp);
      hp.connect(lp);
      lp.connect(clarity);
      clarity.connect(turnGain);
      turnGain.connect(panner);
      panner.connect(this.highpassNode);

      turnGain.connect(reflDelay);
      reflDelay.connect(reflFilter);
      reflFilter.connect(reflGain);
      reflGain.connect(panner);

      cleanups.push(hp, lp, clarity, turnGain, panner, reflDelay, reflFilter, reflGain);
    } else if (mode === 'pa_announcement') {
      // Overhead airport terminal / public address speaker acoustic profile
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 340;
      hp.Q.value = 0.75;

      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 3300;
      lp.Q.value = 0.7;

      const hornPeak = ctx.createBiquadFilter();
      hornPeak.type = 'peaking';
      hornPeak.frequency.value = 1650;
      hornPeak.Q.value = 1.25;
      hornPeak.gain.value = 3.2;

      const turnGain = ctx.createGain();
      turnGain.gain.value = 0.52;

      const hallDelay = ctx.createDelay(0.2);
      hallDelay.delayTime.value = 0.068;
      const hallLp = ctx.createBiquadFilter();
      hallLp.type = 'lowpass';
      hallLp.frequency.value = 1900;
      const hallWet = ctx.createGain();
      hallWet.gain.value = 0.18;

      source.connect(hp);
      hp.connect(lp);
      lp.connect(hornPeak);
      hornPeak.connect(turnGain);
      turnGain.connect(this.highpassNode);

      turnGain.connect(hallDelay);
      hallDelay.connect(hallLp);
      hallLp.connect(hallWet);
      hallWet.connect(this.highpassNode);

      cleanups.push(hp, lp, hornPeak, turnGain, hallDelay, hallLp, hallWet);
    } else {
      // Keep Elizabeth's voice unchanged, clear, and foreground (tiny natural shift when turning to the desk)
      const panner = ctx.createStereoPanner();
      panner.pan.value = mode === 'counter_elizabeth' ? 0.06 : 0;

      const turnGain = ctx.createGain();
      turnGain.gain.value = 1.0;

      source.connect(panner);
      panner.connect(turnGain);
      turnGain.connect(this.highpassNode);

      cleanups.push(panner, turnGain);
    }

    const now = ctx.currentTime;
    if (this.fallbackNextStartTime < now + 0.02) {
      this.fallbackNextStartTime = now + 0.06;
    }
    const scheduledAt = this.fallbackNextStartTime;
    this.fallbackNextStartTime = scheduledAt + audioBuffer.duration;

    this.fallbackActiveSources.add(source);
    if (!this.isPlayingAudio) {
      this.isPlayingAudio = true;
      this.onPlaybackChangeCallback?.(true);
    }

    source.onended = () => {
      this.fallbackActiveSources.delete(source);
      for (const node of cleanups) {
        try {
          node.disconnect();
        } catch {
          // ignore
        }
      }
      if (this.fallbackActiveSources.size === 0) {
        this.isPlayingAudio = false;
        this.onPlaybackChangeCallback?.(false);
      }
    };

    source.start(scheduledAt);
  }

  advanceSpatialCursor(gapSeconds: number): void {
    if (!this.outputCtx || gapSeconds <= 0) return;
    const base = Math.max(this.fallbackNextStartTime, this.outputCtx.currentTime);
    this.fallbackNextStartTime = base + gapSeconds;
  }

  getSpatialRemainingMs(): number {
    if (!this.outputCtx) return 0;
    return Math.max(0, Math.round((this.fallbackNextStartTime - this.outputCtx.currentTime) * 1000));
  }

  enqueueMonitorAudio(base64Pcm24k: string): void {
    if (!this.outputCtx) return;
    if (this.outputCtx.state === 'suspended') {
      void this.outputCtx.resume();
    }

    const rawFloat32 = base64Pcm16ToFloat32(base64Pcm24k);
    if (rawFloat32.length === 0) return;

    if (this.monitorWorkletNode) {
      this.monitorWorkletNode.port.postMessage(
        { type: 'push', samples: rawFloat32 },
        [rawFloat32.buffer]
      );
      return;
    }

    if (!this.monitorFilterNode) return;
    const audioBuffer = this.outputCtx.createBuffer(
      1,
      rawFloat32.length,
      MODEL_OUTPUT_SAMPLE_RATE
    );
    audioBuffer.getChannelData(0).set(rawFloat32);

    const source = this.outputCtx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(this.monitorFilterNode);

    const now = this.outputCtx.currentTime;
    if (this.monitorNextStartTime < now) {
      this.monitorNextStartTime = now + 0.02;
    }
    const scheduledAt = this.monitorNextStartTime;
    this.monitorNextStartTime = scheduledAt + audioBuffer.duration;
    this.monitorActiveSources.add(source);
    this.isPlayingMonitorAudio = true;
    source.onended = () => {
      this.monitorActiveSources.delete(source);
      if (this.monitorActiveSources.size === 0) {
        this.isPlayingMonitorAudio = false;
      }
    };
    source.start(scheduledAt);
  }

  flushTurnPlayback(): void {
    if (this.playerWorkletNode) {
      this.playerWorkletNode.port.postMessage({ type: 'flush' });
    }
  }

  interruptPlayback(): void {
    if (this.playerWorkletNode) {
      this.playerWorkletNode.port.postMessage({ type: 'clear' });
    }
    if (this.monitorWorkletNode) {
      this.monitorWorkletNode.port.postMessage({ type: 'clear' });
    }

    for (const source of this.fallbackActiveSources) {
      try {
        source.onended = null;
        source.stop();
        source.disconnect();
      } catch {
        // Already stopped
      }
    }
    this.fallbackActiveSources.clear();
    for (const source of this.monitorActiveSources) {
      try {
        source.onended = null;
        source.stop();
        source.disconnect();
      } catch {
        // Already stopped
      }
    }
    this.monitorActiveSources.clear();
    if (this.outputCtx) {
      this.fallbackNextStartTime = this.outputCtx.currentTime;
      this.monitorNextStartTime = this.outputCtx.currentTime;
    }
    this.isPlayingMonitorAudio = false;
    if (this.isPlayingAudio) {
      this.isPlayingAudio = false;
      this.onPlaybackChangeCallback?.(false);
    }
  }

  hasPendingPlayback(): boolean {
    return (
      this.isPlayingAudio ||
      this.isPlayingMonitorAudio ||
      this.fallbackActiveSources.size > 0 ||
      this.monitorActiveSources.size > 0
    );
  }

  setMicMuted(muted: boolean): void {
    this.isMicMuted = muted;
    this.rawInputQueue = [];
    this.rawInputPos = 0;
    this.resampled16kQueue = [];
    if (this.mediaStream) {
      for (const track of this.mediaStream.getAudioTracks()) {
        track.enabled = !muted;
      }
    }
  }

  private getEffectiveOutputGain(): number {
    if (!this.isSpeakerOn) return 0;
    const routeScale = this.audioRouteMode === 'earpiece' ? 0.36 : 1.0;
    return this.outputVolume * routeScale;
  }

  private applyOutputGain(): void {
    if (this.outputGainNode && this.outputCtx) {
      const targetGain = this.getEffectiveOutputGain();
      this.outputGainNode.gain.setTargetAtTime(
        targetGain,
        this.outputCtx.currentTime,
        0.02
      );
    }
  }

  setVolume(percent: number): void {
    const clamped = Math.min(100, Math.max(0, Number.isFinite(percent) ? percent : 85));
    this.outputVolume = clamped === 0 ? 0 : Math.pow(clamped / 100, 1.35);
    this.applyOutputGain();
  }

  setSpeakerEnabled(enabled: boolean): void {
    this.isSpeakerOn = enabled;
    this.applyOutputGain();
  }

  setAudioRoute(mode: 'speaker' | 'earpiece'): void {
    this.audioRouteMode = mode;
    this.applyOutputGain();
  }

  private async applySinkId(deviceId: string): Promise<boolean> {
    if (!this.outputCtx) return false;
    const sinkable = this.outputCtx as AudioContext & {
      setSinkId?: (id: string) => Promise<void>;
    };
    if (typeof sinkable.setSinkId !== 'function') return false;
    try {
      await sinkable.setSinkId(deviceId);
      return true;
    } catch {
      return false;
    }
  }

  async setAudioOutputDeviceId(deviceId: string): Promise<boolean> {
    this.preferredSinkId = deviceId;
    return await this.applySinkId(deviceId);
  }

  setSpatialPerspective(mode: 'phone' | 'counter' | 'distant'): void {
    this.spatialPerspective = mode;
    if (!this.outputCtx) return;
    const now = this.outputCtx.currentTime;
    const tc = 0.2;
    const shelfGain = mode === 'distant' ? -6.5 : mode === 'counter' ? -4.2 : 0;
    const panVal = mode === 'distant' ? -0.22 : mode === 'counter' ? 0.24 : 0;
    const distGain = mode === 'distant' ? 0.58 : mode === 'counter' ? 0.78 : 1.0;

    this.distanceFilterNode?.gain.setTargetAtTime(shelfGain, now, tc);
    this.stereoPannerNode?.pan.setTargetAtTime(panVal, now, tc);
    this.distanceGainNode?.gain.setTargetAtTime(distGain, now, tc);
  }

  getAudioEnergy(source: 'output' | 'input'): number {
    if (source === 'output' && this.offlineSpeechActive && !this.isPlayingAudio) {
      if (!this.isSpeakerOn || this.outputVolume === 0) return 0.12;
      const t = performance.now() * 0.008;
      const pulse =
        0.42 +
        0.24 * Math.sin(t * 1.7) +
        0.16 * Math.cos(t * 3.1) +
        0.12 * Math.sin(t * 5.3);
      return Math.min(1, Math.max(0.15, pulse * (0.45 + this.outputVolume * 0.55)));
    }
    const analyser =
      source === 'output' ? this.outputAnalyser : this.inputAnalyser;
    const buffer =
      source === 'output' ? this.outputFreqData : this.inputFreqData;
    if (!analyser || buffer.length === 0) return 0;

    analyser.getByteFrequencyData(buffer);
    let sum = 0;
    const upperBound = Math.min(buffer.length, 28);
    for (let i = 0; i < upperBound; i++) {
      sum += buffer[i];
    }
    return Math.min(1, sum / (upperBound * 150));
  }

  getSpectrumBands(
    source: 'output' | 'input',
    bandCount: number
  ): Float32Array {
    const out = new Float32Array(bandCount);
    if (source === 'output' && this.offlineSpeechActive && !this.isPlayingAudio) {
      const t = performance.now() * 0.007;
      const gainFactor =
        !this.isSpeakerOn || this.outputVolume === 0
          ? 0.18
          : 0.45 + this.outputVolume * 0.55;
      for (let i = 0; i < bandCount; i++) {
        const wave =
          0.45 +
          0.3 * Math.sin(t * 1.9 + i * 0.6) +
          0.2 * Math.cos(t * 3.2 - i * 0.9);
        out[i] = Math.min(1, Math.max(0.1, wave * gainFactor));
      }
      return out;
    }
    const analyser =
      source === 'output' ? this.outputAnalyser : this.inputAnalyser;
    const buffer =
      source === 'output' ? this.outputFreqData : this.inputFreqData;
    if (!analyser || buffer.length === 0) return out;

    analyser.getByteFrequencyData(buffer);
    const usableBins = Math.min(buffer.length, 32);
    for (let i = 0; i < bandCount; i++) {
      const binIndex = Math.floor((i / bandCount) * usableBins);
      const val = buffer[binIndex] ?? 0;
      out[i] = Math.min(1, val / 190);
    }
    return out;
  }

  async dispose(): Promise<void> {
    this.interruptPlayback();
    this.offlineSpeechActive = false;
    this.raw16kFrameListener = null;
    this.speechActivityListener = null;
    this.ambientNoiseListener = null;
    this.onPlaybackChangeCallback = null;

    if (this.captureWorkletNode) {
      try {
        this.captureWorkletNode.port.onmessage = null;
        this.captureWorkletNode.disconnect();
      } catch {
        // ignore
      }
      this.captureWorkletNode = null;
    }

    if (this.playerWorkletNode) {
      try {
        this.playerWorkletNode.port.onmessage = null;
        this.playerWorkletNode.disconnect();
      } catch {
        // ignore
      }
      this.playerWorkletNode = null;
    }

    if (this.monitorWorkletNode) {
      try {
        this.monitorWorkletNode.port.onmessage = null;
        this.monitorWorkletNode.disconnect();
      } catch {
        // ignore
      }
      this.monitorWorkletNode = null;
    }

    if (this.captureBlobUrl) {
      URL.revokeObjectURL(this.captureBlobUrl);
      this.captureBlobUrl = null;
    }

    if (this.playerBlobUrl) {
      URL.revokeObjectURL(this.playerBlobUrl);
      this.playerBlobUrl = null;
    }

    if (this.scriptNode) {
      try {
        this.scriptNode.onaudioprocess = null;
        this.scriptNode.disconnect();
      } catch {
        // ignore
      }
      this.scriptNode = null;
    }

    if (this.micHighpassNode) {
      try {
        this.micHighpassNode.disconnect();
      } catch {
        // ignore
      }
      this.micHighpassNode = null;
    }

    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {
        // ignore
      }
      this.sourceNode = null;
    }

    if (this.silentGainNode) {
      try {
        this.silentGainNode.disconnect();
      } catch {
        // ignore
      }
      this.silentGainNode = null;
    }

    this.highpassNode?.disconnect();
    this.warmthNode?.disconnect();
    this.presenceNode?.disconnect();
    this.airShelfNode?.disconnect();
    this.compressorNode?.disconnect();
    this.distanceFilterNode?.disconnect();
    this.stereoPannerNode?.disconnect();
    this.distanceGainNode?.disconnect();
    this.monitorFilterNode?.disconnect();
    this.monitorGainNode?.disconnect();
    this.outputGainNode?.disconnect();
    this.highpassNode = null;
    this.warmthNode = null;
    this.presenceNode = null;
    this.airShelfNode = null;
    this.compressorNode = null;
    this.distanceFilterNode = null;
    this.stereoPannerNode = null;
    this.distanceGainNode = null;
    this.monitorFilterNode = null;
    this.monitorGainNode = null;
    this.outputGainNode = null;
    this.spatialPerspective = 'phone';

    if (this.mediaStream) {
      for (const track of this.mediaStream.getTracks()) {
        track.stop();
      }
      this.mediaStream = null;
    }

    if (this.inputCtx) {
      try {
        await this.inputCtx.close();
      } catch {
        // ignore
      }
      this.inputCtx = null;
    }

    if (this.outputCtx) {
      try {
        await this.outputCtx.close();
      } catch {
        // ignore
      }
      this.outputCtx = null;
    }

    this.inputAnalyser = null;
    this.outputAnalyser = null;
  }
}
