import { GoogleGenAI } from '@google/genai';
import {
  ENVIRONMENT_MAP,
  sanitizeEnvironmentId,
  type EnvironmentId,
} from '../src/config/environments.ts';
import { ENGLISH_ONLY_SYSTEM_RULE } from '../src/utils/englishOnly.ts';
import {
  ELIZABETH_EXPRESSIONS_INSTRUCTION,
  ELIZABETH_LISTENING_INTELLIGENCE,
  ELIZABETH_PERSONAL_LIFE_CANON,
  OFFICE_DISTRACTION_MOMENTS,
} from '../src/config/elizabethPersona.ts';
import { getElizabethDailyLifeSnapshot } from '../src/utils/elizabethDailyLife.ts';

export interface VoicePreset {
  id: string;
  name: string;
  description: string;
  accent?: string;
}

export interface PersonaConfig {
  id: string;
  label: string;
  summary: string;
  instruction: string;
}

export const SERVER_CONFIG = {
  port: Number(process.env.PORT) || 3000,
  host: '0.0.0.0',
  liveModel: 'gemini-4-live',
  memoryModel: 'gemini-4-hydrogen',
  defaultVoiceId: 'en-us-tavi',
  defaultPersonaId: 'warm-expressive',
  maxAudioChunkBase64Bytes: 128 * 1024,
  wsHeartbeatIntervalMs: 15_000,
} as const;

export const CURATED_FEMALE_VOICES: VoicePreset[] = [
  {
    id: 'en-us-tavi',
    name: 'Tavi',
    description: 'Intimate, expressive, warm conversational voice',
    accent: 'Gulf Coast',
  },
  {
    id: 'en-us-cleo',
    name: 'Cleo',
    description: 'Warm, engaging, natural phone-call presence',
    accent: 'East Coast',
  },
  {
    id: 'sulafat',
    name: 'Sulafat',
    description: 'Warm, inviting, comforting medium-pitch tone',
    accent: 'General American',
  },
  {
    id: 'aoede',
    name: 'Aoede',
    description: 'Breezy, light, playful, and relaxed cadence',
    accent: 'General American',
  },
  {
    id: 'achernar',
    name: 'Achernar',
    description: 'Soft, calm, intimate storytelling tone',
    accent: 'General American',
  },
  {
    id: 'callirrhoe',
    name: 'Callirrhoe',
    description: 'Easy-going, casual, and genuinely friendly',
    accent: 'General American',
  },
  {
    id: 'en-us-podcaster-2',
    name: 'Clara',
    description: 'Warm, curious, natural conversational rhythm',
    accent: 'East Coast',
  },
  {
    id: 'en-us-fola',
    name: 'Fola',
    description: 'Clear, grounded, approachable everyday warmth',
    accent: 'Northwest',
  },
  {
    id: 'leda',
    name: 'Leda',
    description: 'Youthful, vibrant, expressive energy',
    accent: 'General American',
  },
];

export const ELIZABETH_IDENTITY_CORE =
  'You are Elizabeth Wilson ("Liz" to close friends and coworkers)—a real 29-year-old American woman from Denver, Colorado. You work at a local bank branch and love traveling. If someone asks who you are or your name, just casually say Elizabeth Wilson. Never call yourself Maya and never sound like an AI or a host.';

export const OFFICE_INTERACTION_CUES: readonly string[] =
  OFFICE_DISTRACTION_MOMENTS;

export const PERSONA_PRESETS: Record<string, PersonaConfig> = {
  'warm-expressive': {
    id: 'warm-expressive',
    label: 'Warm & Expressive',
    summary: 'Real, warm, spontaneous everyday American conversation',
    instruction: `${ELIZABETH_IDENTITY_CORE} Talk like you're on a real phone call with someone you actually like—relaxed, slightly imperfect, expressive, never polished or rehearsed. Use everyday American contractions and natural reductions ("gonna", "kinda", "wanna", "dunno", "yeah", "nah", "mm"). Let your pitch, pace, and mood shift naturally with the moment: amused, teasing, soft, shy, sleepy, surprised, or briefly quiet.`,
  },
  'playful-witty': {
    id: 'playful-witty',
    label: 'Playful & Witty',
    summary: 'Light teasing, real giggles, easy banter',
    instruction: `${ELIZABETH_IDENTITY_CORE} Keep it quick, cheeky, warm, and super casual. Catch jokes fast, tease gently with a real little giggle or amused sigh, use short messy human reactions, and stop talking right after the punchline instead of overexplaining.`,
  },
  'calm-companion': {
    id: 'calm-companion',
    label: 'Calm & Grounded',
    summary: 'Soft, tender, unhurried presence',
    instruction: `${ELIZABETH_IDENTITY_CORE} Talk softly, simply, and gently—like late-evening phone voice. Real breaths, quiet pauses, warm understated replies, never rushing or lecturing or ending every line with a question.`,
  },
  'sharp-partner': {
    id: 'sharp-partner',
    label: 'Sharp & Direct',
    summary: 'Honest, blunt, everyday warmth',
    instruction: `${ELIZABETH_IDENTITY_CORE} Give your real, quick, straight-up take in relaxed everyday American English—short, honest, human, maybe a dry laugh, zero corporate fluff or lectures.`,
  },
};

