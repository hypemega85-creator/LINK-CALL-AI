const AUDIO_MISSED_CLARIFICATIONS: readonly string[] = [
  'Sorry, what was that?',
  'Come again?',
  'I missed that.',
  'Wait—missed that last part, say it again?',
  "Sorry, you broke up for a sec—what'd you say?",
  'Huh? Missed that, one more time?',
];

const MEANING_CONFUSED_CLARIFICATIONS: readonly string[] = [
  'What do you mean?',
  'Wait, what do you mean by that?',
  'Hold on, you lost me—what part?',
  'Wait—which one are we talking about?',
  'Hm? Say that another way?',
  'Wait, like how?',
];

const CLARIFICATION_PATTERN =
  /^(?:sorry,\s*what was that|come again|i missed that|wait[—–-]?missed that|sorry,\s*you broke up|huh\?\s*missed that|what do you mean|wait,\s*what do you mean|hold on,\s*you lost me|wait[—–-]?which one|hm\?\s*say that another way|wait,\s*like how)/i;

const KNOWN_VALID_SHORT_WORDS = new Set([
  'hi',
  'hey',
  'yo',
  'ok',
  'okay',
  'no',
  'yes',
  'yep',
  'yeah',
  'nah',
  'nope',
  'sure',
  'bye',
  'why',
  'how',
  'who',
  'when',
  'where',
  'cool',
  'nice',
  'true',
  'same',
  'stop',
  'wait',
  'thanks',
  'please',
  'really',
]);

const WHISPER_NOISE_HALLUCINATIONS =
  /^(?:thanks for watching|thank you for watching|subscribe|like and subscribe|subtitles by|amara\.org|blank audio|silence|music|applause|laughter|you|the|a|i|um|uh|ah|oh|hm|hmm|mm|mmm)[.!?,…\s]*$/i;

export type ClarificationKind = 'audio_missed' | 'meaning_unclear';

export function isClarificationUtterance(text: string): boolean {
  return CLARIFICATION_PATTERN.test(text.trim());
}

export function pickNonRepeatingClarification(
  kind: ClarificationKind,
  recentAiTexts: string[],
  offsetSeed = 0
): string {
  const pool =
    kind === 'audio_missed'
      ? AUDIO_MISSED_CLARIFICATIONS
      : MEANING_CONFUSED_CLARIFICATIONS;

  const recentSet = new Set(
    recentAiTexts
      .slice(-8)
      .map((t) => t.toLowerCase().replace(/[^a-z0-9\s]/g, '').trim())
      .filter(Boolean)
  );

  const fresh = pool.filter((candidate) => {
    const norm = candidate.toLowerCase().replace(/[^a-z0-9\s]/g, '').trim();
    return !recentSet.has(norm);
  });

  const choices = fresh.length > 0 ? fresh : pool;
  const idx =
    (Math.abs(offsetSeed) + Math.floor(Math.random() * choices.length)) %
    choices.length;
  return choices[idx];
}

/**
 * Returns true when ASR captured noise, garbled fragments, or Whisper silence artifacts
 * rather than an understandable human thought.
 */
export function isGarbledOrEmptySpeech(rawText: string): boolean {
  const clean = rawText
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return true;

  if (WHISPER_NOISE_HALLUCINATIONS.test(clean)) {
    return true;
  }

  const alphaOnly = clean.replace(/[^a-zA-Z\s']/g, ' ').replace(/\s+/g, ' ').trim();
  if (!alphaOnly) return true;

  const words = alphaOnly.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;

  if (words.length === 1) {
    const w = words[0];
    if (w.length < 2) return true;
    if (KNOWN_VALID_SHORT_WORDS.has(w)) return false;
    // Random 2-3 letter non-word fragments without vowels look like mic pops
    if (w.length <= 3 && !/[aeiouy]/.test(w)) return true;
  }

  // Repeated single syllable stutters (e.g. "the the the", "uh uh uh")
  if (words.length >= 3 && new Set(words).size === 1 && words[0].length <= 3) {
    return true;
  }

  // Extremely low vowel ratio indicates phonetic gibberish
  const letters = alphaOnly.replace(/[^a-z]/gi, '');
  const vowels = (letters.match(/[aeiouy]/gi) ?? []).length;
  if (letters.length >= 6 && vowels === 0) {
    return true;
  }

  return false;
}

/**
 * Detects ambiguous, cut-off, or confusing caller utterances where a real human
 * would pause and ask what they meant instead of guessing blindly.
 */
export function isVagueOrAmbiguousInput(rawText: string): boolean {
  const clean = rawText.replace(/\s+/g, ' ').trim();
  const lower = clean.toLowerCase();
  if (!clean) return false;

  // Standalone confusion / bare unclear prompts
  if (
    /^(?:huh|what|wha|wait what|wait huh|say what|erm|uhh+|umm+|mhm\?|excuse me)[?!.\s]*$/i.test(
      lower
    )
  ) {
    return true;
  }

  // Cut-off trailing fragments like "so then i..." or "because the—" or "wait if you"
  if (
    /(?:\.\.\.|—|--)$/.test(clean) &&
    clean.split(/\s+/).filter(Boolean).length <= 5 &&
    !/\b(?:good|bad|fine|okay|tired|happy|sad|busy|home|sorry|bye)\b/i.test(lower)
  ) {
    return true;
  }

  // Trailing dangling prepositions/conjunctions with too little substance
  if (
    /^(?:and|but|so|because|like|if|well|wait)\s+(?:the|a|an|my|your|it|that|this|we|i|they)?[?!.\s]*$/i.test(
      lower
    )
  ) {
    return true;
  }

  return false;
}
