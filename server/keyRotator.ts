import dns from 'node:dns';
import net from 'node:net';
import type {
  FailoverLogEntry,
  KeyHealthStatus,
  PoolType,
  ProviderId,
  RotationStrategy,
} from '../src/types';

import { computeAverageLatency, getDefaultDailyQuotaLimit } from '../src/utils/keyHealthMetrics';

export interface StoredKeyEntry {
  id: string;
  pool: PoolType;
  provider: ProviderId;
  label: string;
  apiKey: string;
  isBuiltIn?: boolean;
  accountId?: string;
  model?: string;
  baseUrl?: string;
  enabled: boolean;
  priority: number;
  cooldownUntil: number | null;
  lastError: string | null;
  lastTestedAt: number | null;
  lastLatencyMs: number | null;
  avgLatencyMs?: number | null;
  recentLatencies?: number[];
  successCount: number;
  failureCount: number;
  dailyQuotaUsed?: number;
  dailyQuotaLimit?: number;
  dailyQuotaDate?: string;
}

export function getIsoDateFromMs(ms = Date.now()): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function normalizeKeyDailyQuota(entry: StoredKeyEntry, todayIso = getIsoDateFromMs()): void {
  if (!entry.dailyQuotaLimit || entry.dailyQuotaLimit <= 0) {
    entry.dailyQuotaLimit = getDefaultDailyQuotaLimit(entry.provider);
  }
  if (entry.dailyQuotaDate !== todayIso) {
    entry.dailyQuotaDate = todayIso;
    entry.dailyQuotaUsed = 0;
  } else if (typeof entry.dailyQuotaUsed !== 'number' || entry.dailyQuotaUsed < 0) {
    entry.dailyQuotaUsed = 0;
  }
}

export function incrementKeyDailyQuota(entry: StoredKeyEntry, todayIso = getIsoDateFromMs()): void {
  normalizeKeyDailyQuota(entry, todayIso);
  entry.dailyQuotaUsed = (entry.dailyQuotaUsed ?? 0) + 1;
}

export function recordKeyLatency(entry: StoredKeyEntry, latencyMs: number): void {
  const safeMs = Math.max(1, Math.round(latencyMs));
  entry.lastLatencyMs = safeMs;
  const list = Array.isArray(entry.recentLatencies) ? [...entry.recentLatencies, safeMs] : [safeMs];
  if (list.length > 12) {
    list.splice(0, list.length - 12);
  }
  entry.recentLatencies = list;
  entry.avgLatencyMs = computeAverageLatency(list);
}

export interface ProviderAttemptError extends Error {
  statusCode?: number;
  retryable?: boolean;
}

export interface RotationExecutionResult<T> {
  result: T;
  usedKey: StoredKeyEntry;
  attempts: number;
  latencyMs: number;
}

const PRIVATE_HOST_PATTERNS: RegExp[] = [
  /^localhost$/i,
  /^127\./,
  /^0\.0\.0\.0$/,
  /^::1$/,
  /^\[::1\]$/,
  /^10\./,
  /^192\.168\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^fc[0-9a-f]{2}:/i,
  /^fd[0-9a-f]{2}:/i,
  /^fe80:/i,
  /\.local$/i,
  /\.internal$/i,
  /^metadata\.google\.internal$/i,
];

/**
 * Checks whether an IPv4 or IPv6 address belongs to a private, loopback, link-local, CGNAT, or reserved range.
 */
export function isPrivateIpAddress(rawIp: string): boolean {
  const cleaned = rawIp.trim().replace(/^\[|\]$/g, '').split('%')[0].toLowerCase();
  const ver = net.isIP(cleaned);
  if (ver === 4) {
    const parts = cleaned.split('.').map((p) => Number(p));
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
    if (a === 169 && b === 254) return true; // Link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 192 && b === 0 && parts[2] === 2) return true;
    if (a >= 224) return true; // Multicast & reserved
    return false;
  }
  if (ver === 6) {
    if (cleaned === '::' || cleaned === '::1') return true;
    if (cleaned.startsWith('fc') || cleaned.startsWith('fd')) return true; // ULA fc00::/7
    if (/^fe[89ab][0-9a-f]:/.test(cleaned)) return true; // Link-local fe80::/10
    if (cleaned.startsWith('::ffff:')) {
      const mapped = cleaned.slice(7);
      if (net.isIP(mapped) === 4) {
        return isPrivateIpAddress(mapped);
      }
      // Hex IPv4-mapped form like ::ffff:7f00:1
      const hexParts = mapped.split(':');
      if (hexParts.length === 2) {
        const hi = parseInt(hexParts[0], 16);
        const lo = parseInt(hexParts[1], 16);
        if (Number.isFinite(hi) && Number.isFinite(lo)) {
          const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
          return isPrivateIpAddress(ipv4);
        }
      }
      return true;
    }
    return false;
  }
  return false;
}

