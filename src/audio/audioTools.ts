import type { EqSettings, RecordingBitrateKbps, RecordingFormat, RecordingItem, StemLevels } from '../types';
import { detectSilenceBounds, encodePcmToWav, planAudioChunks } from './audioMath';
import { detectSpeechSegmentsOffline } from './offlineNotesEngine';
import {
  buildLiveSoundIsolationGraph,
  isStemMixModified,
  normalizeStemLevels,
} from './stemMixerEngine';
import { getDesktopBridge, getDesktopLocalMediaUrl, saveOrDownloadBlob } from '../utils/nativeBridge';

/**
 * Resolves a playable URL for any recording.
 * On Desktop, disk-streamed recordings stream directly from disk via Range HTTP so multi-hour files seek instantly without RAM bloat.
 */
export function resolveRecordingPlaybackInfo(recording: RecordingItem): {
  url: string | null;
  revokeOnCleanup: boolean;
} {
  if (recording.audioBlob && recording.audioBlob.size > 0) {
    return { url: URL.createObjectURL(recording.audioBlob), revokeOnCleanup: true };
  }
  const diskUrl = getDesktopLocalMediaUrl(recording.localFilePath);
  if (diskUrl) {
    return { url: diskUrl, revokeOnCleanup: false };
  }
  return { url: null, revokeOnCleanup: false };
}

/**
 * Retrieves an inspectable Blob for DSP export, waveform extraction, or targeted transcription.
 */
export async function getRecordingSourceBlob(recording: RecordingItem): Promise<Blob | null> {
  const candidate =
    recording.rawAudioBlob && recording.rawAudioBlob.size > 0
      ? recording.rawAudioBlob
      : recording.audioBlob && recording.audioBlob.size > 0
        ? recording.audioBlob
        : null;
  if (candidate) return candidate;

  const desktop = getDesktopBridge();
  if (desktop?.readFileSlice && recording.localFilePath) {
    const res = await desktop.readFileSlice({ filePath: recording.localFilePath }).catch(() => null);
    if (res?.ok && res.bytes && res.bytes.length > 0) {
      return new Blob([Uint8Array.from(res.bytes)], { type: recording.mimeType || 'audio/mpeg' });
    }
  }
  return null;
}

export async function decodeBlobToAudioBuffer(blob: Blob): Promise<AudioBuffer> {
  const arrayBuffer = await blob.arrayBuffer();
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AudioCtx();
  try {
    return await ctx.decodeAudioData(arrayBuffer.slice(0));
  } finally {
    await ctx.close().catch(() => {});
  }
}

export async function extractWaveformPeaks(blob: Blob, barCount = 96): Promise<number[]> {
  try {
    const audioBuffer = await decodeBlobToAudioBuffer(blob);
    const channel = audioBuffer.getChannelData(0);
    const blockSize = Math.max(1, Math.floor(channel.length / barCount));
    const peaks: number[] = [];
    for (let i = 0; i < barCount; i++) {
      const start = i * blockSize;
      let max = 0;
      for (let j = 0; j < blockSize && start + j < channel.length; j += 4) {
        const val = Math.abs(channel[start + j]);
        if (val > max) max = val;
      }
      peaks.push(Math.min(1, Math.max(0.06, max)));
    }
    return peaks;
  } catch {
    return Array.from({ length: barCount }, (_, i) => 0.18 + Math.abs(Math.sin(i * 0.35)) * 0.55);
  }
}

export async function autoDetectTrimPoints(blob: Blob): Promise<{ startSec: number; endSec: number }> {
  const audioBuffer = await decodeBlobToAudioBuffer(blob);
  const channel = audioBuffer.getChannelData(0);
  return detectSilenceBounds(channel, audioBuffer.sampleRate, 0.015);
}

/**
 * Renders trimmed audio through the 7-band EQ, DynamicsCompressor, and optional 8-channel Stem Mixer
 * offline so exports match the user's exact sound engineering adjustments.
 */
