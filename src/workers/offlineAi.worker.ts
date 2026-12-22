import { env, pipeline } from '@huggingface/transformers';
import {
  sanitizeEnglishOutput,
  stripNonEnglishScript,
} from '../utils/englishOnly';

env.allowLocalModels = false;
env.useBrowserCache = true;

const ASR_MODEL = 'onnx-community/whisper-tiny.en';
const LLM_MODEL = 'onnx-community/SmolLM2-135M-Instruct';

type AsrCallable = (
  audio: Float32Array,
  options?: Record<string, unknown>
) => Promise<{ text?: string } | Array<{ text?: string }>>;

type LlmMessage = {
  role: 'system' | 'user' | 'assistant';
  content: string;
};

type LlmCallable = (
  messages: LlmMessage[],
  options?: Record<string, unknown>
) => Promise<Array<{ generated_text?: LlmMessage[] | string }>>;

let asrPipeline: AsrCallable | null = null;
let llmPipeline: LlmCallable | null = null;
let preferredDevice: 'webgpu' | 'wasm' | null = null;

async function detectDevice(): Promise<'webgpu' | 'wasm'> {
  if (preferredDevice) return preferredDevice;
  try {
    const nav = navigator as unknown as {
      gpu?: { requestAdapter: () => Promise<unknown | null> };
    };
    if (nav.gpu && typeof nav.gpu.requestAdapter === 'function') {
      const adapter = await nav.gpu.requestAdapter();
      if (adapter) {
        preferredDevice = 'webgpu';
        return 'webgpu';
      }
    }
  } catch {
    // Fallback to WASM
  }
  preferredDevice = 'wasm';
  return 'wasm';
}

async function areModelsCached(): Promise<boolean> {
  try {
    if (typeof caches === 'undefined') return false;
    const cache = await caches.open('transformers-cache');
    const keys = await cache.keys();
    let hasAsr = false;
    let hasLlm = false;
    for (const req of keys) {
      if (req.url.includes('whisper-tiny.en') && req.url.includes('.onnx')) {
        hasAsr = true;
      }
      if (req.url.includes('SmolLM2-135M-Instruct') && req.url.includes('.onnx')) {
        hasLlm = true;
      }
      if (hasAsr && hasLlm) return true;
    }
    return false;
  } catch {
    return false;
  }
}

async function getAsr(
  localOnly: boolean,
  onProgress?: (pct: number) => void
): Promise<AsrCallable> {
  if (asrPipeline) return asrPipeline;
  const device = await detectDevice();
  const fileProgress = new Map<string, number>();

  const loadWithDevice = async (targetDevice: 'webgpu' | 'wasm') => {
    const pipe = await (pipeline as unknown as (
      task: string,
      model: string,
      opts: Record<string, unknown>
    ) => Promise<AsrCallable>)('automatic-speech-recognition', ASR_MODEL, {
      device: targetDevice,
      dtype: 'q8',
      local_files_only: localOnly,
      progress_callback: (info: {
        status?: string;
        file?: string;
        progress?: number;
      }) => {
        if (!onProgress || !info?.file) return;
        if (typeof info.progress === 'number') {
          fileProgress.set(info.file, info.progress);
          const vals = Array.from(fileProgress.values());
          const avg = vals.reduce((a, b) => a + b, 0) / Math.max(1, vals.length);
          onProgress(Math.min(100, Math.round(avg)));
        }
      },
    });
    return pipe;
  };

  try {
    asrPipeline = await loadWithDevice(device);
  } catch (err) {
    if (device === 'webgpu') {
      preferredDevice = 'wasm';
      asrPipeline = await loadWithDevice('wasm');
    } else {
      throw err;
    }
  }
  return asrPipeline;
}

