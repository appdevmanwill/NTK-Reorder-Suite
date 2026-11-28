export type PoolType = 'stt' | 'llm' | 'stems';

export type STTProviderId =
  | 'gemini-builtin'
  | 'gemini-api'
  | 'groq'
  | 'openrouter'
  | 'mistral'
  | 'cloudflare-ai'
  | 'assemblyai'
  | 'deepgram'
  | 'local-whisper'
  | 'local-openai'
  | 'custom-openai';

export type LLMProviderId =
  | 'gemini-builtin'
  | 'gemini-api'
  | 'groq'
  | 'openrouter'
  | 'cerebras'
  | 'cloudflare-ai'
  | 'mistral'
  | 'local-ollama'
  | 'local-openai'
  | 'custom-openai';

export type StemProviderId = 'huggingface-demucs' | 'custom-stem-api';

export type ProviderId = STTProviderId | LLMProviderId | StemProviderId;

export type RotationStrategy = 'round-robin' | 'priority';

export type KeyHealthStatus = 'ready' | 'cooldown' | 'error' | 'disabled';

export type ThemeMode = 'system' | 'light' | 'dark';

export type RecordingFormat = 'mp3' | 'wav' | 'webm';

export type RecordingBitrateKbps = 64 | 96 | 128 | 192 | 320;

export type EqVisualStyle = 'knobs' | 'faders' | 'curve' | 'simple' | 'rack' | 'classic';

export type VisualizerStyle = 'waveform' | 'spectrum' | 'vu' | 'oscilloscope' | 'radial' | 'minimal';

export type DeleteBehavior = 'ask' | 'app-only' | 'app-and-disk';

export interface PanelVisibility {
  volumeBar: boolean;
  sessionDetails: boolean;
  equalizer: boolean;
  liveMixer: boolean;
  library: boolean;
}

export interface CustomStudioPreset {
  id: string;
  name: string;
  eqSettings: EqSettings;
  stemLevels: StemLevels;
  createdAt: number;
}

export interface LocalAiKeyEntry {
  id: string;
  pool: PoolType;
  provider: ProviderId;
  label: string;
  apiKey: string;
  maskedKey: string;
  accountId?: string;
  model?: string;
  baseUrl?: string;
  enabled: boolean;
  createdAt: number;
  lastError?: string | null;
}

export interface DetectedLocalModel {
  engine: 'ollama' | 'lmstudio' | 'localai' | 'whisper-server' | 'whisper-cli';
  name: string;
  endpoint: string;
  capabilities: Array<'stt' | 'llm'>;
  status: 'ready' | 'available';
  detail?: string;
}

export interface UserPreferences {
  recordingFormat: RecordingFormat;
  recordingBitrateKbps: RecordingBitrateKbps;
  eqSettings: EqSettings;
  eqStyle: EqVisualStyle;
  visualizerStyle: VisualizerStyle;
  liveStemLevels: StemLevels;
  selectedDeviceId: string;
  defaultFolder: RecordingItem['folder'];
  workerTag: string;
  liveDictationEnabled: boolean;
  playbackRate: number;
  compactMode: boolean;
  alwaysOnTop: boolean;
  voxAutoPauseEnabled: boolean;
  voxThresholdDb: number;
  voxSilenceDelaySec: number;
  deleteBehavior: DeleteBehavior;
  panels: PanelVisibility;
  customPresets: CustomStudioPreset[];
  profiles: string[];
  activeProfile: string;
}

export interface ConfigAuditEntry {
  id: string;
  timestamp: number;
  action: string;
  summary: string;
}

export interface MaskedKeyEntry {
  id: string;
  pool: PoolType;
  provider: ProviderId;
  label: string;
  maskedKey: string;
  isBuiltIn?: boolean;
  accountId?: string;
  model?: string;
  baseUrl?: string;
  enabled: boolean;
  priority: number;
  status: KeyHealthStatus;
  cooldownUntil: number | null;
  lastError: string | null;
  lastTestedAt: number | null;
  lastLatencyMs: number | null;
  avgLatencyMs: number | null;
  recentLatencies: number[];
  successCount: number;
  failureCount: number;
  dailyQuotaUsed: number;
  dailyQuotaLimit: number;
  dailyQuotaDate: string;
}

export interface ProviderQuotaSummary {
  provider: ProviderId;
  pools: PoolType[];
  keyCount: number;
  readyCount: number;
  cooldownCount: number;
  errorCount: number;
  pausedCount: number;
  totalSuccess: number;
  totalFailure: number;
  avgLatencyMs: number | null;
  dailyQuotaUsed: number;
  dailyQuotaLimit: number;
  quotaPercent: number;
}

