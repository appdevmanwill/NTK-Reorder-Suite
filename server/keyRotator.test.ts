import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkDailyQuota,
  incrementKeyDailyQuota,
  isPrivateIpAddress,
  KeyRotatorEngine,
  maskApiKey,
  recordKeyLatency,
  validateExternalHttpsUrl,
  type ProviderAttemptError,
  type StoredKeyEntry,
} from './keyRotator';
import { aggregateProviderHealth, computeKeySuccessRate } from '../src/utils/keyHealthMetrics';
import type { MaskedKeyEntry } from '../src/types';

function makeKey(overrides: Partial<StoredKeyEntry>): StoredKeyEntry {
  return {
    id: overrides.id || 'k1',
    pool: overrides.pool || 'stt',
    provider: overrides.provider || 'groq',
    label: overrides.label || 'Groq #1',
    apiKey: overrides.apiKey || 'gsk_1234567890abcdef',
    enabled: overrides.enabled ?? true,
    priority: overrides.priority ?? 1,
    cooldownUntil: overrides.cooldownUntil ?? null,
    lastError: null,
    lastTestedAt: null,
    lastLatencyMs: null,
    successCount: 0,
    failureCount: 0,
  };
}

test('round-robin cycles evenly across multiple keys from same and different providers', () => {
  const engine = new KeyRotatorEngine();
  const keys = [
    makeKey({ id: 'g1', provider: 'groq', label: 'Groq #1', priority: 1 }),
    makeKey({ id: 'g2', provider: 'groq', label: 'Groq #2', priority: 2 }),
    makeKey({ id: 'dg1', provider: 'deepgram', label: 'Deepgram #1', priority: 3 }),
  ];

  const c1 = engine.selectCandidates(keys, 'stt', 'round-robin', 1000);
  const c2 = engine.selectCandidates(keys, 'stt', 'round-robin', 1001);
  const c3 = engine.selectCandidates(keys, 'stt', 'round-robin', 1002);

  assert.equal(c1[0].id, 'g1');
  assert.equal(c2[0].id, 'g2');
  assert.equal(c3[0].id, 'dg1');
});

test('priority failover rotates seamlessly on 429 rate-limit and puts failed key in cooldown', async () => {
  const engine = new KeyRotatorEngine();
  const now = 1_700_000_000_000;
  const keys = [
    makeKey({ id: 'g1', provider: 'groq', label: 'Groq #1', priority: 1 }),
    makeKey({ id: 'g2', provider: 'groq', label: 'Groq #2', priority: 2 }),
    makeKey({ id: 'dg1', provider: 'deepgram', label: 'Deepgram #1', priority: 3 }),
  ];

  const logs: string[] = [];
  const res = await engine.executeWithFailover(
    keys,
    'stt',
    'priority',
    async (entry) => {
      if (entry.id === 'g1') {
        const err = new Error('Rate limit reached') as ProviderAttemptError;
        err.statusCode = 429;
        throw err;
      }
      return `transcribed-by-${entry.id}`;
    },
    (log) => logs.push(`${log.keyLabel}:${log.outcome}`),
    () => now
  );

  assert.equal(res.result, 'transcribed-by-g2');
  assert.equal(res.attempts, 2);
  assert.equal(keys[0].cooldownUntil, now + 60_000);
  assert.equal(keys[1].successCount, 1);
  assert.deepEqual(logs, ['Groq #1:failover', 'Groq #2:success']);

  // While g1 is in cooldown, next call skips straight to g2
  const nextCandidates = engine.selectCandidates(keys, 'stt', 'priority', now + 10_000);
  assert.equal(nextCandidates[0].id, 'g2');

  // After cooldown expires, g1 recovers automatically
  const recovered = engine.selectCandidates(keys, 'stt', 'priority', now + 65_000);
  assert.equal(recovered[0].id, 'g1');
});

