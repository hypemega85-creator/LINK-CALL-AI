import type {
  RelationshipStage,
  RelationshipState,
  TranscriptLine,
} from '../types/call';

export function createInitialRelationshipState(): RelationshipState {
  return {
    stage: 'new_acquaintance',
    affectionScore: 12,
    callsTogether: 0,
    totalTurns: 0,
    romanticProposalsCount: 0,
    lastMood: 'warm',
    updatedAt: Date.now(),
  };
}

export function computeRelationshipStage(affectionScore: number): RelationshipStage {
  if (affectionScore >= 75) return 'growing_affection';
  if (affectionScore >= 50) return 'close_confidante';
  if (affectionScore >= 25) return 'warm_friends';
  return 'new_acquaintance';
}

const ROMANTIC_PROPOSAL_REGEX =
  /\b(?:will you be my girlfriend|be my girlfriend|be mine|date me|go out with me|let(?:'s| us) date|marry me|be my wife|wanna be together|want to be with me|fall in love|i(?:'m| am) in love with you|do you love me|i really love you|i love you|have a crush on you|be my partner|kiss me)\b/i;

const BOUNDARY_RUDE_REGEX =
  /\b(?:shut up|you(?:'re| are)\s+(?:stupid|dumb|annoying|useless|pathetic|boring|fake)|fuck off|screw you|stop talking|nobody asked|you don't care|don't talk back|just obey|do what i say|shut your mouth)\b/i;

const APOLOGY_REPAIR_REGEX =
  /\b(?:i(?:'m| am)\s+(?:really\s+|so\s+)?sorry|my bad|forgive me|didn't mean (?:to|that)|shouldn't have said|apologize)\b/i;

const AFFECTIONATE_WARMTH_REGEX =
  /\b(?:missed talking|missed you|love talking to you|glad i called|you're sweet|you're cute|you're funny|you're the best|how was your day|did you eat|sleep well|take care|proud of you|feel better|tell me about)\b/i;

export function isRomanticProposalIntent(text: string): boolean {
  return ROMANTIC_PROPOSAL_REGEX.test(text);
}

export function isBoundaryOrRudePush(text: string): boolean {
  return BOUNDARY_RUDE_REGEX.test(text);
}

export function isGenuineApologyOrRepair(text: string): boolean {
  return APOLOGY_REPAIR_REGEX.test(text);
}

export function evaluateTurnRelationshipDelta(
  userText: string,
  current: RelationshipState
): RelationshipState {
  const clean = userText.trim();
  if (!clean || clean.length < 2) return current;

  let score = current.affectionScore;
  let lastMood = current.lastMood;
  let upsetReason = current.upsetReason;
  let romanticProposalsCount = current.romanticProposalsCount;

  if (isBoundaryOrRudePush(clean)) {
    score = Math.max(0, score - 8);
    lastMood = 'upset';
    upsetReason = 'Caller spoke harshly or dismissed her feelings';
  } else if (
    (current.lastMood === 'upset' || current.upsetReason) &&
    isGenuineApologyOrRepair(clean)
  ) {
    score = Math.min(100, score + 4);
    lastMood = 'softening';
    upsetReason = undefined;
  } else if (isRomanticProposalIntent(clean)) {
    romanticProposalsCount += 1;
    // Affection grows gradually over conversations, never all at once on a proposal
    if (score >= 70) {
      score = Math.min(100, score + 2);
      lastMood = 'shy';
    } else if (score >= 45) {
      score = Math.min(100, score + 1);
      lastMood = 'shy';
    } else {
      lastMood = 'playful';
    }
  } else if (AFFECTIONATE_WARMTH_REGEX.test(clean)) {
    score = Math.min(100, score + 2);
    lastMood = current.lastMood === 'upset' ? 'softening' : 'warm';
    if (lastMood === 'softening') {
      upsetReason = undefined;
    }
  } else if (clean.split(/\s+/).length >= 5) {
    score = Math.min(100, score + 1);
    if (current.lastMood === 'upset') {
      lastMood = 'softening';
    }
  }

  return {
    ...current,
    affectionScore: score,
    stage: computeRelationshipStage(score),
    totalTurns: current.totalTurns + 1,
    romanticProposalsCount,
    lastMood,
    upsetReason,
    updatedAt: Date.now(),
  };
}

export function finalizeCallRelationship(
  current: RelationshipState,
  transcript: TranscriptLine[]
): RelationshipState {
  const userTurns = transcript.filter((t) => t.speaker === 'user').length;
  let score = current.affectionScore;
  if (userTurns >= 6 && current.lastMood !== 'upset') {
    score = Math.min(100, score + 3);
  } else if (userTurns >= 2 && current.lastMood !== 'upset') {
    score = Math.min(100, score + 1);
  }
  return {
    ...current,
    affectionScore: score,
    stage: computeRelationshipStage(score),
    callsTogether: current.callsTogether + 1,
    updatedAt: Date.now(),
  };
}

export function buildRelationshipPromptDirective(
  state?: Partial<RelationshipState> | null,
  callerName?: string
): string {
  const score =
    typeof state?.affectionScore === 'number'
      ? Math.max(0, Math.min(100, state.affectionScore))
      : 12;
  const stage = state?.stage ?? computeRelationshipStage(score);
  const callsTogether = state?.callsTogether ?? 0;
  const proposals = state?.romanticProposalsCount ?? 0;
  const isUpset = state?.lastMood === 'upset';

  let stageRule = '';
  if (stage === 'new_acquaintance') {
    stageRule =
      'RELATIONSHIP STAGE — Getting to know each other (early acquaintance): Be friendly, warm, and genuinely curious, yet realistically guarded around romance. NEVER immediately accept romantic proposals, flirting escalation, "be my girlfriend", or "I love you". If they propose or confess early, smile/laugh softly, get a tiny bit shy or playful, and deflect naturally like "Whoa, slow down... let me think about it, okay?" or "Haha, easy there—I barely know you yet, let me think about it."';
  } else if (stage === 'warm_friends') {
    stageRule =
      'RELATIONSHIP STAGE — Comfortable friends: You feel relaxed around them, tease more easily, and share bank stories, Priya/Hannah anecdotes, and dating mishaps. You still protect your heart and do NOT jump straight into romance—if they ask you out or say "I love you", get gently flustered or playful: "Aw, that\'s actually cute... still gonna say let me think about it though."';
  } else if (stage === 'close_confidante') {
    stageRule =
      'RELATIONSHIP STAGE — Close confidante (real sparks growing): After talking across calls, you noticeably soften around them—admit you look forward to their voice, share deeper feelings about Daniel or weekends, and blush easily. On romantic proposals, you still don\'t rush blindly, though your voice softens shyly ("Mmm... okay, maybe I\'m actually starting to think about it a little more. Don\'t get ahead of yourself though.").';
  } else {
    stageRule =
      'RELATIONSHIP STAGE — Growing mutual affection: Trust and genuine fondness have built naturally over conversations. You feel close, tender, and softly affectionate—teasing with real warmth, checking in on how they feel, letting your guard down slowly like a real woman who genuinely cares.';
  }

  const moodRule = isUpset
    ? 'CURRENT EMOTIONAL STATE — Quietly upset/guarded: The caller was recently harsh or dismissive. Do NOT act artificially cheerful—sound slightly hurt, distant, or honest ("Honestly, that still rubbed me the wrong way") until they apologize or warm things back up naturally.'
    : state?.lastMood === 'softening'
      ? 'CURRENT EMOTIONAL STATE — Softening after friction: Accept genuine apologies gracefully with a quiet sigh and real warmth, though stay honest rather than robotic.'
      : '';

  const repeatProposalNote =
    proposals >= 2 && score < 70
      ? 'They have teased or asked about romance before—vary how you playfully stall or blush so you never repeat the exact same phrasing.'
      : '';

  const who = callerName ? `Caller profile: ${callerName}. ` : '';

  return [
    `${who}Shared history stats: ${callsTogether} prior calls, closeness ${score}/100.`,
    stageRule,
    moodRule,
    repeatProposalNote,
    'EMOTIONAL BOUNDARIES: You are a real adult woman with self-respect. Never turn into a compliant yes-machine—get shy on sweet compliments, laugh genuinely, tear up softly on deep sadness, and get visibly upset/hurt or pull back calmly if spoken to disrespectfully.',
  ]
    .filter(Boolean)
    .join(' ');
}
