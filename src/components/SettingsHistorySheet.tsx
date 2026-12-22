import { useState } from 'react';
import {
  Check,
  Download,
  Loader2,
  Lock,
  Minus,
  Plus,
  Smartphone,
  Square,
  Trash2,
  Unlock,
  User,
  UserPlus,
  Volume2,
  X,
} from 'lucide-react';
import { BANK_OFFICE_ENVIRONMENT } from '../config/environments';
import { usePWAInstall } from '../hooks/usePWAInstall';
import type {
  AppSettings,
  CallRecord,
  ConnectionMode,
  OfflinePackState,
  RelationshipStage,
  UserProfile,
  VoiceOption,
} from '../types/call';
import { verifyProfilePin } from '../utils/storage';

interface SettingsHistorySheetProps {
  isOpen: boolean;
  activeTab: 'settings' | 'history';
  onTabChange: (tab: 'settings' | 'history') => void;
  onClose: () => void;
  settings: AppSettings;
  onUpdateSettings: (next: AppSettings) => void;
  voice: VoiceOption;
  history: CallRecord[];
  onDeleteCall: (id: string) => void;
  onClearHistory: () => void;
  isCallActive: boolean;
  connectionMode: ConnectionMode;
  offlinePack: OfflinePackState;
  onPrepareOfflinePack: () => void;
  previewState: 'idle' | 'loading' | 'playing';
  previewError: string | null;
  onPreviewVoice: () => void;
  onStopPreview: () => void;
  profiles: UserProfile[];
  activeProfile: UserProfile;
  relationshipStage: RelationshipStage;
  onSelectProfile: (profileId: string) => void;
  onCreateProfile: (name: string) => void;
  onDeleteProfile: (profileId: string) => void;
  onSetProfilePin: (profileId: string, pin: string | null) => Promise<void>;
}

function formatDuration(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatCallDate(timestamp: number): string {
  const date = new Date(timestamp);
  const now = new Date();
  const isToday = date.toDateString() === now.toDateString();
  const timeStr = date.toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
  });
  if (isToday) return `Today, ${timeStr}`;
  const dayStr = date.toLocaleDateString([], {
    month: 'short',
    day: 'numeric',
  });
  return `${dayStr}, ${timeStr}`;
}

function formatStageLabel(stage: RelationshipStage): string {
  switch (stage) {
    case 'growing_affection':
      return 'Close & affectionate';
    case 'close_confidante':
      return 'Warm confidante';
    case 'warm_friends':
      return 'Comfortable friends';
    default:
      return 'Getting acquainted';
  }
}