/**
 * Validates user-supplied external API endpoint URLs to prevent SSRF.
 * Requires HTTPS and blocks loopback, private RFC1918, CGNAT, link-local, and encoded IP hosts.
 */
export function validateExternalHttpsUrl(rawUrl: string): { valid: boolean; reason?: string; normalized?: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { valid: false, reason: 'URL cannot be empty.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, reason: 'Invalid URL format.' };
  }

  if (parsed.protocol !== 'https:') {
    return { valid: false, reason: 'Only HTTPS endpoints are permitted.' };
  }

  if (parsed.username || parsed.password) {
    return { valid: false, reason: 'Embedded URL credentials are not allowed.' };
  }

  const host = parsed.hostname.toLowerCase();
  if (!host || host.includes('..')) {
    return { valid: false, reason: 'Invalid hostname.' };
  }

  // Block single-integer decimal or hex IP encodings (e.g. 2130706433, 0x7f000001) and octal octets (0177.0.0.1)
  if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) {
    return { valid: false, reason: 'Encoded numeric IP hosts are blocked.' };
  }
  if (/^(0\d+\.|\d+\.0\d+)/.test(host)) {
    return { valid: false, reason: 'Octal or ambiguous IPv4 hosts are blocked.' };
  }

  const unbracketed = host.replace(/^\[|\]$/g, '');
  if (net.isIP(unbracketed) && isPrivateIpAddress(unbracketed)) {
    return { valid: false, reason: 'Private, loopback, and link-local IP addresses are blocked.' };
  }

  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)) {
    return { valid: false, reason: 'CGNAT addresses are blocked.' };
  }

  for (const pattern of PRIVATE_HOST_PATTERNS) {
    if (pattern.test(host)) {
      return { valid: false, reason: 'Private, loopback, and link-local addresses are blocked.' };
    }
  }

  return { valid: true, normalized: parsed.toString().replace(/\/+$/, '') };
}

/**
 * Performs syntactic URL validation plus live DNS resolution check to prevent DNS-rebinding SSRF.
 */
export async function assertPublicHttpsEndpoint(
  rawUrl: string
): Promise<{ valid: boolean; normalized?: string; reason?: string }> {
  const checked = validateExternalHttpsUrl(rawUrl);
  if (!checked.valid || !checked.normalized) {
    return checked;
  }
  try {
    const parsed = new URL(checked.normalized);
    const host = parsed.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(host)) {
      if (isPrivateIpAddress(host)) {
        return { valid: false, reason: 'Private or reserved IP addresses are blocked.' };
      }
      return checked;
    }
    const resolved = await dns.promises.lookup(host, { all: true });
    if (!resolved || resolved.length === 0) {
      return { valid: false, reason: 'Hostname could not be resolved.' };
    }
    for (const addr of resolved) {
      if (isPrivateIpAddress(addr.address)) {
        return { valid: false, reason: 'Endpoint resolved to a private or internal IP address.' };
      }
    }
    return checked;
  } catch {
    return { valid: false, reason: 'Failed to resolve external HTTPS host.' };
  }
}

export function maskApiKey(rawKey: string, isBuiltIn?: boolean): string {
  if (isBuiltIn) return 'Server Environment (Auto)';
  const clean = rawKey.trim();
  if (!clean) return 'Not set';
  if (clean.length <= 8) return '••••••••';
  return `${clean.slice(0, 4)}••••${clean.slice(-4)}`;
}

export function computeKeyStatus(entry: StoredKeyEntry, now = Date.now()): KeyHealthStatus {
  if (!entry.enabled) return 'disabled';
  if (entry.cooldownUntil && entry.cooldownUntil > now) return 'cooldown';
  if (entry.lastError && entry.failureCount > 0 && entry.successCount === 0) return 'error';
  return 'ready';
}

export function computeCooldownMs(statusCode?: number): number {
  if (statusCode === 429) return 60_000; // 1 minute cooldown for rate-limit
  if (statusCode === 401 || statusCode === 403) return 600_000; // 10 minutes for invalid/exhausted auth
  return 45_000; // 45s for 5xx / timeout / network errors
}

export class KeyRotatorEngine {
  private rrCursors: Record<PoolType, number> = { stt: 0, llm: 0, stems: 0 };

