/**
 * Runtime endpoint resolver supporting both:
 * 1) Same-origin full-stack deployment (Cloud Run / Railway / Render / VPS running server.ts)
 * 2) Split Vercel frontend deployment pointing to a persistent Node/WebSocket backend via VITE_BACKEND_URL
 */
function normalizeBaseUrl(raw?: string): string {
  if (!raw || typeof raw !== 'string') return '';
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return '';
    }
    return parsed.origin + parsed.pathname.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export const BACKEND_BASE_URL = normalizeBaseUrl(
  import.meta.env.VITE_BACKEND_URL
);

export function apiUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return BACKEND_BASE_URL ? `${BACKEND_BASE_URL}${normalizedPath}` : normalizedPath;
}

export function wsUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  if (BACKEND_BASE_URL) {
    const parsed = new URL(BACKEND_BASE_URL);
    const wsProtocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${wsProtocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, '')}${normalizedPath}`;
  }
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}${normalizedPath}`;
}
