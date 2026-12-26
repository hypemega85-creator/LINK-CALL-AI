import { useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Headphones,
  Loader2,
  Mic,
  MicOff,
  PhoneCall,
  Play,
  ShieldCheck,
  Smartphone,
  Square,
  Volume2,
  X,
} from 'lucide-react';
import type {
  WhatsAppAssistantState,
  WhatsAppListenMode,
  WhatsAppMicPermission,
  WhatsAppPlatformReport,
  WhatsAppTranscriptTurn,
} from '../utils/useWhatsAppCallAssistant';
import type { AudioOutputDeviceInfo, AudioRouteMode } from '../types/assistant';

interface WhatsAppCallAssistantPanelProps {
  state: WhatsAppAssistantState;
  micPermission: WhatsAppMicPermission;
  activeTransport: 'none' | 'online_live' | 'offline_fallback';
  feedbackGuardEnabled: boolean;
  listenMode: WhatsAppListenMode;
  isPttHolding: boolean;
  audioRoute: AudioRouteMode;
  outputDevices: AudioOutputDeviceInfo[];
  selectedSinkId: string;
  micLevel: number;
  micContentionDetected: boolean;
  errorNotice: string | null;
  onDismissError: () => void;
  transcript: WhatsAppTranscriptTurn[];
  platform: WhatsAppPlatformReport;
  onStart: () => void;
  onStop: () => void;
  onToggleAudioRoute: () => void;
  onSelectOutputDevice: (deviceId: string) => void;
  onToggleFeedbackGuard: () => void;
  onChangeListenMode: (mode: WhatsAppListenMode) => void;
  onStartPtt: () => void;
  onStopPtt: () => void;
  onClearTranscript: () => void;
}

function getStateMeta(state: WhatsAppAssistantState): {
  label: string;
  subtitle: string;
  dotClass: string;
  ringClass: string;
  textClass: string;
} {
  switch (state) {
    case 'mic_permission':
      return {
        label: 'Mic Permission',
        subtitle: 'Waiting for microphone access',
        dotClass: 'bg-amber-400',
        ringClass: 'border-amber-400/35 bg-amber-500/10',
        textClass: 'text-amber-200',
      };
    case 'connecting':
      return {
        label: 'Connecting',
        subtitle: 'Preparing Elizabeth’s voice engine',
        dotClass: 'bg-purple-400 animate-pulse',
        ringClass: 'border-purple-400/35 bg-purple-500/10',
        textClass: 'text-purple-200',
      };
    case 'listening':
      return {
        label: 'Listening',
        subtitle: 'Ready for caller speech',
        dotClass: 'bg-emerald-400 animate-pulse',
        ringClass: 'border-emerald-400/35 bg-emerald-500/10',
        textClass: 'text-emerald-200',
      };
    case 'processing':
      return {
        label: 'Processing',
        subtitle: 'Elizabeth is formulating a reply',
        dotClass: 'bg-purple-300 animate-pulse',
        ringClass: 'border-purple-400/45 bg-purple-500/15',
        textClass: 'text-purple-200',
      };
    case 'speaking':
      return {
        label: 'Speaking',
        subtitle: 'Elizabeth is responding',
        dotClass: 'bg-[#8B5CF6] animate-pulse',
        ringClass: 'border-[#8B5CF6]/60 bg-[#8B5CF6]/15',
        textClass: 'text-purple-100',
      };
    default:
      return {
        label: 'Disconnected',
        subtitle: 'Normal WhatsApp calling unaffected',
        dotClass: 'bg-white/35',
        ringClass: 'border-white/10 bg-white/[0.03]',
        textClass: 'text-white/70',
      };
  }
}

