import type { SoundChannelKey, StemLevels } from '../types';

export interface SoundChannelMeta {
  key: SoundChannelKey;
  label: string;
  shortLabel: string;
  category: 'voice' | 'rhythm' | 'instrument';
  hint: string;
  aiStemSource: 'vocals-mid' | 'vocals-side' | 'drums' | 'bass' | 'piano' | 'other-brass' | 'guitar' | 'other';
}

export const SOUND_CHANNELS: SoundChannelMeta[] = [
  {
    key: 'leadVoice',
    label: 'Lead Voice',
    shortLabel: 'Voice',
    category: 'voice',
    hint: 'Center vocal & main speaker (Mid · 300 Hz – 3.4 kHz)',
    aiStemSource: 'vocals-mid',
  },
  {
    key: 'backupVoice',
    label: 'Backup Voice',
    shortLabel: 'Backup',
    category: 'voice',
    hint: 'Stereo harmonies & choir voices (Side · 400 Hz – 4.2 kHz)',
    aiStemSource: 'vocals-side',
  },
  {
    key: 'drums',
    label: 'Drums',
    shortLabel: 'Drums',
    category: 'rhythm',
    hint: 'Kick punch, snare body & hi-hat percussion',
    aiStemSource: 'drums',
  },
  {
    key: 'bass',
    label: 'Bass',
    shortLabel: 'Bass',
    category: 'rhythm',
    hint: 'Bass guitar & deep sub-low foundation (< 150 Hz)',
    aiStemSource: 'bass',
  },
  {
    key: 'keyboard',
    label: 'Keyboard / Piano',
    shortLabel: 'Keyboard',
    category: 'instrument',
    hint: 'Piano keys, organ & warm synth chords (320 Hz – 1.4 kHz)',
    aiStemSource: 'piano',
  },
  {
    key: 'trumpet',
    label: 'Trumpet / Brass',
    shortLabel: 'Trumpet',
    category: 'instrument',
    hint: 'Horns, trumpet & bright brass resonance (2.0 – 4.4 kHz)',
    aiStemSource: 'other-brass',
  },
  {
    key: 'guitar',
    label: 'Guitar',
    shortLabel: 'Guitar',
    category: 'instrument',
    hint: 'Acoustic & electric guitar mid-upper strings (850 Hz – 2.5 kHz)',
    aiStemSource: 'guitar',
  },
  {
    key: 'other',
    label: 'Other / Room',
    shortLabel: 'Other',
    category: 'instrument',
    hint: 'Strings, cymbals & upper room ambience (> 5.2 kHz)',
    aiStemSource: 'other',
  },
];

export const DEFAULT_STEM_LEVELS: StemLevels = {
  leadVoice: 1,
  backupVoice: 1,
  drums: 1,
  bass: 1,
  keyboard: 1,
  trumpet: 1,
  guitar: 1,
  other: 1,
};

export interface SoundMixPreset {
  id: string;
  label: string;
  levels: StemLevels;
}

export const SOUND_MIX_PRESETS: SoundMixPreset[] = [
  {
    id: 'balanced',
    label: 'All 100%',
    levels: { ...DEFAULT_STEM_LEVELS },
  },
  {
    id: 'reduce-drums',
    label: 'Reduce Drums',
    levels: { ...DEFAULT_STEM_LEVELS, drums: 0.2 },
  },
  {
    id: 'reduce-keyboard',
    label: 'Reduce Keyboard',
    levels: { ...DEFAULT_STEM_LEVELS, keyboard: 0.2 },
  },
  {
    id: 'reduce-trumpet',
    label: 'Reduce Trumpet',
    levels: { ...DEFAULT_STEM_LEVELS, trumpet: 0.2 },
  },
  {
    id: 'reduce-backup',
    label: 'Reduce Backup Voice',
    levels: { ...DEFAULT_STEM_LEVELS, backupVoice: 0.15 },
  },
  {
    id: 'lead-focus',
    label: 'Lead Voice Focus',
    levels: {
      leadVoice: 1.25,
      backupVoice: 0.35,
      drums: 0.35,
      bass: 0.5,
      keyboard: 0.35,
      trumpet: 0.3,
      guitar: 0.35,
      other: 0.3,
    },
  },
  {
    id: 'voices-only',
    label: 'Voices Only',
    levels: {
      leadVoice: 1.15,
      backupVoice: 1.0,
      drums: 0,
      bass: 0,
      keyboard: 0,
      trumpet: 0,
      guitar: 0,
      other: 0,
    },
  },
  {
    id: 'instrumental',
    label: 'Instrumental',
    levels: {
      ...DEFAULT_STEM_LEVELS,
      leadVoice: 0,
      backupVoice: 0.2,
    },
  },
];

