import { useEffect, useState } from 'react';
import { Phone, PhoneForwarded, PhoneOff, ShieldCheck } from 'lucide-react';
import { LINK_AI_AVATAR_URL } from '../config/defaults';
import type { ActiveAssistantCall } from '../types/assistant';

interface IncomingCallOverlayProps {
  call: ActiveAssistantCall;
  onLetElizabethAnswer: () => void;
  onAnswerMyself: () => void;
  onDecline: () => void;
}

export function IncomingCallOverlay({
  call,
  onLetElizabethAnswer,
  onAnswerMyself,
  onDecline,
}: IncomingCallOverlayProps) {
  const [secondsToAutoAnswer, setSecondsToAutoAnswer] = useState<number | null>(
    () =>
      call.autoAnswerAt
        ? Math.max(0, Math.ceil((call.autoAnswerAt - Date.now()) / 1000))
        : null
  );

  useEffect(() => {
    if (!call.autoAnswerAt) {
      setSecondsToAutoAnswer(null);
      return;
    }
    const update = () => {
      if (!call.autoAnswerAt) return;
      setSecondsToAutoAnswer(
        Math.max(0, Math.ceil((call.autoAnswerAt - Date.now()) / 1000))
      );
    };
    update();
    const id = window.setInterval(update, 250);
    return () => window.clearInterval(id);
  }, [call.autoAnswerAt]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Incoming Call ${call.callerName}`}
      className="fixed inset-0 z-50 flex flex-col justify-between bg-[#050408]/98 px-6 pt-[max(2rem,env(safe-area-inset-top))] pb-[max(2rem,env(safe-area-inset-bottom))] text-white backdrop-blur-xl"
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_30%,rgba(139,92,246,0.22),rgba(5,4,8,0)_65%)]"
      />

      <div className="relative z-10 flex flex-col items-center text-center mt-6">
        <p className="text-xs font-medium tracking-[0.2em] uppercase text-purple-300/80">
          Incoming Call
        </p>
        <h2 className="mt-3 text-2xl sm:text-3xl font-semibold tracking-tight text-white">
          {call.callerName}
        </h2>
        <p className="mt-1.5 text-sm text-white/60">
          {call.callerNumber}
          {call.isTrustedCaller && ' · Trusted contact'}
        </p>
      </div>

      <div className="relative z-10 flex flex-col items-center">
        <div className="relative flex items-center justify-center">
          <div className="absolute -inset-6 animate-ping rounded-full bg-purple-500/15 [animation-duration:2.2s]" />
          <div className="relative h-32 w-32 sm:h-36 sm:w-36 overflow-hidden rounded-full bg-[#120F1A] p-[3px] ring-2 ring-purple-400/60 shadow-[0_0_40px_rgba(139,92,246,0.45)]">
            <img
              src={LINK_AI_AVATAR_URL}
              alt="Elizabeth call assistant"
              className="h-full w-full rounded-full object-cover object-top"
              draggable={false}
            />
          </div>
        </div>

        {secondsToAutoAnswer !== null ? (
          <p className="mt-6 flex items-center gap-1.5 text-xs font-medium text-purple-200/90">
            <ShieldCheck className="h-4 w-4 text-purple-400" />
            <span>
              Elizabeth answers automatically in{' '}
              <span className="font-mono-tabular">{secondsToAutoAnswer}s</span>
            </span>
          </p>
        ) : (
          <p className="mt-6 text-xs text-white/55">
            Mic stays muted if Elizabeth answers
          </p>
        )}
      </div>

      <div className="relative z-10 mx-auto flex w-full max-w-sm flex-col gap-3">
        <button
          type="button"
          onClick={onLetElizabethAnswer}
          className="flex min-h-[54px] w-full items-center justify-center gap-2.5 rounded-2xl bg-[#8B5CF6] px-5 text-sm font-semibold text-white shadow-[0_0_28px_rgba(139,92,246,0.45)] transition-all hover:bg-[#7C3AED] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-400"
        >
          <PhoneForwarded className="h-4 w-4" />
          <span>Let Elizabeth Answer</span>
        </button>

        <div className="grid grid-cols-2 gap-3">
          <button
            type="button"
            onClick={onAnswerMyself}
            className="flex min-h-[52px] items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-4 text-sm font-semibold text-white transition-all hover:bg-emerald-500 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
          >
            <Phone className="h-4 w-4" />
            <span>Answer</span>
          </button>

          <button
            type="button"
            onClick={onDecline}
            className="flex min-h-[52px] items-center justify-center gap-2 rounded-2xl bg-[#EF4444]/90 px-4 text-sm font-semibold text-white transition-all hover:bg-[#DC2626] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
          >
            <PhoneOff className="h-4 w-4" />
            <span>Decline</span>
          </button>
        </div>
      </div>
    </div>
  );
}
