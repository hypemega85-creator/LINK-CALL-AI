import {
  LiveServerMessage,
  Modality,
  ThinkingLevel,
} from '@google/genai';
import { ENGLISH_LOCALE, ENGLISH_ONLY_SYSTEM_RULE } from '../src/utils/englishOnly.ts';
import { getLiveAiClient, getStandardAiClient, SERVER_CONFIG } from './config.ts';

export interface BankCustomerScenario {
  id: string;
  customerName: string;
  voiceId: string;
  voiceStyle: string;
  title: string;
  issueBrief: string;
  fallbackLines: Array<{ speaker: 'Customer' | 'Elizabeth'; text: string }>;
}

const SCENARIOS: BankCustomerScenario[] = [
  {
    id: 'missing-pension',
    customerName: 'Arthur',
    voiceId: 'en-us-storyteller-12',
    voiceStyle:
      'Natural 65-year-old American man, mature, slightly rough, warm unhurried voice, mildly concerned about his pension deposit, with realistic soft breathing, natural pauses, and slight hesitation—never exaggerated or theatrical',
    title: 'Missing Pension Deposit',
    issueBrief:
      'Arthur is expecting his monthly Social Security pension deposit which usually arrives by the 3rd, cannot see it on his paper slip, worries he will miss his electric bill, and briefly interrupts while digging in his coat pocket for his glasses.',
    fallbackLines: [
      {
        speaker: 'Customer',
        text: 'Excuse me, miss—my pension check still is not showing up, and it always hits by the third of the month.',
      },
      {
        speaker: 'Elizabeth',
        text: 'No trouble at all, sir. Can I see your ID or debit card real quick so I can look?',
      },
      {
        speaker: 'Customer',
        text: 'Hang on, let me find my glasses... wait, here it is. My electric bill is due Friday and I hate being late.',
      },
      {
        speaker: 'Elizabeth',
        text: "I hear you, Mr. Miller. Let me check... okay, yeah, I see it sitting right here as pending. Monday's holiday slowed clearing by one day, so it posts first thing tomorrow morning.",
      },
      {
        speaker: 'Customer',
        text: 'Oh, thank goodness. Sorry to fuss—could you print me a slip so I can show my daughter?',
      },
      {
        speaker: 'Elizabeth',
        text: 'Of course, printing that right now. Here you go, sir—you are all set.',
      },
      {
        speaker: 'Customer',
        text: 'Bless your heart, miss. Thank you for being so patient with an old man.',
      },
    ],
  },
  {
    id: 'locked-debit-card',
    customerName: 'Walter',
    voiceId: 'en-us-csagent-15',
    voiceStyle:
      'Natural 65-year-old Southern American man, mature, slightly rough, warm voice, mildly embarrassed and annoyed that his debit card declined at the pharmacy, speaking with natural breathing, pauses, and unhurried rhythm—never theatrical',
    title: 'Declined Debit Card',
    issueBrief:
      'Walter tried to pay for his blood-pressure prescription at the pharmacy and his debit card declined twice in front of a line of people. He thinks the bank cancelled his card without telling him, and realizes he accidentally typed the wrong PIN.',
    fallbackLines: [
      {
        speaker: 'Customer',
        text: 'Miss, my debit card just declined twice over at the pharmacy with folks lined up right behind me.',
      },
      {
        speaker: 'Elizabeth',
        text: "Oh no, I'm so sorry about that—let me pull up your card right away, sir.",
      },
      {
        speaker: 'Customer',
        text: "I have plenty of money sitting in that account! Why'd you folks shut my card off without calling me?",
      },
      {
        speaker: 'Elizabeth',
        text: "I totally understand why you're upset, Mr. Bennett. Looks like three wrong PIN tries locked it this morning.",
      },
      {
        speaker: 'Customer',
        text: 'Three? Oh Lord... wait, I bet I punched in my old house alarm code by mistake.',
      },
      {
        speaker: 'Elizabeth',
        text: "Happens all the time, honestly. Your money's safe—just confirm your birthday and I'll unlock it right now.",
      },
      {
        speaker: 'Customer',
        text: 'Well thank heavens. Sorry for snapping at you earlier, young lady.',
      },
    ],
  },
  {
    id: 'surprise-fee',
    customerName: 'Harold',
    voiceId: 'algenib',
    voiceStyle:
      'Natural 65-year-old American man, mature, warm, slightly rough weathered tone, calm yet politely irritated by an unexpected twelve-dollar monthly fee, using realistic breaths, pauses, and gentle hesitation—never exaggerated',
    title: 'Unexpected Monthly Fee',
    issueBrief:
      'Harold has banked at this branch for 22 years and spotted a new $12 monthly maintenance fee on his mailed statement. He asks pointed questions, grumbles gently about computers, and appreciates Elizabeth waiving it clearly.',
    fallbackLines: [
      {
        speaker: 'Customer',
        text: "Miss, I've banked here twenty-two years and suddenly you charged me twelve dollars for my own savings account.",
      },
      {
        speaker: 'Elizabeth',
        text: "Let me look at that right away, Mr. Jenkins—what's the line you circled in red?",
      },
      {
        speaker: 'Customer',
        text: 'Right there! Twelve dollars! Nobody asked me, nobody wrote me a letter, nothing.',
      },
      {
        speaker: 'Elizabeth',
        text: "I see it—the system updated minimums last month, though you qualify for our senior waiver. I'm refunding it and making it permanent right now.",
      },
      {
        speaker: 'Customer',
        text: 'Permanently? So I will not be back here next month arguing with a computer?',
      },
      {
        speaker: 'Elizabeth',
        text: "Not on my watch—here's your confirmation slip showing the full refund, sir.",
      },
      {
        speaker: 'Customer',
        text: 'Alright then. I appreciate how you take care of folks.',
      },
    ],
  },
  {
    id: 'double-charge',
    customerName: 'Frank',
    voiceId: 'en-us-knox',
    voiceStyle:
      'Natural 65-year-old East Coast American man, mature, warm, slightly rough everyday voice, concerned about being double-charged at the grocery store, speaking with natural breaths, short pauses, and realistic hesitation—never caricatured',
    title: 'Double Grocery Charge',
    issueBrief:
      'Frank brings in a crumpled grocery receipt showing $68.40 charged twice on his checking ledger. He interrupts briefly worried someone stole his card details, then listens closely as Elizabeth explains pending authorizations.',
    fallbackLines: [
      {
        speaker: 'Customer',
        text: 'Sorry to cut in, miss—the grocery store charged me sixty-eight dollars and forty cents twice!',
      },
      {
        speaker: 'Elizabeth',
        text: 'Good thing you came straight in, sir—let me inspect those two entries real quick.',
      },
      {
        speaker: 'Customer',
        text: 'Same afternoon, same bag of apples and coffee. My neighbor got scammed last week, so I am watching everything.',
      },
      {
        speaker: 'Elizabeth',
        text: "You're smart to check. Only one actually posted, Mr. Novak—the second's just a temporary hold from a slow card reader. It drops off within forty-eight hours.",
      },
      {
        speaker: 'Customer',
        text: 'And what if it does not drop off by Thursday?',
      },
      {
        speaker: 'Elizabeth',
        text: "Just stop right back in or give me a ring, and I'll dispute it with you on the spot.",
      },
      {
        speaker: 'Customer',
        text: 'Fair enough. Thank you kindly, miss.',
      },
    ],
  },
  {
    id: 'paper-statements',
    customerName: 'Eugene',
    voiceId: 'en-us-podcaster-1',
    voiceStyle:
      'Natural 65-year-old American man, mature, warm, slightly rough velvety voice, politely frustrated with online banking passwords and preferring paper statements, with soft breathing, natural pauses, and unhurried everyday pacing',
    title: 'Online Login & Paper Statements',
    issueBrief:
      'Eugene got locked out of his online account trying to check his balance, grumbles warmly about tiny phone keyboards, and asks to switch back to mailed paper statements at no charge.',
    fallbackLines: [
      {
        speaker: 'Customer',
        text: 'Good afternoon, dear—this phone banking app keeps locking me out every single time I check my balance.',
      },
      {
        speaker: 'Elizabeth',
        text: 'I hear that a lot, Mr. Ross. Those little buttons are no fun. Want me to switch you back to mailed paper statements?',
      },
      {
        speaker: 'Customer',
        text: 'Honestly, yes—just real paper with my morning coffee. Are they gonna charge me five bucks for that?',
      },
      {
        speaker: 'Elizabeth',
        text: "Not with your account tier, no fee at all. I'm switching it over right now and printing today's balance sheet for you.",
      },
      {
        speaker: 'Customer',
        text: 'Wait—it starts right next month? And no more secret password headaches?',
      },
      {
        speaker: 'Elizabeth',
        text: 'Starts right next cycle, zero password headaches. Here you go, sir.',
      },
      {
        speaker: 'Customer',
        text: 'Oh, wonderful. Thank you so very much, young lady.',
      },
    ],
  },
  {
    id: 'grandson-transfer',
    customerName: 'Stanley',
    voiceId: 'en-us-arlo',
    voiceStyle:
      'Natural 65-year-old Northwest American man, mature, warm, slightly rough steady voice, earnest and a bit hesitant while sending money to his grandson at college, with realistic breathing and thoughtful pauses',
    title: 'Transfer for Grandson',
    issueBrief:
      'Stanley wants to send $350 to his grandson at college for textbooks, worries about typing the routing number wrong, and asks patient follow-up questions while Elizabeth checks carefully.',
    fallbackLines: [
      {
        speaker: 'Customer',
        text: 'Excuse me, miss—I need to send three hundred fifty dollars to my grandson at college for textbooks.',
      },
      {
        speaker: 'Elizabeth',
        text: 'Sure thing, Mr. Cooper—quick check first, did you speak with him directly on the phone about it?',
      },
      {
        speaker: 'Customer',
        text: 'Sure did, last night. His checking ends in nine-zero-five—wait, let me squint at this slip... yeah, nine-zero-five.',
      },
      {
        speaker: 'Elizabeth',
        text: "Got it verified, no transfer fee, and it lands in one to two business days. Want 'textbooks' in the memo line?",
      },
      {
        speaker: 'Customer',
        text: 'Yes please—maybe he will skip ordering pizza this week!',
      },
      {
        speaker: 'Elizabeth',
        text: "All submitted—here's your confirmation slip, sir.",
      },
      {
        speaker: 'Customer',
        text: 'Thank you kindly, miss. You have a good rest of your day.',
      },
    ],
  },
];