function clampLevel(val: unknown, fallback = 1): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.max(0, Math.min(1.6, Math.round(val * 100) / 100));
}

/**
 * Normalizes legacy 4-stem objects ({ vocals, drums, bass, other }) or partial objects
 * into a complete 8-channel StemLevels object.
 */
export function normalizeStemLevels(raw?: Partial<StemLevels> | null): StemLevels {
  if (!raw) return { ...DEFAULT_STEM_LEVELS };
  const legacyVocals = typeof raw.vocals === 'number' ? raw.vocals : 1;
  const legacyOther = typeof raw.other === 'number' ? raw.other : 1;
  return {
    leadVoice: clampLevel(raw.leadVoice, legacyVocals),
    backupVoice: clampLevel(raw.backupVoice, legacyVocals),
    drums: clampLevel(raw.drums, 1),
    bass: clampLevel(raw.bass, 1),
    keyboard: clampLevel(raw.keyboard, legacyOther),
    trumpet: clampLevel(raw.trumpet, legacyOther),
    guitar: clampLevel(raw.guitar, legacyOther),
    other: clampLevel(raw.other, 1),
  };
}

export function isStemMixModified(levels?: Partial<StemLevels> | null): boolean {
  const norm = normalizeStemLevels(levels);
  return SOUND_CHANNELS.some((ch) => Math.abs(norm[ch.key] - 1) > 0.015);
}

/**
 * Converts a linear mixer fader value (0.0 – 1.6, where 1.0 = unity 0 dB) into a
 * surgical EQ gain in decibels (-26 dB at 0%, 0 dB at 100%, +5.5 dB at 160%).
 * Keeps unity (1.0) completely transparent (0 dB) with zero comb-filtering.
 */
export function levelToSurgicalDb(level: number): number {
  const clamped = Math.max(0, Math.min(1.6, level));
  if (Math.abs(clamped - 1) < 0.005) return 0;
  if (clamped <= 0.01) return -26;
  if (clamped < 1) {
    // Smooth logarithmic cut curve: 0.5 -> ~-8 dB, 0.2 -> ~-16 dB, 0.05 -> ~-23 dB
    return Math.max(-26, Math.round(24 * Math.log10(clamped) * 10) / 10);
  }
  // Gentle boost above 100%: 1.6 -> +5.5 dB
  return Math.min(6, Math.round((clamped - 1) * 9.2 * 10) / 10);
}

export interface LiveSoundIsolationGraph {
  updateLevels: (next: StemLevels) => void;
  disconnect: () => void;
}

/**
 * Builds a real-time, zero-coloration 8-channel Mid/Side + surgical parametric isolation graph.
 * - At 100% (1.0) on all 8 faders, audio passes at exact 0 dB unity.
 * - Lead Voice sculpts the Center (Mid = L+R) vocal core; Backup Voice sculpts the Stereo Side (L-R) harmony bus.
 * - Drums, Bass, Keyboard/Piano, Trumpet/Brass, Guitar, and Other each have dedicated surgical filter nodes.
 * Works identically on live AudioContext playback and OfflineAudioContext WAV/MP3 export.
 */
