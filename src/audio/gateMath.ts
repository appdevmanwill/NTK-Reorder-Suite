export interface GateState {
  isOpen: boolean;
  smoothedDb: number;
  holdRemainingSec: number;
}

export interface GateStepResult {
  targetGain: number;
  timeConstant: number;
  isOpen: boolean;
  smoothedDb: number;
}

const CLOSED_GAIN = 0.22; // ~ -13 dB gentle floor so pauses sound natural without abrupt cutoffs
const HYSTERESIS_DB = 6;
const HOLD_SEC = 0.28;

export function createGateState(): GateState {
  return {
    isOpen: false,
    smoothedDb: -60,
    holdRemainingSec: 0,
  };
}

/**
 * Smooth RMS-envelope noise gate with hysteresis and hold timer.
 * Prevents syllable-gap chatter and abrupt volume pumping during live monitoring.
 */
export function stepSmoothNoiseGate(
  state: GateState,
  inputDb: number,
  options: { enabled: boolean; thresholdDb: number; dtSec: number }
): GateStepResult {
  const dt = Math.max(0.001, Math.min(0.25, options.dtSec));
  const safeDb = Number.isFinite(inputDb) ? Math.max(-90, Math.min(0, inputDb)) : -60;

  // Asymmetric RMS envelope: fast attack (~15 ms), gentle release (~120 ms)
  const coeff =
    safeDb > state.smoothedDb
      ? 1 - Math.exp(-dt / 0.015)
      : 1 - Math.exp(-dt / 0.12);
  state.smoothedDb = state.smoothedDb + (safeDb - state.smoothedDb) * coeff;

  if (!options.enabled) {
    state.isOpen = true;
    state.holdRemainingSec = HOLD_SEC;
    return {
      targetGain: 1.0,
      timeConstant: 0.03,
      isOpen: true,
      smoothedDb: state.smoothedDb,
    };
  }

  const openThreshold = options.thresholdDb;
  const closeThreshold = openThreshold - HYSTERESIS_DB;

  if (state.smoothedDb >= openThreshold) {
    state.isOpen = true;
    state.holdRemainingSec = HOLD_SEC;
    return {
      targetGain: 1.0,
      timeConstant: 0.012,
      isOpen: true,
      smoothedDb: state.smoothedDb,
    };
  }

  if (state.isOpen) {
    if (state.smoothedDb >= closeThreshold) {
      state.holdRemainingSec = Math.max(state.holdRemainingSec, HOLD_SEC * 0.5);
      return {
        targetGain: 1.0,
        timeConstant: 0.025,
        isOpen: true,
        smoothedDb: state.smoothedDb,
      };
    }
    state.holdRemainingSec = Math.max(0, state.holdRemainingSec - dt);
    if (state.holdRemainingSec > 0) {
      return {
        targetGain: 1.0,
        timeConstant: 0.025,
        isOpen: true,
        smoothedDb: state.smoothedDb,
      };
    }
    state.isOpen = false;
  }

  return {
    targetGain: CLOSED_GAIN,
    timeConstant: 0.14,
    isOpen: false,
    smoothedDb: state.smoothedDb,
  };
}
