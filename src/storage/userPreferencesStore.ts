import type {
  CustomStudioPreset,
  DeleteBehavior,
  EqBand,
  EqSettings,
  EqVisualStyle,
  PanelVisibility,
  RecordingBitrateKbps,
  RecordingFormat,
  RecordingItem,
  StudioPresetId,
  UserPreferences,
  VisualizerStyle,
} from '../types';
import { clampEqGain, createStudioPreset, STUDIO_PRESETS } from '../audio/audioMath';
import { DEFAULT_STEM_LEVELS, normalizeStemLevels } from '../audio/stemMixerEngine';

const USER_PREFS_KEY = 'ntk_user_prefs_v1';
const VALID_FORMATS: RecordingFormat[] = ['mp3', 'wav', 'webm'];
const VALID_BITRATES: RecordingBitrateKbps[] = [64, 96, 128, 192, 320];
const VALID_EQ_STYLES: EqVisualStyle[] = ['knobs', 'faders', 'curve', 'simple', 'rack', 'classic'];
const VALID_VIZ_STYLES: VisualizerStyle[] = ['waveform', 'spectrum', 'vu', 'oscilloscope', 'radial', 'minimal'];
const VALID_DELETE_BEHAVIORS: DeleteBehavior[] = ['ask', 'app-only', 'app-and-disk'];
const VALID_FOLDERS: RecordingItem['folder'][] = ['General', 'Meetings', 'Interviews', 'Voice Notes'];
const VALID_SPEEDS = [1, 1.25, 1.5, 2];

export function createDefaultUserPreferences(): UserPreferences {
  return {
    recordingFormat: 'mp3',
    recordingBitrateKbps: 128,
    eqSettings: createStudioPreset('office-voice'),
    eqStyle: 'knobs',
    visualizerStyle: 'waveform',
    liveStemLevels: { ...DEFAULT_STEM_LEVELS },
    selectedDeviceId: '',
    defaultFolder: 'General',
    workerTag: '',
    liveDictationEnabled: false,
    playbackRate: 1,
    compactMode: false,
    alwaysOnTop: false,
    voxAutoPauseEnabled: false,
    voxThresholdDb: -44,
    voxSilenceDelaySec: 4,
    deleteBehavior: 'ask',
    panels: {
      volumeBar: false,
      sessionDetails: false,
      equalizer: false,
      liveMixer: false,
      library: true,
    },
    customPresets: [],
    profiles: ['All', 'Front Desk', 'Operations', 'Management'],
    activeProfile: 'All',
  };
}

function normalizeEqSettings(raw?: Partial<EqSettings> | null): EqSettings {
  const presetId: StudioPresetId =
    raw?.preset && raw.preset in STUDIO_PRESETS ? raw.preset : 'office-voice';
  const base = createStudioPreset(presetId);
  if (!raw || typeof raw !== 'object') return base;

  let bands: EqBand[] = base.bands;
  if (Array.isArray(raw.bands) && raw.bands.length === base.bands.length) {
    bands = base.bands.map((b, idx) => {
      const candidate = raw.bands?.[idx];
      const gain =
        candidate && typeof candidate.gain === 'number' ? clampEqGain(candidate.gain) : b.gain;
      return { ...b, gain };
    });
  }

  return {
    preset: presetId,
    bands,
    inputGain:
      typeof raw.inputGain === 'number' && Number.isFinite(raw.inputGain)
        ? Math.max(0.2, Math.min(3.0, raw.inputGain))
        : base.inputGain,
    noiseGateThreshold:
      typeof raw.noiseGateThreshold === 'number' && Number.isFinite(raw.noiseGateThreshold)
        ? Math.max(-68, Math.min(-20, raw.noiseGateThreshold))
        : base.noiseGateThreshold,
    noiseGateEnabled:
      typeof raw.noiseGateEnabled === 'boolean' ? raw.noiseGateEnabled : base.noiseGateEnabled,
    compressorEnabled:
      typeof raw.compressorEnabled === 'boolean' ? raw.compressorEnabled : base.compressorEnabled,
    autoNormalizerEnabled:
      typeof raw.autoNormalizerEnabled === 'boolean'
        ? raw.autoNormalizerEnabled
        : base.autoNormalizerEnabled,
    normalizerTargetDb:
      typeof raw.normalizerTargetDb === 'number' && Number.isFinite(raw.normalizerTargetDb)
        ? Math.max(-28, Math.min(-10, raw.normalizerTargetDb))
        : base.normalizerTargetDb,
    bypassProcessing: Boolean(raw.bypassProcessing),
    bakeLiveEq: typeof raw.bakeLiveEq === 'boolean' ? raw.bakeLiveEq : base.bakeLiveEq,
    headphoneMonitor:
      typeof raw.headphoneMonitor === 'boolean' ? raw.headphoneMonitor : base.headphoneMonitor,
    monitorVolume:
      typeof raw.monitorVolume === 'number' && Number.isFinite(raw.monitorVolume)
        ? Math.max(0, Math.min(1.2, raw.monitorVolume))
        : base.monitorVolume,
    autoGainControl:
      typeof raw.autoGainControl === 'boolean' ? raw.autoGainControl : base.autoGainControl,
  };
}

function normalizePanels(raw?: Partial<PanelVisibility> | null): PanelVisibility {
  const def = createDefaultUserPreferences().panels;
  if (!raw || typeof raw !== 'object') return def;
  return {
    volumeBar: typeof raw.volumeBar === 'boolean' ? raw.volumeBar : def.volumeBar,
    sessionDetails: typeof raw.sessionDetails === 'boolean' ? raw.sessionDetails : def.sessionDetails,
    equalizer: typeof raw.equalizer === 'boolean' ? raw.equalizer : def.equalizer,
    liveMixer: typeof raw.liveMixer === 'boolean' ? raw.liveMixer : def.liveMixer,
    library: typeof raw.library === 'boolean' ? raw.library : def.library,
  };
}