export function SettingsHistorySheet({
  isOpen,
  activeTab,
  onTabChange,
  onClose,
  settings,
  onUpdateSettings,
  voice,
  history,
  onDeleteCall,
  onClearHistory,
  isCallActive,
  connectionMode,
  offlinePack,
  onPrepareOfflinePack,
  previewState,
  previewError,
  onPreviewVoice,
  onStopPreview,
  profiles,
  activeProfile,
  relationshipStage,
  onSelectProfile,
  onCreateProfile,
  onDeleteProfile,
  onSetProfilePin,
}: SettingsHistorySheetProps) {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);
  const [profilePanelMode, setProfilePanelMode] = useState<
    'none' | 'switch' | 'new' | 'pin' | 'unlock'
  >('none');
  const [newProfileName, setNewProfileName] = useState('');
  const [pinDraft, setPinDraft] = useState('');
  const [unlockTarget, setUnlockTarget] = useState<UserProfile | null>(null);
  const [pinError, setPinError] = useState<string | null>(null);

  if (!isOpen) return null;

  const updateVolume = (nextVolume: number) => {
    const clamped = Math.min(100, Math.max(0, Math.round(nextVolume)));
    onUpdateSettings({ ...settings, volume: clamped });
  };

  const updateEnvironmentVolume = (nextVolume: number) => {
    const clamped = Math.min(100, Math.max(0, Math.round(nextVolume)));
    onUpdateSettings({ ...settings, environmentVolume: clamped });
  };

  const handleChooseProfile = (target: UserProfile) => {
    if (isCallActive || target.id === activeProfile.id) return;
    setPinError(null);
    if (target.pinHash && target.pinSalt) {
      setUnlockTarget(target);
      setPinDraft('');
      setProfilePanelMode('unlock');
      return;
    }
    onSelectProfile(target.id);
    setProfilePanelMode('none');
  };

  const handleSubmitCreateProfile = () => {
    const trimmed = newProfileName.trim();
    if (!trimmed || isCallActive) return;
    onCreateProfile(trimmed);
    setNewProfileName('');
    setProfilePanelMode('none');
  };

  const handleSubmitSetPin = async () => {
    if (isCallActive) return;
    const trimmed = pinDraft.trim();
    if (trimmed.length < 4) {
      setPinError('Use at least 4 characters.');
      return;
    }
    await onSetProfilePin(activeProfile.id, trimmed);
    setPinDraft('');
    setPinError(null);
    setProfilePanelMode('none');
  };

  const handleRemovePin = async () => {
    if (isCallActive) return;
    await onSetProfilePin(activeProfile.id, null);
    setPinDraft('');
    setPinError(null);
    setProfilePanelMode('none');
  };

  const handleSubmitUnlock = async () => {
    if (!unlockTarget || isCallActive) return;
    const ok = await verifyProfilePin(unlockTarget, pinDraft);
    if (!ok) {
      setPinError('Incorrect PIN.');
      return;
    }
    onSelectProfile(unlockTarget.id);
    setUnlockTarget(null);
    setPinDraft('');
    setPinError(null);
    setProfilePanelMode('none');
  };

  const recentCalls = history.slice(0, 5);
  const hasPin = Boolean(activeProfile.pinHash && activeProfile.pinSalt);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={activeTab === 'settings' ? 'Settings' : 'History'}
    >
      <button
        type="button"
        aria-label="Close panel"
        onClick={onClose}
        className="absolute inset-0 bg-black/75 backdrop-blur-sm transition-opacity"
      />

      <div className="relative z-10 flex h-[100dvh] w-full flex-col overflow-hidden bg-[#050408] sm:h-auto sm:max-h-[94dvh] sm:w-[468px] sm:rounded-3xl sm:border sm:border-white/10 sm:bg-[#0D0B12]">
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-white/[0.08] px-4 pt-[max(0.5rem,env(safe-area-inset-top))] pb-2 sm:px-5 sm:pt-3 sm:pb-2.5">
          <div
            className="flex items-center gap-1 rounded-xl bg-white/[0.06] p-1"
            role="tablist"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'settings'}
              onClick={() => onTabChange('settings')}
              className={`min-h-[34px] rounded-lg px-4 text-xs sm:text-sm font-medium transition-colors whitespace-nowrap ${
                activeTab === 'settings'
                  ? 'bg-[#8B5CF6] text-white'
                  : 'text-white/65 hover:text-white'
              }`}
            >
              Settings
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'history'}
              onClick={() => onTabChange('history')}
              className={`min-h-[34px] rounded-lg px-4 text-xs sm:text-sm font-medium transition-colors whitespace-nowrap ${
                activeTab === 'history'
                  ? 'bg-[#8B5CF6] text-white'
                  : 'text-white/65 hover:text-white'
              }`}
            >
              History
            </button>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/[0.06] text-white/80 transition-colors hover:bg-white/[0.12] hover:text-white"
          >
            <X className="h-4.5 w-4.5" />
          </button>
        </header>

        {activeTab === 'settings' ? (
          <div className="flex flex-1 min-h-0 flex-col justify-between overflow-hidden px-3.5 py-2 pb-[max(0.6rem,env(safe-area-inset-bottom))] sm:px-5 sm:py-3">
            <div className="flex flex-col gap-1.5 sm:gap-2">
              {/* Individual Private Caller Profile */}
              <div className="rounded-xl bg-white/[0.04] px-3 py-1.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-purple-500/20 text-purple-300">
                      <User className="h-3.5 w-3.5" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-xs font-medium text-white">
                          {activeProfile.name}
                        </span>
                        {hasPin && (
                          <Lock
                            className="h-3 w-3 shrink-0 text-purple-300"
                            aria-label="PIN protected"
                          />
                        )}
                      </div>
                      <div className="truncate text-[10px] text-white/50">
                        {formatStageLabel(relationshipStage)} · Private memory
                      </div>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      disabled={isCallActive}
                      onClick={() => {
                        setPinError(null);
                        setPinDraft('');
                        setProfilePanelMode((m) => (m === 'pin' ? 'none' : 'pin'));
                      }}
                      title={hasPin ? 'Manage PIN lock' : 'Lock profile with PIN'}
                      aria-label={hasPin ? 'Manage PIN lock' : 'Set profile PIN'}
                      className="flex h-8 w-8 items-center justify-center rounded-lg bg-white/[0.06] text-white/75 transition-colors hover:bg-white/[0.12] hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {hasPin ? (
                        <Lock className="h-3.5 w-3.5 text-purple-300" />
                      ) : (
                        <Unlock className="h-3.5 w-3.5" />
                      )}
                    </button>
                    <button
                      type="button"
                      disabled={isCallActive}
                      onClick={() => {
                        setPinError(null);
                        setProfilePanelMode((m) =>
                          m === 'switch' ? 'none' : 'switch'
                        );
                      }}
                      className="flex h-8 items-center rounded-lg bg-white/[0.06] px-2.5 text-[11px] font-medium text-white/85 transition-colors hover:bg-white/[0.12] disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap"
                    >
                      {profilePanelMode === 'none' ? 'Switch' : 'Done'}
                    </button>
                  </div>
                </div>

                {profilePanelMode === 'switch' && (
                  <div className="mt-2 space-y-1.5 border-t border-white/[0.07] pt-2">
                    <div className="flex flex-col gap-1">
                      {profiles.slice(0, 5).map((p) => {
                        const isActive = p.id === activeProfile.id;
                        const locked = Boolean(p.pinHash && p.pinSalt);
                        return (
                          <div
                            key={p.id}
                            className="flex items-center justify-between gap-1.5"
                          >
                            <button
                              type="button"
                              disabled={isActive || isCallActive}
                              onClick={() => handleChooseProfile(p)}
                              className={`flex h-8 flex-1 items-center justify-between rounded-lg px-2.5 text-left text-xs transition-colors ${
                                isActive
                                  ? 'bg-[#8B5CF6]/25 text-purple-200 ring-1 ring-[#8B5CF6]/50'
                                  : 'bg-white/[0.045] text-white/80 hover:bg-white/[0.09]'
                              }`}
                            >
                              <span className="truncate font-medium">
                                {p.name}
                              </span>
                              {locked && (
                                <Lock className="h-3 w-3 shrink-0 text-white/55" />
                              )}
                            </button>
                            {profiles.length > 1 && !isActive && (
                              <button
                                type="button"
                                disabled={isCallActive}
                                onClick={() => onDeleteProfile(p.id)}
                                aria-label={`Delete ${p.name}`}
                                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-white/40 transition-colors hover:bg-white/[0.07] hover:text-red-400"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    <button
                      type="button"
                      disabled={isCallActive || profiles.length >= 12}
                      onClick={() => {
                        setNewProfileName('');
                        setProfilePanelMode('new');
                      }}
                      className="flex h-8 w-full items-center justify-center gap-1.5 rounded-lg bg-white/[0.07] text-[11px] font-medium text-white/90 transition-colors hover:bg-white/[0.12] disabled:opacity-40"
                    >
                      <UserPlus className="h-3.5 w-3.5" />
                      <span>New separate profile</span>
                    </button>
                  </div>
                )}

                {profilePanelMode === 'new' && (
                  <div className="mt-2 flex items-center gap-1.5 border-t border-white/[0.07] pt-2">
                    <input
                      type="text"
                      value={newProfileName}
                      maxLength={28}
                      placeholder="Your name (e.g. Alex)"
                      onChange={(e) => setNewProfileName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') handleSubmitCreateProfile();
                      }}
                      className="h-8 min-w-0 flex-1 rounded-lg bg-black/40 px-2.5 text-xs text-white placeholder:text-white/35 focus:outline-none focus:ring-1 focus:ring-[#8B5CF6]"
                    />
                    <button
                      type="button"
                      onClick={handleSubmitCreateProfile}
                      className="h-8 rounded-lg bg-[#8B5CF6] px-3 text-xs font-medium text-white hover:bg-[#7C3AED]"
                    >
                      Create
                    </button>
                    <button
                      type="button"
                      onClick={() => setProfilePanelMode('switch')}
                      className="h-8 rounded-lg bg-white/[0.07] px-2.5 text-xs text-white/75 hover:bg-white/[0.12]"
                    >
                      Back
                    </button>
                  </div>
                )}

                {profilePanelMode === 'pin' && (
                  <div className="mt-2 space-y-1.5 border-t border-white/[0.07] pt-2">
                    <div className="flex items-center gap-1.5">
                      <input
                        type="password"
                        value={pinDraft}
                        maxLength={24}
                        placeholder={hasPin ? 'New PIN (4+ chars)' : 'Set private PIN (4+ chars)'}
                        onChange={(e) => {
                          setPinDraft(e.target.value);
                          setPinError(null);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void handleSubmitSetPin();
                        }}
                        className="h-8 min-w-0 flex-1 rounded-lg bg-black/40 px-2.5 text-xs text-white placeholder:text-white/35 focus:outline-none focus:ring-1 focus:ring-[#8B5CF6]"
                      />
                      <button
                        type="button"
                        onClick={() => void handleSubmitSetPin()}
                        className="h-8 rounded-lg bg-[#8B5CF6] px-3 text-xs font-medium text-white hover:bg-[#7C3AED]"
                      >
                        Save
                      </button>
                      {hasPin && (
                        <button
                          type="button"
                          onClick={() => void handleRemovePin()}
                          className="h-8 rounded-lg bg-white/[0.07] px-2.5 text-xs text-red-300 hover:bg-white/[0.12]"
                        >
                          Remove
                        </button>
                      )}
                    </div>
                    {pinError && (
                      <p className="text-[11px] text-red-400">{pinError}</p>
                    )}
                  </div>
                )}

                {profilePanelMode === 'unlock' && unlockTarget && (
                  <div className="mt-2 space-y-1.5 border-t border-white/[0.07] pt-2">
                    <div className="text-[11px] text-white/75">
                      Enter PIN for <span className="font-medium text-white">{unlockTarget.name}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="password"
                        value={pinDraft}
                        maxLength={24}
                        placeholder="Profile PIN"
                        onChange={(e) => {
                          setPinDraft(e.target.value);
                          setPinError(null);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void handleSubmitUnlock();
                        }}
                        className="h-8 min-w-0 flex-1 rounded-lg bg-black/40 px-2.5 text-xs text-white placeholder:text-white/35 focus:outline-none focus:ring-1 focus:ring-[#8B5CF6]"
                      />
                      <button
                        type="button"
                        onClick={() => void handleSubmitUnlock()}
                        className="h-8 rounded-lg bg-[#8B5CF6] px-3 text-xs font-medium text-white hover:bg-[#7C3AED]"
                      >
                        Unlock
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setUnlockTarget(null);
                          setProfilePanelMode('switch');
                        }}
                        className="h-8 rounded-lg bg-white/[0.07] px-2.5 text-xs text-white/75 hover:bg-white/[0.12]"
                      >
                        Cancel
                      </button>
                    </div>
                    {pinError && (
                      <p className="text-[11px] text-red-400">{pinError}</p>
                    )}
                  </div>
                )}
              </div>

              {profilePanelMode === 'none' && (
                <>
                  {/* Single Female Voice Selection */}
                  <div className="flex h-10 items-center justify-between gap-3 rounded-xl bg-white/[0.04] px-3">
                    <div className="flex items-baseline gap-2 min-w-0">
                      <span className="text-[11px] text-white/50">Voice</span>
                      <span className="truncate text-xs sm:text-sm font-medium text-white">
                        {voice.name}
                      </span>
                    </div>

                    <button
                      type="button"
                      disabled={isCallActive || previewState === 'loading'}
                      onClick={
                        previewState === 'playing' ? onStopPreview : onPreviewVoice
                      }
                      className={`flex h-7 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap ${
                        previewState === 'playing'
                          ? 'bg-purple-500/25 text-purple-200 ring-1 ring-purple-400/60 hover:bg-purple-500/35'
                          : 'bg-[#8B5CF6] text-white hover:bg-[#7C3AED]'
                      }`}
                    >
                      {previewState === 'loading' ? (
                        <>
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          <span>Loading</span>
                        </>
                      ) : previewState === 'playing' ? (
                        <>
                          <Square className="h-3 w-3 fill-current" />
                          <span>Stop</span>
                        </>
                      ) : (
                        <>
                          <Volume2 className="h-3.5 w-3.5" />
                          <span>Preview</span>
                        </>
                      )}
                    </button>
                  </div>

                  {/* Individual Volume Controls */}
                  <div className="space-y-1 rounded-xl bg-white/[0.04] px-3 py-1.5">
                    <VolumeRow
                      label="Voice"
                      value={settings.volume}
                      onChange={updateVolume}
                    />
                    <VolumeRow
                      label="Ambience"
                      value={settings.environmentVolume}
                      onChange={updateEnvironmentVolume}
                    />
                  </div>

                  {/* Bank Office Ambience */}
                  <div className="flex items-center justify-between gap-2 rounded-xl bg-white/[0.04] px-3 py-2">
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-white leading-tight">
                        {BANK_OFFICE_ENVIRONMENT.label}
                      </div>
                      <div className="text-[10px] text-white/50 truncate leading-tight">
                        Muted colleagues, typing, phones & footsteps
                      </div>
                    </div>
                    <span className="shrink-0 text-[11px] font-medium text-purple-300">
                      Active
                    </span>
                  </div>

                  {/* Compact Essential Switches */}
                  <div className="grid grid-cols-2 gap-1.5">
                    <CompactToggle
                      label="Auto-greet"
                      checked={settings.autoGreet}
                      onChange={(checked) =>
                        onUpdateSettings({ ...settings, autoGreet: checked })
                      }
                    />
                    <CompactToggle
                      label="Noise filter"
                      checked={settings.noiseSuppression}
                      onChange={(checked) =>
                        onUpdateSettings({
                          ...settings,
                          noiseSuppression: checked,
                        })
                      }
                    />
                  </div>

                  {/* Offline AI + Optional Install */}
                  <div className="flex h-10 items-center justify-between gap-2 rounded-xl bg-white/[0.04] px-3">
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-white leading-tight">
                        Offline AI
                      </div>
                      <div className="text-[10px] text-white/50 truncate leading-tight">
                        {offlinePack.status === 'ready'
                          ? 'Ready on device'
                          : offlinePack.status === 'downloading'
                            ? `Downloading ${offlinePack.progress}%`
                            : offlinePack.status === 'checking'
                              ? 'Checking storage'
                              : 'On-device voice pack'}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {offlinePack.status === 'ready' ? (
                        <span className="flex items-center gap-1 text-[11px] font-medium text-purple-300 whitespace-nowrap">
                          <Check className="h-3.5 w-3.5" />
                          <span>Ready</span>
                        </span>
                      ) : offlinePack.status === 'downloading' ? (
                        <span className="font-mono-tabular flex items-center gap-1 text-[11px] font-medium text-purple-300 whitespace-nowrap">
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          <span>{offlinePack.progress}%</span>
                        </span>
                      ) : (
                        <button
                          type="button"
                          disabled={connectionMode === 'offline'}
                          onClick={onPrepareOfflinePack}
                          className="flex h-7 items-center gap-1 rounded-lg bg-white/[0.08] px-2.5 text-[11px] font-medium text-white transition-colors hover:bg-white/[0.14] disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap"
                        >
                          <Download className="h-3.5 w-3.5" />
                          <span>Download</span>
                        </button>
                      )}

                      {!isInstalled && (isInstallable || isIOS) && (
                        <button
                          type="button"
                          onClick={() => {
                            if (isInstallable) {
                              void install();
                            } else {
                              setShowIOSGuide((v) => !v);
                            }
                          }}
                          aria-label="Install App"
                          className="flex h-7 items-center gap-1 rounded-lg bg-purple-500/20 px-2.5 text-[11px] font-medium text-purple-200 transition-colors hover:bg-purple-500/30 whitespace-nowrap"
                        >
                          <Smartphone className="h-3.5 w-3.5" />
                          <span>Install</span>
                        </button>
                      )}
                    </div>
                  </div>
                </>
              )}

              {showIOSGuide && (
                <p className="px-1 text-center text-[11px] text-white/60">
                  Tap Share in Safari, then Add to Home Screen.
                </p>
              )}

              {(previewError || offlinePack.message) && (
                <p className="px-1 text-[11px] text-red-400 truncate">
                  {previewError || offlinePack.message}
                </p>
              )}
            </div>
          </div>
        ) : (
          <div className="flex flex-1 min-h-0 flex-col overflow-hidden px-5 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:pb-5">
            {recentCalls.length > 0 && (
              <div className="mb-2 flex shrink-0 items-center justify-between">
                <span className="text-xs text-white/50">
                  Recent calls · {activeProfile.name}
                </span>
                <button
                  type="button"
                  onClick={onClearHistory}
                  className="min-h-[36px] px-2 text-xs font-medium text-white/60 transition-colors hover:text-red-400"
                >
                  Clear
                </button>
              </div>
            )}

            {recentCalls.length === 0 ? (
              <div className="flex flex-1 items-center justify-center py-10 text-center">
                <p className="text-sm text-white/50">No calls yet</p>
              </div>
            ) : (
              <div className="divide-y divide-white/[0.07]">
                {recentCalls.map((record) => (
                  <div
                    key={record.id}
                    className="flex h-13 items-center justify-between gap-3"
                  >
                    <div className="flex min-w-0 items-center gap-2 text-sm">
                      <span className="truncate font-medium text-white/90">
                        {formatCallDate(record.startedAt)}
                      </span>
                      <span aria-hidden="true" className="text-white/30">
                        ·
                      </span>
                      <span className="font-mono-tabular shrink-0 text-xs text-purple-300/85">
                        {formatDuration(record.durationSec)}
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={() => onDeleteCall(record.id)}
                      aria-label="Delete call"
                      className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-white/40 transition-colors hover:bg-white/[0.06] hover:text-red-400"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

interface VolumeRowProps {
  label: string;
  value: number;
  onChange: (next: number) => void;
}

function VolumeRow({ label, value, onChange }: VolumeRowProps) {
  return (
    <div className="flex items-center gap-2">
      <span className="w-[62px] shrink-0 text-xs font-medium text-white/85">
        {label}
      </span>

      <button
        type="button"
        onClick={() => onChange(value - 5)}
        disabled={value <= 0}
        aria-label={`Decrease ${label.toLowerCase()} volume`}
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/[0.07] text-white/85 transition-colors hover:bg-white/[0.12] disabled:cursor-not-allowed disabled:opacity-35"
      >
        <Minus className="h-3.5 w-3.5" />
      </button>

      <input
        type="range"
        min={0}
        max={100}
        step={1}
        value={value}
        aria-label={`${label} volume`}
        aria-valuetext={`${value}%`}
        onChange={(e) => onChange(Number(e.target.value))}
        className="h-1.5 flex-1 cursor-pointer rounded-full bg-white/15 accent-[#8B5CF6] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-400"
      />

      <button
        type="button"
        onClick={() => onChange(value + 5)}
        disabled={value >= 100}
        aria-label={`Increase ${label.toLowerCase()} volume`}
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/[0.07] text-white/85 transition-colors hover:bg-white/[0.12] disabled:cursor-not-allowed disabled:opacity-35"
      >
        <Plus className="h-3.5 w-3.5" />
      </button>

      <span className="font-mono-tabular w-9 shrink-0 text-right text-[11px] font-medium text-purple-300">
        {value}%
      </span>
    </div>
  );
}

interface CompactToggleProps {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}

function CompactToggle({ label, checked, onChange }: CompactToggleProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="flex h-9 w-full items-center justify-between gap-2 rounded-xl bg-white/[0.04] px-3 text-left transition-colors hover:bg-white/[0.07]"
    >
      <span className="text-xs font-medium text-white truncate">{label}</span>
      <div
        className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${
          checked ? 'bg-[#8B5CF6]' : 'bg-white/15'
        }`}
      >
        <div
          className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow-sm transition-transform ${
            checked ? 'translate-x-4.5' : 'translate-x-0.5'
          }`}
        />
      </div>
    </button>
  );
}
