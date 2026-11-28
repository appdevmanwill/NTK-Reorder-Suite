import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  Download,
  FolderOpen,
  HardDrive,
  Infinity as InfinityIcon,
  KeyRound,
  Laptop,
  Moon,
  Plus,
  RefreshCw,
  Rocket,
  RotateCcw,
  ShieldCheck,
  Sliders,
  Sparkles,
  Sun,
  Trash2,
  Upload,
  Wrench,
} from 'lucide-react';
import type { AutoSaveLocationDisplay } from '../utils/liveAutoSave';
import type {
  AIPromptButton,
  DeleteBehavior,
  DetectedLocalModel,
  FeatureFlags,
  LocalAiKeyEntry,
  OfficePolicies,
  PoolType,
  ProviderId,
  PublicAppConfig,
  ThemeMode,
} from '../types';
import { triggerFileDownload } from '../audio/audioTools';
import {
  exportSafeConfigJson,
  parseSafeConfigImport,
  resetLocalConfig,
} from '../storage/localConfigStore';
import {
  addLocalAiKey,
  FREE_PROVIDER_CATALOG,
  loadLocalAiKeys,
  scanForLocalModels,
  testLocalAiKey,
  updateLocalAiKeys,
} from '../utils/hybridAiClient';
import { KeyHealthMonitor } from './KeyHealthMonitor';

interface ManageConsoleProps {
  config: PublicAppConfig;
  onConfigChange: (next: PublicAppConfig) => void;
  onClearLocalStorage: () => void;
  onNavigateDeploy?: () => void;
  autoSaveInfo?: AutoSaveLocationDisplay | null;
  onOpenAutoSaveFolder?: () => void;
  onChangeAutoSaveFolder?: () => void;
  themeMode: ThemeMode;
  onThemeModeChange: (next: ThemeMode) => void;
  deleteBehavior: DeleteBehavior;
  onDeleteBehaviorChange: (next: DeleteBehavior) => void;
}

const FEATURE_META: Array<{ key: keyof FeatureFlags; label: string; desc: string }> = [
  { key: 'aiModeEnabled', label: 'Hybrid Mode (Rule-Based + Free AI)', desc: 'Off = 100% Rule-Based Offline. On = combine offline rules with free AI APIs & local Whisper/Ollama.' },
  { key: 'liveEqualizer', label: '7-Band Equalizer (6 Display Styles)', desc: 'Real-time 60Hz–12kHz EQ (Knobs, Faders, Curve, 3-Tone, LED Rack, Classic).' },
  { key: 'stemMixer', label: '8-Channel Instrument & Voice Mixer', desc: 'Adjust Lead Voice, Backup Singers, Drums, Bass, Keyboard, Trumpet, Guitar & Other live and in exports.' },
  { key: 'callAudioCapture', label: 'Desktop Call / System Audio Capture', desc: 'Capture online meetings or system audio + microphone on desktops.' },
  { key: 'audioTrimmer', label: 'Waveform Trimmer & Clip Export', desc: 'Trim silence non-destructively and export highlighted clips.' },
  { key: 'momentFlags', label: 'Editable Moment Flags (Bookmarks)', desc: 'Drop, edit, and jump to timestamped notes during or after recording.' },
  { key: 'voiceOverLayering', label: 'Two-Track Voice-Over Commentary', desc: 'Play an existing file while recording spoken commentary over it.' },
  { key: 'multiFormatExport', label: 'WAV & MP3 Exports', desc: 'Export recordings as WAV lossless or MP3.' },
  { key: 'optionalProfiles', label: 'Multi-User Profile Tabs', desc: 'Optional user profile filter bar for shared computers.' },
  { key: 'localBrowserTranscription', label: 'Browser Live Dictation Draft', desc: 'Live draft captions in Chrome/Edge when online.' },
  { key: 'aiButtonsEnabled', label: 'Summary, Action Items & Notes Buttons', desc: 'Deterministic offline rule engine + optional Hybrid LLM enhancement.' },
];

