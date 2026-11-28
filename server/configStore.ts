import crypto from 'node:crypto';
import fs from 'fs';
import path from 'path';
import type {
  AIPromptButton,
  ConfigAuditEntry,
  FailoverLogEntry,
  FeatureFlags,
  MaskedKeyEntry,
  OfficePolicies,
  PoolType,
  ProviderId,
  PublicAppConfig,
} from '../src/types';
import {
  computeKeyStatus,
  maskApiKey,
  normalizeKeyDailyQuota,
  type StoredKeyEntry,
} from './keyRotator';
import { getDefaultDailyQuotaLimit } from '../src/utils/keyHealthMetrics';

interface PersistedState {
  policies: OfficePolicies;
  features: FeatureFlags;
  aiPrompts: AIPromptButton[];
  keys: StoredKeyEntry[];
  failoverLogs: FailoverLogEntry[];
  auditLogs: ConfigAuditEntry[];
  dailyAiUsage: {
    date: string;
    count: number;
  };
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const ENC_KEY_FILE = path.join(DATA_DIR, '.enc-key');

function getOrCreateEncryptionKey(): Buffer {
  const envSecret = process.env.CONFIG_ENCRYPTION_KEY?.trim();
  if (envSecret) {
    return crypto.createHash('sha256').update(envSecret).digest();
  }
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (fs.existsSync(ENC_KEY_FILE)) {
    const hex = fs.readFileSync(ENC_KEY_FILE, 'utf-8').trim();
    if (/^[0-9a-f]{64}$/i.test(hex)) {
      return Buffer.from(hex, 'hex');
    }
  }
  const key = crypto.randomBytes(32);
  fs.writeFileSync(ENC_KEY_FILE, key.toString('hex'), { mode: 0o600 });
  return key;
}

function encryptSecret(plain: string): string {
  const trimmed = plain.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('enc:v1:')) return trimmed;
  const key = getOrCreateEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(trimmed, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

function decryptSecret(stored: string): { plain: string; migrated: boolean } {
  const trimmed = (stored || '').trim();
  if (!trimmed) return { plain: '', migrated: false };
  if (!trimmed.startsWith('enc:v1:')) {
    return { plain: trimmed, migrated: true };
  }
  const parts = trimmed.split(':');
  if (parts.length !== 5) return { plain: '', migrated: false };
  try {
    const key = getOrCreateEncryptionKey();
    const iv = Buffer.from(parts[2], 'hex');
    const tag = Buffer.from(parts[3], 'hex');
    const cipherBuf = Buffer.from(parts[4], 'hex');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(cipherBuf), decipher.final()]).toString('utf8');
    return { plain, migrated: false };
  } catch {
    return { plain: '', migrated: false };
  }
}

export function getTodayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

