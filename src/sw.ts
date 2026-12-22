import { CacheableResponsePlugin } from 'workbox-cacheable-response';
import { clientsClaim } from 'workbox-core';
import { ExpirationPlugin } from 'workbox-expiration';
import {
  cleanupOutdatedCaches,
  createHandlerBoundToURL,
  precacheAndRoute,
} from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { CacheFirst, NetworkOnly } from 'workbox-strategies';

interface SwWindowClient {
  url: string;
  focused?: boolean;
  focus?: () => Promise<SwWindowClient>;
  postMessage: (message: unknown) => void;
}

interface SwExtendableEvent {
  waitUntil: (promise: Promise<unknown>) => void;
}

interface SwMessageEvent extends SwExtendableEvent {
  data?: { type?: string };
}

interface SwNotificationEvent extends SwExtendableEvent {
  notification: Notification & {
    data?: { callId?: string; lineId?: string };
  };
  action: string;
}

interface SwScope {
  __WB_MANIFEST: Array<string | { url: string; revision: string | null }>;
  skipWaiting: () => Promise<void>;
  clients: {
    matchAll: (opts: {
      type: 'window';
      includeUncontrolled?: boolean;
    }) => Promise<SwWindowClient[]>;
    openWindow?: (url: string) => Promise<SwWindowClient | null>;
  };
  addEventListener: (
    type: string,
    listener: (event: never) => void
  ) => void;
}

const swScope = self as unknown as SwScope;

void swScope.skipWaiting();
clientsClaim();

cleanupOutdatedCaches();
// Keep `self.__WB_MANIFEST` verbatim so Workbox injectManifest finds the injection point.
precacheAndRoute((self as unknown as SwScope).__WB_MANIFEST);

registerRoute(
  new NavigationRoute(createHandlerBoundToURL('/index.html'), {
    denylist: [/^\/api\//, /^\/live/, /^\/assistant-ws/],
  })
);

registerRoute(/\/api\/.*/i, new NetworkOnly());

registerRoute(
  /^https:\/\/fonts\.googleapis\.com\/.*/i,
  new CacheFirst({
    cacheName: 'google-fonts-cache',
    plugins: [
      new ExpirationPlugin({
        maxEntries: 10,
        maxAgeSeconds: 60 * 60 * 24 * 365,
      }),
      new CacheableResponsePlugin({
        statuses: [0, 200],
      }),
    ],
  })
);

registerRoute(
  /^https:\/\/fonts\.gstatic\.com\/.*/i,
  new CacheFirst({
    cacheName: 'gstatic-fonts-cache',
    plugins: [
      new ExpirationPlugin({
        maxEntries: 10,
        maxAgeSeconds: 60 * 60 * 24 * 365,
      }),
      new CacheableResponsePlugin({
        statuses: [0, 200],
      }),
    ],
  })
);

registerRoute(
  /^https:\/\/(huggingface\.co|cdn-lfs.*\.huggingface\.co|cdn\.jsdelivr\.net)\/.*/i,
  new CacheFirst({
    cacheName: 'offline-ai-models-cache',
    plugins: [
      new ExpirationPlugin({
        maxEntries: 64,
        maxAgeSeconds: 60 * 60 * 24 * 365,
      }),
      new CacheableResponsePlugin({
        statuses: [0, 200],
      }),
    ],
  })
);

self.addEventListener('message', (rawEvent: Event) => {
  const event = rawEvent as unknown as SwMessageEvent;
  if (event.data && event.data.type === 'SKIP_WAITING') {
    void swScope.skipWaiting();
  }
});

self.addEventListener('notificationclick', (rawEvent: Event) => {
  const event = rawEvent as unknown as SwNotificationEvent;
  event.notification.close();
  const action = event.action || 'focus';
  const callId = event.notification.data?.callId || '';

  event.waitUntil(
    (async () => {
      const windowClients = await swScope.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });

      const primary =
        windowClients.find(
          (client) => client.url.includes('/') && !client.url.includes('caller=')
        ) ?? windowClients[0];

      if (primary) {
        if (primary.focus) {
          await primary.focus();
        }
        primary.postMessage({
          type: 'ASSISTANT_CALL_ACTION',
          action,
          callId,
        });
        return;
      }

      if (swScope.clients.openWindow) {
        const query = new URLSearchParams();
        if (action && action !== 'focus') {
          query.set('assistantAction', action);
        }
        if (callId) {
          query.set('callId', callId);
        }
        const suffix = query.toString() ? `/?${query.toString()}` : '/';
        await swScope.clients.openWindow(suffix);
      }
    })()
  );
});