export interface SeparatedStems {
  vocalsUrl: string;
  drumsUrl: string;
  bassUrl: string;
  otherUrl: string;
  pianoUrl?: string;
  guitarUrl?: string;
  stemCount?: 4 | 6;
  spaceUrl: string;
  providerUsed: string;
  separatedAt: number;
}

export interface FailoverLogEntry {
  id: string;
  timestamp: number;
  pool: PoolType;
  keyLabel: string;
  provider: ProviderId;
  outcome: 'success' | 'failover' | 'error';
  message: string;
  latencyMs: number;
}

export interface AIPromptButton {
  id: string;
  label: string;
  instruction: string;
  enabled: boolean;
}

export interface FeatureFlags {
  aiModeEnabled: boolean;
  showAdvancedToggle: boolean;
  liveEqualizer: boolean;
  callAudioCapture: boolean;
  audioTrimmer: boolean;
  momentFlags: boolean;
  stemMixer: boolean;
  voiceOverLayering: boolean;
  multiFormatExport: boolean;
  optionalProfiles: boolean;
  localBrowserTranscription: boolean;
  noiseCleanupDefault: boolean;
  aiButtonsEnabled: boolean;
}

export interface OfficePolicies {
  appName: string;
  officeGreeting: string;
  defaultLanguage: string;
  nonStopRecording: boolean;
  maxDurationMinutes: number;
  autoStopSilenceMinutes: number;
  retentionDays: 0 | 1 | 7 | 30;
  showSaveAndClear: boolean;
  dailyAiQuotaCap: number;
  rotationStrategy: RotationStrategy;
}

export interface PublicAppConfig {
  policies: OfficePolicies;
  features: FeatureFlags;
  aiPrompts: AIPromptButton[];
  keys: MaskedKeyEntry[];
  failoverLogs: FailoverLogEntry[];
  dailyAiUsage: {
    date: string;
    count: number;
    cap: number;
  };
  geminiServerConfigured: boolean;
  adminTokenRequired?: boolean;
  auditLogs?: ConfigAuditEntry[];
}

export interface EqBand {
  id: string;
  freq: number;
  label: string;
  role: string;
  type: BiquadFilterType;
  gain: number;
}

export type StudioPresetId =
  | 'office-voice'
  | 'cut-rumble'
  | 'soften-instruments'
  | 'broadcast'
  | 'flat';

export interface EqSettings {
  preset: StudioPresetId;
  bands: EqBand[];
  inputGain: number;
  noiseGateThreshold: number;
  noiseGateEnabled: boolean;
  compressorEnabled: boolean;
  autoNormalizerEnabled: boolean;
  normalizerTargetDb: number;
  bypassProcessing?: boolean;
  bakeLiveEq: boolean;
  headphoneMonitor: boolean;
  monitorVolume?: number;
  autoGainControl: boolean;
}

export interface Bookmark {
  id: string;
  timeSec: number;
  note: string;
}

export interface TranscriptSegment {
  startSec: number;
  endSec: number;
  text: string;
  speaker?: string;
}

export interface AIResultItem {
  promptId: string;
  label: string;
  output: string;
  providerUsed: string;
  createdAt: number;
}

export type SoundChannelKey =
  | 'leadVoice'
  | 'backupVoice'
  | 'drums'
  | 'bass'
  | 'keyboard'
  | 'trumpet'
  | 'guitar'
  | 'other';

export interface StemLevels {
  leadVoice: number;
  backupVoice: number;
  drums: number;
  bass: number;
  keyboard: number;
  trumpet: number;
  guitar: number;
  other: number;
  /** Legacy 4-stem alias kept optional for older saved IndexedDB recordings */
  vocals?: number;
}

export interface RecordingItem {
  id: string;
  title: string;
  workerTag: string;
  profileName?: string;
  folder: 'General' | 'Meetings' | 'Interviews' | 'Voice Notes';
  createdAt: number;
  durationSec: number;
  mimeType: string;
  sizeBytes: number;
  audioBlob: Blob;
  rawAudioBlob?: Blob;
  trimStartSec: number;
  trimEndSec: number;
  bookmarks: Bookmark[];
  transcriptText: string;
  transcriptSegments: TranscriptSegment[];
  transcriptProvider?: string;
  aiResults: AIResultItem[];
  eqSnapshot?: EqSettings;
  stemLevels?: StemLevels;
  localFilePath?: string;
  storageMode?: 'disk' | 'indexeddb';
  pendingDiskDelete?: boolean;
  clipEvents?: number[];
  recordingBitrateKbps?: number;
  deletedAt: number | null;
  isDemo?: boolean;
}

export type ActiveView = 'recorder' | 'library' | 'manage' | 'deploy';
