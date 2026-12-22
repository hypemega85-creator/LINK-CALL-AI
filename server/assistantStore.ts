import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type {
  AssistantCallRecord,
  AssistantGreetingStyle,
  AssistantSettings,
} from '../src/types/assistant.ts';

interface PersistedAssistantState {
  version: 1;
  lineId: string;
  ownerTokenHash: string;
  ownerClaimed: boolean;
  bridgeSecretHash: string;
  bridgeSecretPreview: string;
  settings: AssistantSettings;
  calls: AssistantCallRecord[];
}

const DATA_DIR = path.resolve(process.cwd(), '.data');
const DATA_FILE = path.join(DATA_DIR, 'link-ai-assistant.json');
const MAX_STORED_CALLS = 100;

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function timingSafeHexEquals(aHex: string, bHex: string): boolean {
  if (!aHex || !bHex || aHex.length !== bHex.length) return false;
  try {
    const a = Buffer.from(aHex, 'hex');
    const b = Buffer.from(bHex, 'hex');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

function generateLineId(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(6);
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += alphabet[bytes[i] % alphabet.length];
  }
  return `LNK-${code}`;
}

function generateSecretHex(byteLen = 24): string {
  return crypto.randomBytes(byteLen).toString('hex');
}

function defaultSettings(): AssistantSettings {
  return {
    ownerName: 'User',
    autoAnswerEnabled: false,
    autoAnswerDelaySec: 4,
    screenUnknownOnly: false,
    trustedCallers: [],
    greetingStyle: 'warm',
  };
}

function sanitizeGreetingStyle(raw: unknown): AssistantGreetingStyle {
  if (raw === 'concise' || raw === 'screening' || raw === 'warm') {
    return raw;
  }
  return 'warm';
}

export function sanitizeAssistantSettings(
  input: Partial<AssistantSettings>,
  fallback: AssistantSettings
): AssistantSettings {
  const ownerName =
    typeof input.ownerName === 'string' && input.ownerName.trim().length > 0
      ? input.ownerName.trim().slice(0, 40)
      : fallback.ownerName;

  const autoAnswerEnabled =
    typeof input.autoAnswerEnabled === 'boolean'
      ? input.autoAnswerEnabled
      : fallback.autoAnswerEnabled;

  const delayRaw = Number(input.autoAnswerDelaySec);
  const autoAnswerDelaySec = Number.isFinite(delayRaw)
    ? Math.min(20, Math.max(0, Math.round(delayRaw)))
    : fallback.autoAnswerDelaySec;

  const screenUnknownOnly =
    typeof input.screenUnknownOnly === 'boolean'
      ? input.screenUnknownOnly
      : fallback.screenUnknownOnly;

  const trustedCallers = Array.isArray(input.trustedCallers)
    ? Array.from(
        new Set(
          input.trustedCallers
            .filter((item): item is string => typeof item === 'string')
            .map((item) => item.trim().slice(0, 48))
            .filter((item) => item.length > 0)
        )
      ).slice(0, 40)
    : fallback.trustedCallers;

  const greetingStyle =
    input.greetingStyle !== undefined
      ? sanitizeGreetingStyle(input.greetingStyle)
      : fallback.greetingStyle;

  return {
    ownerName,
    autoAnswerEnabled,
    autoAnswerDelaySec,
    screenUnknownOnly,
    trustedCallers,
    greetingStyle,
  };
}

class AssistantStore {
  private state: PersistedAssistantState;

  constructor() {
    this.state = this.loadOrInitialize();
  }

  private ensureDataDir(): void {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
    }
  }

  private persist(): void {
    this.ensureDataDir();
    const tmpPath = `${DATA_FILE}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(this.state, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    });
    fs.renameSync(tmpPath, DATA_FILE);
  }

  private loadOrInitialize(): PersistedAssistantState {
    this.ensureDataDir();
    if (fs.existsSync(DATA_FILE)) {
      try {
        const raw = fs.readFileSync(DATA_FILE, 'utf8');
        const parsed = JSON.parse(raw) as Partial<PersistedAssistantState>;
        if (
          parsed &&
          typeof parsed.lineId === 'string' &&
          typeof parsed.ownerTokenHash === 'string' &&
          typeof parsed.bridgeSecretHash === 'string'
        ) {
          return {
            version: 1,
            lineId: parsed.lineId,
            ownerTokenHash: parsed.ownerTokenHash,
            ownerClaimed: Boolean(parsed.ownerClaimed),
            bridgeSecretHash: parsed.bridgeSecretHash,
            bridgeSecretPreview:
              typeof parsed.bridgeSecretPreview === 'string'
                ? parsed.bridgeSecretPreview
                : '••••',
            settings: sanitizeAssistantSettings(
              parsed.settings ?? {},
              defaultSettings()
            ),
            calls: Array.isArray(parsed.calls)
              ? parsed.calls.slice(0, MAX_STORED_CALLS)
              : [],
          };
        }
      } catch {
        // Reinitialize cleanly if corrupted
      }
    }

    const initialOwnerToken = generateSecretHex(24);
    const initialBridgeSecret = generateSecretHex(24);
    const initial: PersistedAssistantState = {
      version: 1,
      lineId: generateLineId(),
      ownerTokenHash: sha256Hex(initialOwnerToken),
      ownerClaimed: false,
      bridgeSecretHash: sha256Hex(initialBridgeSecret),
      bridgeSecretPreview: `${initialBridgeSecret.slice(0, 6)}…${initialBridgeSecret.slice(-4)}`,
      settings: defaultSettings(),
      calls: [],
    };
    this.state = initial;
    this.persist();
    return initial;
  }

  getLineId(): string {
    return this.state.lineId;
  }

  getSettings(): AssistantSettings {
    return { ...this.state.settings };
  }

  getCalls(): AssistantCallRecord[] {
    return [...this.state.calls];
  }

  getBridgeSecretPreview(): string {
    return this.state.bridgeSecretPreview;
  }

  isOwnerClaimed(): boolean {
    return this.state.ownerClaimed;
  }

  claimInitialOwner(): { ownerToken: string; bridgeSecret: string } {
    const ownerToken = generateSecretHex(24);
    const bridgeSecret = generateSecretHex(24);
    this.state.ownerTokenHash = sha256Hex(ownerToken);
    this.state.ownerClaimed = true;
    this.state.bridgeSecretHash = sha256Hex(bridgeSecret);
    this.state.bridgeSecretPreview = `${bridgeSecret.slice(0, 6)}…${bridgeSecret.slice(-4)}`;
    this.persist();
    return { ownerToken, bridgeSecret };
  }

  verifyOwnerToken(token?: string | null): boolean {
    if (!token || typeof token !== 'string') return false;
    return timingSafeHexEquals(sha256Hex(token.trim()), this.state.ownerTokenHash);
  }

  verifyBridgeSecret(secret?: string | null): boolean {
    if (!secret || typeof secret !== 'string') return false;
    return timingSafeHexEquals(
      sha256Hex(secret.trim()),
      this.state.bridgeSecretHash
    );
  }

  issueTokenFromBridgeSecret(secret: string): string | null {
    if (!this.verifyBridgeSecret(secret)) return null;
    const ownerToken = generateSecretHex(24);
    this.state.ownerTokenHash = sha256Hex(ownerToken);
    this.state.ownerClaimed = true;
    this.persist();
    return ownerToken;
  }

  resetPersonalLine(): {
    lineId: string;
    ownerToken: string;
    bridgeSecret: string;
  } {
    const ownerToken = generateSecretHex(24);
    const bridgeSecret = generateSecretHex(24);
    const lineId = generateLineId();
    this.state.lineId = lineId;
    this.state.ownerTokenHash = sha256Hex(ownerToken);
    this.state.ownerClaimed = true;
    this.state.bridgeSecretHash = sha256Hex(bridgeSecret);
    this.state.bridgeSecretPreview = `${bridgeSecret.slice(0, 6)}…${bridgeSecret.slice(-4)}`;
    this.persist();
    return { lineId, ownerToken, bridgeSecret };
  }

  rotateBridgeSecret(): { bridgeSecret: string; preview: string } {
    const bridgeSecret = generateSecretHex(24);
    const preview = `${bridgeSecret.slice(0, 6)}…${bridgeSecret.slice(-4)}`;
    this.state.bridgeSecretHash = sha256Hex(bridgeSecret);
    this.state.bridgeSecretPreview = preview;
    this.persist();
    return { bridgeSecret, preview };
  }

  updateSettings(patch: Partial<AssistantSettings>): AssistantSettings {
    this.state.settings = sanitizeAssistantSettings(patch, this.state.settings);
    this.persist();
    return this.getSettings();
  }

  saveCallRecord(record: AssistantCallRecord): AssistantCallRecord[] {
    const withoutExisting = this.state.calls.filter((c) => c.id !== record.id);
    this.state.calls = [record, ...withoutExisting].slice(0, MAX_STORED_CALLS);
    this.persist();
    return this.getCalls();
  }

  deleteCallRecord(callId: string): AssistantCallRecord[] {
    this.state.calls = this.state.calls.filter((c) => c.id !== callId);
    this.persist();
    return this.getCalls();
  }

  clearCallRecords(): void {
    this.state.calls = [];
    this.persist();
  }

  isCallerTrusted(callerName: string, callerNumber: string): boolean {
    if (this.state.settings.trustedCallers.length === 0) return false;
    const normalizedName = callerName.trim().toLowerCase();
    const normalizedNum = callerNumber.replace(/[^0-9a-z]/gi, '').toLowerCase();
    return this.state.settings.trustedCallers.some((entry) => {
      const cleanEntry = entry.trim().toLowerCase();
      if (!cleanEntry) return false;
      if (normalizedName && normalizedName.includes(cleanEntry)) return true;
      const entryDigits = cleanEntry.replace(/[^0-9a-z]/gi, '');
      return Boolean(entryDigits && normalizedNum && normalizedNum.includes(entryDigits));
    });
  }
}

export const assistantStore = new AssistantStore();