async function getLlm(
  localOnly: boolean,
  onProgress?: (pct: number) => void
): Promise<LlmCallable> {
  if (llmPipeline) return llmPipeline;
  const device = await detectDevice();
  const fileProgress = new Map<string, number>();

  const loadWithDevice = async (targetDevice: 'webgpu' | 'wasm') => {
    const pipe = await (pipeline as unknown as (
      task: string,
      model: string,
      opts: Record<string, unknown>
    ) => Promise<LlmCallable>)('text-generation', LLM_MODEL, {
      device: targetDevice,
      dtype: 'q4',
      local_files_only: localOnly,
      progress_callback: (info: {
        status?: string;
        file?: string;
        progress?: number;
      }) => {
        if (!onProgress || !info?.file) return;
        if (typeof info.progress === 'number') {
          fileProgress.set(info.file, info.progress);
          const vals = Array.from(fileProgress.values());
          const avg = vals.reduce((a, b) => a + b, 0) / Math.max(1, vals.length);
          onProgress(Math.min(100, Math.round(avg)));
        }
      },
    });
    return pipe;
  };

  try {
    llmPipeline = await loadWithDevice(device);
  } catch (err) {
    if (device === 'webgpu') {
      preferredDevice = 'wasm';
      llmPipeline = await loadWithDevice('wasm');
    } else {
      throw err;
    }
  }
  return llmPipeline;
}

type WorkerCommand =
  | { type: 'check-cache' }
  | { type: 'prepare' }
  | { type: 'transcribe'; id: number; audio: Float32Array; localOnly: boolean }
  | {
      type: 'reply';
      id: number;
      messages: LlmMessage[];
      localOnly: boolean;
    };

self.addEventListener('message', async (event: MessageEvent<WorkerCommand>) => {
  const cmd = event.data;
  if (!cmd) return;

  if (cmd.type === 'check-cache') {
    const cached = await areModelsCached();
    self.postMessage({ type: 'cache-status', cached });
    return;
  }

  if (cmd.type === 'prepare') {
    try {
      let asrPct = 0;
      let llmPct = 0;
      const emitProgress = () => {
        const combined = Math.round(asrPct * 0.35 + llmPct * 0.65);
        self.postMessage({ type: 'progress', progress: combined });
      };

      await getAsr(false, (pct) => {
        asrPct = pct;
        emitProgress();
      });
      await getLlm(false, (pct) => {
        llmPct = pct;
        emitProgress();
      });

      self.postMessage({ type: 'ready' });
    } catch (err) {
      self.postMessage({
        type: 'prepare-error',
        error:
          err instanceof Error
            ? err.message
            : 'Unable to download offline AI models.',
      });
    }
    return;
  }

  if (cmd.type === 'transcribe') {
    try {
      const asr = await getAsr(cmd.localOnly);
      const output = await asr(cmd.audio, {
        return_timestamps: false,
      });
      const rawText = Array.isArray(output)
        ? output[0]?.text ?? ''
        : output?.text ?? '';
      const clean = stripNonEnglishScript(
        rawText
          .replace(/\[.*?\]/g, '')
          .replace(/\(.*?\)/g, '')
          .replace(
            /\b(?:thanks? for watching|subscribe to|subtitles by|amara\.org)\b[.!?,]*/gi,
            ''
          )
          .replace(/\s+/g, ' ')
      );
      self.postMessage({ type: 'transcript', id: cmd.id, text: clean });
    } catch (err) {
      self.postMessage({
        type: 'transcribe-error',
        id: cmd.id,
        error: err instanceof Error ? err.message : 'Offline transcription failed.',
      });
    }
    return;
  }

  if (cmd.type === 'reply') {
    try {
      const llm = await getLlm(cmd.localOnly);
      const out = await llm(cmd.messages, {
        max_new_tokens: 42,
        temperature: 0.8,
        top_p: 0.9,
        do_sample: true,
        repetition_penalty: 1.24,
      });

      const generated = out?.[0]?.generated_text;
      let replyText = '';
      if (Array.isArray(generated) && generated.length > 0) {
        const last = generated[generated.length - 1];
        replyText = typeof last?.content === 'string' ? last.content : '';
      } else if (typeof generated === 'string') {
        replyText = generated;
      }

      const cleanedReply = sanitizeEnglishOutput(
        replyText
          .replace(/\*[^*]*\*/g, ' ')
          .replace(/\[[^\]]*\]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
      );

      self.postMessage({
        type: 'reply',
        id: cmd.id,
        text: cleanedReply,
      });
    } catch (err) {
      self.postMessage({
        type: 'reply-error',
        id: cmd.id,
        error: err instanceof Error ? err.message : 'Offline generation failed.',
      });
    }
  }
});
