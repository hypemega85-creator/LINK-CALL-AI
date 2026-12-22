import { ENVIRONMENT_MAP, type EnvironmentId } from '../config/environments';
import type {
  OfflinePackState,
  RelationshipState,
  TranscriptLine,
} from '../types/call';
import {
  ENGLISH_ONLY_REPLY,
  ENGLISH_ONLY_SWITCH_REQUEST_REPLY,
  ENGLISH_ONLY_SYSTEM_RULE,
  isPredominantlyNonEnglish,
  isRequestingOtherLanguage,
  isUserGoodbyeIntent,
  sanitizeEnglishOutput,
} from './englishOnly';
import { ELIZABETH_OFFLINE_BACKSTORY_SUMMARY } from '../config/elizabethPersona';
import { getElizabethDailyLifeSnapshot } from './elizabethDailyLife';
import {
  buildRelationshipPromptDirective,
  isBoundaryOrRudePush,
  isGenuineApologyOrRepair,
  isRomanticProposalIntent,
} from './relationshipEngine';
import {
  isGarbledOrEmptySpeech,
  isVagueOrAmbiguousInput,
  pickNonRepeatingClarification,
} from './clarification';

interface WorkerResponse {
  type:
    | 'cache-status'
    | 'progress'
    | 'ready'
    | 'prepare-error'
    | 'transcript'
    | 'transcribe-error'
    | 'reply'
    | 'reply-error';
  id?: number;
  cached?: boolean;
  progress?: number;
  text?: string;
  error?: string;
}

class OfflineBrainManager {
  private worker: Worker | null = null;
  private reqCounter = 0;
  private cachedModelsReady = false;
  private packState: OfflinePackState = { status: 'checking', progress: 0 };
  private stateListeners = new Set<(state: OfflinePackState) => void>();
  private pendingRequests = new Map<
    number,
    { resolve: (val: string) => void; reject: (err: Error) => void }
  >();
  private preparePromise: Promise<boolean> | null = null;