const HOLD_LINES = [
  'Give me a minute, let me attend to this customer.',
];

const RETURN_LINES = [
  "Sorry about that, I'm back.",
];

export function pickRandomScenario(excludeId?: string): BankCustomerScenario {
  const pool = excludeId
    ? SCENARIOS.filter((s) => s.id !== excludeId)
    : SCENARIOS;
  const list = pool.length > 0 ? pool : SCENARIOS;
  return list[Math.floor(Math.random() * list.length)];
}

export function pickHoldLine(_lastHold?: string): string {
  return HOLD_LINES[0];
}

export function pickReturnLine(_lastReturn?: string): string {
  return RETURN_LINES[0];
}

function cleanSpokenText(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, '')
    .replace(/\|([^|]+)\|/g, '$1')
    .replace(/\[[^\]]+\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

async function generateFreshScript(
  scenario: BankCustomerScenario,
  timeoutMs = 3_500
): Promise<Array<{ speaker: 'Customer' | 'Elizabeth'; text: string }>> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const ai = getStandardAiClient();
    const request = ai.interactions.create({
      model: SERVER_CONFIG.memoryModel,
      generation_config: { thinking_level: 'low' },
      input: [
        `Write a crisp, realistic 35 to 48 second bank-counter dialogue between Elizabeth (warm, patient American female bank advisor) and ${scenario.customerName} (a natural, everyday 65-year-old American man).`,
        `Issue: ${scenario.issueBrief}`,
        'Rules: STRICTLY 6 to 7 short alternating lines total (~85 to 110 spoken words total so the two-way conversation lasts about 35 to 50 seconds). Sound natural, warm, and unscripted—include occasional gentle hesitation, natural pauses (...), short everyday phrasing, questions, and answers. Do NOT include any bracketed tags, XML tags, pipes, or stage directions—only spoken words and natural punctuation. Start with Customer speaking first. End with Customer thanking Elizabeth or Elizabeth wrapping up politely. Strictly English (en-US) only.',
      ].join('\n'),
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            lines: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  speaker: { type: 'string', enum: ['Customer', 'Elizabeth'] },
                  text: { type: 'string' },
                },
                required: ['speaker', 'text'],
              },
            },
          },
          required: ['lines'],
        },
      },
    });
    const timeoutPromise = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs);
    });
    const interaction = await Promise.race([request, timeoutPromise]);
    if (interaction) {
      const parsed = JSON.parse(interaction.output_text?.trim() || '{}') as {
        lines?: Array<{ speaker?: string; text?: string }>;
      };
      const valid = (parsed.lines ?? [])
        .filter(
          (l): l is { speaker: 'Customer' | 'Elizabeth'; text: string } =>
            (l.speaker === 'Customer' || l.speaker === 'Elizabeth') &&
            typeof l.text === 'string'
        )
        .map((l) => ({ speaker: l.speaker, text: cleanSpokenText(l.text) }))
        .filter((l) => l.text.length >= 6)
        .slice(0, 8);

      const hasBothSpeakers =
        valid.some((l) => l.speaker === 'Customer') &&
        valid.some((l) => l.speaker === 'Elizabeth');
      const totalWords = valid.reduce(
        (sum, l) => sum + l.text.split(/\s+/).filter(Boolean).length,
        0
      );

      if (valid.length >= 6 && hasBothSpeakers && totalWords >= 60 && totalWords <= 145) {
        return valid;
      }
    }
  } catch {
    // Fall back to curated rich script below
  } finally {
    if (timer) clearTimeout(timer);
  }
  return scenario.fallbackLines.map((l) => ({
    speaker: l.speaker,
    text: cleanSpokenText(l.text),
  }));
}

