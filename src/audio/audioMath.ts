import type { EqBand, EqSettings, StudioPresetId, TranscriptSegment } from '../types';

export const DEFAULT_EQ_BANDS: EqBand[] = [
  { id: 'b60', freq: 60, label: '60 Hz', role: 'Sub-Bass / Rumble', type: 'lowshelf', gain: -4 },
  { id: 'b150', freq: 150, label: '150 Hz', role: 'Bass / Boom', type: 'peaking', gain: -2 },
  { id: 'b400', freq: 400, label: '400 Hz', role: 'Room Mud', type: 'peaking', gain: -1 },
  { id: 'b1k', freq: 1000, label: '1 kHz', role: 'Voice Core', type: 'peaking', gain: 1.5 },
  { id: 'b2k5', freq: 2500, label: '2.5 kHz', role: 'Clarity / Presence', type: 'peaking', gain: 3 },
  { id: 'b6k', freq: 6000, label: '6 kHz', role: 'Sibilance / Keys', type: 'peaking', gain: -1 },
  { id: 'b12k', freq: 12000, label: '12 kHz', role: 'Air / Hiss', type: 'highshelf', gain: -3 },
];

export const STUDIO_PRESETS: Record<
  StudioPresetId,
  { name: string; description: string; gains: number[]; noiseGate: boolean; gateDb: number; compressor: boolean }
> = {
  'office-voice': {
    name: 'Clear Office Voice',
    description: 'Cuts AC hum and boosts clear speech intelligibility',
    gains: [-4, -1.5, -0.5, 1, 2.5, 0.5, 0],
    noiseGate: true,
    gateDb: -52,
    compressor: true,
  },
  'cut-rumble': {
    name: 'Cut Room Rumble',
    description: 'Strongly removes desk bumps, traffic, and fan rumble',
    gains: [-14, -7, -2, 0, 1, 0, -2],
    noiseGate: true,
    gateDb: -44,
    compressor: true,
  },
  'soften-instruments': {
    name: 'Soften Music & Background',
    description: 'Reduces low drums/bass and high cymbals to push voice forward',
    gains: [-12, -9, -4, 3, 4.5, -4, -9],
    noiseGate: true,
    gateDb: -40,
    compressor: true,
  },
  broadcast: {
    name: 'Broadcast Radio',
    description: 'Warm, punchy vocal tone with smooth loudness control',
    gains: [-3, 2, -2, 1.5, 3.5, 2, 1],
    noiseGate: true,
    gateDb: -50,
    compressor: true,
  },
  flat: {
    name: 'Flat / Raw',
    description: 'Uncolored neutral capture with all EQ bands at 0 dB',
    gains: [0, 0, 0, 0, 0, 0, 0],
    noiseGate: false,
    gateDb: -55,
    compressor: false,
  },
};

export function clampEqGain(db: number): number {
  if (!Number.isFinite(db)) return 0;
  return Math.max(-18, Math.min(12, Math.round(db * 2) / 2));
}

export function createStudioPreset(presetId: StudioPresetId, existing?: Partial<EqSettings>): EqSettings {
  const preset = STUDIO_PRESETS[presetId] || STUDIO_PRESETS['office-voice'];
  return {
    preset: presetId,
    bands: DEFAULT_EQ_BANDS.map((band, idx) => ({
      ...band,
      gain: clampEqGain(preset.gains[idx] ?? 0),
    })),
    inputGain: existing?.inputGain ?? 1.0,
    noiseGateEnabled: preset.noiseGate,
    noiseGateThreshold: preset.gateDb,
    compressorEnabled: preset.compressor,
    autoNormalizerEnabled: existing?.autoNormalizerEnabled ?? true,
    normalizerTargetDb: existing?.normalizerTargetDb ?? -18,
    bypassProcessing: existing?.bypassProcessing ?? false,
    bakeLiveEq: existing?.bakeLiveEq ?? false,
    headphoneMonitor: existing?.headphoneMonitor ?? false,
    monitorVolume: existing?.monitorVolume ?? 0.9,
    autoGainControl: existing?.autoGainControl ?? false,
  };
}

export function estimateRecordingHoursRemaining(
  freeBytes: number,
  format: 'mp3' | 'wav' | 'webm',
  bitrateKbps = 128,
  sampleRate = 48000
): number {
  if (!Number.isFinite(freeBytes) || freeBytes <= 0) return 0;
  let bytesPerSec = (Math.max(32, bitrateKbps) * 1000) / 8;
  if (format === 'wav') {
    bytesPerSec = sampleRate * 2; // 16-bit mono PCM (~96 KB/sec)
  }
  const usableBytes = Math.max(0, freeBytes - 150 * 1024 * 1024); // keep 150 MB OS safety buffer
  return Math.max(0, Math.round((usableBytes / bytesPerSec / 3600) * 10) / 10);
}