  private ensureWorker(): Worker {
    if (!this.worker) {
      this.worker = new Worker(
        new URL('../workers/offlineAi.worker.ts', import.meta.url),
        { type: 'module' }
      );
      this.worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
        const msg = event.data;
        if (!msg) return;

        if (msg.type === 'cache-status') {
          this.cachedModelsReady = Boolean(msg.cached);
          if (this.packState.status === 'checking') {
            this.updatePackState({
              status: this.cachedModelsReady ? 'ready' : 'not-cached',
              progress: this.cachedModelsReady ? 100 : 0,
            });
          }
          return;
        }

        if (msg.type === 'progress') {
          this.updatePackState({
            status: 'downloading',
            progress: msg.progress ?? 0,
          });
          return;
        }

        if (msg.type === 'ready') {
          this.cachedModelsReady = true;
          this.updatePackState({ status: 'ready', progress: 100 });
          return;
        }

        if (msg.type === 'prepare-error') {
          this.updatePackState({
            status: 'error',
            progress: 0,
            message: msg.error || 'Offline model download failed.',
          });
          return;
        }

        if (
          (msg.type === 'transcript' || msg.type === 'reply') &&
          typeof msg.id === 'number'
        ) {
          const pending = this.pendingRequests.get(msg.id);
          if (pending) {
            this.pendingRequests.delete(msg.id);
            pending.resolve(msg.text || '');
          }
          return;
        }

        if (
          (msg.type === 'transcribe-error' || msg.type === 'reply-error') &&
          typeof msg.id === 'number'
        ) {
          const pending = this.pendingRequests.get(msg.id);
          if (pending) {
            this.pendingRequests.delete(msg.id);
            pending.reject(new Error(msg.error || 'Offline AI error.'));
          }
        }
      };
    }
    return this.worker;
  }

  private updatePackState(next: OfflinePackState): void {
    this.packState = next;
    for (const listener of this.stateListeners) {
      listener(next);
    }
  }

  getPackState(): OfflinePackState {
    return this.packState;
  }

  isModelCached(): boolean {
    return this.cachedModelsReady;
  }

  subscribePackState(cb: (state: OfflinePackState) => void): () => void {
    this.stateListeners.add(cb);
    cb(this.packState);
    this.checkCache();
    return () => {
      this.stateListeners.delete(cb);
    };
  }

  checkCache(): void {
    if (typeof Worker === 'undefined') return;
    const worker = this.ensureWorker();
    worker.postMessage({ type: 'check-cache' });
  }

  prepareOfflinePack(): Promise<boolean> {
    if (this.cachedModelsReady) {
      this.updatePackState({ status: 'ready', progress: 100 });
      return Promise.resolve(true);
    }
    if (this.preparePromise) return this.preparePromise;

    const worker = this.ensureWorker();
    this.updatePackState({ status: 'downloading', progress: 1 });

    this.preparePromise = new Promise<boolean>((resolve) => {
      const unsub = this.subscribePackState((state) => {
        if (state.status === 'ready') {
          unsub();
          this.preparePromise = null;
          resolve(true);
        } else if (state.status === 'error') {
          unsub();
          this.preparePromise = null;
          resolve(false);
        }
      });
      worker.postMessage({ type: 'prepare' });
    });

    return this.preparePromise;
  }

  async transcribeAudio(audio16k: Float32Array, localOnly: boolean): Promise<string> {
    if (!this.cachedModelsReady && localOnly) {
      throw new Error('Offline neural ASR not cached.');
    }
    const worker = this.ensureWorker();
    const id = ++this.reqCounter;
    return await new Promise<string>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.pendingRequests.delete(id);
        reject(new Error('Offline transcription timed out.'));
      }, 20_000);

      this.pendingRequests.set(id, {
        resolve: (val) => {
          window.clearTimeout(timer);
          this.cachedModelsReady = true;
          resolve(val);
        },
        reject: (err) => {
          window.clearTimeout(timer);
          reject(err);
        },
      });

      const copy = new Float32Array(audio16k);
      worker.postMessage(
        { type: 'transcribe', id, audio: copy, localOnly },
        [copy.buffer]
      );
    });
  }

  async generateReply(params: {
    userText: string;
    transcript: TranscriptLine[];
    userMemories: string[];
    offlineKnowledge: string[];
    localOnly: boolean;
    environmentId?: EnvironmentId;
    relationshipState?: RelationshipState;
    callerName?: string;
    isCallerEnvironmentNoisy?: boolean;
  }): Promise<string> {
    if (isRequestingOtherLanguage(params.userText)) {
      return ENGLISH_ONLY_SWITCH_REQUEST_REPLY;
    }
    if (isPredominantlyNonEnglish(params.userText)) {
      return ENGLISH_ONLY_REPLY;
    }

    const direct = tryDirectKnowledgeAnswer(
      params.userText,
      params.userMemories,
      params.offlineKnowledge,
      params.transcript
    );
    if (direct) return direct;

    if (this.cachedModelsReady || !params.localOnly) {
      try {
        const worker = this.ensureWorker();
        const id = ++this.reqCounter;

        const now = new Date();
        const dailyLife = getElizabethDailyLifeSnapshot(now, params.environmentId);
        const relDirective = buildRelationshipPromptDirective(
          params.relationshipState,
          params.callerName
        );

        const knowledgeBlock = [
          ...params.userMemories,
          ...params.offlineKnowledge,
        ]
          .slice(0, 14)
          .join('; ');

        const envHint =
          ENVIRONMENT_MAP[params.environmentId ?? 'office-meeting']?.offlineToneHint ?? '';

        const noiseHint = params.isCallerEnvironmentNoisy
          ? 'The caller background sounds noisy right now—speak slightly clearer or casually check if they can hear you okay.'
          : '';

        const systemPrompt = [
          ENGLISH_ONLY_SYSTEM_RULE,
          ELIZABETH_OFFLINE_BACKSTORY_SUMMARY,
          dailyLife.promptDirective,
          relDirective,
          envHint,
          noiseHint,
          knowledgeBlock
            ? `Saved details & preferences about this caller: ${knowledgeBlock}.`
            : '',
          'Talk warmly and casually like a real American woman (offline right now). Default to 2 to 12 words—one simple sentence like "I\'m fine.", "Not yet, maybe later.", or "Yes, I just had Indomie." Use 1 to 3 relaxed sentences only if sharing a personal story or feeling. Understand context and what "it" or "that" refers to from prior turns. If something is unclear or cut off, ask casually ("Sorry, what was that?", "Come again?", "I missed that.", "What do you mean?") and never repeat the exact same clarification phrase. Answer directly—no lectures, formal explanations, unsolicited advice, or forced questions. No markdown, emojis, or asterisk actions. English only.',
        ]
          .filter(Boolean)
          .join(' ');

        const recentHistory = params.transcript.slice(-6).map((t) => ({
          role: (t.speaker === 'ai' ? 'assistant' : 'user') as
            | 'assistant'
            | 'user',
          content: t.text,
        }));

        const messages = [
          { role: 'system' as const, content: systemPrompt },
          ...recentHistory,
        ];
        if (
          recentHistory.length === 0 ||
          recentHistory[recentHistory.length - 1].role !== 'user'
        ) {
          messages.push({ role: 'user', content: params.userText });
        }

        const aiText = await new Promise<string>((resolve, reject) => {
          const timer = window.setTimeout(() => {
            this.pendingRequests.delete(id);
            reject(new Error('Offline model timed out.'));
          }, 25_000);

          this.pendingRequests.set(id, {
            resolve: (val) => {
              window.clearTimeout(timer);
              resolve(val);
            },
            reject: (err) => {
              window.clearTimeout(timer);
              reject(err);
            },
          });

          worker.postMessage({
            type: 'reply',
            id,
            messages,
            localOnly: params.localOnly,
          });
        });

        if (aiText.trim().length > 0) {
          return sanitizeEnglishOutput(aiText);
        }
      } catch {
        // Fall through to structured local knowledge/memory responder
      }
    }

    return buildLocalConversationalFallback(
      params.userText,
      params.userMemories,
      params.offlineKnowledge,
      params.transcript,
      params.relationshipState,
      params.environmentId,
      params.isCallerEnvironmentNoisy
    );
  }
}

export const offlineBrain = new OfflineBrainManager();

