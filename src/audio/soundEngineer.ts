import type {
  EqSettings,
  RecordingBitrateKbps,
  RecordingFormat,
  StemLevels,
} from '../types';
import { createGateState, stepSmoothNoiseGate } from './gateMath';
import { createNormalizerState, stepAutoNormalizer } from './normalizerMath';
import { DEFAULT_STEM_LEVELS, buildLiveSoundIsolationGraph, type LiveSoundIsolationGraph } from './stemMixerEngine';
import { StreamingDiskEncoder, type WavHeaderInfo } from './streamingDiskEncoder';
import { createVoxState, stepVoxAutoPause, type VoxStatus } from './voxMath';

export interface LiveMeterSnapshot {
  level: number; // 0..1
  db: number; // -60..0
  peakDb: number; // -60..0
  isClipping: boolean;
  isSilent: boolean;
  silentSeconds: number;
  normalizerGainDb: number;
  normalizerActive: boolean;
  voxStatus: VoxStatus;
}

export interface VisualizerFrame {
  timeDomain: Uint8Array;
  frequency: Uint8Array;
  level: number;
  peakDb: number;
}

export interface CaptureStartOptions {
  deviceId?: string;
  includeSystemAudio?: boolean;
  eqSettings: EqSettings;
  stemLevels?: StemLevels;
  backingAudioUrl?: string;
  targetFormat?: RecordingFormat;
  bitrateKbps?: RecordingBitrateKbps;
  preferDirectDiskPcm?: boolean;
  voxAutoPauseEnabled?: boolean;
  voxThresholdDb?: number;
  voxSilenceDelaySec?: number;
  micMuted?: boolean;
  onDiskHeader?: (headerBytes: Uint8Array, mimeType: string) => void | Promise<void>;
  onEncodedBytes?: (bytes: Uint8Array, mimeType: string) => void | Promise<void>;
  onChunk?: (chunk: Blob) => void;
  onMeter: (snapshot: LiveMeterSnapshot) => void;
  onVoxStateChange?: (status: VoxStatus) => void;
  onClipDetected?: (timeSec: number) => void;
  onDeviceDisconnected?: () => void;
  onAutoStopReason?: (reason: 'max-duration' | 'prolonged-silence') => void;
  maxDurationSec: number; // 0 = non-stop / unlimited
  autoStopSilenceSec: number; // 0 = off
}

export interface StopCaptureResult {
  audioBlob: Blob | null;
  rawAudioBlob?: Blob;
  durationSec: number;
  mimeType: string;
  totalEncodedBytes: number;
  wavHeaderPatch?: WavHeaderInfo;
  clipEvents: number[];
  diskStreamed: boolean;
}

export function getBestAudioMimeType(): string {
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4;codecs=mp4a.40.2',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  return candidates.find((t) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(t)) || '';
}

export function isDesktopSystemAudioSupported(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent.toLowerCase();
  const isMobile = /android|iphone|ipad|ipod|mobile/.test(ua);
  const isChromium = /chrome|chromium|edg/.test(ua) && !/firefox/.test(ua);
  return !isMobile && isChromium && Boolean(navigator.mediaDevices?.getDisplayMedia);
}

export class LiveSoundEngine {
  private audioCtx: AudioContext | null = null;
  private micStream: MediaStream | null = null;
  private displayStream: MediaStream | null = null;
  private backingAudioEl: HTMLAudioElement | null = null;

  private micMuteGainNode: GainNode | null = null;
  private inputGainNode: GainNode | null = null;
  private eqNodes: BiquadFilterNode[] = [];
  private liveStemGraph: LiveSoundIsolationGraph | null = null;
  private gateGainNode: GainNode | null = null;
  private normalizerGainNode: GainNode | null = null;
  private compressorNode: DynamicsCompressorNode | null = null;
  private dryGainNode: GainNode | null = null;
  private wetGainNode: GainNode | null = null;
  private limiterNode: DynamicsCompressorNode | null = null;
  private monitorGainNode: GainNode | null = null;
  private preAnalyser: AnalyserNode | null = null;
  private postAnalyser: AnalyserNode | null = null;
  private pcmProcessorNode: ScriptProcessorNode | null = null;
  private pcmTapNode: GainNode | null = null;
  private silentSinkNode: GainNode | null = null;

