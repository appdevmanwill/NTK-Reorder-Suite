import type {
  EqBand,
  EqSettings,
  RecordingFormat,
  RecordingItem,
  StudioPresetId,
  UserPreferences,
} from '../types';
import { clampEqGain, createStudioPreset, STUDIO_PRESETS } from '../audio/audioMath';

const USER_PREFS_KEY = 'ntk_user_prefs_v1';
const VALID_FORMATS: RecordingFormat[] = ['mp3', 'wav', 'webm'];
const VALID_FOLDERS: RecordingItem['folder'][] = ['General', 'Meetings', 'Interviews', 'Voice Notes'];
const VALID_SPEEDS = [1, 1.25, 1.5, 2];

export function createDefaultUserPreferences(): UserPreferences {
  return {
    recordingFormat: 'mp3',
    eqSettings: createStudioPreset('office-voice'),
    selectedDeviceId: '',
    defaultFolder: 'General',
    workerTag: '',
    liveDictationEnabled: false,
    playbackRate: 1,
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

export function normalizeUserPreferences(raw?: Partial<UserPreferences> | null): UserPreferences {
  const defaults = createDefaultUserPreferences();
  if (!raw || typeof raw !== 'object') return defaults;

  const recordingFormat: RecordingFormat = VALID_FORMATS.includes(
    raw.recordingFormat as RecordingFormat
  )
    ? (raw.recordingFormat as RecordingFormat)
    : defaults.recordingFormat;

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
    eqSettings: normalizeEqSettings(raw.eqSettings),
    selectedDeviceId: typeof raw.selectedDeviceId === 'string' ? raw.selectedDeviceId : '',
    defaultFolder,
    workerTag: typeof raw.workerTag === 'string' ? raw.workerTag.slice(0, 80) : '',
    liveDictationEnabled: Boolean(raw.liveDictationEnabled),
    playbackRate,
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
