import { useState } from 'react';
import {
  Bell,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  KeyRound,
  Mic,
  PhoneIncoming,
  Plus,
  Shield,
  Smartphone,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import type {
  AssistantCallRecord,
  AssistantGreetingStyle,
  AssistantPermissionsState,
  AssistantSettings,
  AudioRouteMode,
} from '../types/assistant';
import { AndroidCompanionPanel } from './AndroidCompanionPanel';

interface AssistantDashboardProps {
  loading: boolean;
  authenticated: boolean;
  requiresPairing: boolean;
  lineId: string;
  callerDialUrl: string;
  wsConnected: boolean;
  bridgeSecretPreview: string;
  freshBridgeSecret: string | null;
  onDismissFreshSecret: () => void;
  settings: AssistantSettings;
  calls: AssistantCallRecord[];
  permissions: AssistantPermissionsState;
  audioRoute: AudioRouteMode;
  selectedSinkId: string;
  notice: string | null;
  onDismissNotice: () => void;
  onRequestPermission: (kind: 'mic' | 'notifications') => void;
  onToggleAudioRoute: () => void;
  onSelectOutputDevice: (deviceId: string) => void;
  onUpdateSettings: (
    patch: Partial<AssistantSettings> & { rotateBridgeSecret?: boolean }
  ) => Promise<void>;
  onDeleteCall: (id: string) => Promise<void>;
  onClearHistory: () => Promise<void>;
  onPairWithSecret: (secret: string) => Promise<string | null>;
  onResetLine: () => Promise<void>;
}

const DELAY_OPTIONS = [
  { label: 'Instant', sec: 0 },
  { label: '4s', sec: 4 },
  { label: '8s', sec: 8 },
  { label: '12s', sec: 12 },
];

const GREETING_OPTIONS: Array<{ id: AssistantGreetingStyle; label: string }> = [
  { id: 'warm', label: 'Warm' },
  { id: 'concise', label: 'Concise' },
  { id: 'screening', label: 'Screening' },
];

function formatDuration(seconds: number): string {
  if (seconds <= 0) return '0s';
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
}

export function AssistantDashboard(props: AssistantDashboardProps) {
  const {
    loading,
    authenticated,
    requiresPairing,
    lineId,
    callerDialUrl,
    wsConnected,
    bridgeSecretPreview,
    freshBridgeSecret,
    onDismissFreshSecret,
    settings,
    calls,
    permissions,
    audioRoute,
    selectedSinkId,
    notice,
    onDismissNotice,
    onRequestPermission,
    onToggleAudioRoute,
    onSelectOutputDevice,
    onUpdateSettings,
    onDeleteCall,
    onClearHistory,
    onPairWithSecret,
    onResetLine,
  } = props;

  const [copiedUrl, setCopiedUrl] = useState(false);
  const [copiedSecret, setCopiedSecret] = useState(false);
  const [trustedInput, setTrustedInput] = useState('');
  const [ownerNameDraft, setOwnerNameDraft] = useState<string | null>(null);
  const [expandedCallId, setExpandedCallId] = useState<string | null>(null);
  const [pairSecretInput, setPairSecretInput] = useState('');
  const [pairError, setPairError] = useState<string | null>(null);

  const handleCopyUrl = async () => {
    if (!callerDialUrl) return;
    try {
      await navigator.clipboard.writeText(callerDialUrl);
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 1800);
    } catch {
      // ignore
    }
  };

  const handleCopySecret = async () => {
    if (!freshBridgeSecret) return;
    try {
      await navigator.clipboard.writeText(freshBridgeSecret);
      setCopiedSecret(true);
      window.setTimeout(() => setCopiedSecret(false), 1800);
    } catch {
      // ignore
    }
  };

  const handleAddTrustedCaller = () => {
    const trimmed = trustedInput.trim();
    if (!trimmed) return;
    setTrustedInput('');
    const next = Array.from(new Set([...settings.trustedCallers, trimmed]));
    void onUpdateSettings({ trustedCallers: next });
  };

  if (loading) {
    return (
      <div className="mx-auto flex w-full max-w-xl flex-1 items-center justify-center px-6 text-sm text-white/60">
        Loading Call Assistant...
      </div>
    );
  }

  if (requiresPairing && !authenticated) {
    return (
      <div className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center px-5 py-6">
        <div className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-5 space-y-4">
          <div className="flex items-center gap-2.5 text-purple-300">
            <KeyRound className="h-5 w-5" />
            <h2 className="text-base font-semibold text-white">
              Authorize Device Access
            </h2>
          </div>
          <p className="text-xs leading-relaxed text-white/65">
            Line <span className="font-mono-tabular text-white">{lineId}</span>{' '}
            is paired to another session. Enter your recovery key or create a
            new personal line on this device.
          </p>
          <input
            type="password"
            value={pairSecretInput}
            onChange={(e) => setPairSecretInput(e.target.value)}
            placeholder="Paste recovery / bridge secret"
            className="h-11 w-full rounded-xl border border-white/15 bg-[#0D0B14] px-3 text-sm text-white placeholder:text-white/35 focus:border-purple-400 focus:outline-none"
          />
          {pairError && <p className="text-xs text-red-400">{pairError}</p>}
          <div className="flex gap-2.5">
            <button
              type="button"
              onClick={() => {
                setPairError(null);
                void onPairWithSecret(pairSecretInput).then((err) => {
                  if (err) setPairError(err);
                });
              }}
              className="h-11 flex-1 rounded-xl bg-[#8B5CF6] text-xs font-semibold text-white hover:bg-[#7C3AED]"
            >
              Unlock Line
            </button>
            <button
              type="button"
              onClick={() => void onResetLine()}
              className="h-11 rounded-xl border border-white/15 px-4 text-xs font-medium text-white/80 hover:bg-white/[0.06]"
            >
              New Line
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-xl flex-1 min-h-0 overflow-y-auto px-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-2 space-y-4">
      {notice && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-400/25 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
          <span>{notice}</span>
          <button
            type="button"
            onClick={onDismissNotice}
            aria-label="Dismiss message"
            className="flex h-7 w-7 items-center justify-center rounded-lg hover:bg-white/10"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {freshBridgeSecret && (
        <div className="rounded-2xl border border-purple-400/30 bg-purple-500/10 p-3.5 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-purple-200">
              Device Recovery & Android Bridge Key
            </span>
            <button
              type="button"
              onClick={onDismissFreshSecret}
              aria-label="Dismiss key"
              className="text-white/60 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <p className="font-mono-tabular break-all text-[11px] text-white/85">
            {freshBridgeSecret}
          </p>
          <button
            type="button"
            onClick={() => void handleCopySecret()}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-white/10 px-3 text-xs font-medium text-white hover:bg-white/15"
          >
            {copiedSecret ? (
              <Check className="h-3.5 w-3.5 text-emerald-300" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
            <span>{copiedSecret ? 'Copied Key' : 'Copy Key'}</span>
          </button>
        </div>
      )}

      {/* Incoming Call Line & Real Caller Access */}
      <section className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <p className="text-[11px] font-medium uppercase tracking-[0.14em] text-white/50">
              Personal Call Line
            </p>
            <div className="mt-1 flex items-center gap-2">
              <span className="font-mono-tabular text-base font-semibold text-white">
                {lineId}
              </span>
              <span className="text-xs text-white/55">
                · {wsConnected ? 'Standby ready' : 'Reconnecting'}
              </span>
            </div>
          </div>

          <a
            href={callerDialUrl || `/?caller=${encodeURIComponent(lineId)}`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl bg-[#8B5CF6] px-3.5 text-xs font-semibold text-white hover:bg-[#7C3AED]"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            <span>Open Caller Dialer</span>
          </a>
        </div>

        <p className="text-xs leading-relaxed text-white/60">
          Open the Caller Dialer on another Android phone or browser tab to
          place a real two-way call to Elizabeth or directly to you.
        </p>

        <div className="flex items-center gap-2">
          <div className="flex-1 truncate rounded-xl border border-white/10 bg-[#0D0B14] px-3 py-2 font-mono-tabular text-[11px] text-white/75">
            {callerDialUrl}
          </div>
          <button
            type="button"
            onClick={() => void handleCopyUrl()}
            className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl border border-white/15 bg-white/[0.05] px-3 text-xs font-medium text-white hover:bg-white/[0.1]"
          >
            {copiedUrl ? (
              <Check className="h-3.5 w-3.5 text-emerald-400" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
            <span>{copiedUrl ? 'Copied' : 'Copy'}</span>
          </button>
        </div>
      </section>

      {/* Permissions & Audio Routing */}
      <section className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold uppercase tracking-[0.14em] text-white/60">
            Permissions & Audio Routing
          </h3>
          <span className="font-mono-tabular text-[11px] text-white/40">
            Bridge {bridgeSecretPreview}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={() => void onRequestPermission('mic')}
            className={`flex min-h-[48px] items-center justify-between rounded-xl border px-3 py-2 text-left transition-colors ${
              permissions.microphone === 'granted'
                ? 'border-emerald-400/30 bg-emerald-500/10 text-emerald-200'
                : 'border-white/12 bg-white/[0.03] text-white hover:bg-white/[0.06]'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              <Mic className="h-4 w-4 shrink-0" />
              <span className="truncate text-xs font-medium">Microphone</span>
            </div>
            <span className="text-[11px] opacity-80">
              {permissions.microphone === 'granted' ? 'Ready' : 'Allow'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => void onRequestPermission('notifications')}
            className={`flex min-h-[48px] items-center justify-between rounded-xl border px-3 py-2 text-left transition-colors ${
              permissions.notifications === 'granted'
                ? 'border-emerald-400/30 bg-emerald-500/10 text-emerald-200'
                : 'border-white/12 bg-white/[0.03] text-white hover:bg-white/[0.06]'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              <Bell className="h-4 w-4 shrink-0" />
              <span className="truncate text-xs font-medium">Call Alerts</span>
            </div>
            <span className="text-[11px] opacity-80">
              {permissions.notifications === 'granted'
                ? 'Enabled'
                : permissions.notifications === 'denied'
                  ? 'Blocked'
                  : 'Enable'}
            </span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-1">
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
              Output: {audioRoute === 'speaker' ? 'Speakerphone' : 'Earpiece'}
            </span>
          </button>

          {permissions.speakerSinkSupported &&
            permissions.outputDevices.length > 0 && (
              <select
                aria-label="Audio output device"
                value={selectedSinkId}
                onChange={(e) => void onSelectOutputDevice(e.target.value)}
                className="h-10 flex-1 min-w-[140px] rounded-xl border border-white/12 bg-[#0D0B14] px-3 text-xs text-white focus:border-purple-400 focus:outline-none"
              >
                <option value="">System Default Output</option>
                {permissions.outputDevices.map((dev) => (
                  <option key={dev.deviceId} value={dev.deviceId}>
                    {dev.label}
                  </option>
                ))}
              </select>
            )}
        </div>
      </section>

      {/* AI Answering Policy */}
      <section className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-4 space-y-3.5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Shield className="h-4 w-4 text-purple-300" />
            <div>
              <h3 className="text-sm font-medium text-white">
                Authorize Elizabeth Auto-Answer
              </h3>
              <p className="text-[11px] text-white/55">
                Mic stays muted until you tap Take Over
              </p>
            </div>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={settings.autoAnswerEnabled}
            onClick={() =>
              void onUpdateSettings({
                autoAnswerEnabled: !settings.autoAnswerEnabled,
              })
            }
            className={`relative inline-flex h-7 w-12 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
              settings.autoAnswerEnabled ? 'bg-[#8B5CF6]' : 'bg-white/15'
            }`}
          >
            <span
              className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${
                settings.autoAnswerEnabled ? 'translate-x-6' : 'translate-x-1'
              }`}
            />
          </button>
        </div>

        <div className="grid grid-cols-2 gap-3 pt-1">
          <label className="space-y-1">
            <span className="block text-[11px] text-white/55">
              Your Name on Calls
            </span>
            <input
              type="text"
              value={ownerNameDraft ?? settings.ownerName}
              onChange={(e) => setOwnerNameDraft(e.target.value)}
              onBlur={() => {
                if (ownerNameDraft !== null) {
                  void onUpdateSettings({ ownerName: ownerNameDraft });
                  setOwnerNameDraft(null);
                }
              }}
              maxLength={32}
              className="h-10 w-full rounded-xl border border-white/12 bg-[#0D0B14] px-3 text-xs text-white focus:border-purple-400 focus:outline-none"
            />
          </label>

          <div className="space-y-1">
            <span className="block text-[11px] text-white/55">
              Ring Delay Before AI
            </span>
            <div className="grid grid-cols-4 gap-1">
              {DELAY_OPTIONS.map((opt) => (
                <button
                  key={opt.sec}
                  type="button"
                  onClick={() =>
                    void onUpdateSettings({ autoAnswerDelaySec: opt.sec })
                  }
                  className={`h-10 rounded-lg text-[11px] font-medium transition-colors ${
                    settings.autoAnswerDelaySec === opt.sec
                      ? 'bg-[#8B5CF6] text-white'
                      : 'bg-white/[0.05] text-white/70 hover:bg-white/[0.1]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex items-center gap-1.5">
            {GREETING_OPTIONS.map((style) => (
              <button
                key={style.id}
                type="button"
                onClick={() =>
                  void onUpdateSettings({ greetingStyle: style.id })
                }
                className={`h-9 rounded-lg px-3 text-xs font-medium transition-colors ${
                  settings.greetingStyle === style.id
                    ? 'bg-purple-500/25 text-purple-200 ring-1 ring-purple-400/50'
                    : 'bg-white/[0.05] text-white/70 hover:bg-white/[0.1]'
                }`}
              >
                {style.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() =>
              void onUpdateSettings({
                screenUnknownOnly: !settings.screenUnknownOnly,
              })
            }
            className={`h-9 rounded-lg px-3 text-xs font-medium transition-colors ${
              settings.screenUnknownOnly
                ? 'bg-purple-500/20 text-purple-200 ring-1 ring-purple-400/40'
                : 'bg-white/[0.05] text-white/70 hover:bg-white/[0.1]'
            }`}
          >
            {settings.screenUnknownOnly ? 'Unknown Only' : 'Screen All Calls'}
          </button>
        </div>

        {/* Trusted Callers */}
        <div className="space-y-2 pt-1">
          <span className="block text-[11px] text-white/55">
            Trusted Callers (bypass auto-screening)
          </span>
          <div className="flex gap-2">
            <input
              type="text"
              value={trustedInput}
              onChange={(e) => setTrustedInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleAddTrustedCaller();
              }}
              placeholder="Add name or number"
              className="h-10 flex-1 rounded-xl border border-white/12 bg-[#0D0B14] px-3 text-xs text-white placeholder:text-white/35 focus:border-purple-400 focus:outline-none"
            />
            <button
              type="button"
              onClick={handleAddTrustedCaller}
              aria-label="Add trusted caller"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/[0.08] text-white hover:bg-white/[0.14]"
            >
              <Plus className="h-4 w-4" />
            </button>
          </div>

          {settings.trustedCallers.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {settings.trustedCallers.map((entry) => (
                <button
                  key={entry}
                  type="button"
                  onClick={() =>
                    void onUpdateSettings({
                      trustedCallers: settings.trustedCallers.filter(
                        (c) => c !== entry
                      ),
                    })
                  }
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.05] px-2.5 text-xs text-white/85 hover:bg-red-500/20"
                >
                  <span>{entry}</span>
                  <X className="h-3 w-3 opacity-70" />
                </button>
              ))}
            </div>
          )}
        </div>
      </section>

      <AndroidCompanionPanel />

      {/* Screened Call History */}
      <section className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold uppercase tracking-[0.14em] text-white/60">
            Assistant Call History
          </h3>
          {calls.length > 0 && (
            <button
              type="button"
              onClick={() => void onClearHistory()}
              className="text-xs text-white/50 hover:text-red-300"
            >
              Clear All
            </button>
          )}
        </div>

        {calls.length === 0 ? (
          <div className="flex flex-col items-center py-6 text-center text-white/45">
            <PhoneIncoming className="h-6 w-6 mb-2 opacity-60" />
            <p className="text-xs">No handled calls recorded yet.</p>
          </div>
        ) : (
          <div className="space-y-2.5">
            {calls.map((call) => {
              const isExpanded = expandedCallId === call.id;
              const handledLabel =
                call.handledBy === 'mixed'
                  ? 'Elizabeth → You'
                  : call.handledBy === 'elizabeth'
                    ? 'Elizabeth'
                    : call.handledBy === 'user'
                      ? 'You'
                      : call.handledBy === 'declined'
                        ? 'Declined'
                        : 'Missed';

              return (
                <div
                  key={call.id}
                  className="rounded-xl border border-white/[0.08] bg-[#0D0B14]/80 p-3 space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedCallId(isExpanded ? null : call.id)
                      }
                      className="flex-1 text-left min-w-0"
                    >
                      <div className="flex items-center gap-2">
                        <span className="truncate text-sm font-medium text-white">
                          {call.callerName}
                        </span>
                        <span className="text-[11px] text-purple-300/90">
                          · {handledLabel}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[11px] text-white/50 font-mono-tabular">
                        {new Date(call.startedAt).toLocaleString([], {
                          month: 'short',
                          day: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}{' '}
                        · {formatDuration(call.durationSec)}
                      </p>
                    </button>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedCallId(isExpanded ? null : call.id)
                        }
                        aria-label="Toggle transcript"
                        className="flex h-9 w-9 items-center justify-center rounded-lg text-white/60 hover:bg-white/[0.06] hover:text-white"
                      >
                        {isExpanded ? (
                          <ChevronUp className="h-4 w-4" />
                        ) : (
                          <ChevronDown className="h-4 w-4" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => void onDeleteCall(call.id)}
                        aria-label="Delete call log"
                        className="flex h-9 w-9 items-center justify-center rounded-lg text-white/45 hover:bg-red-500/15 hover:text-red-300"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  <p className="text-xs leading-relaxed text-white/75">
                    {call.summary}
                  </p>

                  {isExpanded && call.transcript.length > 0 && (
                    <div className="mt-2 space-y-2 border-t border-white/[0.07] pt-2.5">
                      {call.transcript.map((line) => (
                        <div key={line.id} className="text-xs">
                          <span className="font-medium text-purple-300">
                            {line.speaker === 'elizabeth'
                              ? 'Elizabeth'
                              : line.speaker === 'user'
                                ? 'You'
                                : call.callerName}
                            :{' '}
                          </span>
                          <span className="text-white/80">{line.text}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