  private processedRecorder: MediaRecorder | null = null;
  private rawRecorder: MediaRecorder | null = null;
  private processedChunks: Blob[] = [];
  private rawChunks: Blob[] = [];
  private diskEncoder: StreamingDiskEncoder | null = null;
  private diskStreamed = false;
  private totalEncodedBytes = 0;

  private meterIntervalId: number | null = null;
  private gateState = createGateState();
  private normalizerState = createNormalizerState();
  private voxState = createVoxState();
  private eqSettings: EqSettings | null = null;
  private stemLevels: StemLevels = { ...DEFAULT_STEM_LEVELS };
  private micMuted = false;
  private voxConfig = { enabled: false, thresholdDb: -44, silenceDelaySec: 4 };
  private silentAccumSec = 0;
  private lastMeterTick = 0;
  private startTimestamp = 0;
  private pausedAccumMs = 0;
  private pauseStartedAt = 0;
  private manualPaused = false;
  private voxPaused = false;
  private autoStopTriggered = false;
  private isPreviewOnly = false;
  private mimeType = 'audio/webm';
  private clipEvents: number[] = [];
  private lastClipMarkedAt = -5;
  private timeVizBuf = new Uint8Array(256);
  private freqVizBuf = new Uint8Array(128);

  private get effectivePaused(): boolean {
    return this.manualPaused || this.voxPaused;
  }

  public getVisualizerFrame(): VisualizerFrame {
    if (!this.postAnalyser) {
      this.timeVizBuf.fill(128);
      this.freqVizBuf.fill(0);
      return { timeDomain: this.timeVizBuf, frequency: this.freqVizBuf, level: 0, peakDb: -60 };
    }
    if (this.timeVizBuf.length !== this.postAnalyser.fftSize) {
      this.timeVizBuf = new Uint8Array(this.postAnalyser.fftSize);
    }
    if (this.freqVizBuf.length !== this.postAnalyser.frequencyBinCount) {
      this.freqVizBuf = new Uint8Array(this.postAnalyser.frequencyBinCount);
    }
    this.postAnalyser.getByteTimeDomainData(this.timeVizBuf);
    this.postAnalyser.getByteFrequencyData(this.freqVizBuf);
    let maxDev = 0;
    for (let i = 0; i < this.timeVizBuf.length; i += 2) {
      const dev = Math.abs(this.timeVizBuf[i] - 128) / 128;
      if (dev > maxDev) maxDev = dev;
    }
    const peakDb = maxDev > 0.001 ? Math.round(20 * Math.log10(maxDev)) : -60;
    return {
      timeDomain: this.timeVizBuf,
      frequency: this.freqVizBuf,
      level: Math.min(1, maxDev * 1.4),
      peakDb,
    };
  }

  public async startPreview(options: {
    deviceId?: string;
    eqSettings: EqSettings;
    stemLevels?: StemLevels;
    micMuted?: boolean;
    onMeter: (snapshot: LiveMeterSnapshot) => void;
    onDeviceDisconnected?: () => void;
  }): Promise<void> {
    await this.buildLiveGraph({
      deviceId: options.deviceId,
      eqSettings: options.eqSettings,
      stemLevels: options.stemLevels,
      micMuted: options.micMuted,
      onMeter: options.onMeter,
      onDeviceDisconnected: options.onDeviceDisconnected,
      maxDurationSec: 0,
      autoStopSilenceSec: 0,
      previewOnly: true,
    });
  }

  public async start(options: CaptureStartOptions): Promise<{ diskStreamed: boolean; mimeType: string }> {
    await this.buildLiveGraph({
      ...options,
      previewOnly: false,
    });
    return {
      diskStreamed: this.diskStreamed,
      mimeType: this.mimeType,
    };
  }

  private async buildLiveGraph(
    options: Omit<CaptureStartOptions, 'onChunk'> & {
      onChunk?: (chunk: Blob) => void;
      previewOnly: boolean;
    }
  ): Promise<void> {
    this.cleanup();
    this.isPreviewOnly = options.previewOnly;
    this.eqSettings = options.eqSettings;
    this.stemLevels = options.stemLevels ? { ...options.stemLevels } : { ...DEFAULT_STEM_LEVELS };
    this.micMuted = Boolean(options.micMuted);
    this.voxConfig = {
      enabled: Boolean(options.voxAutoPauseEnabled),
      thresholdDb: options.voxThresholdDb ?? -44,
      silenceDelaySec: options.voxSilenceDelaySec ?? 4,
    };
    this.processedChunks = [];
    this.rawChunks = [];
    this.totalEncodedBytes = 0;
    this.clipEvents = [];
    this.lastClipMarkedAt = -5;
    this.silentAccumSec = 0;
    this.pausedAccumMs = 0;
    this.manualPaused = false;
    this.voxPaused = false;
    this.autoStopTriggered = false;
    this.diskStreamed = false;
    this.gateState = createGateState();
    this.normalizerState = createNormalizerState();
    this.voxState = createVoxState();

    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Microphone recording is not supported in this browser.');
    }

