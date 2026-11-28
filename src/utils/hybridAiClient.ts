import type {
  DetectedLocalModel,
  LocalAiKeyEntry,
  PoolType,
  ProviderId,
  RecordingItem,
  TranscriptSegment,
} from '../types';
import { getRecordingSourceBlob, sliceAudioBlobForApi } from '../audio/audioTools';
import { getDesktopBridge, uint8ToBase64 } from './nativeBridge';

const LOCAL_KEYS_STORAGE_KEY = 'ntk_local_ai_keys_v2';

export const FREE_PROVIDER_CATALOG: Record<
  PoolType,
  Array<{
    id: ProviderId;
    label: string;
    defaultModel: string;
    defaultUrl?: string;
    needsAccountId?: boolean;
    needsUrl?: boolean;
    optionalKey?: boolean;
    hint: string;
  }>
> = {
  stt: [
    {
      id: 'groq',
      label: 'Groq Free Tier (Whisper Large v3 Turbo)',
      defaultModel: 'whisper-large-v3-turbo',
      hint: 'Fast free tier with word/segment timestamps (console.groq.com)',
    },
    {
      id: 'openrouter',
      label: 'OpenRouter Free Audio Models',
      defaultModel: 'google/gemini-2.0-flash-exp:free',
      hint: 'Use audio-capable :free models via OpenRouter (openrouter.ai)',
    },
    {
      id: 'gemini-api',
      label: 'Google Gemini Free Tier (Audio + Notes)',
      defaultModel: 'gemini-2.5-flash',
      hint: 'Free API key from aistudio.google.com',
    },
    {
      id: 'mistral',
      label: 'Mistral AI Free Tier (Voxtral Transcribe)',
      defaultModel: 'voxtral-mini-transcribe-2507',
      hint: 'Free experiment tier at console.mistral.ai',
    },
    {
      id: 'cloudflare-ai',
      label: 'Cloudflare Workers AI (10k Free Neurons/day)',
      defaultModel: '@cf/openai/whisper',
      needsAccountId: true,
      hint: 'Free daily allowance on Cloudflare Dashboard',
    },
    {
      id: 'local-whisper',
      label: 'Local Whisper Server (100% Offline)',
      defaultModel: 'whisper-1',
      defaultUrl: 'http://127.0.0.1:8178/inference',
      needsUrl: true,
      optionalKey: true,
      hint: 'whisper.cpp HTTP server or faster-whisper-server on this PC',
    },
    {
      id: 'custom-openai',
      label: 'Custom Free / Local OpenAI Transcription API',
      defaultModel: 'whisper-1',
      needsUrl: true,
      hint: 'Any free HTTPS or localhost /v1/audio/transcriptions endpoint',
    },
  ],
  llm: [
    {
      id: 'groq',
      label: 'Groq Free Tier (Llama 3.3 70B)',
      defaultModel: 'llama-3.3-70b-versatile',
      hint: 'Ultra-fast free LLM summaries & action items',
    },
    {
      id: 'openrouter',
      label: 'OpenRouter Free Models (:free)',
      defaultModel: 'meta-llama/llama-3.3-70b-instruct:free',
      hint: 'Zero-cost :free models on openrouter.ai',
    },
    {
      id: 'gemini-api',
      label: 'Google Gemini Free Tier',
      defaultModel: 'gemini-2.5-flash',
      hint: 'Free API key from Google AI Studio',
    },
    {
      id: 'mistral',
      label: 'Mistral AI Free Tier',
      defaultModel: 'mistral-small-latest',
      hint: 'Free tier API from Mistral',
    },
    {
      id: 'cloudflare-ai',
      label: 'Cloudflare Workers AI Free Neurons',
      defaultModel: '@cf/meta/llama-3.1-8b-instruct',
      needsAccountId: true,
      hint: '10,000 free neurons every day',
    },
    {
      id: 'local-ollama',
      label: 'Local Ollama (100% Offline)',
      defaultModel: 'llama3.2',
      defaultUrl: 'http://127.0.0.1:11434',
      needsUrl: true,
      optionalKey: true,
      hint: 'Local models running on Ollama (ollama.com)',
    },
    {
      id: 'local-openai',
      label: 'LM Studio / LocalAI / Custom Local LLM',
      defaultModel: 'local-model',
      defaultUrl: 'http://127.0.0.1:1234/v1',
      needsUrl: true,
      optionalKey: true,
      hint: 'Local OpenAI-compatible server on this machine',
    },
    {
      id: 'custom-openai',
      label: 'Custom Free OpenAI Chat Endpoint',
      defaultModel: 'gpt-4o-mini',
      needsUrl: true,
      hint: 'Any free HTTPS /v1/chat/completions endpoint',
    },
  ],
  stems: [
    {
      id: 'huggingface-demucs',
      label: 'Hugging Face Gradio Demucs Space (Free)',
      defaultModel: 'htdemucs',
      defaultUrl: 'https://abidlabs-music-separation.hf.space',
      needsUrl: true,
      optionalKey: true,
      hint: 'Free public Hugging Face Spaces stem splitter',
    },
  ],
};

