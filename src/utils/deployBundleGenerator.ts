import type { PublicAppConfig } from '../types';

export function generateCloudflareWorkerCode(config: PublicAppConfig): string {
  const safeName = config.policies.appName.replace(/[^a-zA-Z0-9 _-]/g, '');
  return `/**
 * ${safeName} — Optional Cloudflare Worker Multi-Key Auto-Rotation Proxy
 * Deploy for $0 on Cloudflare Workers Free (100,000 req/day, 100 MB body limit).
 * Note: Core audio recording, 8-channel stem mixing, 7-band EQ, trimming, and rule-based notes
 * run 100% offline in the PWA; this worker is only needed if you turn on Optional Online AI Mode.
 *
 * Setup:
 * 1. Create a KV namespace named NTK_CONFIG and bind it in wrangler.toml
 * 2. Add provider keys as Cloudflare Worker Secrets (e.g. GROQ_KEYS="gsk_1,gsk_2", DEEPGRAM_KEYS="dg_1")
 * 3. Set ALLOWED_ORIGIN variable in wrangler.toml to your production app URL (avoid '*' in public deployments)
 * 4. Deploy with: npx wrangler deploy
 */

const ROTATION_STRATEGY = ${JSON.stringify(config.policies.rotationStrategy)};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const allowedOrigin = env.ALLOWED_ORIGIN || '';
    const cors = {
      ...(allowedOrigin ? { 'Access-Control-Allow-Origin': allowedOrigin } : {}),
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'X-Content-Type-Options': 'nosniff',
    };

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }

    if (url.pathname === '/api/health') {
      return Response.json({ ok: true, app: ${JSON.stringify(safeName)}, strategy: ROTATION_STRATEGY }, { headers: cors });
    }

    if (url.pathname === '/api/ai-action' && request.method === 'POST') {
      const body = await request.json().catch(() => ({}));
      const transcript = typeof body.transcript === 'string' ? body.transcript.slice(0, 60000) : '';
      const instruction = typeof body.instruction === 'string' ? body.instruction : '';
      if (!transcript || !instruction) {
        return Response.json({ error: 'transcript and instruction are required' }, { status: 400, headers: cors });
      }
      const groqKeys = (env.GROQ_KEYS || '').split(',').map((k) => k.trim()).filter(Boolean);
      const cerebrasKeys = (env.CEREBRAS_KEYS || '').split(',').map((k) => k.trim()).filter(Boolean);
      const llmCandidates = [
        ...groqKeys.map((k, i) => ({
          url: 'https://api.groq.com/openai/v1/chat/completions',
          model: 'llama-3.3-70b-versatile',
          key: k,
          label: 'Groq #' + (i + 1),
        })),
        ...cerebrasKeys.map((k, i) => ({
          url: 'https://api.cerebras.ai/v1/chat/completions',
          model: 'llama3.1-8b',
          key: k,
          label: 'Cerebras #' + (i + 1),
        })),
      ];
      for (const c of llmCandidates) {
        try {
          const res = await fetch(c.url, {
            method: 'POST',
            headers: { Authorization: 'Bearer ' + c.key, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              model: c.model,
              messages: [
                { role: 'system', content: 'You are a concise workplace assistant.' },
                { role: 'user', content: instruction + '\\n\\nTranscript:\\n' + transcript },
              ],
            }),
          });
          if (!res.ok) continue;
          const data = await res.json();
          const output = data?.choices?.[0]?.message?.content?.trim();
          if (output) return Response.json({ output, providerUsed: c.label }, { headers: cors });
        } catch {}
      }
      return Response.json({ error: 'All LLM provider keys failed' }, { status: 502, headers: cors });
    }

    if (url.pathname === '/api/transcribe' && request.method === 'POST') {
      const formData = await request.formData();
      const file = formData.get('audio');
      if (!file) return Response.json({ error: 'Missing audio file' }, { status: 400, headers: cors });

      const groqKeys = (env.GROQ_KEYS || '').split(',').map((k) => k.trim()).filter(Boolean);
      const deepgramKeys = (env.DEEPGRAM_KEYS || '').split(',').map((k) => k.trim()).filter(Boolean);
      const candidates = [
        ...groqKeys.map((k, i) => ({ provider: 'groq', key: k, label: 'Groq #' + (i + 1) })),
        ...deepgramKeys.map((k, i) => ({ provider: 'deepgram', key: k, label: 'Deepgram #' + (i + 1) })),
      ];

      if (ROTATION_STRATEGY === 'round-robin' && candidates.length > 1) {
        const idx = Math.floor(Date.now() / 1000) % candidates.length;
        candidates.push(...candidates.splice(0, idx));
      }

      const errors = [];
      for (const c of candidates) {
        try {
          if (c.provider === 'groq') {
            const upstream = new FormData();
            upstream.append('file', file, 'audio.webm');
            upstream.append('model', 'whisper-large-v3-turbo');
            const res = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
              method: 'POST',
              headers: { Authorization: 'Bearer ' + c.key },
              body: upstream,
            });
            if (!res.ok) throw new Error('HTTP ' + res.status);
            const data = await res.json();
            return Response.json({ text: data.text || '', providerUsed: c.label }, { headers: cors });
          }
          if (c.provider === 'deepgram') {
            const buf = await file.arrayBuffer();
            const res = await fetch('https://api.deepgram.com/v1/listen?model=nova-2&smart_format=true&diarize=true', {
              method: 'POST',
              headers: { Authorization: 'Token ' + c.key, 'Content-Type': file.type || 'audio/webm' },
              body: buf,
            });
            if (!res.ok) throw new Error('HTTP ' + res.status);
            const data = await res.json();
            const text = data?.results?.channels?.[0]?.alternatives?.[0]?.transcript || '';
            return Response.json({ text, providerUsed: c.label }, { headers: cors });
          }
        } catch (err) {
          errors.push(c.label + ': ' + err.message);
        }
      }
      return Response.json({ error: 'All configured keys failed', details: errors }, { status: 502, headers: cors });
    }

    return Response.json({ error: 'Not found' }, { status: 404, headers: cors });
  },
};
`;
}

export function generateWranglerToml(appName: string): string {
  const slug = appName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'ntk-reorder-suite';
  return `name = "${slug}-proxy"
main = "worker.js"
compatibility_date = "2026-01-01"

# Optional KV namespace for synced Manager Console settings across office devices
# [[kv_namespaces]]
# binding = "NTK_CONFIG"
# id = "YOUR_KV_NAMESPACE_ID"

# Add your free provider keys securely with Wrangler secrets (never commit keys):
# npx wrangler secret put GROQ_KEYS
# npx wrangler secret put DEEPGRAM_KEYS
# npx wrangler secret put CEREBRAS_KEYS
`;
}

export function generateCapacitorConfig(appName: string): string {
  return JSON.stringify(
    {
      appId: 'com.ntk.reordersuite',
      appName,
      webDir: 'dist',
      server: {
        androidScheme: 'https',
      },
      plugins: {
        SplashScreen: {
          launchShowDuration: 1200,
          backgroundColor: '#0F172A',
        },
      },
    },
    null,
    2
  );
}
