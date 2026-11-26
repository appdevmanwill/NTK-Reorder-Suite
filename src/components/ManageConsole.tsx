import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Download,
  FolderOpen,
  HardDrive,
  KeyRound,
  Plus,
  RefreshCw,
  Rocket,
  RotateCcw,
  ShieldCheck,
  Sliders,
  Sparkles,
  Trash2,
  Upload,
  Wrench,
} from 'lucide-react';
import type { AutoSaveLocationDisplay } from '../utils/liveAutoSave';
import type {
  AIPromptButton,
  FeatureFlags,
  OfficePolicies,
  PoolType,
  ProviderId,
  PublicAppConfig,
  RecordingFormat,
} from '../types';
import { triggerFileDownload } from '../audio/audioTools';
import {
  exportSafeConfigJson,
  parseSafeConfigImport,
  resetLocalConfig,
} from '../storage/localConfigStore';
import { KeyHealthMonitor } from './KeyHealthMonitor';

interface ManageConsoleProps {
  config: PublicAppConfig;
  onConfigChange: (next: PublicAppConfig) => void;
  onClearLocalStorage: () => void;
  onNavigateDeploy?: () => void;
  autoSaveInfo?: AutoSaveLocationDisplay | null;
  onOpenAutoSaveFolder?: () => void;
  onChangeAutoSaveFolder?: () => void;
  recordingFormat?: RecordingFormat;
  onRecordingFormatChange?: (next: RecordingFormat) => void;
}

const PROVIDER_OPTIONS: Record<PoolType, Array<{ id: ProviderId; label: string; defaultModel: string; needsAccountId?: boolean; needsUrl?: boolean; optionalKey?: boolean }>> = {
  stt: [
    { id: 'groq', label: 'Groq (Whisper Large v3 Turbo · Free Tier)', defaultModel: 'whisper-large-v3-turbo' },
    { id: 'deepgram', label: 'Deepgram (Nova-2 + Speaker Labels · $200 Credit)', defaultModel: 'nova-2' },
    { id: 'assemblyai', label: 'AssemblyAI (Speaker Labels · $50 Credit)', defaultModel: 'universal-2' },
    { id: 'cloudflare-ai', label: 'Cloudflare Workers AI (10k Free Neurons/day)', defaultModel: '@cf/openai/whisper', needsAccountId: true },
    { id: 'mistral', label: 'Mistral AI (Voxtral Transcribe · Free Mode)', defaultModel: 'voxtral-mini-transcribe-2507' },
    { id: 'custom-openai', label: 'Custom OpenAI-Compatible Audio Endpoint (HTTPS)', defaultModel: 'whisper-1', needsUrl: true },
  ],
  llm: [
    { id: 'groq', label: 'Groq LLMs (Llama 3.3 / GPT-OSS · Free Tier)', defaultModel: 'llama-3.3-70b-versatile' },
    { id: 'cerebras', label: 'Cerebras (Ultra-Fast Free Tier)', defaultModel: 'llama3.1-8b' },
    { id: 'openrouter', label: 'OpenRouter (:free Models Backup)', defaultModel: 'meta-llama/llama-3.3-70b-instruct:free' },
    { id: 'cloudflare-ai', label: 'Cloudflare Workers AI (Llama 3.1 · Free Neurons)', defaultModel: '@cf/meta/llama-3.1-8b-instruct', needsAccountId: true },
    { id: 'mistral', label: 'Mistral AI (Free Mode)', defaultModel: 'mistral-small-latest' },
    { id: 'custom-openai', label: 'Custom OpenAI-Compatible Chat Endpoint (HTTPS)', defaultModel: 'gpt-4o-mini', needsUrl: true },
  ],
  stems: [
    { id: 'huggingface-demucs', label: 'Hugging Face Gradio Demucs Space (Free HTTPS)', defaultModel: 'htdemucs', needsUrl: true, optionalKey: true },
    { id: 'custom-stem-api', label: 'Custom Stem Separation API (HTTPS)', defaultModel: 'demucs-4stem', needsUrl: true },
  ],
};

const FEATURE_META: Array<{ key: keyof FeatureFlags; label: string; desc: string }> = [
  { key: 'aiModeEnabled', label: 'Optional Online AI & External APIs', desc: 'OFF by default for 100% offline rule-based operation. Enable only if you want cloud transcription, LLM notes, or HF Demucs.' },
  { key: 'showAdvancedToggle', label: 'Show “Advanced Tools” Switch', desc: 'Turn off to lock all workers into ultra-simple compact mode.' },
  { key: 'liveEqualizer', label: '7-Band Live Equalizer & Sound Console', desc: 'Real-time 60Hz–12kHz EQ, noise gate, compressor, and headphone monitoring.' },
  { key: 'callAudioCapture', label: 'Desktop Call / System Audio Capture', desc: 'Record Zoom, Teams, or Meet audio + mic on Chrome/Edge desktops.' },
  { key: 'audioTrimmer', label: 'Non-Destructive Waveform Trimmer', desc: 'Trim edges and auto-cut dead air with Restore Original safety.' },
  { key: 'momentFlags', label: 'Live Moment Flags (Bookmarks)', desc: 'Allow workers to drop timestamped notes during or after recording.' },
  { key: 'stemMixer', label: '8-Channel Individual Sound Mixer', desc: 'Adjust Lead Voice, Backup Voice, Drums, Bass, Keyboard, Trumpet, Guitar & Other offline and in exports.' },
  { key: 'voiceOverLayering', label: 'Two-Track Voice-Over Notes', desc: 'Play an existing recording while recording spoken commentary over it.' },
  { key: 'multiFormatExport', label: 'Multi-Format Export (WAV & MP3)', desc: 'Let workers export processed stereo/mono WAV and MP3 files in addition to WebM.' },
  { key: 'optionalProfiles', label: 'Enable Optional Profiles', desc: 'Off by default for shared office open handoff; turn on for personal multi-user tabs.' },
  { key: 'localBrowserTranscription', label: 'Browser Live Dictation Fallback', desc: 'Allow instant on-device browser speech draft in Chrome/Edge.' },
  { key: 'noiseCleanupDefault', label: 'Automatic Noise Cleanup (Simple Mode)', desc: 'Smooths background fan hum and voice levels automatically for novices.' },
  { key: 'aiButtonsEnabled', label: 'One-Click Summary, Action Items & Notes Buttons', desc: 'Works 100% offline via built-in rule engine; upgrades to cloud LLM when Online AI Mode is on.' },
];

