import type {
  AIPromptButton,
  FeatureFlags,
  OfficePolicies,
  PublicAppConfig,
} from '../types';

const LOCAL_CONFIG_KEY = 'ntk_local_config_v1';

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

export function createOfflineDefaultConfig(): PublicAppConfig {
  return {
    policies: {
      appName: 'NTK Reorder Suite',
      officeGreeting: 'Tap Record, speak clearly, and capture hours of clean audio straight to disk.',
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
    keys: [],
    failoverLogs: [],
    dailyAiUsage: { date: todayIso(), count: 0, cap: 250 },
    geminiServerConfigured: false,
    adminTokenRequired: false,
    auditLogs: [],
  };
}

export function normalizePublicConfig(raw?: Partial<PublicAppConfig> | null): PublicAppConfig {
  const defaults = createOfflineDefaultConfig();
  if (!raw || typeof raw !== 'object') return defaults;

  return {
    policies: {
      ...defaults.policies,
      ...(raw.policies || {}),
    },
    features: {
      ...defaults.features,
      ...(raw.features || {}),
      aiModeEnabled: Boolean(raw.features?.aiModeEnabled ?? false),
    },
    aiPrompts:
      Array.isArray(raw.aiPrompts) && raw.aiPrompts.length > 0
        ? raw.aiPrompts
        : defaults.aiPrompts,
    keys: Array.isArray(raw.keys) ? raw.keys : [],
    failoverLogs: Array.isArray(raw.failoverLogs) ? raw.failoverLogs : [],
    dailyAiUsage:
      raw.dailyAiUsage && typeof raw.dailyAiUsage.count === 'number'
        ? raw.dailyAiUsage
        : defaults.dailyAiUsage,
    geminiServerConfigured: Boolean(raw.geminiServerConfigured),
    adminTokenRequired: Boolean(raw.adminTokenRequired),
    auditLogs: Array.isArray(raw.auditLogs) ? raw.auditLogs : [],
  };
}

export function loadLocalConfig(): PublicAppConfig {
  if (typeof window === 'undefined') return createOfflineDefaultConfig();
  try {
    const raw = window.localStorage.getItem(LOCAL_CONFIG_KEY);
    if (!raw) return createOfflineDefaultConfig();
    return normalizePublicConfig(JSON.parse(raw) as Partial<PublicAppConfig>);
  } catch {
    return createOfflineDefaultConfig();
  }
}

export function saveLocalConfig(cfg: PublicAppConfig): void {
  if (typeof window === 'undefined') return;
  try {
    const normalized = normalizePublicConfig(cfg);
    window.localStorage.setItem(LOCAL_CONFIG_KEY, JSON.stringify(normalized));
  } catch {
    // Ignore storage quota or privacy restrictions
  }
}

export function resetLocalConfig(): PublicAppConfig {
  const fresh = createOfflineDefaultConfig();
  saveLocalConfig(fresh);
  return fresh;
}

export function mergeServerIntoLocalConfig(
  localCfg: PublicAppConfig,
  serverCfg: Partial<PublicAppConfig>
): PublicAppConfig {
  const normLocal = normalizePublicConfig(localCfg);
  const normServer = normalizePublicConfig(serverCfg);
  return {
    ...normServer,
    policies: { ...normLocal.policies, ...normServer.policies },
    features: { ...normLocal.features, ...normServer.features },
    aiPrompts: normServer.aiPrompts.length > 0 ? normServer.aiPrompts : normLocal.aiPrompts,
  };
}

export function exportSafeConfigJson(cfg: PublicAppConfig): string {
  return JSON.stringify(
    {
      schema: 'ntk-reorder-suite-config-v1',
      exportedAt: new Date().toISOString(),
      policies: cfg.policies,
      features: cfg.features,
      aiPrompts: cfg.aiPrompts,
    },
    null,
    2
  );
}

export function parseSafeConfigImport(rawJson: string): {
  valid: boolean;
  policies?: Partial<OfficePolicies>;
  features?: Partial<FeatureFlags>;
  aiPrompts?: AIPromptButton[];
  error?: string;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { valid: false, error: 'Invalid JSON file.' };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { valid: false, error: 'Settings file must be a JSON object.' };
  }

  const obj = parsed as Record<string, unknown>;
  const policies: Partial<OfficePolicies> = {};
  if (obj.policies && typeof obj.policies === 'object') {
    const p = obj.policies as Record<string, unknown>;
    if (typeof p.appName === 'string' && p.appName.trim()) {
      policies.appName = p.appName.trim().slice(0, 60);
    }
    if (typeof p.officeGreeting === 'string') {
      policies.officeGreeting = p.officeGreeting.trim().slice(0, 180);
    }
    if (typeof p.defaultLanguage === 'string') {
      policies.defaultLanguage = p.defaultLanguage.trim().slice(0, 16);
    }
    if (typeof p.nonStopRecording === 'boolean') {
      policies.nonStopRecording = p.nonStopRecording;
    }
    if (typeof p.maxDurationMinutes === 'number' && Number.isFinite(p.maxDurationMinutes)) {
      policies.maxDurationMinutes = Math.min(1440, Math.max(0, Math.round(p.maxDurationMinutes)));
    }
    if (typeof p.autoStopSilenceMinutes === 'number' && Number.isFinite(p.autoStopSilenceMinutes)) {
      policies.autoStopSilenceMinutes = Math.min(60, Math.max(0, Math.round(p.autoStopSilenceMinutes)));
    }
    if (p.retentionDays === 0 || p.retentionDays === 1 || p.retentionDays === 7 || p.retentionDays === 30) {
      policies.retentionDays = p.retentionDays;
    }
    if (typeof p.showSaveAndClear === 'boolean') {
      policies.showSaveAndClear = p.showSaveAndClear;
    }
    if (typeof p.dailyAiQuotaCap === 'number' && Number.isFinite(p.dailyAiQuotaCap)) {
      policies.dailyAiQuotaCap = Math.min(10000, Math.max(0, Math.round(p.dailyAiQuotaCap)));
    }
    if (p.rotationStrategy === 'round-robin' || p.rotationStrategy === 'priority') {
      policies.rotationStrategy = p.rotationStrategy;
    }
  }

  const allowedFeatureKeys: Array<keyof FeatureFlags> = [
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
  const features: Partial<FeatureFlags> = {};
  if (obj.features && typeof obj.features === 'object') {
    const f = obj.features as Record<string, unknown>;
    for (const k of allowedFeatureKeys) {
      if (typeof f[k] === 'boolean') {
        features[k] = f[k] as boolean;
      }
    }
  }

  let aiPrompts: AIPromptButton[] | undefined;
  if (Array.isArray(obj.aiPrompts)) {
    aiPrompts = obj.aiPrompts
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
      .map((item, idx) => ({
        id:
          typeof item.id === 'string' && item.id.trim()
            ? item.id.trim().slice(0, 32)
            : `prompt_${idx + 1}`,
        label: typeof item.label === 'string' ? item.label.trim().slice(0, 32) : '',
        instruction: typeof item.instruction === 'string' ? item.instruction.trim().slice(0, 600) : '',
        enabled: Boolean(item.enabled ?? true),
      }))
      .filter((p) => p.label.length > 0 && p.instruction.length > 0)
      .slice(0, 8);
  }

  if (
    Object.keys(policies).length === 0 &&
    Object.keys(features).length === 0 &&
    (!aiPrompts || aiPrompts.length === 0)
  ) {
    return { valid: false, error: 'No recognizable NTK Reorder Suite settings found in JSON.' };
  }

  return { valid: true, policies, features, aiPrompts };
}
