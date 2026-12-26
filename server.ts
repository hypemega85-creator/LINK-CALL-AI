import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { WebSocketServer } from 'ws';
import {
  CURATED_FEMALE_VOICES,
  getLiveAiClient,
  getStandardAiClient,
  PERSONA_PRESETS,
  SERVER_CONFIG,
  type VoicePreset,
} from './server/config.ts';
import {
  attachLiveCallHandler,
  generateVoicePreview,
} from './server/liveSession.ts';
import {
  generateExpressivePreview,
  streamExpressiveTts,
} from './server/ttsEngine.ts';
import { streamBankCustomerScene } from './server/customerScene.ts';
import {
  streamEnvironmentScene,
  type CharacterRoleRequest,
} from './server/environmentScene.ts';
import {
  getBackgroundChatterVignette,
  warmBackgroundChatter,
} from './server/backgroundChatter.ts';
import { assistantStore } from './server/assistantStore.ts';
import { callAssistantManager } from './server/callAssistantManager.ts';
import {
  ANDROID_COMPANION_FEATURES,
  buildAndroidCompanionZip,
  getAndroidCompanionManifest,
} from './server/androidCompanion.ts';

let cachedVoices: { items: VoicePreset[]; fetchedAt: number } | null = null;
const VOICE_CACHE_TTL_MS = 10 * 60 * 1000;

