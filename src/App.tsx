import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  History,
  PhoneCall,
  PhoneIncoming,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import { ActiveAssistantCallView } from './components/ActiveAssistantCallView';
import { AssistantDashboard } from './components/AssistantDashboard';
import { AvatarRing } from './components/AvatarRing';
import { CallControls } from './components/CallControls';
import { CallerTerminal } from './components/CallerTerminal';
import { IncomingCallOverlay } from './components/IncomingCallOverlay';
import { LinkAiLogo } from './components/LinkAiLogo';
import { SettingsHistorySheet } from './components/SettingsHistorySheet';
import { VoiceWaveform } from './components/VoiceWaveform';
import { WhatsAppCallAssistantPanel } from './components/WhatsAppCallAssistantPanel';
import { SINGLE_FEMALE_VOICE } from './config/defaults';
import { apiUrl, wsUrl as buildWsUrl } from './config/runtimeConfig';
import { useCallAssistant } from './utils/useCallAssistant';
import { useWhatsAppCallAssistant } from './utils/useWhatsAppCallAssistant';
import type {
  AppSettings,
  CallRecord,
  CallStatus,
  ConnectionMode,
  OfflinePackState,
  RelationshipState,
  TranscriptLine,
  UserProfile,
} from './types/call';
import { VoiceAudioEngine } from './utils/audioEngine';
import { EnvironmentAudioEngine } from './utils/environmentAudioEngine';
import { useConnectionMode } from './utils/networkMonitor';
import { offlineBrain } from './utils/offlineBrain';
import { OfflineCallController } from './utils/offlineCallController';
import { OfflineSpeechEngine } from './utils/offlineSpeech';
import {
  EnvironmentSceneController,
  type RequestedCharacterRole,
} from './utils/environmentSceneController';
import { isUserGoodbyeIntent } from './utils/englishOnly';
import {
  evaluateTurnRelationshipDelta,
  finalizeCallRelationship,
} from './utils/relationshipEngine';
import { stripMarkupForDisplay } from './utils/vocalExpression';
import {
  createUserProfile,
  deleteUserProfile,
  getActiveProfileId,
  loadCallHistory,
  loadOfflineKnowledge,
  loadProfiles,
  loadRelationshipState,
  loadSettings,
  loadUserMemories,
  saveCallHistory,
  saveOfflineKnowledge,
  saveRelationshipState,
  saveSettings,
  saveUserMemories,
  setActiveProfileId as persistActiveProfileId,
  setProfilePin,
} from './utils/storage';

const MAX_RECONNECT_ATTEMPTS = 2;
const RECONNECT_DELAYS_MS = [400, 900];

