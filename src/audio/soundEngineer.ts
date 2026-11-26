import type { EqSettings } from '../types';
import { createGateState, stepSmoothNoiseGate } from './gateMath';

export interface LiveMeterSnapshot {
  level: number; // 0..1
  db: number; // -60..0
  isClipping: boolean;
  isSilent: boolean;
  silentSeconds: number;
}

export interface CaptureStartOptions {
  deviceId?: string;
  includeSystemAudio?: boolean;
  eqSettings: EqSettings;
  backingAudioUrl?: string;
  onChunk: (chunk: Blob) => void;
  onMeter: (snapshot: LiveMeterSnapshot) => void;
  onAutoStopReason?: (reason: 'max-duration' | 'prolonged-silence') => void;
  maxDurationSec: number;
  autoStopSilenceSec: number;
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

  private inputGainNode: GainNode | null = null;
  private eqNodes: BiquadFilterNode[] = [];
  private gateGainNode: GainNode | null = null;
  private compressorNode: DynamicsCompressorNode | null = null;
  private limiterNode: DynamicsCompressorNode | null = null;
  private monitorGainNode: GainNode | null = null;
  private preAnalyser: AnalyserNode | null = null;
  private postAnalyser: AnalyserNode | null = null;

  private processedRecorder: MediaRecorder | null = null;
  private rawRecorder: MediaRecorder | null = null;
  private processedChunks: Blob[] = [];
  private rawChunks: Blob[] = [];

  private meterIntervalId: number | null = null;
  private gateState = createGateState();
  private eqSettings: EqSettings | null = null;
  private silentAccumSec = 0;
  private lastMeterTick = 0;
  private startTimestamp = 0;
  private pausedAccumMs = 0;
  private pauseStartedAt = 0;
  private isPaused = false;
  private autoStopTriggered = false;
  private mimeType = 'audio/webm';

  public async start(options: CaptureStartOptions): Promise<void> {
    this.cleanup();
    this.eqSettings = options.eqSettings;
    this.processedChunks = [];
    this.rawChunks = [];
    this.silentAccumSec = 0;
    this.pausedAccumMs = 0;
    this.isPaused = false;
    this.autoStopTriggered = false;
    this.gateState = createGateState();

    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Microphone recording is not supported in this browser.');
    }

    // Disable browser WebRTC noiseSuppression/echoCancellation during direct studio monitoring so voice never sounds metallic or warbly.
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

    if (options.includeSystemAudio && navigator.mediaDevices.getDisplayMedia) {
      try {
        this.displayStream = await navigator.mediaDevices.getDisplayMedia({
          video: true,
          audio: {
            echoCancellation: true,
            noiseSuppression: false,
            autoGainControl: false,
          } as MediaTrackConstraints,
        });
        // Stop video tracks immediately — we only need call/tab audio
        this.displayStream.getVideoTracks().forEach((t) => t.stop());
      } catch {
        // User canceled screen/tab audio picker — fall back cleanly to microphone only
        this.displayStream = null;
      }
    }

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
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
    micSource.connect(mixBus);

    if (this.displayStream && this.displayStream.getAudioTracks().length > 0) {
      const sysStream = new MediaStream(this.displayStream.getAudioTracks());
      const sysSource = this.audioCtx.createMediaStreamSource(sysStream);
      const sysGain = this.audioCtx.createGain();
      sysGain.gain.value = 0.9;
      sysSource.connect(sysGain);
      sysGain.connect(mixBus);
    }