export async function renderProcessedAudioBuffer(
  sourceBuffer: AudioBuffer,
  options: {
    trimStartSec?: number;
    trimEndSec?: number;
    eqSettings?: EqSettings;
    stemLevels?: StemLevels;
    targetSampleRate?: number;
  } = {}
): Promise<AudioBuffer> {
  const startSec = Math.max(0, options.trimStartSec ?? 0);
  const endSec =
    options.trimEndSec && options.trimEndSec > startSec
      ? Math.min(sourceBuffer.duration, options.trimEndSec)
      : sourceBuffer.duration;
  const duration = Math.max(0.1, endSec - startSec);
  const sampleRate = options.targetSampleRate ?? sourceBuffer.sampleRate;
  const frameCount = Math.max(1, Math.floor(duration * sampleRate));

  const useStemGraph = isStemMixModified(options.stemLevels);
  const channels = useStemGraph ? Math.max(2, Math.min(2, sourceBuffer.numberOfChannels)) : 1;
  const offline = new OfflineAudioContext(channels, frameCount, sampleRate);
  const source = offline.createBufferSource();
  source.buffer = sourceBuffer;

  let currentNode: AudioNode = source;

  if (options.eqSettings) {
    const gainNode = offline.createGain();
    gainNode.gain.value = options.eqSettings.inputGain;
    currentNode.connect(gainNode);
    currentNode = gainNode;

    for (const band of options.eqSettings.bands) {
      const filter = offline.createBiquadFilter();
      filter.type = band.type;
      filter.frequency.value = band.freq;
      filter.Q.value = band.type === 'peaking' ? 1.2 : 0.7;
      filter.gain.value = band.gain;
      currentNode.connect(filter);
      currentNode = filter;
    }

    if (options.eqSettings.compressorEnabled) {
      const comp = offline.createDynamicsCompressor();
      comp.threshold.value = -20;
      comp.knee.value = 18;
      comp.ratio.value = 3.5;
      comp.attack.value = 0.006;
      comp.release.value = 0.18;
      currentNode.connect(comp);
      currentNode = comp;
    }
  }

  // 8-Channel Individual Sound Isolation (Lead Voice, Backup Voice, Drums, Bass, Keyboard, Trumpet, Guitar, Other)
  if (useStemGraph && options.stemLevels) {
    buildLiveSoundIsolationGraph(
      offline,
      currentNode,
      offline.destination,
      normalizeStemLevels(options.stemLevels)
    );
  } else {
    currentNode.connect(offline.destination);
  }

  source.start(0, startSec, duration);
  return offline.startRendering();
}

export async function exportRecordingAsWav(
  recording: RecordingItem,
  eqSettings?: EqSettings,
  stemLevels?: StemLevels,
  overrideRange?: { startSec: number; endSec: number }
): Promise<Blob> {
  const sourceBlob = await getRecordingSourceBlob(recording);
  if (!sourceBlob) throw new Error('Audio file could not be loaded for export.');
  const decoded = await decodeBlobToAudioBuffer(sourceBlob);
  const start = overrideRange ? overrideRange.startSec : recording.trimStartSec;
  const end = overrideRange
    ? overrideRange.endSec
    : recording.trimEndSec > 0
      ? recording.trimEndSec
      : decoded.duration;
  const rendered = await renderProcessedAudioBuffer(decoded, {
    trimStartSec: start,
    trimEndSec: end,
    eqSettings,
    stemLevels,
  });
  const wavPayload: Float32Array | [Float32Array, Float32Array] =
    rendered.numberOfChannels >= 2
      ? [rendered.getChannelData(0), rendered.getChannelData(1)]
      : rendered.getChannelData(0);
  const wavBytes = encodePcmToWav(wavPayload, rendered.sampleRate);
  return new Blob([Uint8Array.from(wavBytes)], { type: 'audio/wav' });
}

