import type { RecordingBitrateKbps, RecordingFormat } from '../types';

export interface WavHeaderInfo {
  dataByteLength: number;
  sampleRate: number;
  channels: number;
}

export function buildWavHeader(
  dataByteLength: number,
  sampleRate: number,
  channels = 1
): Uint8Array {
  const numChannels = Math.max(1, Math.min(2, channels));
  const safeRate = Math.max(8000, Math.round(sampleRate));
  const safeData = Math.max(0, Math.floor(dataByteLength));
  const bitsPerSample = 16;
  const byteRate = (safeRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const buffer = new ArrayBuffer(44);
  const view = new DataView(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + safeData, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, safeRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeStr(36, 'data');
  view.setUint32(40, safeData, true);

  return new Uint8Array(buffer);
}

function floatToInt16Pcm(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

/**
 * Progressive low-RAM streaming encoder for Direct-to-Disk MP3/WAV capture.
 * Encodes small PCM blocks immediately during live recording and flushes 1–2s chunks directly to disk
 * so 6–12+ hour marathon sessions keep RAM flat and finish saving instantaneously.
 */
export class StreamingDiskEncoder {
  public readonly format: Exclude<RecordingFormat, 'webm'>;
  public readonly sampleRate: number;
  public readonly bitrateKbps: RecordingBitrateKbps;

  private mp3Encoder: { encodeBuffer: (l: Int16Array, r?: Int16Array) => Uint8Array; flush: () => Uint8Array } | null =
    null;
  private pendingFrames: Uint8Array[] = [];
  private pendingBytes = 0;
  private totalDataBytes = 0;
  private headerEmitted = false;
  private initPromise: Promise<void> | null = null;
  private disposed = false;

  constructor(options: {
    format: Exclude<RecordingFormat, 'webm'>;
    sampleRate: number;
    bitrateKbps?: RecordingBitrateKbps;
  }) {
    this.format = options.format;
    this.sampleRate = options.format === 'mp3' ? Math.max(22050, options.sampleRate) : options.sampleRate;
    this.bitrateKbps = options.bitrateKbps || 128;
  }

  public async init(): Promise<Uint8Array | null> {
    if (this.format === 'wav') {
      if (!this.headerEmitted) {
        this.headerEmitted = true;
        return buildWavHeader(0, this.sampleRate, 1);
      }
      return null;
    }

    if (!this.initPromise) {
      this.initPromise = import('@breezystack/lamejs').then(({ Mp3Encoder }) => {
        if (!this.disposed) {
          this.mp3Encoder = new Mp3Encoder(1, this.sampleRate, this.bitrateKbps);
        }
      });
    }
    await this.initPromise;
    return null;
  }

  public pushFloatSamples(samples: Float32Array): Uint8Array | null {
    if (this.disposed || samples.length === 0) return null;
    const pcm16 = floatToInt16Pcm(samples);

    if (this.format === 'wav') {
      const byteCopy = new Uint8Array(pcm16.buffer.slice(0));
      this.pendingFrames.push(byteCopy);
      this.pendingBytes += byteCopy.byteLength;
      this.totalDataBytes += byteCopy.byteLength;
    } else if (this.mp3Encoder) {
      const blockSize = 1152;
      for (let i = 0; i < pcm16.length; i += blockSize) {
        const slice = pcm16.subarray(i, i + blockSize);
        const encoded = this.mp3Encoder.encodeBuffer(slice);
        if (encoded.length > 0) {
          const u8 = new Uint8Array(encoded);
          this.pendingFrames.push(u8);
          this.pendingBytes += u8.byteLength;
          this.totalDataBytes += u8.byteLength;
        }
      }
    }

    // Flush every ~24 KB (roughly 1.5s at 128 kbps MP3 or 0.25s WAV)
    if (this.pendingBytes >= 24 * 1024) {
      return this.drainPending();
    }
    return null;
  }

  public drainPending(): Uint8Array | null {
    if (this.pendingBytes === 0) return null;
    const merged = new Uint8Array(this.pendingBytes);
    let offset = 0;
    for (const part of this.pendingFrames) {
      merged.set(part, offset);
      offset += part.byteLength;
    }
    this.pendingFrames = [];
    this.pendingBytes = 0;
    return merged;
  }

  public async finish(): Promise<{
    tailBytes: Uint8Array | null;
    wavHeaderPatch?: WavHeaderInfo;
    totalAudioBytes: number;
  }> {
    if (this.initPromise) {
      await this.initPromise.catch(() => {});
    }
    if (this.format === 'mp3' && this.mp3Encoder) {
      const flushed = this.mp3Encoder.flush();
      if (flushed.length > 0) {
        const u8 = new Uint8Array(flushed);
        this.pendingFrames.push(u8);
        this.pendingBytes += u8.byteLength;
        this.totalDataBytes += u8.byteLength;
      }
    }
    const tailBytes = this.drainPending();
    this.disposed = true;
    return {
      tailBytes,
      wavHeaderPatch:
        this.format === 'wav'
          ? {
              dataByteLength: this.totalDataBytes,
              sampleRate: this.sampleRate,
              channels: 1,
            }
          : undefined,
      totalAudioBytes: this.totalDataBytes,
    };
  }
}
