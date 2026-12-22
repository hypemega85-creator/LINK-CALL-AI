import { useEffect, useRef, useState } from 'react';
import {
  Mic,
  MicOff,
  PhoneCall,
  PhoneOff,
  Smartphone,
  Volume2,
} from 'lucide-react';
import type { ActiveAssistantCall, AudioRouteMode } from '../types/assistant';
import type { VoiceAudioEngine } from '../utils/audioEngine';
import { VoiceWaveform } from './VoiceWaveform';

interface ActiveAssistantCallViewProps {
  call: ActiveAssistantCall;
  audioEngine: VoiceAudioEngine;
  audioRoute: AudioRouteMode;
  isUserMicMuted: boolean;
  notice: string | null;
  onTakeOver: () => void;
  onToggleUserMicMute: () => void;
  onToggleAudioRoute: () => void;
  onEndCall: () => void;
}

function formatTimer(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function ActiveAssistantCallView({
  call,
  audioEngine,
  audioRoute,
  isUserMicMuted,
  notice,
  onTakeOver,
  onToggleUserMicMute,
  onToggleAudioRoute,
  onEndCall,
}: ActiveAssistantCallViewProps) {
  const [elapsedSec, setElapsedSec] = useState(0);
  const transcriptEndRef = useRef<HTMLDivElement>(null);

  const isAiHandling = call.mode === 'ai_handling';
  const effectiveMuted = isAiHandling ? true : isUserMicMuted;

  useEffect(() => {
    const startAnchor = call.answeredAt ?? call.startedAt;
    const tick = () => {
      setElapsedSec(Math.max(0, Math.floor((Date.now() - startAnchor) / 1000)));
    };
    tick();
    const id = window.setInterval(tick, 500);
    return () => window.clearInterval(id);
  }, [call.answeredAt, call.startedAt]);

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [call.transcript]);

  return (
    <div className="fixed inset-0 z-40 flex flex-col justify-between bg-[#050408] px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1.25rem,env(safe-area-inset-bottom))] text-white">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_22%,rgba(139,92,246,0.16),rgba(5,4,8,0)_60%)]"
      />

      <header className="relative z-10 mx-auto flex w-full max-w-lg flex-col items-center text-center pt-2">
        <p className="text-[11px] font-medium tracking-[0.16em] uppercase text-purple-300/80">
          {isAiHandling
            ? 'Elizabeth Handling Call · Mic Muted'
            : effectiveMuted
              ? 'Live Call · Mic Muted'
              : 'Live Call · Connected'}
        </p>
        <div className="mt-2 flex items-center gap-2">
          <h2 className="text-xl sm:text-2xl font-semibold tracking-tight text-white">
            {call.callerName}
          </h2>
          <span aria-hidden="true" className="text-white/30">
            ·
          </span>
          <span className="font-mono-tabular text-sm text-purple-300/90">
            {formatTimer(elapsedSec)}
          </span>
        </div>
        <p className="mt-0.5 text-xs text-white/55">{call.callerNumber}</p>

        {notice && (
          <p className="mt-2 max-w-xs truncate text-xs text-amber-300">
            {notice}
          </p>
        )}
      </header>

      <main className="relative z-10 mx-auto my-3 flex w-full max-w-lg flex-1 min-h-0 flex-col gap-3">
        <div className="flex shrink-0 justify-center py-1">
          <VoiceWaveform
            status={isAiHandling ? 'talking' : 'listening'}
            audioEngine={audioEngine}
            isMicMuted={effectiveMuted}
          />
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto rounded-2xl border border-white/[0.08] bg-white/[0.03] p-4 space-y-3">
          {call.transcript.length === 0 ? (
            <p className="py-10 text-center text-xs text-white/45">
              {isAiHandling
                ? 'Listening to caller and Elizabeth...'
                : 'Live two-way audio connected.'}
            </p>
          ) : (
            call.transcript.map((entry) => {
              const speakerLabel =
                entry.speaker === 'elizabeth'
                  ? 'Elizabeth'
                  : entry.speaker === 'user'
                    ? 'You'
                    : call.callerName;
              const isElizabeth = entry.speaker === 'elizabeth';
              const isUser = entry.speaker === 'user';
              return (
                <div key={entry.id} className="space-y-0.5">
                  <p
                    className={`text-[11px] font-medium tracking-wide ${
                      isElizabeth
                        ? 'text-purple-300'
                        : isUser
                          ? 'text-emerald-300'
                          : 'text-white/55'
                    }`}
                  >
                    {speakerLabel}
                  </p>
                  <p className="text-sm leading-relaxed text-white/90">
                    {entry.text}
                  </p>
                </div>
              );
            })
          )}
          <div ref={transcriptEndRef} />
        </div>
      </main>

      <footer className="relative z-10 mx-auto flex w-full max-w-sm shrink-0 flex-col gap-4">
        {isAiHandling && (
          <button
            type="button"
            onClick={onTakeOver}
            className="flex h-13 w-full items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-5 text-sm font-semibold text-white shadow-[0_0_24px_rgba(16,185,129,0.35)] transition-all hover:bg-emerald-500 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
          >
            <PhoneCall className="h-4 w-4" />
            <span>Take Over Call</span>
          </button>
        )}

        <div className="flex items-center justify-around gap-4">
          <div className="flex flex-col items-center gap-1.5">
            <button
              type="button"
              onClick={onToggleUserMicMute}
              disabled={isAiHandling}
              aria-label={
                isAiHandling
                  ? 'Microphone locked muted during Elizabeth screening'
                  : effectiveMuted
                    ? 'Unmute microphone'
                    : 'Mute microphone'
              }
              className={`flex h-14 w-14 items-center justify-center rounded-full transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-400 ${
                isAiHandling
                  ? 'cursor-not-allowed bg-white/15 text-white/50 ring-1 ring-white/15'
                  : effectiveMuted
                    ? 'bg-white text-[#050408]'
                    : 'bg-[#191721] text-white hover:bg-[#23202E] ring-1 ring-white/[0.08]'
              }`}
            >
              {effectiveMuted ? (
                <MicOff className="h-5 w-5" />
              ) : (
                <Mic className="h-5 w-5" />
              )}
            </button>
            <span className="text-xs font-medium text-white/75 whitespace-nowrap">
              {isAiHandling ? 'Mic Locked' : effectiveMuted ? 'Muted' : 'Mute'}
            </span>
          </div>

          <div className="flex flex-col items-center gap-1.5">
            <button
              type="button"
              onClick={onToggleAudioRoute}
              aria-label={
                audioRoute === 'speaker'
                  ? 'Switch to earpiece'
                  : 'Switch to speakerphone'
              }
              className={`flex h-14 w-14 items-center justify-center rounded-full transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-400 ${
                audioRoute === 'speaker'
                  ? 'bg-[#8B5CF6]/25 text-purple-200 ring-1 ring-purple-400/50'
                  : 'bg-[#191721] text-white/80 hover:bg-[#23202E] ring-1 ring-white/[0.08]'
              }`}
            >
              {audioRoute === 'speaker' ? (
                <Volume2 className="h-5 w-5" />
              ) : (
                <Smartphone className="h-5 w-5" />
              )}
            </button>
            <span className="text-xs font-medium text-white/75 whitespace-nowrap">
              {audioRoute === 'speaker' ? 'Speaker' : 'Earpiece'}
            </span>
          </div>

          <div className="flex flex-col items-center gap-1.5">
            <button
              type="button"
              onClick={onEndCall}
              aria-label="End call"
              className="flex h-14 w-14 items-center justify-center rounded-full bg-[#EF4444] text-white shadow-[0_0_24px_rgba(239,68,68,0.4)] transition-all hover:bg-[#DC2626] active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
            >
              <PhoneOff className="h-5 w-5" />
            </button>
            <span className="text-xs font-medium text-white/75 whitespace-nowrap">
              End Call
            </span>
          </div>
        </div>
      </footer>
    </div>
  );
}