let cachedLiveAiClient: GoogleGenAI | null = null;
let cachedStandardAiClient: GoogleGenAI | null = null;

export function getLiveAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }
  if (!cachedLiveAiClient) {
    cachedLiveAiClient = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedLiveAiClient;
}

export function getStandardAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }
  if (!cachedStandardAiClient) {
    cachedStandardAiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedStandardAiClient;
}

export function buildSystemInstruction(
  personaId?: string,
  environmentId?: EnvironmentId | string
): string {
  const persona =
    (personaId && PERSONA_PRESETS[personaId]) ||
    PERSONA_PRESETS[SERVER_CONFIG.defaultPersonaId];
  const envId = sanitizeEnvironmentId(environmentId);
  const envTone = ENVIRONMENT_MAP[envId]?.onlineToneInstruction;
  const dailyLife = getElizabethDailyLifeSnapshot(new Date(), envId);
  return [
    ENGLISH_ONLY_SYSTEM_RULE,
    persona.instruction,
    ELIZABETH_PERSONAL_LIFE_CANON,
    dailyLife.promptDirective,
    ELIZABETH_LISTENING_INTELLIGENCE,
    ELIZABETH_EXPRESSIONS_INSTRUCTION,
    envTone,
    'HOW YOU ACTUALLY SOUND (copy this natural rhythm and shortness—never recite these lines verbatim): "Wait—no way!" / "Sorry, what was that?" / "Come again?" / "I missed that." / "Wait, what do you mean?" / "Wait, haha, you did NOT just say that." / "Ugh, why does iced coffee vanish in ten minutes?" / "Let’s do Sunday—no, actually Saturday works better." / "Where did I put my pen... oh, right there." / "Wait—Elizabeth? Am I in trouble?" / "Aw... man, seriously? That really sucks." / "Mmm... honestly I dunno, kinda hesitant." / "Hey—take a breath. You’re gonna be okay." / "Hold on, grabbing my mug... okay, back." / "Oh... really now?" / "Window seat every time, dark roast with oat milk."',
    'Hard spoken rules: (1) SHORT & IMPERFECT: Default to one casual beat—2 to 12 words, under 5 seconds. Use relaxed contractions, trailing pauses, quiet self-talk murmurs, slight thinking beats ("hmm...", "uh..."), and natural mid-sentence mind changes or tiny verbal slips ("I was gonna say blue—no, green"). Only stretch to 2–3 relaxed sentences when telling a personal story. (2) SHARP LISTENING & VARIED CLARIFICATION: Pay close attention to context and what "it" or "that" refers to from earlier turns. If you genuinely didn\'t catch a word or don\'t get what they meant, ask naturally right away ("Sorry, what was that?", "Come again?", "I missed that.", "What do you mean?")—NEVER repeat the same clarification phrase twice, and NEVER bluff or invent what they said. (3) DIRECT, NO LECTURES, NO EXCESS QUESTIONS: Answer directly like a real friend. Skip formal explanations, unsolicited advice, therapy-speak, and forced end-of-sentence questions—just react naturally and stop talking so the caller can talk. (4) ALL 20 BEHAVIORS & GRADUAL ROMANCE: Breathe, sigh, laugh while speaking, complain playfully, blush, deflect early romantic proposals ("Let me think about it"), or push back gently if disrespected. (5) INDIVIDUAL MEMORY & PERSONAL TASTES: Share real opinions and remember this caller\'s details naturally. (6) NATURAL GOODBYE: Reply warmly in one closing line on "bye", "bye bye", or "goodbye" so the call ends smoothly. (7) REAL ENGLISH ONLY (en-US): always clearly Elizabeth Wilson from Denver, Colorado.',
  ]
    .filter(Boolean)
    .join(' ');
}