    const baseConstraints: MediaTrackConstraints = {
      echoCancellation: Boolean(options.includeSystemAudio) && !options.eqSettings.headphoneMonitor,
      noiseSuppression: false,
      autoGainControl: options.eqSettings.autoGainControl,
      sampleRate: { ideal: 48000 },
      channelCount: { ideal: 1 },
    };
    const micConstraints: MediaTrackConstraints = options.deviceId
      ? { ...baseConstraints, deviceId: { exact: options.deviceId } }
      : baseConstraints;

    try {
      this.micStream = await navigator.mediaDevices.getUserMedia({ audio: micConstraints });
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      if (options.deviceId && (name === 'OverconstrainedError' || name === 'NotFoundError')) {
        this.micStream = await navigator.mediaDevices.getUserMedia({ audio: baseConstraints });
      } else {
        throw err;
      }
    }

    this.micStream.getAudioTracks().forEach((track) => {
      track.onended = () => {
        options.onDeviceDisconnected?.();
      };
    });

    if (!options.previewOnly && options.includeSystemAudio && navigator.mediaDevices.getDisplayMedia) {
      try {
        this.displayStream = await navigator.mediaDevices.getDisplayMedia({
          video: true,
          audio: {
            echoCancellation: true,
            noiseSuppression: false,
            autoGainControl: false,
          } as MediaTrackConstraints,
        });
        this.displayStream.getVideoTracks().forEach((t) => t.stop());
      } catch {
        this.displayStream = null;
      }
    }

    const AudioCtx =
      window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    try {
      this.audioCtx = new AudioCtx({ latencyHint: 'interactive' });
    } catch {
      this.audioCtx = new AudioCtx();
    }
    if (this.audioCtx.state === 'suspended') {
      await this.audioCtx.resume();
    }

    const mixBus = this.audioCtx.createGain();
    mixBus.gain.value = 1;

    const micSource = this.audioCtx.createMediaStreamSource(this.micStream);
    this.micMuteGainNode = this.audioCtx.createGain();
    this.micMuteGainNode.gain.value = this.micMuted ? 0 : 1;
    micSource.connect(this.micMuteGainNode);
    this.micMuteGainNode.connect(mixBus);

    if (this.displayStream && this.displayStream.getAudioTracks().length > 0) {
      const sysStream = new MediaStream(this.displayStream.getAudioTracks());
      const sysSource = this.audioCtx.createMediaStreamSource(sysStream);
      const sysGain = this.audioCtx.createGain();
      sysGain.gain.value = 0.9;
      sysSource.connect(sysGain);
      sysGain.connect(mixBus);
    }

    if (!options.previewOnly && options.backingAudioUrl) {
      const audioEl = new Audio(options.backingAudioUrl);
      audioEl.crossOrigin = 'anonymous';
      this.backingAudioEl = audioEl;
      const backingSource = this.audioCtx.createMediaElementSource(audioEl);
      const backingGain = this.audioCtx.createGain();
      backingGain.gain.value = 0.85;
      backingSource.connect(backingGain);
      backingGain.connect(mixBus);
      backingGain.connect(this.audioCtx.destination);
      await audioEl.play().catch(() => {});
    }

    this.preAnalyser = this.audioCtx.createAnalyser();
    this.preAnalyser.fftSize = 2048;
    mixBus.connect(this.preAnalyser);

    // Dry vs Wet A/B bypass routing
    const bypassed = Boolean(options.eqSettings.bypassProcessing);
    this.dryGainNode = this.audioCtx.createGain();
    this.dryGainNode.gain.value = bypassed ? 1 : 0;
    this.wetGainNode = this.audioCtx.createGain();
    this.wetGainNode.gain.value = bypassed ? 0 : 1;

    this.preAnalyser.connect(this.dryGainNode);