test('SSRF validator blocks localhost, RFC1918, CGNAT, encoded IPs, metadata IPs, and HTTP while allowing HTTPS APIs', () => {
  assert.equal(validateExternalHttpsUrl('https://api.groq.com/openai/v1').valid, true);
  assert.equal(validateExternalHttpsUrl('https://my-demucs.hf.space/api/predict').valid, true);
  assert.equal(validateExternalHttpsUrl('http://api.groq.com/openai/v1').valid, false);
  assert.equal(validateExternalHttpsUrl('https://localhost:3000/api').valid, false);
  assert.equal(validateExternalHttpsUrl('https://127.0.0.1/secret').valid, false);
  assert.equal(validateExternalHttpsUrl('https://169.254.169.254/latest/meta-data').valid, false);
  assert.equal(validateExternalHttpsUrl('https://192.168.1.50/admin').valid, false);
  assert.equal(validateExternalHttpsUrl('https://10.0.0.1/internal').valid, false);
  assert.equal(validateExternalHttpsUrl('https://100.64.0.1/internal').valid, false);
  assert.equal(validateExternalHttpsUrl('https://0x7f000001/secret').valid, false);
  assert.equal(validateExternalHttpsUrl('https://2130706433/secret').valid, false);
  assert.equal(validateExternalHttpsUrl('https://[::ffff:127.0.0.1]/secret').valid, false);
  assert.equal(isPrivateIpAddress('127.0.0.1'), true);
  assert.equal(isPrivateIpAddress('::ffff:10.0.0.5'), true);
  assert.equal(isPrivateIpAddress('100.64.12.1'), true);
  assert.equal(isPrivateIpAddress('8.8.8.8'), false);
});

test('maskApiKey protects key secrets and checkDailyQuota enforces daily office caps', () => {
  assert.equal(maskApiKey('gsk_abcdefgh12345678'), 'gsk_••••5678');
  assert.equal(maskApiKey('', true), 'Server Environment (Auto)');

  const q1 = checkDailyQuota({ date: '2026-11-25', count: 10 }, 10, '2026-11-25');
  assert.equal(q1.allowed, false);

  const q2 = checkDailyQuota({ date: '2026-11-24', count: 10 }, 10, '2026-11-25');
  assert.equal(q2.allowed, true);
  assert.equal(q2.nextUsage.count, 0);
});

test('recordKeyLatency, incrementKeyDailyQuota, and aggregateProviderHealth compute metrics accurately', () => {
  const entry = makeKey({ id: 'g1', provider: 'groq', label: 'Groq #1' });
  recordKeyLatency(entry, 120);
  recordKeyLatency(entry, 180);
  assert.equal(entry.lastLatencyMs, 180);
  assert.equal(entry.avgLatencyMs, 150);
  assert.deepEqual(entry.recentLatencies, [120, 180]);

  incrementKeyDailyQuota(entry, '2026-11-26');
  incrementKeyDailyQuota(entry, '2026-11-26');
  assert.equal(entry.dailyQuotaUsed, 2);
  // Rolls over automatically on next UTC day
  incrementKeyDailyQuota(entry, '2026-11-27');
  assert.equal(entry.dailyQuotaUsed, 1);

  assert.equal(computeKeySuccessRate(9, 1), 90);
  assert.equal(computeKeySuccessRate(0, 0), null);

  const masked: MaskedKeyEntry[] = [
    {
      id: 'g1',
      pool: 'stt',
      provider: 'groq',
      label: 'Groq #1',
      maskedKey: 'gsk_••••1111',
      enabled: true,
      priority: 1,
      status: 'ready',
      cooldownUntil: null,
      lastError: null,
      lastTestedAt: Date.now(),
      lastLatencyMs: 200,
      avgLatencyMs: 200,
      recentLatencies: [200],
      successCount: 8,
      failureCount: 2,
      dailyQuotaUsed: 40,
      dailyQuotaLimit: 100,
      dailyQuotaDate: '2026-11-26',
    },
    {
      id: 'g2',
      pool: 'llm',
      provider: 'groq',
      label: 'Groq #2',
      maskedKey: 'gsk_••••2222',
      enabled: true,
      priority: 1,
      status: 'cooldown',
      cooldownUntil: Date.now() + 30_000,
      lastError: 'HTTP 429',
      lastTestedAt: Date.now(),
      lastLatencyMs: 400,
      avgLatencyMs: 400,
      recentLatencies: [400],
      successCount: 2,
      failureCount: 1,
      dailyQuotaUsed: 60,
      dailyQuotaLimit: 100,
      dailyQuotaDate: '2026-11-26',
    },
  ];

  const grouped = aggregateProviderHealth(masked);
  assert.equal(grouped.length, 1);
  assert.equal(grouped[0].provider, 'groq');
  assert.equal(grouped[0].keyCount, 2);
  assert.equal(grouped[0].readyCount, 1);
  assert.equal(grouped[0].cooldownCount, 1);
  assert.equal(grouped[0].avgLatencyMs, 300);
  assert.equal(grouped[0].dailyQuotaUsed, 100);
  assert.equal(grouped[0].dailyQuotaLimit, 200);
  assert.equal(grouped[0].quotaPercent, 50);
});