export function getAudioExtensionFromMime(mimeType: string): string {
  const lower = String(mimeType || '').toLowerCase();
  if (lower.includes('wav')) return 'wav';
  if (lower.includes('mpeg') || lower.includes('mp3')) return 'mp3';
  if (lower.includes('mp4') || lower.includes('m4a')) return 'm4a';
  if (lower.includes('ogg')) return 'ogg';
  return 'webm';
}

async function encodeAudioBufferToMp3(
  rendered: AudioBuffer,
  bitrateKbps: RecordingBitrateKbps = 128
): Promise<Blob> {
  const toPcm16 = (samples: Float32Array): Int16Array => {
    const pcm16 = new Int16Array(samples.length);
    for (let i = 0; i < samples.length; i++) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      pcm16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return pcm16;
  };

  const isStereo = rendered.numberOfChannels >= 2;
  const leftPcm = toPcm16(rendered.getChannelData(0));
  const rightPcm = isStereo ? toPcm16(rendered.getChannelData(1)) : null;

  const { Mp3Encoder } = await import('@breezystack/lamejs');
  const encoder = new Mp3Encoder(isStereo ? 2 : 1, rendered.sampleRate, bitrateKbps);
  const mp3Chunks: BlobPart[] = [];
  const blockSize = 1152;
  for (let i = 0; i < leftPcm.length; i += blockSize) {
    const leftSlice = leftPcm.subarray(i, i + blockSize);
    const encoded =
      isStereo && rightPcm
        ? encoder.encodeBuffer(leftSlice, rightPcm.subarray(i, i + blockSize))
        : encoder.encodeBuffer(leftSlice);
    if (encoded.length > 0) mp3Chunks.push(new Uint8Array(encoded).buffer);
  }
  const flush = encoder.flush();
  if (flush.length > 0) mp3Chunks.push(new Uint8Array(flush).buffer);

  return new Blob(mp3Chunks, { type: 'audio/mpeg' });
}

export async function encodeBlobToTargetFormat(
  sourceBlob: Blob,
  targetFormat: RecordingFormat
): Promise<{
  blob: Blob;
  mimeType: string;
  formatApplied: RecordingFormat;
  fallbackUsed: boolean;
}> {
  const sourceMime = sourceBlob.type || 'audio/webm';
  if (targetFormat === 'webm') {
    return {
      blob: sourceBlob,
      mimeType: sourceMime,
      formatApplied: 'webm',
      fallbackUsed: false,
    };
  }

  try {
    const decoded = await decodeBlobToAudioBuffer(sourceBlob);
    if (targetFormat === 'wav') {
      const wavPayload: Float32Array | [Float32Array, Float32Array] =
        decoded.numberOfChannels >= 2
          ? [decoded.getChannelData(0), decoded.getChannelData(1)]
          : decoded.getChannelData(0);
      const wavBytes = encodePcmToWav(wavPayload, decoded.sampleRate);
      return {
        blob: new Blob([Uint8Array.from(wavBytes)], { type: 'audio/wav' }),
        mimeType: 'audio/wav',
        formatApplied: 'wav',
        fallbackUsed: false,
      };
    }

    // MP3 requires standard sample rates (44100 Hz)
    const rendered = await renderProcessedAudioBuffer(decoded, {
      targetSampleRate: 44100,
    });
    const mp3Blob = await encodeAudioBufferToMp3(rendered);
    return {
      blob: mp3Blob,
      mimeType: 'audio/mpeg',
      formatApplied: 'mp3',
      fallbackUsed: false,
    };
  } catch {
    return {
      blob: sourceBlob,
      mimeType: sourceMime,
      formatApplied: 'webm',
      fallbackUsed: true,
    };
  }
}

