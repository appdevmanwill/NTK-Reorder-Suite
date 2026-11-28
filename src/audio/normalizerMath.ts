export interface AutoNormalizerState {
  currentGain: number;
  smoothedSpeechDb: number;
  lastActiveAtSec: number;
  elapsedSec: number;
}

export interface AutoNormalizerStepResult {
  targetGain: number;
  gainDb: number;
  timeConstant: number;
  active: boolean;
  lufsEstimate: number;
}

const MIN_GAIN_DB = -9;
const MAX_GAIN_DB = 10;
const SPEECH_FLOOR_DB = -52;

function dbToLinear(db: number): number {
  return Math.pow(10, db / 20);
}

function linearToDb(gain: number): number {
  if (!Number.isFinite(gain) || gain <= 0.0001) return -60;
  return 20 * Math.log10(gain);
}

export function createNormalizerState(): AutoNormalizerState {
  return {
    currentGain: 1,
    smoothedSpeechDb: -24,
    lastActiveAtSec: 0,
    elapsedSec: 0,
  };
}

/**
 * Smooth real-time loudness regulator (Auto-Normalizer) inspired by broadcast AGC/LUFS leveling.
 * - Ignores room silence below -52 dBFS so fan/hiss noise is never boosted during pauses.
 * - Rides gain smoothly toward `targetDb` (e.g. -18 dBFS) between -9 dB and +10 dB.
 */
export function stepAutoNormalizer(
  state: AutoNormalizerState,
  inputDb: number,
  options: { enabled: boolean; targetDb?: number; dtSec: number }
): AutoNormalizerStepResult {
  const dt = Math.max(0.001, Math.min(0.25, options.dtSec));
  state.elapsedSec += dt;

  const safeDb = Number.isFinite(inputDb) ? Math.max(-90, Math.min(0, inputDb)) : -60;

  if (!options.enabled) {
    state.currentGain = 1;
    return {
      targetGain: 1,
      gainDb: 0,
      timeConstant: 0.08,
      active: false,
      lufsEstimate: Math.round(safeDb),
    };
  }

  const targetDb = Math.max(-28, Math.min(-10, options.targetDb ?? -18));

  // Ignore pure silence / background room floor so pauses stay quiet
  if (safeDb < SPEECH_FLOOR_DB) {
    // Slowly drift back toward unity (1.0x) only after prolonged silence (>8s)
    if (state.elapsedSec - state.lastActiveAtSec > 8) {
      const drift = 1 - Math.exp(-dt / 3.0);
      state.currentGain = state.currentGain + (1 - state.currentGain) * drift;
    }
    const gDb = Math.round(linearToDb(state.currentGain) * 10) / 10;
    return {
      targetGain: state.currentGain,
      gainDb: gDb,
      timeConstant: 0.25,
      active: false,
      lufsEstimate: Math.round(state.smoothedSpeechDb),
    };
  }

  state.lastActiveAtSec = state.elapsedSec;

  // Fast attack (~180 ms) for loud bursts, gentler integration (~550 ms) for speech loudness
  const envRate =
    safeDb > state.smoothedSpeechDb
      ? 1 - Math.exp(-dt / 0.18)
      : 1 - Math.exp(-dt / 0.55);
  state.smoothedSpeechDb = state.smoothedSpeechDb + (safeDb - state.smoothedSpeechDb) * envRate;

  const neededDb = Math.max(MIN_GAIN_DB, Math.min(MAX_GAIN_DB, targetDb - state.smoothedSpeechDb));
  const desiredGain = dbToLinear(neededDb);

  // Smooth gain riding avoids any pumping artifacts in live headphones
  const gainCoeff =
    desiredGain < state.currentGain
      ? 1 - Math.exp(-dt / 0.14)
      : 1 - Math.exp(-dt / 0.65);
  state.currentGain = state.currentGain + (desiredGain - state.currentGain) * gainCoeff;

  const gDb = Math.round(linearToDb(state.currentGain) * 10) / 10;
  return {
    targetGain: state.currentGain,
    gainDb: gDb,
    timeConstant: desiredGain < state.currentGain ? 0.08 : 0.22,
    active: true,
    lufsEstimate: Math.round(state.smoothedSpeechDb),
  };
}
