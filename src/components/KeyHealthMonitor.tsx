import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Gauge,
  PauseCircle,
  RefreshCw,
  Zap,
} from 'lucide-react';
import type { MaskedKeyEntry, PoolType, PublicAppConfig } from '../types';
import {
  aggregateProviderHealth,
  computeAverageLatency,
  computeKeySuccessRate,
  PROVIDER_DISPLAY_NAMES,
} from '../utils/keyHealthMetrics';

interface KeyHealthMonitorProps {
  config: PublicAppConfig;
  testingId: string | null;
  onConfigChange: (next: PublicAppConfig) => void;
  onTestKey: (id: string) => Promise<void>;
}

const POOL_LABELS: Record<PoolType, string> = {
  stt: 'Speech-to-Text',
  llm: 'Text AI',
  stems: 'Stem Split',
};

export const KeyHealthMonitor: React.FC<KeyHealthMonitorProps> = ({
  config,
  testingId,
  onConfigChange,
  onTestKey,
}) => {
  const [poolFilter, setPoolFilter] = useState<'all' | PoolType>('all');
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isTestingAll, setIsTestingAll] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [probeSummary, setProbeSummary] = useState<string | null>(null);

  // Live 1-second tick for cooldown countdown timers
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  // Periodic background refresh only when online AND Optional Online AI Mode is enabled
  useEffect(() => {
    if (!config.features.aiModeEnabled) return;
    let active = true;
    const poll = window.setInterval(async () => {
      if (!navigator.onLine) return;
      try {
        const res = await fetch('/api/config');
        const ct = res.headers.get('content-type') || '';
        if (res.ok && ct.includes('application/json') && active) {
          onConfigChange((await res.json()) as PublicAppConfig);
        }
      } catch {
        // Ignore transient offline errors
      }
    }, 15_000);
    return () => {
      active = false;
      window.clearInterval(poll);
    };
  }, [config.features.aiModeEnabled, onConfigChange]);

  const handleRefresh = async () => {
    if (!navigator.onLine) {
      setProbeSummary('Offline mode active — server key metrics require internet.');
      return;
    }
    setIsRefreshing(true);
    try {
      const res = await fetch('/api/config');
      const ct = res.headers.get('content-type') || '';
      if (res.ok && ct.includes('application/json')) {
        onConfigChange((await res.json()) as PublicAppConfig);
      }
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleTestAll = async () => {
    if (!navigator.onLine) {
      setProbeSummary('Offline mode active — cloud key probes require internet.');
      return;
    }
    setIsTestingAll(true);
    setProbeSummary(null);
    try {
      const adminToken = sessionStorage.getItem('ntk_admin_token') || '';
      const res = await fetch('/api/keys/test-all', {
        method: 'POST',
        headers: adminToken ? { 'X-Admin-Token': adminToken } : {},
      });
      const data = (await res.json()) as {
        results?: Array<{ id: string; label: string; ok: boolean; latencyMs: number }>;
        config?: PublicAppConfig;
        error?: string;
      };
      if (data.error) {
        setProbeSummary(data.error);
      }
      if (data.config) onConfigChange(data.config);
      if (Array.isArray(data.results)) {
        const passed = data.results.filter((r) => r.ok).length;
        setProbeSummary(
          `Probed ${data.results.length} enabled key${data.results.length === 1 ? '' : 's'}: ${passed} healthy, ${data.results.length - passed} failed.`
        );
      }
    } finally {
      setIsTestingAll(false);
    }
  };

  const filteredKeys = useMemo(() => {
    return config.keys
      .filter((k) => (poolFilter === 'all' ? true : k.pool === poolFilter))
      .sort((a, b) => a.pool.localeCompare(b.pool) || a.priority - b.priority);
  }, [config.keys, poolFilter]);

  const providerSummaries = useMemo(
    () => aggregateProviderHealth(filteredKeys),
    [filteredKeys]
  );

  const overview = useMemo(() => {
    const total = config.keys.length;
    const ready = config.keys.filter((k) => k.status === 'ready').length;
    const cooldown = config.keys.filter((k) => k.status === 'cooldown').length;
    const error = config.keys.filter((k) => k.status === 'error').length;
    const totalOk = config.keys.reduce((sum, k) => sum + k.successCount, 0);
    const totalErr = config.keys.reduce((sum, k) => sum + k.failureCount, 0);
    const latencies = config.keys
      .map((k) => k.avgLatencyMs ?? k.lastLatencyMs ?? 0)
      .filter((n) => n > 0);
    return {
      total,
      ready,
      cooldown,
      error,
      totalOk,
      totalErr,
      successRate: computeKeySuccessRate(totalOk, totalErr),
      avgLatencyMs: computeAverageLatency(latencies),
    };
  }, [config.keys]);

  const globalQuotaPercent =
    config.dailyAiUsage.cap > 0
      ? Math.min(100, Math.round((config.dailyAiUsage.count / config.dailyAiUsage.cap) * 1000) / 10)
      : 0;

  const getQuotaBarClass = (pct: number) => {
    if (pct >= 90) return 'bg-red-600 dark:bg-red-500';
    if (pct >= 70) return 'bg-amber-500 dark:bg-amber-400';
    return 'bg-blue-600 dark:bg-blue-500';
  };

  const renderStatusMeta = (key: MaskedKeyEntry) => {
    if (key.status === 'ready') {
      return (
        <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          Ready
        </span>
      );
    }
    if (key.status === 'cooldown') {
      const remSec = key.cooldownUntil
        ? Math.max(0, Math.ceil((key.cooldownUntil - nowMs) / 1000))
        : 0;
      return (
        <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700 dark:text-amber-400 tabular-nums">
          <Clock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          Cooldown {remSec > 0 ? `(${remSec}s)` : ''}
        </span>
      );
    }
    if (key.status === 'error') {
      return (
        <span className="inline-flex items-center gap-1 text-xs font-semibold text-red-700 dark:text-red-400">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          Error
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-500 dark:text-slate-400">
        <PauseCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        Paused
      </span>
    );
  };

  return (
    <section
      aria-label="API Key Health Monitor"
      data-testid="key-health-monitor"
      className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6 space-y-5"
    >
      {/* Header & Controls */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <Activity className="w-4 h-4 text-blue-600 dark:text-blue-400" aria-hidden="true" />
            Live Key Health &amp; Daily Quota Monitor
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Real-time success/failure ratios, latency metrics, and automated daily quota usage across every provider in the rotation pool.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isRefreshing}
            onClick={() => void handleRefresh()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh
          </button>
          <button
            type="button"
            disabled={isTestingAll || config.keys.length === 0}
            onClick={() => void handleTestAll()}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 min-h-[36px] text-xs font-semibold rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-white disabled:opacity-50 cursor-pointer"
          >
            <Zap className="w-3.5 h-3.5" aria-hidden="true" />
            {isTestingAll ? 'Probing Pool…' : 'Test All Keys'}
          </button>
        </div>
      </div>

      {probeSummary && (
        <div
          role="status"
          className="rounded-xl px-3.5 py-2 text-xs font-medium bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300"
        >
          {probeSummary}
        </div>
      )}

      {/* 4-Card Summary KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200/80 dark:border-slate-800">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
            Pool Availability
          </div>
          <div className="mt-1 text-lg font-bold text-slate-900 dark:text-slate-100 tabular-nums">
            {overview.ready} / {overview.total}
            <span className="ml-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
              Ready
            </span>
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
            {overview.cooldown} cooldown · {overview.error} error
          </div>
        </div>

        <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200/80 dark:border-slate-800">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
            Success Reliability
          </div>
          <div className="mt-1 text-lg font-bold text-slate-900 dark:text-slate-100 tabular-nums">
            {overview.successRate !== null ? `${overview.successRate}%` : '—'}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
            {overview.totalOk} ok / {overview.totalErr} failed
          </div>
        </div>

        <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200/80 dark:border-slate-800">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 flex items-center gap-1">
            <Gauge className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
            Average Latency
          </div>
          <div className="mt-1 text-lg font-bold font-mono text-slate-900 dark:text-slate-100 tabular-nums">
            {overview.avgLatencyMs !== null ? `${overview.avgLatencyMs} ms` : 'Untested'}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
            Measured across live probes &amp; jobs
          </div>
        </div>

        <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200/80 dark:border-slate-800">
          <div className="flex items-center justify-between text-[11px] font-medium text-slate-500 dark:text-slate-400">
            <span>Office Daily AI Cap</span>
            <span className="font-mono tabular-nums">{globalQuotaPercent}%</span>
          </div>
          <div className="mt-1 text-lg font-bold font-mono text-slate-900 dark:text-slate-100 tabular-nums">
            {config.dailyAiUsage.count} / {config.dailyAiUsage.cap || '∞'}
          </div>
          <div className="mt-2 h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
            <div
              className={`h-full rounded-full transition-all ${getQuotaBarClass(globalQuotaPercent)}`}
              style={{ width: `${Math.min(100, globalQuotaPercent)}%` }}
            />
          </div>
        </div>
      </div>

      {/* Pool Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <div
          role="group"
          aria-label="Filter monitor by pool"
          className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-800/80"
        >
          {(
            [
              { id: 'all', label: `All Pools (${config.keys.length})` },
              {
                id: 'stt',
                label: `Speech-to-Text (${config.keys.filter((k) => k.pool === 'stt').length})`,
              },
              {
                id: 'llm',
                label: `Text AI (${config.keys.filter((k) => k.pool === 'llm').length})`,
              },
              {
                id: 'stems',
                label: `Stem Split (${config.keys.filter((k) => k.pool === 'stems').length})`,
              },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setPoolFilter(tab.id)}
              className={`px-3 py-1.5 min-h-[32px] rounded-lg text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                poolFilter === tab.id
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
          Quota resets daily (UTC · {config.dailyAiUsage.date || 'today'})
        </div>
      </div>

      {/* Automated Provider Daily Quota Usage Breakdown */}
      {providerSummaries.length > 0 && (
        <div className="space-y-2.5 pt-2 border-t border-slate-100 dark:border-slate-800">
          <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300">
            Automated Daily Quota by Provider
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {providerSummaries.map((prov) => {
              const rate = computeKeySuccessRate(prov.totalSuccess, prov.totalFailure);
              return (
                <div
                  key={prov.provider}
                  data-testid={`provider-quota-${prov.provider}`}
                  className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                        {PROVIDER_DISPLAY_NAMES[prov.provider] || prov.provider}
                      </span>
                      <span className="ml-2 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                        {prov.readyCount}/{prov.keyCount} ready
                      </span>
                    </div>
                    <span className="text-xs font-mono tabular-nums text-slate-700 dark:text-slate-300 shrink-0">
                      {prov.dailyQuotaUsed} / {prov.dailyQuotaLimit.toLocaleString()} ({prov.quotaPercent}%)
                    </span>
                  </div>

                  <div className="h-2 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all ${getQuotaBarClass(prov.quotaPercent)}`}
                      style={{ width: `${Math.min(100, prov.quotaPercent)}%` }}
                    />
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                    <span>
                      Success: {rate !== null ? `${rate}%` : 'Untested'} ({prov.totalSuccess} ok / {prov.totalFailure} err)
                    </span>
                    <span>
                      Avg latency: {prov.avgLatencyMs !== null ? `${prov.avgLatencyMs} ms` : '—'}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Per-Key Live Status, Success/Failure Bar & Latency Sparkline */}
      <div className="space-y-2.5 pt-2 border-t border-slate-100 dark:border-slate-800">
        <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300">
          Individual API Key Telemetry ({filteredKeys.length})
        </h3>

        {filteredKeys.length === 0 ? (
          <p className="text-xs text-slate-500 dark:text-slate-400 py-3">
            No API keys configured in this pool yet.
          </p>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200/80 dark:border-slate-800 rounded-xl overflow-hidden">
            {filteredKeys.map((key) => {
              const totalCalls = key.successCount + key.failureCount;
              const successPct =
                totalCalls > 0 ? Math.round((key.successCount / totalCalls) * 100) : 0;
              const failPct = totalCalls > 0 ? 100 - successPct : 0;
              const keyQuotaPct =
                key.dailyQuotaLimit > 0
                  ? Math.min(100, Math.round((key.dailyQuotaUsed / key.dailyQuotaLimit) * 1000) / 10)
                  : 0;
              const latencies = key.recentLatencies || [];
              const maxLat = Math.max(100, ...latencies);

              return (
                <div
                  key={key.id}
                  data-testid={`health-key-row-${key.id}`}
                  className="p-3.5 bg-white dark:bg-slate-900 grid grid-cols-1 md:grid-cols-12 gap-3 items-center"
                >
                  {/* Column 1: Identity & Status */}
                  <div className="md:col-span-4 min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {key.label}
                      </span>
                      {renderStatusMeta(key)}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                      <span>{POOL_LABELS[key.pool]}</span>
                      <span aria-hidden="true">·</span>
                      <span>{key.provider}</span>
                      <span aria-hidden="true">·</span>
                      <span>{key.maskedKey}</span>
                    </div>
                    {key.lastError && (
                      <p className="mt-1 text-[11px] text-red-600 dark:text-red-400 truncate">
                        {key.lastError}
                      </p>
                    )}
                  </div>

                  {/* Column 2: Visual Success / Failure Ratio */}
                  <div className="md:col-span-3 space-y-1">
                    <div className="flex items-center justify-between text-[11px] tabular-nums">
                      <span className="text-slate-500 dark:text-slate-400">Success / Fail</span>
                      <span className="font-mono text-slate-700 dark:text-slate-300">
                        {key.successCount} ok / {key.failureCount} err
                      </span>
                    </div>
                    <div className="h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden flex">
                      {totalCalls > 0 ? (
                        <>
                          <div
                            className="h-full bg-emerald-500 transition-all"
                            style={{ width: `${successPct}%` }}
                          />
                          <div
                            className="h-full bg-red-500 transition-all"
                            style={{ width: `${failPct}%` }}
                          />
                        </>
                      ) : (
                        <div className="h-full w-full bg-slate-200 dark:bg-slate-800" />
                      )}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                      {totalCalls > 0 ? `${successPct}% pass rate` : 'No requests yet'}
                    </div>
                  </div>

                  {/* Column 3: Latency Metrics + Mini Bar Sparkline */}
                  <div className="md:col-span-2 space-y-1">
                    <div className="flex items-center justify-between text-[11px] tabular-nums">
                      <span className="text-slate-500 dark:text-slate-400">Latency</span>
                      <span className="font-mono text-slate-800 dark:text-slate-200">
                        {key.lastLatencyMs !== null ? `${key.lastLatencyMs}ms` : '—'}
                      </span>
                    </div>
                    <div
                      aria-label={`Recent latency samples for ${key.label}`}
                      className="h-5 flex items-end gap-0.5"
                    >
                      {latencies.length > 0 ? (
                        latencies.map((ms, idx) => {
                          const hPct = Math.max(18, Math.round((ms / maxLat) * 100));
                          const tone =
                            ms > 2500
                              ? 'bg-red-500'
                              : ms > 1000
                                ? 'bg-amber-500'
                                : 'bg-blue-500 dark:bg-blue-400';
                          return (
                            <span
                              key={`${key.id}-lat-${idx}`}
                              title={`${ms} ms`}
                              className={`flex-1 rounded-t-xs ${tone}`}
                              style={{ height: `${hPct}%` }}
                            />
                          );
                        })
                      ) : (
                        <span className="text-[11px] text-slate-400">Awaiting probe</span>
                      )}
                    </div>
                    <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                      Avg: {key.avgLatencyMs !== null ? `${key.avgLatencyMs}ms` : '—'}
                    </div>
                  </div>

                  {/* Column 4: Automated Daily Quota + Quick Probe */}
                  <div className="md:col-span-3 flex items-center justify-between gap-3">
                    <div className="flex-1 min-w-0 space-y-1">
                      <div className="flex items-center justify-between text-[11px] tabular-nums">
                        <span className="text-slate-500 dark:text-slate-400">Daily Quota</span>
                        <span className="font-mono text-slate-700 dark:text-slate-300">
                          {key.dailyQuotaUsed}/{key.dailyQuotaLimit}
                        </span>
                      </div>
                      <div className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                        <div
                          className={`h-full rounded-full ${getQuotaBarClass(keyQuotaPct)}`}
                          style={{ width: `${Math.min(100, keyQuotaPct)}%` }}
                        />
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={testingId === key.id || isTestingAll}
                      onClick={() => void onTestKey(key.id)}
                      className="px-2.5 py-1.5 min-h-[34px] text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 shrink-0 cursor-pointer"
                    >
                      {testingId === key.id ? 'Testing…' : 'Probe'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
};