  public selectCandidates(
    allKeys: StoredKeyEntry[],
    pool: PoolType,
    strategy: RotationStrategy,
    now = Date.now()
  ): StoredKeyEntry[] {
    const poolKeys = allKeys
      .filter((k) => k.pool === pool && k.enabled)
      .sort((a, b) => a.priority - b.priority);

    // Recover expired cooldowns automatically
    const healthy: StoredKeyEntry[] = [];
    for (const key of poolKeys) {
      if (key.cooldownUntil && key.cooldownUntil <= now) {
        key.cooldownUntil = null;
      }
      if (!key.cooldownUntil || key.cooldownUntil <= now) {
        healthy.push(key);
      }
    }

    if (healthy.length === 0) {
      // If every enabled key is cooling down, fall back to the one closest to recovery
      const sortedBySoonest = [...poolKeys].sort(
        (a, b) => (a.cooldownUntil ?? 0) - (b.cooldownUntil ?? 0)
      );
      return sortedBySoonest;
    }

    if (strategy === 'round-robin' && healthy.length > 1) {
      const start = this.rrCursors[pool] % healthy.length;
      this.rrCursors[pool] = (start + 1) % healthy.length;
      return [...healthy.slice(start), ...healthy.slice(0, start)];
    }

    return healthy;
  }

  public async executeWithFailover<T>(
    allKeys: StoredKeyEntry[],
    pool: PoolType,
    strategy: RotationStrategy,
    runner: (entry: StoredKeyEntry) => Promise<T>,
    onLog?: (log: FailoverLogEntry) => void,
    nowProvider: () => number = () => Date.now()
  ): Promise<RotationExecutionResult<T>> {
    const candidates = this.selectCandidates(allKeys, pool, strategy, nowProvider());
    if (candidates.length === 0) {
      throw new Error(
        `No enabled ${pool.toUpperCase()} keys available. Add a free provider key in Manage or configure GEMINI_API_KEY.`
      );
    }

    let attempts = 0;
    const errors: string[] = [];

    for (const candidate of candidates) {
      attempts++;
      const startTime = nowProvider();
      try {
        const result = await runner(candidate);
        const latencyMs = Math.max(1, nowProvider() - startTime);
        const finishedAt = nowProvider();
        candidate.successCount += 1;
        candidate.lastError = null;
        candidate.cooldownUntil = null;
        recordKeyLatency(candidate, latencyMs);
        incrementKeyDailyQuota(candidate, getIsoDateFromMs(finishedAt));
        candidate.lastTestedAt = finishedAt;

        onLog?.({
          id: `log_${startTime}_${Math.random().toString(36).slice(2, 7)}`,
          timestamp: finishedAt,
          pool,
          keyLabel: candidate.label,
          provider: candidate.provider,
          outcome: 'success',
          message: attempts > 1 ? `Succeeded after ${attempts - 1} failover(s)` : 'Request succeeded',
          latencyMs,
        });

        return { result, usedKey: candidate, attempts, latencyMs };
      } catch (err) {
        const latencyMs = Math.max(1, nowProvider() - startTime);
        const finishedAt = nowProvider();
        const typedErr = err as ProviderAttemptError;
        const statusCode = typedErr.statusCode;
        const msg = typedErr.message || 'Upstream provider error';
        const cooldownMs = computeCooldownMs(statusCode);

        candidate.failureCount += 1;
        candidate.lastError = statusCode ? `HTTP ${statusCode}: ${msg}` : msg;
        candidate.cooldownUntil = finishedAt + cooldownMs;
        recordKeyLatency(candidate, latencyMs);
        incrementKeyDailyQuota(candidate, getIsoDateFromMs(finishedAt));
        candidate.lastTestedAt = finishedAt;

        const hasMore = attempts < candidates.length;
        onLog?.({
          id: `log_${startTime}_${Math.random().toString(36).slice(2, 7)}`,
          timestamp: nowProvider(),
          pool,
          keyLabel: candidate.label,
          provider: candidate.provider,
          outcome: hasMore ? 'failover' : 'error',
          message: hasMore
            ? `Failed (${statusCode ?? 'err'}), auto-rotated to next key`
            : `Failed (${statusCode ?? 'err'}): ${msg.slice(0, 120)}`,
          latencyMs,
        });

        errors.push(`${candidate.label}: ${msg}`);
      }
    }

    throw new Error(`All ${candidates.length} ${pool.toUpperCase()} provider key(s) failed. ${errors.join(' | ')}`);
  }
}

export function checkDailyQuota(
  usage: { date: string; count: number },
  cap: number,
  todayStr: string
): { allowed: boolean; nextUsage: { date: string; count: number } } {
  const normalized = usage.date === todayStr ? { ...usage } : { date: todayStr, count: 0 };
  if (cap > 0 && normalized.count >= cap) {
    return { allowed: false, nextUsage: normalized };
  }
  return { allowed: true, nextUsage: normalized };
}