function extractTokenHeader(req: express.Request): string | null {
  const headerToken = req.header('x-assistant-token');
  if (headerToken && headerToken.trim()) return headerToken.trim();
  const auth = req.header('authorization');
  if (auth && /^Bearer\s+/i.test(auth)) {
    return auth.replace(/^Bearer\s+/i, '').trim();
  }
  return null;
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  const allowedOrigins = (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader(
      'Permissions-Policy',
      'microphone=(self), notifications=(self), autoplay=(self)'
    );
    if (process.env.NODE_ENV === 'production' && req.secure) {
      res.setHeader(
        'Strict-Transport-Security',
        'max-age=63072000; includeSubDomains; preload'
      );
    }

    const origin = req.header('origin');
    if (origin && allowedOrigins.length > 0 && allowedOrigins.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader(
        'Access-Control-Allow-Methods',
        'GET,POST,PUT,DELETE,OPTIONS'
      );
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, X-Assistant-Token'
      );
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    }
    next();
  });

  app.use(express.json({ limit: '512kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      configured: Boolean(
        process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'
      ),
    });
  });

  app.get('/api/config', (_req, res) => {
    res.json({
      defaultVoiceId: SERVER_CONFIG.defaultVoiceId,
      defaultPersonaId: SERVER_CONFIG.defaultPersonaId,
      personas: Object.values(PERSONA_PRESETS).map(({ id, label, summary }) => ({
        id,
        label,
        summary,
      })),
    });
  });

  app.get('/api/voices', async (_req, res) => {
    const now = Date.now();
    if (cachedVoices && now - cachedVoices.fetchedAt < VOICE_CACHE_TTL_MS) {
      res.json({ voices: cachedVoices.items });
      return;
    }

    try {
      const liveAi = getLiveAiClient();
      const response = await liveAi.voices.list({
        type: ['prebuilt'],
        gender: ['female'],
        language_code: ['en-US'],
        page_size: 120,
      });

      const fetched: VoicePreset[] = (response.voices ?? [])
        .filter((v) => typeof v.id === 'string' && v.id.length > 0)
        .map((v) => ({
          id: v.id as string,
          name: v.display_name || (v.id as string),
          description: v.description || 'Natural conversational voice',
          accent: v.accent || undefined,
        }));

      const seen = new Set<string>();
      const merged: VoicePreset[] = [];

      for (const preset of CURATED_FEMALE_VOICES) {
        const match = fetched.find((f) => f.id.toLowerCase() === preset.id.toLowerCase());
        merged.push(
          match
            ? {
                ...match,
                name: preset.name,
                description: preset.description,
              }
            : preset
        );
        seen.add(preset.id.toLowerCase());
      }

      for (const item of fetched) {
        if (seen.has(item.id.toLowerCase())) continue;
        if (/warm|intimate|phone|couch|playful|friendly|relaxed/i.test(item.description)) {
          merged.push(item);
          seen.add(item.id.toLowerCase());
        }
        if (merged.length >= 16) break;
      }

      cachedVoices = { items: merged, fetchedAt: now };
      res.json({ voices: merged });
    } catch {
      res.json({ voices: CURATED_FEMALE_VOICES });
    }
  });

  app.post('/api/voice/preview', async (req, res) => {
    try {
      const { voiceName, personaId, environmentId } = req.body ?? {};
      let result;
      try {
        result = await generateExpressivePreview(
          voiceName,
          personaId,
          environmentId
        );
      } catch {
        result = await generateVoicePreview(
          voiceName,
          personaId,
          environmentId
        );
      }
      res.json(result);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Unable to generate voice preview.';
      const status = /API_KEY|PERMISSION_DENIED|403|401|not configured/i.test(
        message
      )
        ? 503
        : 502;
      res.status(status).json({ error: message });
    }
  });

  app.post('/api/tts/stream', async (req, res) => {
    const { text, voiceName, personaId, environmentId, recentTags } =
      req.body ?? {};
    if (typeof text !== 'string' || !text.trim()) {
      res.status(400).json({ error: 'Text is required.' });
      return;
    }

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    });

    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const writeLine = (payload: Record<string, unknown>) => {
      if (!res.writableEnded && !abortController.signal.aborted) {
        res.write(`${JSON.stringify(payload)}\n`);
      }
    };

    try {
      const result = await streamExpressiveTts({
        text: text.slice(0, 600),
        voiceName,
        personaId,
        environmentId,
        recentTags,
        signal: abortController.signal,
        onChunk: (base64Pcm24k) => {
          writeLine({ type: 'audio', data: base64Pcm24k });
        },
      });
      writeLine({
        type: 'done',
        usedTag: result.usedTag ?? null,
        voiceName: result.voiceName,
        chunks: result.chunks,
        model: result.model,
      });
    } catch (err) {
      if (!abortController.signal.aborted) {
        const message =
          err instanceof Error ? err.message : 'Expressive TTS failed.';
        writeLine({ type: 'error', error: message });
      }
    } finally {
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

  app.post('/api/bank-scene/stream', async (req, res) => {
    const { voiceName, excludeScenarioId, lastHoldLine, lastReturnLine } =
      req.body ?? {};

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    });

    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const writeEvent = (payload: Record<string, unknown>) => {
      if (!res.writableEnded && !abortController.signal.aborted) {
        res.write(`${JSON.stringify(payload)}\n`);
      }
    };

    try {
      await streamBankCustomerScene({
        voiceName,
        excludeScenarioId,
        lastHoldLine,
        lastReturnLine,
        signal: abortController.signal,
        emit: (event) => {
          writeEvent(event as unknown as Record<string, unknown>);
        },
      });
    } catch (err) {
      if (!abortController.signal.aborted) {
        const message =
          err instanceof Error ? err.message : 'Bank customer scene failed.';
        writeEvent({ type: 'error', error: message });
      }
    } finally {
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

  app.post('/api/environment-scene/stream', async (req, res) => {
    const {
      environmentId,
      voiceName,
      triggerMode,
      requestedRole,
      callerName,
      excludeScenarioId,
    } = req.body ?? {};

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    });

    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const writeEvent = (payload: Record<string, unknown>) => {
      if (!res.writableEnded && !abortController.signal.aborted) {
        res.write(`${JSON.stringify(payload)}\n`);
      }
    };

    try {
      await streamEnvironmentScene({
        environmentId,
        voiceName,
        triggerMode: triggerMode === 'introduce' ? 'introduce' : 'ambient',
        requestedRole:
          typeof requestedRole === 'string'
            ? (requestedRole as CharacterRoleRequest)
            : 'auto',
        callerName: typeof callerName === 'string' ? callerName : undefined,
        excludeScenarioId,
        signal: abortController.signal,
        emit: (event) => {
          writeEvent(event as unknown as Record<string, unknown>);
        },
      });
    } catch (err) {
      if (!abortController.signal.aborted) {
        const message =
          err instanceof Error ? err.message : 'Environment scene failed.';
        writeEvent({ type: 'error', error: message });
      }
    } finally {
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

  app.get('/api/environment-chatter', async (req, res) => {
    try {
      const envId = req.query?.envId;
      const excludeRaw =
        typeof req.query?.exclude === 'string' ? req.query.exclude : '';
      const excludeIds = excludeRaw
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
        .slice(0, 12);
      const vignette = await getBackgroundChatterVignette(envId, excludeIds);
      res.json({ vignette });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Unable to fetch environment chatter.';
      res.status(502).json({ error: message, vignette: null });
    }
  });

  app.post('/api/environment-chatter/warmup', (req, res) => {
    const { environmentId } = req.body ?? {};
    warmBackgroundChatter(environmentId);
    res.json({ ok: true });
  });

  app.post('/api/memory/extract', async (req, res) => {
    try {
      const { transcript, existingMemories } = req.body ?? {};
      if (!Array.isArray(transcript) || transcript.length === 0) {
        res.json({ memories: Array.isArray(existingMemories) ? existingMemories : [] });
        return;
      }

      const cleanLines = transcript
        .filter(
          (item): item is { speaker: string; text: string } =>
            Boolean(item) &&
            typeof item.speaker === 'string' &&
            typeof item.text === 'string'
        )
        .slice(-30)
        .map((t) => `${t.speaker === 'ai' ? 'Elizabeth' : 'Caller'}: ${t.text.slice(0, 300)}`)
        .join('\n');

      if (!cleanLines) {
        res.json({ memories: Array.isArray(existingMemories) ? existingMemories : [] });
        return;
      }

      const prevMemories = Array.isArray(existingMemories)
        ? existingMemories
            .filter((m): m is string => typeof m === 'string')
            .slice(0, 20)
            .map((m) => m.slice(0, 180))
        : [];

      const ai = getStandardAiClient();
      const promptInput = [
        `Existing remembered details, preferences, and emotional memories about this caller:\n${prevMemories.length > 0 ? prevMemories.map((m) => `- ${m}`).join('\n') : '(none yet)'}`,
        `Latest call transcript:\n${cleanLines}`,
        'Extract and update a concise list of BOTH durable personal details & preferences (name, location, job, pets, hobbies, favorite foods/music/coffee, likes/dislikes, important people, ongoing plans) AND emotional memories/shared threads (how they were feeling—stressed, tired, excited, lonely, relieved, heartbroken—plus inside jokes, tender moments, or relationship boundaries). Write all items strictly in English only (omit non-English phrases). Merge duplicates, update anything that changed, and keep each item under 14 words, max 18 items total.',
      ].join('\n\n');

      const requestConfig = {
        input: promptInput,
        store: false,
        response_format: {
          type: 'text' as const,
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              memories: {
                type: 'array',
                items: { type: 'string' },
                description:
                  'Updated list of concise personal and emotional facts about the caller.',
              },
            },
            required: ['memories'],
          },
        },
      };

      let interaction;
      try {
        interaction = await ai.interactions.create({
          model: SERVER_CONFIG.memoryModel,
          generation_config: { thinking_level: 'low' },
          ...requestConfig,
        });
      } catch {
        interaction = await ai.interactions.create({
          model: 'gemini-3.5-flash-lite',
          ...requestConfig,
        });
      }

      const rawJson = interaction.output_text?.trim() || '{"memories":[]}';
      const parsed = JSON.parse(rawJson) as { memories?: unknown };
      const memories = Array.isArray(parsed.memories)
        ? parsed.memories
            .filter((m): m is string => typeof m === 'string')
            .map((m) => m.trim().slice(0, 180))
            .filter((m) => m.length > 0)
            .slice(0, 18)
        : prevMemories;

      res.json({ memories });
    } catch {
      const fallback = Array.isArray(req.body?.existingMemories)
        ? req.body.existingMemories
        : [];
      res.json({ memories: fallback });
    }
  });

  app.get('/api/assistant/bootstrap', (req, res) => {
    const token = extractTokenHeader(req);
    const lineId = assistantStore.getLineId();

    if (token && assistantStore.verifyOwnerToken(token)) {
      res.json({
        authenticated: true,
        lineId,
        bridgeSecretPreview: assistantStore.getBridgeSecretPreview(),
        settings: assistantStore.getSettings(),
        calls: assistantStore.getCalls(),
        activeCall: callAssistantManager.getActiveCallSnapshot(),
      });
      return;
    }

    if (!assistantStore.isOwnerClaimed()) {
      const { ownerToken, bridgeSecret } = assistantStore.claimInitialOwner();
      res.json({
        authenticated: true,
        ownerToken,
        bridgeSecretPreview: assistantStore.getBridgeSecretPreview(),
        initialBridgeSecret: bridgeSecret,
        lineId,
        settings: assistantStore.getSettings(),
        calls: assistantStore.getCalls(),
        activeCall: callAssistantManager.getActiveCallSnapshot(),
      });
      return;
    }

    res.json({
      authenticated: false,
      requiresPairing: true,
      lineId,
    });
  });

  app.post('/api/assistant/pair', (req, res) => {
    const { bridgeSecret } = req.body ?? {};
    const token =
      typeof bridgeSecret === 'string'
        ? assistantStore.issueTokenFromBridgeSecret(bridgeSecret)
        : null;
    if (!token) {
      res.status(401).json({ error: 'Invalid recovery key.' });
      return;
    }
    res.json({
      authenticated: true,
      ownerToken: token,
      lineId: assistantStore.getLineId(),
      bridgeSecretPreview: assistantStore.getBridgeSecretPreview(),
      settings: assistantStore.getSettings(),
      calls: assistantStore.getCalls(),
      activeCall: callAssistantManager.getActiveCallSnapshot(),
    });
  });

  app.post('/api/assistant/reset-line', (req, res) => {
    const { confirmReset } = req.body ?? {};
    const token = extractTokenHeader(req);
    const isOwner = Boolean(token && assistantStore.verifyOwnerToken(token));
    if (!isOwner && confirmReset !== true) {
      res.status(401).json({ error: 'Confirmation required to reset personal line.' });
      return;
    }
    const { lineId, ownerToken, bridgeSecret } =
      assistantStore.resetPersonalLine();
    res.json({
      authenticated: true,
      lineId,
      ownerToken,
      initialBridgeSecret: bridgeSecret,
      bridgeSecretPreview: assistantStore.getBridgeSecretPreview(),
      settings: assistantStore.getSettings(),
      calls: assistantStore.getCalls(),
      activeCall: callAssistantManager.getActiveCallSnapshot(),
    });
  });

  app.put('/api/assistant/settings', (req, res) => {
    const token = extractTokenHeader(req);
    if (!assistantStore.verifyOwnerToken(token)) {
      res.status(401).json({ error: 'Unauthorized assistant access.' });
      return;
    }
    const body = req.body ?? {};
    const settings = assistantStore.updateSettings(body);
    let newBridgeSecret: string | undefined;
    if (body.rotateBridgeSecret === true) {
      newBridgeSecret = assistantStore.rotateBridgeSecret().bridgeSecret;
    }
    res.json({
      settings,
      bridgeSecretPreview: assistantStore.getBridgeSecretPreview(),
      ...(newBridgeSecret ? { newBridgeSecret } : {}),
    });
  });

  app.get('/api/assistant/calls', (req, res) => {
    const token = extractTokenHeader(req);
    if (!assistantStore.verifyOwnerToken(token)) {
      res.status(401).json({ error: 'Unauthorized assistant access.' });
      return;
    }
    res.json({
      calls: assistantStore.getCalls(),
      activeCall: callAssistantManager.getActiveCallSnapshot(),
    });
  });

  app.delete('/api/assistant/calls/:id', (req, res) => {
    const token = extractTokenHeader(req);
    if (!assistantStore.verifyOwnerToken(token)) {
      res.status(401).json({ error: 'Unauthorized assistant access.' });
      return;
    }
    const calls = assistantStore.deleteCallRecord(req.params.id);
    res.json({ calls });
  });

  app.delete('/api/assistant/calls', (req, res) => {
    const token = extractTokenHeader(req);
    if (!assistantStore.verifyOwnerToken(token)) {
      res.status(401).json({ error: 'Unauthorized assistant access.' });
      return;
    }
    assistantStore.clearCallRecords();
    res.json({ calls: [] });
  });

  app.get('/api/assistant/line/:lineId', (req, res) => {
    const requested = String(req.params.lineId || '').trim().toUpperCase();
    const actual = assistantStore.getLineId();
    if (!requested || requested !== actual) {
      res.status(404).json({ exists: false, ownerName: '', available: false });
      return;
    }
    const activeCall = callAssistantManager.getActiveCallSnapshot();
    res.json({
      exists: true,
      lineId: actual,
      ownerName: assistantStore.getSettings().ownerName || 'User',
      available: !activeCall,
    });
  });

  app.post('/api/assistant/incoming', (req, res) => {
    const secret = extractTokenHeader(req);
    if (!assistantStore.verifyBridgeSecret(secret)) {
      res.status(401).json({ error: 'Invalid external bridge credentials.' });
      return;
    }
    const { callerName, callerNumber } = req.body ?? {};
    const { call, busyReason } = callAssistantManager.createCallSession({
      callerName: typeof callerName === 'string' ? callerName : 'Incoming Caller',
      callerNumber: typeof callerNumber === 'string' ? callerNumber : 'Android Line',
      callerWs: null,
    });
    if (!call) {
      res.status(409).json({ error: busyReason || 'Line busy.' });
      return;
    }
    res.status(201).json({
      callId: call.id,
      lineId: call.lineId,
      mode: call.mode,
      wsPath: `/assistant-ws?role=caller&lineId=${encodeURIComponent(call.lineId)}&callId=${encodeURIComponent(call.id)}`,
    });
  });

  app.get('/api/companion/android/manifest', (_req, res) => {
    res.json(getAndroidCompanionManifest());
  });

  app.get('/api/companion/android/download', (_req, res) => {
    try {
      const zipBuf = buildAndroidCompanionZip();
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader(
        'Content-Disposition',
        'attachment; filename="elizabeth-android-companion.zip"'
      );
      res.setHeader('Content-Length', String(zipBuf.length));
      res.send(zipBuf);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Unable to build companion archive.';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/companion/android/session', (req, res) => {
    const secret = extractTokenHeader(req);
    if (!assistantStore.verifyBridgeSecret(secret)) {
      res.status(401).json({ error: 'Invalid Android Companion bridge key.' });
      return;
    }
    const { callerName, callerNumber, connectImmediately } = req.body ?? {};
    const { call, busyReason } = callAssistantManager.createCallSession({
      callerName:
        typeof callerName === 'string' && callerName.trim()
          ? callerName.trim()
          : 'Elizabeth Companion',
      callerNumber:
        typeof callerNumber === 'string' && callerNumber.trim()
          ? callerNumber.trim()
          : 'Android App',
      callerWs: null,
      isCompanionBridge: true,
      connectImmediately: connectImmediately !== false,
    });
    if (!call) {
      res.status(409).json({ error: busyReason || 'Line busy.' });
      return;
    }
    res.status(201).json({
      callId: call.id,
      lineId: call.lineId,
      mode: call.mode,
      wsPath: `/assistant-ws?role=caller&lineId=${encodeURIComponent(call.lineId)}&callId=${encodeURIComponent(call.id)}`,
      features: ANDROID_COMPANION_FEATURES,
    });
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });
  const assistantWss = new WebSocketServer({ noServer: true });

  wss.on('connection', (ws) => {
    attachLiveCallHandler(ws);
  });

  server.on('upgrade', (request, socket, head) => {
    try {
      const host = request.headers.host || 'localhost';
      const url = new URL(request.url || '/', `http://${host}`);
      if (url.pathname === '/live') {
        wss.handleUpgrade(request, socket, head, (ws) => {
          wss.emit('connection', ws, request);
        });
        return;
      }
      if (url.pathname === '/assistant-ws') {
        const role = url.searchParams.get('role');
        if (role === 'owner') {
          const token = url.searchParams.get('token');
          if (!assistantStore.verifyOwnerToken(token)) {
            socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
            socket.destroy();
            return;
          }
          assistantWss.handleUpgrade(request, socket, head, (ws) => {
            callAssistantManager.attachOwnerSocket(ws);
          });
          return;
        }
        if (role === 'caller') {
          const lineId = (url.searchParams.get('lineId') || '').trim().toUpperCase();
          const callId = url.searchParams.get('callId') || undefined;
          const authHeader = request.headers.authorization;
          const rawToken =
            typeof request.headers['x-assistant-token'] === 'string'
              ? request.headers['x-assistant-token'].trim()
              : typeof authHeader === 'string' && /^Bearer\s+/i.test(authHeader)
                ? authHeader.replace(/^Bearer\s+/i, '').trim()
                : null;
          const isCompanionAuth = Boolean(
            rawToken && assistantStore.verifyBridgeSecret(rawToken)
          );
          assistantWss.handleUpgrade(request, socket, head, (ws) => {
            callAssistantManager.attachCallerSocket(
              ws,
              lineId,
              callId,
              isCompanionAuth
            );
          });
          return;
        }
        socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
        socket.destroy();
        return;
      }
      // Leave Vite HMR WebSocket upgrades untouched for Vite's listener
      if (request.headers['sec-websocket-protocol'] === 'vite-hmr') {
        return;
      }
      socket.destroy();
    } catch {
      socket.destroy();
    }
  });

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    if (!process.env.DISABLE_HMR) {
      process.env.DISABLE_HMR = 'true';
    }
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        ws: { server },
        hmr: process.env.DISABLE_HMR === 'true' ? false : { server },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(
      express.static(distDir, {
        setHeaders: (res, filePath) => {
          if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else if (
            filePath.endsWith(`${path.sep}sw.js`) ||
            filePath.endsWith(`${path.sep}index.html`) ||
            filePath.endsWith(`${path.sep}manifest.webmanifest`)
          ) {
            res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
          }
        },
      })
    );
    app.get('*', (req, res) => {
      if (req.path.startsWith('/api/')) {
        res.status(404).json({ error: 'API route not found.' });
        return;
      }
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      const message =
        err instanceof Error && process.env.NODE_ENV !== 'production'
          ? err.message
          : 'Internal server error.';
      if (!res.headersSent) {
        res.status(500).json({ error: message });
      }
    }
  );

  server.listen(SERVER_CONFIG.port, SERVER_CONFIG.host, () => {
    console.log(`LINK-AI server listening on port ${SERVER_CONFIG.port}`);
    if (
      process.env.GEMINI_API_KEY &&
      process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'
    ) {
      setTimeout(() => {
        warmBackgroundChatter('office-meeting');
      }, 1500);
    }
  });

  const gracefulShutdown = () => {
    for (const client of wss.clients) {
      client.close(1001, 'Server restarting');
    }
    for (const client of assistantWss.clients) {
      client.close(1001, 'Server restarting');
    }
    wss.close();
    assistantWss.close();
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };

  process.once('SIGTERM', gracefulShutdown);
  process.once('SIGINT', gracefulShutdown);
}

void startServer();