export function maskSecret(raw: string): string {
  const s = String(raw || '').trim();
  if (!s) return 'Local / None';
  if (s.length <= 8) return `${s.slice(0, 2)}••••`;
  return `${s.slice(0, 4)}••••${s.slice(-4)}`;
}

export function loadLocalAiKeys(): LocalAiKeyEntry[] {
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const raw = window.localStorage.getItem(LOCAL_KEYS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as LocalAiKeyEntry[]) : [];
  } catch {
    return [];
  }
}

export function saveLocalAiKeys(keys: LocalAiKeyEntry[]): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(LOCAL_KEYS_STORAGE_KEY, JSON.stringify(keys));
  } catch {
    // Ignore storage error
  }
}

export function addLocalAiKey(input: {
  pool: PoolType;
  provider: ProviderId;
  label: string;
  apiKey: string;
  accountId?: string;
  model?: string;
  baseUrl?: string;
}): LocalAiKeyEntry[] {
  const list = loadLocalAiKeys();
  const next: LocalAiKeyEntry = {
    id: `lkey_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    pool: input.pool,
    provider: input.provider,
    label: input.label.trim().slice(0, 60),
    apiKey: input.apiKey.trim(),
    maskedKey: maskSecret(input.apiKey),
    accountId: input.accountId?.trim() || undefined,
    model: input.model?.trim() || undefined,
    baseUrl: input.baseUrl?.trim() || undefined,
    enabled: true,
    createdAt: Date.now(),
    lastError: null,
  };
  const updated = [...list, next];
  saveLocalAiKeys(updated);
  return updated;
}

export function updateLocalAiKeys(updater: (prev: LocalAiKeyEntry[]) => LocalAiKeyEntry[]): LocalAiKeyEntry[] {
  const next = updater(loadLocalAiKeys());
  saveLocalAiKeys(next);
  return next;
}

async function performHttpRequest(payload: {
  url: string;
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  jsonBody?: unknown;
  binaryBody?: Uint8Array;
  multipartAudio?: {
    fieldName?: string;
    filename: string;
    mimeType: string;
    bytes: Uint8Array;
    fields?: Record<string, string | number | undefined>;
  };
  timeoutMs?: number;
}): Promise<{ ok: boolean; status: number; text: string; json?: unknown; error?: string }> {
  const desktop = getDesktopBridge();
  if (desktop?.aiRequest) {
    return desktop.aiRequest(payload);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), payload.timeoutMs ?? 60_000);
  try {
    const headers: Record<string, string> = { ...(payload.headers || {}) };
    let body: BodyInit | undefined;
    if (payload.multipartAudio) {
      const form = new FormData();
      form.append(
        payload.multipartAudio.fieldName || 'file',
        new Blob([Uint8Array.from(payload.multipartAudio.bytes)], { type: payload.multipartAudio.mimeType }),
        payload.multipartAudio.filename
      );
      for (const [k, v] of Object.entries(payload.multipartAudio.fields || {})) {
        if (v !== undefined && v !== null) form.append(k, String(v));
      }
      body = form;
    } else if (payload.binaryBody) {
      body = Uint8Array.from(payload.binaryBody);
    } else if (payload.jsonBody !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(payload.jsonBody);
    }

    const res = await fetch(payload.url, {
      method: payload.method || 'POST',
      headers,
      body,
      signal: controller.signal,
    });
    const text = await res.text();
    let json: unknown = undefined;
    try {
      json = JSON.parse(text);
    } catch {
      // Plain text
    }
    return { ok: res.ok, status: res.status, text, json };
  } catch (err) {
    return { ok: false, status: 500, text: '', error: err instanceof Error ? err.message : 'Network error' };
  } finally {
    clearTimeout(timer);
  }
}

export async function scanForLocalModels(): Promise<DetectedLocalModel[]> {
  const desktop = getDesktopBridge();
  if (desktop?.scanLocalModels) {
    const res = await desktop.scanLocalModels().catch(() => null);
    if (res?.ok && Array.isArray(res.models)) {
      return res.models;
    }
  }

  // Server endpoint when hosted over Express
  try {
    const res = await fetch('/api/local-models');
    if (res.ok && (res.headers.get('content-type') || '').includes('application/json')) {
      const data = (await res.json()) as { models?: DetectedLocalModel[] };
      if (Array.isArray(data.models)) return data.models;
    }
  } catch {
    // Continue to browser localhost probe
  }

  // Browser / Android localhost best-effort probe
  const detected: DetectedLocalModel[] = [];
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

  const [ollama, lmStudio, whisperSrv] = await Promise.all([
    probe('http://127.0.0.1:11434/api/tags'),
    probe('http://127.0.0.1:1234/v1/models'),
    probe('http://127.0.0.1:8178/'),
  ]);

  if (ollama && Array.isArray((ollama as { models?: Array<{ name?: string }> }).models)) {
    for (const m of ((ollama as { models: Array<{ name?: string }> }).models || []).slice(0, 6)) {
      detected.push({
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
    for (const m of ((lmStudio as { data: Array<{ id?: string }> }).data || []).slice(0, 4)) {
      detected.push({
        engine: 'lmstudio',
        name: m.id || 'LM Studio Model',
        endpoint: 'http://127.0.0.1:1234/v1',
        capabilities: ['llm'],
        status: 'ready',
        detail: 'Running locally on LM Studio (127.0.0.1:1234)',
      });
    }
  }
  if (whisperSrv) {
    detected.push({
      engine: 'whisper-server',
      name: 'whisper.cpp Local Server',
      endpoint: 'http://127.0.0.1:8178/inference',
      capabilities: ['stt'],
      status: 'ready',
      detail: 'Local Whisper speech server (port 8178)',
    });
  }
  return detected;
}

export async function testLocalAiKey(
  entry: LocalAiKeyEntry
): Promise<{ ok: boolean; latencyMs: number; detail: string }> {
  const start = Date.now();
  if (entry.provider === 'groq') {
    const r = await performHttpRequest({
      url: 'https://api.groq.com/openai/v1/models',
      method: 'GET',
      headers: { Authorization: `Bearer ${entry.apiKey}` },
      timeoutMs: 10_000,
    });
    return {
      ok: r.ok,
      latencyMs: Date.now() - start,
      detail: r.ok ? 'Groq free API ready' : r.error || `Groq HTTP ${r.status}`,
    };
  }
  if (entry.provider === 'openrouter') {
    const r = await performHttpRequest({
      url: 'https://openrouter.ai/api/v1/auth/key',
      method: 'GET',
      headers: { Authorization: `Bearer ${entry.apiKey}` },
      timeoutMs: 10_000,
    });
    return {
      ok: r.ok,
      latencyMs: Date.now() - start,
      detail: r.ok ? 'OpenRouter free API ready' : r.error || `OpenRouter HTTP ${r.status}`,
    };
  }
  if (entry.provider === 'gemini-api') {
    const r = await performHttpRequest({
      url: `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(entry.apiKey)}`,
      method: 'GET',
      timeoutMs: 10_000,
    });
    return {
      ok: r.ok,
      latencyMs: Date.now() - start,
      detail: r.ok ? 'Google Gemini free key ready' : r.error || `Gemini HTTP ${r.status}`,
    };
  }
  if (entry.provider === 'mistral') {
    const r = await performHttpRequest({
      url: 'https://api.mistral.ai/v1/models',
      method: 'GET',
      headers: { Authorization: `Bearer ${entry.apiKey}` },
      timeoutMs: 10_000,
    });
    return {
      ok: r.ok,
      latencyMs: Date.now() - start,
      detail: r.ok ? 'Mistral free API ready' : r.error || `Mistral HTTP ${r.status}`,
    };
  }
  if (entry.provider === 'cloudflare-ai') {
    if (!entry.accountId) return { ok: false, latencyMs: 1, detail: 'Cloudflare Account ID required' };
    const r = await performHttpRequest({
      url: `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(entry.accountId)}/ai/models/search?per_page=1`,
      method: 'GET',
      headers: { Authorization: `Bearer ${entry.apiKey}` },
      timeoutMs: 10_000,
    });
    return {
      ok: r.ok,
      latencyMs: Date.now() - start,
      detail: r.ok ? 'Cloudflare Workers AI ready' : r.error || `Cloudflare HTTP ${r.status}`,
    };
  }
  if (entry.provider === 'local-ollama') {
    const base = (entry.baseUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
    const r = await performHttpRequest({ url: `${base}/api/tags`, method: 'GET', timeoutMs: 5000 });
    return {
      ok: r.ok,
      latencyMs: Date.now() - start,
      detail: r.ok ? 'Local Ollama reachable' : r.error || `Ollama not reachable (${r.status})`,
    };
  }
  const base = (entry.baseUrl || '').replace(/\/+$/, '');
  if (!base) return { ok: false, latencyMs: 1, detail: 'Endpoint URL is required' };
  const r = await performHttpRequest({
    url: base,
    method: 'GET',
    headers: entry.apiKey ? { Authorization: `Bearer ${entry.apiKey}` } : {},
    timeoutMs: 8000,
  });
  return {
    ok: r.status > 0 && r.status < 500,
    latencyMs: Date.now() - start,
    detail: r.status > 0 && r.status < 500 ? `Reachable (HTTP ${r.status})` : r.error || 'Unreachable',
  };
}

async function transcribeChunkWithLocalKey(
  entry: LocalAiKeyEntry,
  chunkBytes: Uint8Array,
  mimeType: string,
  filename: string,
  language: string
): Promise<{ text: string; segments: TranscriptSegment[] }> {
  const cleanMime = mimeType.split(';')[0] || 'audio/wav';

  if (entry.provider === 'groq' || entry.provider === 'mistral' || entry.provider === 'custom-openai' || entry.provider === 'local-whisper') {
    let url = 'https://api.groq.com/openai/v1/audio/transcriptions';
    let model = entry.model || 'whisper-large-v3-turbo';
    const fields: Record<string, string | number | undefined> = { model };

    if (entry.provider === 'groq') {
      fields.response_format = 'verbose_json';
    } else if (entry.provider === 'mistral') {
      url = 'https://api.mistral.ai/v1/audio/transcriptions';
      fields.model = entry.model || 'voxtral-mini-transcribe-2507';
    } else if (entry.provider === 'local-whisper') {
      const rawUrl = (entry.baseUrl || 'http://127.0.0.1:8178/inference').replace(/\/+$/, '');
      url = rawUrl.endsWith('/inference') || rawUrl.endsWith('/audio/transcriptions') ? rawUrl : `${rawUrl}/v1/audio/transcriptions`;
      fields.response_format = 'verbose_json';
    } else if (entry.provider === 'custom-openai') {
      const rawUrl = (entry.baseUrl || '').replace(/\/+$/, '');
      url = rawUrl.endsWith('/audio/transcriptions') ? rawUrl : `${rawUrl}/audio/transcriptions`;
    }

    if (language && language !== 'auto') fields.language = language;

    const r = await performHttpRequest({
      url,
      method: 'POST',
      headers: entry.apiKey ? { Authorization: `Bearer ${entry.apiKey}` } : {},
      multipartAudio: {
        fieldName: 'file',
        filename,
        mimeType: cleanMime,
        bytes: chunkBytes,
        fields,
      },
      timeoutMs: 90_000,
    });
    if (!r.ok) {
      throw new Error(r.error || r.text.slice(0, 180) || `HTTP ${r.status}`);
    }
    const data = (r.json || {}) as {
      text?: string;
      segments?: Array<{ start?: number; end?: number; text?: string }>;
    };
    const text = (data.text || r.text || '').trim();
    const segments: TranscriptSegment[] = Array.isArray(data.segments)
      ? data.segments
          .filter((s) => s.text && s.text.trim())
          .map((s) => ({
            startSec: Number(s.start ?? 0),
            endSec: Number(s.end ?? 0),
            text: (s.text || '').trim(),
          }))
      : text
        ? [{ startSec: 0, endSec: 0, text }]
        : [];
    return { text, segments };
  }

  if (entry.provider === 'gemini-api') {
    const model = entry.model || 'gemini-2.5-flash';
    const b64 = uint8ToBase64(chunkBytes);
    const langHint = language && language !== 'auto' ? ` Primary spoken language: ${language}.` : '';
    const r = await performHttpRequest({
      url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(entry.apiKey)}`,
      method: 'POST',
      jsonBody: {
        contents: [
          {
            parts: [
              { inline_data: { mime_type: cleanMime, data: b64 } },
              {
                text: `Transcribe all spoken words accurately with clean punctuation.${langHint} Return only the spoken transcript.`,
              },
            ],
          },
        ],
      },
      timeoutMs: 90_000,
    });
    if (!r.ok) throw new Error(r.error || r.text.slice(0, 180) || `Gemini HTTP ${r.status}`);
    const data = r.json as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const text = (data?.candidates?.[0]?.content?.parts?.[0]?.text || '').trim();
    return { text, segments: text ? [{ startSec: 0, endSec: 0, text }] : [] };
  }

  if (entry.provider === 'openrouter') {
    const model = entry.model || 'google/gemini-2.0-flash-exp:free';
    const b64 = uint8ToBase64(chunkBytes);
    const fmt = cleanMime.includes('mp3') ? 'mp3' : 'wav';
    const r = await performHttpRequest({
      url: 'https://openrouter.ai/api/v1/chat/completions',
      method: 'POST',
      headers: {
        Authorization: `Bearer ${entry.apiKey}`,
        'HTTP-Referer': 'https://ntk-reorder-suite.local',
        'X-Title': 'NTK Reorder Suite',
      },
      jsonBody: {
        model,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'Transcribe this audio accurately. Return only the spoken words.' },
              { type: 'input_audio', input_audio: { data: b64, format: fmt } },
            ],
          },
        ],
      },
      timeoutMs: 90_000,
    });
    if (!r.ok) throw new Error(r.error || r.text.slice(0, 180) || `OpenRouter HTTP ${r.status}`);
    const data = r.json as { choices?: Array<{ message?: { content?: string } }> };
    const text = (data?.choices?.[0]?.message?.content || '').trim();
    return { text, segments: text ? [{ startSec: 0, endSec: 0, text }] : [] };
  }

  if (entry.provider === 'cloudflare-ai') {
    if (!entry.accountId) throw new Error('Cloudflare Account ID missing');
    const model = entry.model || '@cf/openai/whisper';
    const r = await performHttpRequest({
      url: `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(entry.accountId)}/ai/run/${model}`,
      method: 'POST',
      headers: {
        Authorization: `Bearer ${entry.apiKey}`,
        'Content-Type': 'application/octet-stream',
      },
      binaryBody: chunkBytes,
      timeoutMs: 90_000,
    });
    if (!r.ok) throw new Error(r.error || r.text.slice(0, 180) || `Cloudflare HTTP ${r.status}`);
    const data = r.json as { result?: { text?: string } };
    const text = (data?.result?.text || '').trim();
    return { text, segments: text ? [{ startSec: 0, endSec: 0, text }] : [] };
  }

  throw new Error(`Unsupported transcription provider: ${entry.provider}`);
}

