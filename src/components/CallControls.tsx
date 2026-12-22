import { Mic, MicOff, Phone, PhoneOff, Volume2, VolumeX } from 'lucide-react';
import type { CallStatus } from '../types/call';

interface CallControlsProps {
  status: CallStatus;
  isMicMuted: boolean;
  isSpeakerOn: boolean;
  onToggleMute: () => void;
  onToggleSpeaker: () => void;
  onStartCall: () => void;
  onEndCall: () => void;
}

export function CallControls({
  status,
  isMicMuted,
  isSpeakerOn,
  onToggleMute,
  onToggleSpeaker,
  onStartCall,
  onEndCall,
}: CallControlsProps) {
  const isCallActive =
    status === 'connecting' ||
    status === 'reconnecting' ||
    status === 'listening' ||
    status === 'talking';

  return (
    <div className="flex w-full max-w-xs sm:max-w-sm items-center justify-around gap-4 px-2">
      {/* Mute button */}
      <div className="flex flex-col items-center gap-1.5 sm:gap-2">
        <button
          type="button"
          onClick={onToggleMute}
          aria-label={isMicMuted ? 'Unmute microphone' : 'Mute microphone'}
          aria-pressed={isMicMuted}
          className={`flex h-14 w-14 sm:h-16 sm:w-16 items-center justify-center rounded-full transition-all duration-150 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#050408] ${
            isMicMuted
              ? 'bg-white text-[#050408] shadow-[0_0_24px_rgba(255,255,255,0.22)]'
              : 'bg-[#191721] text-white hover:bg-[#23202E] ring-1 ring-white/[0.06]'
          }`}
        >
          {isMicMuted ? (
            <MicOff className="h-5 w-5 sm:h-6 sm:w-6" strokeWidth={2} />
          ) : (
            <Mic className="h-5 w-5 sm:h-6 sm:w-6" strokeWidth={2} />
          )}
        </button>
        <span className="text-xs font-medium tracking-wide text-white/80 whitespace-nowrap">
          {isMicMuted ? 'Muted' : 'Mute'}
        </span>
      </div>

      {/* Speaker button */}
      <div className="flex flex-col items-center gap-1.5 sm:gap-2">
        <button
          type="button"
          onClick={onToggleSpeaker}
          aria-label={isSpeakerOn ? 'Turn speaker off' : 'Turn speaker on'}
          aria-pressed={!isSpeakerOn}
          className={`flex h-14 w-14 sm:h-16 sm:w-16 items-center justify-center rounded-full transition-all duration-150 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#050408] ${
            !isSpeakerOn
              ? 'bg-[#262231] text-white/50 ring-1 ring-white/10'
              : 'bg-[#191721] text-white hover:bg-[#23202E] ring-1 ring-white/[0.06]'
          }`}
        >
          {isSpeakerOn ? (
            <Volume2 className="h-5 w-5 sm:h-6 sm:w-6" strokeWidth={2} />
          ) : (
            <VolumeX className="h-5 w-5 sm:h-6 sm:w-6" strokeWidth={2} />
          )}
        </button>
        <span className="text-xs font-medium tracking-wide text-white/80 whitespace-nowrap">
          Speaker
        </span>
      </div>

      {/* Primary Call / End Call button */}
      <div className="flex flex-col items-center gap-1.5 sm:gap-2">
        {isCallActive ? (
          <>
            <button
              type="button"
              onClick={onEndCall}
              aria-label="End call"
              className="flex h-14 w-14 sm:h-16 sm:w-16 items-center justify-center rounded-full bg-[#EF4444] text-white shadow-[0_0_28px_rgba(239,68,68,0.42)] transition-all duration-150 hover:bg-[#DC2626] active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#050408]"
            >
              <PhoneOff className="h-5 w-5 sm:h-6 sm:w-6" strokeWidth={2.2} />
            </button>
            <span className="text-xs font-medium tracking-wide text-white/80 whitespace-nowrap">
              End Call
            </span>
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={onStartCall}
              aria-label="Start voice call"
              className="flex h-14 w-14 sm:h-16 sm:w-16 items-center justify-center rounded-full bg-[#8B5CF6] text-white shadow-[0_0_28px_rgba(139,92,246,0.5)] transition-all duration-150 hover:bg-[#7C3AED] active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#050408]"
            >
              <Phone className="h-5 w-5 sm:h-6 sm:w-6" strokeWidth={2.2} />
            </button>
            <span className="text-xs font-medium tracking-wide text-white/80 whitespace-nowrap">
              Call
            </span>
          </>
        )}
      </div>
    </div>
  );
}