export async function exportRecordingAsMp3(
  recording: RecordingItem,
  eqSettings?: EqSettings,
  stemLevels?: StemLevels,
  overrideRange?: { startSec: number; endSec: number },
  bitrateKbps: RecordingBitrateKbps = 128
): Promise<Blob> {
  const sourceBlob = await getRecordingSourceBlob(recording);
  if (!sourceBlob) throw new Error('Audio file could not be loaded for MP3 export.');
  const decoded = await decodeBlobToAudioBuffer(sourceBlob);
  const start = overrideRange ? overrideRange.startSec : recording.trimStartSec;
  const end = overrideRange
    ? overrideRange.endSec
    : recording.trimEndSec > 0
      ? recording.trimEndSec
      : decoded.duration;
  const rendered = await renderProcessedAudioBuffer(decoded, {
    trimStartSec: start,
    trimEndSec: end,
    eqSettings,
    stemLevels,
    targetSampleRate: 44100,
  });

  return encodeAudioBufferToMp3(rendered, bitrateKbps);
}

/**
 * Novice one-click audio repair: cuts <85 Hz rumble, regulates volume cleanly to -16 dBFS RMS,
 * and soft-limits peaks at -1 dBTP.
 */
export async function repairAndNormalizeAudioBlob(
  recording: RecordingItem
): Promise<{ blob: Blob; mimeType: string }> {
  const sourceBlob = await getRecordingSourceBlob(recording);
  if (!sourceBlob) throw new Error('Audio file is unavailable for repair.');
  const decoded = await decodeBlobToAudioBuffer(sourceBlob);
  const sampleRate = decoded.sampleRate;
  const offline = new OfflineAudioContext(1, decoded.length, sampleRate);
  const src = offline.createBufferSource();
  src.buffer = decoded;

  const hp = offline.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = 85;
  hp.Q.value = 0.7;

  const presence = offline.createBiquadFilter();
  presence.type = 'peaking';
  presence.frequency.value = 2600;
  presence.Q.value = 1.1;
  presence.gain.value = 2.0;

  const comp = offline.createDynamicsCompressor();
  comp.threshold.value = -20;
  comp.knee.value = 20;
  comp.ratio.value = 3.0;
  comp.attack.value = 0.01;
  comp.release.value = 0.2;

  src.connect(hp).connect(presence).connect(comp).connect(offline.destination);
  src.start(0);
  const filtered = await offline.startRendering();
  const data = filtered.getChannelData(0);

  let sumSq = 0;
  let peak = 0;
  for (let i = 0; i < data.length; i++) {
    const abs = Math.abs(data[i]);
    if (abs > peak) peak = abs;
    sumSq += data[i] * data[i];
  }
  const rms = Math.sqrt(sumSq / Math.max(1, data.length));
  const targetRms = 0.16; // ~ -16 dBFS speech comfort level
  let makeup = rms > 0.002 ? targetRms / rms : 1.0;
  makeup = Math.min(3.8, Math.max(0.4, makeup));
  if (peak * makeup > 0.89) {
    makeup = 0.89 / peak;
  }

  for (let i = 0; i < data.length; i++) {
    const s = data[i] * makeup;
    data[i] = Math.max(-0.92, Math.min(0.92, s));
  }

  const resampled =
    filtered.sampleRate !== 44100
      ? await renderProcessedAudioBuffer(filtered, { targetSampleRate: 44100 })
      : filtered;
  const mp3Blob = await encodeAudioBufferToMp3(resampled, 128);
  return { blob: mp3Blob, mimeType: 'audio/mpeg' };
}

export async function analyzeRecordingSegmentsOffline(
  blob: Blob,
  trimStartSec = 0,
  trimEndSec = 0
) {
  const decoded = await decodeBlobToAudioBuffer(blob);
  const startIdx = Math.max(0, Math.floor(trimStartSec * decoded.sampleRate));
  const endIdx =
    trimEndSec > trimStartSec
      ? Math.min(decoded.length, Math.floor(trimEndSec * decoded.sampleRate))
      : decoded.length;
  const slice = decoded.getChannelData(0).subarray(startIdx, Math.max(startIdx + 1, endIdx));
  const analysis = detectSpeechSegmentsOffline(slice, decoded.sampleRate);
  if (trimStartSec > 0) {
    analysis.segments = analysis.segments.map((seg) => ({
      ...seg,
      startSec: Math.round((seg.startSec + trimStartSec) * 100) / 100,
      endSec: Math.round((seg.endSec + trimStartSec) * 100) / 100,
    }));
  }
  return analysis;
}