export function buildLiveSoundIsolationGraph(
  ctx: BaseAudioContext,
  source: AudioNode,
  destination: AudioNode,
  initialLevels: StemLevels
): LiveSoundIsolationGraph {
  const norm = normalizeStemLevels(initialLevels);

  // Ensure mono recordings upmix cleanly to balanced stereo L+R before Mid/Side matrixing
  const stereoUpmix = ctx.createGain();
  stereoUpmix.channelCount = 2;
  stereoUpmix.channelCountMode = 'explicit';
  stereoUpmix.channelInterpretation = 'speakers';

  // Mid/Side spatial matrix for separating Lead Voice (center) vs Backup Voice (stereo harmonies)
  const splitter = ctx.createChannelSplitter(2);
  const midSum = ctx.createGain();
  midSum.gain.value = 0.5;
  const sideSum = ctx.createGain();
  sideSum.gain.value = 0.5;
  const invertR = ctx.createGain();
  invertR.gain.value = -1;

  // Connect L and R into Mid (0.5*L + 0.5*R) and Side (0.5*L - 0.5*R)
  source.connect(stereoUpmix);
  stereoUpmix.connect(splitter);
  splitter.connect(midSum, 0);
  splitter.connect(midSum, 1);
  splitter.connect(sideSum, 0);
  splitter.connect(invertR, 1);
  invertR.connect(sideSum);

  // Lead Voice surgical node on the Center (Mid) vocal bus
  const leadVocalBody = ctx.createBiquadFilter();
  leadVocalBody.type = 'peaking';
  leadVocalBody.frequency.value = 1150;
  leadVocalBody.Q.value = 1.05;

  const leadVocalPresence = ctx.createBiquadFilter();
  leadVocalPresence.type = 'peaking';
  leadVocalPresence.frequency.value = 2850;
  leadVocalPresence.Q.value = 1.4;

  // Backup Voice gain + harmony band filter on the Stereo Side (L-R) bus
  const backupSideGain = ctx.createGain();
  const backupHarmonyBand = ctx.createBiquadFilter();
  backupHarmonyBand.type = 'peaking';
  backupHarmonyBand.frequency.value = 1650;
  backupHarmonyBand.Q.value = 1.1;

  midSum.connect(leadVocalBody);
  leadVocalBody.connect(leadVocalPresence);

  sideSum.connect(backupHarmonyBand);
  backupHarmonyBand.connect(backupSideGain);

  // Recombine Mid + Side back into stereo L = (M + S), R = (M - S)
  const sideInvertOut = ctx.createGain();
  sideInvertOut.gain.value = -1;
  backupSideGain.connect(sideInvertOut);

  const merger = ctx.createChannelMerger(2);
  leadVocalPresence.connect(merger, 0, 0);
  backupSideGain.connect(merger, 0, 0);
  leadVocalPresence.connect(merger, 0, 1);
  sideInvertOut.connect(merger, 0, 1);

  // Dedicated surgical instrument filter chain (Drums, Bass, Keyboard, Trumpet, Guitar, Other)
  const makePeak = (freq: number, q: number): BiquadFilterNode => {
    const f = ctx.createBiquadFilter();
    f.type = 'peaking';
    f.frequency.value = freq;
    f.Q.value = q;
    return f;
  };

  // Bass (< 150 Hz)
  const bassShelf = ctx.createBiquadFilter();
  bassShelf.type = 'lowshelf';
  bassShelf.frequency.value = 140;

  // Drums (Kick 90 Hz + Snare body 250 Hz + Hi-hat snap 8.5 kHz)
  const drumKick = makePeak(90, 2.2);
  const drumSnare = makePeak(250, 1.9);
  const drumHat = makePeak(8500, 1.6);

  // Keyboard / Piano (Warm body 440 Hz + upper chord 1.05 kHz)
  const keysLow = makePeak(440, 1.7);
  const keysMid = makePeak(1050, 1.8);

  // Guitar (String harmonics 1.55 kHz)
  const guitarBand = makePeak(1550, 1.7);

  // Trumpet / Brass (Horn formant 2.35 kHz + bright brass bite 3.9 kHz)
  const trumpetCore = makePeak(2350, 2.1);
  const trumpetBite = makePeak(3900, 2.2);

  // Backup voice harmonic nuance for mono tracks too (gentle 620 Hz harmony band)
  const backupMonoNuance = makePeak(620, 2.1);

  // Other / Room ambience (> 5.4 kHz air shelf)
  const otherShelf = ctx.createBiquadFilter();
  otherShelf.type = 'highshelf';
  otherShelf.frequency.value = 5400;

  const masterTrim = ctx.createGain();
  masterTrim.gain.value = 1;

  // Wire serial chain cleanly
  const chain: AudioNode[] = [
    merger,
    bassShelf,
    drumKick,
    drumSnare,
    drumHat,
    keysLow,
    keysMid,
    backupMonoNuance,
    guitarBand,
    trumpetCore,
    trumpetBite,
    otherShelf,
    masterTrim,
    destination,
  ];
  for (let i = 0; i < chain.length - 1; i++) {
    chain[i].connect(chain[i + 1]);
  }

  const applyParam = (param: AudioParam, value: number) => {
    const now = ctx.currentTime;
    if (typeof param.setTargetAtTime === 'function' && ctx instanceof AudioContext) {
      param.setTargetAtTime(value, now, 0.025);
    } else {
      param.value = value;
    }
  };

  const updateLevels = (nextRaw: StemLevels) => {
    const next = normalizeStemLevels(nextRaw);

    // Lead Voice (Center Mid vocal core)
    const leadDb = levelToSurgicalDb(next.leadVoice);
    applyParam(leadVocalBody.gain, leadDb);
    applyParam(leadVocalPresence.gain, leadDb * 0.72);

    // Backup Voice (Stereo Side width + mono harmony nuance)
    const backupGain = Math.max(0.02, Math.min(1.6, next.backupVoice));
    const backupDb = levelToSurgicalDb(next.backupVoice);
    applyParam(backupSideGain.gain, backupGain);
    applyParam(backupHarmonyBand.gain, backupDb * 0.65);
    applyParam(backupMonoNuance.gain, backupDb * 0.45);

    // Bass
    applyParam(bassShelf.gain, levelToSurgicalDb(next.bass));

    // Drums
    const drumDb = levelToSurgicalDb(next.drums);
    applyParam(drumKick.gain, drumDb * 0.9);
    applyParam(drumSnare.gain, drumDb);
    applyParam(drumHat.gain, drumDb * 0.75);

    // Keyboard / Piano
    const keysDb = levelToSurgicalDb(next.keyboard);
    applyParam(keysLow.gain, keysDb);
    applyParam(keysMid.gain, keysDb * 0.85);

    // Guitar
    applyParam(guitarBand.gain, levelToSurgicalDb(next.guitar));

    // Trumpet / Brass
    const trumpetDb = levelToSurgicalDb(next.trumpet);
    applyParam(trumpetCore.gain, trumpetDb);
    applyParam(trumpetBite.gain, trumpetDb * 0.85);

    // Other / Room
    applyParam(otherShelf.gain, levelToSurgicalDb(next.other));

    // If every channel is muted to 0, drop master gain completely silent
    const allMuted = SOUND_CHANNELS.every((ch) => next[ch.key] <= 0.01);
    applyParam(masterTrim.gain, allMuted ? 0 : 1);
  };

  updateLevels(norm);

  return {
    updateLevels,
    disconnect: () => {
      try {
        source.disconnect(stereoUpmix);
        stereoUpmix.disconnect(splitter);
        masterTrim.disconnect();
      } catch {
        // Ignore already disconnected nodes
      }
    },
  };
}