export function createDefaultState(): PersistedState {
  const defaultSttModel = process.env.GEMINI_STT_MODEL?.trim() || 'gemini-2.5-flash';
  const defaultLlmModel = process.env.GEMINI_LLM_MODEL?.trim() || 'gemini-2.5-flash';
  return {
    policies: {
      appName: 'NTK Reorder Suite',
      officeGreeting: 'Tap Record, speak clearly, and process audio or notes 100% offline.',
      defaultLanguage: 'auto',
      nonStopRecording: true,
      maxDurationMinutes: 0,
      autoStopSilenceMinutes: 0,
      retentionDays: 0,
      showSaveAndClear: true,
      dailyAiQuotaCap: 250,
      rotationStrategy: 'round-robin',
    },
    features: {
      aiModeEnabled: false,
      showAdvancedToggle: true,
      liveEqualizer: true,
      callAudioCapture: true,
      audioTrimmer: true,
      momentFlags: true,
      stemMixer: true,
      voiceOverLayering: true,
      multiFormatExport: true,
      optionalProfiles: false,
      localBrowserTranscription: true,
      noiseCleanupDefault: true,
      aiButtonsEnabled: true,
    },
    aiPrompts: [
      {
        id: 'summary',
        label: 'Short Summary',
        instruction:
          'Write a crisp, plain-English workplace summary of this transcript in 3-5 bullet points. Highlight key decisions and numbers.',
        enabled: true,
      },
      {
        id: 'actions',
        label: 'Action Items',
        instruction:
          'Extract every action item, owner (if mentioned), and deadline as a clear checklist. If none exist, state that no follow-up tasks were mentioned.',
        enabled: true,
      },
      {
        id: 'email',
        label: 'Formal Email',
        instruction:
          'Rewrite the key points of this recording into a polite, concise office email ready to send to colleagues or clients. Include a clear Subject line.',
        enabled: true,
      },
      {
        id: 'grammar',
        label: 'Clean Grammar',
        instruction:
          'Clean up filler words (um, uh, like), fix punctuation and grammar, and format into readable paragraphs while keeping the exact original meaning.',
        enabled: true,
      },
    ],
    keys: [
      {
        id: 'builtin-gemini-stt',
        pool: 'stt',
        provider: 'gemini-builtin',
        label: 'Gemini Server Audio (Auto)',
        apiKey: '',
        isBuiltIn: true,
        model: defaultSttModel,
        enabled: true,
        priority: 1,
        cooldownUntil: null,
        lastError: null,
        lastTestedAt: null,
        lastLatencyMs: null,
        avgLatencyMs: null,
        recentLatencies: [],
        successCount: 0,
        failureCount: 0,
        dailyQuotaUsed: 0,
        dailyQuotaLimit: getDefaultDailyQuotaLimit('gemini-builtin'),
        dailyQuotaDate: getTodayIsoDate(),
      },
      {
        id: 'builtin-gemini-llm',
        pool: 'llm',
        provider: 'gemini-builtin',
        label: 'Gemini Server Notes (Auto)',
        apiKey: '',
        isBuiltIn: true,
        model: defaultLlmModel,
        enabled: true,
        priority: 1,
        cooldownUntil: null,
        lastError: null,
        lastTestedAt: null,
        lastLatencyMs: null,
        avgLatencyMs: null,
        recentLatencies: [],
        successCount: 0,
        failureCount: 0,
        dailyQuotaUsed: 0,
        dailyQuotaLimit: getDefaultDailyQuotaLimit('gemini-builtin'),
        dailyQuotaDate: getTodayIsoDate(),
      },
    ],
    failoverLogs: [],
    auditLogs: [],
    dailyAiUsage: {
      date: getTodayIsoDate(),
      count: 0,
    },
  };
}

class ConfigStore {
  private state: PersistedState;

  constructor() {
    this.state = this.load();
  }

  private load(): PersistedState {
    let migratedPlaintext = false;
    try {
      if (fs.existsSync(CONFIG_FILE)) {
        const raw = fs.readFileSync(CONFIG_FILE, 'utf-8');
        const parsed = JSON.parse(raw) as Partial<PersistedState>;
        const defaults = createDefaultState();
        const keys =
          Array.isArray(parsed.keys) && parsed.keys.length > 0
            ? parsed.keys.map((k) => {
                const dec = decryptSecret(k.apiKey || '');
                if (dec.migrated) migratedPlaintext = true;
                return { ...k, apiKey: dec.plain };
              })
            : defaults.keys;

        const loaded: PersistedState = {
          policies: { ...defaults.policies, ...(parsed.policies || {}) },
          features: {
            ...defaults.features,
            ...(parsed.features || {}),
            aiModeEnabled: Boolean(parsed.features?.aiModeEnabled ?? false),
          },
          aiPrompts:
            Array.isArray(parsed.aiPrompts) && parsed.aiPrompts.length > 0
              ? parsed.aiPrompts
              : defaults.aiPrompts,
          keys,
          failoverLogs: Array.isArray(parsed.failoverLogs) ? parsed.failoverLogs.slice(0, 60) : [],
          auditLogs: Array.isArray(parsed.auditLogs) ? parsed.auditLogs.slice(0, 100) : [],
          dailyAiUsage: parsed.dailyAiUsage || defaults.dailyAiUsage,
        };
        if (migratedPlaintext) {
          this.persist(loaded);
        }
        return loaded;
      }
    } catch {
      try {
        if (fs.existsSync(CONFIG_FILE)) {
          fs.copyFileSync(CONFIG_FILE, path.join(DATA_DIR, `config.corrupt.${Date.now()}.json`));
        }
      } catch {
        // Ignore backup error
      }
    }
    const defaults = createDefaultState();
    this.persist(defaults);
    return defaults;
  }