    // Wet chain: InputGain -> 7-Band EQ -> 8-Channel Live Instrument Mixer -> NoiseGate -> AutoNormalizer -> Compressor
    this.inputGainNode = this.audioCtx.createGain();
    this.inputGainNode.gain.value = options.eqSettings.inputGain;
    this.preAnalyser.connect(this.inputGainNode);

    let chainNode: AudioNode = this.inputGainNode;
    this.eqNodes = options.eqSettings.bands.map((band) => {
      const filter = this.audioCtx!.createBiquadFilter();
      filter.type = band.type;
      filter.frequency.value = band.freq;
      filter.Q.value = band.type === 'peaking' ? 1.2 : 0.7;
      filter.gain.value = band.gain;
      chainNode.connect(filter);
      chainNode = filter;
      return filter;
    });

    // Live 8-Channel Instrument & Voice Isolation Bus
    const mixerOut = this.audioCtx.createGain();
    this.liveStemGraph = buildLiveSoundIsolationGraph(this.audioCtx, chainNode, mixerOut, this.stemLevels);
    chainNode = mixerOut;

    this.gateGainNode = this.audioCtx.createGain();
    this.gateGainNode.gain.value = 1;
    chainNode.connect(this.gateGainNode);
    chainNode = this.gateGainNode;

    this.normalizerGainNode = this.audioCtx.createGain();
    this.normalizerGainNode.gain.value = 1;
    chainNode.connect(this.normalizerGainNode);
    chainNode = this.normalizerGainNode;

    this.compressorNode = this.audioCtx.createDynamicsCompressor();
    this.applyCompressorState(options.eqSettings.compressorEnabled);
    chainNode.connect(this.compressorNode);
    this.compressorNode.connect(this.wetGainNode);

    // Sum Dry + Wet into Safety Peak Limiter -> PostAnalyser
    this.limiterNode = this.audioCtx.createDynamicsCompressor();
    this.limiterNode.threshold.setValueAtTime(-1.5, this.audioCtx.currentTime);
    this.limiterNode.knee.setValueAtTime(3, this.audioCtx.currentTime);
    this.limiterNode.ratio.setValueAtTime(12, this.audioCtx.currentTime);
    this.limiterNode.attack.setValueAtTime(0.002, this.audioCtx.currentTime);
    this.limiterNode.release.setValueAtTime(0.08, this.audioCtx.currentTime);

    this.dryGainNode.connect(this.limiterNode);
    this.wetGainNode.connect(this.limiterNode);

    this.postAnalyser = this.audioCtx.createAnalyser();
    this.postAnalyser.fftSize = 1024;
    this.limiterNode.connect(this.postAnalyser);

    // Headphone monitor output
    const monitorLevel = Math.max(0, Math.min(1.2, options.eqSettings.monitorVolume ?? 0.9));
    this.monitorGainNode = this.audioCtx.createGain();
    this.monitorGainNode.gain.value = options.eqSettings.headphoneMonitor ? monitorLevel : 0;
    this.postAnalyser.connect(this.monitorGainNode);
    this.monitorGainNode.connect(this.audioCtx.destination);