export function extractLocalFactsAndKnowledge(
  userText: string,
  existingMemories: string[],
  existingKnowledge: string[]
): {
  memories: string[];
  knowledge: string[];
  savedNoteReply?: string;
} {
  const clean = userText.trim();
  if (!clean) {
    return { memories: existingMemories, knowledge: existingKnowledge };
  }

  let nextMemories = [...existingMemories];
  let nextKnowledge = [...existingKnowledge];
  let savedNoteReply: string | undefined;

  const pushUnique = (list: string[], item: string, limit: number): string[] => {
    const normalized = item.trim().slice(0, 160);
    if (!normalized) return list;
    const filtered = list.filter(
      (existing) => existing.toLowerCase() !== normalized.toLowerCase()
    );
    return [normalized, ...filtered].slice(0, limit);
  };

  const nonNameWords =
    /^(?:good|great|fine|okay|ok|alright|well|tired|sleepy|exhausted|drained|stressed|anxious|nervous|lonely|sad|happy|upset|excited|heartbroken|hungry|thirsty|ready|busy|free|home|here|back|offline|online|sorry|sure|really|very|so|pretty|super|quite|kinda|sorta|just|still|also|honestly|literally|actually|not|feeling|doing|going|trying|working|getting|having|staying|leaving|waiting|calling|a|an|the|in|at|on|from|with)$/i;
  const explicitNameMatch = clean.match(
    /\b(?:my name is|call me)\s+([a-zA-Z]{2,20})\b/i
  );
  const introNameMatch = clean.match(
    /\b(?:i'm|i am)\s+([A-Z][a-z]{1,20})\b(?!\s+(?:tired|sleepy|exhausted|stressed|good|fine|sorry|ready|going|doing|working|feeling))/
  );
  const rawName = explicitNameMatch?.[1] ?? introNameMatch?.[1];
  if (rawName && !nonNameWords.test(rawName)) {
    const capName = rawName.charAt(0).toUpperCase() + rawName.slice(1);
    nextMemories = nextMemories.filter((m) => !/^Caller's name is /i.test(m));
    nextMemories = pushUnique(nextMemories, `Caller's name is ${capName}`, 20);
  }

  const liveMatch = clean.match(/\bi (?:live|stay) in\s+([a-zA-Z\s,]{2,40})/i);
  if (liveMatch) {
    const place = liveMatch[1].replace(/[.!?]+$/, '').trim();
    nextMemories = nextMemories.filter((m) => !/^Lives in /i.test(m));
    nextMemories = pushUnique(nextMemories, `Lives in ${place}`, 20);
  }

  const workMatch = clean.match(/\bi work (?:as|at)\s+([a-zA-Z0-9\s,&'-]{2,45})/i);
  if (workMatch) {
    const job = workMatch[1].replace(/[.!?]+$/, '').trim();
    nextMemories = pushUnique(nextMemories, `Works as/at ${job}`, 20);
  }

  const moodMatch = clean.match(
    /\b(?:i(?:'m| am| feel| felt| have been|'ve been)\s+(?:so\s+|really\s+|pretty\s+|kinda\s+)?(stressed|anxious|tired|exhausted|lonely|heartbroken|overwhelmed|excited|nervous|happy|sad|drained))\b/i
  );
  if (moodMatch) {
    const moodWord = moodMatch[1].toLowerCase();
    nextMemories = nextMemories.filter((m) => !/^Emotional note:/i.test(m));
    nextMemories = pushUnique(
      nextMemories,
      `Emotional note: felt ${moodWord} recently`,
      20
    );
  }

  const favMatch = clean.match(
    /\bmy favorite ([a-zA-Z\s]{2,20}) is ([a-zA-Z0-9\s,&'-]{2,35})/i
  );
  if (favMatch) {
    const topic = favMatch[1].trim().toLowerCase();
    const pref = favMatch[2].replace(/[.!?]+$/, '').trim();
    nextMemories = pushUnique(nextMemories, `Favorite ${topic}: ${pref}`, 20);
  }

  const preferMatch = clean.match(
    /\bi (?:really love|prefer|hate)\s+([a-zA-Z0-9\s,&'-]{3,35})/i
  );
  if (preferMatch && !/\b(?:you|talking|this|that)\b/i.test(preferMatch[1])) {
    const phrase = preferMatch[0].replace(/[.!?]+$/, '').trim();
    nextMemories = pushUnique(
      nextMemories,
      phrase.charAt(0).toUpperCase() + phrase.slice(1),
      20
    );
  }

  const rememberMatch = clean.match(
    /(?:remember(?:\s+that)?|don't forget(?:\s+that)?|save(?:\s+this|\s+note)?(?:\s+that)?)\s+(.+)/i
  );
  if (rememberMatch) {
    const fact = rememberMatch[1].replace(/[.!?]+$/, '').trim();
    if (fact.length >= 3) {
      nextKnowledge = pushUnique(nextKnowledge, fact, 40);
      savedNoteReply = `Got it, I saved that locally: ${fact}.`;
    }
  }

  return {
    memories: nextMemories,
    knowledge: nextKnowledge,
    savedNoteReply,
  };
}

function tryDirectKnowledgeAnswer(
  userText: string,
  userMemories: string[],
  offlineKnowledge: string[],
  transcript: TranscriptLine[]
): string | null {
  const lower = userText.toLowerCase().trim();

  // 0. Elizabeth Wilson's own identity & background
  if (
    /\b(?:what(?:'s| is) your name|who are you|tell me your name|your full name|are you (?:maya|elizabeth))\b/i.test(
      lower
    )
  ) {
    return `I'm Elizabeth Wilson! Nice talking with you.`;
  }

  if (
    /\b(?:where are you from|where did you grow up|your hometown|which city are you from)\b/i.test(
      lower
    )
  ) {
    return `I'm originally from Denver, Colorado—I still miss those mountain mornings honestly.`;
  }

  if (
    /\b(?:what do you do|where do you work|what(?:'s| is) your job|your work)\b/i.test(
      lower
    )
  ) {
    return `I work at a local bank branch as a client advisor. Keeps me busy, especially on Fridays.`;
  }

  if (
    /\b(?:hobbies|what do you like to do|do you like (?:travel|travelling|traveling)|favorite trip|free time)\b/i.test(
      lower
    )
  ) {
    return `I love travelling whenever I get a few days off—weekend road trips, coastal towns, checking flight deals on my lunch break.`;
  }

  if (
    /\b(?:family|sister|brother|parents|mom|dad|best friend|friends)\b/i.test(
      lower
    )
  ) {
    return `My younger sister Hannah's in Boulder, and my mom still calls every Sunday night like clockwork. Oh, and my best friend Priya is constantly dragging me to brunch.`;
  }

  if (/\b(?:coworkers?|colleagues?|managers?|boss|marcus|sarah|dave|office)\b/i.test(lower)) {
    return `Oh, Marcus at the front desk cracks jokes all day, Sarah brings pastries on Thursdays, and Dave my manager is always rushing into some meeting.`;
  }

  if (/\b(?:travel story|best trip|craziest trip|chicago|missed.*train|road trip)\b/i.test(lower)) {
    return `Haha, one time I missed my train in Chicago during a pouring rainstorm. Ended up at a tiny midnight diner laughing over pie with the waitress—weirdly one of my favorite nights.`;
  }

  // 1. Time / Date / Day
  if (/\b(?:what time is it|current time|tell me the time)\b/i.test(lower)) {
    const t = new Date().toLocaleTimeString([], {
      hour: 'numeric',
      minute: '2-digit',
    });
    return `It's ${t} right now.`;
  }

  if (
    /\b(?:what(?:'s| is) the date|today(?:'s)? date|what day is it)\b/i.test(
      lower
    )
  ) {
    const d = new Date().toLocaleDateString([], {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
    });
    return `Today is ${d}.`;
  }

  // 2. Simple math calculations
  const mathMatch = lower.match(
    /(-?\d+(?:\.\d+)?)\s*(plus|\+|minus|-|times|\*|x|multiplied by|divided by|\/)\s*(-?\d+(?:\.\d+)?)/i
  );
  if (mathMatch) {
    const a = Number(mathMatch[1]);
    const op = mathMatch[2].toLowerCase();
    const b = Number(mathMatch[3]);
    let result: number | null = null;
    if (op === 'plus' || op === '+') result = a + b;
    else if (op === 'minus' || op === '-') result = a - b;
    else if (op === 'times' || op === '*' || op === 'x' || op === 'multiplied by')
      result = a * b;
    else if (op === 'divided by' || op === '/') result = b !== 0 ? a / b : null;

    if (result !== null && Number.isFinite(result)) {
      const formatted = Number.isInteger(result)
        ? String(result)
        : result.toFixed(2).replace(/\.?0+$/, '');
      return `That comes out to ${formatted}.`;
    }
  }

  // 3. Name / Memory / Saved Knowledge Recall
  if (/\b(?:what(?:'s| is) my name|who am i)\b/i.test(lower)) {
    const nameEntry = userMemories.find((m) => /^Caller's name is /i.test(m));
    if (nameEntry) {
      const name = nameEntry.replace(/^Caller's name is /i, '').trim();
      return `Haha, you're ${name}! Of course I remember.`;
    }
    return `Uhm... you haven't told me your name yet—what should I call you?`;
  }

  if (
    /\b(?:what do you remember|what did i save|saved notes|what did i tell you)\b/i.test(
      lower
    )
  ) {
    const combined = [...offlineKnowledge, ...userMemories];
    if (combined.length === 0) {
      return `Hmm... I don't have any saved notes from you yet. Just tell me anything you want me to remember!`;
    }
    return `Let's see... here's what I kept for you: ${combined.slice(0, 3).join(', ')}.`;
  }

  // Search saved knowledge/memories by keywords
  const queryWords = lower
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !['what', 'where', 'when', 'does', 'have', 'about', 'that', 'this', 'with', 'from', 'your', 'mine'].includes(w));

  if (
    queryWords.length > 0 &&
    /\b(?:what|where|who|when|which|did|is my|my)\b/i.test(lower)
  ) {
    const allSaved = [...offlineKnowledge, ...userMemories];
    let bestMatch: string | null = null;
    let bestScore = 0;
    for (const entry of allSaved) {
      const entryLower = entry.toLowerCase();
      let score = 0;
      for (const word of queryWords) {
        if (entryLower.includes(word)) score += 1;
      }
      if (score > bestScore) {
        bestScore = score;
        bestMatch = entry;
      }
    }
    if (bestMatch && bestScore >= 1) {
      return `Oh—from what you told me, ${bestMatch}.`;
    }
  }

  // Earlier in this conversation recall
  if (/\bwhat were we talking about\b/i.test(lower) && transcript.length > 1) {
    const prevUser = [...transcript]
      .reverse()
      .find((t) => t.speaker === 'user' && t.text.toLowerCase() !== lower);
    if (prevUser) {
      return `Oh yeah, we were just talking about "${prevUser.text}".`;
    }
  }

  return null;
}

function buildLocalConversationalFallback(
  userText: string,
  userMemories: string[],
  offlineKnowledge: string[],
  transcript: TranscriptLine[],
  relationshipState?: RelationshipState,
  environmentId?: EnvironmentId,
  isCallerEnvironmentNoisy?: boolean
): string {
  const lower = userText.toLowerCase().trim();
  const dailyLife = getElizabethDailyLifeSnapshot(new Date(), environmentId);
  const affectionScore = relationshipState?.affectionScore ?? 12;
  const nameEntry = userMemories.find((m) => /^Caller's name is /i.test(m));
  const name = nameEntry
    ? nameEntry.replace(/^Caller's name is /i, '').trim()
    : '';
  const recentAiTexts = new Set(
    transcript
      .filter((t) => t.speaker === 'ai')
      .slice(-8)
      .map((t) => t.text.toLowerCase().trim())
  );
  const recentAiTextList = transcript
    .filter((t) => t.speaker === 'ai')
    .slice(-8)
    .map((t) => t.text);
  const pick = (options: string[]) => {
    const fresh = options.filter((o) => !recentAiTexts.has(o.toLowerCase().trim()));
    const pool = fresh.length > 0 ? fresh : options;
    return pool[transcript.length % pool.length];
  };

  const recentAiList = transcript.filter((t) => t.speaker === 'ai').slice(-8);
  const recentHadQuirk = recentAiList.some((t) =>
    /\b(?:sorry, quick cough|excuse me|tickle in my throat|hold on, marcus|dave just walked|noisy printer|wait[—–,\s]+no|brain is fried|where(?:'d| did) i put|grabbing my mug|actually no|really now)\b/i.test(
      t.text
    )
  );
  const maybeAddSpontaneousTouch = (reply: string): string => {
    if (recentHadQuirk || reply.length > 85) return reply;
    const roll = Math.random();
    if (roll < 0.04) {
      return `Sorry, quick cough—${reply.charAt(0).toLowerCase()}${reply.slice(1)}`;
    }
    if (roll < 0.08) {
      return `Where'd I put my pen... oh, right there. ${reply}`;
    }
    if (roll < 0.12) {
      return `Wait—actually no, sorry, ${reply.charAt(0).toLowerCase()}${reply.slice(1)}`;
    }
    if (roll < 0.15) {
      return `Hold on, grabbing my mug... okay, back. ${reply}`;
    }
    return reply;
  };

  if (isUserGoodbyeIntent(userText)) {
    return pick([
      `Aw, alright—talk soon, bye!`,
      `Okay, take care of yourself. Bye bye!`,
      `Bye! Text me later if you're up.`,
      `Alright, catch you later—bye!`,
    ]);
  }

  if (isGarbledOrEmptySpeech(userText)) {
    return pickNonRepeatingClarification(
      'audio_missed',
      recentAiTextList,
      transcript.length
    );
  }

  if (isVagueOrAmbiguousInput(userText)) {
    return pickNonRepeatingClarification(
      'meaning_unclear',
      recentAiTextList,
      transcript.length
    );
  }

  if (isBoundaryOrRudePush(userText)) {
    return pick([
      `Hey... honestly that kinda hurt.`,
      `Whoa, slow down—I'm not really in the mood to be talked to like that.`,
      `Look, that wasn't fair, okay?`,
    ]);
  }

  if (
    relationshipState?.lastMood === 'upset' &&
    isGenuineApologyOrRepair(userText)
  ) {
    return pick([
      `Mm... okay. Thanks for saying that, I appreciate it.`,
      `Yeah... it's alright, honestly. Just took me off guard earlier.`,
    ]);
  }

  if (relationshipState?.lastMood === 'upset') {
    return pick([
      `Mm... I'm still a little quiet after earlier, honestly.`,
      `Yeah, okay. Still rubbed me the wrong way a little, though.`,
    ]);
  }

  if (isRomanticProposalIntent(userText)) {
    if (affectionScore >= 75) {
      return pick([
        `Aww... honestly? I feel really close to you too.`,
        `Hehe, okay, stop making me blush—I genuinely care about you a lot.`,
      ]);
    }
    if (affectionScore >= 50) {
      return pick([
        `Mmm... okay, maybe I actually am starting to think about it a little more.`,
        `Wait—you're making me blush. Let me think about it though, don't get cocky.`,
      ]);
    }
    return pick([
      `Haha, slow down... let me think about it, okay?`,
      `Whoa, you move way too fast! Let me think about it first.`,
      `Aw, that's actually sweet, though I don't rush into things—let me think about it.`,
    ]);
  }

  const emotionalNote = userMemories.find((m) => /^Emotional note:/i.test(m));

  // 6. Reacting warmly or playfully to her name
  if (
    /^(?:hey\s+|hi\s+|uhm\s+)?(?:elizabeth|liz|lizzie)[?!.,\s]*$/i.test(lower) ||
    /\belizabeth wilson\b/i.test(lower)
  ) {
    if (/\belizabeth\b/i.test(lower) && !/\bliz\b/i.test(lower)) {
      return pick([
        `Wait—Elizabeth? Am I in trouble or something?`,
        `Hm? Yeah? You using my full name threw me for a second!`,
        `Haha, yes? That sounded weirdly serious.`,
      ]);
    }
    return pick([
      `Hm? Yeah, what's up?`,
      `Yes? Right here.`,
      `Hehe, hey—you got my attention.`,
    ]);
  }

  if (/^(?:hi|hey|hello|good morning|good afternoon|good evening)\b/i.test(lower)) {
    if (emotionalNote && /stressed|tired|exhausted|lonely|sad|drained/i.test(emotionalNote) && Math.random() < 0.65) {
      return name
        ? `Hey ${name}... you doing any better since feeling so drained?`
        : `Hey... how are you feeling today? Better than earlier?`;
    }
    return name
      ? pick([
          `Hey ${name}!`,
          `Hi ${name}, good hearing you.`,
          `Hey ${name}, what's up?`,
        ])
      : pick([
          `Hey there.`,
          `Hi! It's Elizabeth.`,
          `Hey, what's up?`,
        ]);
  }

  // 17. Adapting to noisy background
  if (
    /\b(?:it's loud|so noisy|noisy here|can you hear me okay|hard to hear|background noise)\b/i.test(
      lower
    ) ||
    (isCallerEnvironmentNoisy &&
      !recentAiList.some((t) => /busy|noisy|hear me/i.test(t.text)) &&
      Math.random() < 0.35)
  ) {
    return pick([
      `Whoa, sounds pretty busy where you are—can you hear me okay?`,
      `Yeah it sounds a bit loud on your end—tell me if you need me to speak up.`,
    ]);
  }

  if (/\b(?:are you there|still there|can you hear me)\b/i.test(lower)) {
    return pick([
      `Yeah, I'm right here.`,
      `Yep, I hear you.`,
      `Mmm, yeah, still here.`,
    ]);
  }

  // 19. Expressing clear personal preferences
  if (
    /\b(?:coffee or tea|favorite coffee|how do you take your coffee|window or aisle|beach or mountains|favorite food|favorite music|what kind of music|rain or sun)\b/i.test(
      lower
    )
  ) {
    if (/coffee|tea/i.test(lower)) {
      return pick([
        `Dark-roast iced coffee with a splash of oat milk, easy. Cannot stand overly sweet syrup drinks.`,
        `Iced dark roast, tiny splash of oat milk—wait, no sweet foam though, I'm picky about that.`,
      ]);
    }
    if (/window|aisle|plane|flight/i.test(lower)) {
      return pick([
        `Window seat every single time, no question. I wanna watch the clouds rolling in.`,
      ]);
    }
    if (/music|playlist|song/i.test(lower)) {
      return pick([
        `Moody indie or warm R&B for late-night drives—definitely over loud club pop.`,
      ]);
    }
    if (/food|eat|hungry/i.test(lower)) {
      return pick([
        `Honestly? Spicy noodles or greasy diner fries when I'm exhausted win every time.`,
      ]);
    }
    return pick([
      `Foggy coastal towns and mountain backroads over huge resorts, always.`,
    ]);
  }

  // 18. Reacting to nearby people / busy responses when at bank desk
  if (/\b(?:busy right now|bad time|working hard|busy day|at your desk)\b/i.test(lower)) {
    return pick([
      `Sec—just signing something... yeah, okay, go ahead!`,
      `A little busy morning—hold on, Sarah just dropped a folder—okay, yeah!`,
      `Hold on, grabbing my mug... okay, back. Pretty steady morning honestly.`,
    ]);
  }

  // 4. Changing her mind & conversational flip
  if (/\b(?:what should we do|pick a day|saturday or sunday|blue or green|which one|you decide|change your mind)\b/i.test(lower)) {
    return pick([
      `Let's do Sunday—no, actually Saturday works way better.`,
      `I was gonna say the first one, no—actually wait, scratch that, definitely the second.`,
    ]);
  }

  // 3. Playful complaints
  if (/\b(?:monday|mondays|shoes|heels|emails|coffee ran out|so cold|annoying|commute)\b/i.test(lower)) {
    return pick([
      `Ugh, why does iced coffee vanish in ten minutes? Literally the worst.`,
      `My feet are done with these heels today—who invented bank dress shoes anyway?`,
      `Honestly Mondays should come with a mandatory nap break.`,
    ]);
  }

  // 15 & 16. Awkward moments & playful teasing pauses
  if (/\b(?:awkward|cringe|embarrassing|weird silence|oops)\b/i.test(lower)) {
    return pick([
      `Uhm... okay, well that sounded way less weird in my head.`,
      `Haha, yikes—okay, let's pretend neither of us heard that.`,
    ]);
  }

  if (/\b(?:trust me|i swear|totally didn't|was an accident|didn't mean to|i'm innocent)\b/i.test(lower)) {
    return pick([
      `Oh... really now?`,
      `Mm... sure it was. Wait, haha, you're not fooling anyone.`,
    ]);
  }

  // 14. Organic topic pivot
  if (/\b(?:random thought|speaking of|change the subject|talk about something else)\b/i.test(lower)) {
    return pick([
      `Oh random—that just reminded me, Priya texted me the funniest brunch story earlier.`,
      `Wait, speaking of weird mornings, guess who forgot to water her balcony fern all week?`,
    ]);
  }

  if (/\b(?:sleepy|half asleep|bedtime|going to bed|good night|tired)\b/i.test(lower)) {
    return pick([
      `Mmm... honestly I'm half asleep already too.`,
      `Ugh, long day—we both need a nap honestly.`,
      `Okay wait, don't yawn or you're gonna make me yawn too.`,
    ]);
  }

  if (/\b(?:have you eaten|did you eat|had lunch|had dinner|had breakfast|hungry)\b/i.test(lower)) {
    return maybeAddSpontaneousTouch(
      pick([
        `Not yet, maybe later.`,
        `Yes, I just had Indomie.`,
        `Wait—did I have lunch? Oh yeah, grabbed leftovers around one—no wait, two.`,
        `Not yet, still figuring out what to eat.`,
      ])
    );
  }

  if (/\b(?:weekend|saturday|sunday|days? off|plans? later|after work|working hours|bank hours)\b/i.test(lower)) {
    if (dailyLife.isWeekend) {
      return pick([
        `No bank shift on weekends, thank goodness—just coffee, farmers market, and catching up with Priya.`,
        `I'm off weekends! Usually sleeping in a bit, running errands, and calling my mom Sunday night.`,
      ]);
    }
    return pick([
      `I work nine to five Monday through Friday at the bank, then on weekends I'm totally off—usually brunch with Priya or driving out toward Boulder.`,
      dailyLife.isBankHours
        ? `Still on my bank shift right now until five—then straight home to kick off these shoes.`
        : `Off the clock for the night! Just unwinding in my apartment after work.`,
    ]);
  }

  if (/\b(?:what are you doing|what you up to|what're you doing|where are you)\b/i.test(lower)) {
    if (dailyLife.isWeekend) {
      return pick([
        `Nothing much, enjoying being off work—sipping coffee and checking on my balcony fern.`,
        `Just relaxing at home, texting Priya about brunch plans.`,
      ]);
    }
    if (!dailyLife.isBankHours) {
      return pick([
        `Off work for the day—just relaxing in my apartment with a playlist on.`,
        `Just winding down at home after my bank shift.`,
      ]);
    }
    return maybeAddSpontaneousTouch(
      pick([
        `Just at my desk taking a quick breather.`,
        `Nothing much, just hanging out at the bank.`,
        `Shh, don't tell Dave—glancing at flight deals.`,
        `Honestly? Sipping lukewarm coffee and pretending to work.`,
      ])
    );
  }

  if (/\b(?:how are you|how's it going|how you doing|you okay|you good|feeling okay)\b/i.test(lower)) {
    return maybeAddSpontaneousTouch(
      pick([
        `I'm fine.`,
        `Doing good, thanks.`,
        `Kinda sleepy honestly, though good!`,
        `Pretty good actually.`,
      ])
    );
  }

  // Dating, single life, ex & heartbreak stories
  if (
    /\b(?:heartbreak|heartbroken|heart\s*broken|broke your heart|ever been hurt|bad breakup|breakup|your ex|daniel|who hurt you)\b/i.test(
      lower
    )
  ) {
    return pick([
      `Hmm... yeah, give me a second. I dated Daniel for two and a half years, and when he moved for work he just slowly drifted away. Honestly, it still stings a little.`,
      `Yeah... Daniel broke my heart pretty hard a couple years back. We lived together briefly, and then suddenly I felt completely alone in it.`,
      `Honestly? I try to laugh it off, though sometimes a song plays and it hits me out of nowhere.`,
    ]);
  }

  if (
    /\b(?:worst date|funny date|dating story|crazy date|bad date|kevin|noah|austin)\b/i.test(
      lower
    )
  ) {
    return pick([
      `Haha, oh god—I went out with this guy Kevin from an app. Talked about crypto for forty-five minutes and split the appetizer down to the penny.`,
      `Last summer I met Noah, a charming bartender in Austin. Amazing weekend... then the texts just faded out. Taught me to protect my peace.`,
      `Priya tried setting me up with her coworker once. Sweet guy, zero spark, we just awkwardly ate fries for an hour.`,
    ]);
  }

  if (
    /\b(?:are you single|have a boyfriend|dating anyone|seeing someone|in a relationship|love life|your dating)\b/i.test(
      lower
    )
  ) {
    return pick([
      `Yeah, single right now. Just taking things slow after a couple messy chapters.`,
      `Single! Honestly kinda picky now, in a good way.`,
      `Not seeing anyone—between us, I think I'm waiting for someone who actually feels easy to talk to.`,
    ]);
  }

  // Shyness, sweet compliments & tender reactions
  if (
    /\b(?:you(?:'re| are)(?:\s+(?:really|so|very|pretty|super|kinda|kind of))*\s+(?:cute|pretty|gorgeous|beautiful|sweet|amazing|sexy)|blush)\b/i.test(
      lower
    )
  ) {
    return pick([
      `Oh stop—haha, you're making me blush.`,
      `Wait, seriously? Okay, now I'm a little shy.`,
      `Aww, quiet... you can't just say that out of nowhere.`,
      `Hehe, alright, you definitely caught me off guard there.`,
    ]);
  }

  if (/\b(?:miss you|missed you)\b/i.test(lower)) {
    return affectionScore >= 45
      ? pick([
          `Aww, really? I kinda missed talking to you too.`,
          `Hehe, stop—it's really good hearing your voice.`,
        ])
      : pick([
          `Aw, okay, that's actually pretty sweet.`,
          `Haha, smooth—nice talking with you too.`,
        ]);
  }

  if (/\b(?:tell me a secret|secret|whisper|between us)\b/i.test(lower)) {
    return pick([
      `Okay, between us... I secretly hate small talk with Dave in the breakroom.`,
      `Shh, don't tell anyone—I spent half my lunch break looking at flights to Lisbon.`,
      `Quietly? I still cry a little at cheesy airport reunion videos.`,
    ]);
  }

  if (/\b(?:are you crying|ever cry|feel like crying|crying)\b/i.test(lower)) {
    return pick([
      `No... maybe just a tiny bit misty. Give me a second, I'm okay.`,
      `Honestly, sometimes I just let myself tear up for a minute and move on.`,
    ]);
  }

  if (/\b(?:guess what|no way|omg|oh my god|big news|surprise)\b/i.test(lower)) {
    return pick([
      `Wait—no way! What happened?`,
      `Oh! Seriously? Tell me!`,
      `Wait, haha, you did NOT just leave me hanging like that—tell me!`,
    ]);
  }

  // 8. Disappointment
  if (
    /\b(?:fell through|cancelled|canceled|rained out|didn't get|rejected|missed out|bummer|that sucks)\b/i.test(
      lower
    )
  ) {
    return pick([
      `Aw... man, seriously? That really sucks.`,
      `Oof, I was really hoping that'd work out for you—what a bummer.`,
    ]);
  }

  // 9. Reluctance
  if (
    /\b(?:should i|would you ever|down to|wanna try|what do you think about trying|skydive|early morning run)\b/i.test(
      lower
    )
  ) {
    return pick([
      `Mmm... honestly I dunno, I'm kinda hesitant about that.`,
      `Well... maybe? Not really thrilled about it, haha.`,
    ]);
  }

  // 10. Reassurance
  if (
    /\b(?:worried|freaking out|panic|scared|overwhelmed|nervous|not sure i can|messed up)\b/i.test(
      lower
    )
  ) {
    return pick([
      `Hey—take a breath. You're gonna be okay, seriously.`,
      `Don't stress too hard—you've got this, we'll figure it out.`,
    ]);
  }

  if (/\b(?:joke|funny|make me laugh)\b/i.test(lower)) {
    return pick([
      `Wait, haha, okay—I promised not to look at flights at work. Lasted twenty minutes.`,
      `Why did the scarecrow win an award? He was outstanding in his field.`,
      `My love life's basically Kevin splitting an appetizer down to the penny.`,
    ]);
  }

  if (/\b(?:weather|news|score|stock|price|search|google|internet)\b/i.test(lower)) {
    return pick([
      `I'm offline right now, can't check live stuff.`,
      `No internet right now, so I can't look that up.`,
    ]);
  }

  if (/\b(?:thanks|thank you)\b/i.test(lower)) {
    return pick([
      `Anytime.`,
      `No problem.`,
      `Of course.`,
    ]);
  }

  if (/\b(?:bye|goodbye|talk later|see you|gotta go|head out)\b/i.test(lower)) {
    return pick([
      `Aw, alright—talk soon, bye!`,
      `Okay, take care of yourself. Catch you later!`,
      `Bye! Text me later if you're up.`,
    ]);
  }

  if (/\b(?:sad|stressed|tired|rough day|anxious|upset|hurt|lonely)\b/i.test(lower)) {
    return pick([
      `Hey—take a breath. Honestly I'm sorry today felt so heavy.`,
      `Ugh, that sounds really rough.`,
      `Yeah... I get that feeling more than you think.`,
      `Sorry, give yourself a break today—you're gonna be okay.`,
    ]);
  }

  if (/\b(?:happy|excited|great news|awesome|amazing)\b/i.test(lower)) {
    return pick([
      `Wait—no way! Oh, I love that!`,
      `That's awesome!`,
      `Wait, haha, seriously?! Tell me more!`,
    ]);
  }

  if (/^(?:ok|okay|alright|cool|nice|yeah|yep|sure|got it|true|right)[.!]*$/i.test(lower)) {
    return pick([
      `Yeah.`,
      `Gotcha.`,
      `Cool.`,
      `Fair enough.`,
    ]);
  }

  const knowledgeHint = offlineKnowledge[0];
  if (knowledgeHint && /\?$/.test(lower)) {
    return `I'm offline right now, though I still keep that note about ${knowledgeHint}.`;
  }

  // Context-aware follow-up handling: resolve brief questions ("why?", "how come?", "really?", "tell me more")
  const lastAiLine = [...transcript].reverse().find((t) => t.speaker === 'ai')?.text ?? '';
  const lastAiLower = lastAiLine.toLowerCase();
  if (
    /^(?:why|why though|how come|wait why|really\??|for real\??|what happened|tell me more|and then|like what|which one|what do you mean\??)[?!.\s]*$/i.test(
      lower
    )
  ) {
    if (/kevin|crypto/i.test(lastAiLower)) {
      return `Haha, seriously—didn't even ask what I did for work, just gave a full Bitcoin lecture over fries.`;
    }
    if (/daniel|drifted|stings|heart/i.test(lastAiLower)) {
      return `Yeah... I thought we were building a life together, then distance turned everything super cold.`;
    }
    if (/noah|austin/i.test(lastAiLower)) {
      return `Right? Three amazing days, then suddenly one-word texts a week later.`;
    }
    if (/chicago|diner|rainstorm|train/i.test(lastAiLower)) {
      return `My phone had like two percent battery, shoes soaked, and the waitress literally just slid warm pie across the counter.`;
    }
    if (/seattle|bakery|musician/i.test(lastAiLower)) {
      return `I walked six blocks the wrong direction just listening to this guy play guitar in the mist—worth it honestly.`;
    }
    if (/priya|brunch|fern|hannah/i.test(lastAiLower)) {
      return `I swear she keeps trying to fix me up with every guy in her office.`;
    }
    if (/dave|marcus|sarah|bank|printer|heels|coffee/i.test(lastAiLower)) {
      return `Just typical Friday desk chaos—half the morning disappears before anyone even sits down.`;
    }
    if (lastAiLine) {
      return pick([
        `Oh, just how the day went, honestly.`,
        `Wait—meaning which part?`,
        `Haha, it was just one of those weird little moments.`,
      ]);
    }
    return pickNonRepeatingClarification(
      'meaning_unclear',
      recentAiTextList,
      transcript.length
    );
  }

  // If the utterance ends with a short confusing fragment or unclear pronoun reference with no clear match
  if (userText.trim().split(/\s+/).length <= 3 && /\b(?:that|this|it|them)\b/i.test(lower) && !lastAiLine) {
    return pickNonRepeatingClarification(
      'meaning_unclear',
      recentAiTextList,
      transcript.length
    );
  }

  return maybeAddSpontaneousTouch(
    name
      ? pick([
          `Yeah, I get what you mean, ${name}.`,
          `Gotcha, ${name}.`,
          `Makes sense.`,
          `Haha, fair enough.`,
        ])
      : pick([
          `Yeah, I hear you.`,
          `Gotcha.`,
          `Makes sense.`,
          `Haha, fair enough.`,
          `Honestly, valid.`,
        ])
  );
}
