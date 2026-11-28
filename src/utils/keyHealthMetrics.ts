import type { MaskedKeyEntry, PoolType, ProviderId, ProviderQuotaSummary } from '../types';

export const PROVIDER_DISPLAY_NAMES: Record<ProviderId, string> = {
  'gemini-builtin': 'Gemini Built-In',
  'gemini-api': 'Google Gemini Free',
  groq: 'Groq Free Tier',
  openrouter: 'OpenRouter (:free)',
  'cloudflare-ai': 'Cloudflare Workers AI',
  mistral: 'Mistral AI Free',
  cerebras: 'Cerebras',
  assemblyai: 'AssemblyAI',
  deepgram: 'Deepgram',
  'local-whisper': 'Local Whisper',
  'local-ollama': 'Local Ollama',
  'local-openai': 'LocalAI / LM Studio',
  'custom-openai': 'Custom OpenAI Endpoint',
  'huggingface-demucs': 'Hugging Face Demucs',
  'custom-stem-api': 'Custom Stem API',
};

export function getDefaultDailyQuotaLimit(provider: ProviderId): number {
  switch (provider) {
    case 'gemini-builtin':
      return 250;
    case 'groq':
      return 14400;
    case 'cloudflare-ai':
      return 1000;
    case 'cerebras':
      return 1000;
    case 'deepgram':
      return 500;
    case 'assemblyai':
      return 500;
    case 'mistral':
      return 500;
    case 'openrouter':
      return 200;
    case 'huggingface-demucs':
      return 100;
    case 'custom-stem-api':
      return 100;
    case 'custom-openai':
    default:
      return 500;
  }
}

export function computeKeySuccessRate(successCount: number, failureCount: number): number | null {
  const total = successCount + failureCount;
  if (total <= 0) return null;
  return Math.round((successCount / total) * 1000) / 10;
}

export function computeAverageLatency(samples: number[]): number | null {
  const valid = samples.filter((n) => Number.isFinite(n) && n > 0);
  if (valid.length === 0) return null;
  const sum = valid.reduce((acc, n) => acc + n, 0);
  return Math.round(sum / valid.length);
}

export function aggregateProviderHealth(keys: MaskedKeyEntry[]): ProviderQuotaSummary[] {
  const map = new Map<
    ProviderId,
    {
      pools: Set<PoolType>;
      keyCount: number;
      readyCount: number;
      cooldownCount: number;
      errorCount: number;
      pausedCount: number;
      totalSuccess: number;
      totalFailure: number;
      latencySamples: number[];
      dailyQuotaUsed: number;
      dailyQuotaLimit: number;
    }
  >();

  for (const key of keys) {
    let bucket = map.get(key.provider);
    if (!bucket) {
      bucket = {
        pools: new Set<PoolType>(),
        keyCount: 0,
        readyCount: 0,
        cooldownCount: 0,
        errorCount: 0,
        pausedCount: 0,
        totalSuccess: 0,
        totalFailure: 0,
        latencySamples: [],
        dailyQuotaUsed: 0,
        dailyQuotaLimit: 0,
      };
      map.set(key.provider, bucket);
    }

    bucket.pools.add(key.pool);
    bucket.keyCount += 1;
    if (key.status === 'ready') bucket.readyCount += 1;
    else if (key.status === 'cooldown') bucket.cooldownCount += 1;
    else if (key.status === 'error') bucket.errorCount += 1;
    else bucket.pausedCount += 1;

    bucket.totalSuccess += key.successCount;
    bucket.totalFailure += key.failureCount;
    if (key.avgLatencyMs && key.avgLatencyMs > 0) {
      bucket.latencySamples.push(key.avgLatencyMs);
    } else if (key.lastLatencyMs && key.lastLatencyMs > 0) {
      bucket.latencySamples.push(key.lastLatencyMs);
    }

    bucket.dailyQuotaUsed += Math.max(0, key.dailyQuotaUsed || 0);
    bucket.dailyQuotaLimit += Math.max(1, key.dailyQuotaLimit || getDefaultDailyQuotaLimit(key.provider));
  }

  return Array.from(map.entries()).map(([provider, b]) => ({
    provider,
    pools: Array.from(b.pools),
    keyCount: b.keyCount,
    readyCount: b.readyCount,
    cooldownCount: b.cooldownCount,
    errorCount: b.errorCount,
    pausedCount: b.pausedCount,
    totalSuccess: b.totalSuccess,
    totalFailure: b.totalFailure,
    avgLatencyMs: computeAverageLatency(b.latencySamples),
    dailyQuotaUsed: b.dailyQuotaUsed,
    dailyQuotaLimit: b.dailyQuotaLimit,
    quotaPercent:
      b.dailyQuotaLimit > 0
        ? Math.min(100, Math.round((b.dailyQuotaUsed / b.dailyQuotaLimit) * 1000) / 10)
        : 0,
  }));
}