    if (!options.previewOnly) {
      const targetFmt: RecordingFormat = options.targetFormat || 'mp3';
      const canStreamDirectPcm =
        Boolean(options.preferDirectDiskPcm) &&
        Boolean(options.onEncodedBytes) &&
        (targetFmt === 'mp3' || targetFmt === 'wav');

      if (canStreamDirectPcm && (targetFmt === 'mp3' || targetFmt === 'wav')) {
        this.mimeType = targetFmt === 'wav' ? 'audio/wav' : 'audio/mpeg';
        this.diskStreamed = true;
        this.diskEncoder = new StreamingDiskEncoder({
          format: targetFmt,
          sampleRate: this.audioCtx.sampleRate,
          bitrateKbps: options.bitrateKbps || 128,
        });
        const initialHeader = await this.diskEncoder.init();
        if (initialHeader && options.onDiskHeader) {
          await options.onDiskHeader(initialHeader, this.mimeType);
          this.totalEncodedBytes += initialHeader.byteLength;
        } else if (options.onDiskHeader) {
          await options.onDiskHeader(new Uint8Array(0), this.mimeType);
        }

        // Mono tap from postAnalyser -> ScriptProcessor -> Silent sink
        this.pcmTapNode = this.audioCtx.createGain();
        this.pcmTapNode.channelCount = 1;
        this.pcmTapNode.channelCountMode = 'explicit';
        this.postAnalyser.connect(this.pcmTapNode);

        this.pcmProcessorNode = this.audioCtx.createScriptProcessor(4096, 1, 1);
        this.pcmProcessorNode.onaudioprocess = (ev) => {
          if (this.effectivePaused || !this.diskEncoder) return;
          const samples = ev.inputBuffer.getChannelData(0);
          const flushed = this.diskEncoder.pushFloatSamples(samples);
          if (flushed && flushed.byteLength > 0) {
            this.totalEncodedBytes += flushed.byteLength;
            void options.onEncodedBytes?.(flushed, this.mimeType);
          }
        };
        this.silentSinkNode = this.audioCtx.createGain();
        this.silentSinkNode.gain.value = 0;

        this.pcmTapNode.connect(this.pcmProcessorNode);
        this.pcmProcessorNode.connect(this.silentSinkNode);
        this.silentSinkNode.connect(this.audioCtx.destination);
      } else {
        // Fallback WebM MediaRecorder stream (streams directly via onEncodedBytes if disk-backed, else RAM chunks)
        this.mimeType = getBestAudioMimeType() || 'audio/webm';
        const bps = (options.bitrateKbps || 128) * 1000;
        const recorderOpts: MediaRecorderOptions = this.mimeType
          ? { mimeType: this.mimeType, audioBitsPerSecond: bps }
          : { audioBitsPerSecond: bps };

        const processedDest = this.audioCtx.createMediaStreamDestination();
        this.postAnalyser.connect(processedDest);

        const rawDest = this.audioCtx.createMediaStreamDestination();
        mixBus.connect(rawDest);

        const primaryStream = options.eqSettings.bakeLiveEq || options.eqSettings.autoNormalizerEnabled
          ? processedDest.stream
          : rawDest.stream;

        try {
          this.processedRecorder = new MediaRecorder(primaryStream, recorderOpts);
        } catch {
          this.processedRecorder = new MediaRecorder(primaryStream);
        }

        const useDiskStreamForWebm = Boolean(options.preferDirectDiskPcm && options.onEncodedBytes);
        this.diskStreamed = useDiskStreamForWebm;
        if (useDiskStreamForWebm && options.onDiskHeader) {
          await options.onDiskHeader(new Uint8Array(0), this.mimeType);
        }

        this.processedRecorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) {
            this.totalEncodedBytes += ev.data.size;
            if (useDiskStreamForWebm && options.onEncodedBytes) {
              void ev.data.arrayBuffer().then((ab) => {
                void options.onEncodedBytes?.(new Uint8Array(ab), this.mimeType);
              });
            } else {
              this.processedChunks.push(ev.data);
              options.onChunk?.(ev.data);
            }
          }
        };

        if (!useDiskStreamForWebm && options.eqSettings.bakeLiveEq) {
          try {
            try {
              this.rawRecorder = new MediaRecorder(rawDest.stream, recorderOpts);
            } catch {
              this.rawRecorder = new MediaRecorder(rawDest.stream);
            }
            this.rawRecorder.ondataavailable = (ev) => {
              if (ev.data && ev.data.size > 0) this.rawChunks.push(ev.data);
            };
            this.rawRecorder.start(2000);
          } catch {
            this.rawRecorder = null;
          }
        }