  private persist(nextState: PersistedState = this.state): void {
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const encryptedForDisk: PersistedState = {
        ...nextState,
        keys: nextState.keys.map((k) => ({
          ...k,
          apiKey: k.apiKey ? encryptSecret(k.apiKey) : '',
        })),
      };
      const tmpFile = `${CONFIG_FILE}.tmp`;
      fs.writeFileSync(tmpFile, JSON.stringify(encryptedForDisk, null, 2), { mode: 0o600 });
      fs.renameSync(tmpFile, CONFIG_FILE);
    } catch (err) {
      console.error('Failed to persist server config:', err);
    }
  }

  public save(): void {
    this.persist(this.state);
  }

  public getState(): PersistedState {
    return this.state;
  }

  private recordAudit(action: string, summary: string): void {
    if (!Array.isArray(this.state.auditLogs)) {
      this.state.auditLogs = [];
    }
    this.state.auditLogs.unshift({
      id: `audit_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      timestamp: Date.now(),
      action,
      summary,
    });
    if (this.state.auditLogs.length > 100) {
      this.state.auditLogs.length = 100;
    }
  }

  public getPublicConfig(): PublicAppConfig {
    const now = Date.now();
    const today = getTodayIsoDate();
    if (this.state.dailyAiUsage.date !== today) {
      this.state.dailyAiUsage = { date: today, count: 0 };
      this.save();
    }

    const maskedKeys: MaskedKeyEntry[] = this.state.keys.map((entry) => {
      normalizeKeyDailyQuota(entry, today);
      const recent = Array.isArray(entry.recentLatencies) ? entry.recentLatencies.slice(-12) : [];
      return {
        id: entry.id,
        pool: entry.pool,
        provider: entry.provider,
        label: entry.label,
        maskedKey: maskApiKey(entry.apiKey, entry.isBuiltIn),
        isBuiltIn: entry.isBuiltIn,
        accountId: entry.accountId,
        model: entry.model,
        baseUrl: entry.baseUrl,
        enabled: entry.enabled,
        priority: entry.priority,
        status: computeKeyStatus(entry, now),
        cooldownUntil: entry.cooldownUntil && entry.cooldownUntil > now ? entry.cooldownUntil : null,
        lastError: entry.lastError,
        lastTestedAt: entry.lastTestedAt,
        lastLatencyMs: entry.lastLatencyMs,
        avgLatencyMs: entry.avgLatencyMs ?? entry.lastLatencyMs ?? null,
        recentLatencies: recent,
        successCount: entry.successCount,
        failureCount: entry.failureCount,
        dailyQuotaUsed: entry.dailyQuotaUsed ?? 0,
        dailyQuotaLimit: entry.dailyQuotaLimit ?? getDefaultDailyQuotaLimit(entry.provider),
        dailyQuotaDate: entry.dailyQuotaDate ?? today,
      };
    });

    return {
      policies: { ...this.state.policies },
      features: { ...this.state.features },
      aiPrompts: this.state.aiPrompts.map((p) => ({ ...p })),
      keys: maskedKeys,
      failoverLogs: this.state.failoverLogs.slice(0, 40),
      auditLogs: (this.state.auditLogs || []).slice(0, 40),
      dailyAiUsage: {
        date: this.state.dailyAiUsage.date,
        count: this.state.dailyAiUsage.count,
        cap: this.state.policies.dailyAiQuotaCap,
      },
      geminiServerConfigured: Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim().length > 0),
      adminTokenRequired: Boolean(process.env.ADMIN_ACCESS_TOKEN && process.env.ADMIN_ACCESS_TOKEN.trim().length > 0),
    };
  }

  public updatePolicies(patch: Partial<OfficePolicies>): PublicAppConfig {
    this.state.policies = { ...this.state.policies, ...patch };
    this.recordAudit('policies.update', `Updated policies (${Object.keys(patch).join(', ')})`);
    this.save();
    return this.getPublicConfig();
  }

  public updateFeatures(patch: Partial<FeatureFlags>): PublicAppConfig {
    this.state.features = { ...this.state.features, ...patch };
    this.recordAudit('features.update', `Updated features (${Object.keys(patch).join(', ')})`);
    this.save();
    return this.getPublicConfig();
  }

  public updatePrompts(prompts: AIPromptButton[]): PublicAppConfig {
    this.state.aiPrompts = prompts.slice(0, 8);
    this.recordAudit('prompts.update', `Updated ${this.state.aiPrompts.length} note prompt buttons`);
    this.save();
    return this.getPublicConfig();
  }

  public addKey(input: {
    pool: PoolType;
    provider: ProviderId;
    label: string;
    apiKey: string;
    accountId?: string;
    model?: string;
    baseUrl?: string;
  }): MaskedKeyEntry {
    const existingInPool = this.state.keys.filter((k) => k.pool === input.pool);
    const maxPriority = existingInPool.reduce((max, k) => Math.max(max, k.priority), 0);
    const entry: StoredKeyEntry = {
      id: `key_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      pool: input.pool,
      provider: input.provider,
      label: input.label.trim(),
      apiKey: input.apiKey.trim(),
      accountId: input.accountId?.trim() || undefined,
      model: input.model?.trim() || undefined,
      baseUrl: input.baseUrl?.trim() || undefined,
      enabled: true,
      priority: maxPriority + 1,
      cooldownUntil: null,
      lastError: null,
      lastTestedAt: null,
      lastLatencyMs: null,
      avgLatencyMs: null,
      recentLatencies: [],
      successCount: 0,
      failureCount: 0,
      dailyQuotaUsed: 0,
      dailyQuotaLimit: getDefaultDailyQuotaLimit(input.provider),
      dailyQuotaDate: getTodayIsoDate(),
    };
    this.state.keys.push(entry);
    this.recordAudit('keys.add', `Added ${entry.provider} key "${entry.label}" to ${entry.pool}`);
    this.save();
    return this.getPublicConfig().keys.find((k) => k.id === entry.id)!;
  }

  public updateKey(
    id: string,
    patch: Partial<Pick<StoredKeyEntry, 'label' | 'enabled' | 'priority' | 'model' | 'accountId' | 'baseUrl'>> & {
      resetCooldown?: boolean;
    }
  ): PublicAppConfig | null {
    const target = this.state.keys.find((k) => k.id === id);
    if (!target) return null;
    if (typeof patch.label === 'string' && patch.label.trim()) target.label = patch.label.trim();
    if (typeof patch.enabled === 'boolean') target.enabled = patch.enabled;
    if (typeof patch.priority === 'number') target.priority = patch.priority;
    if (typeof patch.model === 'string') target.model = patch.model.trim() || undefined;
    if (typeof patch.accountId === 'string') target.accountId = patch.accountId.trim() || undefined;
    if (typeof patch.baseUrl === 'string') target.baseUrl = patch.baseUrl.trim() || undefined;
    if (patch.resetCooldown) {
      target.cooldownUntil = null;
      target.lastError = null;
    }
    this.recordAudit('keys.update', `Updated key "${target.label}"`);
    this.save();
    return this.getPublicConfig();
  }

  public reorderKey(id: string, direction: 'up' | 'down'): PublicAppConfig | null {
    const target = this.state.keys.find((k) => k.id === id);
    if (!target) return null;
    const samePool = this.state.keys
      .filter((k) => k.pool === target.pool)
      .sort((a, b) => a.priority - b.priority);
    const idx = samePool.findIndex((k) => k.id === id);
    const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
    if (idx < 0 || swapIdx < 0 || swapIdx >= samePool.length) {
      return this.getPublicConfig();
    }
    const temp = samePool[idx].priority;
    samePool[idx].priority = samePool[swapIdx].priority;
    samePool[swapIdx].priority = temp;
    samePool.sort((a, b) => a.priority - b.priority).forEach((k, i) => {
      k.priority = i + 1;
    });
    this.save();
    return this.getPublicConfig();
  }

  public deleteKey(id: string): boolean {
    const idx = this.state.keys.findIndex((k) => k.id === id);
    if (idx < 0) return false;
    if (this.state.keys[idx].isBuiltIn) return false;
    const [removed] = this.state.keys.splice(idx, 1);
    this.recordAudit('keys.delete', `Removed key "${removed.label}"`);
    this.save();
    return true;
  }

  public importSafeConfig(payload: {
    policies?: Partial<OfficePolicies>;
    features?: Partial<FeatureFlags>;
    aiPrompts?: AIPromptButton[];
  }): PublicAppConfig {
    if (payload.policies) {
      this.state.policies = { ...this.state.policies, ...payload.policies };
    }
    if (payload.features) {
      this.state.features = { ...this.state.features, ...payload.features };
    }
    if (payload.aiPrompts && payload.aiPrompts.length > 0) {
      this.state.aiPrompts = payload.aiPrompts.slice(0, 8);
    }
    this.recordAudit('config.import', 'Imported safe workspace settings JSON (existing API keys preserved)');
    this.save();
    return this.getPublicConfig();
  }

  public appendLog(log: FailoverLogEntry): void {
    this.state.failoverLogs.unshift(log);
    if (this.state.failoverLogs.length > 60) {
      this.state.failoverLogs.length = 60;
    }
    this.save();
  }

  public incrementDailyUsage(): void {
    const today = getTodayIsoDate();
    if (this.state.dailyAiUsage.date !== today) {
      this.state.dailyAiUsage = { date: today, count: 1 };
    } else {
      this.state.dailyAiUsage.count += 1;
    }
    this.save();
  }

  public resetToDefaults(): PublicAppConfig {
    this.state = createDefaultState();
    this.recordAudit('config.reset', 'Reset console settings to offline-first factory defaults');
    this.save();
    return this.getPublicConfig();
  }
}

export const configStore = new ConfigStore();
