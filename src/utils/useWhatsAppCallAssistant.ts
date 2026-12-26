import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AppSettings,
  ConnectionMode,
  RelationshipState,
} from '../types/call';
import type { AudioOutputDeviceInfo, AudioRouteMode } from '../types/assistant';
import { wsUrl as buildWsUrl } from '../config/runtimeConfig';
import { VoiceAudioEngine } from './audioEngine';
import { offlineBrain } from './offlineBrain';
import { OfflineSpeechEngine } from './offlineSpeech';
import {
  isOutputSinkSupported,
  listAudioOutputDevices,
} from './permissions';
import {
  ENGLISH_LOCALE,
  ENGLISH_ONLY_REPLY,
  ENGLISH_ONLY_SWITCH_REQUEST_REPLY,
  isPredominantlyNonEnglish,
  isRequestingOtherLanguage,
} from './englishOnly';
import { stripMarkupForDisplay } from './vocalExpression';

export type WhatsAppAssistantState =
  | 'disconnected'
  | 'mic_permission'
  | 'connecting'
  | 'listening'
  | 'processing'
  | 'speaking';

export type WhatsAppMicPermission =
  | 'prompt'
  | 'granted'
  | 'denied'
  | 'unsupported';

export type WhatsAppListenMode = 'auto' | 'push_to_talk';

export interface WhatsAppTranscriptTurn {
  id: string;
  speaker: 'caller' | 'elizabeth';
  text: string;
  timestamp: number;
}

export interface WhatsAppPlatformReport {
  isAndroid: boolean;
  micApiSupported: boolean;
  echoCancellationSupported: boolean;
  sinkSelectionSupported: boolean;
  speechRecognitionSupported: boolean;
  directWhatsAppAudioAccess: 'blocked_by_android_os';
}

interface BrowserSpeechRecognition extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult:
    | ((event: {
        results: ArrayLike<
          ArrayLike<{ transcript: string }> & { isFinal?: boolean }
        >;
      }) => void)
    | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

interface UseWhatsAppCallAssistantParams {
  settings: AppSettings;
  connectionMode: ConnectionMode;
  activeProfileName: string;
  userMemories: string[];
  relationshipState: RelationshipState;
  isMainCallActive: boolean;
}

const ECHO_TAIL_GUARD_MS = 380;
const MIC_FLATLINE_WARN_MS = 5500;
const PROCESSING_TIMEOUT_MS = 9000;

function detectPlatformReport(): WhatsAppPlatformReport {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return {
      isAndroid: false,
      micApiSupported: false,
      echoCancellationSupported: false,
      sinkSelectionSupported: false,
      speechRecognitionSupported: false,
      directWhatsAppAudioAccess: 'blocked_by_android_os',
    };
  }

  const isAndroid = /Android/i.test(navigator.userAgent || '');
  const micApiSupported = Boolean(navigator.mediaDevices?.getUserMedia);
  const supported =
    typeof navigator.mediaDevices?.getSupportedConstraints === 'function'
      ? navigator.mediaDevices.getSupportedConstraints()
      : {};
  const echoCancellationSupported = Boolean(supported.echoCancellation);
  const sinkSelectionSupported = isOutputSinkSupported();
  const win = window as unknown as {
    SpeechRecognition?: unknown;
    webkitSpeechRecognition?: unknown;
  };
  const speechRecognitionSupported = Boolean(
    win.SpeechRecognition || win.webkitSpeechRecognition
  );

  return {
    isAndroid,
    micApiSupported,
    echoCancellationSupported,
    sinkSelectionSupported,
    speechRecognitionSupported,
    directWhatsAppAudioAccess: 'blocked_by_android_os',
  };
}

