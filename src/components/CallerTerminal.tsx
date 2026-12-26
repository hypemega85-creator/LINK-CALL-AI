import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiUrl, wsUrl as buildWsUrl } from '../config/runtimeConfig';
import { Mic, MicOff, Phone, PhoneOff, Volume2, VolumeX } from 'lucide-react';
import { VoiceAudioEngine } from '../utils/audioEngine';
import { RingtoneEngine } from '../utils/ringtoneEngine';
import { LinkAiLogo } from './LinkAiLogo';
import { VoiceWaveform } from './VoiceWaveform';

interface CallerTerminalProps {
  lineId: string;
}

type CallerCallPhase =
  | 'idle'
  | 'ringing'
  | 'ai_answered'
  | 'user_live'
  | 'ended'
  | 'error';

interface CallerTranscriptLine {
  id: string;
  speaker: 'caller' | 'elizabeth' | 'user';
  text: string;
}

export function CallerTerminal({ lineId }: CallerTerminalProps) {
  const [lineStatus, setLineStatus] = useState<
    'checking' | 'ready' | 'missing' | 'busy'
  >('checking');
  const [ownerName, setOwnerName] = useState('User');
  const [callerName, setCallerName] = useState('');
  const [callerNumber, setCallerNumber] = useState('');
  const [phase, setPhase] = useState<CallerCallPhase>('idle');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isMuted, setIsMuted] = useState(false);
  const [isSpeakerOn, setIsSpeakerOn] = useState(true);
  const [transcript, setTranscript] = useState<CallerTranscriptLine[]>([]);

  const audioEngine = useMemo(() => new VoiceAudioEngine(), []);
  const ringtone = useMemo(() => new RingtoneEngine(), []);
  const wsRef = useRef<WebSocket | null>(null);
  const isMutedRef = useRef(false);
  const transcriptEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    isMutedRef.current = isMuted;
  }, [isMuted]);

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [transcript]);

  useEffect(() => {
    let cancelled = false;
    fetch(apiUrl(`/api/assistant/line/${encodeURIComponent(lineId)}`))
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled) return;
        if (!data || !data.exists) {
          setLineStatus('missing');
          return;
        }
        setOwnerName(data.ownerName || 'User');
        setLineStatus(data.available ? 'ready' : 'busy');
      })
      .catch(() => {
        if (!cancelled) setLineStatus('missing');
      });
    return () => {
      cancelled = true;
    };
  }, [lineId]);

  const cleanupCall = useCallback(async () => {
    ringtone.stop();
    const ws = wsRef.current;
    wsRef.current = null;
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onclose = null;
      ws.onerror = null;
      try {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'hangup' }));
        }
        ws.close();
      } catch {
        // ignore
      }
    }
    await audioEngine.dispose();
  }, [audioEngine, ringtone]);

  useEffect(() => {
    return () => {
      void cleanupCall();
      void ringtone.dispose();
    };
  }, [cleanupCall, ringtone]);

  const handlePlaceCall = async () => {
    setErrorMsg(null);
    setTranscript([]);
    setPhase('ringing');

    try {
      await audioEngine.initPlaybackOnUserGesture();
      audioEngine.setVolume(88);
      audioEngine.setSpeakerEnabled(isSpeakerOn);
      audioEngine.setMicMuted(false);

      await audioEngine.startMicrophone(true, (base64Pcm16k) => {
        const ws = wsRef.current;
        if (
          ws &&
          ws.readyState === WebSocket.OPEN &&
          !isMutedRef.current
        ) {
          ws.send(
            JSON.stringify({
              type: 'caller_audio',
              data: base64Pcm16k,
            })
          );
        }
      });

      const targetWsUrl = buildWsUrl(
        `/assistant-ws?role=caller&lineId=${encodeURIComponent(lineId)}`
      );
      const ws = new WebSocket(targetWsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        ws.send(
          JSON.stringify({
            type: 'place_call',
            callerName: callerName.trim() || 'Caller',
            callerNumber: callerNumber.trim() || 'Web Audio Line',
          })
        );
        ringtone.startOutgoingRingback();
      };

      ws.onmessage = (event) => {
        let msg: {
          type?: string;
          data?: string;
          speaker?: 'caller' | 'elizabeth' | 'user';
          text?: string;
          message?: string;
          reason?: string;
          ownerName?: string;
        };
        try {
          msg = JSON.parse(event.data);
        } catch {
          return;
        }
        if (!msg || typeof msg.type !== 'string') return;

        if (msg.type === 'ringing') {
          setPhase('ringing');
          return;
        }

        if (msg.type === 'answered_by_ai') {
          ringtone.stop();
          setPhase('ai_answered');
          return;
        }

        if (msg.type === 'user_took_over') {
          ringtone.stop();
          audioEngine.interruptPlayback();
          if (msg.ownerName) setOwnerName(msg.ownerName);
          setPhase('user_live');
          return;
        }

        if (msg.type === 'outbound_audio' && msg.data) {
          audioEngine.enqueueOutputAudio(msg.data);
          return;
        }

        if (msg.type === 'ai_interrupted') {
          audioEngine.interruptPlayback();
          return;
        }

        if (msg.type === 'ai_turn_complete') {
          audioEngine.flushTurnPlayback();
          return;
        }

        if (msg.type === 'transcript' && msg.text && msg.speaker) {
          const speaker = msg.speaker;
          const text = msg.text;
          setTranscript((prev) => {
            const last = prev[prev.length - 1];
            if (last && last.speaker === speaker) {
              return [
                ...prev.slice(0, -1),
                { ...last, text },
              ];
            }
            return [
              ...prev,
              {
                id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                speaker,
                text,
              },
            ];
          });
          return;
        }

        if (msg.type === 'call_busy' || msg.type === 'call_error') {
          setErrorMsg(msg.message || 'Unable to place call.');
          setPhase('error');
          void cleanupCall();
          return;
        }

        if (msg.type === 'call_ended') {
          setErrorMsg(msg.reason || 'Call ended.');
          setPhase('ended');
          void cleanupCall();
        }
      };

      ws.onclose = () => {
        ringtone.stop();
        if (wsRef.current === ws) {
          wsRef.current = null;
          setPhase((prev) =>
            prev === 'ringing' || prev === 'ai_answered' || prev === 'user_live'
              ? 'ended'
              : prev
          );
          void audioEngine.dispose();
        }
      };
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Microphone access is required.'
      );
      setPhase('error');
      await cleanupCall();
    }
  };

  const handleHangUp = () => {
    setPhase('ended');
    void cleanupCall();
  };

  const isInCall =
    phase === 'ringing' || phase === 'ai_answered' || phase === 'user_live';

  const phaseLabel =
    phase === 'ringing'
      ? `Ringing ${ownerName}...`
      : phase === 'ai_answered'
        ? 'Connected with Elizabeth'
        : phase === 'user_live'
          ? `Connected with ${ownerName}`
          : phase === 'ended'
            ? 'Call ended'
            : phase === 'error'
              ? 'Call unavailable'
              : `Call ${ownerName}`;

  return (
    <div className="relative flex h-[100dvh] w-full flex-col justify-between overflow-hidden bg-[#050408] px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))] text-white">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_30%,rgba(139,92,246,0.18),rgba(5,4,8,0)_62%)]"
      />

      <header className="relative z-10 mx-auto flex w-full max-w-md items-center justify-between">
        <LinkAiLogo />
        <span className="font-mono-tabular text-xs text-white/55">
          {lineId}
        </span>
      </header>

      <main className="relative z-10 mx-auto flex w-full max-w-md flex-1 min-h-0 flex-col justify-center gap-5 py-4">
        <div className="text-center">
          <h1 className="text-xl font-semibold tracking-tight text-white">
            {phaseLabel}
          </h1>
          {errorMsg && (
            <p className="mt-1.5 text-xs text-amber-300">{errorMsg}</p>
          )}
        </div>

        {!isInCall ? (
          <div className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-5 space-y-3.5">
            {lineStatus === 'missing' ? (
              <p className="text-center text-sm text-red-300">
                Line {lineId} was not found on this server.
              </p>
            ) : (
              <>
                <label className="block space-y-1.5">
                  <span className="text-xs text-white/60">Your Name</span>
                  <input
                    type="text"
                    value={callerName}
                    onChange={(e) => setCallerName(e.target.value)}
                    placeholder="e.g. Alex Carter"
                    maxLength={40}
                    className="h-11 w-full rounded-xl border border-white/12 bg-[#0D0B14] px-3.5 text-sm text-white placeholder:text-white/35 focus:border-purple-400 focus:outline-none"
                  />
                </label>

                <label className="block space-y-1.5">
                  <span className="text-xs text-white/60">
                    Phone or Label (optional)
                  </span>
                  <input
                    type="text"
                    value={callerNumber}
                    onChange={(e) => setCallerNumber(e.target.value)}
                    placeholder="e.g. +1 303-555-0192"
                    maxLength={32}
                    className="h-11 w-full rounded-xl border border-white/12 bg-[#0D0B14] px-3.5 text-sm text-white placeholder:text-white/35 focus:border-purple-400 focus:outline-none"
                  />
                </label>
              </>
            )}
          </div>
        ) : (
          <div className="flex flex-1 min-h-0 flex-col gap-4">
            <div className="flex justify-center">
              <VoiceWaveform
                status={
                  phase === 'ringing'
                    ? 'connecting'
                    : 'talking'
                }
                audioEngine={audioEngine}
                isMicMuted={isMuted}
              />
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto rounded-2xl border border-white/[0.08] bg-white/[0.03] p-4 space-y-2.5">
              {transcript.length === 0 ? (
                <p className="py-8 text-center text-xs text-white/45">
                  {phase === 'ringing'
                    ? 'Waiting for answer...'
                    : 'Live call audio active.'}
                </p>
              ) : (
                transcript.map((item) => (
                  <div key={item.id} className="text-xs leading-relaxed">
                    <span className="font-semibold text-purple-300">
                      {item.speaker === 'elizabeth'
                        ? 'Elizabeth'
                        : item.speaker === 'user'
                          ? ownerName
                          : 'You'}
                      :{' '}
                    </span>
                    <span className="text-white/85">{item.text}</span>
                  </div>
                ))
              )}
              <div ref={transcriptEndRef} />
            </div>
          </div>
        )}
      </main>

      <footer className="relative z-10 mx-auto flex w-full max-w-sm items-center justify-around gap-4">
        {!isInCall ? (
          <button
            type="button"
            disabled={lineStatus === 'checking' || lineStatus === 'missing'}
            onClick={() => void handlePlaceCall()}
            className="flex h-14 w-full items-center justify-center gap-2.5 rounded-2xl bg-[#8B5CF6] text-sm font-semibold text-white shadow-[0_0_28px_rgba(139,92,246,0.45)] transition-all hover:bg-[#7C3AED] disabled:opacity-45"
          >
            <Phone className="h-4 w-4" />
            <span>Place Live Call</span>
          </button>
        ) : (
          <>
            <button
              type="button"
              onClick={() => {
                setIsMuted((prev) => {
                  const next = !prev;
                  audioEngine.setMicMuted(next);
                  return next;
                });
              }}
              aria-label={isMuted ? 'Unmute mic' : 'Mute mic'}
              className={`flex h-14 w-14 items-center justify-center rounded-full ${
                isMuted
                  ? 'bg-white text-[#050408]'
                  : 'bg-[#191721] text-white ring-1 ring-white/[0.08]'
              }`}
            >
              {isMuted ? (
                <MicOff className="h-5 w-5" />
              ) : (
                <Mic className="h-5 w-5" />
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                setIsSpeakerOn((prev) => {
                  const next = !prev;
                  audioEngine.setSpeakerEnabled(next);
                  return next;
                });
              }}
              aria-label="Toggle speaker"
              className="flex h-14 w-14 items-center justify-center rounded-full bg-[#191721] text-white ring-1 ring-white/[0.08]"
            >
              {isSpeakerOn ? (
                <Volume2 className="h-5 w-5" />
              ) : (
                <VolumeX className="h-5 w-5 text-white/50" />
              )}
            </button>

            <button
              type="button"
              onClick={handleHangUp}
              aria-label="Hang up"
              className="flex h-14 w-14 items-center justify-center rounded-full bg-[#EF4444] text-white shadow-[0_0_24px_rgba(239,68,68,0.4)]"
            >
              <PhoneOff className="h-5 w-5" />
            </button>
          </>
        )}
      </footer>
    </div>
  );
}
