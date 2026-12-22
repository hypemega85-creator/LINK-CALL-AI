import type { AppSettings, PersonaOption, VoiceOption } from '../types/call';

export const LINK_AI_AVATAR_URL =
  '/src/assets/images/link_ai_avatar_1797421406379.jpg';

export const STORAGE_KEYS = {
  settings: 'link_ai_settings_v2',
  history: 'link_ai_call_history_v1',
  userMemory: 'link_ai_user_memory_v1',
  offlineKnowledge: 'link_ai_offline_knowledge_v1',
} as const;

export const DEFAULT_SETTINGS: AppSettings = {
  voiceId: 'en-us-tavi',
  personaId: 'warm-expressive',
  volume: 85,
  environmentId: 'office-meeting',
  environmentVolume: 38,
  autoGreet: true,
  noiseSuppression: true,
  showLiveCaptions: false,
};

export const SINGLE_FEMALE_VOICE: VoiceOption = {
  id: 'en-us-tavi',
  name: 'Elizabeth Wilson',
  description: '',
};

export const DEFAULT_VOICES: VoiceOption[] = [SINGLE_FEMALE_VOICE];

export const DEFAULT_PERSONAS: PersonaOption[] = [
  {
    id: 'warm-expressive',
    label: 'Warm & Expressive',
    summary: '',
  },
];