export function formatDuration(totalSec: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(totalSec) ? totalSec : 0));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatTimerMs(ms: number): string {
  const safeMs = Math.max(0, Math.floor(Number.isFinite(ms) ? ms : 0));
  const totalSec = Math.floor(safeMs / 1000);
  const tenths = Math.floor((safeMs % 1000) / 100);
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatSrtTimestamp(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = Math.floor(safe % 60);
  const ms = Math.round((safe - Math.floor(safe)) * 1000);
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

export function formatVttTimestamp(sec: number): string {
  return formatSrtTimestamp(sec).replace(',', '.');
}

export function generateSrt(segments: TranscriptSegment[], fallbackText: string, durationSec: number): string {
  const list =
    segments.length > 0
      ? segments
      : fallbackText.trim()
        ? [{ startSec: 0, endSec: Math.max(1, durationSec), text: fallbackText.trim() }]
        : [];
  return list
    .map((seg, idx) => {
      const end = seg.endSec > seg.startSec ? seg.endSec : seg.startSec + 4;
      const prefix = seg.speaker ? `${seg.speaker}: ` : '';
      return `${idx + 1}\n${formatSrtTimestamp(seg.startSec)} --> ${formatSrtTimestamp(end)}\n${prefix}${seg.text}\n`;
    })
    .join('\n');
}

export function generateVtt(segments: TranscriptSegment[], fallbackText: string, durationSec: number): string {
  const list =
    segments.length > 0
      ? segments
      : fallbackText.trim()
        ? [{ startSec: 0, endSec: Math.max(1, durationSec), text: fallbackText.trim() }]
        : [];
  const body = list
    .map((seg) => {
      const end = seg.endSec > seg.startSec ? seg.endSec : seg.startSec + 4;
      const prefix = seg.speaker ? `${seg.speaker}: ` : '';
      return `${formatVttTimestamp(seg.startSec)} --> ${formatVttTimestamp(end)}\n${prefix}${seg.text}\n`;
    })
    .join('\n');
  return `WEBVTT\n\n${body}`;
}

/**
 * Encodes mono or interleaved stereo Float32 PCM samples (-1..1) into a valid 16-bit RIFF WAV byte array.
 */
export function encodePcmToWav(
  samples: Float32Array | [Float32Array, Float32Array],
  sampleRate: number
): Uint8Array {
  const isStereo = Array.isArray(samples);
  const left = isStereo ? samples[0] : samples;
  const right = isStereo ? samples[1] : null;
  const numChannels = isStereo ? 2 : 1;
  const frameCount = isStereo && right ? Math.min(left.length, right.length) : left.length;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const dataSize = frameCount * numChannels * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < frameCount; i++) {
    const lClamped = Math.max(-1, Math.min(1, left[i]));
    view.setInt16(offset, lClamped < 0 ? lClamped * 0x8000 : lClamped * 0x7fff, true);
    offset += 2;
    if (isStereo && right) {
      const rClamped = Math.max(-1, Math.min(1, right[i]));
      view.setInt16(offset, rClamped < 0 ? rClamped * 0x8000 : rClamped * 0x7fff, true);
      offset += 2;
    }
  }

  return new Uint8Array(buffer);
}

/**
 * Finds non-silent start & end times (with 0.15s padding) for one-click Auto-Trim Silence.
 */
export function detectSilenceBounds(
  samples: Float32Array,
  sampleRate: number,
  threshold = 0.015
): { startSec: number; endSec: number } {
  const totalSec = samples.length / sampleRate;
  if (samples.length === 0 || sampleRate <= 0) {
    return { startSec: 0, endSec: 0 };
  }

  let firstIdx = 0;
  while (firstIdx < samples.length && Math.abs(samples[firstIdx]) < threshold) {
    firstIdx++;
  }
  if (firstIdx >= samples.length) {
    return { startSec: 0, endSec: totalSec };
  }

  let lastIdx = samples.length - 1;
  while (lastIdx > firstIdx && Math.abs(samples[lastIdx]) < threshold) {
    lastIdx--;
  }

  const pad = 0.15;
  const startSec = Math.max(0, firstIdx / sampleRate - pad);
  const endSec = Math.min(totalSec, lastIdx / sampleRate + pad);
  return {
    startSec: Math.round(startSec * 100) / 100,
    endSec: Math.round(Math.max(startSec + 0.25, endSec) * 100) / 100,
  };
}

/**
 * Plans <15 MB audio chunks (at 16 kHz mono 16-bit WAV = ~1.92 MB/min -> 7 min chunk = ~13.4 MB)
 * so long recordings safely pass free API size limits like Groq's 25 MB cap.
 */
export function planAudioChunks(
  totalDurationSec: number,
  maxChunkSec = 420
): Array<{ index: number; startSec: number; endSec: number }> {
  if (!Number.isFinite(totalDurationSec) || totalDurationSec <= 0) return [];
  const safeMax = Math.max(10, maxChunkSec);
  const chunks: Array<{ index: number; startSec: number; endSec: number }> = [];
  let cursor = 0;
  let idx = 0;
  while (cursor < totalDurationSec) {
    const end = Math.min(totalDurationSec, cursor + safeMax);
    chunks.push({ index: idx, startSec: cursor, endSec: end });
    cursor = end;
    idx++;
  }
  return chunks;
}