function sanitizeVoiceId(raw?: unknown): string {
  if (typeof raw !== 'string') return SERVER_CONFIG.defaultVoiceId;
  const trimmed = raw.trim();
  if (!/^[A-Za-z0-9_-]{2,64}$/.test(trimmed)) {
    return SERVER_CONFIG.defaultVoiceId;
  }
  return trimmed;
}

interface LiveSpeakerHandle {
  speak: (
    line: string,
    deliveryNote: string,
    onChunk: (base64Pcm24k: string) => void,
    signal?: AbortSignal,
    timeoutMs?: number
  ) => Promise<number>;
  close: () => void;
}

async function openLiveSpeaker(params: {
  voiceName: string;
  systemInstruction: string;
  temperature?: number;
  signal?: AbortSignal;
}): Promise<LiveSpeakerHandle> {
  const liveAi = getLiveAiClient();

  let activeAudioHandler: ((base64: string) => void) | null = null;
  let activeTurnResolver: (() => void) | null = null;
  let closed = false;

  const finishTurn = () => {
    const resolve = activeTurnResolver;
    activeTurnResolver = null;
    activeAudioHandler = null;
    resolve?.();
  };

  const connectOnce = (includeLanguageLock: boolean) =>
    liveAi.live.connect({
      model: SERVER_CONFIG.liveModel,
      config: {
        responseModalities: [Modality.AUDIO],
        temperature: params.temperature ?? 1.0,
        thinkingConfig: {
          thinkingLevel: ThinkingLevel.MINIMAL,
        },
        speechConfig: {
          ...(includeLanguageLock ? { languageCode: ENGLISH_LOCALE } : {}),
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: params.voiceName },
          },
        },
        systemInstruction: `${ENGLISH_ONLY_SYSTEM_RULE} ${params.systemInstruction}`,
      },
      callbacks: {
        onmessage: (message: LiveServerMessage) => {
          const content = message.serverContent;
          if (!content) return;
          for (const part of content.modelTurn?.parts ?? []) {
            if (part.inlineData?.data && activeAudioHandler) {
              activeAudioHandler(part.inlineData.data);
            }
          }
          if (content.turnComplete) {
            finishTurn();
          }
        },
        onerror: () => {
          finishTurn();
        },
        onclose: () => {
          closed = true;
          finishTurn();
        },
      },
    });

  let session;
  try {
    session = await connectOnce(true);
  } catch {
    session = await connectOnce(false);
  }

  return {
    speak: async (
      line: string,
      deliveryNote: string,
      onChunk: (base64Pcm24k: string) => void,
      signal?: AbortSignal,
      timeoutMs = 20_000
    ): Promise<number> => {
      if (closed || signal?.aborted) return 0;

      let totalBytes = 0;
      let idleTimer: ReturnType<typeof setTimeout> | null = null;
      let maxTimer: ReturnType<typeof setTimeout> | null = null;
      let onAbort: (() => void) | null = null;

      await new Promise<void>((resolve) => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          if (idleTimer) clearTimeout(idleTimer);
          if (maxTimer) clearTimeout(maxTimer);
          if (signal && onAbort) {
            signal.removeEventListener('abort', onAbort);
          }
          activeAudioHandler = null;
          activeTurnResolver = null;
          resolve();
        };

        const bumpIdle = () => {
          if (idleTimer) clearTimeout(idleTimer);
          idleTimer = setTimeout(done, 4_500);
        };

        activeTurnResolver = done;
        activeAudioHandler = (base64: string) => {
          if (settled || signal?.aborted) return;
          totalBytes += Buffer.from(base64, 'base64').length;
          onChunk(base64);
          bumpIdle();
        };

        onAbort = () => done();
        if (signal) {
          signal.addEventListener('abort', onAbort, { once: true });
        }
        maxTimer = setTimeout(done, timeoutMs);
        bumpIdle();

        try {
          session.sendClientContent({
            turns: [
              {
                role: 'user',
                parts: [
                  {
                    text: `Read ONLY this exact spoken line aloud naturally in English, with no extra intro, outro, or explanation (${deliveryNote}): "${line}"`,
                  },
                ],
              },
            ],
            turnComplete: true,
          });
        } catch {
          done();
        }
      });

      return totalBytes;
    },
    close: () => {
      closed = true;
      finishTurn();
      try {
        session.close();
      } catch {
        // Ignore close errors
      }
    },
  };
}

