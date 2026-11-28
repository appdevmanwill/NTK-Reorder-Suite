export type VoxStatus = 'recording' | 'auto-paused';

export interface VoxState {
  status: VoxStatus;
  silentSec: number;
  activeSpeechSec: number;
}

export interface VoxStepResult {
  status: VoxStatus;
  changed: boolean;
  action: 'none' | 'auto-pause' | 'auto-resume';
  silentSec: number;
}

const RESUME_HYSTERESIS_DB = 3.5;
const RESUME_CONFIRM_SEC = 0.07;

export function createVoxState(): VoxState {
  return {
    status: 'recording',
    silentSec: 0,
    activeSpeechSec: 0,
  };
}

/**
 * Voice-Activated Auto-Pause / Auto-Resume (VOX) state machine.
 * - Transitions `recording` -> `auto-paused` after `silenceDelaySec` continuously below `thresholdDb`.
 * - Resumes `auto-paused` -> `recording` as soon as audio exceeds `thresholdDb + 3.5 dB` for 70 ms.
 * - Never overrides a manual pause (`manualPaused: true`).
 */
export function stepVoxAutoPause(
  state: VoxState,
  inputDb: number,
  options: {
    enabled: boolean;
    manualPaused: boolean;
    thresholdDb: number;
    silenceDelaySec: number;
    dtSec: number;
  }
): VoxStepResult {
  const dt = Math.max(0.001, Math.min(0.25, options.dtSec));
  if (!options.enabled || options.manualPaused) {
    if (!options.enabled && state.status === 'auto-paused') {
      state.status = 'recording';
      state.silentSec = 0;
      state.activeSpeechSec = 0;
      return { status: 'recording', changed: !options.manualPaused, action: options.manualPaused ? 'none' : 'auto-resume', silentSec: 0 };
    }
    return { status: state.status, changed: false, action: 'none', silentSec: state.silentSec };
  }

  const safeDb = Number.isFinite(inputDb) ? inputDb : -60;
  const threshold = Math.max(-65, Math.min(-20, options.thresholdDb));
  const silenceDelay = Math.max(1, Math.min(30, options.silenceDelaySec));

  if (state.status === 'recording') {
    if (safeDb < threshold) {
      state.silentSec += dt;
      state.activeSpeechSec = 0;
      if (state.silentSec >= silenceDelay) {
        state.status = 'auto-paused';
        return {
          status: 'auto-paused',
          changed: true,
          action: 'auto-pause',
          silentSec: state.silentSec,
        };
      }
    } else {
      state.silentSec = 0;
      state.activeSpeechSec += dt;
    }
    return { status: state.status, changed: false, action: 'none', silentSec: state.silentSec };
  }

  // Currently auto-paused: watch for sound above threshold + hysteresis
  if (safeDb >= threshold + RESUME_HYSTERESIS_DB) {
    state.activeSpeechSec += dt;
    if (state.activeSpeechSec >= RESUME_CONFIRM_SEC) {
      state.status = 'recording';
      state.silentSec = 0;
      state.activeSpeechSec = 0;
      return {
        status: 'recording',
        changed: true,
        action: 'auto-resume',
        silentSec: 0,
      };
    }
  } else {
    state.activeSpeechSec = 0;
  }

  return { status: 'auto-paused', changed: false, action: 'none', silentSec: state.silentSec };
}
