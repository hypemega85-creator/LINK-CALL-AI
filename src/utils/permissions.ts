import type {
  AssistantPermissionsState,
  AudioOutputDeviceInfo,
} from '../types/assistant';

export async function listAudioOutputDevices(): Promise<AudioOutputDeviceInfo[]> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.mediaDevices ||
    typeof navigator.mediaDevices.enumerateDevices !== 'function'
  ) {
    return [];
  }
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter((d) => d.kind === 'audiooutput')
      .map((d, idx) => ({
        deviceId: d.deviceId,
        label: d.label || `Audio Output ${idx + 1}`,
      }));
  } catch {
    return [];
  }
}

export function isOutputSinkSupported(): boolean {
  if (typeof window === 'undefined') return false;
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!Ctx) return false;
  return typeof (Ctx.prototype as { setSinkId?: unknown }).setSinkId === 'function';
}

export async function inspectAssistantPermissions(): Promise<AssistantPermissionsState> {
  let microphone: AssistantPermissionsState['microphone'] = 'unknown';

  if (typeof navigator !== 'undefined' && navigator.permissions?.query) {
    try {
      const micStatus = await navigator.permissions.query({
        name: 'microphone' as PermissionName,
      });
      microphone = micStatus.state;
    } catch {
      microphone = 'unknown';
    }
  }

  const notifications: AssistantPermissionsState['notifications'] =
    typeof Notification === 'undefined'
      ? 'unsupported'
      : Notification.permission;

  const outputDevices = await listAudioOutputDevices();

  return {
    microphone,
    notifications,
    speakerSinkSupported: isOutputSinkSupported(),
    outputDevices,
  };
}

export async function requestMicrophonePermission(): Promise<
  'granted' | 'denied'
> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.mediaDevices?.getUserMedia
  ) {
    return 'denied';
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    for (const track of stream.getTracks()) {
      track.stop();
    }
    return 'granted';
  } catch {
    return 'denied';
  }
}

export async function requestNotificationPermission(): Promise<
  NotificationPermission | 'unsupported'
> {
  if (typeof Notification === 'undefined') {
    return 'unsupported';
  }
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

export async function showIncomingCallNotification(params: {
  callId: string;
  callerName: string;
  callerNumber: string;
  autoAnswerEnabled: boolean;
}): Promise<void> {
  if (
    typeof Notification === 'undefined' ||
    Notification.permission !== 'granted'
  ) {
    return;
  }

  const title = `Incoming Call · ${params.callerName}`;
  const body = params.autoAnswerEnabled
    ? `${params.callerNumber} — Elizabeth can answer & screen this call`
    : `${params.callerNumber} — Tap to let Elizabeth answer or pick up`;

  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg && typeof reg.showNotification === 'function') {
        await reg.showNotification(title, {
          body,
          icon: '/pwa-192x192.png',
          badge: '/pwa-192x192.png',
          tag: `link-ai-call-${params.callId}`,
          requireInteraction: true,
          vibrate: [240, 120, 240, 120, 240],
          data: { callId: params.callId },
          actions: [
            { action: 'answer-ai', title: 'Elizabeth Answer' },
            { action: 'take-over', title: 'Take Over' },
            { action: 'decline', title: 'Decline' },
          ],
        } as NotificationOptions);
        return;
      }
    }
    new Notification(title, {
      body,
      icon: '/pwa-192x192.png',
      tag: `link-ai-call-${params.callId}`,
      requireInteraction: true,
    });
  } catch {
    // Ignore browser notification failure when restricted
  }
}

export async function closeCallNotification(callId: string): Promise<void> {
  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg && typeof reg.getNotifications === 'function') {
        const list = await reg.getNotifications({
          tag: `link-ai-call-${callId}`,
        });
        for (const n of list) {
          n.close();
        }
      }
    }
  } catch {
    // ignore
  }
}