export interface BankSceneStreamEvent {
  type:
    | 'hold'
    | 'scene_start'
    | 'turn_start'
    | 'audio'
    | 'scene_end'
    | 'return'
    | 'done'
    | 'error';
  phase?: 'hold' | 'scene' | 'return';
  speaker?: 'elizabeth' | 'customer';
  line?: string;
  scenarioId?: string;
  customerName?: string;
  customerVoice?: string;
  title?: string;
  data?: string;
  durationSec?: number;
  error?: string;
}

export async function streamBankCustomerScene(params: {
  voiceName?: unknown;
  excludeScenarioId?: unknown;
  lastHoldLine?: unknown;
  lastReturnLine?: unknown;
  signal?: AbortSignal;
  emit: (event: BankSceneStreamEvent) => void;
}): Promise<void> {
  const elizabethVoice = sanitizeVoiceId(params.voiceName);
  const scenario = pickRandomScenario(
    typeof params.excludeScenarioId === 'string'
      ? params.excludeScenarioId
      : undefined
  );
  const holdLine = pickHoldLine(
    typeof params.lastHoldLine === 'string' ? params.lastHoldLine : undefined
  );
  const returnLine = pickReturnLine(
    typeof params.lastReturnLine === 'string' ? params.lastReturnLine : undefined
  );

  // Generate fresh script in parallel with connecting both real Gemini Live voice sessions.
  // Start Elizabeth's hold line immediately so there is no dead air while the script and customer connect.
  const scriptPromise = generateFreshScript(scenario, 3_500);
  const elizabethPromise = openLiveSpeaker({
    voiceName: elizabethVoice,
    temperature: 1.15,
    signal: params.signal,
    systemInstruction:
      'You are Elizabeth Wilson ("Liz"), a real 29-year-old American woman working at a bank. Speak ONLY the exact quoted line asked of you with relaxed everyday American pronunciation, contractions, subtle natural breathing, spontaneous pitch shifts, and genuine warmth—never polished announcer speech and zero extra commentary.',
  });
  const customerPromise = openLiveSpeaker({
    voiceName: scenario.voiceId,
    temperature: 0.95,
    signal: params.signal,
    systemInstruction: `You are ${scenario.customerName}, a natural 65-year-old American man visiting your local bank branch: ${scenario.voiceStyle}. Speak ONLY the exact quoted line asked of you with an authentic, mature, slightly rough, warm voice—include soft natural breathing, subtle pauses, and believable hesitation without ever sounding theatrical, cartoonish, or robotic. Zero extra commentary.`,
  });
  // Capture early resolution/rejection so cleanup always closes the customer socket safely
  let elizabethSpeaker: LiveSpeakerHandle | null = null;
  let customerSpeaker: LiveSpeakerHandle | null = null;
  customerPromise.then(
    (h) => {
      customerSpeaker = h;
    },
    () => {
      // handled when awaited below
    }
  );

  try {
    elizabethSpeaker = await elizabethPromise;
    if (params.signal?.aborted) return;

    let totalBytes = 0;

    // 1. HOLD — Elizabeth audibly tells the caller to wait a minute
    params.emit({
      type: 'hold',
      phase: 'hold',
      speaker: 'elizabeth',
      line: holdLine,
      scenarioId: scenario.id,
      customerName: scenario.customerName,
      customerVoice: scenario.voiceId,
      title: scenario.title,
    });
    params.emit({
      type: 'turn_start',
      phase: 'hold',
      speaker: 'elizabeth',
      line: holdLine,
    });

    totalBytes += await elizabethSpeaker.speak(
      holdLine,
      'warm casual American woman on a phone call politely pausing as a customer walks up to her desk',
      (data) =>
        params.emit({
          type: 'audio',
          phase: 'hold',
          speaker: 'elizabeth',
          data,
        }),
      params.signal,
      12_000
    );

    if (params.signal?.aborted) return;

    const [scriptLines, cust] = await Promise.all([
      scriptPromise,
      customerPromise,
    ]);
    customerSpeaker = cust;

    if (params.signal?.aborted) return;

    // 2. SCENE — Two-way spoken conversation at the bank counter (30–60s target)
    params.emit({
      type: 'scene_start',
      phase: 'scene',
      scenarioId: scenario.id,
      customerName: scenario.customerName,
      customerVoice: scenario.voiceId,
      title: scenario.title,
    });

    for (let i = 0; i < scriptLines.length; i++) {
      if (params.signal?.aborted) break;
      const turn = scriptLines[i];
      const speakerKey: 'elizabeth' | 'customer' =
        turn.speaker === 'Customer' ? 'customer' : 'elizabeth';

      params.emit({
        type: 'turn_start',
        phase: 'scene',
        speaker: speakerKey,
        line: turn.text,
      });

      const handle =
        speakerKey === 'customer' ? customerSpeaker : elizabethSpeaker;
      const delivery =
        speakerKey === 'customer'
          ? i === 0
            ? 'natural 65-year-old man standing across the bank counter, calm yet mildly concerned, warm slightly rough tone with a soft breath and unhurried pause'
            : i === scriptLines.length - 1
              ? 'natural 65-year-old man relieved and appreciative, warm slightly rough voice gently wrapping up with a relaxed breath'
              : 'natural 65-year-old man speaking across the bank counter with warm slightly rough tone, realistic breathing, subtle pauses, and slight hesitation—never theatrical'
          : i === scriptLines.length - 1
            ? 'clear, warm, patient American female bank advisor finishing up politely with the customer right at her desk'
            : 'clear, warm, calm, patient American female bank advisor speaking naturally and directly right at her desk';

      totalBytes += await handle.speak(
        turn.text,
        delivery,
        (data) =>
          params.emit({
            type: 'audio',
            phase: 'scene',
            speaker: speakerKey,
            data,
          }),
        params.signal,
        22_000
      );

      // Safety cap so the scene never drags past ~58s of spoken audio
      const elapsedSec = totalBytes / 48_000;
      if (elapsedSec >= 54 && i >= 4) {
        break;
      }
    }

    if (params.signal?.aborted) return;

    // 3. RETURN — Elizabeth comes back onto the phone line
    params.emit({
      type: 'scene_end',
      phase: 'return',
      scenarioId: scenario.id,
      customerName: scenario.customerName,
      line: returnLine,
    });
    params.emit({
      type: 'return',
      phase: 'return',
      speaker: 'elizabeth',
      line: returnLine,
    });
    params.emit({
      type: 'turn_start',
      phase: 'return',
      speaker: 'elizabeth',
      line: returnLine,
    });

    totalBytes += await elizabethSpeaker.speak(
      returnLine,
      'warm relieved American woman picking her phone call right back up after finishing with the customer',
      (data) =>
        params.emit({
          type: 'audio',
          phase: 'return',
          speaker: 'elizabeth',
          data,
        }),
      params.signal,
      12_000
    );

    if (params.signal?.aborted) return;

    const durationSec = Number((totalBytes / 48_000).toFixed(2));
    params.emit({
      type: 'done',
      scenarioId: scenario.id,
      customerName: scenario.customerName,
      customerVoice: scenario.voiceId,
      line: returnLine,
      durationSec,
    });
  } finally {
    elizabethSpeaker?.close();
    customerSpeaker?.close();
  }
}
