import fs from 'fs';
import path from 'path';
import zlib from 'zlib';

export interface CompanionFeatureItem {
  id: string;
  label: string;
  detail: string;
}

export interface CompanionFileEntry {
  path: string;
  bytes: number;
}

const COMPANION_ROOT = path.resolve(process.cwd(), 'android-companion');

export const ANDROID_COMPANION_FEATURES: CompanionFeatureItem[] = [
  {
    id: 'background_listening',
    label: 'Background Listening',
    detail:
      'Persistent foreground voice service with wake lock and notification controls.',
  },
  {
    id: 'two_way_voice',
    label: 'Two-Way Voice',
    detail:
      'Real-time 16 kHz microphone streaming and 24 kHz natural Elizabeth audio playback.',
  },
  {
    id: 'instant_interruption',
    label: 'Instant Interruption',
    detail:
      'Immediate playback flush when you speak over her or tap the voice orb.',
  },
  {
    id: 'bluetooth_routing',
    label: 'Bluetooth Headset',
    detail:
      'Automatic SCO and BLE Audio headset routing with speaker and earpiece toggle.',
  },
  {
    id: 'auto_reconnect',
    label: 'Auto-Reconnect',
    detail:
      'Network-aware reconnection with exponential backoff and live session resumption.',
  },
  {
    id: 'memory_sync',
    label: 'Voice & Memory',
    detail:
      'Uses Elizabeth’s voice, personality, bank office context, and persistent local memory.',
  },
  {
    id: 'whatsapp_call_detection',
    label: 'Call Detection (Optional)',
    detail:
      'Opt-in NotificationListenerService shows incoming/active WhatsApp call status only—never reads private messages or bypasses Android audio limits.',
  },
];

function collectFiles(dir: string, relBase = ''): CompanionFileEntry[] {
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const results: CompanionFileEntry[] = [];

  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === 'build') continue;
    const full = path.join(dir, entry.name);
    const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      results.push(...collectFiles(full, rel));
    } else if (entry.isFile()) {
      const stat = fs.statSync(full);
      results.push({ path: rel, bytes: stat.size });
    }
  }
  return results.sort((a, b) => a.path.localeCompare(b.path));
}

export function getAndroidCompanionManifest(): {
  projectName: string;
  minSdk: number;
  targetSdk: number;
  totalBytes: number;
  files: CompanionFileEntry[];
  features: CompanionFeatureItem[];
} {
  const files = collectFiles(COMPANION_ROOT);
  const totalBytes = files.reduce((acc, f) => acc + f.bytes, 0);
  return {
    projectName: 'Elizabeth',
    minSdk: 29,
    targetSdk: 35,
    totalBytes,
    files,
    features: ANDROID_COMPANION_FEATURES,
  };
}

// Precomputed CRC32 table for pure-Node ZIP export (zero extra dependencies)
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function buildAndroidCompanionZip(): Buffer {
  const files = collectFiles(COMPANION_ROOT);
  const localChunks: Buffer[] = [];
  const centralChunks: Buffer[] = [];
  let offset = 0;

  for (const f of files) {
    const fullPath = path.resolve(COMPANION_ROOT, f.path);
    if (!fullPath.startsWith(COMPANION_ROOT)) continue;

    const rawData = fs.readFileSync(fullPath);
    const compressed = zlib.deflateRawSync(rawData, { level: 6 });
    const nameBuf = Buffer.from(`elizabeth-android-companion/${f.path}`, 'utf8');
    const fileCrc = crc32(rawData);

    // Local file header (30 bytes + filename)
    const localHeader = Buffer.allocUnsafe(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0, 6); // flags
    localHeader.writeUInt16LE(8, 8); // deflate
    localHeader.writeUInt16LE(0, 10); // mod time
    localHeader.writeUInt16LE(0x5421, 12); // mod date
    localHeader.writeUInt32LE(fileCrc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(rawData.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localChunks.push(localHeader, nameBuf, compressed);

    // Central directory header (46 bytes + filename)
    const centralHeader = Buffer.allocUnsafe(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0x5421, 14);
    centralHeader.writeUInt32LE(fileCrc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(rawData.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralChunks.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralBuf = Buffer.concat(centralChunks);
  const eocd = Buffer.allocUnsafe(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, centralBuf, eocd]);
}