export function useWhatsAppCallAssistant(
  params: UseWhatsAppCallAssistantParams
) {
  const {
    settings,
    connectionMode,
    activeProfileName,
    userMemories,
    relationshipState,
    isMainCallActive,
  } = params;

  const [state, setState] = useState<WhatsAppAssistantState>('disconnected');
  const [micPermission, setMicPermission] =
    useState<WhatsAppMicPermission>('prompt');
  const [activeTransport, setActiveTransport] = useState<
    'none' | 'online_live' | 'offline_fallback'
  >('none');
  const [feedbackGuardEnabled, setFeedbackGuardEnabled] = useState(true);
  const [listenMode, setListenMode] = useState<WhatsAppListenMode>('auto');
  const [isPttHolding, setIsPttHolding] = useState(false);
  const [audioRoute, setAudioRoute] = useState<AudioRouteMode>('speaker');
  const [outputDevices, setOutputDevices] = useState<AudioOutputDeviceInfo[]>(
    []
  );
  const [selectedSinkId, setSelectedSinkId] = useState('');
  const [micLevel, setMicLevel] = useState(0);
  const [micContentionDetected, setMicContentionDetected] = useState(false);
  const [errorNotice, setErrorNotice] = useState<string | null>(null);
  const [transcript, setTranscript] = useState<WhatsAppTranscriptTurn[]>([]);

  const platform = useMemo(() => detectPlatformReport(), []);

  // Dedicated audio/speech engines so main LINK-AI call, auth, memory & settings stay untouched
  const audioEngine = useMemo(() => new VoiceAudioEngine(), []);
  const offlineSpeech = useMemo(() => new OfflineSpeechEngine(), []);

  const stateRef = useRef<WhatsAppAssistantState>('disconnected');
  const runningRef = useRef(false);
  const wsRef = useRef<WebSocket | null>(null);
  const transportRef = useRef<'none' | 'online_live' | 'offline_fallback'>(
    'none'
  );
  const feedbackGuardRef = useRef(true);
  const listenModeRef = useRef<WhatsAppListenMode>('auto');
  const pttHoldingRef = useRef(false);
  const echoGateUntilRef = useRef(0);
  const tailGuardTimerRef = useRef<number | null>(null);
  const processingTimerRef = useRef<number | null>(null);
  const meterTimerRef = useRef<number | null>(null);
  const speechRecRef = useRef<BrowserSpeechRecognition | null>(null);
  const transcriptRef = useRef<WhatsAppTranscriptTurn[]>([]);
  const lastNonZeroMicAtRef = useRef<number>(Date.now());
  const micStartedAtRef = useRef<number>(0);
  const settingsRef = useRef(settings);
  const connectionModeRef = useRef(connectionMode);
  const profileNameRef = useRef(activeProfileName);
  const memoriesRef = useRef(userMemories);
  const relationshipRef = useRef(relationshipState);
  const offlineTurnGenRef = useRef(0);
  const isOfflineThinkingRef = useRef(false);
  const isSpeakingRef = useRef(false);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);
  useEffect(() => {
    feedbackGuardRef.current = feedbackGuardEnabled;
  }, [feedbackGuardEnabled]);
  useEffect(() => {
    listenModeRef.current = listenMode;
  }, [listenMode]);
  useEffect(() => {
    pttHoldingRef.current = isPttHolding;
  }, [isPttHolding]);
  useEffect(() => {
    settingsRef.current = settings;
    audioEngine.setVolume(settings.volume);
    offlineSpeech.setVolume(settings.volume);
    offlineSpeech.setEnvironment(settings.environmentId);
  }, [audioEngine, offlineSpeech, settings]);
  useEffect(() => {
    connectionModeRef.current = connectionMode;
  }, [connectionMode]);
  useEffect(() => {
    profileNameRef.current = activeProfileName;
  }, [activeProfileName]);
  useEffect(() => {
    memoriesRef.current = userMemories;
  }, [userMemories]);
  useEffect(() => {
    relationshipRef.current = relationshipState;
  }, [relationshipState]);

  useEffect(() => {
    if (!platform.micApiSupported) {
      setMicPermission('unsupported');
      return;
    }
    let cancelled = false;
    if (navigator.permissions?.query) {
      navigator.permissions
        .query({ name: 'microphone' as PermissionName })
        .then((res) => {
          if (cancelled) return;
          if (res.state === 'granted') setMicPermission('granted');
          else if (res.state === 'denied') setMicPermission('denied');
          else setMicPermission('prompt');
          res.onchange = () => {
            if (res.state === 'granted') setMicPermission('granted');
            else if (res.state === 'denied') setMicPermission('denied');
            else setMicPermission('prompt');
          };
        })
        .catch(() => {
          // Permissions API optional on mobile browsers
        });
    }
    void listAudioOutputDevices().then((devices) => {
      if (!cancelled) setOutputDevices(devices);
    });
    return () => {
      cancelled = true;
    };
  }, [platform.micApiSupported]);

  useEffect(() => {
    offlineSpeech.configureServerTts({
      audioEngine,
      getVoiceId: () => settingsRef.current.voiceId,
      getPersonaId: () => settingsRef.current.personaId,
      canUseServerTts: () => connectionModeRef.current === 'online',
    });
    return () => {
      offlineSpeech.configureServerTts(null);
    };
  }, [audioEngine, offlineSpeech]);

  const appendTurn = useCallback(
    (speaker: 'caller' | 'elizabeth', rawText: string) => {
      const clean = stripMarkupForDisplay(rawText);
      if (!clean) return;
      const list = transcriptRef.current;
      const last = list[list.length - 1];
      const now = Date.now();
      if (last && last.speaker === speaker && now - last.timestamp < 7000) {
        const sep =
          last.text.endsWith('-') || /^[.,!?;:]/.test(clean) ? '' : ' ';
        last.text = `${last.text}${sep}${clean}`;
        last.timestamp = now;
        setTranscript([...list]);
      } else {
        const next: WhatsAppTranscriptTurn = {
          id: `${now}-${Math.random().toString(36).slice(2, 7)}`,
          speaker,
          text: clean,
          timestamp: now,
        };
        const updated = [...list.slice(-23), next];
        transcriptRef.current = updated;
        setTranscript(updated);
      }
    },
    []
  );

  const clearTimers = useCallback(() => {
    if (tailGuardTimerRef.current !== null) {
      window.clearTimeout(tailGuardTimerRef.current);
      tailGuardTimerRef.current = null;
    }
    if (processingTimerRef.current !== null) {
      window.clearTimeout(processingTimerRef.current);
      processingTimerRef.current = null;
    }
    if (meterTimerRef.current !== null) {
      window.clearInterval(meterTimerRef.current);
      meterTimerRef.current = null;
    }
  }, []);

  const stopSpeechRecognition = useCallback(() => {
    const rec = speechRecRef.current;
    speechRecRef.current = null;
    if (rec) {
      try {
        rec.onresult = null;
        rec.onerror = null;
        rec.onend = null;
        rec.stop();
      } catch {
        // ignore
      }
    }
  }, []);

  const closeWebSocket = useCallback(() => {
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

  const canTransmitMicNow = useCallback((): boolean => {
    if (!runningRef.current) return false;
    if (listenModeRef.current === 'push_to_talk' && !pttHoldingRef.current) {
      return false;
    }
    if (feedbackGuardRef.current) {
      if (isSpeakingRef.current) return false;
      if (Date.now() < echoGateUntilRef.current) return false;
    }
    return true;
  }, []);

  const scheduleReturnToListening = useCallback(() => {
    if (tailGuardTimerRef.current !== null) {
      window.clearTimeout(tailGuardTimerRef.current);
      tailGuardTimerRef.current = null;
    }
    if (feedbackGuardRef.current) {
      echoGateUntilRef.current = Date.now() + ECHO_TAIL_GUARD_MS;
      audioEngine.setMicMuted(true);
      tailGuardTimerRef.current = window.setTimeout(() => {
        tailGuardTimerRef.current = null;
        if (!runningRef.current) return;
        const shouldUnmute =
          listenModeRef.current === 'auto' || pttHoldingRef.current;
        if (shouldUnmute && !isSpeakingRef.current) {
          audioEngine.setMicMuted(false);
        }
        if (
          !isSpeakingRef.current &&
          !isOfflineThinkingRef.current &&
          stateRef.current !== 'disconnected'
        ) {
          setState('listening');
        }
      }, ECHO_TAIL_GUARD_MS);
    } else if (runningRef.current && !isSpeakingRef.current) {
      const shouldUnmute =
        listenModeRef.current === 'auto' || pttHoldingRef.current;
      audioEngine.setMicMuted(!shouldUnmute);
      setState('listening');
    }
  }, [audioEngine]);

  const stopAssistant = useCallback(async () => {
    runningRef.current = false;
    isSpeakingRef.current = false;
    isOfflineThinkingRef.current = false;
    offlineTurnGenRef.current += 1;
    clearTimers();
    stopSpeechRecognition();
    closeWebSocket();
    offlineSpeech.setOnSpeakingChange(null);
    offlineSpeech.stop();
    audioEngine.setOnPlaybackChange(null);
    audioEngine.setSpeechActivityListener(null);
    await audioEngine.dispose();
    transportRef.current = 'none';
    setActiveTransport('none');
    setMicLevel(0);
    setMicContentionDetected(false);
    setIsPttHolding(false);
    pttHoldingRef.current = false;
    setState('disconnected');
  }, [audioEngine, clearTimers, closeWebSocket, offlineSpeech, stopSpeechRecognition]);

  const handleOfflineUtterance = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      if (!trimmed || !runningRef.current) return;
      if (feedbackGuardRef.current && isSpeakingRef.current) return;
      if (Date.now() < echoGateUntilRef.current) return;

      const myGen = ++offlineTurnGenRef.current;
      isOfflineThinkingRef.current = true;
      setState('processing');
      appendTurn('caller', trimmed);

      try {
        let reply = '';
        if (isRequestingOtherLanguage(trimmed)) {
          reply = ENGLISH_ONLY_SWITCH_REQUEST_REPLY;
        } else if (isPredominantlyNonEnglish(trimmed)) {
          reply = ENGLISH_ONLY_REPLY;
        } else {
          reply = await offlineBrain.generateReply({
            userText: trimmed,
            transcript: transcriptRef.current.map((t) => ({
              id: t.id,
              speaker: t.speaker === 'elizabeth' ? 'ai' : 'user',
              text: t.text,
              timestamp: t.timestamp,
            })),
            userMemories: memoriesRef.current,
            offlineKnowledge: [],
            localOnly: connectionModeRef.current === 'offline',
            environmentId: settingsRef.current.environmentId,
            relationshipState: relationshipRef.current,
            callerName: profileNameRef.current,
          });
        }

        if (!runningRef.current || offlineTurnGenRef.current !== myGen) return;
        if (!reply.trim()) {
          setState('listening');
          return;
        }

        appendTurn('elizabeth', reply);
        if (feedbackGuardRef.current) {
          audioEngine.setMicMuted(true);
        }
        isSpeakingRef.current = true;
        setState('speaking');
        await offlineSpeech.speak(reply);
      } finally {
        if (offlineTurnGenRef.current === myGen) {
          isOfflineThinkingRef.current = false;
          isSpeakingRef.current = false;
          if (runningRef.current) {
            scheduleReturnToListening();
          }
        }
      }
    },
    [appendTurn, audioEngine, offlineSpeech, scheduleReturnToListening]
  );

  const startOfflineSpeechRecognition = useCallback(() => {
    if (typeof window === 'undefined' || speechRecRef.current) return;
    const win = window as unknown as {
      SpeechRecognition?: new () => BrowserSpeechRecognition;
      webkitSpeechRecognition?: new () => BrowserSpeechRecognition;
    };
    const Ctor = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!Ctor) return;

    try {
      const rec = new Ctor();
      rec.lang = ENGLISH_LOCALE;
      rec.continuous = true;
      rec.interimResults = false;

      rec.onresult = (event) => {
        if (!runningRef.current || !canTransmitMicNow()) return;
        const idx = event.results.length - 1;
        const text = idx >= 0 ? event.results[idx]?.[0]?.transcript?.trim() : '';
        if (text) {
          void handleOfflineUtterance(text);
        }
      };

      rec.onerror = (ev) => {
        if (ev?.error === 'not-allowed' || ev?.error === 'service-not-allowed') {
          setMicPermission('denied');
          setErrorNotice('Microphone permission was blocked.');
        }
      };

      rec.onend = () => {
        if (
          runningRef.current &&
          transportRef.current === 'offline_fallback' &&
          !isSpeakingRef.current
        ) {
          try {
            rec.start();
          } catch {
            // ignore restart race
          }
        }
      };

      speechRecRef.current = rec;
      rec.start();
    } catch {
      speechRecRef.current = null;
    }
  }, [canTransmitMicNow, handleOfflineUtterance]);

  const activateOfflineFallback = useCallback(() => {
    if (!runningRef.current) return;
    closeWebSocket();
    transportRef.current = 'offline_fallback';
    setActiveTransport('offline_fallback');
    offlineSpeech.setOnSpeakingChange((speaking) => {
      if (!runningRef.current) return;
      audioEngine.setOfflineSpeechActive(speaking);
      isSpeakingRef.current = speaking;
      if (speaking) {
        if (feedbackGuardRef.current) {
          audioEngine.setMicMuted(true);
        }
        setState('speaking');
      } else if (!isOfflineThinkingRef.current) {
        scheduleReturnToListening();
      }
    });
    startOfflineSpeechRecognition();
    setState('listening');
  }, [
    audioEngine,
    closeWebSocket,
    offlineSpeech,
    scheduleReturnToListening,
    startOfflineSpeechRecognition,
  ]);

  const connectOnlineLiveSession = useCallback(() => {
    if (!runningRef.current) return;
    closeWebSocket();

    const ws = new WebSocket(buildWsUrl('/live'));
    wsRef.current = ws;

    ws.onopen = () => {
      if (!runningRef.current) {
        ws.close();
        return;
      }
      // Reuse existing /live WebSocket protocol as-is — no backend modifications
      ws.send(
        JSON.stringify({
          type: 'start',
          voiceName: settingsRef.current.voiceId,
          personaId: settingsRef.current.personaId,
          environmentId: settingsRef.current.environmentId,
          autoGreet: false,
          userName: profileNameRef.current,
          userMemories: memoriesRef.current,
          relationshipState: relationshipRef.current,
        })
      );
    };

    ws.onmessage = (event) => {
      if (!runningRef.current) return;
      let msg: {
        type: string;
        data?: string;
        text?: string;
        message?: string;
        fatal?: boolean;
      };
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }

      if (msg.type === 'ready') {
        transportRef.current = 'online_live';
        setActiveTransport('online_live');
        setErrorNotice(null);
        setState(audioEngine.hasPendingPlayback() ? 'speaking' : 'listening');
        return;
      }

      if (msg.type === 'audio' && msg.data) {
        if (processingTimerRef.current !== null) {
          window.clearTimeout(processingTimerRef.current);
          processingTimerRef.current = null;
        }
        if (feedbackGuardRef.current && !isSpeakingRef.current) {
          audioEngine.setMicMuted(true);
        }
        isSpeakingRef.current = true;
        setState('speaking');
        audioEngine.enqueueOutputAudio(msg.data);
        return;
      }

      if (msg.type === 'interrupted') {
        audioEngine.interruptPlayback();
        isSpeakingRef.current = false;
        scheduleReturnToListening();
        return;
      }

      if (msg.type === 'turn_complete') {
        audioEngine.flushTurnPlayback();
        if (!audioEngine.hasPendingPlayback()) {
          isSpeakingRef.current = false;
          scheduleReturnToListening();
        }
        return;
      }

      if (msg.type === 'input_transcript' && msg.text) {
        appendTurn('caller', msg.text);
        if (!isSpeakingRef.current) {
          setState('processing');
          if (processingTimerRef.current !== null) {
            window.clearTimeout(processingTimerRef.current);
          }
          processingTimerRef.current = window.setTimeout(() => {
            processingTimerRef.current = null;
            if (
              runningRef.current &&
              !isSpeakingRef.current &&
              stateRef.current === 'processing'
            ) {
              setState('listening');
            }
          }, PROCESSING_TIMEOUT_MS);
        }
        return;
      }

      if (msg.type === 'output_transcript' && msg.text) {
        appendTurn('elizabeth', msg.text);
        return;
      }

      if (msg.type === 'error') {
        if (msg.fatal) {
          activateOfflineFallback();
        }
      }
    };

    ws.onerror = () => {
      // Fallback handled in onclose
    };

    ws.onclose = () => {
      if (wsRef.current === ws) {
        wsRef.current = null;
      }
      if (!runningRef.current) return;
      if (transportRef.current !== 'offline_fallback') {
        activateOfflineFallback();
      }
    };
  }, [
    activateOfflineFallback,
    appendTurn,
    audioEngine,
    closeWebSocket,
    scheduleReturnToListening,
  ]);

  const startAssistant = useCallback(async () => {
    if (runningRef.current) return;
    if (isMainCallActive) {
      setErrorNotice(
        'End your active Talk to Liz call before starting WhatsApp AI Call Assistant.'
      );
      return;
    }
    if (!platform.micApiSupported) {
      setMicPermission('unsupported');
      setErrorNotice('Microphone capture is not supported in this browser.');
      return;
    }

    setErrorNotice(null);
    setMicContentionDetected(false);
    setState('mic_permission');

    try {
      await audioEngine.initPlaybackOnUserGesture();
      audioEngine.setVolume(settingsRef.current.volume);
      audioEngine.setSpeakerEnabled(true);
      audioEngine.setAudioRoute(audioRoute);
      if (selectedSinkId) {
        await audioEngine.setAudioOutputDeviceId(selectedSinkId);
      }

      runningRef.current = true;
      micStartedAtRef.current = Date.now();
      lastNonZeroMicAtRef.current = Date.now();

      audioEngine.setOnPlaybackChange((playing) => {
        if (!runningRef.current) return;
        if (transportRef.current !== 'online_live') return;
        isSpeakingRef.current = playing;
        if (playing) {
          if (processingTimerRef.current !== null) {
            window.clearTimeout(processingTimerRef.current);
            processingTimerRef.current = null;
          }
          if (feedbackGuardRef.current) {
            audioEngine.setMicMuted(true);
          }
          setState('speaking');
        } else {
          scheduleReturnToListening();
        }
      });

      audioEngine.setSpeechActivityListener((rms) => {
        if (!runningRef.current) return;
        if (rms > 0.0005) {
          lastNonZeroMicAtRef.current = Date.now();
          setMicContentionDetected(false);
        }
      });

      await audioEngine.startMicrophone(
        settingsRef.current.noiseSuppression,
        (base64Pcm16k) => {
          if (!runningRef.current) return;
          if (!canTransmitMicNow()) return;
          const ws = wsRef.current;
          if (
            transportRef.current === 'online_live' &&
            ws &&
            ws.readyState === WebSocket.OPEN
          ) {
            ws.send(JSON.stringify({ type: 'audio', data: base64Pcm16k }));
          }
        }
      );

      setMicPermission('granted');
      if (listenModeRef.current === 'push_to_talk') {
        audioEngine.setMicMuted(true);
      }

      const devices = await listAudioOutputDevices();
      setOutputDevices(devices);

      // Live meter + honest Android mic-contention detector
      meterTimerRef.current = window.setInterval(() => {
        if (!runningRef.current) return;
        const level =
          stateRef.current === 'speaking'
            ? audioEngine.getAudioEnergy('output')
            : audioEngine.getAudioEnergy('input');
        setMicLevel(level);

        const listeningOpen =
          (stateRef.current === 'listening' ||
            stateRef.current === 'processing') &&
          (listenModeRef.current === 'auto' || pttHoldingRef.current) &&
          !isSpeakingRef.current;

        if (
          listeningOpen &&
          Date.now() - micStartedAtRef.current > MIC_FLATLINE_WARN_MS &&
          Date.now() - lastNonZeroMicAtRef.current > MIC_FLATLINE_WARN_MS
        ) {
          setMicContentionDetected(true);
        }
      }, 90);

      setState('connecting');
      if (connectionModeRef.current === 'online') {
        connectOnlineLiveSession();
      } else {
        activateOfflineFallback();
      }
    } catch (err) {
      runningRef.current = false;
      const errName = err instanceof Error ? err.name : '';
      const isDenied =
        errName === 'NotAllowedError' || errName === 'PermissionDeniedError';
      if (isDenied) {
        setMicPermission('denied');
        setErrorNotice(
          'Microphone permission denied. Enable microphone access to let Elizabeth listen.'
        );
      } else {
        setErrorNotice(
          err instanceof Error
            ? err.message
            : 'Unable to access microphone while another call is active.'
        );
      }
      await stopAssistant();
    }
  }, [
    activateOfflineFallback,
    audioEngine,
    audioRoute,
    canTransmitMicNow,
    connectOnlineLiveSession,
    isMainCallActive,
    platform.micApiSupported,
    scheduleReturnToListening,
    selectedSinkId,
    stopAssistant,
  ]);

  const toggleAudioRoute = useCallback(() => {
    setAudioRoute((prev) => {
      const next: AudioRouteMode = prev === 'speaker' ? 'earpiece' : 'speaker';
      audioEngine.setAudioRoute(next);
      return next;
    });
  }, [audioEngine]);

  const selectOutputDevice = useCallback(
    async (deviceId: string) => {
      setSelectedSinkId(deviceId);
      await audioEngine.setAudioOutputDeviceId(deviceId);
    },
    [audioEngine]
  );

  const toggleFeedbackGuard = useCallback(() => {
    setFeedbackGuardEnabled((prev) => {
      const next = !prev;
      feedbackGuardRef.current = next;
      if (!next && runningRef.current) {
        echoGateUntilRef.current = 0;
        const shouldUnmute =
          listenModeRef.current === 'auto' || pttHoldingRef.current;
        audioEngine.setMicMuted(!shouldUnmute);
      }
      return next;
    });
  }, [audioEngine]);

  const updateListenMode = useCallback(
    (nextMode: WhatsAppListenMode) => {
      setListenMode(nextMode);
      listenModeRef.current = nextMode;
      setIsPttHolding(false);
      pttHoldingRef.current = false;
      if (!runningRef.current) return;
      if (nextMode === 'push_to_talk') {
        audioEngine.setMicMuted(true);
      } else if (!isSpeakingRef.current) {
        audioEngine.setMicMuted(false);
      }
    },
    [audioEngine]
  );

  const startPushToTalk = useCallback(() => {
    if (!runningRef.current || listenModeRef.current !== 'push_to_talk') return;
    if (isSpeakingRef.current) {
      audioEngine.interruptPlayback();
      offlineSpeech.stop();
      isSpeakingRef.current = false;
    }
    echoGateUntilRef.current = 0;
    setIsPttHolding(true);
    pttHoldingRef.current = true;
    audioEngine.setMicMuted(false);
    setState('listening');
  }, [audioEngine, offlineSpeech]);

  const stopPushToTalk = useCallback(() => {
    if (!runningRef.current || listenModeRef.current !== 'push_to_talk') return;
    setIsPttHolding(false);
    pttHoldingRef.current = false;
    audioEngine.setMicMuted(true);
    if (!isSpeakingRef.current && transportRef.current === 'online_live') {
      setState('processing');
      if (processingTimerRef.current !== null) {
        window.clearTimeout(processingTimerRef.current);
      }
      processingTimerRef.current = window.setTimeout(() => {
        processingTimerRef.current = null;
        if (
          runningRef.current &&
          !isSpeakingRef.current &&
          stateRef.current === 'processing'
        ) {
          setState('listening');
        }
      }, 4500);
    }
  }, [audioEngine]);

  const clearTranscript = useCallback(() => {
    transcriptRef.current = [];
    setTranscript([]);
  }, []);

  // Ensure playback stays unlocked when returning from WhatsApp
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'visible' && runningRef.current) {
        void audioEngine.initPlaybackOnUserGesture();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [audioEngine]);

  // Stop cleanly if a main LINK-AI call or screened Call Assistant call takes over
  useEffect(() => {
    if (isMainCallActive && runningRef.current) {
      void stopAssistant();
    }
  }, [isMainCallActive, stopAssistant]);

  // Stop cleanly on unmount so mic is never left held
  useEffect(() => {
    return () => {
      void stopAssistant();
    };
  }, [stopAssistant]);

  return {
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
    dismissError: () => setErrorNotice(null),
    transcript,
    platform,
    startAssistant,
    stopAssistant,
    toggleAudioRoute,
    selectOutputDevice,
    toggleFeedbackGuard,
    updateListenMode,
    startPushToTalk,
    stopPushToTalk,
    clearTranscript,
  };
}
