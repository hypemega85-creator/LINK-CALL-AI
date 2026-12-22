import { useEffect, useRef, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { LINK_AI_AVATAR_URL } from '../config/defaults';
import type { CallStatus } from '../types/call';
import type { VoiceAudioEngine } from '../utils/audioEngine';

interface AvatarRingProps {
  status: CallStatus;
  audioEngine: VoiceAudioEngine;
  onAvatarClick?: () => void;
}

export function AvatarRing({
  status,
  audioEngine,
  onAvatarClick,
}: AvatarRingProps) {
  const [imageError, setImageError] = useState(false);
  const haloRef = useRef<HTMLDivElement>(null);
  const ringRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let rafId = 0;
    let smoothed = 0;
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const tick = () => {
      let target = 0;
      if (status === 'talking') {
        target = audioEngine.getAudioEnergy('output');
      } else if (status === 'listening') {
        target = audioEngine.getAudioEnergy('input') * 0.75;
      } else if (status === 'connecting' || status === 'reconnecting') {
        target = 0.25 + 0.15 * Math.sin(performance.now() * 0.006);
      }

      smoothed += (target - smoothed) * 0.22;

      if (!prefersReducedMotion) {
        if (haloRef.current) {
          const scale = 1 + smoothed * 0.12;
          const opacity =
            status === 'idle' || status === 'ended' || status === 'error'
              ? 0.35
              : 0.45 + smoothed * 0.5;
          haloRef.current.style.transform = `scale(${scale.toFixed(3)})`;
          haloRef.current.style.opacity = opacity.toFixed(3);
        }
        if (ringRef.current) {
          const ringScale = 1 + smoothed * 0.025;
          ringRef.current.style.transform = `scale(${ringScale.toFixed(3)})`;
        }
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [status, audioEngine]);

  const isCallIdle = status === 'idle' || status === 'ended' || status === 'error';

  return (
    <div className="relative flex items-center justify-center">
      {/* Ambient outer purple glow */}
      <div
        ref={haloRef}
        aria-hidden="true"
        className="pointer-events-none absolute -inset-4 rounded-full bg-gradient-to-tr from-[#7C3AED]/45 via-[#A855F7]/35 to-[#6D28D9]/45 blur-2xl will-change-transform"
      />

      {/* Crisp luminous ring + avatar container */}
      <button
        type="button"
        onClick={onAvatarClick}
        disabled={!isCallIdle}
        aria-label={isCallIdle ? 'Tap to start voice call with LINK-AI' : 'LINK-AI avatar'}
        className={`group relative rounded-full p-[3px] transition-transform duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-400 focus-visible:ring-offset-4 focus-visible:ring-offset-[#050408] ${
          isCallIdle ? 'cursor-pointer active:scale-[0.98]' : 'cursor-default'
        }`}
      >
        <div
          ref={ringRef}
          className="relative h-[clamp(10rem,28dvh,16rem)] w-[clamp(10rem,28dvh,16rem)] rounded-full bg-gradient-to-b from-[#A855F7] via-[#7C3AED] to-[#6D28D9] p-[3px] shadow-[0_0_32px_rgba(139,92,246,0.42)] will-change-transform"
        >
          <div className="relative h-full w-full overflow-hidden rounded-full bg-[#120F1A]">
            {!imageError ? (
              <img
                src={LINK_AI_AVATAR_URL}
                alt="LINK-AI female voice companion"
                referrerPolicy="no-referrer"
                onError={() => setImageError(true)}
                className="h-full w-full object-cover object-top select-none"
                draggable={false}
              />
            ) : (
              <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-b from-[#1E1630] to-[#0D0A14] text-purple-300">
                <Sparkles className="h-10 w-10 mb-2 opacity-80" />
                <span className="font-display text-lg font-semibold tracking-tight text-white">
                  LINK-AI
                </span>
              </div>
            )}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 rounded-full ring-1 ring-inset ring-white/10"
            />
          </div>
        </div>
      </button>
    </div>
  );
}
