import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiUrl, wsUrl as buildWsUrl } from '../config/runtimeConfig';
import type {
  ActiveAssistantCall,
  AssistantBootstrapPayload,
  AssistantCallRecord,
  AssistantPermissionsState,
  AssistantSettings,
  AssistantTranscriptEntry,
  AudioRouteMode,
} from '../types/assistant';
import { VoiceAudioEngine } from './audioEngine';
import {
  closeCallNotification,
  inspectAssistantPermissions,
  requestMicrophonePermission,
  requestNotificationPermission,
  showIncomingCallNotification,
} from './permissions';
import { RingtoneEngine } from './ringtoneEngine';

const OWNER_TOKEN_STORAGE_KEY = 'link_ai_assistant_owner_token_v1';

function loadStoredOwnerToken(): string | null {
  try {
    return localStorage.getItem(OWNER_TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

function saveStoredOwnerToken(token: string | null): void {
  try {
    if (token) {
      localStorage.setItem(OWNER_TOKEN_STORAGE_KEY, token);
    } else {
      localStorage.removeItem(OWNER_TOKEN_STORAGE_KEY);
    }
  } catch {
    // ignore storage failures
  }
}

const DEFAULT_SETTINGS: AssistantSettings = {
  ownerName: 'User',
  autoAnswerEnabled: false,
  autoAnswerDelaySec: 4,
  screenUnknownOnly: false,
  trustedCallers: [],
  greetingStyle: 'warm',
};

export function useCallAssistant(options: {
  noiseSuppression: boolean;
  volume: number;
  disabled?: boolean;
}) {
  const { noiseSuppression, volume, disabled = false } = options;

  const [loading, setLoading] = useState(!disabled);
  const [authenticated, setAuthenticated] = useState(false);
  const [requiresPairing, setRequiresPairing] = useState(false);
  const [lineId, setLineId] = useState('');
  const [bridgeSecretPreview, setBridgeSecretPreview] = useState('');
  const [freshBridgeSecret, setFreshBridgeSecret] = useState<string | null>(
    null
  );
  const [settings, setSettings] = useState<AssistantSettings>(DEFAULT_SETTINGS);
  const [calls, setCalls] = useState<AssistantCallRecord[]>([]);
  const [activeCall, setActiveCall] = useState<ActiveAssistantCall | null>(
    null
  );
  const [wsConnected, setWsConnected] = useState(false);
  const [assistantNotice, setAssistantNotice] = useState<string | null>(null);
  const [audioRoute, setAudioRoute] = useState<AudioRouteMode>('speaker');
  const [selectedSinkId, setSelectedSinkId] = useState<string>('');
  const [isUserLiveMicMuted, setIsUserLiveMicMuted] = useState(false);
  const [permissions, setPermissions] = useState<AssistantPermissionsState>({
    microphone: 'unknown',
    notifications: 'default',
    speakerSinkSupported: false,
    outputDevices: [],
  });
  const audioEngine = useMemo(() => new VoiceAudioEngine(), []);
  const ringtoneEngine = useMemo(() => new RingtoneEngine(), []);

  const tokenRef = useRef<string | null>(loadStoredOwnerToken());
  const wsRef = useRef<WebSocket | null>(null);
  const activeCallRef = useRef<ActiveAssistantCall | null>(null);
  const micStartedForCallIdRef = useRef<string | null>(null);
  const isUserLiveMicMutedRef = useRef(false);
  const reconnectTimerRef = useRef<number | null>(null);
  const settingsRef = useRef<AssistantSettings>(settings);
  const pendingActionRef = useRef<{
    action: string;
    callId?: string;
  } | null>(null);

  useEffect(() => {
    activeCallRef.current = activeCall;
  }, [activeCall]);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  useEffect(() => {
    isUserLiveMicMutedRef.current = isUserLiveMicMuted;
  }, [isUserLiveMicMuted]);

  useEffect(() => {
    audioEngine.setVolume(volume);
  }, [audioEngine, volume]);

  useEffect(() => {
    audioEngine.setAudioRoute(audioRoute);
  }, [audioEngine, audioRoute]);

  const refreshPermissions = useCallback(async () => {
    const state = await inspectAssistantPermissions();
    setPermissions(state);
    return state;
  }, []);

  useEffect(() => {
    if (disabled) return;
    void refreshPermissions();
  }, [disabled, refreshPermissions]);

  const teardownActiveCallMedia = useCallback(async () => {
    ringtoneEngine.stop();
    micStartedForCallIdRef.current = null;
    setIsUserLiveMicMuted(false);
    await audioEngine.dispose();
  }, [audioEngine, ringtoneEngine]);

  const ensureOwnerMicrophoneLive = useCallback(
    async (callId: string) => {
      if (micStartedForCallIdRef.current === callId) {
        audioEngine.setMicMuted(isUserLiveMicMutedRef.current);
        return;
      }

      try {
        await audioEngine.initPlaybackOnUserGesture();
        audioEngine.setVolume(volume);
        audioEngine.setAudioRoute(audioRoute);
        await audioEngine.startMicrophone(noiseSuppression, (base64Pcm16k) => {
          const call = activeCallRef.current;
          const ws = wsRef.current;
          if (
            !call ||
            call.mode !== 'user_live' ||
            isUserLiveMicMutedRef.current ||
            !ws ||
            ws.readyState !== WebSocket.OPEN
          ) {
            return;
          }
          ws.send(
            JSON.stringify({
              type: 'owner_audio',
              callId: call.id,
              data: base64Pcm16k,
            })
          );
        });
        micStartedForCallIdRef.current = callId;
        audioEngine.setMicMuted(isUserLiveMicMutedRef.current);
        void refreshPermissions();
      } catch (err) {
        setAssistantNotice(
          err instanceof Error
            ? err.message
            : 'Microphone permission needed to speak to caller.'
        );
      }
    },
    [audioEngine, audioRoute, noiseSuppression, refreshPermissions, volume]
  );

  const sendSocketCommand = useCallback(
    (payload: Record<string, unknown>) => {
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(payload));
        return true;
      }
      return false;
    },
    []
  );

  const authorizeAI = useCallback(
    async (callId?: string) => {
      const targetId = callId || activeCallRef.current?.id;
      if (!targetId) return;
      ringtoneEngine.stop();
      void closeCallNotification(targetId);
      audioEngine.setMicMuted(true);
      await audioEngine.initPlaybackOnUserGesture().catch(() => {});
      audioEngine.setVolume(volume);
      audioEngine.setAudioRoute(audioRoute);
      sendSocketCommand({ type: 'authorize_ai', callId: targetId });
    },
    [audioEngine, audioRoute, ringtoneEngine, sendSocketCommand, volume]
  );

  const takeOverCall = useCallback(
    async (callId?: string) => {
      const targetId = callId || activeCallRef.current?.id;
      if (!targetId) return;
      ringtoneEngine.stop();
      void closeCallNotification(targetId);
      audioEngine.interruptPlayback();
      setIsUserLiveMicMuted(false);
      isUserLiveMicMutedRef.current = false;
      sendSocketCommand({ type: 'take_over', callId: targetId });
      await ensureOwnerMicrophoneLive(targetId);
    },
    [
      audioEngine,
      ensureOwnerMicrophoneLive,
      ringtoneEngine,
      sendSocketCommand,
    ]
  );

  const declineCall = useCallback(
    (callId?: string) => {
      const targetId = callId || activeCallRef.current?.id;
      if (!targetId) return;
      ringtoneEngine.stop();
      void closeCallNotification(targetId);
      sendSocketCommand({ type: 'decline', callId: targetId });
    },
    [ringtoneEngine, sendSocketCommand]
  );

  const endCall = useCallback(
    (callId?: string) => {
      const targetId = callId || activeCallRef.current?.id;
      if (!targetId) return;
      ringtoneEngine.stop();
      void closeCallNotification(targetId);
      sendSocketCommand({ type: 'end_call', callId: targetId });
    },
    [ringtoneEngine, sendSocketCommand]
  );

  const toggleUserMicMute = useCallback(() => {
    const call = activeCallRef.current;
    if (!call || call.mode !== 'user_live') return;
    setIsUserLiveMicMuted((prev) => {
      const next = !prev;
      isUserLiveMicMutedRef.current = next;
      audioEngine.setMicMuted(next);
      sendSocketCommand({
        type: 'owner_mute',
        callId: call.id,
        muted: next,
      });
      return next;
    });
  }, [audioEngine, sendSocketCommand]);

  const toggleAudioRoute = useCallback(async () => {
    await audioEngine.initPlaybackOnUserGesture().catch(() => {});
    setAudioRoute((prev) => (prev === 'speaker' ? 'earpiece' : 'speaker'));
  }, [audioEngine]);

  const selectOutputDevice = useCallback(
    async (deviceId: string) => {
      setSelectedSinkId(deviceId);
      await audioEngine.initPlaybackOnUserGesture().catch(() => {});
      await audioEngine.setAudioOutputDeviceId(deviceId);
    },
    [audioEngine]
  );

  const handleDispatchNotificationAction = useCallback(
    (action: string, callId?: string) => {
      const target = activeCallRef.current;
      if (!target || (callId && target.id !== callId)) {
        pendingActionRef.current = { action, callId };
        return;
      }
      if (action === 'answer-ai') {
        void authorizeAI(target.id);
      } else if (action === 'take-over') {
        void takeOverCall(target.id);
      } else if (action === 'decline') {
        declineCall(target.id);
      }
    },
    [authorizeAI, declineCall, takeOverCall]
  );

  useEffect(() => {
    if (disabled) return;
    const params = new URLSearchParams(window.location.search);
    const action = params.get('assistantAction');
    const callId = params.get('callId') || undefined;
    if (action) {
      pendingActionRef.current = { action, callId };
      params.delete('assistantAction');
      params.delete('callId');
      const nextSearch = params.toString();
      const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}`;
      window.history.replaceState({}, '', nextUrl);
    }

    if ('serviceWorker' in navigator) {
      const onSwMessage = (event: MessageEvent) => {
        if (event.data?.type === 'ASSISTANT_CALL_ACTION') {
          handleDispatchNotificationAction(
            String(event.data.action || ''),
            event.data.callId ? String(event.data.callId) : undefined
          );
        }
      };
      navigator.serviceWorker.addEventListener('message', onSwMessage);
      return () => {
        navigator.serviceWorker.removeEventListener('message', onSwMessage);
      };
    }
  }, [disabled, handleDispatchNotificationAction]);

  const applyBootstrapPayload = useCallback(
    (
      payload: AssistantBootstrapPayload & { initialBridgeSecret?: string }
    ) => {
      setLineId(payload.lineId || '');
      if (payload.ownerToken) {
        tokenRef.current = payload.ownerToken;
        saveStoredOwnerToken(payload.ownerToken);
      }
      if (payload.initialBridgeSecret) {
        setFreshBridgeSecret(payload.initialBridgeSecret);
      }
      if (payload.authenticated) {
        setAuthenticated(true);
        setRequiresPairing(false);
        setBridgeSecretPreview(payload.bridgeSecretPreview || '');
        if (payload.settings) setSettings(payload.settings);
        if (payload.calls) setCalls(payload.calls);
        setActiveCall(payload.activeCall ?? null);
      } else {
        setAuthenticated(false);
        setRequiresPairing(Boolean(payload.requiresPairing));
      }
    },
    []
  );

  const bootstrap = useCallback(async () => {
    if (disabled) return;
    setLoading(true);
    try {
      const headers: Record<string, string> = {};
      if (tokenRef.current) {
        headers['x-assistant-token'] = tokenRef.current;
      }
      const res = await fetch(apiUrl('/api/assistant/bootstrap'), { headers });
      if (!res.ok) throw new Error('Unable to initialize call assistant.');
      const data = (await res.json()) as AssistantBootstrapPayload & {
        initialBridgeSecret?: string;
      };
      applyBootstrapPayload(data);
    } catch (err) {
      setAssistantNotice(
        err instanceof Error ? err.message : 'Unable to reach call server.'
      );
    } finally {
      setLoading(false);
    }
  }, [applyBootstrapPayload, disabled]);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  useEffect(() => {
    if (disabled || !authenticated || !tokenRef.current) return;

    let cancelled = false;

    const connectOwnerWs = () => {
      if (cancelled || !tokenRef.current) return;
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }

      const targetWsUrl = buildWsUrl(
        `/assistant-ws?role=owner&token=${encodeURIComponent(tokenRef.current)}`
      );
      const ws = new WebSocket(targetWsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        if (cancelled) {
          ws.close();
          return;
        }
        setWsConnected(true);
      };

      ws.onmessage = (event) => {
        let msg: {
          type?: string;
          lineId?: string;
          settings?: AssistantSettings;
          activeCall?: ActiveAssistantCall | null;
          calls?: AssistantCallRecord[];
          call?: ActiveAssistantCall | null;
          callId?: string;
          data?: string;
          entry?: AssistantTranscriptEntry;
          message?: string;
        };
        try {
          msg = JSON.parse(event.data);
        } catch {
          return;
        }
        if (!msg || typeof msg.type !== 'string') return;

        if (msg.type === 'snapshot') {
          if (msg.lineId) setLineId(msg.lineId);
          if (msg.settings) setSettings(msg.settings);
          if (msg.calls) setCalls(msg.calls);
          setActiveCall(msg.activeCall ?? null);
          if (msg.activeCall?.mode === 'ringing') {
            ringtoneEngine.startIncomingRing();
          }
          return;
        }

        if (msg.type === 'incoming_call' && msg.call) {
          setAssistantNotice(null);
          setActiveCall(msg.call);
          audioEngine.setMicMuted(true);
          ringtoneEngine.startIncomingRing();
          void showIncomingCallNotification({
            callId: msg.call.id,
            callerName: msg.call.callerName,
            callerNumber: msg.call.callerNumber,
            autoAnswerEnabled: settingsRef.current.autoAnswerEnabled,
          });
          if (
            pendingActionRef.current &&
            (!pendingActionRef.current.callId ||
              pendingActionRef.current.callId === msg.call.id)
          ) {
            const pending = pendingActionRef.current;
            pendingActionRef.current = null;
            handleDispatchNotificationAction(pending.action, msg.call.id);
          }
          return;
        }

        if (msg.type === 'call_state' && msg.call) {
          const nextCall = msg.call;
          setActiveCall(nextCall);
          if (nextCall.mode === 'ai_handling') {
            ringtoneEngine.stop();
            void closeCallNotification(nextCall.id);
            audioEngine.setMicMuted(true);
            void audioEngine.initPlaybackOnUserGesture().catch(() => {});
          } else if (nextCall.mode === 'user_live') {
            ringtoneEngine.stop();
            void closeCallNotification(nextCall.id);
            if (micStartedForCallIdRef.current !== nextCall.id) {
              void ensureOwnerMicrophoneLive(nextCall.id);
            }
          }
          return;
        }

        if (msg.type === 'elizabeth_audio' && msg.data) {
          if (activeCallRef.current?.mode === 'ai_handling') {
            void audioEngine.initPlaybackOnUserGesture().catch(() => {});
            audioEngine.enqueueOutputAudio(msg.data);
          }
          return;
        }

        if (msg.type === 'elizabeth_interrupted') {
          audioEngine.interruptPlayback();
          return;
        }

        if (msg.type === 'elizabeth_turn_complete') {
          audioEngine.flushTurnPlayback();
          return;
        }

        if (msg.type === 'caller_audio' && msg.data) {
          const mode = activeCallRef.current?.mode;
          if (mode === 'ai_handling' || mode === 'user_live') {
            void audioEngine.initPlaybackOnUserGesture().catch(() => {});
            audioEngine.enqueueMonitorAudio(msg.data);
          }
          return;
        }

        if (msg.type === 'transcript' && msg.entry && msg.callId) {
          const entry = msg.entry;
          setActiveCall((prev) => {
            if (!prev || prev.id !== msg.callId) return prev;
            const existingIdx = prev.transcript.findIndex(
              (item) => item.id === entry.id
            );
            const nextTranscript =
              existingIdx >= 0
                ? prev.transcript.map((item, idx) =>
                    idx === existingIdx ? entry : item
                  )
                : [...prev.transcript, entry];
            return { ...prev, transcript: nextTranscript };
          });
          return;
        }

        if (msg.type === 'assistant_error' || msg.type === 'assistant_notice') {
          if (msg.message) {
            setAssistantNotice(msg.message);
          }
          return;
        }

        if (msg.type === 'call_ended') {
          if (msg.callId) {
            void closeCallNotification(msg.callId);
          }
          if (msg.calls) {
            setCalls(msg.calls);
          }
          setActiveCall(null);
          void teardownActiveCallMedia();
          return;
        }

        if (msg.type === 'call_record_updated' && msg.calls) {
          setCalls(msg.calls);
        }
      };

      ws.onclose = (ev) => {
        setWsConnected(false);
        if (wsRef.current === ws) {
          wsRef.current = null;
        }
        if (ev.code === 4001) {
          saveStoredOwnerToken(null);
          tokenRef.current = null;
          setAuthenticated(false);
          setRequiresPairing(true);
          return;
        }
        if (!cancelled) {
          reconnectTimerRef.current = window.setTimeout(connectOwnerWs, 2000);
        }
      };

      ws.onerror = () => {
        // handled on close
      };
    };

    connectOwnerWs();

    return () => {
      cancelled = true;
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      const ws = wsRef.current;
      wsRef.current = null;
      if (ws) {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onclose = null;
        ws.onerror = null;
        ws.close();
      }
      void teardownActiveCallMedia();
    };
  }, [
    audioEngine,
    authenticated,
    disabled,
    ensureOwnerMicrophoneLive,
    handleDispatchNotificationAction,
    ringtoneEngine,
    teardownActiveCallMedia,
  ]);

  const updateSettings = useCallback(
    async (
      patch: Partial<AssistantSettings> & { rotateBridgeSecret?: boolean }
    ) => {
      if (!tokenRef.current) return;
      const res = await fetch(apiUrl('/api/assistant/settings'), {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'x-assistant-token': tokenRef.current,
        },
        body: JSON.stringify(patch),
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        settings: AssistantSettings;
        bridgeSecretPreview: string;
        newBridgeSecret?: string;
      };
      setSettings(data.settings);
      setBridgeSecretPreview(data.bridgeSecretPreview);
      if (data.newBridgeSecret) {
        setFreshBridgeSecret(data.newBridgeSecret);
      }
    },
    []
  );

  const deleteCallRecord = useCallback(async (id: string) => {
    if (!tokenRef.current) return;
    const res = await fetch(
      apiUrl(`/api/assistant/calls/${encodeURIComponent(id)}`),
      {
      method: 'DELETE',
      headers: { 'x-assistant-token': tokenRef.current },
    });
    if (res.ok) {
      const data = (await res.json()) as { calls: AssistantCallRecord[] };
      setCalls(data.calls);
    }
  }, []);

  const clearCallHistory = useCallback(async () => {
    if (!tokenRef.current) return;
    const res = await fetch(apiUrl('/api/assistant/calls'), {
      method: 'DELETE',
      headers: { 'x-assistant-token': tokenRef.current },
    });
    if (res.ok) {
      setCalls([]);
    }
  }, []);

  const pairWithSecret = useCallback(
    async (bridgeSecret: string): Promise<string | null> => {
      const res = await fetch(apiUrl('/api/assistant/pair'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bridgeSecret }),
      });
      if (!res.ok) {
        const errData = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        return errData.error || 'Invalid recovery key.';
      }
      const data = (await res.json()) as AssistantBootstrapPayload;
      applyBootstrapPayload(data);
      return null;
    },
    [applyBootstrapPayload]
  );

  const resetPersonalLine = useCallback(async () => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (tokenRef.current) {
      headers['x-assistant-token'] = tokenRef.current;
    }
    const res = await fetch(apiUrl('/api/assistant/reset-line'), {
      method: 'POST',
      headers,
      body: JSON.stringify({ confirmReset: true }),
    });
    if (res.ok) {
      const data = (await res.json()) as AssistantBootstrapPayload & {
        initialBridgeSecret?: string;
      };
      applyBootstrapPayload(data);
    }
  }, [applyBootstrapPayload]);

  const requestPermissions = useCallback(
    async (kind: 'mic' | 'notifications') => {
      if (kind === 'mic') {
        await requestMicrophonePermission();
      } else {
        await requestNotificationPermission();
      }
      await refreshPermissions();
    },
    [refreshPermissions]
  );

  const callerDialUrl = useMemo(() => {
    if (typeof window === 'undefined' || !lineId) return '';
    return `${window.location.origin}/?caller=${encodeURIComponent(lineId)}`;
  }, [lineId]);

  return {
    loading,
    authenticated,
    requiresPairing,
    lineId,
    callerDialUrl,
    bridgeSecretPreview,
    freshBridgeSecret,
    dismissFreshSecret: () => setFreshBridgeSecret(null),
    settings,
    calls,
    activeCall,
    wsConnected,
    assistantNotice,
    dismissNotice: () => setAssistantNotice(null),
    audioRoute,
    selectedSinkId,
    isUserLiveMicMuted,
    permissions,
    audioEngine,
    authorizeAI,
    takeOverCall,
    declineCall,
    endCall,
    toggleUserMicMute,
    toggleAudioRoute,
    selectOutputDevice,
    updateSettings,
    deleteCallRecord,
    clearCallHistory,
    pairWithSecret,
    resetPersonalLine,
    requestPermissions,
    refreshPermissions,
  };
}