/**
 * Automatically slices long recordings into <15 MB 16 kHz mono WAV chunks so free APIs
 * (such as Groq's 25 MB upload limit) seamlessly handle multi-hour meetings with mid-recording failover.
 */
export async function sliceAudioBlobForApi(
  blob: Blob,
  trimStartSec = 0,
  trimEndSec = 0
): Promise<Array<{ blob: Blob; startSec: number; endSec: number; filename: string }>> {
  const MAX_DIRECT_BYTES = 14 * 1024 * 1024;
  if (blob.size <= MAX_DIRECT_BYTES && trimStartSec === 0 && trimEndSec === 0) {
    const ext = blob.type.includes('wav')
      ? 'wav'
      : blob.type.includes('mp4')
        ? 'm4a'
        : blob.type.includes('mpeg')
          ? 'mp3'
          : 'webm';
    return [{ blob, startSec: 0, endSec: 0, filename: `chunk-1.${ext}` }];
  }

  try {
    const decoded = await decodeBlobToAudioBuffer(blob);
    const effectiveStart = Math.max(0, trimStartSec);
    const effectiveEnd =
      trimEndSec > effectiveStart ? Math.min(decoded.duration, trimEndSec) : decoded.duration;
    const totalDur = Math.max(0.5, effectiveEnd - effectiveStart);
    const plans = planAudioChunks(totalDur, 360); // 6-min 16kHz mono WAV = ~11.5 MB each

    const results: Array<{ blob: Blob; startSec: number; endSec: number; filename: string }> = [];
    for (const plan of plans) {
      const rendered = await renderProcessedAudioBuffer(decoded, {
        trimStartSec: effectiveStart + plan.startSec,
        trimEndSec: effectiveStart + plan.endSec,
        targetSampleRate: 16000,
      });
      const wavBytes = encodePcmToWav(rendered.getChannelData(0), 16000);
      results.push({
        blob: new Blob([Uint8Array.from(wavBytes)], { type: 'audio/wav' }),
        startSec: effectiveStart + plan.startSec,
        endSec: effectiveStart + plan.endSec,
        filename: `chunk-${plan.index + 1}.wav`,
      });
    }
    return results;
  } catch {
    return [{ blob, startSec: trimStartSec, endSec: trimEndSec, filename: 'chunk-1.webm' }];
  }
}

/**
 * Generates a realistic 8-second warm acoustic demo recording WAV in memory so first-time
 * visitors can immediately test playback, speed, waveform trimming, EQ, and 4-stem mixing.
 */
export function createDemoWavBlob(): Blob {
  const sampleRate = 22050;
  const durationSec = 8;
  const length = sampleRate * durationSec;
  const samples = new Float32Array(length);

  // Synthesize gentle harmonic speech-like formants + light rhythmic pulse for demoing EQ & Stem controls
  for (let i = 0; i < length; i++) {
    const t = i / sampleRate;
    const envelope = Math.min(1, t / 0.25) * Math.min(1, (durationSec - t) / 0.35);
    const syllableGate = 0.45 + 0.55 * Math.pow(Math.max(0, Math.sin(t * 4.2)), 2);
    const bass = Math.sin(2 * Math.PI * 110 * t) * 0.14;
    const vocal1 = Math.sin(2 * Math.PI * (220 + 25 * Math.sin(t * 1.8)) * t) * 0.22 * syllableGate;
    const vocal2 = Math.sin(2 * Math.PI * 680 * t) * 0.1 * syllableGate;
    const highs = Math.sin(2 * Math.PI * 2400 * t) * 0.04 * syllableGate;
    samples[i] = (bass + vocal1 + vocal2 + highs) * envelope;
  }

  const wav = encodePcmToWav(samples, sampleRate);
  return new Blob([Uint8Array.from(wav)], { type: 'audio/wav' });
}

export function triggerFileDownload(blob: Blob, filename: string): void {
  void saveOrDownloadBlob(blob, filename);
}
