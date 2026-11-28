import { GoogleGenAI } from '@google/genai';
import type { TranscriptSegment } from '../src/types';
import {
  assertPublicHttpsEndpoint,
  type ProviderAttemptError,
  type StoredKeyEntry,
} from './keyRotator';

function createAttemptError(message: string, statusCode?: number): ProviderAttemptError {
  const err = new Error(message) as ProviderAttemptError;
  err.statusCode = statusCode;
  err.retryable = true;
  return err;
}

function createServerGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || !apiKey.trim()) {
    throw createAttemptError(
      'Built-in Gemini server key is not configured in environment.',
      401
    );
  }
  return new GoogleGenAI({ apiKey });
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = 45_000
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, redirect: 'error', signal: controller.signal });
  } catch (err) {
    const msg = err instanceof Error && err.name === 'AbortError' ? 'Provider request timed out' : String(err);
    throw createAttemptError(msg, 504);
  } finally {
    clearTimeout(timer);
  }
}

export interface TranscriptionOutput {
  text: string;
  segments: TranscriptSegment[];
}

export async function runTranscriptionWithKey(
  entry: StoredKeyEntry,
  audioBuffer: Buffer,
  mimeType: string,
  filename: string,
  language: string
): Promise<TranscriptionOutput> {
  const cleanMime = mimeType.split(';')[0] || 'audio/webm';

  if (entry.provider === 'gemini-builtin' || entry.provider === 'gemini-api') {
    const ai = entry.provider === 'gemini-api'
      ? new GoogleGenAI({ apiKey: entry.apiKey })
      : createServerGeminiClient();
    const model = entry.model || process.env.GEMINI_STT_MODEL?.trim() || 'gemini-2.5-flash';
    const langHint =
      language && language !== 'auto'
        ? ` The primary spoken language is ${language}.`
        : '';
    const response = await ai.models.generateContent({
      model,
      contents: {
        parts: [
          {
            inlineData: {
              mimeType: cleanMime,
              data: audioBuffer.toString('base64'),
            },
          },
          {
            text: `Transcribe this audio accurately with clean punctuation.${langHint} Return only the spoken transcript text.`,
          },
        ],
      },
    });
    const text = (response.text ?? '').trim();
    if (!text) throw createAttemptError('Gemini returned an empty transcript.', 502);
    return {
      text,
      segments: [{ startSec: 0, endSec: 0, text }],
    };
  }

  if (entry.provider === 'openrouter') {
    const model = entry.model || 'google/gemini-2.0-flash-exp:free';
    const fmt = cleanMime.includes('mp3') ? 'mp3' : 'wav';
    const res = await fetchWithTimeout('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${entry.apiKey}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': process.env.APP_URL || 'https://ntk-reorder-suite.local',
        'X-Title': 'NTK Reorder Suite',
      },
      body: JSON.stringify({
        model,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'Transcribe this audio accurately. Return only the spoken words.' },
              { type: 'input_audio', input_audio: { data: audioBuffer.toString('base64'), format: fmt } },
            ],
          },
        ],
      }),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => res.statusText);
      throw createAttemptError(errText.slice(0, 180) || res.statusText, res.status);
    }
    const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const text = (data.choices?.[0]?.message?.content || '').trim();
    if (!text) throw createAttemptError('OpenRouter returned an empty transcript.', 502);
    return { text, segments: [{ startSec: 0, endSec: 0, text }] };
  }

  if (entry.provider === 'groq' || entry.provider === 'mistral' || entry.provider === 'custom-openai') {
    let endpoint = 'https://api.groq.com/openai/v1/audio/transcriptions';
    let defaultModel = 'whisper-large-v3-turbo';
    if (entry.provider === 'mistral') {
      endpoint = 'https://api.mistral.ai/v1/audio/transcriptions';
      defaultModel = 'voxtral-mini-transcribe-2507';
    } else if (entry.provider === 'custom-openai') {
      const checked = await assertPublicHttpsEndpoint(entry.baseUrl || '');
      if (!checked.valid || !checked.normalized) {
        throw createAttemptError(checked.reason || 'Invalid custom endpoint URL', 400);
      }
      endpoint = checked.normalized.endsWith('/audio/transcriptions')
        ? checked.normalized
        : `${checked.normalized}/audio/transcriptions`;
      defaultModel = 'whisper-1';
    }

    const form = new FormData();
    const audioCopy = Uint8Array.from(audioBuffer);
    form.append('file', new Blob([audioCopy], { type: cleanMime }), filename);
    form.append('model', entry.model || defaultModel);
    if (entry.provider === 'groq') {
      form.append('response_format', 'verbose_json');
    }
    if (language && language !== 'auto') {
      form.append('language', language);
    }

    const res = await fetchWithTimeout(endpoint, {
      method: 'POST',
      headers: { Authorization: `Bearer ${entry.apiKey}` },
      body: form,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => res.statusText);
      throw createAttemptError(errText.slice(0, 180) || res.statusText, res.status);
    }

    const data = (await res.json()) as {
      text?: string;
      segments?: Array<{ start?: number; end?: number; text?: string }>;
    };
    const text = (data.text || '').trim();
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

  if (entry.provider === 'deepgram') {
    const params = new URLSearchParams({
      model: entry.model || 'nova-2',
      smart_format: 'true',
      diarize: 'true',
      utterances: 'true',
    });
    if (language && language !== 'auto') params.set('language', language);

    const res = await fetchWithTimeout(
      `https://api.deepgram.com/v1/listen?${params.toString()}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Token ${entry.apiKey}`,
          'Content-Type': cleanMime,
        },
        body: Uint8Array.from(audioBuffer),
      }
    );

    if (!res.ok) {
      const errText = await res.text().catch(() => res.statusText);
      throw createAttemptError(errText.slice(0, 180) || res.statusText, res.status);
    }

    const data = (await res.json()) as {
      results?: {
        channels?: Array<{ alternatives?: Array<{ transcript?: string }> }>;
        utterances?: Array<{ start?: number; end?: number; transcript?: string; speaker?: number }>;
      };
    };
    const text = (data.results?.channels?.[0]?.alternatives?.[0]?.transcript || '').trim();
    const segments: TranscriptSegment[] = Array.isArray(data.results?.utterances)
      ? data.results.utterances.map((u) => ({
          startSec: Number(u.start ?? 0),
          endSec: Number(u.end ?? 0),
          text: (u.transcript || '').trim(),
          speaker: typeof u.speaker === 'number' ? `Speaker ${u.speaker + 1}` : undefined,
        }))
      : text
        ? [{ startSec: 0, endSec: 0, text }]
        : [];
    return { text, segments };
  }

  if (entry.provider === 'cloudflare-ai') {
    if (!entry.accountId) {
      throw createAttemptError('Cloudflare Account ID is required for Workers AI.', 400);
    }
    const model = entry.model || '@cf/openai/whisper';
    const res = await fetchWithTimeout(
      `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(entry.accountId)}/ai/run/${model}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${entry.apiKey}`,
          'Content-Type': 'application/octet-stream',
        },
        body: Uint8Array.from(audioBuffer),
      }
    );
    if (!res.ok) {
      const errText = await res.text().catch(() => res.statusText);
      throw createAttemptError(errText.slice(0, 180) || res.statusText, res.status);
    }
    const data = (await res.json()) as { result?: { text?: string } };
    const text = (data.result?.text || '').trim();
    return { text, segments: text ? [{ startSec: 0, endSec: 0, text }] : [] };
  }

  if (entry.provider === 'assemblyai') {
    const uploadRes = await fetchWithTimeout('https://api.assemblyai.com/v2/upload', {
      method: 'POST',
      headers: {
        authorization: entry.apiKey,
        'content-type': 'application/octet-stream',
      },
      body: Uint8Array.from(audioBuffer),
    });
    if (!uploadRes.ok) {
      throw createAttemptError(`AssemblyAI upload error (${uploadRes.status})`, uploadRes.status);
    }
    const { upload_url } = (await uploadRes.json()) as { upload_url: string };

    const createRes = await fetchWithTimeout('https://api.assemblyai.com/v2/transcript', {
      method: 'POST',
      headers: {
        authorization: entry.apiKey,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        audio_url: upload_url,
        speaker_labels: true,
        ...(language && language !== 'auto' ? { language_code: language } : { language_detection: true }),
      }),
    });
    if (!createRes.ok) {
      throw createAttemptError(`AssemblyAI job error (${createRes.status})`, createRes.status);
    }
    const { id } = (await createRes.json()) as { id: string };

    for (let attempt = 0; attempt < 25; attempt++) {
      await new Promise((r) => setTimeout(r, 1500));
      const pollRes = await fetchWithTimeout(`https://api.assemblyai.com/v2/transcript/${id}`, {
        headers: { authorization: entry.apiKey },
      });
      if (!pollRes.ok) throw createAttemptError(`AssemblyAI poll error (${pollRes.status})`, pollRes.status);
      const pollData = (await pollRes.json()) as {
        status: string;
        text?: string;
        error?: string;
        utterances?: Array<{ start: number; end: number; text: string; speaker?: string }>;
      };
      if (pollData.status === 'completed') {
        const text = (pollData.text || '').trim();
        const segments: TranscriptSegment[] = Array.isArray(pollData.utterances)
          ? pollData.utterances.map((u) => ({
              startSec: u.start / 1000,
              endSec: u.end / 1000,
              text: u.text,
              speaker: u.speaker ? `Speaker ${u.speaker}` : undefined,
            }))
          : text
            ? [{ startSec: 0, endSec: 0, text }]
            : [];
        return { text, segments };
      }
      if (pollData.status === 'error') {
        throw createAttemptError(pollData.error || 'AssemblyAI transcription failed', 502);
      }
    }
    throw createAttemptError('AssemblyAI transcription timed out', 504);
  }

  throw createAttemptError(`Unsupported STT provider: ${entry.provider}`, 400);
}

