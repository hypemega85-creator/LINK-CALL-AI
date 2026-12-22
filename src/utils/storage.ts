import { DEFAULT_SETTINGS, STORAGE_KEYS } from '../config/defaults';
import { sanitizeEnvironmentId } from '../config/environments';
import type {
  AppSettings,
  CallRecord,
  RelationshipState,
  UserProfile,
} from '../types/call';
import {
  computeRelationshipStage,
  createInitialRelationshipState,
} from './relationshipEngine';

const PROFILES_KEY = 'link_ai_profiles_v1';
const ACTIVE_PROFILE_KEY = 'link_ai_active_profile_v1';
const DEFAULT_PROFILE_ID = 'default';

function profileKey(profileId: string, suffix: string): string {
  const safeId = profileId.replace(/[^a-zA-Z0-9_-]/g, '') || DEFAULT_PROFILE_ID;
  return `link_ai_u_${safeId}_${suffix}`;
}

async function sha256Hex(input: string): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const encoded = new TextEncoder().encode(input);
    const digest = await crypto.subtle.digest('SHA-256', encoded);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  // Fallback deterministic digest if Web Crypto subtle is unavailable in plain HTTP contexts
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function generateSalt(): string {
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    const bytes = new Uint8Array(12);
    crypto.getRandomValues(bytes);
    return Array.from(bytes)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return `${Date.now().toString(16)}${Math.random().toString(16).slice(2, 10)}`;
}

function ensureMigratedProfiles(): UserProfile[] {
  try {
    const raw = localStorage.getItem(PROFILES_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.filter(
          (p): p is UserProfile =>
            Boolean(p) && typeof p.id === 'string' && typeof p.name === 'string'
        );
      }
    }

    // One-time migration from legacy single-user storage into isolated 'default' profile
    const defaultProfile: UserProfile = {
      id: DEFAULT_PROFILE_ID,
      name: 'My Profile',
      createdAt: Date.now(),
    };

    const legacyMap: Array<[string, string]> = [
      [STORAGE_KEYS.settings, 'settings'],
      [STORAGE_KEYS.history, 'history'],
      [STORAGE_KEYS.userMemory, 'memory'],
      [STORAGE_KEYS.offlineKnowledge, 'knowledge'],
    ];
    for (const [legacyKey, suffix] of legacyMap) {
      const val = localStorage.getItem(legacyKey);
      if (val && !localStorage.getItem(profileKey(DEFAULT_PROFILE_ID, suffix))) {
        localStorage.setItem(profileKey(DEFAULT_PROFILE_ID, suffix), val);
      }
    }

    // Detect if a caller name was already saved to label the initial profile nicely
    try {
      const memRaw = localStorage.getItem(profileKey(DEFAULT_PROFILE_ID, 'memory'));
      if (memRaw) {
        const mems = JSON.parse(memRaw) as unknown[];
        const nameEntry = Array.isArray(mems)
          ? mems.find(
              (m): m is string =>
                typeof m === 'string' && /^Caller's name is /i.test(m)
            )
          : undefined;
        if (nameEntry) {
          defaultProfile.name =
            nameEntry.replace(/^Caller's name is /i, '').trim().slice(0, 28) ||
            'My Profile';
        }
      }
    } catch {
      // ignore
    }

    const profiles = [defaultProfile];
    localStorage.setItem(PROFILES_KEY, JSON.stringify(profiles));
    localStorage.setItem(ACTIVE_PROFILE_KEY, DEFAULT_PROFILE_ID);
    return profiles;
  } catch {
    return [
      {
        id: DEFAULT_PROFILE_ID,
        name: 'My Profile',
        createdAt: Date.now(),
      },
    ];
  }
}

export function loadProfiles(): UserProfile[] {
  return ensureMigratedProfiles();
}

export function saveProfiles(profiles: UserProfile[]): void {
  try {
    localStorage.setItem(PROFILES_KEY, JSON.stringify(profiles.slice(0, 12)));
  } catch {
    // Ignore storage quota errors
  }
}

