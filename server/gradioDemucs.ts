import { assertPublicHttpsEndpoint, validateExternalHttpsUrl } from './keyRotator';

export interface StemTrackUrls {
  vocalsUrl: string;
  drumsUrl: string;
  bassUrl: string;
  otherUrl: string;
  pianoUrl?: string;
  guitarUrl?: string;
  stemCount: 4 | 6;
}

export interface GradioDemucsResult {
  stems: StemTrackUrls;
  spaceBaseUrl: string;
  apiEndpointUsed: string;
}

export const DEFAULT_PUBLIC_DEMUCS_SPACES = [
  {
    label: 'Facebook Demucs (HF Space)',
    url: 'https://abidlabs-music-separation.hf.space',
    description: 'Free public Hugging Face Gradio Space running Demucs stem separation.',
  },
  {
    label: 'HTDemucs 6-Stem / 4-Stem (HF Space)',
    url: 'https://akhaliq-demucs.hf.space',
    description: 'Community Hugging Face Gradio Demucs Space (supports Piano & Guitar stems when htdemucs_6s is active).',
  },
];

/**
 * Validates and normalizes a user-supplied Hugging Face Gradio Space URL
 * into its base origin URL (e.g. https://user-demucs.hf.space).
 */
export function normalizeGradioSpaceBaseUrl(rawUrl: string): {
  valid: boolean;
  baseUrl?: string;
  reason?: string;
} {
  const checked = validateExternalHttpsUrl(rawUrl);
  if (!checked.valid || !checked.normalized) {
    return { valid: false, reason: checked.reason || 'Valid HTTPS Hugging Face Space URL is required.' };
  }

  try {
    const parsed = new URL(checked.normalized);
    // Strip Gradio API suffixes if user pasted a full predict endpoint
    const strippedPath = parsed.pathname
      .replace(/\/gradio_api\/.*$/i, '')
      .replace(/\/api\/predict\/?$/i, '')
      .replace(/\/run\/predict\/?$/i, '')
      .replace(/\/+$/, '');
    return {
      valid: true,
      baseUrl: `${parsed.origin}${strippedPath}`,
    };
  } catch {
    return { valid: false, reason: 'Invalid Space URL format.' };
  }
}

/**
 * Checks whether a remote stem audio URL is permitted to be proxied by /api/stems/proxy.
 * Allows *.hf.space, *.huggingface.co, or any origin explicitly configured in the stems pool.
 */
export function isAllowedStemProxyUrl(
  rawUrl: string,
  configuredStemBaseUrls: string[] = []
): { valid: boolean; normalized?: string; reason?: string } {
  const checked = validateExternalHttpsUrl(rawUrl);
  if (!checked.valid || !checked.normalized) {
    return { valid: false, reason: checked.reason };
  }

  try {
    const target = new URL(checked.normalized);
    const host = target.hostname.toLowerCase();
    if (host.endsWith('.hf.space') || host.endsWith('.huggingface.co')) {
      return { valid: true, normalized: checked.normalized };
    }

    for (const allowed of configuredStemBaseUrls) {
      const norm = normalizeGradioSpaceBaseUrl(allowed);
      if (norm.valid && norm.baseUrl) {
        const allowedHost = new URL(norm.baseUrl).hostname.toLowerCase();
        if (allowedHost === host) {
          return { valid: true, normalized: checked.normalized };
        }
      }
    }

    return {
      valid: false,
      reason: 'Proxy only permits Hugging Face Space URLs or configured Stem API hosts.',
    };
  } catch {
    return { valid: false, reason: 'Invalid stem URL.' };
  }
}

/**
 * Resolves a Gradio file entry (string URL, relative path, or Gradio FileData object)
 * into an absolute HTTPS URL against the Space base URL.
 */
function resolveGradioFileRef(item: unknown, spaceBaseUrl: string): string | null {
  if (!item) return null;
  if (typeof item === 'string') {
    const trimmed = item.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith('https://')) return trimmed;
    if (trimmed.startsWith('/')) return `${spaceBaseUrl}${trimmed}`;
    return `${spaceBaseUrl}/gradio_api/file=${encodeURIComponent(trimmed)}`;
  }

  if (typeof item === 'object') {
    const obj = item as Record<string, unknown>;
    if (typeof obj.url === 'string' && obj.url.trim()) {
      return resolveGradioFileRef(obj.url, spaceBaseUrl);
    }
    if (typeof obj.path === 'string' && obj.path.trim()) {
      const p = obj.path.trim();
      if (p.startsWith('https://')) return p;
      return `${spaceBaseUrl}/gradio_api/file=${p}`;
    }
    if (typeof obj.name === 'string' && obj.name.trim()) {
      const n = obj.name.trim();
      if (n.startsWith('https://')) return n;
      return `${spaceBaseUrl}/file=${n}`;
    }
  }

  return null;
}

