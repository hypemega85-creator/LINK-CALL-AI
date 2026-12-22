import { useEffect, useRef } from 'react';
import type { CallStatus } from '../types/call';
import type { VoiceAudioEngine } from '../utils/audioEngine';

interface VoiceWaveformProps {
  status: CallStatus;
  audioEngine: VoiceAudioEngine;
  isMicMuted: boolean;
}

const BAR_COUNT = 25;
const CENTER = Math.floor(BAR_COUNT / 2);

// Symmetric bell-curve envelope weights so the waveform matches the reference silhouette
const ENVELOPE_WEIGHTS = Array.from({ length: BAR_COUNT }, (_, i) => {
  const dist = Math.abs(i - CENTER) / CENTER;
  return Math.max(0.14, Math.pow(1 - dist * dist, 1.35));
});

export function VoiceWaveform({
  status,
  audioEngine,
  isMicMuted,
}: VoiceWaveformProps) {
  const barRefs = useRef<(HTMLDivElement | null)[]>([]);

  useEffect(() => {
    let rafId = 0;
    const smoothedBars = new Float32Array(BAR_COUNT).fill(0.14);
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const tick = (now: number) => {
      const t = now * 0.004;
      let bands: Float32Array | null = null;

      if (status === 'talking') {
        bands = audioEngine.getSpectrumBands('output', CENTER + 1);
      } else if (status === 'listening' && !isMicMuted) {
        bands = audioEngine.getSpectrumBands('input', CENTER + 1);
      }

      for (let i = 0; i < BAR_COUNT; i++) {
        const distIdx = Math.abs(i - CENTER);
        const envelope = ENVELOPE_WEIGHTS[i];
        let target = 0.14;

        if (prefersReducedMotion) {
          target = status === 'talking' ? 0.35 + envelope * 0.35 : 0.16;
        } else if (bands) {
          const bandEnergy = bands[distIdx] ?? 0;
          const microWave =
            0.06 * Math.sin(t * 2.1 + i * 0.65) +
            0.04 * Math.cos(t * 1.4 - i * 0.45);
          target = Math.min(
            1,
            Math.max(0.14, 0.14 + (bandEnergy * 0.92 + Math.max(0, microWave)) * envelope)
          );
        } else if (status === 'connecting' || status === 'reconnecting') {
          const wave = 0.5 + 0.5 * Math.sin(t * 1.8 - distIdx * 0.5);
          target = 0.16 + wave * 0.42 * envelope;
        } else if (status === 'listening' && isMicMuted) {
          target = 0.14 + envelope * 0.06;
        } else {
          // Calm ambient resting silhouette
          const idleWave = 0.5 + 0.5 * Math.sin(t * 0.6 + i * 0.35);
          target = 0.14 + idleWave * 0.12 * envelope;
        }

        smoothedBars[i] += (target - smoothedBars[i]) * 0.28;

        const el = barRefs.current[i];
        if (el) {
          el.style.transform = `scaleY(${smoothedBars[i].toFixed(3)})`;
          el.style.opacity = (0.45 + smoothedBars[i] * 0.55).toFixed(3);
        }
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [status, audioEngine, isMicMuted]);

  return (
    <div
      className="flex h-12 sm:h-14 items-center justify-center gap-[5px] sm:gap-[6px] select-none"
      aria-hidden="true"
    >
      {ENVELOPE_WEIGHTS.map((_, index) => (
        <div
          key={index}
          ref={(el) => {
            barRefs.current[index] = el;
          }}
          style={{ transform: 'scaleY(0.14)' }}
          className="h-11 sm:h-12 w-[3.5px] sm:w-[4px] origin-center rounded-full bg-gradient-to-b from-[#D8B4FE] via-[#A855F7] to-[#7E22CE] shadow-[0_0_10px_rgba(168,85,247,0.45)] will-change-transform"
        />
      ))}
    </div>
  );
}