export const ManageConsole: React.FC<ManageConsoleProps> = ({
  config,
  onConfigChange,
  onClearLocalStorage,
  onNavigateDeploy,
  autoSaveInfo,
  onOpenAutoSaveFolder,
  onChangeAutoSaveFolder,
  themeMode,
  onThemeModeChange,
  deleteBehavior,
  onDeleteBehaviorChange,
}) => {
  const [section, setSection] = useState<'policies' | 'keys' | 'features' | 'prompts'>('policies');
  const [newPool, setNewPool] = useState<PoolType>('stt');
  const [newProvider, setNewProvider] = useState<ProviderId>('groq');
  const [newLabel, setNewLabel] = useState('');
  const [newApiKey, setNewApiKey] = useState('');
  const [newAccountId, setNewAccountId] = useState('');
  const [newModel, setNewModel] = useState('whisper-large-v3-turbo');
  const [newBaseUrl, setNewBaseUrl] = useState('');
  const [testingId, setTestingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [localKeys, setLocalKeys] = useState<LocalAiKeyEntry[]>(() => loadLocalAiKeys());
  const [detectedModels, setDetectedModels] = useState<DetectedLocalModel[]>([]);
  const [isScanningLocal, setIsScanningLocal] = useState(false);
  const [hasScannedLocal, setHasScannedLocal] = useState(false);

  const [adminToken, setAdminToken] = useState<string>(() =>
    typeof window !== 'undefined' ? sessionStorage.getItem('ntk_admin_token') || '' : ''
  );

  const [policyDraft, setPolicyDraft] = useState<OfficePolicies>(config.policies);
  const [policiesDirty, setPoliciesDirty] = useState(false);
  const [promptDrafts, setPromptDrafts] = useState<AIPromptButton[]>(config.aiPrompts);
  const [promptsDirty, setPromptsDirty] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [confirmWipe, setConfirmWipe] = useState(false);
  const importSettingsInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!policiesDirty) setPolicyDraft(config.policies);
  }, [config.policies, policiesDirty]);

  useEffect(() => {
    if (!promptsDirty) setPromptDrafts(config.aiPrompts);
  }, [config.aiPrompts, promptsDirty]);

  const adminHeaders = (extra: Record<string, string> = {}): Record<string, string> => ({
    ...extra,
    ...(adminToken.trim() ? { 'X-Admin-Token': adminToken.trim() } : {}),
  });

  const selectedProviderMeta =
    FREE_PROVIDER_CATALOG[newPool].find((p) => p.id === newProvider) || FREE_PROVIDER_CATALOG[newPool][0];

  const handlePoolChange = (pool: PoolType) => {
    setNewPool(pool);
    const first = FREE_PROVIDER_CATALOG[pool][0];
    setNewProvider(first.id);
    setNewModel(first.defaultModel);
    setNewBaseUrl(first.defaultUrl || '');
    setNewAccountId('');
  };

  const handleProviderChange = (prov: ProviderId) => {
    setNewProvider(prov);
    const found = FREE_PROVIDER_CATALOG[newPool].find((p) => p.id === prov);
    if (found) {
      setNewModel(found.defaultModel);
      setNewBaseUrl(found.defaultUrl || '');
    }
  };

  const handleScanLocalModels = async () => {
    setIsScanningLocal(true);
    setFeedback(null);
    try {
      const models = await scanForLocalModels();
      setDetectedModels(models);
      setHasScannedLocal(true);
      setFeedback({
        type: 'ok',
        text:
          models.length > 0
            ? `Found ${models.length} local model/service option(s) on this device.`
            : 'No local model servers found running right now. Start Ollama (11434), LM Studio (1234), or Whisper server (8178) and scan again.',
      });
    } finally {
      setIsScanningLocal(false);
    }
  };

  const handleActivateDetectedModel = (model: DetectedLocalModel) => {
    const isStt = model.capabilities.includes('stt');
    const pool: PoolType = isStt ? 'stt' : 'llm';
    const provider: ProviderId =
      model.engine === 'ollama'
        ? 'local-ollama'
        : isStt
          ? 'local-whisper'
          : 'local-openai';
    const nextList = addLocalAiKey({
      pool,
      provider,
      label: `Local ${model.name}`,
      apiKey: '',
      model: model.name,
      baseUrl: model.endpoint,
    });
    setLocalKeys(nextList);
    if (!config.features.aiModeEnabled) {
      void handleFeatureToggle('aiModeEnabled', true);
    }
    setFeedback({ type: 'ok', text: `Activated local model "${model.name}" and enabled Hybrid mode.` });
  };

  const handleAddKey = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    const label = newLabel.trim() || `${selectedProviderMeta?.label.split(' ')[0] || newProvider} Key`;

    if (!selectedProviderMeta?.optionalKey && !newApiKey.trim()) {
      setFeedback({ type: 'err', text: 'Paste your free API key or pick a local model.' });
      return;
    }
    if (selectedProviderMeta?.needsAccountId && !newAccountId.trim()) {
      setFeedback({ type: 'err', text: 'Cloudflare Account ID is required.' });
      return;
    }

    // 1. Always save locally so Desktop installers, Android APK, and offline PWA work standalone!
    const nextLocal = addLocalAiKey({
      pool: newPool,
      provider: newProvider,
      label,
      apiKey: newApiKey.trim(),
      accountId: newAccountId.trim() || undefined,
      model: newModel.trim() || undefined,
      baseUrl: newBaseUrl.trim() || undefined,
    });
    setLocalKeys(nextLocal);

    // 2. Also sync to optional Node server pool if running
    if (navigator.onLine) {
      fetch('/api/keys', {
        method: 'POST',
        headers: adminHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          pool: newPool,
          provider: newProvider,
          label,
          apiKey: newApiKey.trim(),
          accountId: newAccountId.trim() || undefined,
          model: newModel.trim() || undefined,
          baseUrl: newBaseUrl.trim() || undefined,
        }),
      })
        .then(async (r) => {
          if (r.ok) {
            const data = (await r.json()) as { config?: PublicAppConfig };
            if (data.config) onConfigChange(data.config);
          }
        })
        .catch(() => {});
    }

    setNewLabel('');
    setNewApiKey('');
    setNewAccountId('');
    setFeedback({ type: 'ok', text: `Added "${label}" to your free Hybrid AI pool.` });
  };

  const handleTestLocalEntry = async (entry: LocalAiKeyEntry) => {
    setTestingId(entry.id);
    setFeedback(null);
    const res = await testLocalAiKey(entry);
    setTestingId(null);
    setLocalKeys(
      updateLocalAiKeys((prev) =>
        prev.map((k) => (k.id === entry.id ? { ...k, lastError: res.ok ? null : res.detail } : k))
      )
    );
    setFeedback({
      type: res.ok ? 'ok' : 'err',
      text: `${entry.label}: ${res.detail} (${res.latencyMs} ms)`,
    });
  };

  const handleTestServerKey = async (id: string) => {
    setTestingId(id);
    setFeedback(null);
    try {
      const res = await fetch(`/api/keys/${encodeURIComponent(id)}/test`, {
        method: 'POST',
        headers: adminHeaders(),
      });
      const data = (await res.json()) as {
        result?: { ok: boolean; latencyMs: number; detail: string };
        config?: PublicAppConfig;
        error?: string;
      };
      if (data.config) onConfigChange(data.config);
      if (data.result) {
        setFeedback({ type: data.result.ok ? 'ok' : 'err', text: `${data.result.detail} (${data.result.latencyMs} ms)` });
      }
    } catch {
      setFeedback({ type: 'err', text: 'Server probe unavailable in standalone mode.' });
    } finally {
      setTestingId(null);
    }
  };

  const handleFeatureToggle = async (key: keyof FeatureFlags, val: boolean) => {
    const optimistic: PublicAppConfig = {
      ...config,
      features: { ...config.features, [key]: val },
    };
    onConfigChange(optimistic);
    if (navigator.onLine) {
      fetch('/api/config/features', {
        method: 'PATCH',
        headers: adminHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ [key]: val }),
      })
        .then(async (r) => {
          if (r.ok && (r.headers.get('content-type') || '').includes('application/json')) {
            onConfigChange((await r.json()) as PublicAppConfig);
          }
        })
        .catch(() => {});
    }
    setFeedback({ type: 'ok', text: 'Settings saved locally.' });
  };

  const handleSavePolicies = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    const cleanedPolicy: OfficePolicies = {
      ...policyDraft,
      maxDurationMinutes: policyDraft.nonStopRecording ? 0 : Math.max(1, policyDraft.maxDurationMinutes || 90),
    };
    const optimistic: PublicAppConfig = { ...config, policies: cleanedPolicy };
    onConfigChange(optimistic);
    setPolicyDraft(cleanedPolicy);
    setPoliciesDirty(false);

    if (navigator.onLine) {
      fetch('/api/config/policies', {
        method: 'PATCH',
        headers: adminHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(cleanedPolicy),
      }).catch(() => {});
    }
    setFeedback({ type: 'ok', text: 'Preferences & recording rules saved.' });
  };

  const handleSavePrompts = async () => {
    setFeedback(null);
    const cleanDrafts = promptDrafts.filter((p) => p.label.trim() && p.instruction.trim());
    onConfigChange({ ...config, aiPrompts: cleanDrafts });
    setPromptsDirty(false);
    if (navigator.onLine) {
      fetch('/api/config/prompts', {
        method: 'PUT',
        headers: adminHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ prompts: cleanDrafts }),
      }).catch(() => {});
    }
    setFeedback({ type: 'ok', text: 'Note buttons saved.' });
  };

  const handleResetDefaults = async () => {
    setConfirmReset(false);
    setFeedback(null);
    setPoliciesDirty(false);
    setPromptsDirty(false);
    const freshLocal = resetLocalConfig();
    onConfigChange(freshLocal);
    setPolicyDraft(freshLocal.policies);
    setPromptDrafts(freshLocal.aiPrompts);
    setFeedback({ type: 'ok', text: 'Settings reset to defaults.' });
  };

  const handleImportSettingsJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const parsed = parseSafeConfigImport(await file.text());
      if (!parsed.valid) {
        setFeedback({ type: 'err', text: parsed.error || 'Invalid settings JSON.' });
        return;
      }
      const nextLocal: PublicAppConfig = {
        ...config,
        policies: { ...config.policies, ...(parsed.policies || {}) },
        features: { ...config.features, ...(parsed.features || {}) },
        aiPrompts: parsed.aiPrompts?.length ? parsed.aiPrompts : config.aiPrompts,
      };
      onConfigChange(nextLocal);
      setPolicyDraft(nextLocal.policies);
      setPromptDrafts(nextLocal.aiPrompts);
      setFeedback({ type: 'ok', text: `Imported settings from ${file.name}.` });
    } catch {
      setFeedback({ type: 'err', text: 'Could not read settings JSON file.' });
    }
  };

  return (
    <div className="space-y-5">
      {/* Unified Settings Header & Engine Mode Selector */}
      <div className="studio-card border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold text-slate-900 dark:text-white">
              Settings &amp; Studio Rules
            </h1>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-0.5">
              Choose Rule-Based Offline or Hybrid mode, appearance theme, storage, and free APIs or local models.
            </p>
          </div>
          {onNavigateDeploy && (
            <button
              type="button"
              onClick={onNavigateDeploy}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[34px] rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              <Rocket className="w-3.5 h-3.5 text-blue-600 dark:text-sky-400" />
              Deploy Tools
            </button>
          )}
        </div>

        {/* Engine Mode Switcher: Rule-Based Only vs Hybrid (Rule-Based + Free AI) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <button
            type="button"
            onClick={() => void handleFeatureToggle('aiModeEnabled', false)}
            className={`text-left p-3.5 rounded-xl border transition-all cursor-pointer ${
              !config.features.aiModeEnabled
                ? 'border-emerald-500 bg-emerald-50/70 dark:bg-emerald-950/35'
                : 'border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/50 hover:border-slate-300'
            }`}
          >
            <div className="flex items-center gap-2 text-xs sm:text-sm font-semibold text-slate-900 dark:text-white">
              <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              Rule-Based Only (100% Offline)
            </div>
            <p className="text-[11px] text-slate-600 dark:text-slate-300 mt-1">
              Runs strictly on-device with zero internet, zero API keys, and built-in speech/notes rules.
            </p>
          </button>

          <button
            type="button"
            onClick={() => void handleFeatureToggle('aiModeEnabled', true)}
            className={`text-left p-3.5 rounded-xl border transition-all cursor-pointer ${
              config.features.aiModeEnabled
                ? 'border-blue-500 bg-blue-50/70 dark:bg-blue-950/35'
                : 'border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/50 hover:border-slate-300'
            }`}
          >
            <div className="flex items-center gap-2 text-xs sm:text-sm font-semibold text-slate-900 dark:text-white">
              <Sparkles className="w-4 h-4 text-blue-600 dark:text-sky-400" />
              Hybrid (Rule-Based + Free AI / Local Models)
            </div>
            <p className="text-[11px] text-slate-600 dark:text-slate-300 mt-1">
              Keeps offline rules always ready, and adds targeted transcription &amp; summaries via free APIs or local models.
            </p>
          </button>
        </div>

        {/* Navigation Tabs */}
        <div role="tablist" aria-label="Settings tabs" className="flex flex-wrap gap-1.5 p-1 rounded-xl bg-slate-100 dark:bg-slate-800/80">
          {(
            [
              { id: 'policies', label: 'General & Theme', icon: Wrench },
              { id: 'keys', label: 'Free APIs & Local Models', icon: KeyRound },
              { id: 'features', label: 'Show / Hide Features', icon: Sliders },
              { id: 'prompts', label: 'Note Buttons', icon: Sparkles },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = section === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  setSection(tab.id);
                  setFeedback(null);
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-2 min-h-[36px] rounded-lg text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {tab.label}
              </button>
            );
          })}
        </div>

        {feedback && (
          <div
            role={feedback.type === 'err' ? 'alert' : 'status'}
            className={`rounded-xl px-3.5 py-2.5 text-xs font-medium border ${
              feedback.type === 'ok'
                ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900 text-emerald-800 dark:text-emerald-200'
                : 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900 text-red-700 dark:text-red-300'
            }`}
          >
            {feedback.text}
          </div>
        )}
      </div>

      {/* TAB 1: General, Appearance Theme, Non-Stop Recording & Delete Rules */}
      {section === 'policies' && (
        <form onSubmit={handleSavePolicies} className="studio-card border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-5">
          {/* Theme Picker (Single canonical home!) */}
          <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-100 dark:border-slate-800">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Appearance Theme</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Follows your computer/phone setting automatically by default, or lock Light/Dark.
              </p>
            </div>
            <div role="group" aria-label="Appearance theme" className="inline-flex items-center p-1 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
              {(
                [
                  { id: 'system', label: 'System', icon: Laptop },
                  { id: 'light', label: 'Light', icon: Sun },
                  { id: 'dark', label: 'Dark', icon: Moon },
                ] as const
              ).map((opt) => {
                const Icon = opt.icon;
                const active = themeMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onThemeModeChange(opt.id)}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[32px] rounded-lg text-xs font-medium cursor-pointer ${
                      active
                        ? 'bg-slate-900 dark:bg-sky-500 text-white dark:text-slate-950'
                        : 'text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Delete Behavior Choice */}
          <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-100 dark:border-slate-800">
            <div>
              <label htmlFor="delete-behavior-select" className="block text-sm font-semibold text-slate-900 dark:text-white">
                When Deleting a Recording
              </label>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Choose whether deleting removes only from the recorder list or also deletes the actual PC/device file.
              </p>
            </div>
            <select
              id="delete-behavior-select"
              value={deleteBehavior}
              onChange={(e) => onDeleteBehaviorChange(e.target.value as DeleteBehavior)}
              className="min-h-[38px] px-3 py-1.5 text-xs font-medium rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
            >
              <option value="ask">Ask me every time (Recommended)</option>
              <option value="app-only">Remove from Recorder list only (Keep file on PC)</option>
              <option value="app-and-disk">Delete from Recorder AND PC/Device storage</option>
            </select>
          </div>

          {/* Auto-Save Path Info */}
          {autoSaveInfo && (
            <div className="rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 p-3.5 space-y-2 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-semibold text-slate-900 dark:text-white">
                  <HardDrive className="w-4 h-4 text-emerald-600" />
                  Direct-to-Disk Storage Locations
                </div>
                {autoSaveInfo.canOpenFolder && (
                  <div className="flex gap-1.5">
                    {onOpenAutoSaveFolder && (
                      <button
                        type="button"
                        onClick={onOpenAutoSaveFolder}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium cursor-pointer"
                      >
                        <FolderOpen className="w-3.5 h-3.5" />
                        Open Folder
                      </button>
                    )}
                    {autoSaveInfo.canChangeFolder && onChangeAutoSaveFolder && (
                      <button
                        type="button"
                        onClick={onChangeAutoSaveFolder}
                        className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium cursor-pointer"
                      >
                        Change Folder
                      </button>
                    )}
                  </div>
                )}
              </div>
              <div className="text-[11px] font-mono text-slate-600 dark:text-slate-300 truncate">
                Finished files: {autoSaveInfo.recordingsPath}
              </div>
              <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                Live crash buffer: {autoSaveInfo.livePath}
              </div>
            </div>
          )}

          {/* Recording Limits & Office Rules */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 space-y-2">
              <label className="flex items-center justify-between gap-2 cursor-pointer">
                <span className="text-xs font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                  <InfinityIcon className="w-4 h-4 text-emerald-600" />
                  Non-Stop Recording (No time cutoff)
                </span>
                <input
                  type="checkbox"
                  checked={policyDraft.nonStopRecording}
                  onChange={(e) => {
                    setPoliciesDirty(true);
                    setPolicyDraft({
                      ...policyDraft,
                      nonStopRecording: e.target.checked,
                      maxDurationMinutes: e.target.checked ? 0 : policyDraft.maxDurationMinutes || 360,
                    });
                  }}
                  className="h-4 w-4 rounded accent-blue-600"
                />
              </label>

              {!policyDraft.nonStopRecording && (
                <div>
                  <label htmlFor="pol-maxdur" className="block text-[11px] text-slate-500 mb-1">
                    Custom Max Duration (minutes, up to 1440 / 24h)
                  </label>
                  <input
                    id="pol-maxdur"
                    type="number"
                    min={1}
                    max={1440}
                    value={policyDraft.maxDurationMinutes || 360}
                    onChange={(e) => {
                      setPoliciesDirty(true);
                      setPolicyDraft({ ...policyDraft, maxDurationMinutes: Number(e.target.value) });
                    }}
                    className="w-full min-h-[36px] px-3 py-1 text-xs font-mono rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700"
                  />
                </div>
              )}
            </div>

            <div>
              <label htmlFor="pol-lang" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Default Spoken Language
              </label>
              <select
                id="pol-lang"
                value={policyDraft.defaultLanguage}
                onChange={(e) => {
                  setPoliciesDirty(true);
                  setPolicyDraft({ ...policyDraft, defaultLanguage: e.target.value });
                }}
                className="w-full min-h-[38px] px-3 py-1.5 text-sm rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800"
              >
                <option value="auto">Auto-Detect Language</option>
                <option value="en">English (en)</option>
                <option value="es">Spanish (es)</option>
                <option value="fr">French (fr)</option>
                <option value="de">German (de)</option>
                <option value="pt">Portuguese (pt)</option>
                <option value="ar">Arabic (ar)</option>
              </select>
            </div>

            <div>
              <label htmlFor="pol-silence" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Auto-Stop After Prolonged Silence (minutes, 0 = never)
              </label>
              <input
                id="pol-silence"
                type="number"
                min={0}
                max={120}
                value={policyDraft.autoStopSilenceMinutes}
                onChange={(e) => {
                  setPoliciesDirty(true);
                  setPolicyDraft({ ...policyDraft, autoStopSilenceMinutes: Number(e.target.value) });
                }}
                className="w-full min-h-[38px] px-3 py-1.5 text-sm font-mono rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800"
              />
            </div>

            <div>
              <label htmlFor="pol-retention" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Auto-Cleanup Old Recordings
              </label>
              <select
                id="pol-retention"
                value={policyDraft.retentionDays}
                onChange={(e) => {
                  setPoliciesDirty(true);
                  setPolicyDraft({ ...policyDraft, retentionDays: Number(e.target.value) as 0 | 1 | 7 | 30 });
                }}
                className="w-full min-h-[38px] px-3 py-1.5 text-sm rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800"
              >
                <option value={0}>Keep until manually deleted (Recommended)</option>
                <option value={30}>Keep for 30 days</option>
                <option value={7}>Keep for 7 days</option>
                <option value={1}>Keep for 24 hours</option>
              </select>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() =>
                  triggerFileDownload(
                    new Blob([exportSafeConfigJson(config)], { type: 'application/json' }),
                    'ntk-settings.json'
                  )
                }
                className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                Export JSON
              </button>
              <button
                type="button"
                onClick={() => importSettingsInputRef.current?.click()}
                className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                Import JSON
              </button>
              <input
                ref={importSettingsInputRef}
                type="file"
                accept=".json,application/json"
                onChange={(e) => void handleImportSettingsJson(e)}
                className="hidden"
              />
            </div>

            <button
              type="submit"
              className="px-4 py-2 min-h-[38px] rounded-xl bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 cursor-pointer"
            >
              Save Settings
            </button>
          </div>

          {/* Reset & Storage Wipe */}
          <div className="pt-4 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
            {confirmReset ? (
              <div className="flex items-center gap-2 text-xs">
                <span>Reset defaults?</span>
                <button type="button" onClick={() => void handleResetDefaults()} className="px-2.5 py-1 rounded bg-slate-900 text-white font-semibold cursor-pointer">
                  Confirm
                </button>
                <button type="button" onClick={() => setConfirmReset(false)} className="px-2 py-1 rounded border cursor-pointer">
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmReset(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Reset Defaults
              </button>
            )}

            {confirmWipe ? (
              <div className="flex items-center gap-2 text-xs">
                <span className="text-red-600">Remove all app library entries?</span>
                <button
                  type="button"
                  onClick={() => {
                    onClearLocalStorage();
                    setConfirmWipe(false);
                    setFeedback({ type: 'ok', text: 'App library cleared.' });
                  }}
                  className="px-2.5 py-1 rounded bg-red-600 text-white font-semibold cursor-pointer"
                >
                  Confirm Clear
                </button>
                <button type="button" onClick={() => setConfirmWipe(false)} className="px-2 py-1 rounded border cursor-pointer">
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmWipe(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-200 dark:border-red-900 text-xs font-semibold text-red-600 dark:text-red-400 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Clear App Library
              </button>
            )}
          </div>
        </form>
      )}

      {/* TAB 2: Free APIs & Local Models Auto-Scanner */}
      {section === 'keys' && (
        <div className="space-y-5">
          {/* Local Model Scanner Card */}
          <div className="studio-card border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                  <Cpu className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  Local On-Device AI &amp; Whisper Scanner
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Automatically checks for local Ollama, LM Studio, LocalAI, local Whisper servers, or model files in Documents/NTK Reorder Suite/Models.
                </p>
              </div>
              <button
                type="button"
                disabled={isScanningLocal}
                onClick={() => void handleScanLocalModels()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[36px] rounded-xl bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 cursor-pointer disabled:opacity-60"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isScanningLocal ? 'animate-spin' : ''}`} />
                {isScanningLocal ? 'Scanning…' : 'Scan Local Models'}
              </button>
            </div>

            {hasScannedLocal && (
              detectedModels.length > 0 ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                  {detectedModels.map((m, i) => (
                    <div key={`${m.engine}-${m.name}-${i}`} className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-slate-900 dark:text-white truncate">{m.name}</div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                          {m.capabilities.join(', ').toUpperCase()} · {m.detail || m.endpoint}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleActivateDetectedModel(m)}
                        className="px-2.5 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-semibold shrink-0 cursor-pointer"
                      >
                        Use Model
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  No local model services detected right now. Run Ollama, LM Studio, or whisper.cpp locally and click Scan Local Models anytime.
                </p>
              )
            )}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            {/* Left: Add Free API or Local Model */}
            <form onSubmit={handleAddKey} className="lg:col-span-5 studio-card border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3 text-xs">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                Add Free API Key or Local Model
              </h2>
              <p className="text-slate-500 dark:text-slate-400">
                100% free tiers &amp; local engines only. Keys stay privately on your device and work inside Windows, Linux, Android &amp; Web.
              </p>

              <div>
                <label htmlFor="pool-select" className="block font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Capability
                </label>
                <select
                  id="pool-select"
                  value={newPool}
                  onChange={(e) => handlePoolChange(e.target.value as PoolType)}
                  className="w-full min-h-[36px] px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800"
                >
                  <option value="stt">Transcription / Speech-to-Text</option>
                  <option value="llm">AI Notes &amp; Summaries</option>
                  <option value="stems">Hugging Face Demucs Stem Split</option>
                </select>
              </div>

              <div>
                <label htmlFor="provider-select" className="block font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Free Provider / Local Engine
                </label>
                <select
                  id="provider-select"
                  value={newProvider}
                  onChange={(e) => handleProviderChange(e.target.value as ProviderId)}
                  className="w-full min-h-[36px] px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800"
                >
                  {FREE_PROVIDER_CATALOG[newPool].map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
                {selectedProviderMeta?.hint && (
                  <p className="text-[11px] text-slate-500 mt-1">{selectedProviderMeta.hint}</p>
                )}
              </div>

              <div>
                <label htmlFor="key-label" className="block font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Friendly Label
                </label>
                <input
                  id="key-label"
                  type="text"
                  value={newLabel}
                  onChange={(e) => setNewLabel(e.target.value)}
                  placeholder="e.g. Groq Free #1 or OpenRouter Free"
                  className="w-full min-h-[36px] px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800"
                />
              </div>

              {!selectedProviderMeta?.optionalKey && (
                <div>
                  <label htmlFor="key-secret" className="block font-medium text-slate-600 dark:text-slate-400 mb-1">
                    API Key
                  </label>
                  <input
                    id="key-secret"
                    type="password"
                    autoComplete="off"
                    value={newApiKey}
                    onChange={(e) => setNewApiKey(e.target.value)}
                    placeholder="Paste free API key"
                    className="w-full min-h-[36px] px-2.5 py-1.5 font-mono rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800"
                  />
                </div>
              )}

              {selectedProviderMeta?.needsAccountId && (
                <div>
                  <label htmlFor="cf-account" className="block font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Cloudflare Account ID
                  </label>
                  <input
                    id="cf-account"
                    type="text"
                    value={newAccountId}
                    onChange={(e) => setNewAccountId(e.target.value)}
                    className="w-full min-h-[36px] px-2.5 py-1.5 font-mono rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800"
                  />
                </div>
              )}

              {selectedProviderMeta?.needsUrl && (
                <div>
                  <label htmlFor="custom-url" className="block font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Endpoint URL
                  </label>
                  <input
                    id="custom-url"
                    type="url"
                    value={newBaseUrl}
                    onChange={(e) => setNewBaseUrl(e.target.value)}
                    className="w-full min-h-[36px] px-2.5 py-1.5 font-mono rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800"
                  />
                </div>
              )}

              <div>
                <label htmlFor="key-model" className="block font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Model Name
                </label>
                <input
                  id="key-model"
                  type="text"
                  value={newModel}
                  onChange={(e) => setNewModel(e.target.value)}
                  className="w-full min-h-[36px] px-2.5 py-1.5 font-mono rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800"
                />
              </div>

              <button
                type="submit"
                className="w-full inline-flex items-center justify-center gap-2 py-2.5 min-h-[40px] rounded-xl bg-slate-900 dark:bg-sky-500 text-white dark:text-slate-950 font-semibold cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                Save to Hybrid Pool
              </button>
            </form>

            {/* Right: Configured Keys (Local Standalone + Optional Server Pool) */}
            <div className="lg:col-span-7 space-y-5">
              <div className="studio-card border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                    Your Free APIs &amp; Local Models ({localKeys.length})
                  </h3>
                  {config.adminTokenRequired && (
                    <input
                      type="password"
                      value={adminToken}
                      onChange={(e) => {
                        setAdminToken(e.target.value);
                        sessionStorage.setItem('ntk_admin_token', e.target.value);
                      }}
                      placeholder="Server Admin Token (optional)"
                      className="px-2.5 py-1 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700"
                    />
                  )}
                </div>

                {localKeys.length === 0 ? (
                  <p className="text-xs text-slate-500 dark:text-slate-400 py-2">
                    No keys saved yet. Add Groq, OpenRouter (`:free`), Gemini Free, Mistral Free, or scan for Local Ollama / Whisper above.
                  </p>
                ) : (
                  <div className="divide-y divide-slate-100 dark:divide-slate-800">
                    {localKeys.map((k) => (
                      <div key={k.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="min-w-0 flex-1">
                          <div className="font-semibold text-slate-900 dark:text-white truncate">
                            {k.label}{' '}
                            <span className="font-normal text-slate-500">· {k.pool.toUpperCase()} · {k.provider}</span>
                          </div>
                          <div className="text-[11px] font-mono text-slate-500 truncate">
                            {k.maskedKey} {k.model ? `· ${k.model}` : ''}
                          </div>
                          {k.lastError && (
                            <div className="text-[11px] text-red-600 dark:text-red-400 truncate">{k.lastError}</div>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={testingId === k.id}
                            onClick={() => void handleTestLocalEntry(k)}
                            className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 cursor-pointer"
                          >
                            {testingId === k.id ? 'Testing…' : 'Test'}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setLocalKeys(
                                updateLocalAiKeys((prev) =>
                                  prev.map((x) => (x.id === k.id ? { ...x, enabled: !x.enabled } : x))
                                )
                              )
                            }
                            className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 cursor-pointer"
                          >
                            {k.enabled ? 'Active' : 'Paused'}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setLocalKeys(updateLocalAiKeys((prev) => prev.filter((x) => x.id !== k.id)))
                            }
                            aria-label={`Remove ${k.label}`}
                            className="p-1.5 rounded-lg text-red-600 hover:bg-red-50 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {config.keys.length > 0 && (
                <KeyHealthMonitor
                  config={config}
                  testingId={testingId}
                  onConfigChange={onConfigChange}
                  onTestKey={handleTestServerKey}
                />
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: Show / Hide Feature Controls */}
      {section === 'features' && (
        <div className="studio-card border border-slate-200 dark:border-slate-800 rounded-2xl p-5">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white mb-3">
            Enable or Disable Studio Features
          </h2>
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {FEATURE_META.map((item) => (
              <label key={item.key} className="py-3 flex items-center justify-between gap-4 cursor-pointer">
                <div>
                  <div className="text-sm font-medium text-slate-900 dark:text-white">{item.label}</div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">{item.desc}</div>
                </div>
                <input
                  type="checkbox"
                  checked={config.features[item.key]}
                  onChange={(e) => void handleFeatureToggle(item.key, e.target.checked)}
                  className="h-5 w-5 rounded accent-blue-600 shrink-0"
                />
              </label>
            ))}
          </div>
        </div>
      )}

      {/* TAB 4: Custom One-Click Note Buttons */}
      {section === 'prompts' && (
        <div className="studio-card border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">One-Click Note Buttons</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Customize Summary, Action Items, Email, or custom note actions.
              </p>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => {
                  setPromptsDirty(true);
                  setPromptDrafts((prev) => [
                    ...prev,
                    { id: `custom_${Date.now()}`, label: 'Translate to English', instruction: 'Translate clearly into natural English.', enabled: true },
                  ]);
                }}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                Add
              </button>
              <button
                type="button"
                onClick={() => void handleSavePrompts()}
                className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-semibold cursor-pointer"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                Save Buttons
              </button>
            </div>
          </div>

          <div className="space-y-3">
            {promptDrafts.map((prompt, idx) => (
              <div key={prompt.id} className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={prompt.label}
                    onChange={(e) => {
                      setPromptsDirty(true);
                      setPromptDrafts((prev) => prev.map((p, i) => (i === idx ? { ...p, label: e.target.value } : p)));
                    }}
                    className="flex-1 min-w-[160px] min-h-[34px] px-2.5 text-xs font-semibold rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700"
                  />
                  <label className="inline-flex items-center gap-1.5 text-xs cursor-pointer">
                    <input
                      type="checkbox"
                      checked={prompt.enabled}
                      onChange={(e) => {
                        setPromptsDirty(true);
                        setPromptDrafts((prev) => prev.map((p, i) => (i === idx ? { ...p, enabled: e.target.checked } : p)));
                      }}
                      className="accent-blue-600"
                    />
                    Visible
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setPromptsDirty(true);
                      setPromptDrafts((prev) => prev.filter((_, i) => i !== idx));
                    }}
                    className="p-1.5 text-red-600 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
                <textarea
                  rows={2}
                  value={prompt.instruction}
                  onChange={(e) => {
                    setPromptsDirty(true);
                    setPromptDrafts((prev) => prev.map((p, i) => (i === idx ? { ...p, instruction: e.target.value } : p)));
                  }}
                  className="w-full px-2.5 py-1.5 text-xs rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700"
                />
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