/**
 * Parses Server-Sent Events (SSE) output returned by Gradio 4/5 `/gradio_api/call/<fn>/<event_id>`.
 */
export function parseGradioSseOutput(sseText: string): {
  status: 'complete' | 'error' | 'unknown';
  data?: unknown;
  errorMessage?: string;
} {
  const lines = sseText.split(/\r?\n/);
  let currentEvent = '';
  let lastCompleteData: unknown = undefined;
  let lastError: string | undefined = undefined;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('event:')) {
      currentEvent = line.slice(6).trim().toLowerCase();
    } else if (line.startsWith('data:')) {
      const payloadStr = line.slice(5).trim();
      if (currentEvent === 'complete') {
        try {
          lastCompleteData = JSON.parse(payloadStr);
        } catch {
          lastCompleteData = payloadStr;
        }
      } else if (currentEvent === 'error') {
        lastError = payloadStr || 'Gradio Space reported an execution error.';
      }
    }
  }

  if (lastCompleteData !== undefined) {
    return { status: 'complete', data: lastCompleteData };
  }
  if (lastError !== undefined) {
    return { status: 'error', errorMessage: lastError };
  }
  return { status: 'unknown' };
}

/**
 * Extracts 4 stem URLs (Vocals, Drums, Bass, Other) from common Demucs Gradio responses:
 * - Object with named keys: { vocals, drums, bass, other }
 * - Array of 4 file outputs ordered by filename match (vocals/drums/bass/other) or standard Demucs order
 * - Nested `{ data: [...] }` Gradio v3 response
 */
export function extractFourStemsFromGradioPayload(
  payload: unknown,
  spaceBaseUrl: string
): StemTrackUrls | null {
  if (!payload) return null;

  // Unwrap `{ data: ... }` envelope if present
  let candidate: unknown = payload;
  if (typeof candidate === 'object' && !Array.isArray(candidate)) {
    const rec = candidate as Record<string, unknown>;
    if ('data' in rec && rec.data !== undefined) {
      candidate = rec.data;
    }
  }

  // Case 1: Named object { vocals, drums, bass, piano?, guitar?, other }
  if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
    const rec = candidate as Record<string, unknown>;
    const vocalsUrl = resolveGradioFileRef(rec.vocals ?? rec.vocal ?? rec.voice, spaceBaseUrl);
    const drumsUrl = resolveGradioFileRef(rec.drums ?? rec.drum, spaceBaseUrl);
    const bassUrl = resolveGradioFileRef(rec.bass, spaceBaseUrl);
    const otherUrl = resolveGradioFileRef(rec.other ?? rec.accompaniment ?? rec.instrumental, spaceBaseUrl);
    const pianoUrl = resolveGradioFileRef(rec.piano ?? rec.keyboard ?? rec.keys, spaceBaseUrl) ?? undefined;
    const guitarUrl = resolveGradioFileRef(rec.guitar, spaceBaseUrl) ?? undefined;
    if (vocalsUrl && drumsUrl && bassUrl && otherUrl) {
      return {
        vocalsUrl,
        drumsUrl,
        bassUrl,
        otherUrl,
        ...(pianoUrl ? { pianoUrl } : {}),
        ...(guitarUrl ? { guitarUrl } : {}),
        stemCount: pianoUrl || guitarUrl ? 6 : 4,
      };
    }
  }

  // Case 2: Array of outputs (Gradio tuple output for 4 or 6 gr.Audio components)
  if (Array.isArray(candidate)) {
    // Flatten single nested array if Space returned [[f1, f2, f3, f4, ...]]
    const items =
      candidate.length === 1 && Array.isArray(candidate[0]) ? (candidate[0] as unknown[]) : candidate;

    const resolved = items
      .map((item) => resolveGradioFileRef(item, spaceBaseUrl))
      .filter((u): u is string => Boolean(u));

    if (resolved.length >= 4) {
      const findByKeyword = (kw: RegExp) => resolved.find((u) => kw.test(u.toLowerCase()));
      const vocals = findByKeyword(/vocal|voice/);
      const drums = findByKeyword(/drum|perc/);
      const bass = findByKeyword(/bass/);
      const piano = findByKeyword(/piano|key|organ|synth/);
      const guitar = findByKeyword(/guitar/);
      const other = findByKeyword(/other|inst|accomp|melody/);

      if (vocals && drums && bass && other) {
        return {
          vocalsUrl: vocals,
          drumsUrl: drums,
          bassUrl: bass,
          otherUrl: other,
          ...(piano ? { pianoUrl: piano } : {}),
          ...(guitar ? { guitarUrl: guitar } : {}),
          stemCount: piano || guitar ? 6 : 4,
        };
      }

      if (resolved.length >= 6) {
        // Standard htdemucs_6s order: [vocals, drums, bass, guitar, piano, other]
        return {
          vocalsUrl: resolved[0],
          drumsUrl: resolved[1],
          bassUrl: resolved[2],
          guitarUrl: resolved[3],
          pianoUrl: resolved[4],
          otherUrl: resolved[5],
          stemCount: 6,
        };
      }

      // Standard 4-stem Demucs output order: [vocals, drums, bass, other]
      return {
        vocalsUrl: resolved[0],
        drumsUrl: resolved[1],
        bassUrl: resolved[2],
        otherUrl: resolved[3],
        stemCount: 4,
      };
    }
  }

  return null;
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs = 90_000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, redirect: 'error', signal: controller.signal });
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    const e = new Error(isAbort ? 'Hugging Face Gradio Space timed out.' : String(err)) as Error & {
      statusCode?: number;
    };
    e.statusCode = 504;
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Connects to a live Hugging Face Gradio Demucs Space (Gradio v4/v5 `/gradio_api` or legacy `/api/predict`)
 * and returns 4 or 6 separated stem URLs (Vocals, Drums, Bass, Piano, Guitar, Other).
 */