function normalizeCustomPresets(raw?: CustomStudioPreset[] | null): CustomStudioPreset[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string' && p.name.trim())
    .slice(0, 16)
    .map((p) => ({
      id: p.id.slice(0, 48),
      name: p.name.trim().slice(0, 48),
      eqSettings: normalizeEqSettings(p.eqSettings),
      stemLevels: normalizeStemLevels(p.stemLevels),
      createdAt: typeof p.createdAt === 'number' ? p.createdAt : Date.now(),
    }));
}

export function normalizeUserPreferences(raw?: Partial<UserPreferences> | null): UserPreferences {
  const defaults = createDefaultUserPreferences();
  if (!raw || typeof raw !== 'object') return defaults;

  const recordingFormat: RecordingFormat = VALID_FORMATS.includes(
    raw.recordingFormat as RecordingFormat
  )
    ? (raw.recordingFormat as RecordingFormat)
    : defaults.recordingFormat;

  const recordingBitrateKbps: RecordingBitrateKbps = VALID_BITRATES.includes(
    raw.recordingBitrateKbps as RecordingBitrateKbps
  )
    ? (raw.recordingBitrateKbps as RecordingBitrateKbps)
    : defaults.recordingBitrateKbps;

  const eqStyle: EqVisualStyle = VALID_EQ_STYLES.includes(raw.eqStyle as EqVisualStyle)
    ? (raw.eqStyle as EqVisualStyle)
    : defaults.eqStyle;

  const visualizerStyle: VisualizerStyle = VALID_VIZ_STYLES.includes(
    raw.visualizerStyle as VisualizerStyle
  )
    ? (raw.visualizerStyle as VisualizerStyle)
    : defaults.visualizerStyle;

  const deleteBehavior: DeleteBehavior = VALID_DELETE_BEHAVIORS.includes(
    raw.deleteBehavior as DeleteBehavior
  )
    ? (raw.deleteBehavior as DeleteBehavior)
    : defaults.deleteBehavior;

  const defaultFolder: RecordingItem['folder'] = VALID_FOLDERS.includes(
    raw.defaultFolder as RecordingItem['folder']
  )
    ? (raw.defaultFolder as RecordingItem['folder'])
    : defaults.defaultFolder;

  const playbackRate =
    typeof raw.playbackRate === 'number' && VALID_SPEEDS.includes(raw.playbackRate)
      ? raw.playbackRate
      : defaults.playbackRate;

  const profiles =
    Array.isArray(raw.profiles) && raw.profiles.length > 0
      ? Array.from(
          new Set(
            raw.profiles
              .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
              .map((p) => p.trim().slice(0, 40))
          )
        )
      : defaults.profiles;
  if (!profiles.includes('All')) {
    profiles.unshift('All');
  }

  const activeProfile =
    typeof raw.activeProfile === 'string' && profiles.includes(raw.activeProfile)
      ? raw.activeProfile
      : 'All';

  return {
    recordingFormat,
    recordingBitrateKbps,
    eqSettings: normalizeEqSettings(raw.eqSettings),
    eqStyle,
    visualizerStyle,
    liveStemLevels: normalizeStemLevels(raw.liveStemLevels),
    selectedDeviceId: typeof raw.selectedDeviceId === 'string' ? raw.selectedDeviceId : '',
    defaultFolder,
    workerTag: typeof raw.workerTag === 'string' ? raw.workerTag.slice(0, 80) : '',
    liveDictationEnabled: Boolean(raw.liveDictationEnabled),
    playbackRate,
    compactMode: Boolean(raw.compactMode),
    alwaysOnTop: Boolean(raw.alwaysOnTop),
    voxAutoPauseEnabled: Boolean(raw.voxAutoPauseEnabled),
    voxThresholdDb:
      typeof raw.voxThresholdDb === 'number' && Number.isFinite(raw.voxThresholdDb)
        ? Math.max(-65, Math.min(-20, raw.voxThresholdDb))
        : defaults.voxThresholdDb,
    voxSilenceDelaySec:
      typeof raw.voxSilenceDelaySec === 'number' && Number.isFinite(raw.voxSilenceDelaySec)
        ? Math.max(1, Math.min(30, Math.round(raw.voxSilenceDelaySec)))
        : defaults.voxSilenceDelaySec,
    deleteBehavior,
    panels: normalizePanels(raw.panels),
    customPresets: normalizeCustomPresets(raw.customPresets),
    profiles,
    activeProfile,
  };
}

export function loadUserPreferences(): UserPreferences {
  if (typeof window === 'undefined' || !window.localStorage) {
    return createDefaultUserPreferences();
  }
  try {
    const raw = window.localStorage.getItem(USER_PREFS_KEY);
    if (!raw) return createDefaultUserPreferences();
    return normalizeUserPreferences(JSON.parse(raw) as Partial<UserPreferences>);
  } catch {
    return createDefaultUserPreferences();
  }
}

export function saveUserPreferences(prefs: UserPreferences): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    const normalized = normalizeUserPreferences(prefs);
    window.localStorage.setItem(USER_PREFS_KEY, JSON.stringify(normalized));
  } catch {
    // Ignore storage quota or private mode restrictions
  }
}

export function updateUserPreferences(patch: Partial<UserPreferences>): UserPreferences {
  const current = loadUserPreferences();
  const next = normalizeUserPreferences({ ...current, ...patch });
  saveUserPreferences(next);
  return next;
}