export function WhatsAppCallAssistantPanel(
  props: WhatsAppCallAssistantPanelProps
) {
  const {
    state,
    micPermission,
    activeTransport,
    feedbackGuardEnabled,
    listenMode,
    isPttHolding,
    audioRoute,
    outputDevices,
    selectedSinkId,
    micLevel,
    micContentionDetected,
    errorNotice,
    onDismissError,
    transcript,
    platform,
    onStart,
    onStop,
    onToggleAudioRoute,
    onSelectOutputDevice,
    onToggleFeedbackGuard,
    onChangeListenMode,
    onStartPtt,
    onStopPtt,
    onClearTranscript,
  } = props;

  const [showRoutingDetails, setShowRoutingDetails] = useState(false);

  const isActive = state !== 'disconnected';
  const meta = getStateMeta(state);
  const meterPct = Math.min(100, Math.round(micLevel * 100));

  const permissionLabel =
    micPermission === 'granted'
      ? 'Granted'
      : micPermission === 'denied'
        ? 'Denied'
        : micPermission === 'unsupported'
          ? 'Unsupported'
          : 'Not Asked';

  const transportLabel =
    activeTransport === 'online_live'
      ? 'Elizabeth Live Voice'
      : activeTransport === 'offline_fallback'
        ? 'Compatible Offline Fallback'
        : 'Standby';

  return (
    <div className="mx-auto w-full max-w-xl flex-1 min-h-0 overflow-y-auto px-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-2 space-y-3.5">
      {/* Main Hero Control Card */}
      <section className="rounded-2xl border border-purple-400/20 bg-white/[0.03] p-4 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <PhoneCall className="h-4 w-4 shrink-0 text-purple-300" />
              <h2 className="text-sm font-semibold tracking-wide text-white">
                WhatsApp AI Call Assistant
              </h2>
            </div>
            <p className="mt-1 text-xs text-white/55">
              Compatible Acoustic Bridge · {transportLabel}
            </p>
          </div>

          <span
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium ${meta.ringClass} ${meta.textClass}`}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${meta.dotClass}`} />
            <span>{meta.label}</span>
          </span>
        </div>

        {/* Status + Level Indicator */}
        <div className="rounded-xl border border-white/[0.07] bg-[#0D0B14] px-3.5 py-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="inline-flex items-center gap-2 text-white/80">
              {state === 'processing' || state === 'connecting' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-purple-300" />
              ) : state === 'speaking' ? (
                <Volume2 className="h-3.5 w-3.5 text-purple-300" />
              ) : state === 'listening' ? (
                <Mic className="h-3.5 w-3.5 text-emerald-300" />
              ) : (
                <MicOff className="h-3.5 w-3.5 text-white/40" />
              )}
              <span>{meta.subtitle}</span>
            </span>

            <span className="font-mono-tabular text-[11px] text-white/45">
              Mic: {permissionLabel}
            </span>
          </div>

          <div
            aria-hidden="true"
            className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.07]"
          >
            <div
              className={`h-full rounded-full transition-all duration-100 ${
                state === 'speaking'
                  ? 'bg-[#8B5CF6]'
                  : state === 'listening'
                    ? 'bg-emerald-400'
                    : 'bg-purple-400/50'
              }`}
              style={{ width: `${isActive ? Math.max(4, meterPct) : 0}%` }}
            />
          </div>
        </div>

        {/* Primary START AI / STOP AI Controls */}
        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            disabled={isActive}
            onClick={onStart}
            className={`inline-flex h-12 items-center justify-center gap-2 rounded-xl text-xs font-semibold tracking-wide transition-colors ${
              isActive
                ? 'cursor-not-allowed border border-white/10 bg-white/[0.04] text-white/35'
                : 'bg-[#8B5CF6] text-white shadow-sm hover:bg-[#7C3AED] active:scale-[0.99]'
            }`}
          >
            <Play className="h-4 w-4 fill-current" />
            <span>START AI</span>
          </button>

          <button
            type="button"
            disabled={!isActive}
            onClick={onStop}
            className={`inline-flex h-12 items-center justify-center gap-2 rounded-xl text-xs font-semibold tracking-wide transition-colors ${
              !isActive
                ? 'cursor-not-allowed border border-white/10 bg-white/[0.04] text-white/35'
                : 'border border-red-400/40 bg-red-500/15 text-red-200 hover:bg-red-500/25 active:scale-[0.99]'
            }`}
          >
            <Square className="h-3.5 w-3.5 fill-current" />
            <span>STOP AI</span>
          </button>
        </div>

        {/* Push-to-Talk Button when selected */}
        {isActive && listenMode === 'push_to_talk' && (
          <button
            type="button"
            onPointerDown={onStartPtt}
            onPointerUp={onStopPtt}
            onPointerLeave={onStopPtt}
            onPointerCancel={onStopPtt}
            className={`flex h-12 w-full select-none items-center justify-center gap-2 rounded-xl border text-xs font-semibold transition-colors ${
              isPttHolding
                ? 'border-emerald-400/50 bg-emerald-500/20 text-emerald-200'
                : 'border-purple-400/35 bg-purple-500/15 text-purple-100 hover:bg-purple-500/25'
            }`}
          >
            <Mic className="h-4 w-4" />
            <span>
              {isPttHolding
                ? 'Listening — Release when caller pauses'
                : 'Hold to Let Elizabeth Listen'}
            </span>
          </button>
        )}

        {/* Quick 3-step manual flow */}
        <div className="grid grid-cols-3 gap-1.5 text-center">
          {[
            ['1', 'Answer call'],
            ['2', 'Speaker on'],
            ['3', 'Tap START AI'],
          ].map(([step, text]) => (
            <div
              key={step}
              className="rounded-lg border border-white/[0.06] bg-white/[0.02] px-2 py-2"
            >
              <span className="font-mono-tabular block text-[10px] text-purple-300/80">
                STEP {step}
              </span>
              <span className="mt-0.5 block text-[11px] font-medium text-white/75">
                {text}
              </span>
            </div>
          ))}
        </div>
      </section>

      {/* Error / Permission Notice */}
      {errorNotice && (
        <div className="flex items-start justify-between gap-2.5 rounded-xl border border-red-400/30 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-200">
          <span className="inline-flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{errorNotice}</span>
          </span>
          <button
            type="button"
            onClick={onDismissError}
            aria-label="Dismiss notice"
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md hover:bg-white/10"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Honest Android Mic Contention Detection */}
      {isActive && micContentionDetected && (
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-400/30 bg-amber-500/10 px-3.5 py-2.5 text-xs leading-relaxed text-amber-100">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
          <span>
            No microphone signal detected. Android may mute concurrent mic
            capture during an active WhatsApp call. For reliable two-way
            assistance, run WhatsApp on speakerphone on a second device near
            LINK-AI.
          </span>
        </div>
      )}

      {/* Compatible Fallback Transparency Card */}
      <section className="rounded-2xl border border-white/[0.08] bg-white/[0.025] p-3.5 space-y-2.5">
        <div className="flex items-start gap-2.5">
          <Headphones className="mt-0.5 h-4 w-4 shrink-0 text-purple-300" />
          <div className="min-w-0 space-y-1">
            <p className="text-xs font-semibold text-white/90">
              Compatible Acoustic Fallback (No OS Bypass)
            </p>
            <p className="text-[11px] leading-relaxed text-white/55">
              Standard Android blocks third-party apps from tapping WhatsApp
              call audio directly or injecting speech into WhatsApp&apos;s
              microphone. This assistant uses speakerphone + microphone routing
              when allowed, or a nearby second device running WhatsApp on
              speaker. When stopped, normal WhatsApp calls are never touched.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setShowRoutingDetails((prev) => !prev)}
          className="flex w-full items-center justify-between rounded-xl border border-white/[0.07] bg-[#0D0B14] px-3 py-2 text-[11px] text-white/70 hover:bg-white/[0.05]"
        >
          <span>Android audio routing check</span>
          {showRoutingDetails ? (
            <ChevronUp className="h-3.5 w-3.5 text-white/45" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5 text-white/45" />
          )}
        </button>

        {showRoutingDetails && (
          <div className="grid grid-cols-2 gap-1.5 text-[11px]">
            {[
              [
                'Direct WhatsApp Audio',
                'Blocked by OS',
                'text-amber-300',
              ],
              [
                'Microphone Capture',
                platform.micApiSupported ? 'Supported' : 'Unavailable',
                platform.micApiSupported ? 'text-emerald-300' : 'text-red-300',
              ],
              [
                'Hardware Echo Cancel',
                platform.echoCancellationSupported ? 'Supported' : 'Limited',
                platform.echoCancellationSupported
                  ? 'text-emerald-300'
                  : 'text-amber-200',
              ],
              [
                'Output Device Select',
                platform.sinkSelectionSupported ? 'Supported' : 'System Route',
                platform.sinkSelectionSupported
                  ? 'text-emerald-300'
                  : 'text-white/60',
              ],
            ].map(([label, value, color]) => (
              <div
                key={label}
                className="rounded-lg border border-white/[0.06] bg-[#0D0B14] px-2.5 py-2"
              >
                <span className="block text-[10px] text-white/45">{label}</span>
                <span className={`font-medium ${color}`}>{value}</span>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Audio & Echo Controls */}
      <section className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-4 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <ShieldCheck className="h-4 w-4 shrink-0 text-purple-300" />
            <div className="min-w-0">
              <p className="text-xs font-medium text-white">
                Echo & Feedback Guard
              </p>
              <p className="text-[11px] text-white/50">
                Pauses mic while Elizabeth speaks
              </p>
            </div>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={feedbackGuardEnabled}
            onClick={onToggleFeedbackGuard}
            className={`relative inline-flex h-7 w-12 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
              feedbackGuardEnabled ? 'bg-[#8B5CF6]' : 'bg-white/15'
            }`}
          >
            <span
              className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${
                feedbackGuardEnabled ? 'translate-x-6' : 'translate-x-1'
              }`}
            />
          </button>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => onChangeListenMode('auto')}
            className={`h-10 rounded-xl text-xs font-medium transition-colors ${
              listenMode === 'auto'
                ? 'bg-purple-500/25 text-purple-100 ring-1 ring-purple-400/50'
                : 'bg-white/[0.05] text-white/65 hover:bg-white/[0.1]'
            }`}
          >
            Auto Listen
          </button>
          <button
            type="button"
            onClick={() => onChangeListenMode('push_to_talk')}
            className={`h-10 rounded-xl text-xs font-medium transition-colors ${
              listenMode === 'push_to_talk'
                ? 'bg-purple-500/25 text-purple-100 ring-1 ring-purple-400/50'
                : 'bg-white/[0.05] text-white/65 hover:bg-white/[0.1]'
            }`}
          >
            Push to Talk
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onToggleAudioRoute}
            className="inline-flex h-10 items-center gap-2 rounded-xl border border-white/12 bg-white/[0.04] px-3 text-xs font-medium text-white hover:bg-white/[0.08]"
          >
            {audioRoute === 'speaker' ? (
              <Volume2 className="h-4 w-4 text-purple-300" />
            ) : (
              <Smartphone className="h-4 w-4 text-purple-300" />
            )}
            <span>
              {audioRoute === 'speaker' ? 'Speakerphone' : 'Earpiece'}
            </span>
          </button>

          {platform.sinkSelectionSupported && outputDevices.length > 0 && (
            <select
              aria-label="Audio output device"
              value={selectedSinkId}
              onChange={(e) => onSelectOutputDevice(e.target.value)}
              className="h-10 flex-1 min-w-[140px] rounded-xl border border-white/12 bg-[#0D0B14] px-3 text-xs text-white focus:border-purple-400 focus:outline-none"
            >
              <option value="">System Default Output</option>
              {outputDevices.map((dev) => (
                <option key={dev.deviceId} value={dev.deviceId}>
                  {dev.label}
                </option>
              ))}
            </select>
          )}
        </div>
      </section>

      {/* Live Assisted Session Transcript (in-memory only) */}
      {transcript.length > 0 && (
        <section className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-white/55">
              Live Session
            </h3>
            <button
              type="button"
              onClick={onClearTranscript}
              className="text-xs text-white/45 hover:text-white/80"
            >
              Clear
            </button>
          </div>
          <div className="max-h-44 space-y-2 overflow-y-auto pr-1">
            {transcript.map((turn) => (
              <div key={turn.id} className="text-xs leading-relaxed">
                <span
                  className={
                    turn.speaker === 'elizabeth'
                      ? 'font-medium text-purple-300'
                      : 'font-medium text-emerald-300/90'
                  }
                >
                  {turn.speaker === 'elizabeth' ? 'Elizabeth' : 'Caller'}:{' '}
                </span>
                <span className="text-white/80">{turn.text}</span>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
