export class RingtoneEngine {
  private ctx: AudioContext | null = null;
  private timer: number | null = null;
  private active = false;
  private mode: 'incoming' | 'ringback' | null = null;

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private playIncomingBurst(): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.active) return;

    const now = ctx.currentTime + 0.02;
    const notes = [
      { freq: 587.33, start: 0, dur: 0.18 },
      { freq: 783.99, start: 0.2, dur: 0.18 },
      { freq: 880.0, start: 0.42, dur: 0.34 },
    ];

    for (const note of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(note.freq, now + note.start);

      gain.gain.setValueAtTime(0.0001, now + note.start);
      gain.gain.exponentialRampToValueAtTime(0.11, now + note.start + 0.03);
      gain.gain.exponentialRampToValueAtTime(
        0.0001,
        now + note.start + note.dur
      );

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + note.start);
      osc.stop(now + note.start + note.dur + 0.02);
    }

    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      try {
        navigator.vibrate([220, 120, 220]);
      } catch {
        // ignore vibration restriction
      }
    }
  }

  private playRingbackBurst(): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.active) return;

    const now = ctx.currentTime + 0.02;
    const dur = 1.2;
    for (const freq of [440, 480]) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.055, now + 0.03);
      gain.gain.setValueAtTime(0.055, now + dur - 0.06);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + dur + 0.02);
    }
  }

  startIncomingRing(): void {
    if (this.active && this.mode === 'incoming') return;
    this.stop();
    this.active = true;
    this.mode = 'incoming';
    this.playIncomingBurst();
    this.timer = window.setInterval(() => {
      if (this.active && this.mode === 'incoming') {
        this.playIncomingBurst();
      }
    }, 2400);
  }

  startOutgoingRingback(): void {
    if (this.active && this.mode === 'ringback') return;
    this.stop();
    this.active = true;
    this.mode = 'ringback';
    this.playRingbackBurst();
    this.timer = window.setInterval(() => {
      if (this.active && this.mode === 'ringback') {
        this.playRingbackBurst();
      }
    }, 3600);
  }

  stop(): void {
    this.active = false;
    this.mode = null;
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      try {
        navigator.vibrate(0);
      } catch {
        // ignore
      }
    }
  }

  async dispose(): Promise<void> {
    this.stop();
    if (this.ctx) {
      try {
        await this.ctx.close();
      } catch {
        // ignore
      }
      this.ctx = null;
    }
  }
}