export async function runTextAIWithKey(
  entry: StoredKeyEntry,
  instruction: string,
  transcriptText: string
): Promise<string> {
  if (entry.provider === 'gemini-builtin' || entry.provider === 'gemini-api') {
    const ai = entry.provider === 'gemini-api'
      ? new GoogleGenAI({ apiKey: entry.apiKey })
      : createServerGeminiClient();
    const model = entry.model || process.env.GEMINI_LLM_MODEL?.trim() || 'gemini-2.5-flash';
    const response = await ai.models.generateContent({
      model,
      contents: `${instruction}\n\nTranscript:\n${transcriptText}`,
      config: {
        systemInstruction:
          'You are a concise, accurate workplace assistant inside NTK Reorder Suite. Output clean, plain-language formatted text without unnecessary preamble.',
      },
    });
    const text = (response.text ?? '').trim();
    if (!text) throw createAttemptError('Gemini returned an empty response.', 502);
    return text;
  }

  if (entry.provider === 'cloudflare-ai') {
    if (!entry.accountId) {
      throw createAttemptError('Cloudflare Account ID is required.', 400);
    }
    const model = entry.model || '@cf/meta/llama-3.1-8b-instruct';
    const res = await fetchWithTimeout(
      `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(entry.accountId)}/ai/run/${model}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${entry.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messages: [
            { role: 'system', content: 'You are a concise workplace assistant.' },
            { role: 'user', content: `${instruction}\n\nTranscript:\n${transcriptText}` },
          ],
        }),
      }
    );
    if (!res.ok) {
      const errText = await res.text().catch(() => res.statusText);
      throw createAttemptError(errText.slice(0, 180) || res.statusText, res.status);
    }
    const data = (await res.json()) as { result?: { response?: string } };
    return (data.result?.response || '').trim();
  }

  // OpenAI-compatible chat completions (Groq, Cerebras, OpenRouter, Mistral, Custom)
  let endpoint = 'https://api.groq.com/openai/v1/chat/completions';
  let defaultModel = 'llama-3.3-70b-versatile';
  const extraHeaders: Record<string, string> = {};

  if (entry.provider === 'cerebras') {
    endpoint = 'https://api.cerebras.ai/v1/chat/completions';
    defaultModel = 'llama3.1-8b';
  } else if (entry.provider === 'openrouter') {
    endpoint = 'https://openrouter.ai/api/v1/chat/completions';
    defaultModel = 'meta-llama/llama-3.3-70b-instruct:free';
    extraHeaders['HTTP-Referer'] = process.env.APP_URL || 'https://ntk-reorder-suite.local';
    extraHeaders['X-Title'] = 'NTK Reorder Suite';
  } else if (entry.provider === 'mistral') {
    endpoint = 'https://api.mistral.ai/v1/chat/completions';
    defaultModel = 'mistral-small-latest';
  } else if (entry.provider === 'custom-openai') {
    const checked = await assertPublicHttpsEndpoint(entry.baseUrl || '');
    if (!checked.valid || !checked.normalized) {
      throw createAttemptError(checked.reason || 'Invalid custom URL', 400);
    }
    endpoint = checked.normalized.endsWith('/chat/completions')
      ? checked.normalized
      : `${checked.normalized}/chat/completions`;
    defaultModel = 'gpt-4o-mini';
  }

  const res = await fetchWithTimeout(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${entry.apiKey}`,
      'Content-Type': 'application/json',
      ...extraHeaders,
    },
    body: JSON.stringify({
      model: entry.model || defaultModel,
      messages: [
        { role: 'system', content: 'You are a concise, accurate workplace assistant.' },
        { role: 'user', content: `${instruction}\n\nTranscript:\n${transcriptText}` },
      ],
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => res.statusText);
    throw createAttemptError(errText.slice(0, 180) || res.statusText, res.status);
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const out = (data.choices?.[0]?.message?.content || '').trim();
  if (!out) throw createAttemptError('Provider returned an empty message.', 502);
  return out;
}

export async function testProviderKey(
  entry: StoredKeyEntry
): Promise<{ ok: boolean; latencyMs: number; detail: string }> {
  const start = Date.now();
  try {
    if (entry.provider === 'gemini-builtin') {
      const ai = createServerGeminiClient();
      const model = entry.model || process.env.GEMINI_LLM_MODEL?.trim() || 'gemini-2.5-flash';
      await ai.models.generateContent({
        model,
        contents: 'Reply with OK.',
      });
      return { ok: true, latencyMs: Date.now() - start, detail: 'Built-in Gemini server ready' };
    }

    if (entry.provider === 'groq') {
      const res = await fetchWithTimeout('https://api.groq.com/openai/v1/models', {
        headers: { Authorization: `Bearer ${entry.apiKey}` },
      }, 10_000);
      if (!res.ok) throw createAttemptError(`Groq returned HTTP ${res.status}`, res.status);
      return { ok: true, latencyMs: Date.now() - start, detail: 'Groq key verified' };
    }

    if (entry.provider === 'cerebras') {
      const res = await fetchWithTimeout('https://api.cerebras.ai/v1/models', {
        headers: { Authorization: `Bearer ${entry.apiKey}` },
      }, 10_000);
      if (!res.ok) throw createAttemptError(`Cerebras returned HTTP ${res.status}`, res.status);
      return { ok: true, latencyMs: Date.now() - start, detail: 'Cerebras key verified' };
    }

    if (entry.provider === 'openrouter') {
      const res = await fetchWithTimeout('https://openrouter.ai/api/v1/auth/key', {
        headers: { Authorization: `Bearer ${entry.apiKey}` },
      }, 10_000);
      if (!res.ok) throw createAttemptError(`OpenRouter returned HTTP ${res.status}`, res.status);
      return { ok: true, latencyMs: Date.now() - start, detail: 'OpenRouter key verified' };
    }

    if (entry.provider === 'deepgram') {
      const res = await fetchWithTimeout('https://api.deepgram.com/v1/projects', {
        headers: { Authorization: `Token ${entry.apiKey}` },
      }, 10_000);
      if (!res.ok) throw createAttemptError(`Deepgram returned HTTP ${res.status}`, res.status);
      return { ok: true, latencyMs: Date.now() - start, detail: 'Deepgram key verified' };
    }

    if (entry.provider === 'assemblyai') {
      const res = await fetchWithTimeout('https://api.assemblyai.com/v2/transcript?limit=1', {
        headers: { authorization: entry.apiKey },
      }, 10_000);
      if (!res.ok) throw createAttemptError(`AssemblyAI returned HTTP ${res.status}`, res.status);
      return { ok: true, latencyMs: Date.now() - start, detail: 'AssemblyAI key verified' };
    }

    if (entry.provider === 'mistral') {
      const res = await fetchWithTimeout('https://api.mistral.ai/v1/models', {
        headers: { Authorization: `Bearer ${entry.apiKey}` },
      }, 10_000);
      if (!res.ok) throw createAttemptError(`Mistral returned HTTP ${res.status}`, res.status);
      return { ok: true, latencyMs: Date.now() - start, detail: 'Mistral key verified' };
    }

    if (entry.provider === 'cloudflare-ai') {
      if (!entry.accountId) throw createAttemptError('Account ID required', 400);
      const res = await fetchWithTimeout(
        `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(entry.accountId)}/ai/models/search?per_page=1`,
        { headers: { Authorization: `Bearer ${entry.apiKey}` } },
        10_000
      );
      if (!res.ok) throw createAttemptError(`Cloudflare returned HTTP ${res.status}`, res.status);
      return { ok: true, latencyMs: Date.now() - start, detail: 'Cloudflare Workers AI verified' };
    }

    if (entry.provider === 'huggingface-demucs' || entry.provider === 'custom-stem-api' || entry.provider === 'custom-openai') {
      const checked = await assertPublicHttpsEndpoint(entry.baseUrl || '');
      if (!checked.valid || !checked.normalized) {
        throw createAttemptError(checked.reason || 'Invalid HTTPS URL', 400);
      }
      const res = await fetchWithTimeout(checked.normalized, {
        method: 'GET',
        headers: entry.apiKey ? { Authorization: `Bearer ${entry.apiKey}` } : {},
      }, 10_000);
      return {
        ok: res.status < 500,
        latencyMs: Date.now() - start,
        detail: `Endpoint reachable (HTTP ${res.status})`,
      };
    }

    return { ok: false, latencyMs: Date.now() - start, detail: 'Unknown provider' };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      detail: err instanceof Error ? err.message : 'Connection failed',
    };
  }
}