    // Optional Two-Track Voice-Over Layering
    if (options.backingAudioUrl) {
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

    // Raw tap (non-destructive safety master)
    const rawDest = this.audioCtx.createMediaStreamDestination();
    mixBus.connect(rawDest);

    // Sound engineering chain: InputGain -> PreAnalyser -> 7-Band EQ -> NoiseGate -> Compressor -> PostAnalyser
    this.inputGainNode = this.audioCtx.createGain();
    this.inputGainNode.gain.value = options.eqSettings.inputGain;
    mixBus.connect(this.inputGainNode);

    this.preAnalyser = this.audioCtx.createAnalyser();
    this.preAnalyser.fftSize = 2048;
    this.inputGainNode.connect(this.preAnalyser);

    let chainNode: AudioNode = this.preAnalyser;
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

    this.gateGainNode = this.audioCtx.createGain();
    this.gateGainNode.gain.value = 1;
    chainNode.connect(this.gateGainNode);
    chainNode = this.gateGainNode;

    this.compressorNode = this.audioCtx.createDynamicsCompressor();
    this.applyCompressorState(options.eqSettings.compressorEnabled);
    chainNode.connect(this.compressorNode);
    chainNode = this.compressorNode;

    // Transparent safety peak limiter so live headphone monitoring stays clear and never clips harshly
    this.limiterNode = this.audioCtx.createDynamicsCompressor();
    this.limiterNode.threshold.setValueAtTime(-1.5, this.audioCtx.currentTime);
    this.limiterNode.knee.setValueAtTime(3, this.audioCtx.currentTime);
    this.limiterNode.ratio.setValueAtTime(12, this.audioCtx.currentTime);
    this.limiterNode.attack.setValueAtTime(0.002, this.audioCtx.currentTime);
    this.limiterNode.release.setValueAtTime(0.08, this.audioCtx.currentTime);
    chainNode.connect(this.limiterNode);
    chainNode = this.limiterNode;

    this.postAnalyser = this.audioCtx.createAnalyser();
    this.postAnalyser.fftSize = 1024;
    chainNode.connect(this.postAnalyser);

    const processedDest = this.audioCtx.createMediaStreamDestination();
    this.postAnalyser.connect(processedDest);

    // Optional live headphone monitoring (smooth ramp + adjustable volume)
    const monitorLevel = Math.max(0, Math.min(1.2, options.eqSettings.monitorVolume ?? 0.9));
    this.monitorGainNode = this.audioCtx.createGain();
    this.monitorGainNode.gain.value = options.eqSettings.headphoneMonitor ? monitorLevel : 0;
    this.postAnalyser.connect(this.monitorGainNode);
    this.monitorGainNode.connect(this.audioCtx.destination);

    this.mimeType = getBestAudioMimeType();
    const recorderOpts: MediaRecorderOptions = this.mimeType
      ? { mimeType: this.mimeType, audioBitsPerSecond: 128000 }
      : { audioBitsPerSecond: 128000 };

    const primaryStream = options.eqSettings.bakeLiveEq ? processedDest.stream : rawDest.stream;
    try {
      this.processedRecorder = new MediaRecorder(primaryStream, recorderOpts);
    } catch {
      this.processedRecorder = new MediaRecorder(primaryStream);
    }
    this.processedRecorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        this.processedChunks.push(ev.data);
        options.onChunk(ev.data);
      }
    };

    // Always capture a separate raw backup if baking live EQ so user can still restore raw
    // Wrapped in try/catch for older Android 8-10 devices that limit concurrent hardware encoders
    if (options.eqSettings.bakeLiveEq) {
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

    this.processedRecorder.start(2000); // 2-second power-outage-safe disk & IndexedDB stream cadence
    this.startTimestamp = Date.now();
    this.lastMeterTick = performance.now();
    let lastUiEmit = 0;

    const timeData = new Float32Array(this.preAnalyser.fftSize);
    const loop = () => {
      if (!this.preAnalyser || !this.postAnalyser || !this.audioCtx) return;
      const nowPerf = performance.now();
      const dtSec = Math.min(0.25, (nowPerf - this.lastMeterTick) / 1000);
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

      // Smooth RMS-envelope noise gate with hysteresis and hold timer (eliminates pumping/fluctuation)
      if (this.gateGainNode && this.eqSettings) {
        const step = stepSmoothNoiseGate(this.gateState, db, {
          enabled: this.eqSettings.noiseGateEnabled,
          thresholdDb: this.eqSettings.noiseGateThreshold,
          dtSec,
        });
        const t = this.audioCtx.currentTime;
        this.gateGainNode.gain.cancelScheduledValues(t);
        this.gateGainNode.gain.setTargetAtTime(step.targetGain, t, step.timeConstant);
      }

      const isSilent = !this.isPaused && db < -54;
      if (isSilent) {
        this.silentAccumSec += dtSec;
      } else if (!this.isPaused) {
        this.silentAccumSec = 0;
      }

      const elapsedSec = this.getElapsedMs() / 1000;
      if (!this.autoStopTriggered && !this.isPaused) {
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
          isClipping: peak > 0.94,
          isSilent: this.silentAccumSec >= 5,
          silentSeconds: Math.floor(this.silentAccumSec),
        });
      }
    };

    // Steady 25ms interval keeps the noise gate responsive even if the window is unfocused
    this.meterIntervalId = window.setInterval(loop, 25);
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

  public getElapsedMs(): number {
    if (!this.startTimestamp) return 0;
    const currentPause = this.isPaused ? Date.now() - this.pauseStartedAt : 0;
    return Math.max(0, Date.now() - this.startTimestamp - this.pausedAccumMs - currentPause);
  }

  public pause(): void {
    if (!this.processedRecorder || this.processedRecorder.state !== 'recording') return;
    this.processedRecorder.pause();
    if (this.rawRecorder?.state === 'recording') this.rawRecorder.pause();
    if (this.backingAudioEl) this.backingAudioEl.pause();
    this.isPaused = true;
    this.pauseStartedAt = Date.now();
  }

  public resume(): void {
    if (!this.processedRecorder || this.processedRecorder.state !== 'paused') return;
    this.processedRecorder.resume();
    if (this.rawRecorder?.state === 'paused') this.rawRecorder.resume();
    if (this.backingAudioEl) this.backingAudioEl.play().catch(() => {});
    this.pausedAccumMs += Date.now() - this.pauseStartedAt;
    this.isPaused = false;
  }

  public async stop(): Promise<{ audioBlob: Blob; rawAudioBlob?: Blob; durationSec: number; mimeType: string }> {
    const durationSec = Math.max(0.5, this.getElapsedMs() / 1000);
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
    const audioBlob = new Blob(this.processedChunks, { type: finalMime });
    const rawAudioBlob =
      this.rawChunks.length > 0 ? new Blob(this.rawChunks, { type: finalMime }) : undefined;

    this.cleanup();
    return { audioBlob, rawAudioBlob, durationSec, mimeType: finalMime };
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
    this.eqNodes = [];
    this.inputGainNode = null;
    this.gateGainNode = null;
    this.compressorNode = null;
    this.limiterNode = null;
    this.monitorGainNode = null;
    this.preAnalyser = null;
    this.postAnalyser = null;
  }
}
