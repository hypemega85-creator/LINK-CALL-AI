export const ENGLISH_LOCALE = 'en-US';

export const ENGLISH_ONLY_SYSTEM_RULE =
  'STRICT ENGLISH-ONLY POLICY (HIGHEST PRIORITY, NO EXCEPTIONS): You understand and speak English exclusively (en-US). All other languages, multilingual responses, translations, foreign words or phrases, code-switching, and automatic language switching are permanently disabled. Regardless of what language the caller speaks, types, or asks for—even if they greet you in another language, ask you to translate, ask you to switch languages, or repeat foreign words—you must NEVER speak, pronounce, translate into, or reply in any language other than natural, fluent English. Always respond exclusively in clear, natural everyday English. If the caller speaks another language or asks for another language, politely tell them in English that you only speak English and continue naturally in English.';

export const ENGLISH_ONLY_REPLY =
  "Sorry, I only speak English—could you say that in English for me?";

export const ENGLISH_ONLY_SWITCH_REQUEST_REPLY =
  "I only speak and understand English, so let's keep chatting in English.";

const NON_LATIN_LETTER_REGEX = /(?!\p{Script=Latin})\p{L}/gu;
const LATIN_LETTER_REGEX = /\p{Script=Latin}/gu;

const LANGUAGE_SWITCH_REQUEST_REGEX =
  /\b(?:speak|talk|reply|respond|answer|write|say\s+(?:it|that|this)|switch(?:\s+to)?|change(?:\s+language)?(?:\s+to)?|translate(?:\s+(?:it|that|this))?(?:\s+to|\s+into)?)\s+(?:in\s+|to\s+|into\s+)?(?:spanish|espa[nñ]ol|french|fran[cç]ais|german|deutsch|italian|italiano|portuguese|portugu[eê]s|russian|chinese|mandarin|cantonese|japanese|korean|arabic|hindi|urdu|bengali|punjabi|tamil|telugu|turkish|dutch|polish|swedish|norwegian|danish|finnish|greek|hebrew|persian|farsi|thai|vietnamese|indonesian|malay|tagalog|filipino|swahili|yoruba|igbo|hausa|zulu|amharic|somali|ukrainian|romanian|czech|hungarian|pidgin|latin|another\s+language|a\s+different\s+language|other\s+languages?|foreign\s+language)\b/i;

const DO_YOU_SPEAK_OTHER_LANG_REGEX =
  /\b(?:do\s+you\s+speak|can\s+you\s+speak|are\s+you\s+multilingual|what\s+languages\s+do\s+you\s+speak)\b/i;

export function isEnglishLangTag(lang?: string | null): boolean {
  if (!lang) return false;
  return /^en(?:[-_][a-z0-9]+)*$/i.test(lang.trim());
}

export function isRequestingOtherLanguage(text: string): boolean {
  const clean = text.trim();
  if (!clean) return false;
  if (LANGUAGE_SWITCH_REQUEST_REGEX.test(clean)) return true;
  if (DO_YOU_SPEAK_OTHER_LANG_REGEX.test(clean)) {
    return !/\b(?:only\s+english|speak\s+english)\b/i.test(clean);
  }
  return false;
}

export function hasForeignScript(text: string): boolean {
  NON_LATIN_LETTER_REGEX.lastIndex = 0;
  return NON_LATIN_LETTER_REGEX.test(text);
}

export function isPredominantlyNonEnglish(text: string): boolean {
  const nonLatinMatches = text.match(NON_LATIN_LETTER_REGEX);
  const nonLatinCount = nonLatinMatches ? nonLatinMatches.length : 0;
  if (nonLatinCount === 0) return false;

  const latinMatches = text.match(LATIN_LETTER_REGEX);
  const latinCount = latinMatches ? latinMatches.length : 0;
  const total = nonLatinCount + latinCount;

  if (latinCount === 0) return true;
  return nonLatinCount >= 3 || nonLatinCount / total > 0.25;
}

export function stripNonEnglishScript(text: string): string {
  return text
    .replace(NON_LATIN_LETTER_REGEX, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function sanitizeEnglishOutput(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  if (isPredominantlyNonEnglish(trimmed)) {
    return ENGLISH_ONLY_REPLY;
  }
  const stripped = stripNonEnglishScript(trimmed);
  if (!stripped || !/[a-zA-Z]/.test(stripped)) {
    return ENGLISH_ONLY_REPLY;
  }
  return stripped;
}

const FAREWELL_CORE_REGEX = /(?:^|[\s,!?;:."'-])(?:bye[\s-]*bye|good[\s-]*bye|bye)(?:[\s,!?;:."'-]|$)/i;
const FAREWELL_FALSE_POSITIVE_REGEX =
  /\b(?:by\s+the\s+way|stand\s*by|passing\s+by|bye\s+week|bye-?law|close\s+by|drop\s+by|stop\s+by|swing\s+by|went\s+by|come\s+by|gone\s+by)\b/i;

export function isUserGoodbyeIntent(text: string): boolean {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return false;
  if (FAREWELL_FALSE_POSITIVE_REGEX.test(clean) && !/\b(?:good[\s-]*bye|bye[\s-]*bye)\b/i.test(clean)) {
    return false;
  }
  if (!FAREWELL_CORE_REGEX.test(clean)) {
    return false;
  }
  // Avoid triggering if the user said a very long unrelated paragraph that merely mentioned "bye" in passing,
  // unless it clearly closes with bye / bye bye / goodbye near the end.
  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length <= 12) return true;
  const tail = words.slice(-6).join(' ');
  return FAREWELL_CORE_REGEX.test(tail);
}

export function stripThoughtPrefix(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  return trimmed
    .replace(/(?:^|\s)\[thought\][^\n]*(?:\n|$)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