export async function runTextAiHybrid(
  instruction: string,
  transcriptText: string
): Promise<{ output: string; providerUsed: string }> {
  const localLlmKeys = loadLocalAiKeys().filter((k) => k.pool === 'llm' && k.enabled);
  const errors: string[] = [];

  for (const entry of localLlmKeys) {
    try {
      if (entry.provider === 'local-ollama') {
        const base = (entry.baseUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
        const r = await performHttpRequest({
          url: `${base}/api/chat`,
          method: 'POST',
          jsonBody: {
            model: entry.model || 'llama3.2',
            stream: false,
            messages: [
              { role: 'system', content: 'You are a concise, accurate workplace assistant.' },
              { role: 'user', content: `${instruction}\n\nTranscript:\n${transcriptText.slice(0, 50_000)}` },
            ],
          },
          timeoutMs: 60_000,
        });
        if (!r.ok) throw new Error(r.error || `Ollama HTTP ${r.status}`);
        const data = r.json as { message?: { content?: string } };
        const output = (data?.message?.content || '').trim();
        if (!output) throw new Error('Empty Ollama output');
        return { output, providerUsed: `${entry.label} (Local Ollama)` };
      }

      if (entry.provider === 'gemini-api') {
        const model = entry.model || 'gemini-2.5-flash';
        const r = await performHttpRequest({
          url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(entry.apiKey)}`,
          method: 'POST',
          jsonBody: {
            contents: [
              {
                parts: [{ text: `${instruction}\n\nTranscript:\n${transcriptText.slice(0, 50_000)}` }],
              },
            ],
          },
          timeoutMs: 60_000,
        });
        if (!r.ok) throw new Error(r.error || `Gemini HTTP ${r.status}`);
        const data = r.json as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
        const output = (data?.candidates?.[0]?.content?.parts?.[0]?.text || '').trim();
        if (!output) throw new Error('Empty Gemini output');
        return { output, providerUsed: `${entry.label} (Gemini Free)` };
      }

      if (entry.provider === 'cloudflare-ai') {
        if (!entry.accountId) throw new Error('Cloudflare Account ID missing');
        const model = entry.model || '@cf/meta/llama-3.1-8b-instruct';
        const r = await performHttpRequest({
          url: `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(entry.accountId)}/ai/run/${model}`,
          method: 'POST',
          headers: { Authorization: `Bearer ${entry.apiKey}` },
          jsonBody: {
            messages: [
              { role: 'system', content: 'You are a concise workplace assistant.' },
              { role: 'user', content: `${instruction}\n\nTranscript:\n${transcriptText.slice(0, 40_000)}` },
            ],
          },
          timeoutMs: 60_000,
        });
        if (!r.ok) throw new Error(r.error || `Cloudflare HTTP ${r.status}`);
        const data = r.json as { result?: { response?: string } };
        const output = (data?.result?.response || '').trim();
        if (!output) throw new Error('Empty Cloudflare response');
        return { output, providerUsed: `${entry.label} (Cloudflare)` };
      }

      // OpenAI-compatible (Groq, OpenRouter, Mistral, local-openai, custom-openai)
      let url = 'https://api.groq.com/openai/v1/chat/completions';
      let defaultModel = 'llama-3.3-70b-versatile';
      const extraHeaders: Record<string, string> = {};
      if (entry.provider === 'openrouter') {
        url = 'https://openrouter.ai/api/v1/chat/completions';
        defaultModel = 'meta-llama/llama-3.3-70b-instruct:free';
        extraHeaders['HTTP-Referer'] = 'https://ntk-reorder-suite.local';
        extraHeaders['X-Title'] = 'NTK Reorder Suite';
      } else if (entry.provider === 'mistral') {
        url = 'https://api.mistral.ai/v1/chat/completions';
        defaultModel = 'mistral-small-latest';
      } else if (entry.provider === 'local-openai' || entry.provider === 'custom-openai') {
        const base = (entry.baseUrl || '').replace(/\/+$/, '');
        url = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
        defaultModel = 'local-model';
      }

      const r = await performHttpRequest({
        url,
        method: 'POST',
        headers: {
          ...(entry.apiKey ? { Authorization: `Bearer ${entry.apiKey}` } : {}),
          ...extraHeaders,
        },
        jsonBody: {
          model: entry.model || defaultModel,
          messages: [
            { role: 'system', content: 'You are a concise, accurate workplace assistant.' },
            { role: 'user', content: `${instruction}\n\nTranscript:\n${transcriptText.slice(0, 50_000)}` },
          ],
        },
        timeoutMs: 60_000,
      });
      if (!r.ok) throw new Error(r.error || r.text.slice(0, 140) || `HTTP ${r.status}`);
      const data = r.json as { choices?: Array<{ message?: { content?: string } }> };
      const output = (data?.choices?.[0]?.message?.content || '').trim();
      if (!output) throw new Error('Provider returned empty response');
      return { output, providerUsed: `${entry.label} (${entry.provider})` };
    } catch (err) {
      errors.push(`${entry.label}: ${err instanceof Error ? err.message : 'failed'}`);
    }
  }

  // Fallback to backend Express server /api/ai-action if available
  const res = await fetch('/api/ai-action', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ transcript: transcriptText, instruction }),
  }).catch(() => null);

  if (res && res.ok && (res.headers.get('content-type') || '').includes('application/json')) {
    const data = (await res.json()) as { output: string; providerUsed: string };
    return { output: data.output, providerUsed: data.providerUsed };
  }

  if (errors.length > 0) {
    throw new Error(errors.join(' · '));
  }
  throw new Error('No free AI summary API or local model configured. Add one in Settings → Free APIs & Local Models.');
}

export async function transcribeRecordingTargetedHybrid(options: {
  recording: RecordingItem;
  ranges: Array<{ startSec: number; endSec: number; label?: string }>;
  language: string;
  onProgress?: (msg: string) => void;
}): Promise<{
  segments: TranscriptSegment[];
  providerUsed: string;
}> {
  const sourceBlob = await getRecordingSourceBlob(options.recording);
  if (!sourceBlob) {
    throw new Error('Could not open recording audio for transcription.');
  }

  const localSttKeys = loadLocalAiKeys().filter((k) => k.pool === 'stt' && k.enabled);
  const allSegments: TranscriptSegment[] = [];
  let lastProvider = 'Hybrid AI';

  for (let rIdx = 0; rIdx < options.ranges.length; rIdx++) {
    const range = options.ranges[rIdx];
    const chunks = await sliceAudioBlobForApi(sourceBlob, range.startSec, range.endSec);

    for (let cIdx = 0; cIdx < chunks.length; cIdx++) {
      const ch = chunks[cIdx];
      options.onProgress?.(
        `Transcribing ${range.label || 'selected audio'} (chunk ${cIdx + 1}/${chunks.length})…`
      );
      const chunkBytes = new Uint8Array(await ch.blob.arrayBuffer());
      let solved = false;
      const attemptErrors: string[] = [];

      for (const keyEntry of localSttKeys) {
        try {
          const out = await transcribeChunkWithLocalKey(
            keyEntry,
            chunkBytes,
            ch.blob.type || 'audio/wav',
            ch.filename,
            options.language
          );
          lastProvider = `${keyEntry.label} (${keyEntry.provider})`;
          const segs =
            out.segments.length > 0
              ? out.segments.map((s) => ({
                  ...s,
                  startSec: Math.round((ch.startSec + s.startSec) * 10) / 10,
                  endSec: Math.round((ch.startSec + (s.endSec > s.startSec ? s.endSec : 4)) * 10) / 10,
                }))
              : out.text
                ? [
                    {
                      startSec: Math.round(ch.startSec * 10) / 10,
                      endSec: Math.round(ch.endSec * 10) / 10,
                      text: out.text,
                    },
                  ]
                : [];
          allSegments.push(...segs);
          solved = true;
          break;
        } catch (err) {
          attemptErrors.push(`${keyEntry.label}: ${err instanceof Error ? err.message : 'failed'}`);
        }
      }

      if (!solved) {
        // Fallback to Node server /api/transcribe if running on web server
        const form = new FormData();
        form.append('audio', ch.blob, ch.filename);
        if (options.language && options.language !== 'auto') form.append('language', options.language);
        const srvRes = await fetch('/api/transcribe', { method: 'POST', body: form }).catch(() => null);
        if (srvRes && srvRes.ok && (srvRes.headers.get('content-type') || '').includes('application/json')) {
          const data = (await srvRes.json()) as {
            text?: string;
            segments?: TranscriptSegment[];
            providerUsed?: string;
          };
          lastProvider = data.providerUsed || 'Server Transcription';
          const segs =
            Array.isArray(data.segments) && data.segments.length > 0
              ? data.segments.map((s) => ({
                  ...s,
                  startSec: Math.round((ch.startSec + s.startSec) * 10) / 10,
                  endSec: Math.round((ch.startSec + (s.endSec > s.startSec ? s.endSec : 4)) * 10) / 10,
                }))
              : data.text
                ? [{ startSec: ch.startSec, endSec: ch.endSec, text: data.text }]
                : [];
          allSegments.push(...segs);
          solved = true;
        } else {
          const detail = attemptErrors.length > 0 ? attemptErrors.join(' · ') : 'No free transcription API or local Whisper server configured in Settings.';
          throw new Error(detail);
        }
      }
    }
  }

  allSegments.sort((a, b) => a.startSec - b.startSec);
  return { segments: allSegments, providerUsed: lastProvider };
}

/**
 * Merges newly transcribed targeted segments into existing recording segments cleanly without duplicates.
 */
export function mergeTranscriptSegments(
  existing: TranscriptSegment[],
  incoming: TranscriptSegment[]
): { segments: TranscriptSegment[]; text: string } {
  if (incoming.length === 0) {
    return {
      segments: existing,
      text: existing.map((s) => s.text).join(' ').trim(),
    };
  }
  const minIn = Math.min(...incoming.map((s) => s.startSec));
  const maxIn = Math.max(...incoming.map((s) => Math.max(s.startSec, s.endSec)));
  const kept = existing.filter((s) => s.endSec < minIn - 0.5 || s.startSec > maxIn + 0.5);
  const merged = [...kept, ...incoming].sort((a, b) => a.startSec - b.startSec);
  return {
    segments: merged,
    text: merged.map((s) => s.text).join(' ').trim(),
  };
}
