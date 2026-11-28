import 'dotenv/config';
import crypto from 'node:crypto';
import express from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import http from 'http';
import type { AIPromptButton, FeatureFlags, OfficePolicies, PoolType, ProviderId } from './src/types';
import { configStore, getTodayIsoDate } from './server/configStore';
import {
  assertPublicHttpsEndpoint,
  checkDailyQuota,
  KeyRotatorEngine,
  recordKeyLatency,
} from './server/keyRotator';
import {
  runTextAIWithKey,
  runTranscriptionWithKey,
  testProviderKey,
} from './server/aiProviders';
import {
  isAllowedStemProxyUrl,
  normalizeGradioSpaceBaseUrl,
  runGradioDemucsSeparation,
} from './server/gradioDemucs';
import {
  generateCapacitorConfig,
  generateCloudflareWorkerCode,
  generateWranglerToml,
} from './server/workerExporter';

const PORT = Number(process.env.PORT) || 3000;
const rotator = new KeyRotatorEngine();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 25 * 1024 * 1024, // 25 MB per chunk safely enforced
  },
});

const VALID_POOLS: PoolType[] = ['stt', 'llm', 'stems'];
const VALID_PROVIDERS: ProviderId[] = [
  'gemini-builtin',
  'gemini-api',
  'groq',
  'cloudflare-ai',
  'assemblyai',
  'deepgram',
  'mistral',
  'cerebras',
  'openrouter',
  'local-ollama',
  'local-whisper',
  'local-openai',
  'custom-openai',
  'huggingface-demucs',
  'custom-stem-api',
];

const SAFE_AUDIO_MIME_REGEX =
  /^audio\/(wav|x-wav|mpeg|mp3|ogg|webm|flac|mp4|aac|opus)\b/i;

function createRateLimiter(maxRequests: number, windowMs: number): express.RequestHandler {
  const hits = new Map<string, number[]>();
  return (req, res, next) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const recent = (hits.get(ip) || []).filter((ts) => now - ts < windowMs);
    if (recent.length >= maxRequests) {
      res.status(429).json({ error: 'Too many requests. Please wait a moment and try again.' });
      return;
    }
    recent.push(now);
    hits.set(ip, recent);
    if (hits.size > 500) {
      for (const [k, list] of hits.entries()) {
        if (list.every((ts) => now - ts >= windowMs)) hits.delete(k);
      }
    }
    next();
  };
}

function sameOriginCsrfGuard(req: express.Request, res: express.Response, next: express.NextFunction): void {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    next();
    return;
  }
  const originHeader = req.headers.origin;
  if (!originHeader) {
    next();
    return;
  }
  try {
    const originHost = new URL(originHeader).host.toLowerCase();
    const requestHost = String(req.headers.host || '').toLowerCase();
    const appUrlHost = process.env.APP_URL ? new URL(process.env.APP_URL).host.toLowerCase() : '';
    if (originHost === requestHost || (appUrlHost && originHost === appUrlHost)) {
      next();
      return;
    }
  } catch {
    // Reject malformed Origin
  }
  res.status(403).json({ error: 'Cross-origin request blocked.' });
}

function requireAdminTokenIfConfigured(req: express.Request, res: express.Response, next: express.NextFunction): void {
  const expected = process.env.ADMIN_ACCESS_TOKEN?.trim();
  if (!expected) {
    next();
    return;
  }
  const supplied = String(req.headers['x-admin-token'] || '');
  const expectedBuf = Buffer.from(expected, 'utf8');
  const suppliedBuf = Buffer.from(supplied, 'utf8');
  if (expectedBuf.length !== suppliedBuf.length || !crypto.timingSafeEqual(expectedBuf, suppliedBuf)) {
    res.status(401).json({ error: 'Valid Server Admin Token required for Manage changes.' });
    return;
  }
  next();
}