export async function runGradioDemucsSeparation(
  rawSpaceUrl: string,
  audioBuffer: Buffer,
  mimeType: string,
  filename: string,
  hfToken?: string
): Promise<GradioDemucsResult> {
  const normalized = normalizeGradioSpaceBaseUrl(rawSpaceUrl);
  if (!normalized.valid || !normalized.baseUrl) {
    const err = new Error(normalized.reason || 'Invalid Hugging Face Space URL') as Error & {
      statusCode?: number;
    };
    err.statusCode = 400;
    throw err;
  }

  const dnsChecked = await assertPublicHttpsEndpoint(normalized.baseUrl);
  if (!dnsChecked.valid) {
    const err = new Error(dnsChecked.reason || 'Disallowed Space endpoint') as Error & {
      statusCode?: number;
    };
    err.statusCode = 400;
    throw err;
  }

  const baseUrl = normalized.baseUrl;
  const authHeaders: Record<string, string> = hfToken?.trim()
    ? { Authorization: `Bearer ${hfToken.trim()}` }
    : {};

  // Step 1: Discover Gradio endpoint name via /gradio_api/info (best-effort)
  const candidateEndpoints: string[] = [];
  try {
    const infoRes = await fetchWithTimeout(`${baseUrl}/gradio_api/info`, {
      method: 'GET',
      headers: authHeaders,
    }, 10_000);
    if (infoRes.ok) {
      const info = (await infoRes.json()) as { named_endpoints?: Record<string, unknown> };
      if (info.named_endpoints) {
        for (const ep of Object.keys(info.named_endpoints)) {
          candidateEndpoints.push(ep.replace(/^\/+/, ''));
        }
      }
    }
  } catch {
    // Fallback to common Demucs endpoint names below
  }

  for (const fallbackEp of ['predict', 'separate', 'demucs', 'inference']) {
    if (!candidateEndpoints.includes(fallbackEp)) {
      candidateEndpoints.push(fallbackEp);
    }
  }

  // Step 2: Upload audio file to Gradio Space (`/gradio_api/upload` -> fallback `/upload`)
  let uploadedPath: string | null = null;
  for (const uploadRoute of ['/gradio_api/upload', '/upload']) {
    const form = new FormData();
    form.append(
      'files',
      new Blob([Uint8Array.from(audioBuffer)], { type: mimeType || 'audio/wav' }),
      filename || 'recording.wav'
    );
    const upRes = await fetchWithTimeout(
      `${baseUrl}${uploadRoute}`,
      {
        method: 'POST',
        headers: authHeaders,
        body: form,
      },
      30_000
    );
    if (upRes.ok) {
      const upJson = (await upRes.json()) as unknown;
      if (Array.isArray(upJson) && typeof upJson[0] === 'string') {
        uploadedPath = upJson[0];
        break;
      }
    } else if (upRes.status === 401 || upRes.status === 403 || upRes.status === 429) {
      const err = new Error(`Hugging Face Space returned HTTP ${upRes.status}`) as Error & {
        statusCode?: number;
      };
      err.statusCode = upRes.status;
      throw err;
    }
  }

  // Step 3: Call Gradio v4/v5 Queue API (`/gradio_api/call/<endpoint>`)
  if (uploadedPath) {
    const filePayload = {
      path: uploadedPath,
      orig_name: filename || 'recording.wav',
      mime_type: mimeType || 'audio/wav',
      meta: { _type: 'gradio.FileData' },
    };

    for (const ep of candidateEndpoints.slice(0, 3)) {
      const callRes = await fetchWithTimeout(
        `${baseUrl}/gradio_api/call/${encodeURIComponent(ep)}`,
        {
          method: 'POST',
          headers: {
            ...authHeaders,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ data: [filePayload] }),
        },
        30_000
      );

      if (!callRes.ok) {
        if (callRes.status === 429 || callRes.status === 503) {
          const err = new Error(`Gradio Space busy (HTTP ${callRes.status})`) as Error & {
            statusCode?: number;
          };
          err.statusCode = callRes.status;
          throw err;
        }
        continue;
      }

      const callData = (await callRes.json()) as { event_id?: string };
      if (!callData.event_id) continue;

      const sseRes = await fetchWithTimeout(
        `${baseUrl}/gradio_api/call/${encodeURIComponent(ep)}/${encodeURIComponent(callData.event_id)}`,
        {
          method: 'GET',
          headers: {
            ...authHeaders,
            Accept: 'text/event-stream',
          },
        },
        90_000
      );

      if (!sseRes.ok) continue;
      const sseText = await sseRes.text();
      const parsed = parseGradioSseOutput(sseText);
      if (parsed.status === 'complete') {
        const stems = extractFourStemsFromGradioPayload(parsed.data, baseUrl);
        if (stems) {
          return {
            stems,
            spaceBaseUrl: baseUrl,
            apiEndpointUsed: `/gradio_api/call/${ep}`,
          };
        }
      } else if (parsed.status === 'error') {
        const err = new Error(parsed.errorMessage || 'Gradio Demucs job failed') as Error & {
          statusCode?: number;
        };
        err.statusCode = 502;
        throw err;
      }
    }
  }

  // Step 4: Fallback for legacy Gradio v3 `/api/predict` or direct custom stem REST endpoints
  const directForm = new FormData();
  directForm.append(
    'file',
    new Blob([Uint8Array.from(audioBuffer)], { type: mimeType || 'audio/wav' }),
    filename || 'recording.wav'
  );
  const directUrl = rawSpaceUrl.trim().replace(/\/+$/, '');
  const fallbackRes = await fetchWithTimeout(
    directUrl,
    {
      method: 'POST',
      headers: authHeaders,
      body: directForm,
    },
    45_000
  );

  if (!fallbackRes.ok) {
    const err = new Error(`Stem Space returned HTTP ${fallbackRes.status}`) as Error & {
      statusCode?: number;
    };
    err.statusCode = fallbackRes.status;
    throw err;
  }

  const fallbackJson = (await fallbackRes.json().catch(() => null)) as unknown;
  const stems = extractFourStemsFromGradioPayload(fallbackJson, baseUrl);
  if (!stems) {
    const err = new Error(
      'The Space responded, but did not return 4 Demucs audio stems (Vocals, Drums, Bass, Other).'
    ) as Error & { statusCode?: number };
    err.statusCode = 502;
    throw err;
  }

  return {
    stems,
    spaceBaseUrl: baseUrl,
    apiEndpointUsed: directUrl,
  };
}