export const ManageConsole: React.FC<ManageConsoleProps> = ({
  config,
  onConfigChange,
  onClearLocalStorage,
  onNavigateDeploy,
  autoSaveInfo,
  onOpenAutoSaveFolder,
  onChangeAutoSaveFolder,
  recordingFormat = 'mp3',
  onRecordingFormatChange,
}) => {
  const [section, setSection] = useState<'keys' | 'features' | 'prompts' | 'policies'>(
    config.features.aiModeEnabled ? 'keys' : 'policies'
  );
  const [newPool, setNewPool] = useState<PoolType>('stt');
  const [newProvider, setNewProvider] = useState<ProviderId>('groq');
  const [newLabel, setNewLabel] = useState('');
  const [newApiKey, setNewApiKey] = useState('');
  const [newAccountId, setNewAccountId] = useState('');
  const [newModel, setNewModel] = useState('whisper-large-v3-turbo');
  const [newBaseUrl, setNewBaseUrl] = useState('');
  const [testingId, setTestingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [adminToken, setAdminToken] = useState<string>(() =>
    typeof window !== 'undefined' ? sessionStorage.getItem('ntk_admin_token') || '' : ''
  );

  const [policyDraft, setPolicyDraft] = useState<OfficePolicies>(config.policies);
  const [policiesDirty, setPoliciesDirty] = useState(false);
  const [promptDrafts, setPromptDrafts] = useState<AIPromptButton[]>(config.aiPrompts);
  const [promptsDirty, setPromptsDirty] = useState(false);

  const [confirmReset, setConfirmReset] = useState(false);
  const [confirmWipe, setConfirmWipe] = useState(false);
  const [confirmDeleteKeyId, setConfirmDeleteKeyId] = useState<string | null>(null);
  const importSettingsInputRef = useRef<HTMLInputElement | null>(null);

  // Sync drafts safely whenever server/local config updates, without overwriting active edits
  useEffect(() => {
    if (!policiesDirty) {
      setPolicyDraft(config.policies);
    }
  }, [config.policies, policiesDirty]);

  useEffect(() => {
    if (!promptsDirty) {
      setPromptDrafts(config.aiPrompts);
    }
  }, [config.aiPrompts, promptsDirty]);

  const adminHeaders = (extra: Record<string, string> = {}): Record<string, string> => ({
    ...extra,
    ...(adminToken.trim() ? { 'X-Admin-Token': adminToken.trim() } : {}),
  });

  const selectedProviderMeta =
    PROVIDER_OPTIONS[newPool].find((p) => p.id === newProvider) || PROVIDER_OPTIONS[newPool][0];

  const handlePoolChange = (pool: PoolType) => {
    setNewPool(pool);
    const first = PROVIDER_OPTIONS[pool][0];
    setNewProvider(first.id);
    setNewModel(first.defaultModel);
    setNewBaseUrl('');
    setNewAccountId('');
  };

  const handleProviderChange = (prov: ProviderId) => {
    setNewProvider(prov);
    const found = PROVIDER_OPTIONS[newPool].find((p) => p.id === prov);
    if (found) setNewModel(found.defaultModel);
  };

  const handleAddKey = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    if (!navigator.onLine) {
      setFeedback({ type: 'err', text: 'Offline mode active — optional cloud keys require internet and a backend server.' });
      return;
    }
    if (!newLabel.trim()) {
      setFeedback({ type: 'err', text: 'Enter a clear key label (e.g., Groq Key #1).' });
      return;
    }

    try {
      const res = await fetch('/api/keys', {
        method: 'POST',
        headers: adminHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          pool: newPool,
          provider: newProvider,
          label: newLabel.trim(),
          apiKey: newApiKey.trim(),
          accountId: newAccountId.trim() || undefined,
          model: newModel.trim() || undefined,
          baseUrl: newBaseUrl.trim() || undefined,
        }),
      });
      const data = (await res.json()) as { config?: PublicAppConfig; error?: string };
      if (!res.ok || !data.config) {
        setFeedback({ type: 'err', text: data.error || 'Could not add key.' });
        return;
      }
      onConfigChange(data.config);
      setNewLabel('');
      setNewApiKey('');
      setNewBaseUrl('');
      setNewAccountId('');
      setFeedback({ type: 'ok', text: 'Optional provider key added to server auto-rotation pool.' });
    } catch {
      setFeedback({ type: 'err', text: 'Adding server API keys requires an active Node backend.' });
    }
  };

  const handleToggleKey = async (id: string, enabled: boolean) => {
    const res = await fetch(`/api/keys/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: adminHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ enabled }),
    }).catch(() => null);
    if (res?.ok) onConfigChange((await res.json()) as PublicAppConfig);
  };

  const handleResetCooldown = async (id: string) => {
    const res = await fetch(`/api/keys/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: adminHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ resetCooldown: true }),
    }).catch(() => null);
    if (res?.ok) onConfigChange((await res.json()) as PublicAppConfig);
  };

  const handleReorder = async (id: string, direction: 'up' | 'down') => {
    const res = await fetch(`/api/keys/${encodeURIComponent(id)}/reorder`, {
      method: 'POST',
      headers: adminHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ direction }),
    }).catch(() => null);
    if (res?.ok) onConfigChange((await res.json()) as PublicAppConfig);
  };

  const handleDeleteKey = async (id: string) => {
    setConfirmDeleteKeyId(null);
    const res = await fetch(`/api/keys/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: adminHeaders(),
    }).catch(() => null);
    if (res?.ok) {
      onConfigChange((await res.json()) as PublicAppConfig);
      setFeedback({ type: 'ok', text: 'Key removed from rotation pool.' });
    }
  };

  const handleTestKey = async (id: string) => {
    if (!navigator.onLine) {
      setFeedback({ type: 'err', text: 'Offline mode active — cloud key probes require internet.' });
      return;
    }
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
        setFeedback({
          type: data.result.ok ? 'ok' : 'err',
          text: `${data.result.detail} (${data.result.latencyMs} ms)`,
        });
      } else if (data.error) {
        setFeedback({ type: 'err', text: data.error });
      }
    } catch {
      setFeedback({ type: 'err', text: 'Cannot reach backend server to probe API key.' });
    } finally {
      setTestingId(null);
    }
  };

  const handleStrategyChange = async (strategy: 'round-robin' | 'priority') => {
    const optimistic: PublicAppConfig = {
      ...config,
      policies: { ...config.policies, rotationStrategy: strategy },
    };
    onConfigChange(optimistic);
    setPolicyDraft(optimistic.policies);
    if (!navigator.onLine) return;
    const res = await fetch('/api/config/policies', {
      method: 'PATCH',
      headers: adminHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ rotationStrategy: strategy }),
    }).catch(() => null);
    if (res?.ok && (res.headers.get('content-type') || '').includes('application/json')) {
      const next = (await res.json()) as PublicAppConfig;
      onConfigChange(next);
      setPolicyDraft(next.policies);
    }
  };

  const handleFeatureToggle = async (key: keyof FeatureFlags, val: boolean) => {
    const optimistic: PublicAppConfig = {
      ...config,
      features: { ...config.features, [key]: val },
    };
    onConfigChange(optimistic);
    if (!navigator.onLine) {
      setFeedback({ type: 'ok', text: 'Saved locally (offline mode).' });
      return;
    }

    try {
      const res = await fetch('/api/config/features', {
        method: 'PATCH',
        headers: adminHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ [key]: val }),
      });
      if (res.ok && (res.headers.get('content-type') || '').includes('application/json')) {
        onConfigChange((await res.json()) as PublicAppConfig);
      } else if (!res.ok && res.status !== 503) {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        if (errData.error) setFeedback({ type: 'err', text: errData.error });
      } else {
        setFeedback({ type: 'ok', text: 'Saved locally (offline mode).' });
      }
    } catch {
      setFeedback({ type: 'ok', text: 'Saved locally (offline mode).' });
    }
  };

  const handleSavePolicies = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    const optimistic: PublicAppConfig = { ...config, policies: policyDraft };
    onConfigChange(optimistic);
    setPoliciesDirty(false);
    if (!navigator.onLine) {
      setFeedback({ type: 'ok', text: 'Workspace rules saved locally (offline mode).' });
      return;
    }

    try {
      const res = await fetch('/api/config/policies', {
        method: 'PATCH',
        headers: adminHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(policyDraft),
      });
      if (res.ok && (res.headers.get('content-type') || '').includes('application/json')) {
        const next = (await res.json()) as PublicAppConfig;
        onConfigChange(next);
        setPolicyDraft(next.policies);
        setFeedback({ type: 'ok', text: 'Workspace rules saved locally and synced with server.' });
      } else if (res.status === 503) {
        setFeedback({ type: 'ok', text: 'Workspace rules saved locally (offline mode).' });
      } else {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        setFeedback({ type: 'err', text: errData.error || 'Server rejected policy update.' });
      }
    } catch {
      setFeedback({ type: 'ok', text: 'Workspace rules saved locally (offline mode).' });
    }
  };

  const handleSavePrompts = async () => {
    setFeedback(null);
    const cleanDrafts = promptDrafts.filter((p) => p.label.trim() && p.instruction.trim());
    onConfigChange({ ...config, aiPrompts: cleanDrafts });
    setPromptsDirty(false);
    if (!navigator.onLine) {
      setFeedback({ type: 'ok', text: 'Note prompt buttons saved locally (offline mode).' });
      return;
    }

    try {
      const res = await fetch('/api/config/prompts', {
        method: 'PUT',
        headers: adminHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ prompts: cleanDrafts }),
      });
      if (res.ok && (res.headers.get('content-type') || '').includes('application/json')) {
        const next = (await res.json()) as PublicAppConfig;
        onConfigChange(next);
        setPromptDrafts(next.aiPrompts);
        setFeedback({ type: 'ok', text: 'Note prompt buttons saved and synced.' });
      } else if (res.status === 503) {
        setFeedback({ type: 'ok', text: 'Note prompt buttons saved locally (offline mode).' });
      } else {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        setFeedback({ type: 'err', text: errData.error || 'Server rejected prompt update.' });
      }
    } catch {
      setFeedback({ type: 'ok', text: 'Note prompt buttons saved locally (offline mode).' });
    }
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
    if (!navigator.onLine) {
      setFeedback({ type: 'ok', text: 'Local settings reset to offline-first defaults.' });
      return;
    }

    try {
      const res = await fetch('/api/config/reset', {
        method: 'POST',
        headers: adminHeaders(),
      });
      if (res.ok && (res.headers.get('content-type') || '').includes('application/json')) {
        const next = (await res.json()) as PublicAppConfig;
        onConfigChange(next);
        setPolicyDraft(next.policies);
        setPromptDrafts(next.aiPrompts);
      }
      setFeedback({ type: 'ok', text: 'Settings reset to offline-first defaults.' });
    } catch {
      setFeedback({ type: 'ok', text: 'Local settings reset to offline-first defaults.' });
    }
  };

  const handleImportSettingsJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setFeedback(null);

    try {
      const raw = await file.text();
      const parsed = parseSafeConfigImport(raw);
      if (!parsed.valid) {
        setFeedback({ type: 'err', text: parsed.error || 'Invalid settings JSON.' });
        return;
      }

      const nextLocal: PublicAppConfig = {
        ...config,
        policies: { ...config.policies, ...(parsed.policies || {}) },
        features: { ...config.features, ...(parsed.features || {}) },
        aiPrompts: parsed.aiPrompts && parsed.aiPrompts.length > 0 ? parsed.aiPrompts : config.aiPrompts,
      };
      setPoliciesDirty(false);
      setPromptsDirty(false);
      onConfigChange(nextLocal);
      setPolicyDraft(nextLocal.policies);
      setPromptDrafts(nextLocal.aiPrompts);

      if (navigator.onLine) {
        const res = await fetch('/api/config/import-safe', {
          method: 'POST',
          headers: adminHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({
            policies: parsed.policies,
            features: parsed.features,
            aiPrompts: parsed.aiPrompts,
          }),
        }).catch(() => null);
        if (res?.ok && (res.headers.get('content-type') || '').includes('application/json')) {
          onConfigChange((await res.json()) as PublicAppConfig);
        }
      }
      setFeedback({ type: 'ok', text: `Imported workspace settings from ${file.name}.` });
    } catch {
      setFeedback({ type: 'err', text: 'Could not read settings JSON file.' });
    }
  };

  const statusTextClass = (status: string) => {
    if (status === 'ready') return 'text-emerald-700 dark:text-emerald-400';
    if (status === 'cooldown') return 'text-amber-700 dark:text-amber-400';
    if (status === 'error') return 'text-red-700 dark:text-red-400';
    return 'text-slate-400';
  };

  const statusLabel = (status: string) => {
    if (status === 'ready') return 'Ready';
    if (status === 'cooldown') return 'Cooling Down';
    if (status === 'error') return 'Error';
    return 'Paused';
  };

  return (
    <div className="space-y-6">
      {/* Header, Operation Mode Switch & Section Tabs */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">
              Manager Console
            </h1>
            <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
              Offline Rule-Based Studio by default. Configure optional online AI keys, feature visibility, note prompts, and workspace policies.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {onNavigateDeploy && (
              <button
                type="button"
                onClick={onNavigateDeploy}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[34px] rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                <Rocket className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
                Deploy &amp; Package
              </button>
            )}
            <div className="text-xs text-slate-600 dark:text-slate-300 tabular-nums">
              AI requests today: <strong className="font-mono">{config.dailyAiUsage.count}</strong> /{' '}
              <span className="font-mono">{config.dailyAiUsage.cap || '∞'}</span>
            </div>
          </div>
        </div>

        {/* Operation Mode Banner: 100% Offline Rule-Based vs Optional Online AI */}
        <div
          className={`p-3.5 rounded-xl border flex flex-wrap items-center justify-between gap-3 ${
            config.features.aiModeEnabled
              ? 'bg-blue-50/70 dark:bg-blue-950/30 border-blue-200 dark:border-blue-900'
              : 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900'
          }`}
        >
          <div className="flex items-start gap-2.5 min-w-0 flex-1">
            {config.features.aiModeEnabled ? (
              <Sparkles className="w-4 h-4 text-blue-600 dark:text-blue-400 mt-0.5 shrink-0" aria-hidden="true" />
            ) : (
              <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 mt-0.5 shrink-0" aria-hidden="true" />
            )}
            <div>
              <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                {config.features.aiModeEnabled
                  ? 'Optional Online AI Mode is Enabled'
                  : '100% Offline Rule-Based Mode Active (Default)'}
              </div>
              <p className="text-[11px] text-slate-600 dark:text-slate-300 mt-0.5">
                {config.features.aiModeEnabled
                  ? 'Cloud transcription, LLM notes, and Hugging Face Demucs are enabled when online (offline rules still work anytime as fallback).'
                  : 'Zero API keys or internet needed. Recording, 8-Channel Stem Mixer, 7-Band EQ, Trimmer, and Summary/Action/Email/Grammar rules all run locally.'}
              </p>
            </div>
          </div>
          <label className="inline-flex items-center gap-2 px-3 py-1.5 min-h-[36px] rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-100 cursor-pointer shrink-0">
            <input
              type="checkbox"
              checked={config.features.aiModeEnabled}
              onChange={(e) => void handleFeatureToggle('aiModeEnabled', e.target.checked)}
              className="h-4 w-4 rounded accent-blue-600"
            />
            Optional Online AI Mode
          </label>
        </div>

        {config.adminTokenRequired && (
          <div className="flex flex-wrap items-center gap-2 p-3 rounded-xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/70">
            <label htmlFor="admin-token-input" className="text-xs font-semibold text-amber-900 dark:text-amber-200 shrink-0">
              Server Admin Token Required:
            </label>
            <input
              id="admin-token-input"
              type="password"
              value={adminToken}
              onChange={(e) => {
                setAdminToken(e.target.value);
                sessionStorage.setItem('ntk_admin_token', e.target.value);
              }}
              placeholder="Paste ADMIN_ACCESS_TOKEN to authorize server saves"
              className="flex-1 min-w-[200px] min-h-[34px] px-3 py-1 text-xs font-mono rounded-lg bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-800 text-slate-900 dark:text-slate-100"
            />
          </div>
        )}

        <div
          role="tablist"
          aria-label="Manager sections"
          className="flex flex-wrap gap-1.5 p-1 rounded-xl bg-slate-100 dark:bg-slate-800/80"
        >
          {(
            [
              { id: 'policies', label: 'Shared Office Rules', icon: Wrench },
              { id: 'features', label: 'Feature Visibility', icon: Sliders },
              { id: 'prompts', label: 'Note Prompt Buttons', icon: Sparkles },
              { id: 'keys', label: 'Optional API Keys & Health', icon: KeyRound },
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
                className={`inline-flex items-center gap-2 px-3.5 py-2 min-h-[40px] rounded-lg text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                {tab.label}
              </button>
            );
          })}
        </div>

        {feedback && (
          <div
            role={feedback.type === 'err' ? 'alert' : 'status'}
            className={`mt-4 rounded-xl px-3.5 py-2.5 text-xs font-medium border ${
              feedback.type === 'ok'
                ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900 text-emerald-800 dark:text-emerald-200'
                : 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900 text-red-700 dark:text-red-300'
            }`}
          >
            {feedback.text}
          </div>
        )}
      </div>

      {/* SECTION 1: Live Key Health Monitor + API Key Pool & Auto-Rotation */}
      {section === 'keys' && (
        <div className="space-y-6">
          <KeyHealthMonitor
            config={config}
            testingId={testingId}
            onConfigChange={onConfigChange}
            onTestKey={handleTestKey}
          />

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left: Add Key Form + Rotation Strategy */}
          <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6 space-y-5">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Rotation Mode
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Stack multiple keys from the same provider and multiple different free providers. Failed keys automatically cool down and rotate without interrupting workers.
              </p>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => void handleStrategyChange('round-robin')}
                  className={`px-3 py-2.5 min-h-[44px] rounded-xl text-xs font-semibold border transition-colors cursor-pointer ${
                    config.policies.rotationStrategy === 'round-robin'
                      ? 'bg-blue-600 text-white border-blue-600'
                      : 'bg-slate-50 dark:bg-slate-950 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-800'
                  }`}
                >
                  Round-Robin Load Balance
                </button>
                <button
                  type="button"
                  onClick={() => void handleStrategyChange('priority')}
                  className={`px-3 py-2.5 min-h-[44px] rounded-xl text-xs font-semibold border transition-colors cursor-pointer ${
                    config.policies.rotationStrategy === 'priority'
                      ? 'bg-blue-600 text-white border-blue-600'
                      : 'bg-slate-50 dark:bg-slate-950 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-800'
                  }`}
                >
                  Priority Cascade Failover
                </button>
              </div>
            </div>

            <form onSubmit={handleAddKey} className="pt-5 border-t border-slate-100 dark:border-slate-800 space-y-3.5">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Add Free Provider Key
              </h3>

              <div>
                <label htmlFor="pool-select" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Pool
                </label>
                <select
                  id="pool-select"
                  value={newPool}
                  onChange={(e) => handlePoolChange(e.target.value as PoolType)}
                  className="w-full min-h-[40px] px-3 py-2 text-xs rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100"
                >
                  <option value="stt">Speech-to-Text (Transcription Pool)</option>
                  <option value="llm">Text AI (Summaries & Notes Pool)</option>
                  <option value="stems">AI Stem Separation (Demucs Pool)</option>
                </select>
              </div>

              <div>
                <label htmlFor="provider-select" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Free Provider
                </label>
                <select
                  id="provider-select"
                  value={newProvider}
                  onChange={(e) => handleProviderChange(e.target.value as ProviderId)}
                  className="w-full min-h-[40px] px-3 py-2 text-xs rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100"
                >
                  {PROVIDER_OPTIONS[newPool].map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="key-label" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Key Label (you can add multiple for the same provider)
                </label>
                <input
                  id="key-label"
                  type="text"
                  value={newLabel}
                  onChange={(e) => setNewLabel(e.target.value)}
                  placeholder="e.g. Groq Key #1 or Deepgram Backup"
                  className="w-full min-h-[40px] px-3 py-2 text-xs rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100"
                />
              </div>

              <div>
                <label htmlFor="key-secret" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  API Key {selectedProviderMeta?.optionalKey ? '(optional for public Space)' : '(stored server-side only)'}
                </label>
                <input
                  id="key-secret"
                  type="password"
                  autoComplete="off"
                  value={newApiKey}
                  onChange={(e) => setNewApiKey(e.target.value)}
                  placeholder="Paste provider API key"
                  className="w-full min-h-[40px] px-3 py-2 text-xs font-mono rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100"
                />
              </div>

              {selectedProviderMeta?.needsAccountId && (
                <div>
                  <label htmlFor="cf-account" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Cloudflare Account ID
                  </label>
                  <input
                    id="cf-account"
                    type="text"
                    value={newAccountId}
                    onChange={(e) => setNewAccountId(e.target.value)}
                    placeholder="32-character Cloudflare Account ID"
                    className="w-full min-h-[40px] px-3 py-2 text-xs font-mono rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100"
                  />
                </div>
              )}

              {selectedProviderMeta?.needsUrl && (
                <div>
                  <label htmlFor="custom-url" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    HTTPS Endpoint URL
                  </label>
                  <input
                    id="custom-url"
                    type="url"
                    value={newBaseUrl}
                    onChange={(e) => setNewBaseUrl(e.target.value)}
                    placeholder={
                      newProvider === 'huggingface-demucs'
                        ? 'https://abidlabs-music-separation.hf.space'
                        : 'https://your-provider.example.com/v1'
                    }
                    className="w-full min-h-[40px] px-3 py-2 text-xs font-mono rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100"
                  />
                </div>
              )}

              <div>
                <label htmlFor="key-model" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Model Name
                </label>
                <input
                  id="key-model"
                  type="text"
                  value={newModel}
                  onChange={(e) => setNewModel(e.target.value)}
                  className="w-full min-h-[40px] px-3 py-2 text-xs font-mono rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100"
                />
              </div>

              <button
                type="submit"
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 min-h-[44px] rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-semibold hover:bg-slate-800 dark:hover:bg-white cursor-pointer"
              >
                <Plus className="w-4 h-4" aria-hidden="true" />
                Add to Rotation Pool
              </button>
            </form>
          </div>

          {/* Right: Active Pools Table + Failover Log */}
          <div className="lg:col-span-7 space-y-6">
            {(['stt', 'llm', 'stems'] as PoolType[]).map((pool) => {
              const poolKeys = config.keys
                .filter((k) => k.pool === pool)
                .sort((a, b) => a.priority - b.priority);
              const poolTitle =
                pool === 'stt'
                  ? 'Speech-to-Text (Transcription Pool)'
                  : pool === 'llm'
                    ? 'Text AI (Summaries & Notes Pool)'
                    : 'AI Stem Separation Pool (Optional Demucs)';

              return (
                <div
                  key={pool}
                  className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5"
                >
                  <div className="flex items-center justify-between gap-2 mb-3">
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {poolTitle}
                    </h3>
                    <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                      {poolKeys.length} configured
                    </span>
                  </div>

                  {poolKeys.length === 0 ? (
                    <p className="text-xs text-slate-500 dark:text-slate-400 py-3">
                      No external entries added yet.{' '}
                      {pool === 'stems'
                        ? 'Without a Demucs Space URL, the 8-Channel Stem Mixer runs 100% offline in live Mid/Side + surgical DSP mode.'
                        : 'Optional: Add free provider keys on the left only if turning on Online AI Mode.'}
                    </p>
                  ) : (
                    <div className="divide-y divide-slate-100 dark:divide-slate-800">
                      {poolKeys.map((k, idx) => (
                        <div key={k.id} className="py-3 flex flex-wrap items-center justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                              <span className="text-xs font-mono text-slate-400 tabular-nums">
                                #{idx + 1}
                              </span>
                              <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                                {k.label}
                              </span>
                              <span className={`text-xs font-semibold ${statusTextClass(k.status)}`}>
                                · {statusLabel(k.status)}
                              </span>
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                              <span>{k.provider}</span>
                              <span aria-hidden="true">·</span>
                              <span>{k.maskedKey}</span>
                              {k.model && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span>{k.model}</span>
                                </>
                              )}
                              <span aria-hidden="true">·</span>
                              <span>
                                {k.successCount} ok / {k.failureCount} err
                              </span>
                              {k.lastLatencyMs && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span>{k.lastLatencyMs}ms</span>
                                </>
                              )}
                            </div>
                            {k.lastError && (
                              <p className="mt-1 text-xs text-red-600 dark:text-red-400 truncate">
                                Last error: {k.lastError}
                              </p>
                            )}
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => void handleReorder(k.id, 'up')}
                              disabled={idx === 0}
                              aria-label={`Move ${k.label} up`}
                              className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-30 cursor-pointer"
                            >
                              <ArrowUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleReorder(k.id, 'down')}
                              disabled={idx === poolKeys.length - 1}
                              aria-label={`Move ${k.label} down`}
                              className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-30 cursor-pointer"
                            >
                              <ArrowDown className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={testingId === k.id}
                              onClick={() => void handleTestKey(k.id)}
                              className="px-2.5 py-1.5 min-h-[34px] text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                            >
                              {testingId === k.id ? 'Testing…' : 'Test'}
                            </button>
                            {k.status === 'cooldown' && (
                              <button
                                type="button"
                                onClick={() => void handleResetCooldown(k.id)}
                                aria-label={`Reset cooldown for ${k.label}`}
                                className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg text-amber-600 hover:bg-amber-50 dark:hover:bg-amber-950/40 cursor-pointer"
                              >
                                <RefreshCw className="w-3.5 h-3.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => void handleToggleKey(k.id, !k.enabled)}
                              className="px-2.5 py-1.5 min-h-[34px] text-xs font-medium rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 cursor-pointer"
                            >
                              {k.enabled ? 'Pause' : 'Enable'}
                            </button>
                            {!k.isBuiltIn && (
                              confirmDeleteKeyId === k.id ? (
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteKey(k.id)}
                                  className="px-2 py-1 min-h-[34px] rounded-lg bg-red-600 text-white text-[11px] font-semibold hover:bg-red-700 cursor-pointer"
                                >
                                  Confirm
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteKeyId(k.id)}
                                  aria-label={`Delete ${k.label}`}
                                  className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}

            {/* Recent Failover & Rotation Log */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2 mb-3">
                <Activity className="w-4 h-4 text-blue-600 dark:text-blue-400" aria-hidden="true" />
                Recent Rotation & Health Log
              </h3>
              {config.failoverLogs.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  No requests logged yet. Run a key health test or transcribe a recording to see live rotation telemetry.
                </p>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-64 overflow-y-auto">
                  {config.failoverLogs.map((log) => (
                    <div key={log.id} className="py-2 flex items-center justify-between gap-3 text-xs">
                      <div className="min-w-0">
                        <span className="font-semibold text-slate-800 dark:text-slate-200">
                          {log.keyLabel}
                        </span>
                        <span className="text-slate-500 dark:text-slate-400"> · {log.message}</span>
                      </div>
                      <span className="font-mono tabular-nums text-slate-400 shrink-0">
                        {log.latencyMs}ms
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
          </div>
        </div>
      )}

      {/* SECTION 2: Feature Visibility Matrix */}
      {section === 'features' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 mb-1">
            Global Feature Visibility
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mb-5">
            Changes sync immediately across every office device connected to this server.
          </p>

          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {FEATURE_META.map((item) => (
              <label
                key={item.key}
                className="py-3.5 flex items-center justify-between gap-4 cursor-pointer"
              >
                <div>
                  <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                    {item.label}
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {item.desc}
                  </div>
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

      {/* SECTION 3: Custom One-Click AI Prompt Buttons */}
      {section === 'prompts' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                One-Click Novice AI Buttons
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Customize the plain-English buttons workers click after transcribing a recording.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setPromptsDirty(true);
                  setPromptDrafts((prev) => [
                    ...prev,
                    {
                      id: `custom_${Date.now()}`,
                      label: 'Translate to English',
                      instruction: 'Translate this transcript into clear, natural business English.',
                      enabled: true,
                    },
                  ]);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[38px] rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                Add Button
              </button>
              <button
                type="button"
                onClick={() => void handleSavePrompts()}
                className="inline-flex items-center gap-1.5 px-4 py-2 min-h-[38px] rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 cursor-pointer"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                Save Prompt Buttons
              </button>
            </div>
          </div>

          <div className="space-y-4 pt-2">
            {promptDrafts.map((prompt, idx) => (
              <div
                key={prompt.id}
                className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 space-y-3"
              >
                <div className="flex flex-wrap items-center gap-3">
                  <input
                    type="text"
                    value={prompt.label}
                    aria-label={`Prompt ${idx + 1} button label`}
                    onChange={(e) => {
                      setPromptsDirty(true);
                      setPromptDrafts((prev) =>
                        prev.map((p, i) => (i === idx ? { ...p, label: e.target.value } : p))
                      );
                    }}
                    className="flex-1 min-w-[180px] min-h-[38px] px-3 py-1.5 text-sm font-medium rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                  />
                  <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={prompt.enabled}
                      onChange={(e) => {
                        setPromptsDirty(true);
                        setPromptDrafts((prev) =>
                          prev.map((p, i) => (i === idx ? { ...p, enabled: e.target.checked } : p))
                        );
                      }}
                      className="h-4 w-4 rounded accent-blue-600"
                    />
                    Visible
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setPromptsDirty(true);
                      setPromptDrafts((prev) => prev.filter((_, i) => i !== idx));
                    }}
                    aria-label={`Delete ${prompt.label}`}
                    className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
                <textarea
                  rows={2}
                  value={prompt.instruction}
                  aria-label={`Prompt ${idx + 1} AI instruction`}
                  onChange={(e) => {
                    setPromptsDirty(true);
                    setPromptDrafts((prev) =>
                      prev.map((p, i) => (i === idx ? { ...p, instruction: e.target.value } : p))
                    );
                  }}
                  className="w-full px-3 py-2 text-xs rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-200"
                />
              </div>
            ))}
          </div>
        </div>
      )}

      {/* SECTION 4: Shared Workstation & Safety Policies */}
      {section === 'policies' && (
        <form
          onSubmit={handleSavePolicies}
          className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6 space-y-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Shared Office Rules &amp; Branding
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Configure app name, silence guardrails, retention cleanup, and safe config backup/restore.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  triggerFileDownload(
                    new Blob([exportSafeConfigJson(config)], { type: 'application/json' }),
                    'ntk-settings-safe.json'
                  )
                }
                className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[38px] rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                Export Settings
              </button>
              <button
                type="button"
                onClick={() => importSettingsInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[38px] rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                Import Settings
              </button>
              <input
                ref={importSettingsInputRef}
                type="file"
                accept=".json,application/json"
                onChange={(e) => void handleImportSettingsJson(e)}
                className="hidden"
              />
              <button
                type="submit"
                className="px-4 py-2 min-h-[38px] rounded-xl bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 cursor-pointer"
              >
                Save Policies
              </button>
            </div>
          </div>

          {autoSaveInfo && (
            <div className="rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 p-4 space-y-2.5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-start gap-2.5 min-w-0">
                  <HardDrive className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" aria-hidden="true" />
                  <div className="min-w-0">
                    <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      Local Auto-Save &amp; Power-Outage Recovery
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      Audio is flushed every 2 seconds while recording so sudden power loss never wipes your session.
                    </p>
                  </div>
                </div>
                {autoSaveInfo.canOpenFolder && (
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {onOpenAutoSaveFolder && (
                      <button
                        type="button"
                        onClick={onOpenAutoSaveFolder}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[34px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        <FolderOpen className="w-3.5 h-3.5" aria-hidden="true" />
                        Open Save Folder
                      </button>
                    )}
                    {autoSaveInfo.canChangeFolder && onChangeAutoSaveFolder && (
                      <button
                        type="button"
                        onClick={onChangeAutoSaveFolder}
                        className="px-3 py-1.5 min-h-[34px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        Change Auto-Save Folder
                      </button>
                    )}
                  </div>
                )}
              </div>
              <div className="grid grid-cols-1 gap-1.5 text-[11px] text-slate-600 dark:text-slate-300">
                <div className="truncate">
                  <strong className="text-slate-800 dark:text-slate-100">Finished recordings:</strong>{' '}
                  <span className="font-mono">{autoSaveInfo.recordingsPath}</span>
                </div>
                <div className="truncate">
                  <strong className="text-slate-800 dark:text-slate-100">Live crash/power-outage buffer:</strong>{' '}
                  <span className="font-mono">{autoSaveInfo.livePath}</span>
                </div>
              </div>
              {onRecordingFormatChange && (
                <div className="pt-2 border-t border-slate-200/80 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <label htmlFor="manage-rec-format" className="block text-xs font-semibold text-slate-800 dark:text-slate-100">
                      Default Recording Format
                    </label>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Format, EQ, mic, folder, and playback speed are automatically remembered across restarts.
                    </p>
                  </div>
                  <select
                    id="manage-rec-format"
                    value={recordingFormat}
                    onChange={(e) => onRecordingFormatChange(e.target.value as RecordingFormat)}
                    className="min-h-[36px] px-3 py-1.5 text-xs font-medium rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                  >
                    <option value="mp3">MP3 (.mp3 · Universal)</option>
                    <option value="wav">WAV (.wav · Lossless)</option>
                    <option value="webm">WebM (.webm · Fast Native)</option>
                  </select>
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="pol-name" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                App Title
              </label>
              <input
                id="pol-name"
                type="text"
                value={policyDraft.appName}
                onChange={(e) => {
                  setPoliciesDirty(true);
                  setPolicyDraft({ ...policyDraft, appName: e.target.value });
                }}
                className="w-full min-h-[40px] px-3 py-2 text-sm rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100"
              />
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
                className="w-full min-h-[40px] px-3 py-2 text-sm rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100"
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

            <div className="sm:col-span-2">
              <label htmlFor="pol-greeting" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Office Helper Line
              </label>
              <input
                id="pol-greeting"
                type="text"
                value={policyDraft.officeGreeting}
                onChange={(e) => {
                  setPoliciesDirty(true);
                  setPolicyDraft({ ...policyDraft, officeGreeting: e.target.value });
                }}
                className="w-full min-h-[40px] px-3 py-2 text-sm rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100"
              />
            </div>

            <div>
              <label htmlFor="pol-maxdur" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Max Recording Duration (minutes)
              </label>
              <input
                id="pol-maxdur"
                type="number"
                min={1}
                max={240}
                value={policyDraft.maxDurationMinutes}
                onChange={(e) => {
                  setPoliciesDirty(true);
                  setPolicyDraft({ ...policyDraft, maxDurationMinutes: Number(e.target.value) });
                }}
                className="w-full min-h-[40px] px-3 py-2 text-sm font-mono tabular-nums rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100"
              />
            </div>

            <div>
              <label htmlFor="pol-silence" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Auto-Stop After Prolonged Silence (minutes, 0 = off)
              </label>
              <input
                id="pol-silence"
                type="number"
                min={0}
                max={60}
                value={policyDraft.autoStopSilenceMinutes}
                onChange={(e) => {
                  setPoliciesDirty(true);
                  setPolicyDraft({ ...policyDraft, autoStopSilenceMinutes: Number(e.target.value) });
                }}
                className="w-full min-h-[40px] px-3 py-2 text-sm font-mono tabular-nums rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100"
              />
            </div>

            <div>
              <label htmlFor="pol-retention" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Shared PC Auto-Cleanup Retention
              </label>
              <select
                id="pol-retention"
                value={policyDraft.retentionDays}
                onChange={(e) => {
                  setPoliciesDirty(true);
                  setPolicyDraft({
                    ...policyDraft,
                    retentionDays: Number(e.target.value) as 0 | 1 | 7 | 30,
                  });
                }}
                className="w-full min-h-[40px] px-3 py-2 text-sm rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100"
              >
                <option value={1}>Keep for 24 hours</option>
                <option value={7}>Keep for 7 days (Recommended)</option>
                <option value={30}>Keep for 30 days</option>
                <option value={0}>Keep until manually deleted</option>
              </select>
            </div>

            <div>
              <label htmlFor="pol-cap" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Daily Office AI Quota Cap (0 = unlimited)
              </label>
              <input
                id="pol-cap"
                type="number"
                min={0}
                max={10000}
                value={policyDraft.dailyAiQuotaCap}
                onChange={(e) => {
                  setPoliciesDirty(true);
                  setPolicyDraft({ ...policyDraft, dailyAiQuotaCap: Number(e.target.value) });
                }}
                className="w-full min-h-[40px] px-3 py-2 text-sm font-mono tabular-nums rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100"
              />
            </div>
          </div>

          <label className="flex items-center justify-between gap-3 pt-2 cursor-pointer">
            <span className="text-sm text-slate-700 dark:text-slate-300">
              Show “Save & Clear” button on recordings for shared kiosk handoff
            </span>
            <input
              type="checkbox"
              checked={policyDraft.showSaveAndClear}
              onChange={(e) => {
                setPoliciesDirty(true);
                setPolicyDraft({ ...policyDraft, showSaveAndClear: e.target.checked });
              }}
              className="h-4 w-4 rounded accent-blue-600"
            />
          </label>

          {/* Master Reset & Storage Hygiene with Explicit Confirmation */}
          <div className="pt-5 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
            {confirmReset ? (
              <div className="flex items-center gap-2">
                <span className="text-xs text-slate-600 dark:text-slate-300">Reset all rules &amp; defaults?</span>
                <button
                  type="button"
                  onClick={() => void handleResetDefaults()}
                  className="px-3 py-1.5 min-h-[36px] rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-semibold cursor-pointer"
                >
                  Confirm Reset
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmReset(false)}
                  className="px-2.5 py-1.5 min-h-[36px] rounded-lg border border-slate-200 dark:border-slate-700 text-xs text-slate-600 dark:text-slate-300 cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmReset(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[40px] rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                Reset Console Defaults
              </button>
            )}

            {confirmWipe ? (
              <div className="flex items-center gap-2">
                <span className="text-xs text-red-600 dark:text-red-400">Delete all saved recordings?</span>
                <button
                  type="button"
                  onClick={() => {
                    onClearLocalStorage();
                    setConfirmWipe(false);
                    setFeedback({ type: 'ok', text: 'All shared browser recordings wiped.' });
                  }}
                  className="px-3 py-1.5 min-h-[36px] rounded-lg bg-red-600 text-white text-xs font-semibold hover:bg-red-700 cursor-pointer"
                >
                  Confirm Wipe
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmWipe(false)}
                  className="px-2.5 py-1.5 min-h-[36px] rounded-lg border border-slate-200 dark:border-slate-700 text-xs text-slate-600 dark:text-slate-300 cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmWipe(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[40px] rounded-lg border border-red-200 dark:border-red-900 text-xs font-semibold text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                Wipe Shared Browser Recordings
              </button>
            )}
          </div>
        </form>
      )}
    </div>
  );
};