async function startServer() {
  const app = express();
  const distDir = path.resolve(process.cwd(), 'dist');
  const runningBuiltServer = path.basename(process.argv[1] || '') === 'server.js';
  const isProd =
    fs.existsSync(distDir) &&
    (process.env.NODE_ENV === 'production' ||
      process.argv.includes('--prod') ||
      (runningBuiltServer && process.env.NODE_ENV !== 'development'));

  const aiRateLimit = createRateLimiter(30, 60_000);
  const configRateLimit = createRateLimiter(120, 60_000);

  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'microphone=(self), display-capture=(self)');
    if (isProd) {
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; media-src 'self' blob: data:; connect-src 'self'; worker-src 'self' blob:; frame-ancestors 'self'; base-uri 'self'"
      );
    }
    next();
  });

  app.use(express.json({ limit: '4mb' }));
  app.use('/api', sameOriginCsrfGuard);

  // Health endpoint
  app.get('/api/health', (_req, res) => {
    const pub = configStore.getPublicConfig();
    const dataWritable = (() => {
      try {
        const dir = path.resolve(process.cwd(), 'data');
        fs.mkdirSync(dir, { recursive: true });
        return true;
      } catch {
        return false;
      }
    })();
    res.json({
      ok: true,
      app: pub.policies.appName,
      mode: pub.features.aiModeEnabled ? 'online-ai-optional' : 'offline-rule-based',
      uptimeSec: Math.round(process.uptime()),
      storageOk: dataWritable,
      adminTokenRequired: Boolean(pub.adminTokenRequired),
      pools: {
        stt: pub.keys.filter((k) => k.pool === 'stt' && k.enabled).length,
        llm: pub.keys.filter((k) => k.pool === 'llm' && k.enabled).length,
        stems: pub.keys.filter((k) => k.pool === 'stems' && k.enabled).length,
      },
    });
  });

  // Local AI & Whisper model scanner (Ollama, LM Studio, LocalAI, Whisper HTTP)
  app.get('/api/local-models', async (_req, res) => {
    const probe = async (url: string) => {
      const c = new AbortController();
      const t = setTimeout(() => c.abort(), 900);
      try {
        const r = await fetch(url, { signal: c.signal });
        return r.ok ? await r.json().catch(() => ({ ok: true })) : null;
      } catch {
        return null;
      } finally {
        clearTimeout(t);
      }
    };
    const [ollama, lmStudio, localAi, whisperSrv] = await Promise.all([
      probe('http://127.0.0.1:11434/api/tags'),
      probe('http://127.0.0.1:1234/v1/models'),
      probe('http://127.0.0.1:8080/v1/models'),
      probe('http://127.0.0.1:8178/'),
    ]);
    const models: Array<{
      engine: string;
      name: string;
      endpoint: string;
      capabilities: string[];
      status: string;
      detail: string;
    }> = [];
    if (ollama && Array.isArray((ollama as { models?: Array<{ name?: string }> }).models)) {
      for (const m of (ollama as { models: Array<{ name?: string }> }).models.slice(0, 6)) {
        models.push({
          engine: 'ollama',
          name: m.name || 'Ollama Model',
          endpoint: 'http://127.0.0.1:11434',
          capabilities: ['llm'],
          status: 'ready',
          detail: 'Running locally on Ollama (127.0.0.1:11434)',
        });
      }
    }
    if (lmStudio && Array.isArray((lmStudio as { data?: Array<{ id?: string }> }).data)) {
      for (const m of (lmStudio as { data: Array<{ id?: string }> }).data.slice(0, 4)) {
        models.push({
          engine: 'lmstudio',
          name: m.id || 'LM Studio Model',
          endpoint: 'http://127.0.0.1:1234/v1',
          capabilities: ['llm'],
          status: 'ready',
          detail: 'Running locally on LM Studio (127.0.0.1:1234)',
        });
      }
    }
    if (localAi && Array.isArray((localAi as { data?: Array<{ id?: string }> }).data)) {
      for (const m of (localAi as { data: Array<{ id?: string }> }).data.slice(0, 4)) {
        models.push({
          engine: 'localai',
          name: m.id || 'LocalAI Model',
          endpoint: 'http://127.0.0.1:8080/v1',
          capabilities: /whisper/i.test(String(m.id || '')) ? ['stt'] : ['llm'],
          status: 'ready',
          detail: 'Running locally on LocalAI (127.0.0.1:8080)',
        });
      }
    }
    if (whisperSrv) {
      models.push({
        engine: 'whisper-server',
        name: 'whisper.cpp HTTP Server',
        endpoint: 'http://127.0.0.1:8178/inference',
        capabilities: ['stt'],
        status: 'ready',
        detail: 'Local Whisper speech server (port 8178)',
      });
    }
    res.json({ ok: true, models });
  });

  // Public config (masked keys only — zero raw secrets ever leave the server)
  app.get('/api/config', (_req, res) => {
    res.json(configStore.getPublicConfig());
  });

  // Safe config export/import (excludes secrets/keys)
  app.get('/api/config/export-safe', (_req, res) => {
    const pub = configStore.getPublicConfig();
    res.json({
      schema: 'ntk-reorder-suite-config-v1',
      exportedAt: new Date().toISOString(),
      policies: pub.policies,
      features: pub.features,
      aiPrompts: pub.aiPrompts,
    });
  });

  app.post('/api/config/import-safe', configRateLimit, requireAdminTokenIfConfigured, (req, res) => {
    const body = req.body as {
      policies?: Partial<OfficePolicies>;
      features?: Partial<FeatureFlags>;
      aiPrompts?: AIPromptButton[];
    };
    const next = configStore.importSafeConfig(body || {});
    res.json(next);
  });

  // Update shared office policies
  app.patch('/api/config/policies', configRateLimit, requireAdminTokenIfConfigured, (req, res) => {
    const body = req.body as Partial<OfficePolicies>;
    const sanitized: Partial<OfficePolicies> = {};
    if (typeof body.appName === 'string' && body.appName.trim()) {
      sanitized.appName = body.appName.trim().slice(0, 60);
    }
    if (typeof body.officeGreeting === 'string') {
      sanitized.officeGreeting = body.officeGreeting.trim().slice(0, 180);
    }
    if (typeof body.defaultLanguage === 'string') {
      sanitized.defaultLanguage = body.defaultLanguage.trim().slice(0, 16);
    }
    if (typeof body.nonStopRecording === 'boolean') {
      sanitized.nonStopRecording = body.nonStopRecording;
    }
    if (typeof body.maxDurationMinutes === 'number' && Number.isFinite(body.maxDurationMinutes)) {
      sanitized.maxDurationMinutes = Math.min(1440, Math.max(0, Math.round(body.maxDurationMinutes)));
    }
    if (typeof body.autoStopSilenceMinutes === 'number' && Number.isFinite(body.autoStopSilenceMinutes)) {
      sanitized.autoStopSilenceMinutes = Math.min(60, Math.max(0, Math.round(body.autoStopSilenceMinutes)));
    }
    if (body.retentionDays === 0 || body.retentionDays === 1 || body.retentionDays === 7 || body.retentionDays === 30) {
      sanitized.retentionDays = body.retentionDays;
    }
    if (typeof body.showSaveAndClear === 'boolean') {
      sanitized.showSaveAndClear = body.showSaveAndClear;
    }
    if (typeof body.dailyAiQuotaCap === 'number' && Number.isFinite(body.dailyAiQuotaCap)) {
      sanitized.dailyAiQuotaCap = Math.min(10000, Math.max(0, Math.round(body.dailyAiQuotaCap)));
    }
    if (body.rotationStrategy === 'round-robin' || body.rotationStrategy === 'priority') {
      sanitized.rotationStrategy = body.rotationStrategy;
    }
    res.json(configStore.updatePolicies(sanitized));
  });

  // Update Feature Visibility Matrix
  app.patch('/api/config/features', configRateLimit, requireAdminTokenIfConfigured, (req, res) => {
    const body = req.body as Partial<FeatureFlags>;
    const allowedKeys: Array<keyof FeatureFlags> = [
      'aiModeEnabled',
      'showAdvancedToggle',
      'liveEqualizer',
      'callAudioCapture',
      'audioTrimmer',
      'momentFlags',
      'stemMixer',
      'voiceOverLayering',
      'multiFormatExport',
      'optionalProfiles',
      'localBrowserTranscription',
      'noiseCleanupDefault',
      'aiButtonsEnabled',
    ];
    const patch: Partial<FeatureFlags> = {};
    for (const k of allowedKeys) {
      if (typeof body[k] === 'boolean') patch[k] = body[k];
    }
    res.json(configStore.updateFeatures(patch));
  });

  // Update Custom AI Prompt Buttons
  app.put('/api/config/prompts', configRateLimit, requireAdminTokenIfConfigured, (req, res) => {
    const { prompts } = req.body as { prompts?: AIPromptButton[] };
    if (!Array.isArray(prompts)) {
      res.status(400).json({ error: 'prompts array is required' });
      return;
    }
    const clean: AIPromptButton[] = prompts
      .filter((p) => p && typeof p.label === 'string' && typeof p.instruction === 'string')
      .map((p, idx) => ({
        id: typeof p.id === 'string' && p.id.trim() ? p.id.trim().slice(0, 32) : `prompt_${idx + 1}`,
        label: p.label.trim().slice(0, 32),
        instruction: p.instruction.trim().slice(0, 600),
        enabled: Boolean(p.enabled),
      }))
      .filter((p) => p.label.length > 0 && p.instruction.length > 0);
    res.json(configStore.updatePrompts(clean));
  });

  // Reset server config to defaults
  app.post('/api/config/reset', configRateLimit, requireAdminTokenIfConfigured, (_req, res) => {
    res.json(configStore.resetToDefaults());
  });

  // Multi-key pool management: Add key
  app.post('/api/keys', configRateLimit, requireAdminTokenIfConfigured, async (req, res) => {
    const { pool, provider, label, apiKey, accountId, model, baseUrl } = req.body as {
      pool?: PoolType;
      provider?: ProviderId;
      label?: string;
      apiKey?: string;
      accountId?: string;
      model?: string;
      baseUrl?: string;
    };

    if (!pool || !VALID_POOLS.includes(pool)) {
      res.status(400).json({ error: 'Invalid pool. Must be stt, llm, or stems.' });
      return;
    }
    if (!provider || !VALID_PROVIDERS.includes(provider) || provider === 'gemini-builtin') {
      res.status(400).json({ error: 'Invalid provider selected.' });
      return;
    }
    if (!label || !label.trim()) {
      res.status(400).json({ error: 'Key label is required.' });
      return;
    }
    const requiresUrl =
      provider === 'custom-openai' ||
      provider === 'huggingface-demucs' ||
      provider === 'custom-stem-api';
    if (requiresUrl) {
      const check = await assertPublicHttpsEndpoint(baseUrl || '');
      if (!check.valid) {
        res.status(400).json({ error: check.reason || 'Valid HTTPS endpoint URL is required.' });
        return;
      }
    }
    if (provider !== 'huggingface-demucs' && (!apiKey || !apiKey.trim())) {
      res.status(400).json({ error: 'API key is required for this provider.' });
      return;
    }
    if (provider === 'cloudflare-ai' && (!accountId || !accountId.trim())) {
      res.status(400).json({ error: 'Cloudflare Account ID is required.' });
      return;
    }

    const created = configStore.addKey({
      pool,
      provider,
      label: label.trim().slice(0, 60),
      apiKey: (apiKey || '').trim(),
      accountId,
      model,
      baseUrl,
    });
    res.status(201).json({ key: created, config: configStore.getPublicConfig() });
  });

  // Update key (enable/disable, label, model, reset cooldown)
  app.patch('/api/keys/:id', configRateLimit, requireAdminTokenIfConfigured, async (req, res) => {
    const { id } = req.params;
    const body = req.body as {
      label?: string;
      enabled?: boolean;
      model?: string;
      accountId?: string;
      baseUrl?: string;
      resetCooldown?: boolean;
    };
    if (typeof body.baseUrl === 'string' && body.baseUrl.trim()) {
      const check = await assertPublicHttpsEndpoint(body.baseUrl);
      if (!check.valid) {
        res.status(400).json({ error: check.reason || 'Invalid HTTPS URL' });
        return;
      }
    }
    const updated = configStore.updateKey(id, body);
    if (!updated) {
      res.status(404).json({ error: 'Key not found' });
      return;
    }
    res.json(updated);
  });

  // Reorder key priority
  app.post('/api/keys/:id/reorder', configRateLimit, requireAdminTokenIfConfigured, (req, res) => {
    const { direction } = req.body as { direction?: 'up' | 'down' };
    if (direction !== 'up' && direction !== 'down') {
      res.status(400).json({ error: 'Direction must be up or down' });
      return;
    }
    const updated = configStore.reorderKey(req.params.id, direction);
    if (!updated) {
      res.status(404).json({ error: 'Key not found' });
      return;
    }
    res.json(updated);
  });

  // Delete key
  app.delete('/api/keys/:id', configRateLimit, requireAdminTokenIfConfigured, (req, res) => {
    const deleted = configStore.deleteKey(req.params.id);
    if (!deleted) {
      res.status(400).json({ error: 'Key not found or built-in server entry cannot be deleted.' });
      return;
    }
    res.json(configStore.getPublicConfig());
  });

  // Test single key live
  app.post('/api/keys/:id/test', aiRateLimit, requireAdminTokenIfConfigured, async (req, res) => {
    const entry = configStore.getState().keys.find((k) => k.id === req.params.id);
    if (!entry) {
      res.status(404).json({ error: 'Key not found' });
      return;
    }
    const result = await testProviderKey(entry);
    entry.lastTestedAt = Date.now();
    recordKeyLatency(entry, result.latencyMs);
    if (result.ok) {
      entry.lastError = null;
      entry.cooldownUntil = null;
      entry.successCount += 1;
    } else {
      entry.lastError = result.detail;
      entry.failureCount += 1;
    }
    configStore.appendLog({
      id: `test_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      timestamp: Date.now(),
      pool: entry.pool,
      keyLabel: entry.label,
      provider: entry.provider,
      outcome: result.ok ? 'success' : 'error',
      message: `Health test: ${result.detail}`,
      latencyMs: result.latencyMs,
    });
    configStore.save();
    res.json({ result, config: configStore.getPublicConfig() });
  });

  // Test all enabled keys live in parallel for KeyHealthMonitor
  app.post('/api/keys/test-all', aiRateLimit, requireAdminTokenIfConfigured, async (_req, res) => {
    const enabledKeys = configStore.getState().keys.filter((k) => k.enabled);
    const results = await Promise.all(
      enabledKeys.map(async (entry) => {
        const result = await testProviderKey(entry);
        entry.lastTestedAt = Date.now();
        recordKeyLatency(entry, result.latencyMs);
        if (result.ok) {
          entry.lastError = null;
          entry.cooldownUntil = null;
          entry.successCount += 1;
        } else {
          entry.lastError = result.detail;
          entry.failureCount += 1;
        }
        configStore.appendLog({
          id: `test_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          timestamp: Date.now(),
          pool: entry.pool,
          keyLabel: entry.label,
          provider: entry.provider,
          outcome: result.ok ? 'success' : 'error',
          message: `Health probe: ${result.detail}`,
          latencyMs: result.latencyMs,
        });
        return { id: entry.id, label: entry.label, ...result };
      })
    );
    configStore.save();
    res.json({ results, config: configStore.getPublicConfig() });
  });

  // Audio Transcription endpoint with multi-key auto-rotation (Optional Online AI Mode)
  app.post('/api/transcribe', aiRateLimit, upload.single('audio'), async (req, res) => {
    const file = req.file;
    if (!file || !file.buffer || file.buffer.length === 0) {
      res.status(400).json({ error: 'No audio chunk provided.' });
      return;
    }

    const state = configStore.getState();
    const quota = checkDailyQuota(
      state.dailyAiUsage,
      state.policies.dailyAiQuotaCap,
      getTodayIsoDate()
    );
    if (!quota.allowed) {
      res.status(429).json({
        error: `Daily office AI quota (${state.policies.dailyAiQuotaCap}) reached. Increase cap in Manage Console.`,
      });
      return;
    }

    const language =
      typeof req.body?.language === 'string' && req.body.language.trim()
        ? req.body.language.trim()
        : state.policies.defaultLanguage;

    try {
      const execution = await rotator.executeWithFailover(
        state.keys,
        'stt',
        state.policies.rotationStrategy,
        (keyEntry) =>
          runTranscriptionWithKey(
            keyEntry,
            file.buffer,
            file.mimetype || 'audio/webm',
            file.originalname || 'recording.webm',
            language
          ),
        (log) => configStore.appendLog(log)
      );
      configStore.incrementDailyUsage();
      res.json({
        text: execution.result.text,
        segments: execution.result.segments,
        providerUsed: `${execution.usedKey.label} (${execution.usedKey.provider})`,
        attempts: execution.attempts,
        latencyMs: execution.latencyMs,
      });
    } catch (err) {
      configStore.save();
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Transcription failed across all providers.',
      });
    }
  });

  // Text AI Action endpoint (Optional Online AI Mode)
  app.post('/api/ai-action', aiRateLimit, async (req, res) => {
    const { transcript, instruction, promptId } = req.body as {
      transcript?: string;
      instruction?: string;
      promptId?: string;
    };

    if (!transcript || !transcript.trim()) {
      res.status(400).json({ error: 'Transcript text is required before running AI notes.' });
      return;
    }

    const state = configStore.getState();
    const quota = checkDailyQuota(
      state.dailyAiUsage,
      state.policies.dailyAiQuotaCap,
      getTodayIsoDate()
    );
    if (!quota.allowed) {
      res.status(429).json({
        error: `Daily office AI quota (${state.policies.dailyAiQuotaCap}) reached. Adjust limit in Manage Console.`,
      });
      return;
    }

    let resolvedInstruction = (instruction || '').trim();
    if (!resolvedInstruction && promptId) {
      const found = state.aiPrompts.find((p) => p.id === promptId);
      if (found) resolvedInstruction = found.instruction;
    }
    if (!resolvedInstruction) {
      res.status(400).json({ error: 'AI prompt instruction is required.' });
      return;
    }

    try {
      const execution = await rotator.executeWithFailover(
        state.keys,
        'llm',
        state.policies.rotationStrategy,
        (keyEntry) => runTextAIWithKey(keyEntry, resolvedInstruction, transcript.slice(0, 60_000)),
        (log) => configStore.appendLog(log)
      );
      configStore.incrementDailyUsage();
      res.json({
        output: execution.result,
        providerUsed: `${execution.usedKey.label} (${execution.usedKey.provider})`,
        attempts: execution.attempts,
        latencyMs: execution.latencyMs,
      });
    } catch (err) {
      configStore.save();
      res.status(502).json({
        error: err instanceof Error ? err.message : 'AI action failed across all providers.',
      });
    }
  });

  // Stem Separation endpoint (Optional Hugging Face Gradio Demucs Space API + offline 8-channel DSP fallback)
  app.post('/api/stems/separate', aiRateLimit, upload.single('audio'), async (req, res) => {
    const file = req.file;
    if (!file || !file.buffer || file.buffer.length === 0) {
      res.status(400).json({ error: 'No audio file uploaded.' });
      return;
    }

    const state = configStore.getState();
    const requestedSpaceUrl =
      typeof req.body?.spaceUrl === 'string' ? req.body.spaceUrl.trim() : '';

    const toProxiedStems = (stems: {
      vocalsUrl: string;
      drumsUrl: string;
      bassUrl: string;
      otherUrl: string;
      pianoUrl?: string;
      guitarUrl?: string;
      stemCount: 4 | 6;
    }) => ({
      vocalsUrl: `/api/stems/proxy?url=${encodeURIComponent(stems.vocalsUrl)}`,
      drumsUrl: `/api/stems/proxy?url=${encodeURIComponent(stems.drumsUrl)}`,
      bassUrl: `/api/stems/proxy?url=${encodeURIComponent(stems.bassUrl)}`,
      otherUrl: `/api/stems/proxy?url=${encodeURIComponent(stems.otherUrl)}`,
      ...(stems.pianoUrl
        ? { pianoUrl: `/api/stems/proxy?url=${encodeURIComponent(stems.pianoUrl)}` }
        : {}),
      ...(stems.guitarUrl
        ? { guitarUrl: `/api/stems/proxy?url=${encodeURIComponent(stems.guitarUrl)}` }
        : {}),
      stemCount: stems.stemCount,
    });

    // If user explicitly supplied a Hugging Face Gradio Space URL in RecordingDetail, validate & invoke it directly
    if (requestedSpaceUrl) {
      const checked = normalizeGradioSpaceBaseUrl(requestedSpaceUrl);
      if (!checked.valid || !checked.baseUrl) {
        res.status(400).json({ error: checked.reason || 'Valid HTTPS Hugging Face Gradio Space URL is required.' });
        return;
      }

      const start = Date.now();
      try {
        const demucs = await runGradioDemucsSeparation(
          checked.baseUrl,
          file.buffer,
          file.mimetype || 'audio/wav',
          file.originalname || 'recording.wav'
        );
        configStore.incrementDailyUsage();
        configStore.appendLog({
          id: `stem_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          timestamp: Date.now(),
          pool: 'stems',
          keyLabel: new URL(demucs.spaceBaseUrl).hostname,
          provider: 'huggingface-demucs',
          outcome: 'success',
          message: `Demucs ${demucs.stems.stemCount}-stem split via ${demucs.apiEndpointUsed}`,
          latencyMs: Math.max(1, Date.now() - start),
        });
        res.json({
          mode: 'ai-demucs',
          providerUsed: `HF Gradio (${new URL(demucs.spaceBaseUrl).hostname})`,
          spaceUrl: demucs.spaceBaseUrl,
          stems: toProxiedStems(demucs.stems),
        });
        return;
      } catch (err) {
        res.json({
          mode: 'dsp-band-split',
          message: `Hugging Face Space unavailable (${err instanceof Error ? err.message : 'Space busy or sleeping'}). Using instant 8-channel offline DSP mixer.`,
        });
        return;
      }
    }

    const stemKeys = state.keys.filter((k) => k.pool === 'stems' && k.enabled);
    if (stemKeys.length === 0) {
      res.json({
        mode: 'dsp-band-split',
        message:
          'No Hugging Face Demucs Space selected yet — enter a free public Gradio Space URL or add one in Manage Console. Instant 8-channel offline DSP mixer is active.',
      });
      return;
    }

    try {
      const execution = await rotator.executeWithFailover(
        state.keys,
        'stems',
        state.policies.rotationStrategy,
        (keyEntry) =>
          runGradioDemucsSeparation(
            keyEntry.baseUrl || '',
            file.buffer,
            file.mimetype || 'audio/wav',
            file.originalname || 'recording.wav',
            keyEntry.apiKey
          ),
        (log) => configStore.appendLog(log)
      );
      configStore.incrementDailyUsage();
      res.json({
        mode: 'ai-demucs',
        providerUsed: execution.usedKey.label,
        spaceUrl: execution.result.spaceBaseUrl,
        stems: toProxiedStems(execution.result.stems),
      });
    } catch (err) {
      configStore.save();
      res.json({
        mode: 'dsp-band-split',
        message: `Hugging Face Demucs pool unavailable (${err instanceof Error ? err.message : 'error'}). Falling back to 8-channel offline DSP mixer.`,
      });
    }
  });

  // SSRF-protected & XSS-hardened audio proxy for Gradio Space stem audio files
  app.get('/api/stems/proxy', aiRateLimit, async (req, res) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url : '';
    const configuredStemUrls = configStore
      .getState()
      .keys.filter((k) => k.pool === 'stems' && k.baseUrl)
      .map((k) => k.baseUrl as string);

    const check = isAllowedStemProxyUrl(rawUrl, configuredStemUrls);
    if (!check.valid || !check.normalized) {
      res.status(400).json({ error: check.reason || 'Disallowed stem audio URL.' });
      return;
    }

    const dnsCheck = await assertPublicHttpsEndpoint(check.normalized);
    if (!dnsCheck.valid || !dnsCheck.normalized) {
      res.status(400).json({ error: dnsCheck.reason || 'Disallowed remote stem host.' });
      return;
    }

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 30_000);
      const upstream = await fetch(dnsCheck.normalized, {
        signal: controller.signal,
        redirect: 'error',
      }).finally(() => clearTimeout(timer));
      if (!upstream.ok) {
        res.status(502).json({ error: `Failed to fetch stem audio (HTTP ${upstream.status}).` });
        return;
      }
      const rawContentType = (upstream.headers.get('content-type') || '').trim();
      const safeContentType = SAFE_AUDIO_MIME_REGEX.test(rawContentType)
        ? rawContentType.split(';')[0].trim()
        : 'application/octet-stream';
      const arrBuf = await upstream.arrayBuffer();
      if (arrBuf.byteLength > 50 * 1024 * 1024) {
        res.status(413).json({ error: 'Stem audio file exceeds 50 MB safety limit.' });
        return;
      }
      res.setHeader('Content-Type', safeContentType);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'");
      res.setHeader('Cache-Control', 'no-store');
      res.send(Buffer.from(arrBuf));
    } catch {
      res.status(502).json({ error: 'Unable to retrieve remote stem audio track.' });
    }
  });

  // Phase 5: Exportable Deployment Files (Cloudflare Worker + wrangler.toml + Capacitor)
  app.get('/api/export/deploy-bundle', (_req, res) => {
    const pub = configStore.getPublicConfig();
    res.json({
      workerJs: generateCloudflareWorkerCode(pub),
      wranglerToml: generateWranglerToml(pub.policies.appName),
      capacitorConfig: generateCapacitorConfig(pub.policies.appName),
    });
  });

  // Clean JSON error handler for Express/Multer/JSON syntax errors on API routes
  app.use('/api', (err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({ error: 'Uploaded audio chunk exceeds 25 MB upload limit.' });
        return;
      }
      res.status(400).json({ error: `Upload error: ${err.message}` });
      return;
    }
    if (err instanceof SyntaxError && 'body' in err) {
      res.status(400).json({ error: 'Invalid JSON request payload.' });
      return;
    }
    res.status(500).json({ error: 'Unexpected server error occurred.' });
  });

  const httpServer = http.createServer(app);

  // Vite dev middleware vs Production static serving
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const hmrDisabled = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        hmr: !hmrDisabled,
        ws: { server: httpServer },
        watch: hmrDisabled ? null : {},
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`NTK Reorder Suite running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
