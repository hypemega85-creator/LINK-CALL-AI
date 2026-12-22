export type VocalBurstTag =
  | 'laugh'
  | 'chuckle'
  | 'giggle'
  | 'sigh'
  | 'cough'
  | 'breath'
  | 'gasp'
  | 'sob';

export interface VocalExpressionPlan {
  taggedText: string;
  style: string;
  primaryTag?: VocalBurstTag;
  deliveryCue: string;
}

export function stripMarkupForDisplay(text: string): string {
  return text
    .replace(/<(?:laugh|chuckle|giggle|sigh|cough|breath|gasp|sob|cry|whisper)>/gi, '')
    .replace(/\|(?:yeah|mhm|uh-huh|mm|oh)\|/gi, (m) => m.slice(1, -1))
    .replace(/\*[^*]*\*/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildExpressiveTtsPlan(
  rawText: string,
  options?: {
    recentTags?: string[];
    personaId?: string;
    environmentHint?: string;
    randomFn?: () => number;
  }
): VocalExpressionPlan {
  const clean = stripMarkupForDisplay(rawText);
  const rand = options?.randomFn ?? Math.random;
  const recent = new Set(
    (options?.recentTags ?? []).slice(-3).map((t) => t.toLowerCase())
  );
  const canUse = (tag: VocalBurstTag) => !recent.has(tag);

  let taggedText = clean;
  let primaryTag: VocalBurstTag | undefined;
  let emotionStyle =
    'Real, warm 29-year-old American woman on a relaxed phone call—natural pitch melody, everyday contractions, subtle breathing, imperfect conversational timing';
  let deliveryCue =
    'warm, relaxed everyday American woman with natural breathing and pitch variation';

  const lower = clean.toLowerCase();
  const wordCount = clean.split(/\s+/).filter(Boolean).length;

  // 1. Cough + quick apology
  if (
    /\b(?:quick cough|sorry,\s*(?:my throat|quick cough)|tickle in my throat)\b/i.test(
      lower
    )
  ) {
    primaryTag = 'cough';
    if (/sorry,\s*quick cough[—–-]*\s*/i.test(clean)) {
      taggedText = clean.replace(
        /sorry,\s*quick cough[—–-]*\s*/i,
        '<cough> Sorry—'
      );
    } else if (/tickle in my throat/i.test(clean)) {
      taggedText = `<cough> ${clean}`;
    } else {
      taggedText = `<cough> Sorry. ${clean}`;
    }
    emotionStyle =
      'Real American woman clearing a brief natural cough mid-call, quick apologetic sorry, smooth warm continuation';
    deliveryCue = 'brief subtle throat-clear/soft cough then apologetic warm tone';
  }
  // 2. Emotional trembling / misty heartbreak vulnerability
  else if (
    /\b(?:misty|tearing up|tear up|crying|give me a second)\b/i.test(lower)
  ) {
    primaryTag = canUse('sob') ? 'sob' : 'sigh';
    const lead = primaryTag === 'sob' ? '<sob>' : '<sigh>';
    taggedText = clean.replace(
      /^(?:no|honestly|hmm)?[.,…—\s]*/i,
      (match) => `${match.trim()} ${lead} <breath> `
    );
    emotionStyle =
      'Quiet, fragile, emotionally trembling American woman holding back soft tears—delicate unsteady breath and honest pauses, never theatrical';
    deliveryCue = 'soft, trembling emotional voice with restrained breathy catch';
  } else if (
    /\b(?:daniel|broke my heart|still stings|still aches|drifted away|completely alone|heartbreak)\b/i.test(
      lower
    )
  ) {
    primaryTag = canUse('sigh') ? 'sigh' : 'breath';
    const marker = `<${primaryTag}>`;
    if (/^(?:hmm|yeah|honestly)[.…,\s]*/i.test(clean)) {
      taggedText = clean.replace(
        /^((?:hmm|yeah|honestly)[.…,\s]*)/i,
        `$1 ${marker} `
      );
    } else {
      taggedText = `${marker} ${clean}`;
    }
    emotionStyle =
      'Bittersweet, tender, slightly trembling female voice remembering heartbreak—quiet downward pitch, honest pause, soft exhale';
    deliveryCue = 'quiet bittersweet voice with slight emotional tremble and soft exhale';
  }
  // 2.5. Quietly upset / hurt / annoyed boundary
  else if (
    /\b(?:that kinda hurt|actually hurt|rubbed me the wrong way|talked to like that|not in the mood|crossed a line|pretty harsh|that wasn't fair)\b/i.test(
      lower
    )
  ) {
    primaryTag = canUse('sigh') ? 'sigh' : 'breath';
    taggedText = `<${primaryTag}> ${clean}`;
    emotionStyle =
      'Quietly hurt, slightly guarded American woman holding firm self-respect—restrained steady exhale, softer cooler cadence, honest emotion';
    deliveryCue = 'quietly upset, slightly hurt guarded tone with soft steady sigh';
  }
  // 2.6. Quiet self-talk / under-breath aside
  else if (
    /\b(?:where(?:'d| did) i put|okay liz|focus\.\.\.|what was i|oh,?\s*right there|note to self|under my breath)\b/i.test(
      lower
    )
  ) {
    primaryTag = canUse('breath') ? 'breath' : undefined;
    taggedText = primaryTag ? `<breath> ${clean}` : clean;
    emotionStyle =
      'Quiet, barely-above-whisper off-hand self-talk murmur of an American woman thinking aloud to herself before returning smoothly';
    deliveryCue = 'barely-above-whisper quiet self-talk aside with soft breath';
  }
  // 2.7. Distant speech / busy multitasking response
  else if (
    /\b(?:grabbing my mug|reaching for my|across the desk|stepped back|sec[—–\s]+just|just signing|busy morning|—oh hey|—yeah,?\s*he's in)\b/i.test(
      lower
    )
  ) {
    primaryTag = canUse('breath') ? 'breath' : undefined;
    taggedText = primaryTag ? `<breath> ${clean}` : clean;
    emotionStyle =
      'American woman briefly turned slightly away from the receiver or briskly multitasking at her desk before leaning right back in';
    deliveryCue = 'briefly off-mic distant/busy multitasking cadence then crisp close return';
  }
  // 3. Whispering / shyness / romantic stalling
  else if (
    /\b(?:between us|shh+|quietly|don't tell|secretly)\b/i.test(lower)
  ) {
    primaryTag = canUse('breath') ? 'breath' : undefined;
    const stripped = clean.replace(/^shh+[,.!\s—–-]*/i, '');
    taggedText = primaryTag ? `<breath> ${stripped}` : stripped;
    emotionStyle =
      'Close-mic airy intimate whisper of a warm American woman leaning in to share a secret—hushed breathy texture, playful closeness';
    deliveryCue = 'soft close-mic airy whisper, intimate and conspiratorial';
  } else if (
    /\b(?:let me think about it|slow down|ahead of yourself|making me blush|a little shy|caught me off guard|stop[—–\s-]*it|you can't just say that)\b/i.test(
      lower
    )
  ) {
    primaryTag = canUse('giggle') ? 'giggle' : 'chuckle';
    taggedText = clean
      .replace(/^(?:hehe+|haha+|aww?)[,.!—–\s-]*/i, '')
      .trim();
    taggedText = `<${primaryTag}> ${taggedText}`;
    emotionStyle =
      'Shy, pleasantly flustered American woman smiling softly—quiet embarrassed giggle, warm tender hesitation';
    deliveryCue = 'shy smiling tone with soft flustered giggle';
  }
  // 4. Sleepy / tired / cozy voice
  else if (
    /\b(?:half asleep|sleepy|so tired|need a nap|brain is fried|barely awake|bedtime|exhausted|long day)\b/i.test(
      lower
    )
  ) {
    primaryTag = canUse('sigh') ? 'sigh' : 'breath';
    taggedText = `<${primaryTag}> ${clean}`;
    emotionStyle =
      'Warm, cozy, slightly sleepy American woman—unhurried lazy drawl, soft breathy sigh, gentle lower pitch like winding down late';
    deliveryCue = 'cozy, relaxed sleepy voice with soft languid sigh';
  }
  // 4.5. Laughing while speaking (inline mid-sentence chuckle/giggle)
  else if (/^(.{2,}?)[,\s—–-]+\b(haha+|hehe+)\b[,\s—–-]+(.{2,})$/i.test(clean)) {
    const midLaughMatch = clean.match(
      /^(.{2,}?)[,\s—–-]+\b(haha+|hehe+)\b[,\s—–-]+(.{2,})$/i
    );
    primaryTag =
      midLaughMatch && /hehe/i.test(midLaughMatch[2]) && canUse('giggle')
        ? 'giggle'
        : canUse('chuckle')
          ? 'chuckle'
          : 'giggle';
    if (midLaughMatch) {
      taggedText = `${midLaughMatch[1].trim()} <${primaryTag}> ${midLaughMatch[3].trim()}`;
    }
    emotionStyle =
      'Real American woman genuinely laughing right through the middle of a spoken sentence—smiling breathy amusement woven into the words';
    deliveryCue = 'laughing while speaking mid-sentence with natural smiling pitch bounce';
  }
  // 5. Changing her mind & mid-sentence self-correction
  else if (
    /\b(?:actually no|scratch that|changed my mind|no,?\s*actually|wait[—–,\s]+no|actually sorry|what was i saying|lost my train|i mean[—–,\s]+no|sorry, (?:tuesday|wednesday|thursday|friday))\b/i.test(
      lower
    )
  ) {
    primaryTag = canUse('chuckle') ? 'chuckle' : 'breath';
    taggedText = `<breath> ${clean}`;
    emotionStyle =
      'Natural everyday American woman spontaneously changing her mind or fixing a tiny real-time verbal slip mid-sentence';
    deliveryCue = 'spontaneous mid-sentence mind-change or conversational slip with brief chuckle';
  }
  // 5.5. Reacting warmly or suspiciously to her own name
  else if (
    /\b(?:hm\?\s*yeah|am i in trouble|full name|you said my name)\b/i.test(lower)
  ) {
    primaryTag = canUse('chuckle') ? 'chuckle' : 'breath';
    taggedText = clean;
    emotionStyle =
      'Warm attentive American woman perking up playfully when someone uses her name';
    deliveryCue = 'warm attentive pitch lift reacting to her own name';
  }
  // 5.7. Disappointment vs reluctance vs reassurance
  else if (
    /\b(?:that (?:kinda|really) sucks|aw[.…,\s]+man|was really hoping|what a bummer|oh man, really|fell through)\b/i.test(
      lower
    )
  ) {
    primaryTag = canUse('sigh') ? 'sigh' : 'breath';
    taggedText = `<${primaryTag}> ${clean}`;
    emotionStyle =
      'Softly disappointed American woman—gentle downward exhale, genuine deflated drop without overacting';
    deliveryCue = 'soft downward sigh and genuinely disappointed deflated drop';
  } else if (
    /\b(?:kinda hesitant|honestly i dunno|not really thrilled|i'm not sure about|well\.\.\.\s*maybe|ehh?\s*i dunno)\b/i.test(
      lower
    )
  ) {
    primaryTag = canUse('breath') ? 'breath' : 'sigh';
    taggedText = `<${primaryTag}> ${clean}`;
    emotionStyle =
      'Genuinely reluctant American woman dragging out a hesitant breath before giving an unsure answer';
    deliveryCue = 'hesitant drawn-out reluctant cadence with thoughtful breath';
  } else if (
    /\b(?:take a breath|you're gonna be okay|you've got this|don't stress|we'll figure it out|it's gonna work out|you're okay)\b/i.test(
      lower
    )
  ) {
    primaryTag = canUse('breath') ? 'breath' : undefined;
    taggedText = primaryTag ? `<breath> ${clean}` : clean;
    emotionStyle =
      'Warm, calm, steady reassuring American woman offering grounded comfort';
    deliveryCue = 'calm grounded steady warmth with reassuring softness';
  }
  // 5.85. Natural clarification (curious relaxed upward tilt, never stiff)
  else if (
    /\b(?:what was that|come again|i missed that|missed that last|broke up for a sec|what do you mean|you lost me|say that again|say that another way|which one are we talking|like how\??)\b/i.test(
      lower
    )
  ) {
    primaryTag = canUse('breath') ? 'breath' : undefined;
    taggedText = primaryTag ? `<breath> ${clean}` : clean;
    emotionStyle =
      'Genuine, attentive, relaxed American woman tilting her head to ask a quick casual clarification—natural light upward inflection, never stiff';
    deliveryCue = 'curious relaxed everyday upward lilt asking a quick natural clarification';
  }
  // 5.9. Playful complaints & awkward / teasing pauses
  else if (
    /\b(?:why does|vanish in ten minutes|done with these heels|killing me today|should be illegal|always lukewarm|noisy printer|balcony fern)\b/i.test(
      lower
    )
  ) {
    primaryTag = canUse('sigh') ? 'sigh' : 'chuckle';
    taggedText = `<${primaryTag}> ${clean}`;
    emotionStyle =
      'Relatable American woman making a lighthearted, wryly amused everyday complaint with an affectionate eyeroll';
    deliveryCue = 'playful exasperated sigh with wry amused smile';
  } else if (
    /\b(?:really now\??|sure it was|sure you did|well that got awkward|sounded way less weird|yikes)\b/i.test(
      lower
    )
  ) {
    primaryTag = canUse('chuckle') ? 'chuckle' : 'breath';
    taggedText = `<breath> ${clean}`;
    emotionStyle =
      'Playful American woman holding a knowing half-second teasing pause or reacting with a tight amused awkward chuckle';
    deliveryCue = 'knowing teasing pause or brief flustered awkward half-laugh';
  }
  // 6. Playful teasing & genuine laughter / giggles
  else if (
    /\b(?:haha+|hehe+|oh god|hilarious|oh,?\s*sure|blaming|kidding me|crypto for forty-five|split the appetizer|missed my train)\b/i.test(
      lower
    )
  ) {
    const wantsBiggerLaugh = /\b(?:oh god|hilarious|crypto|missed my train)\b/i.test(
      lower
    );
    primaryTag =
      wantsBiggerLaugh && canUse('laugh')
        ? 'laugh'
        : canUse('chuckle')
          ? 'chuckle'
          : canUse('giggle')
            ? 'giggle'
            : undefined;
    const cleanedLaugh = clean
      .replace(/^(?:haha+|hehe+)[,.!\s—–-]*/i, '')
      .trim();
    if (primaryTag) {
      taggedText = `<${primaryTag}> ${cleanedLaugh || clean}`;
    } else {
      taggedText = cleanedLaugh || clean;
    }
    emotionStyle =
      'Warm, smiling American woman genuinely laughing and teasing playfully—bright pitch bounce, breathy amusement, casual relaxed rhythm';
    deliveryCue = 'smiling teasing voice with real audible chuckle/giggle';
  }
  // 7. Surprise / excited voice
  else if (
    /\b(?:wait[—–-]no way|no way|oh my god|seriously\?|what happened|tell me!|so excited|big news|oh!)\b/i.test(
      lower
    )
  ) {
    primaryTag = canUse('gasp') ? 'gasp' : undefined;
    taggedText = primaryTag ? `<gasp> ${clean}` : clean;
    emotionStyle =
      'Genuinely excited, brightly surprised American woman—lifted pitch, quick happy inhale, upbeat spontaneous energy';
    deliveryCue = 'bright excited pitch lift with quick surprised breath';
  }
  // 8. Empathy / emotional check-in / gentle sigh
  else if (
    /\b(?:ugh+|rough day|sounds really rough|sorry to hear that|i get that feeling|still stressed|feeling any better|missed talking)\b/i.test(
      lower
    )
  ) {
    primaryTag = canUse('sigh') ? 'sigh' : 'breath';
    const stripped = clean.replace(/^ugh+[,.!\s—–-]*/i, '');
    taggedText = `<${primaryTag}> ${stripped || clean}`;
    emotionStyle =
      'Warm, deeply empathetic American woman—soft gentle exhale, sincere tender cadence, close comforting presence';
    deliveryCue = 'tender empathetic tone with soft comforting sigh';
  }
  // 9. Thinking pause / hesitation
  else if (/^(?:hmm+|uhm+|umm+|well|let's see)\b/i.test(lower) || /\.\.\./.test(clean)) {
    primaryTag = canUse('breath') ? 'breath' : undefined;
    taggedText = primaryTag ? `<breath> ${clean}` : clean;
    emotionStyle =
      'Thoughtful everyday American woman pausing naturally mid-thought with a quiet breath before speaking';
    deliveryCue = 'relaxed thinking pause with soft natural inhale';
  }
  // 10. Subtle organic micro-breath on longer neutral lines
  else if (wordCount >= 8 && canUse('breath') && rand() < 0.4) {
    primaryTag = 'breath';
    const commaIdx = clean.indexOf(',');
    if (commaIdx > 7 && commaIdx < clean.length - 7) {
      taggedText = `${clean.slice(0, commaIdx + 1)} <breath> ${clean.slice(commaIdx + 1).trim()}`;
    } else {
      taggedText = `<breath> ${clean}`;
    }
  }

  if (options?.personaId === 'playful-witty') {
    emotionStyle += '; lightly cheeky and smiling';
    deliveryCue += ', playfully smiling';
  } else if (options?.personaId === 'calm-companion') {
    emotionStyle += '; quiet, soft, unhurried';
    deliveryCue += ', soft and unhurried';
  }

  if (options?.environmentHint) {
    emotionStyle += `; ${options.environmentHint}`;
  }

  return { taggedText, style: emotionStyle, primaryTag, deliveryCue };
}

/**
 * Normalizes text for the zero-connectivity browser speechSynthesis fallback:
 * removes onomatopoeia that robotic TTS pronounces awkwardly and keeps punctuation smooth.
 */
export function cleanTextForBrowserFallback(rawText: string): string {
  return stripMarkupForDisplay(rawText)
    .replace(/\b(?:haha+|hehe+)\b[,.!—–\s-]*/gi, '')
    .replace(/\bshh+\b[,.!—–\s-]*/gi, '')
    .replace(/\bugh+\b[,.!—–\s-]*/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}
