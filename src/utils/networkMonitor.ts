import { useCallback, useEffect, useRef, useState } from 'react';
import { apiUrl } from '../config/runtimeConfig';
import type { ConnectionMode } from '../types/call';

const PROBE_INTERVAL_ONLINE_MS = 15_000;
const PROBE_INTERVAL_OFFLINE_MS = 5_000;
const PROBE_TIMEOUT_MS = 2_800;

export async function probeServerConnectivity(): Promise<boolean> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return false;
  }

  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);

  try {
    const res = await fetch(apiUrl(`/api/health?t=${Date.now()}`), {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!res.ok) return false;
    const data = (await res.json()) as { ok?: boolean; configured?: boolean };
    return Boolean(data?.ok && data?.configured);
  } catch {
    return false;
  } finally {
    window.clearTimeout(timeout);
  }
}

export function useConnectionMode() {
  const [mode, setMode] = useState<ConnectionMode>(() =>
    typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'online'
  );
  const modeRef = useRef<ConnectionMode>(mode);
  const probingRef = useRef(false);

  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);

  const checkNow = useCallback(async (): Promise<ConnectionMode> => {
    if (probingRef.current) return modeRef.current;
    probingRef.current = true;
    try {
      const reachable = await probeServerConnectivity();
      const next: ConnectionMode = reachable ? 'online' : 'offline';
      modeRef.current = next;
      setMode(next);
      return next;
    } finally {
      probingRef.current = false;
    }
  }, []);

  const markOffline = useCallback(() => {
    modeRef.current = 'offline';
    setMode('offline');
  }, []);

  useEffect(() => {
    void checkNow();

    const handleOnline = () => {
      void checkNow();
    };
    const handleOffline = () => {
      markOffline();
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void checkNow();
      }
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    document.addEventListener('visibilitychange', handleVisibility);

    let timerId = 0;
    const scheduleNext = () => {
      const delay =
        modeRef.current === 'offline'
          ? PROBE_INTERVAL_OFFLINE_MS
          : PROBE_INTERVAL_ONLINE_MS;
      timerId = window.setTimeout(() => {
        void checkNow().finally(scheduleNext);
      }, delay);
    };
    scheduleNext();

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.clearTimeout(timerId);
    };
  }, [checkNow, markOffline]);

  return {
    connectionMode: mode,
    checkConnectivityNow: checkNow,
    markOffline,
  };
}