function formatTimer(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export default function App() {
  const callerLineParam =
    typeof window !== 'undefined'
      ? new URLSearchParams(window.location.search).get('caller')?.trim().toUpperCase()
      : null;

  if (callerLineParam) {
    return <CallerTerminal lineId={callerLineParam} />;
  }

  return <LinkAiApp />;
}

function LinkAiApp() {
  const [workspaceView, setWorkspaceView] = useState<
    'companion' | 'whatsapp' | 'assistant'
  >('companion');
  const [status, setStatus] = useState<CallStatus>('idle');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isMicMuted, setIsMicMuted] = useState(false);
  const [isSpeakerOn, setIsSpeakerOn] = useState(true);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  const [profiles, setProfiles] = useState<UserProfile[]>(() => loadProfiles());
  const [activeProfileId, setActiveProfileId] = useState<string>(() =>
    getActiveProfileId()
  );
  const [settings, setSettings] = useState<AppSettings>(() =>
    loadSettings(getActiveProfileId())
  );
  const [history, setHistory] = useState<CallRecord[]>(() =>
    loadCallHistory(getActiveProfileId())
  );
  const [userMemories, setUserMemories] = useState<string[]>(() =>
    loadUserMemories(getActiveProfileId())
  );
  const [offlineKnowledge, setOfflineKnowledge] = useState<string[]>(() =>
    loadOfflineKnowledge(getActiveProfileId())
  );
  const [relationshipState, setRelationshipState] = useState<RelationshipState>(
    () => loadRelationshipState(getActiveProfileId())
  );
  const [offlinePack, setOfflinePack] = useState<OfflinePackState>(() =>
    offlineBrain.getPackState()
  );

  const [sheetOpen, setSheetOpen] = useState(false);
  const [sheetTab, setSheetTab] = useState<'settings' | 'history'>('settings');
  const [previewState, setPreviewState] = useState<
    'idle' | 'loading' | 'playing'
  >('idle');
  const [previewError, setPreviewError] = useState<string | null>(null);

  const { connectionMode, checkConnectivityNow, markOffline } =
    useConnectionMode();

  const assistant = useCallAssistant({
    noiseSuppression: settings.noiseSuppression,
    volume: settings.volume,
  });

  const audioEngine = useMemo(() => new VoiceAudioEngine(), []);
  const envAudio = useMemo(() => new EnvironmentAudioEngine(), []);
  const offlineSpeech = useMemo(() => new OfflineSpeechEngine(), []);

  const wsRef = useRef<WebSocket | null>(null);
  const offlineControllerRef = useRef<OfflineCallController | null>(null);
  const envSceneRef = useRef<EnvironmentSceneController | null>(null);
  const bankSceneActiveRef = useRef(false);
  const activeTransportRef = useRef<'none' | 'online' | 'offline'>('none');
  const isUpgradingToOnlineRef = useRef(false);

  const statusRef = useRef<CallStatus>('idle');
  const connectionModeRef = useRef<ConnectionMode>(connectionMode);
  const environmentIdRef = useRef(settings.environmentId);
  const voiceIdRef = useRef(settings.voiceId);
  const personaIdRef = useRef(settings.personaId);
  const isMicMutedRef = useRef(false);
  const isSpeakerOnRef = useRef(true);
  const callStartTimeRef = useRef<number | null>(null);
  const transcriptRef = useRef<TranscriptLine[]>([]);
  const resumptionHandleRef = useRef<string | null>(null);
  const userMemoriesRef = useRef<string[]>(userMemories);
  const offlineKnowledgeRef = useRef<string[]>(offlineKnowledge);
  const activeProfileIdRef = useRef<string>(activeProfileId);
  const relationshipRef = useRef<RelationshipState>(relationshipState);
  const activeProfile = useMemo(
    () => profiles.find((p) => p.id === activeProfileId) ?? profiles[0],
    [activeProfileId, profiles]
  );
  const activeProfileNameRef = useRef<string>(activeProfile?.name ?? 'My Profile');
  const isEndingRef = useRef(false);
  const userEndedRef = useRef(false);
  const fatalErrorRef = useRef(false);
  const reconnectAttemptRef = useRef(0);
  const reconnectTimerRef = useRef<number | null>(null);
  const upgradeTimerRef = useRef<number | null>(null);
  const previewAbortRef = useRef<AbortController | null>(null);
  const lastUserActivityAtRef = useRef<number>(Date.now());
  const silenceCheckTimerRef = useRef<number | null>(null);
  const silenceCheckedRef = useRef<boolean>(false);
  const pendingFarewellEndRef = useRef(false);
  const farewellTurnCompletedRef = useRef(false);
  const hasPlayedFarewellAudioRef = useRef(false);
  const farewellFallbackTimerRef = useRef<number | null>(null);
  const farewellDrainTimerRef = useRef<number | null>(null);
  const distantPerspectiveTimerRef = useRef<number | null>(null);
  const lastAmbientNoisyRef = useRef<boolean | null>(null);
  const lastAmbientSentAtRef = useRef<number>(0);
  const lastChatterNoteAtRef = useRef<number>(0);
  const userTurnBufferRef = useRef('');
  const endCallRef = useRef<(() => Promise<void>) | null>(null);

  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  useEffect(() => {
    connectionModeRef.current = connectionMode;
  }, [connectionMode]);

  useEffect(() => {
    isMicMutedRef.current = isMicMuted;
  }, [isMicMuted]);

  useEffect(() => {
    isSpeakerOnRef.current = isSpeakerOn;
  }, [isSpeakerOn]);

  useEffect(() => {
    userMemoriesRef.current = userMemories;
  }, [userMemories]);

  useEffect(() => {
    offlineKnowledgeRef.current = offlineKnowledge;
  }, [offlineKnowledge]);

  useEffect(() => {
    activeProfileIdRef.current = activeProfileId;
  }, [activeProfileId]);

  useEffect(() => {
    relationshipRef.current = relationshipState;
  }, [relationshipState]);

  useEffect(() => {
    activeProfileNameRef.current = activeProfile?.name ?? 'My Profile';
  }, [activeProfile]);

  useEffect(() => {
    audioEngine.setVolume(settings.volume);
    offlineSpeech.setVolume(settings.volume);
  }, [audioEngine, offlineSpeech, settings.volume]);

  useEffect(() => {
    envAudio.setVolume(settings.environmentVolume);
  }, [envAudio, settings.environmentVolume]);

  useEffect(() => {
    environmentIdRef.current = settings.environmentId;
    offlineSpeech.setEnvironment(settings.environmentId);
  }, [offlineSpeech, settings.environmentId]);

  useEffect(() => {
    voiceIdRef.current = settings.voiceId;
    personaIdRef.current = settings.personaId;
  }, [settings.personaId, settings.voiceId]);

  useEffect(() => {
    offlineSpeech.configureServerTts({
      audioEngine,
      getVoiceId: () => voiceIdRef.current,
      getPersonaId: () => personaIdRef.current,
      canUseServerTts: () => connectionModeRef.current === 'online',
    });
    return () => {
      offlineSpeech.configureServerTts(null);
    };
  }, [audioEngine, offlineSpeech]);

  useEffect(() => {
    envAudio.setVoiceSpeaking(status === 'talking');
  }, [envAudio, status]);

  useEffect(() => {
    envAudio.setOnChatterActivity((summary) => {
      const now = Date.now();
      const ws = wsRef.current;
      if (
        activeTransportRef.current !== 'online' ||
        bankSceneActiveRef.current ||
        !ws ||
        ws.readyState !== WebSocket.OPEN ||
        now - lastChatterNoteAtRef.current < 22_000
      ) {
        return;
      }
      lastChatterNoteAtRef.current = now;
      ws.send(
        JSON.stringify({
          type: 'context_note',
          text: `Overheard nearby in the background right now: ${summary}. Keep chatting naturally with the caller—only briefly mention or chuckle about it if it fits naturally or the caller mentions it.`,
        })
      );
    });
    return () => {
      envAudio.setOnChatterActivity(null);
    };
  }, [envAudio]);

  useEffect(() => {
    audioEngine.setSpeechActivityListener((rms) => {
      if (isMicMutedRef.current) return;
      if (rms >= 0.022) {
        lastUserActivityAtRef.current = Date.now();
        silenceCheckedRef.current = false;
      }
    });
    audioEngine.setAmbientNoiseListener(({ noisy, level }) => {
      offlineControllerRef.current?.setAmbientNoisy(noisy);
      const now = Date.now();
      const ws = wsRef.current;
      if (
        activeTransportRef.current === 'online' &&
        ws &&
        ws.readyState === WebSocket.OPEN &&
        !bankSceneActiveRef.current &&
        !isMicMutedRef.current &&
        (lastAmbientNoisyRef.current !== noisy ||
          now - lastAmbientSentAtRef.current >= 45_000) &&
        now - lastAmbientSentAtRef.current >= 12_000
      ) {
        lastAmbientNoisyRef.current = noisy;
        lastAmbientSentAtRef.current = now;
        ws.send(JSON.stringify({ type: 'ambient_noise', noisy, level }));
      }
    });
    return () => {
      audioEngine.setSpeechActivityListener(null);
      audioEngine.setAmbientNoiseListener(null);
    };
  }, [audioEngine]);

  useEffect(() => {
    if (silenceCheckTimerRef.current !== null) {
      window.clearTimeout(silenceCheckTimerRef.current);
      silenceCheckTimerRef.current = null;
    }

    const shouldArm =
      status === 'listening' &&
      !isMicMuted &&
      activeTransportRef.current === 'online';

    if (!shouldArm) {
      if (status === 'talking') {
        lastUserActivityAtRef.current = Date.now();
      }
      return;
    }

    if (silenceCheckedRef.current) return;

    // Wait a natural 5.5s–9.5s window inside the 5–10s range
    const targetWaitMs = 5500 + Math.floor(Math.random() * 4000);
    const schedule = (delayMs: number) => {
      silenceCheckTimerRef.current = window.setTimeout(() => {
        silenceCheckTimerRef.current = null;
        if (
          statusRef.current !== 'listening' ||
          isMicMutedRef.current ||
          activeTransportRef.current !== 'online' ||
          bankSceneActiveRef.current ||
          silenceCheckedRef.current
        ) {
          return;
        }
        const elapsedQuietMs = Date.now() - lastUserActivityAtRef.current;
        if (elapsedQuietMs < 5500) {
          schedule(5500 - elapsedQuietMs + 500);
          return;
        }
        const ws = wsRef.current;
        if (ws && ws.readyState === WebSocket.OPEN) {
          silenceCheckedRef.current = true;
          ws.send(JSON.stringify({ type: 'silence_check' }));
        }
      }, delayMs);
    };

    schedule(targetWaitMs);

    return () => {
      if (silenceCheckTimerRef.current !== null) {
        window.clearTimeout(silenceCheckTimerRef.current);
        silenceCheckTimerRef.current = null;
      }
    };
  }, [isMicMuted, status]);

  useEffect(() => {
    return offlineBrain.subscribePackState(setOfflinePack);
  }, []);

  useEffect(() => {
    const isActive =
      status === 'connecting' ||
      status === 'reconnecting' ||
      status === 'listening' ||
      status === 'talking';
    if (!isActive) return;

    if (callStartTimeRef.current === null && status !== 'connecting') {
      callStartTimeRef.current = Date.now();
    }

    const interval = window.setInterval(() => {
      if (callStartTimeRef.current !== null) {
        setElapsedSeconds(
          Math.floor((Date.now() - callStartTimeRef.current) / 1000)
        );
      }
    }, 500);

    return () => window.clearInterval(interval);
  }, [status]);

  useEffect(() => {
    const handleVisibilityChange = () => {
      if (
        document.visibilityState === 'visible' &&
        (statusRef.current === 'listening' || statusRef.current === 'talking')
      ) {
        void audioEngine.initPlaybackOnUserGesture();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [audioEngine]);

  const appendTranscript = useCallback(
    (speaker: 'user' | 'ai', chunk: string) => {
      const clean = stripMarkupForDisplay(chunk);
      if (!clean) return;

      const list = transcriptRef.current;
      const last = list[list.length - 1];
      if (
        last &&
        last.speaker === speaker &&
        Date.now() - last.timestamp < 8000
      ) {
        const separator =
          last.text.endsWith('-') || /^[.,!?;:]/.test(clean) ? '' : ' ';
        last.text = `${last.text}${separator}${clean}`;
        last.timestamp = Date.now();
      } else {
        const nextLine: TranscriptLine = {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          speaker,
          text: clean,
          timestamp: Date.now(),
        };
        list.push(nextLine);
      }
    },
    []
  );

  const buildResumeContext = useCallback((): string | undefined => {
    const recent = transcriptRef.current.slice(-6);
    if (recent.length === 0) return undefined;
    return recent
      .map((line) => `${line.speaker === 'ai' ? 'Elizabeth' : 'Caller'}: ${line.text}`)
      .join(' | ');
  }, []);

  const buildMemoryContext = useCallback((): string | undefined => {
    const recentCalls = history
      .filter((c) => c.transcript && c.transcript.length > 0)
      .slice(0, 3);
    if (recentCalls.length === 0) return undefined;

    const snippets = recentCalls.map((call) => {
      const dateStr = new Date(call.startedAt).toLocaleDateString([], {
        month: 'short',
        day: 'numeric',
      });
      const turns = call.transcript
        .slice(-4)
        .map((t) => `${t.speaker === 'ai' ? 'Elizabeth' : 'Caller'}: ${t.text}`)
        .join(' / ');
      return `[${dateStr}] ${turns}`;
    });

    return snippets.join(' || ').slice(0, 1400);
  }, [history]);

  const extractPersonalMemories = useCallback(
    (transcriptLines: TranscriptLine[], targetProfileId: string) => {
      if (transcriptLines.length === 0) return;
      if (connectionModeRef.current === 'offline') return;

      const baseMemories = loadUserMemories(targetProfileId);
      void fetch(apiUrl('/api/memory/extract'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          transcript: transcriptLines.map((t) => ({
            speaker: t.speaker,
            text: t.text,
          })),
          existingMemories: baseMemories,
        }),
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (data?.memories && Array.isArray(data.memories)) {
            saveUserMemories(data.memories, targetProfileId);
            if (activeProfileIdRef.current === targetProfileId) {
              setUserMemories(data.memories);
            }
          }
        })
        .catch(() => {});
    },
    []
  );

  const finalizeCallRecord = useCallback(
    (finalStatus: CallStatus) => {
      const startedAt = callStartTimeRef.current;
      const capturedTranscript = [...transcriptRef.current];
      const profileId = activeProfileIdRef.current;

      if (startedAt !== null) {
        const endedAt = Date.now();
        const durationSec = Math.max(
          1,
          Math.round((endedAt - startedAt) / 1000)
        );
        const record: CallRecord = {
          id: `${startedAt}-${Math.random().toString(36).slice(2, 7)}`,
          startedAt,
          endedAt,
          durationSec,
          voiceId: settings.voiceId,
          personaId: settings.personaId,
          personaLabel: SINGLE_FEMALE_VOICE.name,
          transcript: capturedTranscript,
        };

        setHistory((prev) => {
          const updated = [record, ...prev].slice(0, 50);
          saveCallHistory(updated, profileId);
          return updated;
        });

        const nextRel = finalizeCallRelationship(
          relationshipRef.current,
          capturedTranscript
        );
        relationshipRef.current = nextRel;
        setRelationshipState(nextRel);
        saveRelationshipState(nextRel, profileId);

        extractPersonalMemories(capturedTranscript, profileId);
      }

      callStartTimeRef.current = null;
      transcriptRef.current = [];
      resumptionHandleRef.current = null;
      setStatus(finalStatus);
    },
    [extractPersonalMemories, settings.personaId, settings.voiceId]
  );

  const clearReconnectTimer = useCallback(() => {
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (upgradeTimerRef.current !== null) {
      window.clearTimeout(upgradeTimerRef.current);
      upgradeTimerRef.current = null;
    }
  }, []);

  const clearFarewellTimers = useCallback(() => {
    pendingFarewellEndRef.current = false;
    farewellTurnCompletedRef.current = false;
    hasPlayedFarewellAudioRef.current = false;
    userTurnBufferRef.current = '';
    if (farewellFallbackTimerRef.current !== null) {
      window.clearTimeout(farewellFallbackTimerRef.current);
      farewellFallbackTimerRef.current = null;
    }
    if (farewellDrainTimerRef.current !== null) {
      window.clearTimeout(farewellDrainTimerRef.current);
      farewellDrainTimerRef.current = null;
    }
  }, []);

  const armFarewellAutoEnd = useCallback(() => {
    if (userEndedRef.current || isEndingRef.current) return;
    if (silenceCheckTimerRef.current !== null) {
      window.clearTimeout(silenceCheckTimerRef.current);
      silenceCheckTimerRef.current = null;
    }
    silenceCheckedRef.current = true;

    if (!pendingFarewellEndRef.current) {
      pendingFarewellEndRef.current = true;
      farewellTurnCompletedRef.current = false;
      hasPlayedFarewellAudioRef.current = false;
    }

    if (farewellFallbackTimerRef.current !== null) {
      window.clearTimeout(farewellFallbackTimerRef.current);
    }
    farewellFallbackTimerRef.current = window.setTimeout(() => {
      farewellFallbackTimerRef.current = null;
      if (pendingFarewellEndRef.current && !userEndedRef.current && !isEndingRef.current) {
        void endCallRef.current?.();
      }
    }, 9000);
  }, []);

  const scheduleEndAfterPlaybackDrain = useCallback((delayMs: number) => {
    if (!pendingFarewellEndRef.current) return;
    if (farewellDrainTimerRef.current !== null) {
      window.clearTimeout(farewellDrainTimerRef.current);
    }
    farewellDrainTimerRef.current = window.setTimeout(() => {
      farewellDrainTimerRef.current = null;
      if (
        pendingFarewellEndRef.current &&
        !audioEngine.hasPendingPlayback() &&
        !userEndedRef.current &&
        !isEndingRef.current
      ) {
        void endCallRef.current?.();
      }
    }, delayMs);
  }, [audioEngine]);

  const teardownSocketOnly = useCallback(() => {
    const ws = wsRef.current;
    wsRef.current = null;
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      try {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'end' }));
        }
        ws.close();
      } catch {
        // ignore
      }
    }
  }, []);

  const stopOfflineController = useCallback(() => {
    if (offlineControllerRef.current) {
      offlineControllerRef.current.stop();
      offlineControllerRef.current = null;
    }
  }, []);

  const stopPreview = useCallback(() => {
    if (previewAbortRef.current) {
      previewAbortRef.current.abort();
      previewAbortRef.current = null;
    }
    const callRunning =
      statusRef.current === 'connecting' ||
      statusRef.current === 'reconnecting' ||
      statusRef.current === 'listening' ||
      statusRef.current === 'talking';
    if (!callRunning) {
      audioEngine.setOnPlaybackChange(null);
      audioEngine.interruptPlayback();
      audioEngine.setOfflineSpeechActive(false);
      offlineSpeech.setOnSpeakingChange(null);
      offlineSpeech.stop();
    }
    setPreviewState('idle');
    setPreviewError(null);
  }, [audioEngine, offlineSpeech]);

  const teardownResources = useCallback(async () => {
    stopPreview();
    clearReconnectTimer();
    clearFarewellTimers();
    if (distantPerspectiveTimerRef.current !== null) {
      window.clearTimeout(distantPerspectiveTimerRef.current);
      distantPerspectiveTimerRef.current = null;
    }
    lastAmbientNoisyRef.current = null;
    lastAmbientSentAtRef.current = 0;
    audioEngine.setSpatialPerspective('phone');
    isUpgradingToOnlineRef.current = false;
    activeTransportRef.current = 'none';
    envSceneRef.current?.stopCall();
    bankSceneActiveRef.current = false;
    teardownSocketOnly();
    stopOfflineController();
    offlineSpeech.stop();
    await envAudio.dispose();
    await audioEngine.dispose();
  }, [
    audioEngine,
    clearFarewellTimers,
    clearReconnectTimer,
    envAudio,
    offlineSpeech,
    stopOfflineController,
    stopPreview,
    teardownSocketOnly,
  ]);

  const endCall = useCallback(async () => {
    if (isEndingRef.current) return;
    isEndingRef.current = true;
    userEndedRef.current = true;
    await teardownResources();
    finalizeCallRecord('ended');
    isEndingRef.current = false;
  }, [finalizeCallRecord, teardownResources]);

  useEffect(() => {
    endCallRef.current = endCall;
  }, [endCall]);

  const bindOnlinePlaybackEvents = useCallback(() => {
    audioEngine.setOnPlaybackChange((playing) => {
      if (userEndedRef.current || isEndingRef.current) return;
      if (activeTransportRef.current !== 'online') return;
      if (bankSceneActiveRef.current) return;
      if (playing && pendingFarewellEndRef.current) {
        hasPlayedFarewellAudioRef.current = true;
        if (farewellDrainTimerRef.current !== null) {
          window.clearTimeout(farewellDrainTimerRef.current);
          farewellDrainTimerRef.current = null;
        }
      }
      if (
        statusRef.current === 'listening' ||
        statusRef.current === 'talking'
      ) {
        setStatus(playing ? 'talking' : 'listening');
      }
      if (
        !playing &&
        pendingFarewellEndRef.current &&
        farewellTurnCompletedRef.current &&
        !audioEngine.hasPendingPlayback()
      ) {
        scheduleEndAfterPlaybackDrain(450);
      }
    });
  }, [audioEngine, scheduleEndAfterPlaybackDrain]);

  const switchToOfflineMode = useCallback(
    (isResumingFromOnline: boolean) => {
      if (userEndedRef.current || isEndingRef.current || fatalErrorRef.current) {
        return;
      }

      clearReconnectTimer();
      isUpgradingToOnlineRef.current = false;
      teardownSocketOnly();
      audioEngine.interruptPlayback();
      audioEngine.setOnPlaybackChange(null);

      activeTransportRef.current = 'offline';
      markOffline();

      if (callStartTimeRef.current === null) {
        callStartTimeRef.current = Date.now();
      }

      if (!offlineControllerRef.current) {
        const controller = new OfflineCallController(audioEngine, offlineSpeech, {
          getTranscript: () => transcriptRef.current,
          getUserMemories: () => userMemoriesRef.current,
          getOfflineKnowledge: () => offlineKnowledgeRef.current,
          getEnvironmentId: () => environmentIdRef.current,
          getRelationshipState: () => relationshipRef.current,
          getCallerName: () => activeProfileNameRef.current,
          onUpdateRelationshipState: (nextRel) => {
            relationshipRef.current = nextRel;
            setRelationshipState(nextRel);
            saveRelationshipState(nextRel, activeProfileIdRef.current);
          },
          onSaveMemoryAndKnowledge: (memories, knowledge) => {
            const profileId = activeProfileIdRef.current;
            setUserMemories(memories);
            saveUserMemories(memories, profileId);
            setOfflineKnowledge(knowledge);
            saveOfflineKnowledge(knowledge, profileId);
          },
          onAppendTranscript: appendTranscript,
          onStatusChange: (nextStatus) => {
            if (
              userEndedRef.current ||
              isEndingRef.current ||
              activeTransportRef.current !== 'offline'
            ) {
              return;
            }
            setStatus(nextStatus);
          },
          onRequestEndCall: () => {
            void endCall();
          },
          isConnectionOnline: () => connectionModeRef.current === 'online',
        });
        offlineControllerRef.current = controller;
        controller.setMuted(isMicMutedRef.current);
        controller.start(settings.autoGreet, isResumingFromOnline);
      }

      setErrorMessage(null);
      setStatus('listening');
    },
    [
      appendTranscript,
      audioEngine,
      clearReconnectTimer,
      endCall,
      markOffline,
      offlineSpeech,
      settings.autoGreet,
      teardownSocketOnly,
    ]
  );

  const openWebSocketSession = useCallback(
    (isReconnect: boolean, isBackgroundUpgrade = false) => {
      if (userEndedRef.current || fatalErrorRef.current) return;

      teardownSocketOnly();

      const ws = new WebSocket(buildWsUrl('/live'));
      wsRef.current = ws;

      ws.onopen = () => {
        if (userEndedRef.current) {
          ws.close();
          return;
        }
        ws.send(
          JSON.stringify({
            type: 'start',
            voiceName: settings.voiceId,
            personaId: settings.personaId,
            environmentId: environmentIdRef.current,
            autoGreet: !isReconnect && !isBackgroundUpgrade && settings.autoGreet,
            userName: activeProfileNameRef.current,
            relationshipState: relationshipRef.current,
            userMemories: userMemoriesRef.current,
            memoryContext: !isReconnect ? buildMemoryContext() : undefined,
            resumeContext:
              isReconnect || isBackgroundUpgrade
                ? buildResumeContext()
                : undefined,
            resumptionHandle:
              isReconnect && !isBackgroundUpgrade
                ? resumptionHandleRef.current ?? undefined
                : undefined,
          })
        );
      };

      ws.onmessage = (event) => {
        let msg: {
          type: string;
          data?: string;
          text?: string;
          handle?: string;
          message?: string;
          fatal?: boolean;
          mode?: 'phone' | 'counter' | 'distant';
          durationMs?: number;
          triggerMode?: 'ambient' | 'introduce';
          requestedRole?: RequestedCharacterRole;
        };
        try {
          msg = JSON.parse(event.data);
        } catch {
          return;
        }

        if (msg.type === 'ready') {
          reconnectAttemptRef.current = 0;
          isUpgradingToOnlineRef.current = false;

          if (activeTransportRef.current === 'offline') {
            stopOfflineController();
          }
          activeTransportRef.current = 'online';
          bindOnlinePlaybackEvents();

          if (callStartTimeRef.current === null) {
            callStartTimeRef.current = Date.now();
          }
          setErrorMessage(null);
          setStatus(
            audioEngine.hasPendingPlayback() ? 'talking' : 'listening'
          );
          return;
        }

        if (msg.type === 'resumption_handle' && msg.handle) {
          resumptionHandleRef.current = msg.handle;
          return;
        }

        if (msg.type === 'audio' && msg.data) {
          if (activeTransportRef.current === 'online') {
            audioEngine.enqueueOutputAudio(msg.data);
          }
          return;
        }

        if (msg.type === 'interrupted') {
          if (activeTransportRef.current === 'online') {
            audioEngine.interruptPlayback();
            if (pendingFarewellEndRef.current) {
              clearFarewellTimers();
            } else {
              userTurnBufferRef.current = '';
            }
            if (
              statusRef.current !== 'ended' &&
              statusRef.current !== 'idle' &&
              statusRef.current !== 'reconnecting'
            ) {
              setStatus('listening');
            }
          }
          return;
        }

        if (msg.type === 'turn_complete') {
          if (activeTransportRef.current === 'online') {
            audioEngine.flushTurnPlayback();
            lastUserActivityAtRef.current = Date.now();
            const spokenTurn = userTurnBufferRef.current.trim();
            userTurnBufferRef.current = '';
            if (spokenTurn.length >= 2 && !bankSceneActiveRef.current) {
              const nextRel = evaluateTurnRelationshipDelta(
                spokenTurn,
                relationshipRef.current
              );
              relationshipRef.current = nextRel;
              setRelationshipState(nextRel);
              saveRelationshipState(nextRel, activeProfileIdRef.current);
            }
            if (pendingFarewellEndRef.current) {
              farewellTurnCompletedRef.current = true;
              if (!audioEngine.hasPendingPlayback()) {
                scheduleEndAfterPlaybackDrain(
                  hasPlayedFarewellAudioRef.current ? 450 : 1400
                );
              }
            }
          }
          return;
        }

        if (msg.type === 'farewell_detected') {
          if (
            activeTransportRef.current === 'online' &&
            !bankSceneActiveRef.current
          ) {
            armFarewellAutoEnd();
          }
          return;
        }

        if (msg.type === 'input_transcript' && msg.text) {
          lastUserActivityAtRef.current = Date.now();
          silenceCheckedRef.current = false;
          appendTranscript('user', msg.text);
          userTurnBufferRef.current = `${userTurnBufferRef.current} ${msg.text}`.trim();
          if (
            activeTransportRef.current === 'online' &&
            !bankSceneActiveRef.current &&
            isUserGoodbyeIntent(userTurnBufferRef.current)
          ) {
            armFarewellAutoEnd();
          }
          return;
        }

        if (msg.type === 'output_transcript' && msg.text) {
          appendTranscript('ai', msg.text);
          return;
        }

        if (msg.type === 'spatial_perspective' && msg.mode) {
          if (activeTransportRef.current === 'online' && !bankSceneActiveRef.current) {
            audioEngine.setSpatialPerspective(msg.mode);
            if (distantPerspectiveTimerRef.current !== null) {
              window.clearTimeout(distantPerspectiveTimerRef.current);
              distantPerspectiveTimerRef.current = null;
            }
            if (msg.mode !== 'phone') {
              const duration = Math.min(6000, Math.max(1200, msg.durationMs ?? 3600));
              distantPerspectiveTimerRef.current = window.setTimeout(() => {
                distantPerspectiveTimerRef.current = null;
                if (!bankSceneActiveRef.current) {
                  audioEngine.setSpatialPerspective('phone');
                }
              }, duration);
            }
          }
          return;
        }

        if (msg.type === 'trigger_env_scene') {
          if (
            activeTransportRef.current === 'online' &&
            !bankSceneActiveRef.current &&
            envSceneRef.current
          ) {
            const delayMs = audioEngine.hasPendingPlayback() ? 1400 : 200;
            window.setTimeout(() => {
              if (
                activeTransportRef.current === 'online' &&
                !bankSceneActiveRef.current &&
                !userEndedRef.current &&
                !isEndingRef.current
              ) {
                envSceneRef.current?.triggerIntroduction(
                  msg.requestedRole ?? 'auto'
                );
              }
            }, delayMs);
          }
          return;
        }

        if (msg.type === 'error') {
          if (msg.fatal) {
            fatalErrorRef.current = true;
            setErrorMessage(
              msg.message ||
                'Voice call failed. Check your connection or API key.'
            );
            void teardownResources().then(() => {
              finalizeCallRecord('error');
            });
          } else if (activeTransportRef.current === 'online') {
            void checkConnectivityNow().then((mode) => {
              if (mode === 'offline' && !userEndedRef.current) {
                switchToOfflineMode(true);
              }
            });
          }
        }
      };

      ws.onerror = () => {
        // Handled cleanly in onclose
      };

      ws.onclose = (closeEvent) => {
        if (wsRef.current === ws) {
          wsRef.current = null;
        }
        if (userEndedRef.current || fatalErrorRef.current || isEndingRef.current) {
          return;
        }

        // If this was a background offline->online upgrade attempt that failed, keep offline running seamlessly
        if (isBackgroundUpgrade && activeTransportRef.current === 'offline') {
          isUpgradingToOnlineRef.current = false;
          return;
        }

        const isFatalCode = closeEvent.code === 4001;
        if (isFatalCode) {
          fatalErrorRef.current = true;
          void teardownResources().then(() => {
            finalizeCallRecord('error');
          });
          return;
        }

        void checkConnectivityNow().then((reachableMode) => {
          if (userEndedRef.current || isEndingRef.current) return;

          if (reachableMode === 'offline') {
            switchToOfflineMode(true);
            return;
          }

          if (reconnectAttemptRef.current < MAX_RECONNECT_ATTEMPTS) {
            const delay =
              RECONNECT_DELAYS_MS[reconnectAttemptRef.current] ?? 900;
            reconnectAttemptRef.current += 1;
            setStatus('reconnecting');
            clearReconnectTimer();
            reconnectTimerRef.current = window.setTimeout(() => {
              openWebSocketSession(true);
            }, delay);
          } else {
            // Fall back seamlessly to offline mode instead of dropping the active call
            switchToOfflineMode(true);
          }
        });
      };
    },
    [
      appendTranscript,
      armFarewellAutoEnd,
      audioEngine,
      bindOnlinePlaybackEvents,
      buildMemoryContext,
      buildResumeContext,
      checkConnectivityNow,
      clearFarewellTimers,
      clearReconnectTimer,
      finalizeCallRecord,
      scheduleEndAfterPlaybackDrain,
      settings.autoGreet,
      settings.personaId,
      settings.voiceId,
      stopOfflineController,
      switchToOfflineMode,
      teardownResources,
      teardownSocketOnly,
    ]
  );

  // Automatic mid-call switching when internet availability changes
  useEffect(() => {
    const isCallRunning =
      status === 'connecting' ||
      status === 'reconnecting' ||
      status === 'listening' ||
      status === 'talking';
    if (!isCallRunning || userEndedRef.current || isEndingRef.current) return;

    if (
      connectionMode === 'offline' &&
      activeTransportRef.current === 'online'
    ) {
      switchToOfflineMode(true);
      return;
    }

    if (
      connectionMode === 'online' &&
      activeTransportRef.current === 'offline' &&
      !isUpgradingToOnlineRef.current
    ) {
      const attemptUpgrade = () => {
        if (
          userEndedRef.current ||
          isEndingRef.current ||
          connectionModeRef.current !== 'online' ||
          activeTransportRef.current !== 'offline'
        ) {
          isUpgradingToOnlineRef.current = false;
          return;
        }

        if (offlineControllerRef.current?.isBusySpeakingOrThinking()) {
          upgradeTimerRef.current = window.setTimeout(attemptUpgrade, 500);
          return;
        }

        isUpgradingToOnlineRef.current = true;
        openWebSocketSession(true, true);
      };

      attemptUpgrade();
    }
  }, [connectionMode, openWebSocketSession, status, switchToOfflineMode]);

  const startCall = useCallback(async () => {
    if (
      statusRef.current === 'connecting' ||
      statusRef.current === 'reconnecting' ||
      statusRef.current === 'listening' ||
      statusRef.current === 'talking'
    ) {
      return;
    }

    stopPreview();
    isEndingRef.current = false;
    userEndedRef.current = false;
    fatalErrorRef.current = false;
    isUpgradingToOnlineRef.current = false;
    reconnectAttemptRef.current = 0;
    resumptionHandleRef.current = null;
    if (distantPerspectiveTimerRef.current !== null) {
      window.clearTimeout(distantPerspectiveTimerRef.current);
      distantPerspectiveTimerRef.current = null;
    }
    lastAmbientNoisyRef.current = null;
    lastAmbientSentAtRef.current = 0;
    audioEngine.setSpatialPerspective('phone');
    clearReconnectTimer();
    clearFarewellTimers();

    setErrorMessage(null);
    setElapsedSeconds(0);
    transcriptRef.current = [];
    callStartTimeRef.current = null;
    setStatus('connecting');

    try {
      await audioEngine.initPlaybackOnUserGesture();
      await envAudio.initOnUserGesture();
      audioEngine.setVolume(settings.volume);
      offlineSpeech.setVolume(settings.volume);
      envAudio.setVolume(settings.environmentVolume);
      offlineSpeech.setEnvironment(settings.environmentId);
      audioEngine.setSpeakerEnabled(isSpeakerOnRef.current);
      offlineSpeech.setSpeakerEnabled(isSpeakerOnRef.current);
      envAudio.setSpeakerEnabled(isSpeakerOnRef.current);
      audioEngine.setMicMuted(isMicMutedRef.current);
      void fetch(apiUrl('/api/environment-chatter/warmup'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ environmentId: settings.environmentId }),
      }).catch(() => {});
      void envAudio.startEnvironment(settings.environmentId);

      await audioEngine.startMicrophone(
        settings.noiseSuppression,
        (base64Pcm16k) => {
          const activeWs = wsRef.current;
          if (
            activeTransportRef.current === 'online' &&
            activeWs &&
            activeWs.readyState === WebSocket.OPEN &&
            !isMicMutedRef.current &&
            !bankSceneActiveRef.current
          ) {
            activeWs.send(JSON.stringify({ type: 'audio', data: base64Pcm16k }));
          }
        }
      );

      if (!envSceneRef.current) {
        envSceneRef.current = new EnvironmentSceneController(audioEngine, envAudio, {
          getVoiceId: () => voiceIdRef.current,
          getEnvironmentId: () => environmentIdRef.current,
          getCallerName: () => activeProfileNameRef.current,
          isCallActive: () =>
            !userEndedRef.current &&
            !isEndingRef.current &&
            (statusRef.current === 'listening' ||
              statusRef.current === 'talking'),
          isReadyToInterrupt: () =>
            activeTransportRef.current === 'online' &&
            statusRef.current === 'listening' &&
            !audioEngine.hasPendingPlayback() &&
            Date.now() - lastUserActivityAtRef.current >= 1800,
          isConnectionOnline: () =>
            connectionModeRef.current === 'online' &&
            activeTransportRef.current === 'online',
          onSceneStateChange: (active) => {
            bankSceneActiveRef.current = active;
            if (!active) {
              lastUserActivityAtRef.current = Date.now();
              silenceCheckedRef.current = false;
            }
          },
          onAppendTranscript: appendTranscript,
          onStatusChange: (nextStatus) => {
            if (!userEndedRef.current && !isEndingRef.current) {
              setStatus(nextStatus);
            }
          },
          onSendContextNote: (text) => {
            const activeWs = wsRef.current;
            if (activeWs && activeWs.readyState === WebSocket.OPEN) {
              activeWs.send(JSON.stringify({ type: 'context_note', text }));
            }
          },
        });
      }
      envSceneRef.current.startCall();

      const currentMode = await checkConnectivityNow();
      if (userEndedRef.current) return;

      if (currentMode === 'online') {
        activeTransportRef.current = 'online';
        bindOnlinePlaybackEvents();
        openWebSocketSession(false);
      } else {
        switchToOfflineMode(false);
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Unable to access microphone.';
      setErrorMessage(msg);
      await teardownResources();
      setStatus('error');
    }
  }, [
    audioEngine,
    bindOnlinePlaybackEvents,
    checkConnectivityNow,
    clearFarewellTimers,
    clearReconnectTimer,
    envAudio,
    offlineSpeech,
    openWebSocketSession,
    settings.environmentId,
    settings.environmentVolume,
    settings.noiseSuppression,
    settings.volume,
    stopPreview,
    switchToOfflineMode,
    teardownResources,
  ]);

  useEffect(() => {
    return () => {
      userEndedRef.current = true;
      void teardownResources();
    };
  }, [teardownResources]);

  const handleToggleMute = useCallback(() => {
    setIsMicMuted((prev) => {
      const next = !prev;
      audioEngine.setMicMuted(next);
      offlineControllerRef.current?.setMuted(next);
      return next;
    });
  }, [audioEngine]);

  const handleToggleSpeaker = useCallback(() => {
    setIsSpeakerOn((prev) => {
      const next = !prev;
      audioEngine.setSpeakerEnabled(next);
      offlineSpeech.setSpeakerEnabled(next);
      envAudio.setSpeakerEnabled(next);
      return next;
    });
  }, [audioEngine, envAudio, offlineSpeech]);

  const handleUpdateSettings = useCallback(
    (next: AppSettings) => {
      if (
        next.voiceId !== settings.voiceId ||
        next.personaId !== settings.personaId
      ) {
        stopPreview();
      }
      audioEngine.setVolume(next.volume);
      offlineSpeech.setVolume(next.volume);
      envAudio.setVolume(next.environmentVolume);
      offlineSpeech.setEnvironment(next.environmentId);

      const envChanged = next.environmentId !== settings.environmentId;
      const envVolChanged =
        next.environmentVolume !== settings.environmentVolume;

      if (envChanged || envVolChanged) {
        envAudio.setSpeakerEnabled(isSpeakerOnRef.current);
        if (envChanged) {
          void fetch(apiUrl('/api/environment-chatter/warmup'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ environmentId: next.environmentId }),
          }).catch(() => {});
        }
        void envAudio.startEnvironment(next.environmentId);
      }

      if (
        envChanged &&
        activeTransportRef.current === 'online' &&
        wsRef.current?.readyState === WebSocket.OPEN
      ) {
        wsRef.current.send(
          JSON.stringify({
            type: 'environment',
            environmentId: next.environmentId,
          })
        );
        envSceneRef.current?.onEnvironmentChanged(next.environmentId);
      }

      setSettings(next);
      saveSettings(next, activeProfileIdRef.current);
    },
    [
      audioEngine,
      envAudio,
      offlineSpeech,
      settings.environmentId,
      settings.environmentVolume,
      settings.personaId,
      settings.voiceId,
      stopPreview,
    ]
  );

  const playOfflinePreview = useCallback(async () => {
    audioEngine.setOfflineSpeechActive(true);
    offlineSpeech.setOnSpeakingChange((speaking) => {
      audioEngine.setOfflineSpeechActive(speaking);
      if (!speaking) {
        setPreviewState('idle');
      }
    });
    setPreviewState('playing');
    await offlineSpeech.speak("Hey, I'm Elizabeth Wilson. Really good to talk to you.");
  }, [audioEngine, offlineSpeech]);

  const handlePreviewVoice = useCallback(async () => {
    const callRunning =
      statusRef.current === 'connecting' ||
      statusRef.current === 'reconnecting' ||
      statusRef.current === 'listening' ||
      statusRef.current === 'talking';
    if (callRunning) return;

    stopPreview();
    setPreviewError(null);
    setPreviewState('loading');

    const controller = new AbortController();
    previewAbortRef.current = controller;

    try {
      await audioEngine.initPlaybackOnUserGesture();
      audioEngine.setVolume(settings.volume);
      offlineSpeech.setVolume(settings.volume);
      if (!isSpeakerOnRef.current) {
        setIsSpeakerOn(true);
      }
      audioEngine.setSpeakerEnabled(true);
      offlineSpeech.setSpeakerEnabled(true);

      if (connectionModeRef.current === 'offline') {
        await playOfflinePreview();
        return;
      }

      const response = await fetch(apiUrl('/api/voice/preview'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          voiceName: settings.voiceId,
          personaId: settings.personaId,
          environmentId: settings.environmentId,
        }),
        signal: controller.signal,
      });

      const payload = (await response.json()) as {
        audio?: string;
        error?: string;
      };

      if (!response.ok || !payload.audio) {
        throw new Error(payload.error || 'Voice preview unavailable right now.');
      }

      if (controller.signal.aborted) return;

      audioEngine.setOnPlaybackChange((playing) => {
        if (!playing) {
          setPreviewState('idle');
        }
      });

      setPreviewState('playing');
      audioEngine.enqueueOutputAudio(payload.audio);
      audioEngine.flushTurnPlayback();
    } catch (err) {
      if (controller.signal.aborted) return;
      if (connectionModeRef.current === 'offline') {
        await playOfflinePreview();
        return;
      }
      setPreviewState('idle');
      setPreviewError(
        err instanceof Error ? err.message : 'Unable to preview voice.'
      );
    } finally {
      if (previewAbortRef.current === controller) {
        previewAbortRef.current = null;
      }
    }
  }, [
    audioEngine,
    offlineSpeech,
    playOfflinePreview,
    settings.environmentId,
    settings.personaId,
    settings.voiceId,
    settings.volume,
    stopPreview,
  ]);

  const handlePrepareOfflinePack = useCallback(() => {
    void offlineBrain.prepareOfflinePack();
  }, []);

  const handleDeleteCall = useCallback((id: string) => {
    setHistory((prev) => {
      const updated = prev.filter((item) => item.id !== id);
      saveCallHistory(updated, activeProfileIdRef.current);
      return updated;
    });
  }, []);

  const handleClearHistory = useCallback(() => {
    setHistory([]);
    saveCallHistory([], activeProfileIdRef.current);
  }, []);

  const applyActiveProfileData = useCallback(
    (nextProfileId: string) => {
      persistActiveProfileId(nextProfileId);
      setActiveProfileId(nextProfileId);
      const nextSettings = loadSettings(nextProfileId);
      setSettings(nextSettings);
      audioEngine.setVolume(nextSettings.volume);
      offlineSpeech.setVolume(nextSettings.volume);
      envAudio.setVolume(nextSettings.environmentVolume);
      offlineSpeech.setEnvironment(nextSettings.environmentId);
      setHistory(loadCallHistory(nextProfileId));
      setUserMemories(loadUserMemories(nextProfileId));
      setOfflineKnowledge(loadOfflineKnowledge(nextProfileId));
      setRelationshipState(loadRelationshipState(nextProfileId));
    },
    [audioEngine, envAudio, offlineSpeech]
  );

  const handleSelectProfile = useCallback(
    (profileId: string) => {
      if (
        statusRef.current === 'connecting' ||
        statusRef.current === 'reconnecting' ||
        statusRef.current === 'listening' ||
        statusRef.current === 'talking'
      ) {
        return;
      }
      applyActiveProfileData(profileId);
    },
    [applyActiveProfileData]
  );

  const handleCreateProfile = useCallback(
    (name: string) => {
      if (
        statusRef.current === 'connecting' ||
        statusRef.current === 'reconnecting' ||
        statusRef.current === 'listening' ||
        statusRef.current === 'talking'
      ) {
        return;
      }
      const { profiles: nextList, created } = createUserProfile(name);
      setProfiles(nextList);
      applyActiveProfileData(created.id);
    },
    [applyActiveProfileData]
  );

  const handleDeleteProfile = useCallback(
    (profileId: string) => {
      const { profiles: nextList, nextActiveId } = deleteUserProfile(profileId);
      setProfiles(nextList);
      if (nextActiveId !== activeProfileIdRef.current) {
        applyActiveProfileData(nextActiveId);
      }
    },
    [applyActiveProfileData]
  );

  const handleSetProfilePin = useCallback(
    async (profileId: string, pin: string | null) => {
      const updated = await setProfilePin(profileId, pin);
      setProfiles(updated);
    },
    []
  );

  const openSheet = useCallback((tab: 'settings' | 'history') => {
    setSheetTab(tab);
    setSheetOpen(true);
  }, []);

  const isCallActive =
    status === 'connecting' ||
    status === 'reconnecting' ||
    status === 'listening' ||
    status === 'talking';

  const statusLabel = useMemo(() => {
    switch (status) {
      case 'connecting':
        return 'Connecting...';
      case 'reconnecting':
        return 'Reconnecting...';
      case 'talking':
        return 'Talking...';
      case 'listening':
        return isMicMuted ? 'Muted' : 'Listening...';
      case 'ended':
        return 'Call ended';
      case 'error':
        return 'Call unavailable';
      default:
        return 'Ready to talk';
    }
  }, [status, isMicMuted]);

  const isMainCallActive =
    isCallActive ||
    assistant.activeCall?.mode === 'ai_handling' ||
    assistant.activeCall?.mode === 'user_live';

  const whatsappAssistant = useWhatsAppCallAssistant({
    settings,
    connectionMode,
    activeProfileName: activeProfile?.name ?? 'My Profile',
    userMemories,
    relationshipState,
    isMainCallActive,
  });

  const handleAssistantAnswerAi = useCallback(async () => {
    if (isCallActive) {
      await endCall();
    }
    await assistant.authorizeAI();
  }, [assistant, endCall, isCallActive]);

  const handleAssistantTakeOver = useCallback(async () => {
    if (isCallActive) {
      await endCall();
    }
    await assistant.takeOverCall();
  }, [assistant, endCall, isCallActive]);

  return (
    <div className="relative flex h-[100dvh] w-full flex-col justify-between overflow-hidden bg-[#050408] text-white">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_42%,rgba(124,58,237,0.16),rgba(5,4,8,0)_62%)]"
      />

      <header className="relative z-10 mx-auto flex w-full max-w-2xl shrink-0 items-center justify-between px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-1 sm:px-6 sm:pt-5">
        <button
          type="button"
          onClick={() => openSheet('history')}
          aria-label="Call history"
          className="flex h-11 w-11 items-center justify-center rounded-xl bg-white/[0.07] text-white/85 transition-colors hover:bg-white/[0.12] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-400"
        >
          <History className="h-5 w-5" />
        </button>

        <LinkAiLogo />

        <button
          type="button"
          onClick={() => openSheet('settings')}
          aria-label="Settings"
          className="flex h-11 w-11 items-center justify-center rounded-xl bg-white/[0.07] text-white/85 transition-colors hover:bg-white/[0.12] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-400"
        >
          <SlidersHorizontal className="h-5 w-5" />
        </button>
      </header>

      <div className="relative z-10 mx-auto flex w-full max-w-sm shrink-0 items-center justify-center px-4 pt-1 pb-1">
        <div
          role="tablist"
          aria-label="LINK-AI mode"
          className="grid w-full grid-cols-3 gap-1 rounded-xl border border-white/[0.08] bg-white/[0.04] p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={workspaceView === 'companion'}
            onClick={() => setWorkspaceView('companion')}
            className={`flex h-9 items-center justify-center gap-1.5 rounded-lg text-xs font-medium transition-colors ${
              workspaceView === 'companion'
                ? 'bg-[#8B5CF6] text-white shadow-sm'
                : 'text-white/65 hover:text-white'
            }`}
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>Talk to Liz</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={workspaceView === 'whatsapp'}
            onClick={() => setWorkspaceView('whatsapp')}
            className={`flex h-9 items-center justify-center gap-1.5 rounded-lg text-xs font-medium transition-colors ${
              workspaceView === 'whatsapp'
                ? 'bg-[#8B5CF6] text-white shadow-sm'
                : 'text-white/65 hover:text-white'
            }`}
          >
            <PhoneCall className="h-3.5 w-3.5" />
            <span>WhatsApp</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={workspaceView === 'assistant'}
            onClick={() => setWorkspaceView('assistant')}
            className={`flex h-9 items-center justify-center gap-1.5 rounded-lg text-xs font-medium transition-colors ${
              workspaceView === 'assistant'
                ? 'bg-[#8B5CF6] text-white shadow-sm'
                : 'text-white/65 hover:text-white'
            }`}
          >
            <PhoneIncoming className="h-3.5 w-3.5" />
            <span>Assistant</span>
          </button>
        </div>
      </div>

      {workspaceView === 'whatsapp' ? (
        <WhatsAppCallAssistantPanel
          state={whatsappAssistant.state}
          micPermission={whatsappAssistant.micPermission}
          activeTransport={whatsappAssistant.activeTransport}
          feedbackGuardEnabled={whatsappAssistant.feedbackGuardEnabled}
          listenMode={whatsappAssistant.listenMode}
          isPttHolding={whatsappAssistant.isPttHolding}
          audioRoute={whatsappAssistant.audioRoute}
          outputDevices={whatsappAssistant.outputDevices}
          selectedSinkId={whatsappAssistant.selectedSinkId}
          micLevel={whatsappAssistant.micLevel}
          micContentionDetected={whatsappAssistant.micContentionDetected}
          errorNotice={whatsappAssistant.errorNotice}
          onDismissError={whatsappAssistant.dismissError}
          transcript={whatsappAssistant.transcript}
          platform={whatsappAssistant.platform}
          onStart={() => void whatsappAssistant.startAssistant()}
          onStop={() => void whatsappAssistant.stopAssistant()}
          onToggleAudioRoute={whatsappAssistant.toggleAudioRoute}
          onSelectOutputDevice={(id) =>
            void whatsappAssistant.selectOutputDevice(id)
          }
          onToggleFeedbackGuard={whatsappAssistant.toggleFeedbackGuard}
          onChangeListenMode={whatsappAssistant.updateListenMode}
          onStartPtt={whatsappAssistant.startPushToTalk}
          onStopPtt={whatsappAssistant.stopPushToTalk}
          onClearTranscript={whatsappAssistant.clearTranscript}
        />
      ) : workspaceView === 'assistant' ? (
        <AssistantDashboard
          loading={assistant.loading}
          authenticated={assistant.authenticated}
          requiresPairing={assistant.requiresPairing}
          lineId={assistant.lineId}
          callerDialUrl={assistant.callerDialUrl}
          wsConnected={assistant.wsConnected}
          bridgeSecretPreview={assistant.bridgeSecretPreview}
          freshBridgeSecret={assistant.freshBridgeSecret}
          onDismissFreshSecret={assistant.dismissFreshSecret}
          settings={assistant.settings}
          calls={assistant.calls}
          permissions={assistant.permissions}
          audioRoute={assistant.audioRoute}
          selectedSinkId={assistant.selectedSinkId}
          notice={assistant.assistantNotice}
          onDismissNotice={assistant.dismissNotice}
          onRequestPermission={(kind) => void assistant.requestPermissions(kind)}
          onToggleAudioRoute={() => void assistant.toggleAudioRoute()}
          onSelectOutputDevice={(id) => void assistant.selectOutputDevice(id)}
          onUpdateSettings={assistant.updateSettings}
          onDeleteCall={assistant.deleteCallRecord}
          onClearHistory={assistant.clearCallHistory}
          onPairWithSecret={assistant.pairWithSecret}
          onResetLine={assistant.resetPersonalLine}
        />
      ) : (
        <>
          <main className="relative z-10 mx-auto flex w-full max-w-xl flex-1 min-h-0 flex-col items-center justify-evenly px-5 py-1">
            <div
              aria-live="polite"
              className="flex shrink-0 items-center gap-1.5 text-[11px] font-medium tracking-[0.14em] text-white/55 select-none"
            >
              <span
                aria-hidden="true"
                className={`h-1.5 w-1.5 rounded-full ${
                  connectionMode === 'online' ? 'bg-emerald-400' : 'bg-amber-400'
                }`}
              />
              <span>{connectionMode === 'online' ? 'ONLINE' : 'OFFLINE'}</span>
            </div>

            <AvatarRing
              status={status}
              audioEngine={audioEngine}
              onAvatarClick={!isCallActive ? () => void startCall() : undefined}
            />

            <div className="flex shrink-0 flex-col items-center text-center">
              <div className="flex items-center gap-2">
                <h1 className="text-lg sm:text-xl font-medium tracking-tight text-white/95">
                  {statusLabel}
                </h1>
                {isCallActive && status !== 'connecting' && (
                  <>
                    <span aria-hidden="true" className="text-white/30">
                      ·
                    </span>
                    <span className="font-mono-tabular text-sm sm:text-base text-purple-300/85">
                      {formatTimer(elapsedSeconds)}
                    </span>
                  </>
                )}
              </div>

              {errorMessage && (
                <p className="mt-1 max-w-xs truncate text-xs text-red-400">
                  {errorMessage}
                </p>
              )}
            </div>

            <div className="flex w-full shrink-0 justify-center">
              <VoiceWaveform
                status={status}
                audioEngine={audioEngine}
                isMicMuted={isMicMuted}
              />
            </div>
          </main>

          <footer className="relative z-10 mx-auto flex w-full max-w-xl shrink-0 flex-col items-center px-4 pt-1 pb-[max(1rem,env(safe-area-inset-bottom))] sm:pb-7">
            <CallControls
              status={status}
              isMicMuted={isMicMuted}
              isSpeakerOn={isSpeakerOn}
              onToggleMute={handleToggleMute}
              onToggleSpeaker={handleToggleSpeaker}
              onStartCall={() => void startCall()}
              onEndCall={() => void endCall()}
            />
          </footer>
        </>
      )}

      {assistant.activeCall?.mode === 'ringing' && (
        <IncomingCallOverlay
          call={assistant.activeCall}
          onLetElizabethAnswer={() => void handleAssistantAnswerAi()}
          onAnswerMyself={() => void handleAssistantTakeOver()}
          onDecline={() => assistant.declineCall()}
        />
      )}

      {(assistant.activeCall?.mode === 'ai_handling' ||
        assistant.activeCall?.mode === 'user_live') && (
        <ActiveAssistantCallView
          call={assistant.activeCall}
          audioEngine={assistant.audioEngine}
          audioRoute={assistant.audioRoute}
          isUserMicMuted={assistant.isUserLiveMicMuted}
          notice={assistant.assistantNotice}
          onTakeOver={() => void handleAssistantTakeOver()}
          onToggleUserMicMute={assistant.toggleUserMicMute}
          onToggleAudioRoute={() => void assistant.toggleAudioRoute()}
          onEndCall={() => assistant.endCall()}
        />
      )}

      <SettingsHistorySheet
        isOpen={sheetOpen}
        activeTab={sheetTab}
        onTabChange={(tab) => {
          if (tab !== 'settings') stopPreview();
          setSheetTab(tab);
        }}
        onClose={() => {
          stopPreview();
          if (!isCallActive) {
            envAudio.stop();
          }
          setSheetOpen(false);
        }}
        settings={settings}
        onUpdateSettings={handleUpdateSettings}
        voice={SINGLE_FEMALE_VOICE}
        history={history}
        onDeleteCall={handleDeleteCall}
        onClearHistory={handleClearHistory}
        isCallActive={isCallActive}
        connectionMode={connectionMode}
        offlinePack={offlinePack}
        onPrepareOfflinePack={handlePrepareOfflinePack}
        previewState={previewState}
        previewError={previewError}
        onPreviewVoice={() => void handlePreviewVoice()}
        onStopPreview={stopPreview}
        profiles={profiles}
        activeProfile={activeProfile}
        relationshipStage={relationshipState.stage}
        onSelectProfile={handleSelectProfile}
        onCreateProfile={handleCreateProfile}
        onDeleteProfile={handleDeleteProfile}
        onSetProfilePin={handleSetProfilePin}
      />
    </div>
  );
}
