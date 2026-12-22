import type { EnvironmentId } from '../config/environments';

export type CallStatus =
  | 'idle'
  | 'connecting'
  | 'reconnecting'
  | 'listening'
  | 'talking'
  | 'ended'
  | 'error';

export type ConnectionMode = 'online' | 'offline';

export interface OfflinePackState {
  status: 'checking' | 'not-cached' | 'downloading' | 'ready' | 'error';
  progress: number;
  message?: string;
}

export interface VoiceOption {
  id: string;
  name: string;
  description: string;
  accent?: string;
}

export interface PersonaOption {
  id: string;
  label: string;
  summary: string;
}

export interface TranscriptLine {
  id: string;
  speaker: 'user' | 'ai';
  text: string;
  timestamp: number;
}

export interface CallRecord {
  id: string;
  startedAt: number;
  endedAt: number;
  durationSec: number;
  voiceId: string;
  personaId: string;
  personaLabel: string;
  transcript: TranscriptLine[];
}

export interface AppSettings {
  voiceId: string;
  personaId: string;
  volume: number;
  environmentId: EnvironmentId;
  environmentVolume: number;
  autoGreet: boolean;
  noiseSuppression: boolean;
  showLiveCaptions: boolean;
}

export type RelationshipStage =
  | 'new_acquaintance'
  | 'warm_friends'
  | 'close_confidante'
  | 'growing_affection';

export interface RelationshipState {
  stage: RelationshipStage;
  affectionScore: number; // 0 - 100, builds gradually across calls
  callsTogether: number;
  totalTurns: number;
  romanticProposalsCount: number;
  lastMood: 'warm' | 'playful' | 'shy' | 'tender' | 'upset' | 'softening';
  upsetReason?: string;
  updatedAt: number;
}

export interface UserProfile {
  id: string;
  name: string;
  createdAt: number;
  pinSalt?: string;
  pinHash?: string;
}