        this.processedRecorder.start(2000);
      }

      this.startTimestamp = Date.now();
    }

    this.lastMeterTick = performance.now();
    let lastUiEmit = 0;
    const timeData = new Float32Array(this.preAnalyser.fftSize);

    const loop = () => {
      if (!this.preAnalyser || !this.postAnalyser || !this.audioCtx) return;
      const nowPerf = performance.now();
      const dtSec = Math.min(0.25, Math.max(0.005, (nowPerf - this.lastMeterTick) / 1000));
      this.lastMeterTick = nowPerf;

      this.preAnalyser.getFloatTimeDomainData(timeData);
      let sumSq = 0;
      let peak = 0;
      for (let i = 0; i < timeData.length; i++) {
        const v = Math.abs(timeData[i]);
        if (v > peak) peak = v;
        sumSq += v * v;
      }
      const rms = Math.sqrt(sumSq / timeData.length);
      const db = rms > 0.0001 ? 20 * Math.log10(rms) : -60;
      const peakDb = peak > 0.0001 ? Math.round(20 * Math.log10(peak)) : -60;
      const t = this.audioCtx.currentTime;

      // 1. Noise Gate with RMS hysteresis
      if (this.gateGainNode && this.eqSettings) {
        const gateStep = stepSmoothNoiseGate(this.gateState, db, {
          enabled: this.eqSettings.noiseGateEnabled && !this.eqSettings.bypassProcessing,
          thresholdDb: this.eqSettings.noiseGateThreshold,
          dtSec,
        });
        this.gateGainNode.gain.cancelScheduledValues(t);
        this.gateGainNode.gain.setTargetAtTime(gateStep.targetGain, t, gateStep.timeConstant);
      }

      // 2. Real-time Auto-Normalizer (loudness level regulator)
      let normDb = 0;
      let normActive = false;
      if (this.normalizerGainNode && this.eqSettings) {
        const normStep = stepAutoNormalizer(this.normalizerState, db, {
          enabled: this.eqSettings.autoNormalizerEnabled && !this.eqSettings.bypassProcessing,
          targetDb: this.eqSettings.normalizerTargetDb,
          dtSec,
        });
        normDb = normStep.gainDb;
        normActive = normStep.active;
        this.normalizerGainNode.gain.cancelScheduledValues(t);
        this.normalizerGainNode.gain.setTargetAtTime(normStep.targetGain, t, normStep.timeConstant);
      }

      const elapsedSec = this.getElapsedMs() / 1000;

      // Clip marker detection (> -0.5 dB / 0.94 peak) spaced at least 3s apart
      const isClipping = peak > 0.94;
      if (!options.previewOnly && !this.effectivePaused && isClipping && elapsedSec - this.lastClipMarkedAt >= 3) {
        this.lastClipMarkedAt = elapsedSec;
        const secRounded = Math.round(elapsedSec * 10) / 10;
        this.clipEvents.push(secRounded);
        options.onClipDetected?.(secRounded);
      }

      // 3. Smart VOX Auto-Pause / Auto-Resume
      if (!options.previewOnly) {
        const voxStep = stepVoxAutoPause(this.voxState, db, {
          enabled: this.voxConfig.enabled,
          manualPaused: this.manualPaused,
          thresholdDb: this.voxConfig.thresholdDb,
          silenceDelaySec: this.voxConfig.silenceDelaySec,
          dtSec,
        });
        if (voxStep.changed) {
          if (voxStep.action === 'auto-pause') {
            this.applyVoxPause();
            options.onVoxStateChange?.('auto-paused');
          } else if (voxStep.action === 'auto-resume') {
            this.applyVoxResume();
            options.onVoxStateChange?.('recording');
          }
        }
      }

      const isSilent = !this.effectivePaused && db < -54;
      if (isSilent) {
        this.silentAccumSec += dtSec;
      } else if (!this.effectivePaused) {
        this.silentAccumSec = 0;
      }

      // Max duration / Auto-stop silence guardrails (0 = unlimited / off)
      if (!options.previewOnly && !this.autoStopTriggered && !this.effectivePaused) {
        if (options.maxDurationSec > 0 && elapsedSec >= options.maxDurationSec) {
          this.autoStopTriggered = true;
          options.onAutoStopReason?.('max-duration');
        } else if (options.autoStopSilenceSec > 0 && this.silentAccumSec >= options.autoStopSilenceSec) {
          this.autoStopTriggered = true;
          options.onAutoStopReason?.('prolonged-silence');
        }
      }

      if (nowPerf - lastUiEmit >= 50) {
        lastUiEmit = nowPerf;
        options.onMeter({
          level: Math.min(1, Math.max(0, (db + 58) / 54)),
          db: Math.round(db),
          peakDb,
          isClipping,
          isSilent: this.silentAccumSec >= 5,
          silentSeconds: Math.floor(this.silentAccumSec),
          normalizerGainDb: normDb,
          normalizerActive: normActive,
          voxStatus: this.voxPaused ? 'auto-paused' : 'recording',
        });
      }
    };

    this.meterIntervalId = window.setInterval(loop, 25);
  }

  private applyVoxPause(): void {
    if (this.voxPaused || this.manualPaused) return;
    this.voxPaused = true;
    this.pauseStartedAt = Date.now();
    if (this.processedRecorder?.state === 'recording') this.processedRecorder.pause();
    if (this.rawRecorder?.state === 'recording') this.rawRecorder.pause();
  }

  private applyVoxResume(): void {
    if (!this.voxPaused) return;
    this.voxPaused = false;
    if (!this.manualPaused) {
      this.pausedAccumMs += Date.now() - this.pauseStartedAt;
      if (this.processedRecorder?.state === 'paused') this.processedRecorder.resume();
      if (this.rawRecorder?.state === 'paused') this.rawRecorder.resume();
    }
  }

  private applyCompressorState(enabled: boolean): void {
    if (!this.compressorNode || !this.audioCtx) return;
    const t = this.audioCtx.currentTime;
    if (enabled) {
      this.compressorNode.threshold.setTargetAtTime(-24, t, 0.02);
      this.compressorNode.knee.setTargetAtTime(24, t, 0.02);
      this.compressorNode.ratio.setTargetAtTime(2.6, t, 0.02);
      this.compressorNode.attack.setTargetAtTime(0.012, t, 0.02);
      this.compressorNode.release.setTargetAtTime(0.25, t, 0.02);
    } else {
      this.compressorNode.threshold.setTargetAtTime(0, t, 0.02);
      this.compressorNode.ratio.setTargetAtTime(1, t, 0.02);
    }
  }

  public updateEqSettings(next: EqSettings): void {
    const prev = this.eqSettings;
    this.eqSettings = next;
    if (!this.audioCtx) return;
    const t = this.audioCtx.currentTime;
    if (this.inputGainNode) {
      this.inputGainNode.gain.setTargetAtTime(next.inputGain, t, 0.02);
    }
    next.bands.forEach((band, idx) => {
      const node = this.eqNodes[idx];
      if (node) node.gain.setTargetAtTime(band.gain, t, 0.02);
    });
    this.applyCompressorState(next.compressorEnabled);

    const bypassed = Boolean(next.bypassProcessing);
    if (this.dryGainNode && this.wetGainNode) {
      this.dryGainNode.gain.setTargetAtTime(bypassed ? 1 : 0, t, 0.02);
      this.wetGainNode.gain.setTargetAtTime(bypassed ? 0 : 1, t, 0.02);
    }

    if (this.monitorGainNode) {
      const monitorLevel = Math.max(0, Math.min(1.2, next.monitorVolume ?? 0.9));
      this.monitorGainNode.gain.cancelScheduledValues(t);
      this.monitorGainNode.gain.setTargetAtTime(next.headphoneMonitor ? monitorLevel : 0, t, 0.025);
    }
    if (
      this.micStream &&
      (prev?.headphoneMonitor !== next.headphoneMonitor || prev?.autoGainControl !== next.autoGainControl)
    ) {
      this.micStream.getAudioTracks().forEach((track) => {
        track
          .applyConstraints({
            echoCancellation: Boolean(this.displayStream) && !next.headphoneMonitor,
            noiseSuppression: false,
            autoGainControl: next.autoGainControl,
          })
          .catch(() => {});
      });
    }
  }

  public updateStemLevels(next: StemLevels): void {
    this.stemLevels = { ...next };
    this.liveStemGraph?.updateLevels(next);
  }

  public setMicMuted(muted: boolean): void {
    this.micMuted = muted;
    if (this.micMuteGainNode && this.audioCtx) {
      this.micMuteGainNode.gain.setTargetAtTime(muted ? 0 : 1, this.audioCtx.currentTime, 0.015);
    }
  }

  public setVoxConfig(cfg: { enabled: boolean; thresholdDb: number; silenceDelaySec: number }): void {
    this.voxConfig = { ...cfg };
    if (!cfg.enabled && this.voxPaused) {
      this.applyVoxResume();
    }
  }

  public getElapsedMs(): number {
    if (!this.startTimestamp || this.isPreviewOnly) return 0;
    const currentPause = this.effectivePaused ? Date.now() - this.pauseStartedAt : 0;
    return Math.max(0, Date.now() - this.startTimestamp - this.pausedAccumMs - currentPause);
  }

  public getTotalEncodedBytes(): number {
    return this.totalEncodedBytes;
  }

  public pause(): void {
    if (this.manualPaused) return;
    if (!this.voxPaused) {
      this.pauseStartedAt = Date.now();
    }
    this.manualPaused = true;
    this.voxPaused = false;
    if (this.processedRecorder?.state === 'recording') this.processedRecorder.pause();
    if (this.rawRecorder?.state === 'recording') this.rawRecorder.pause();
    if (this.backingAudioEl) this.backingAudioEl.pause();
  }

  public resume(): void {
    if (!this.manualPaused && !this.voxPaused) return;
    this.manualPaused = false;
    this.voxPaused = false;
    this.voxState = createVoxState();
    this.pausedAccumMs += Date.now() - this.pauseStartedAt;
    if (this.processedRecorder?.state === 'paused') this.processedRecorder.resume();
    if (this.rawRecorder?.state === 'paused') this.rawRecorder.resume();
    if (this.backingAudioEl) this.backingAudioEl.play().catch(() => {});
  }

  public async stop(flushFinalBytes?: (bytes: Uint8Array, mimeType: string) => Promise<void>): Promise<StopCaptureResult> {
    const durationSec = Math.max(0.5, this.getElapsedMs() / 1000);
    const clips = [...this.clipEvents];
    const wasDiskStreamed = this.diskStreamed;

    // 1. Direct-to-disk StreamingDiskEncoder path
    if (this.diskEncoder) {
      const done = await this.diskEncoder.finish();
      if (done.tailBytes && done.tailBytes.byteLength > 0) {
        this.totalEncodedBytes += done.tailBytes.byteLength;
        await flushFinalBytes?.(done.tailBytes, this.mimeType);
      }
      const totalBytes = this.totalEncodedBytes;
      const mime = this.mimeType;
      this.cleanup();
      return {
        audioBlob: null,
        durationSec,
        mimeType: mime,
        totalEncodedBytes: totalBytes,
        wavHeaderPatch: done.wavHeaderPatch,
        clipEvents: clips,
        diskStreamed: true,
      };
    }

    // 2. MediaRecorder path
    const waitForStop = (rec: MediaRecorder | null) =>
      new Promise<void>((resolve) => {
        if (!rec || rec.state === 'inactive') {
          resolve();
          return;
        }
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          resolve();
        };
        const safetyTimer = setTimeout(finish, 3000);
        rec.onstop = () => {
          clearTimeout(safetyTimer);
          finish();
        };
        rec.onerror = () => {
          clearTimeout(safetyTimer);
          finish();
        };
        try {
          rec.stop();
        } catch {
          clearTimeout(safetyTimer);
          finish();
        }
      });

    await Promise.all([waitForStop(this.processedRecorder), waitForStop(this.rawRecorder)]);

    const finalMime = this.processedRecorder?.mimeType || this.mimeType || 'audio/webm';
    const audioBlob = wasDiskStreamed ? null : new Blob(this.processedChunks, { type: finalMime });
    const rawAudioBlob =
      this.rawChunks.length > 0 ? new Blob(this.rawChunks, { type: finalMime }) : undefined;
    const totalBytes = audioBlob ? audioBlob.size : this.totalEncodedBytes;

    this.cleanup();
    return {
      audioBlob,
      rawAudioBlob,
      durationSec,
      mimeType: finalMime,
      totalEncodedBytes: totalBytes,
      clipEvents: clips,
      diskStreamed: wasDiskStreamed,
    };
  }

  public cleanup(): void {
    if (this.meterIntervalId !== null) {
      clearInterval(this.meterIntervalId);
      this.meterIntervalId = null;
    }
    if (this.backingAudioEl) {
      this.backingAudioEl.pause();
      this.backingAudioEl.src = '';
      this.backingAudioEl = null;
    }
    this.pcmProcessorNode?.disconnect();
    this.pcmTapNode?.disconnect();
    this.silentSinkNode?.disconnect();
    this.liveStemGraph?.disconnect();
    this.micStream?.getTracks().forEach((t) => t.stop());
    this.displayStream?.getTracks().forEach((t) => t.stop());
    this.micStream = null;
    this.displayStream = null;
    if (this.audioCtx && this.audioCtx.state !== 'closed') {
      this.audioCtx.close().catch(() => {});
    }
    this.audioCtx = null;
    this.processedRecorder = null;
    this.rawRecorder = null;
    this.diskEncoder = null;
    this.eqNodes = [];
    this.liveStemGraph = null;
    this.micMuteGainNode = null;
    this.inputGainNode = null;
    this.gateGainNode = null;
    this.normalizerGainNode = null;
    this.compressorNode = null;
    this.dryGainNode = null;
    this.wetGainNode = null;
    this.limiterNode = null;
    this.monitorGainNode = null;
    this.preAnalyser = null;
    this.postAnalyser = null;
    this.pcmProcessorNode = null;
    this.pcmTapNode = null;
    this.silentSinkNode = null;
  }
}