export function getActiveProfileId(): string {
  const profiles = ensureMigratedProfiles();
  try {
    const saved = localStorage.getItem(ACTIVE_PROFILE_KEY);
    if (saved && profiles.some((p) => p.id === saved)) {
      return saved;
    }
  } catch {
    // ignore
  }
  return profiles[0]?.id ?? DEFAULT_PROFILE_ID;
}

export function setActiveProfileId(profileId: string): void {
  try {
    localStorage.setItem(ACTIVE_PROFILE_KEY, profileId);
  } catch {
    // ignore
  }
}

export function createUserProfile(name: string): {
  profiles: UserProfile[];
  created: UserProfile;
} {
  const profiles = ensureMigratedProfiles();
  const cleanName = name.trim().slice(0, 28) || `User ${profiles.length + 1}`;
  const id = `u_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const created: UserProfile = {
    id,
    name: cleanName,
    createdAt: Date.now(),
  };
  const updated = [...profiles, created].slice(0, 12);
  saveProfiles(updated);
  setActiveProfileId(created.id);
  saveRelationshipState(createInitialRelationshipState(), created.id);
  return { profiles: updated, created };
}

export function deleteUserProfile(profileId: string): {
  profiles: UserProfile[];
  nextActiveId: string;
} {
  const profiles = ensureMigratedProfiles();
  if (profiles.length <= 1) {
    return { profiles, nextActiveId: profiles[0].id };
  }
  const filtered = profiles.filter((p) => p.id !== profileId);
  saveProfiles(filtered);
  try {
    for (const suffix of ['settings', 'history', 'memory', 'knowledge', 'relationship']) {
      localStorage.removeItem(profileKey(profileId, suffix));
    }
  } catch {
    // ignore
  }
  const currentActive = getActiveProfileId();
  const nextActiveId =
    currentActive === profileId ? filtered[0].id : currentActive;
  setActiveProfileId(nextActiveId);
  return { profiles: filtered, nextActiveId };
}

export async function setProfilePin(
  profileId: string,
  pin: string | null
): Promise<UserProfile[]> {
  const profiles = ensureMigratedProfiles();
  const updated: UserProfile[] = [];
  for (const p of profiles) {
    if (p.id !== profileId) {
      updated.push(p);
      continue;
    }
    if (!pin || !pin.trim()) {
      const { pinSalt: _s, pinHash: _h, ...rest } = p;
      updated.push(rest);
    } else {
      const salt = generateSalt();
      const hash = await sha256Hex(`${salt}:${pin.trim()}`);
      updated.push({ ...p, pinSalt: salt, pinHash: hash });
    }
  }
  saveProfiles(updated);
  return updated;
}

export async function verifyProfilePin(
  profile: UserProfile,
  candidatePin: string
): Promise<boolean> {
  if (!profile.pinHash || !profile.pinSalt) return true;
  const computed = await sha256Hex(`${profile.pinSalt}:${candidatePin.trim()}`);
  return computed === profile.pinHash;
}

export function loadSettings(profileId = getActiveProfileId()): AppSettings {
  try {
    const raw =
      localStorage.getItem(profileKey(profileId, 'settings')) ??
      (profileId === DEFAULT_PROFILE_ID
        ? localStorage.getItem(STORAGE_KEYS.settings)
        : null);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return {
      voiceId: DEFAULT_SETTINGS.voiceId,
      personaId: DEFAULT_SETTINGS.personaId,
      volume:
        typeof parsed.volume === 'number' && Number.isFinite(parsed.volume)
          ? Math.min(100, Math.max(0, Math.round(parsed.volume)))
          : DEFAULT_SETTINGS.volume,
      environmentId: sanitizeEnvironmentId(parsed.environmentId),
      environmentVolume:
        typeof parsed.environmentVolume === 'number' &&
        Number.isFinite(parsed.environmentVolume)
          ? Math.min(100, Math.max(0, Math.round(parsed.environmentVolume)))
          : DEFAULT_SETTINGS.environmentVolume,
      autoGreet:
        typeof parsed.autoGreet === 'boolean'
          ? parsed.autoGreet
          : DEFAULT_SETTINGS.autoGreet,
      noiseSuppression:
        typeof parsed.noiseSuppression === 'boolean'
          ? parsed.noiseSuppression
          : DEFAULT_SETTINGS.noiseSuppression,
      showLiveCaptions: false,
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(
  settings: AppSettings,
  profileId = getActiveProfileId()
): void {
  try {
    localStorage.setItem(
      profileKey(profileId, 'settings'),
      JSON.stringify(settings)
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function loadCallHistory(profileId = getActiveProfileId()): CallRecord[] {
  try {
    const raw =
      localStorage.getItem(profileKey(profileId, 'history')) ??
      (profileId === DEFAULT_PROFILE_ID
        ? localStorage.getItem(STORAGE_KEYS.history)
        : null);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed as CallRecord[];
  } catch {
    return [];
  }
}

export function saveCallHistory(
  records: CallRecord[],
  profileId = getActiveProfileId()
): void {
  try {
    localStorage.setItem(
      profileKey(profileId, 'history'),
      JSON.stringify(records.slice(0, 50))
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function loadUserMemories(profileId = getActiveProfileId()): string[] {
  try {
    const raw =
      localStorage.getItem(profileKey(profileId, 'memory')) ??
      (profileId === DEFAULT_PROFILE_ID
        ? localStorage.getItem(STORAGE_KEYS.userMemory)
        : null);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((m): m is string => typeof m === 'string').slice(0, 20);
  } catch {
    return [];
  }
}

export function saveUserMemories(
  memories: string[],
  profileId = getActiveProfileId()
): void {
  try {
    localStorage.setItem(
      profileKey(profileId, 'memory'),
      JSON.stringify(memories.slice(0, 20))
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function loadOfflineKnowledge(
  profileId = getActiveProfileId()
): string[] {
  try {
    const raw =
      localStorage.getItem(profileKey(profileId, 'knowledge')) ??
      (profileId === DEFAULT_PROFILE_ID
        ? localStorage.getItem(STORAGE_KEYS.offlineKnowledge)
        : null);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((k): k is string => typeof k === 'string').slice(0, 40);
  } catch {
    return [];
  }
}

export function saveOfflineKnowledge(
  items: string[],
  profileId = getActiveProfileId()
): void {
  try {
    localStorage.setItem(
      profileKey(profileId, 'knowledge'),
      JSON.stringify(items.slice(0, 40))
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function loadRelationshipState(
  profileId = getActiveProfileId()
): RelationshipState {
  try {
    const raw = localStorage.getItem(profileKey(profileId, 'relationship'));
    if (!raw) return createInitialRelationshipState();
    const parsed = JSON.parse(raw) as Partial<RelationshipState>;
    const score =
      typeof parsed.affectionScore === 'number' &&
      Number.isFinite(parsed.affectionScore)
        ? Math.min(100, Math.max(0, Math.round(parsed.affectionScore)))
        : 12;
    return {
      affectionScore: score,
      stage: computeRelationshipStage(score),
      callsTogether:
        typeof parsed.callsTogether === 'number' ? parsed.callsTogether : 0,
      totalTurns:
        typeof parsed.totalTurns === 'number' ? parsed.totalTurns : 0,
      romanticProposalsCount:
        typeof parsed.romanticProposalsCount === 'number'
          ? parsed.romanticProposalsCount
          : 0,
      lastMood:
        parsed.lastMood === 'warm' ||
        parsed.lastMood === 'playful' ||
        parsed.lastMood === 'shy' ||
        parsed.lastMood === 'tender' ||
        parsed.lastMood === 'upset' ||
        parsed.lastMood === 'softening'
          ? parsed.lastMood
          : 'warm',
      upsetReason:
        typeof parsed.upsetReason === 'string' ? parsed.upsetReason : undefined,
      updatedAt:
        typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
    };
  } catch {
    return createInitialRelationshipState();
  }
}

export function saveRelationshipState(
  state: RelationshipState,
  profileId = getActiveProfileId()
): void {
  try {
    localStorage.setItem(
      profileKey(profileId, 'relationship'),
      JSON.stringify(state)
    );
  } catch {
    // Ignore storage quota errors
  }
}
