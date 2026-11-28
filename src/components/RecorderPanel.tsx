import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Flag,
  FolderOpen,
  HardDrive,
  Headphones,
  Infinity as InfinityIcon,
  Layers,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  MonitorSpeaker,
  Music,
  Pause,
  Pencil,
  Pin,
  PinOff,
  Play,
  RotateCcw,
  Sliders,
  Sparkles,
  Square,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import type {
  Bookmark,
  CustomStudioPreset,
  EqSettings,
  EqVisualStyle,
  PanelVisibility,
  PublicAppConfig,
  RecordingBitrateKbps,
  RecordingFormat,
  RecordingItem,
  StemLevels,
  VisualizerStyle,
} from '../types';
import {
  createStudioPreset,
  estimateRecordingHoursRemaining,
  formatDuration,
  formatFileSize,
  formatTimerMs,
} from '../audio/audioMath';
import { encodeBlobToTargetFormat } from '../audio/audioTools';
import { removeBookmark, updateBookmark, upsertBookmark } from '../audio/bookmarkUtils';
import {
  getBestAudioMimeType,
  isDesktopSystemAudioSupported,
  LiveSoundEngine,
  type LiveMeterSnapshot,
} from '../audio/soundEngineer';
import { SOUND_MIX_PRESETS } from '../audio/stemMixerEngine';
import type { CrashDraft } from '../storage/recordingDB';
import { useOnlineStatus, useWakeLock } from '../hooks/usePWA';
import {
  ensureNativeMicrophonePermission,
  formatMicPermissionError,
  getAvailableDiskSpace,
  isNativeApp,
} from '../utils/nativeBridge';
import { LiveAutoSaveController, type AutoSaveLocationDisplay } from '../utils/liveAutoSave';
import { LiveVisualizer } from './LiveVisualizer';
import { EqualizerConsole } from './EqualizerConsole';
import { LiveInstrumentMixer } from './LiveInstrumentMixer';

interface RecorderPanelProps {
  config: PublicAppConfig;
  eqSettings: EqSettings;
  onEqChange: (next: EqSettings) => void;
  eqStyle: EqVisualStyle;
  onEqStyleChange: (next: EqVisualStyle) => void;
  visualizerStyle: VisualizerStyle;
  onVisualizerStyleChange: (next: VisualizerStyle) => void;
  liveStemLevels: StemLevels;
  onLiveStemLevelsChange: (next: StemLevels) => void;
  recordingFormat: RecordingFormat;
  onRecordingFormatChange: (next: RecordingFormat) => void;
  recordingBitrateKbps: RecordingBitrateKbps;
  onRecordingBitrateChange: (next: RecordingBitrateKbps) => void;
  defaultFolder: RecordingItem['folder'];
  onDefaultFolderChange: (next: RecordingItem['folder']) => void;
  workerTag: string;
  onWorkerTagChange: (next: string) => void;
  selectedDeviceId: string;
  onSelectedDeviceIdChange: (next: string) => void;
  liveDictationEnabled: boolean;
  onLiveDictationEnabledChange: (next: boolean) => void;
  nonStopRecording: boolean;
  onNonStopRecordingChange: (next: boolean) => void;
  voxAutoPauseEnabled: boolean;
  onVoxAutoPauseChange: (next: boolean) => void;
  voxThresholdDb: number;
  voxSilenceDelaySec: number;
  onVoxConfigChange: (patch: { voxThresholdDb?: number; voxSilenceDelaySec?: number }) => void;
  panels: PanelVisibility;
  onPanelsChange: (patch: Partial<PanelVisibility>) => void;
  compactMode: boolean;
  onCompactModeChange: (next: boolean) => void;
  alwaysOnTop: boolean;
  onAlwaysOnTopChange: (next: boolean) => void;
  customPresets: CustomStudioPreset[];
  onSaveCustomPreset: (name: string) => void;
  onLoadCustomPreset: (preset: CustomStudioPreset) => void;
  onDeleteCustomPreset: (id: string) => void;
  activeProfile: string;
  voiceOverTarget: RecordingItem | null;
  onCancelVoiceOver: () => void;
  crashDraft: CrashDraft | null;
  onRecoverDraft: () => void;
  onDiscardDraft: () => void;
  onRecordingSaved: (recording: RecordingItem) => void;
  onRecordingStateChange?: (state: 'idle' | 'recording' | 'paused') => void;
  externalTriggerCount?: number;
  desktopShortcutAction?: { action: 'toggle-record' | 'toggle-pause' | 'mark-flag'; nonce: number } | null;
  autoSaveInfo: AutoSaveLocationDisplay | null;
  onOpenAutoSaveFolder?: () => void;
  onChangeAutoSaveFolder?: () => void;
}

const FOLDERS: RecordingItem['folder'][] = ['General', 'Meetings', 'Interviews', 'Voice Notes'];
const BITRATES: Array<{ value: RecordingBitrateKbps; label: string }> = [
  { value: 64, label: '64 kbps · Long Speech (~28 MB/hr)' },
  { value: 96, label: '96 kbps · Balanced (~43 MB/hr)' },
  { value: 128, label: '128 kbps · Standard (~57 MB/hr)' },
  { value: 192, label: '192 kbps · Studio Music (~86 MB/hr)' },
  { value: 320, label: '320 kbps · Max MP3' },
];

export const RecorderPanel: React.FC<RecorderPanelProps> = ({
  config,
  eqSettings,
  onEqChange,
  eqStyle,
  onEqStyleChange,
  visualizerStyle,
  onVisualizerStyleChange,
  liveStemLevels,
  onLiveStemLevelsChange,
  recordingFormat,
  onRecordingFormatChange,
  recordingBitrateKbps,
  onRecordingBitrateChange,
  defaultFolder: folder,
  onDefaultFolderChange: setFolder,
  workerTag,
  onWorkerTagChange: setWorkerTag,
  selectedDeviceId,
  onSelectedDeviceIdChange: setSelectedDeviceId,
  liveDictationEnabled,
  onLiveDictationEnabledChange: setLiveDictationEnabled,
  nonStopRecording,
  onNonStopRecordingChange,
  voxAutoPauseEnabled,
  onVoxAutoPauseChange,
  voxThresholdDb,
  voxSilenceDelaySec,
  onVoxConfigChange,
  panels,
  onPanelsChange,
  compactMode,
  onCompactModeChange,
  alwaysOnTop,
  onAlwaysOnTopChange,
  customPresets,
  onSaveCustomPreset,
  onLoadCustomPreset,
  onDeleteCustomPreset,
  activeProfile,
  voiceOverTarget,
  onCancelVoiceOver,
  crashDraft,
  onRecoverDraft,
  onDiscardDraft,
  onRecordingSaved,
  onRecordingStateChange,
  externalTriggerCount = 0,
  desktopShortcutAction = null,
  autoSaveInfo,
  onOpenAutoSaveFolder,
  onChangeAutoSaveFolder,
}) => {
  const [status, setStatus] = useState<'idle' | 'recording' | 'paused'>('idle');
  const [isFinalizing, setIsFinalizing] = useState(false);
  const [isPreviewing, setIsPreviewing] = useState(false);
  const [micMuted, setMicMuted] = useState(false);
  const [confirmLongStop, setConfirmLongStop] = useState(false);
  const [captureMode, setCaptureMode] = useState<'mic' | 'call'>('mic');
  const [title, setTitle] = useState('');
  const [elapsedMs, setElapsedMs] = useState(0);
  const [meter, setMeter] = useState<LiveMeterSnapshot>({
    level: 0,
    db: -60,
    peakDb: -60,
    isClipping: false,
    isSilent: false,
    silentSeconds: 0,
    normalizerGainDb: 0,
    normalizerActive: false,
    voxStatus: 'recording',
  });
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [flagNote, setFlagNote] = useState('');
  const [editingFlagId, setEditingFlagId] = useState<string | null>(null);
  const [editingFlagText, setEditingFlagText] = useState('');
  const [liveDiskBytes, setLiveDiskBytes] = useState(0);
  const [liveLastSavedAt, setLiveLastSavedAt] = useState<number | null>(null);
  const [liveDiskBacked, setLiveDiskBacked] = useState(false);
  const [diskFreeBytes, setDiskFreeBytes] = useState<number | null>(null);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [liveCaptionText, setLiveCaptionText] = useState('');

  const engineRef = useRef<LiveSoundEngine | null>(null);
  const liveAutoSaveRef = useRef<LiveAutoSaveController | null>(null);
  const timerRef = useRef<number | null>(null);
  const bookmarksRef = useRef<Bookmark[]>([]);
  const titleRef = useRef('');
  const workerTagRef = useRef('');
  const folderRef = useRef<RecordingItem['folder']>('General');
  const speechRecRef = useRef<{ stop: () => void } | null>(null);
  const backingUrlRef = useRef<string | null>(null);
  const lastTriggerRef = useRef<number>(externalTriggerCount);
  const lastShortcutNonceRef = useRef<number>(0);

  const supportsCallAudio = isDesktopSystemAudioSupported() && config.features.callAudioCapture;
  const supportsSpeechApi =
    typeof window !== 'undefined' &&
    Boolean(
      (window as unknown as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown }).SpeechRecognition ||
        (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition
    );

  const isOnline = useOnlineStatus();
  useWakeLock(status === 'recording');

  useEffect(() => {
    bookmarksRef.current = bookmarks;
  }, [bookmarks]);

  useEffect(() => {
    titleRef.current = title;
  }, [title]);

  useEffect(() => {
    workerTagRef.current = workerTag;
  }, [workerTag]);

  useEffect(() => {
    folderRef.current = folder;
  }, [folder]);

  useEffect(() => {
    void getAvailableDiskSpace().then((info) => {
      if (info?.ok) setDiskFreeBytes(info.freeBytes);
    });
  }, [status, autoSaveInfo?.recordingsPath]);

  useEffect(() => {
    if (status === 'idle') return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [status]);

  useEffect(() => {
    onRecordingStateChange?.(status);
  }, [status, onRecordingStateChange]);

  useEffect(() => {
    engineRef.current?.updateEqSettings(eqSettings);
  }, [eqSettings]);

  useEffect(() => {
    engineRef.current?.updateStemLevels(liveStemLevels);
  }, [liveStemLevels]);

  useEffect(() => {
    engineRef.current?.setMicMuted(micMuted);
  }, [micMuted]);

  useEffect(() => {
    engineRef.current?.setVoxConfig({
      enabled: voxAutoPauseEnabled,
      thresholdDb: voxThresholdDb,
      silenceDelaySec: voxSilenceDelaySec,
    });
  }, [voxAutoPauseEnabled, voxThresholdDb, voxSilenceDelaySec]);

  useEffect(() => {
    if (!panels.sessionDetails || !navigator.mediaDevices?.enumerateDevices) return;
    navigator.mediaDevices
      .enumerateDevices()
      .then((list) => setDevices(list.filter((d) => d.kind === 'audioinput')))
      .catch(() => {});
  }, [panels.sessionDetails]);

  const dockTriggerRef = useRef<{
    status: 'idle' | 'recording' | 'paused';
    start: () => void;
    stop: () => void;
    pauseToggle: () => void;
    markFlag: () => void;
  }>({
    status,
    start: () => void handleStart('mic'),
    stop: () => void requestStop(),
    pauseToggle: () => handlePauseToggle(),
    markFlag: () => handleAddFlag(),
  });
  dockTriggerRef.current = {
    status,
    start: () => void handleStart('mic'),
    stop: () => void requestStop(),
    pauseToggle: () => handlePauseToggle(),
    markFlag: () => handleAddFlag(),
  };

  useEffect(() => {
    if (externalTriggerCount !== lastTriggerRef.current) {
      lastTriggerRef.current = externalTriggerCount;
      if (dockTriggerRef.current.status === 'idle') {
        dockTriggerRef.current.start();
      } else {
        dockTriggerRef.current.stop();
      }
    }
  }, [externalTriggerCount]);

  useEffect(() => {
    if (!desktopShortcutAction || desktopShortcutAction.nonce === lastShortcutNonceRef.current) return;
    lastShortcutNonceRef.current = desktopShortcutAction.nonce;
    if (desktopShortcutAction.action === 'toggle-record') {
      if (dockTriggerRef.current.status === 'idle') dockTriggerRef.current.start();
      else dockTriggerRef.current.stop();
    } else if (desktopShortcutAction.action === 'toggle-pause' && dockTriggerRef.current.status !== 'idle') {
      dockTriggerRef.current.pauseToggle();
    } else if (desktopShortcutAction.action === 'mark-flag' && dockTriggerRef.current.status !== 'idle') {
      dockTriggerRef.current.markFlag();
    }
  }, [desktopShortcutAction]);

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
      engineRef.current?.cleanup();
      speechRecRef.current?.stop();
      if (backingUrlRef.current) URL.revokeObjectURL(backingUrlRef.current);
    };
  }, []);

  const hoursRemaining =
    diskFreeBytes !== null
      ? estimateRecordingHoursRemaining(diskFreeBytes, recordingFormat, recordingBitrateKbps)
      : null;

  const toggleMicPreview = async () => {
    if (status !== 'idle') return;
    setErrorMsg(null);
    if (isPreviewing) {
      engineRef.current?.cleanup();
      engineRef.current = null;
      setIsPreviewing(false);
      return;
    }
    const perm = await ensureNativeMicrophonePermission();
    if (!perm.granted) {
      setErrorMsg(perm.message || formatMicPermissionError('Microphone permission denied'));
      return;
    }
    const engine = new LiveSoundEngine();
    engineRef.current = engine;
    try {
      await engine.startPreview({
        deviceId: selectedDeviceId || undefined,
        eqSettings,
        stemLevels: liveStemLevels,
        micMuted,
        onMeter: setMeter,
        onDeviceDisconnected: () => {
          setIsPreviewing(false);
          engineRef.current = null;
          setErrorMsg('Audio input device disconnected. Check your microphone cable.');
        },
      });
      setIsPreviewing(true);
    } catch (err) {
      engine.cleanup();
      engineRef.current = null;
      setErrorMsg(formatMicPermissionError(err instanceof Error ? err.message : 'Unable to preview mic.'));
    }
  };

  const startLiveDictation = () => {
    if (!liveDictationEnabled || !config.features.localBrowserTranscription || !supportsSpeechApi) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    const SpeechCtor =
      (window as unknown as { SpeechRecognition?: new () => unknown; webkitSpeechRecognition?: new () => unknown })
        .SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => unknown }).webkitSpeechRecognition;
    if (!SpeechCtor) return;
    try {
      const rec = new SpeechCtor() as {
        continuous: boolean;
        interimResults: boolean;
        lang: string;
        onresult: (ev: { results: ArrayLike<{ 0: { transcript: string } }> }) => void;
        onerror?: () => void;
        start: () => void;
        stop: () => void;
      };
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang =
        config.policies.defaultLanguage && config.policies.defaultLanguage !== 'auto'
          ? config.policies.defaultLanguage
          : 'en-US';
      rec.onresult = (ev) => {
        let full = '';
        for (let i = 0; i < ev.results.length; i++) {
          full += `${ev.results[i][0].transcript} `;
        }
        setLiveCaptionText(full.trim());
      };
      rec.onerror = () => {
        speechRecRef.current = null;
      };
      rec.start();
      speechRecRef.current = rec;
    } catch {
      // Optional
    }
  };

  const applyQuickScenario = (scenario: 'meeting' | 'event' | 'music' | 'compact-speech') => {
    if (scenario === 'meeting') {
      onEqChange(createStudioPreset('office-voice', { ...eqSettings, autoNormalizerEnabled: true, compressorEnabled: true }));
      onLiveStemLevelsChange(SOUND_MIX_PRESETS.find((p) => p.id === 'lead-focus')?.levels || liveStemLevels);
      onRecordingFormatChange('mp3');
      onRecordingBitrateChange(128);
      setNoticeMsg('Applied "Meeting / Lecture" setup: Auto-Normalizer on, Lead Voice focus, 128 kbps MP3.');
    } else if (scenario === 'event') {
      onEqChange(createStudioPreset('soften-instruments', { ...eqSettings, autoNormalizerEnabled: true, compressorEnabled: true }));
      onLiveStemLevelsChange(SOUND_MIX_PRESETS.find((p) => p.id === 'reduce-drums')?.levels || liveStemLevels);
      onRecordingFormatChange('mp3');
      onRecordingBitrateChange(128);
      setNoticeMsg('Applied "Live Event / Church" setup: Drums toned down, voice clarity boosted, Auto-Normalizer on.');
    } else if (scenario === 'music') {
      onEqChange(createStudioPreset('flat', { ...eqSettings, autoNormalizerEnabled: false, compressorEnabled: false }));
      onLiveStemLevelsChange(SOUND_MIX_PRESETS[0].levels);
      onRecordingFormatChange('wav');
      onRecordingBitrateChange(192);
      setNoticeMsg('Applied "Lossless Music" setup: Flat neutral EQ + uncompressed WAV recording.');
    } else {
      onEqChange(createStudioPreset('office-voice', { ...eqSettings, autoNormalizerEnabled: true }));
      onRecordingFormatChange('mp3');
      onRecordingBitrateChange(64);
      onNonStopRecordingChange(true);
      setNoticeMsg('Applied "Marathon 8h+ Speech" setup: Non-Stop mode + 64 kbps MP3 (~28 MB per hour).');
    }
  };

  const handleStart = async (mode: 'mic' | 'call') => {
    if (isFinalizing) return;
    setErrorMsg(null);
    setNoticeMsg(null);
    setConfirmLongStop(false);

    if (isPreviewing) {
      engineRef.current?.cleanup();
      engineRef.current = null;
      setIsPreviewing(false);
    }

    const perm = await ensureNativeMicrophonePermission();
    if (!perm.granted) {
      setErrorMsg(perm.message || formatMicPermissionError('Microphone permission denied'));
      return;
    }

    setCaptureMode(mode);
    setBookmarks([]);
    setEditingFlagId(null);
    setEditingFlagText('');
    setLiveDiskBytes(0);
    setLiveLastSavedAt(null);
    setLiveDiskBacked(false);
    setLiveCaptionText('');

    const engine = new LiveSoundEngine();
    engineRef.current = engine;

    if (backingUrlRef.current) {
      URL.revokeObjectURL(backingUrlRef.current);
      backingUrlRef.current = null;
    }
    let backingUrl: string | undefined;
    if (voiceOverTarget && voiceOverTarget.audioBlob.size > 0) {
      backingUrl = URL.createObjectURL(voiceOverTarget.audioBlob);
      backingUrlRef.current = backingUrl;
    }

    const startedAt = Date.now();
    const effectiveTitle =
      title.trim() ||
      (voiceOverTarget
        ? `Voice-Over: ${voiceOverTarget.title}`
        : `Recording ${new Date(startedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`);

    const preferDirectDisk = isNativeApp();
    const initialMime =
      preferDirectDisk && recordingFormat === 'wav'
        ? 'audio/wav'
        : preferDirectDisk && recordingFormat === 'mp3'
          ? 'audio/mpeg'
          : getBestAudioMimeType() || 'audio/webm';

    const liveCtrl = new LiveAutoSaveController({
      title: effectiveTitle,
      workerTag: workerTag.trim(),
      folder,
      mimeType: initialMime,
      startedAt,
      bookmarks: [],
    });
    liveAutoSaveRef.current = liveCtrl;

    const maxDurationSec = nonStopRecording ? 0 : Math.max(0, config.policies.maxDurationMinutes * 60);
    const autoStopSilenceSec = Math.max(0, config.policies.autoStopSilenceMinutes * 60);

    try {
      const startInfo = await engine.start({
        deviceId: selectedDeviceId || undefined,
        includeSystemAudio: mode === 'call',
        eqSettings,
        stemLevels: liveStemLevels,
        backingAudioUrl: backingUrl,
        targetFormat: recordingFormat,
        bitrateKbps: recordingBitrateKbps,
        preferDirectDiskPcm: preferDirectDisk,
        voxAutoPauseEnabled,
        voxThresholdDb,
        voxSilenceDelaySec,
        micMuted,
        maxDurationSec,
        autoStopSilenceSec,
        onDiskHeader: async (headerBytes) => {
          const res = await liveCtrl.start(headerBytes.byteLength > 0 ? headerBytes : undefined);
          setLiveDiskBacked(res.diskBacked);
        },
        onEncodedBytes: (bytes) => {
          const curTitle = titleRef.current.trim() || effectiveTitle;
          return liveCtrl
            .appendBytes(bytes, {
              title: curTitle,
              workerTag: workerTagRef.current.trim(),
              folder: folderRef.current,
              durationSec: Math.round(engine.getElapsedMs() / 1000),
              bookmarks: bookmarksRef.current,
            })
            .then((res) => {
              setLiveDiskBytes(res.sizeBytes);
              setLiveLastSavedAt(res.savedAt);
              setLiveDiskBacked(res.diskBacked);
            });
        },
        onChunk: (chunk) => {
          const curTitle = titleRef.current.trim() || effectiveTitle;
          void liveCtrl
            .appendChunk(chunk, {
              title: curTitle,
              workerTag: workerTagRef.current.trim(),
              folder: folderRef.current,
              durationSec: Math.round(engine.getElapsedMs() / 1000),
              bookmarks: bookmarksRef.current,
            })
            .then((res) => {
              setLiveDiskBytes(res.sizeBytes);
              setLiveLastSavedAt(res.savedAt);
              setLiveDiskBacked(res.diskBacked);
            });
        },
        onMeter: setMeter,
        onVoxStateChange: (voxSt) => {
          setNoticeMsg(
            voxSt === 'auto-paused'
              ? 'Smart Auto-Pause engaged during silence — will resume automatically when sound returns.'
              : 'Sound detected — recording resumed automatically.'
          );
        },
        onDeviceDisconnected: () => {
          setNoticeMsg('Microphone disconnected unexpectedly! Audio saved safely — stopping session cleanly.');
          void handleStop();
        },
        onAutoStopReason: (reason) => {
          setNoticeMsg(
            reason === 'max-duration'
              ? `Reached configured max duration (${config.policies.maxDurationMinutes} min) and saved automatically.`
              : `Stopped automatically after ${config.policies.autoStopSilenceMinutes} minutes of silence.`
          );
          void handleStop();
        },
      });

      if (!startInfo.diskStreamed) {
        void liveCtrl.start().then((res) => setLiveDiskBacked(res.diskBacked));
      }

      setStatus('recording');
      setElapsedMs(0);
      startLiveDictation();
      timerRef.current = window.setInterval(() => {
        if (engineRef.current) {
          setElapsedMs(engineRef.current.getElapsedMs());
        }
      }, 100);
    } catch (err) {
      engine.cleanup();
      engineRef.current = null;
      void liveCtrl.discard();
      liveAutoSaveRef.current = null;
      const msg = err instanceof Error ? err.message : 'Unable to access microphone.';
      setErrorMsg(formatMicPermissionError(msg));
    }
  };

  const handlePauseToggle = () => {
    if (!engineRef.current) return;
    if (status === 'recording') {
      engineRef.current.pause();
      setStatus('paused');
    } else if (status === 'paused') {
      engineRef.current.resume();
      setStatus('recording');
    }
  };

  const requestStop = () => {
    if (elapsedMs >= 5 * 60 * 1000 && !confirmLongStop) {
      setConfirmLongStop(true);
      setTimeout(() => setConfirmLongStop(false), 6000);
      return;
    }
    setConfirmLongStop(false);
    void handleStop();
  };

  const handleStop = async () => {
    if (!engineRef.current || isFinalizing) return;
    setIsFinalizing(true);
    setConfirmLongStop(false);
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    speechRecRef.current?.stop();
    speechRecRef.current = null;

    const liveTitle = title.trim();
    try {
      const result = await engineRef.current.stop(async (tailBytes) => {
        if (liveAutoSaveRef.current) {
          await liveAutoSaveRef.current.appendBytes(tailBytes, {
            title: liveTitle || 'Recording',
            workerTag: workerTagRef.current.trim(),
            folder: folderRef.current,
            durationSec: Math.round(elapsedMs / 1000),
            bookmarks: bookmarksRef.current,
          });
        }
      });
      engineRef.current = null;
      if (backingUrlRef.current) {
        URL.revokeObjectURL(backingUrlRef.current);
        backingUrlRef.current = null;
      }

      const now = Date.now();
      const finalTitle =
        liveTitle ||
        (voiceOverTarget
          ? `Voice-Over: ${voiceOverTarget.title}`
          : `Recording · ${new Date(now).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`);
      const finalWorker =
        workerTag.trim() || (config.features.optionalProfiles && activeProfile !== 'All' ? activeProfile : '');

      let finalBlob: Blob;
      let finalMime = result.mimeType;
      let finalSize = result.totalEncodedBytes;
      let savedFilePath: string | undefined;

      if (result.diskStreamed) {
        const finalized = await liveAutoSaveRef.current?.finalize(
          null,
          {
            title: finalTitle,
            workerTag: finalWorker,
            folder,
            durationSec: result.durationSec,
            bookmarks: [...bookmarksRef.current],
          },
          { patchWavHeader: result.wavHeaderPatch }
        );
        savedFilePath = finalized?.savedFilePath;
        finalSize = finalized?.sizeBytes || result.totalEncodedBytes;
        finalBlob = new Blob([], { type: finalMime }); // Streams directly from disk!
      } else {
        const encoded = await encodeBlobToTargetFormat(
          result.audioBlob || new Blob([], { type: result.mimeType }),
          recordingFormat
        );
        if (encoded.fallbackUsed) {
          setNoticeMsg(
            `Saved in native WebM format because ${recordingFormat.toUpperCase()} encoding was unavailable for this short clip.`
          );
        }
        finalBlob = encoded.blob;
        finalMime = encoded.mimeType;
        finalSize = encoded.blob.size;
        const finalized = await liveAutoSaveRef.current?.finalize(encoded.blob, {
          title: finalTitle,
          workerTag: finalWorker,
          folder,
          durationSec: result.durationSec,
          bookmarks: [...bookmarksRef.current],
        });
        savedFilePath = finalized?.savedFilePath;
      }

      liveAutoSaveRef.current = null;

      const newItem: RecordingItem = {
        id: `rec_${now}_${Math.random().toString(36).slice(2, 6)}`,
        title: finalTitle,
        workerTag: finalWorker,
        profileName: config.features.optionalProfiles && activeProfile !== 'All' ? activeProfile : undefined,
        folder,
        createdAt: now,
        durationSec: result.durationSec,
        mimeType: finalMime,
        sizeBytes: finalSize,
        audioBlob: finalBlob,
        rawAudioBlob: result.rawAudioBlob,
        trimStartSec: 0,
        trimEndSec: result.durationSec,
        bookmarks: [...bookmarksRef.current],
        transcriptText: liveCaptionText,
        transcriptSegments: liveCaptionText
          ? [{ startSec: 0, endSec: result.durationSec, text: liveCaptionText }]
          : [],
        transcriptProvider: liveCaptionText ? 'Browser Dictation Draft' : undefined,
        aiResults: [],
        eqSnapshot: eqSettings,
        stemLevels: { ...liveStemLevels },
        localFilePath: savedFilePath,
        storageMode: result.diskStreamed && savedFilePath ? 'disk' : 'indexeddb',
        clipEvents: result.clipEvents,
        recordingBitrateKbps,
        deletedAt: null,
      };

      onRecordingSaved(newItem);
      setTitle('');
      setBookmarks([]);
      setLiveCaptionText('');
      setElapsedMs(0);
      setStatus('idle');
      if (voiceOverTarget) onCancelVoiceOver();
      if (savedFilePath) {
        setNoticeMsg(`Saved cleanly straight to disk: ${savedFilePath}`);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to finish saving recording.');
      setStatus('idle');
    } finally {
      setIsFinalizing(false);
    }
  };

  const handleAddFlag = () => {
    const cleanNote = flagNote.trim();
    const tSec = Math.round((elapsedMs / 1000) * 10) / 10;
    const next = upsertBookmark(bookmarksRef.current, {
      id: `bm_${Date.now()}`,
      timeSec: tSec,
      note: cleanNote || `Moment at ${formatDuration(tSec)}`,
    });
    bookmarksRef.current = next;
    setBookmarks(next);
    setFlagNote('');
    void liveAutoSaveRef.current?.updateMetadata({
      bookmarks: next,
      durationSec: Math.round(elapsedMs / 1000),
    });
  };

  const handleSaveFlagEdit = (id: string) => {
    const next = updateBookmark(bookmarksRef.current, id, { note: editingFlagText });
    bookmarksRef.current = next;
    setBookmarks(next);
    setEditingFlagId(null);
    setEditingFlagText('');
    void liveAutoSaveRef.current?.updateMetadata({ bookmarks: next });
  };

  const handleDeleteFlag = (id: string) => {
    const next = removeBookmark(bookmarksRef.current, id);
    bookmarksRef.current = next;
    setBookmarks(next);
    if (editingFlagId === id) {
      setEditingFlagId(null);
      setEditingFlagText('');
    }
    void liveAutoSaveRef.current?.updateMetadata({ bookmarks: next });
  };

  const vizActive = status === 'recording' || isPreviewing;

  /* ================= COMPACT MINI-MONITOR MODE ================= */
  if (compactMode) {
    return (
      <div className="studio-card rounded-2xl border border-slate-200 dark:border-slate-800 p-3.5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span
              className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                status === 'recording'
                  ? meter.voxStatus === 'auto-paused'
                    ? 'bg-amber-500 animate-pulse'
                    : 'bg-red-600 animate-pulse'
                  : status === 'paused'
                    ? 'bg-amber-500'
                    : 'bg-emerald-500'
              }`}
            />
            <span className="font-mono text-xl font-bold tabular-nums text-slate-900 dark:text-white">
              {formatTimerMs(elapsedMs)}
            </span>
            {liveDiskBytes > 0 && (
              <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                {formatFileSize(liveDiskBytes)}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {isNativeApp() && (
              <button
                type="button"
                onClick={() => onAlwaysOnTopChange(!alwaysOnTop)}
                title="Pin window Always on Top"
                className={`p-1.5 rounded-lg border text-xs cursor-pointer ${
                  alwaysOnTop
                    ? 'bg-blue-600 text-white border-blue-600'
                    : 'border-slate-200 dark:border-slate-700 text-slate-500'
                }`}
              >
                {alwaysOnTop ? <Pin className="w-3.5 h-3.5" /> : <PinOff className="w-3.5 h-3.5" />}
              </button>
            )}
            <button
              type="button"
              onClick={() => onCompactModeChange(false)}
              title="Expand Full Studio"
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <Maximize2 className="w-3.5 h-3.5" />
              Expand
            </button>
          </div>
        </div>

        <LiveVisualizer
          style={visualizerStyle}
          onStyleChange={onVisualizerStyleChange}
          active={vizActive}
          isPaused={status === 'paused' || meter.voxStatus === 'auto-paused'}
          db={meter.db}
          level={meter.level}
          isClipping={meter.isClipping}
          getFrame={() => engineRef.current?.getVisualizerFrame() || { timeDomain: new Uint8Array(64), frequency: new Uint8Array(64), level: 0, peakDb: -60 }}
          compact
        />

        <div className="flex flex-wrap items-center gap-2">
          {status === 'idle' ? (
            <button
              type="button"
              onClick={() => void handleStart('mic')}
              className="flex-1 inline-flex items-center justify-center gap-2 py-2.5 min-h-[42px] rounded-xl bg-red-600 text-white text-xs font-semibold hover:bg-red-700 cursor-pointer"
            >
              <Mic className="w-4 h-4" />
              Start Recording ({recordingFormat.toUpperCase()})
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={handlePauseToggle}
                className="px-3 py-2 min-h-[40px] rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-semibold cursor-pointer"
              >
                {status === 'recording' ? 'Pause' : 'Resume'}
              </button>
              <button
                type="button"
                onClick={handleAddFlag}
                className="px-3 py-2 min-h-[40px] rounded-xl bg-blue-600 text-white text-xs font-semibold cursor-pointer"
              >
                <Flag className="w-3.5 h-3.5 inline mr-1" />
                Flag
              </button>
              <button
                type="button"
                onClick={requestStop}
                className="flex-1 py-2 min-h-[40px] rounded-xl bg-red-600 text-white text-xs font-semibold cursor-pointer"
              >
                {confirmLongStop ? 'Tap Again to Stop' : 'Stop & Save'}
              </button>
            </>
          )}

          <button
            type="button"
            onClick={() => onPanelsChange({ volumeBar: !panels.volumeBar })}
            aria-expanded={panels.volumeBar}
            className="inline-flex items-center gap-1 px-2.5 py-2 min-h-[40px] rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer"
          >
            <Volume2 className="w-3.5 h-3.5" />
            Vol
          </button>
        </div>

        {panels.volumeBar && (
          <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950/80 border border-slate-200 dark:border-slate-800 space-y-2 text-xs">
            <div className="flex items-center gap-2">
              <span className="w-14 text-slate-600 dark:text-slate-300">Mic</span>
              <input
                type="range"
                min={0.2}
                max={3.0}
                step={0.05}
                value={eqSettings.inputGain}
                onChange={(e) => onEqChange({ ...eqSettings, inputGain: Number(e.target.value) })}
                className="studio-slider flex-1"
              />
              <span className="w-10 text-right font-mono">{Math.round(eqSettings.inputGain * 100)}%</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={eqSettings.headphoneMonitor}
                  onChange={(e) => onEqChange({ ...eqSettings, headphoneMonitor: e.target.checked })}
                  className="accent-blue-600"
                />
                Hear Live
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={eqSettings.autoNormalizerEnabled}
                  onChange={(e) => onEqChange({ ...eqSettings, autoNormalizerEnabled: e.target.checked })}
                  className="accent-blue-600"
                />
                Auto-Normalize
              </label>
              <button
                type="button"
                onClick={() => setMicMuted((m) => !m)}
                className={`px-2 py-0.5 rounded font-semibold cursor-pointer ${
                  micMuted ? 'bg-red-600 text-white' : 'bg-slate-200 dark:bg-slate-800'
                }`}
              >
                {micMuted ? 'Muted' : 'Mute'}
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  /* ================= FULL STUDIO CAPTURE DECK ================= */
  return (
    <div className="studio-card border border-slate-200/90 dark:border-slate-800 rounded-2xl p-4 sm:p-5 space-y-4">
      {/* Crash Recovery Banner */}
      {crashDraft && status === 'idle' && (
        <div
          role="alert"
          className="rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900/60 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        >
          <div className="text-sm text-amber-950 dark:text-amber-100">
            <p className="font-semibold">Unfinished recording saved safely before shutdown</p>
            <p className="text-xs text-amber-800 dark:text-amber-200/80 mt-0.5">
              “{crashDraft.title}” ({formatDuration(crashDraft.durationSec)}
              {crashDraft.sizeBytes ? ` · ${formatFileSize(crashDraft.sizeBytes)}` : ''})
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onRecoverDraft}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] rounded-lg bg-amber-600 text-white text-xs font-semibold hover:bg-amber-700 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Restore
            </button>
            <button
              type="button"
              onClick={onDiscardDraft}
              className="px-3 py-1.5 min-h-[36px] rounded-lg text-xs font-medium text-amber-900 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-900/40 cursor-pointer"
            >
              Discard
            </button>
          </div>
        </div>
      )}

      {/* Voice-Over Banner */}
      {voiceOverTarget && (
        <div className="rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-900/60 p-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <Layers className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
            <p className="text-xs font-semibold text-blue-950 dark:text-blue-100 truncate">
              Two-Track Voice-Over Active: “{voiceOverTarget.title}”
            </p>
          </div>
          <button
            type="button"
            onClick={onCancelVoiceOver}
            aria-label="Cancel voice-over mode"
            className="p-1.5 rounded-lg text-blue-700 dark:text-blue-300 hover:bg-blue-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Clean Studio Header + Readiness Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <span
            className={`w-2.5 h-2.5 rounded-full shrink-0 ${
              status === 'recording'
                ? meter.voxStatus === 'auto-paused'
                  ? 'bg-amber-500 animate-pulse'
                  : 'bg-red-600 animate-pulse'
                : status === 'paused'
                  ? 'bg-amber-500'
                  : isPreviewing
                    ? 'bg-sky-500 animate-pulse'
                    : 'bg-emerald-500'
            }`}
          />
          <h2 className="text-base sm:text-lg font-bold tracking-tight text-slate-900 dark:text-white truncate">
            Studio Capture
          </h2>
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
            {nonStopRecording ? (
              <>
                <InfinityIcon className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                Non-Stop
              </>
            ) : (
              `${config.policies.maxDurationMinutes}m Max`
            )}
          </span>
          {voxAutoPauseEnabled && (
            <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300">
              VOX On
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
          {hoursRemaining !== null && (
            <span className="hidden sm:inline font-mono tabular-nums px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800/80">
              ~{hoursRemaining}h free ({recordingFormat.toUpperCase()})
            </span>
          )}
          {status === 'idle' && (
            <button
              type="button"
              onClick={() => void toggleMicPreview()}
              className={`px-2.5 py-1 min-h-[28px] rounded-lg font-medium border transition-colors cursor-pointer ${
                isPreviewing
                  ? 'bg-sky-600 text-white border-sky-600'
                  : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              {isPreviewing ? 'Stop Mic Test' : 'Test Mic'}
            </button>
          )}
          <button
            type="button"
            onClick={() => onCompactModeChange(true)}
            title="Switch to Compact Mini-Monitor"
            className="inline-flex items-center gap-1 px-2.5 py-1 min-h-[28px] rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <Minimize2 className="w-3 h-3" />
            <span className="hidden sm:inline">Compact</span>
          </button>
        </div>
      </div>

      {/* Main Transport Deck */}
      <div className="studio-deck-well rounded-2xl border border-slate-200/80 dark:border-slate-800 p-4 sm:p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2 text-center sm:text-left">
          <div>
            <div
              data-testid="recording-timer"
              className="font-mono text-3xl sm:text-5xl font-bold tracking-tight text-slate-900 dark:text-white tabular-nums"
            >
              {formatTimerMs(elapsedMs)}
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
              {status === 'recording'
                ? meter.voxStatus === 'auto-paused'
                  ? 'Auto-paused during silence · waiting for sound…'
                  : liveDiskBacked
                    ? `Direct-to-disk active · ${formatFileSize(liveDiskBytes)} saved${
                        liveLastSavedAt
                          ? ` (${new Date(liveLastSavedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })})`
                          : ''
                      }`
                    : `Live safety buffer · ${formatFileSize(liveDiskBytes)}`
                : status === 'paused'
                  ? 'Paused · Saved safely on disk'
                  : `${recordingFormat.toUpperCase()} · ${recordingBitrateKbps} kbps · ${
                      eqSettings.autoNormalizerEnabled ? 'Auto-Normalizer On' : 'Normalizer Off'
                    }`}
            </p>
          </div>

          {eqSettings.autoNormalizerEnabled && vizActive && (
            <div className="inline-flex items-center gap-1.5 self-center sm:self-auto px-2.5 py-1 rounded-full bg-white/80 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-700 text-[11px] font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
              <Activity className="w-3 h-3" />
              Auto-Level: {meter.normalizerGainDb >= 0 ? `+${meter.normalizerGainDb}` : meter.normalizerGainDb} dB
            </div>
          )}
        </div>

        <LiveVisualizer
          style={visualizerStyle}
          onStyleChange={onVisualizerStyleChange}
          active={vizActive}
          isPaused={status === 'paused' || meter.voxStatus === 'auto-paused'}
          db={meter.db}
          level={meter.level}
          isClipping={meter.isClipping}
          getFrame={() =>
            engineRef.current?.getVisualizerFrame() || {
              timeDomain: new Uint8Array(64),
              frequency: new Uint8Array(64),
              level: 0,
              peakDb: -60,
            }
          }
        />

        {status === 'recording' && meter.isSilent && !voxAutoPauseEnabled && (
          <div
            role="alert"
            className="flex items-center justify-center gap-2 rounded-lg bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-900 px-3 py-1.5 text-xs font-medium text-amber-800 dark:text-amber-200"
          >
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>No sound for {meter.silentSeconds}s — check mic mute or turn on Smart Auto-Pause.</span>
          </div>
        )}

        {/* Primary Transport Buttons */}
        <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
          {status === 'idle' ? (
            <>
              <button
                type="button"
                disabled={isFinalizing}
                onClick={() => void handleStart('mic')}
                className="inline-flex items-center justify-center gap-2.5 px-7 py-3 min-h-[48px] rounded-xl bg-gradient-to-b from-red-500 to-red-600 text-white font-semibold text-sm sm:text-base hover:from-red-600 hover:to-red-700 active:scale-[0.98] transition-all shadow-md shadow-red-600/20 cursor-pointer disabled:opacity-50"
              >
                <Mic className="w-5 h-5" aria-hidden="true" />
                <span>
                  {isFinalizing
                    ? `Saving ${recordingFormat.toUpperCase()}…`
                    : voiceOverTarget
                      ? 'Record Voice-Over'
                      : 'Start Recording'}
                </span>
              </button>

              {supportsCallAudio && (
                <button
                  type="button"
                  disabled={isFinalizing}
                  onClick={() => void handleStart('call')}
                  className="hidden md:inline-flex items-center justify-center gap-2 px-4 py-3 min-h-[48px] rounded-xl bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-100 font-medium text-xs sm:text-sm hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer disabled:opacity-50"
                >
                  <MonitorSpeaker className="w-4 h-4 text-blue-600 dark:text-sky-400" />
                  <span>Call + Mic</span>
                </button>
              )}
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={handlePauseToggle}
                className="inline-flex items-center justify-center gap-2 px-5 py-3 min-h-[46px] rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 font-semibold text-sm hover:bg-slate-800 cursor-pointer"
              >
                {status === 'recording' ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                <span>{status === 'recording' ? 'Pause' : 'Resume'}</span>
              </button>

              <button
                type="button"
                disabled={isFinalizing}
                onClick={requestStop}
                className={`inline-flex items-center justify-center gap-2 px-6 py-3 min-h-[46px] rounded-xl font-semibold text-sm transition-colors cursor-pointer disabled:opacity-60 ${
                  confirmLongStop
                    ? 'bg-amber-600 text-white hover:bg-amber-700'
                    : 'bg-red-600 text-white hover:bg-red-700'
                }`}
              >
                <Square className="w-4 h-4 fill-current" />
                <span>
                  {isFinalizing
                    ? `Finalizing ${recordingFormat.toUpperCase()}…`
                    : confirmLongStop
                      ? 'Confirm Stop Long Recording'
                      : 'Finish & Save'}
                </span>
              </button>
            </>
          )}
        </div>

        {/* One-Click Volume Control Bar Toggle DIRECTLY below Recording Controls */}
        <div className="pt-1 flex flex-col items-center">
          <button
            type="button"
            onClick={() => onPanelsChange({ volumeBar: !panels.volumeBar })}
            aria-expanded={panels.volumeBar}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[30px] rounded-full text-xs font-medium bg-white/80 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-blue-500 transition-colors cursor-pointer"
          >
            <Volume2 className="w-3.5 h-3.5 text-blue-600 dark:text-sky-400" />
            <span>Volume Control</span>
            {panels.volumeBar ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>

          {panels.volumeBar && (
            <div className="mt-2.5 w-full rounded-xl bg-white/95 dark:bg-slate-900/95 border border-slate-200 dark:border-slate-800 p-3 space-y-2.5 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <div className="flex justify-between">
                    <label htmlFor="quick-mic-gain" className="font-medium text-slate-700 dark:text-slate-200">
                      Mic Gain Boost
                    </label>
                    <span className="font-mono tabular-nums text-slate-600 dark:text-slate-400">
                      {Math.round(eqSettings.inputGain * 100)}%
                    </span>
                  </div>
                  <input
                    id="quick-mic-gain"
                    type="range"
                    min={0.2}
                    max={3.0}
                    step={0.05}
                    value={eqSettings.inputGain}
                    onChange={(e) => onEqChange({ ...eqSettings, inputGain: Number(e.target.value) })}
                    className="studio-slider w-full"
                  />
                </div>

                <div className="space-y-1">
                  <div className="flex justify-between">
                    <label htmlFor="quick-monitor-vol" className="font-medium text-slate-700 dark:text-slate-200">
                      Live Monitor Volume
                    </label>
                    <span className="font-mono tabular-nums text-slate-600 dark:text-slate-400">
                      {Math.round((eqSettings.monitorVolume ?? 0.9) * 100)}%
                    </span>
                  </div>
                  <input
                    id="quick-monitor-vol"
                    type="range"
                    min={0}
                    max={1.2}
                    step={0.05}
                    disabled={!eqSettings.headphoneMonitor}
                    value={eqSettings.monitorVolume ?? 0.9}
                    onChange={(e) => onEqChange({ ...eqSettings, monitorVolume: Number(e.target.value) })}
                    className="studio-slider w-full disabled:opacity-40"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => onEqChange({ ...eqSettings, headphoneMonitor: !eqSettings.headphoneMonitor })}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg font-medium border cursor-pointer ${
                    eqSettings.headphoneMonitor
                      ? 'bg-blue-600 text-white border-blue-600'
                      : 'bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                  }`}
                >
                  <Headphones className="w-3.5 h-3.5" />
                  Hear Live Mix {eqSettings.headphoneMonitor ? 'On' : 'Off'}
                </button>

                <button
                  type="button"
                  onClick={() =>
                    onEqChange({ ...eqSettings, autoNormalizerEnabled: !eqSettings.autoNormalizerEnabled })
                  }
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg font-medium border cursor-pointer ${
                    eqSettings.autoNormalizerEnabled
                      ? 'bg-emerald-600 text-white border-emerald-600'
                      : 'bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                  }`}
                >
                  <Activity className="w-3.5 h-3.5" />
                  Auto-Normalizer {eqSettings.autoNormalizerEnabled ? 'On' : 'Off'}
                </button>

                <button
                  type="button"
                  onClick={() => setMicMuted((m) => !m)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg font-medium border cursor-pointer ${
                    micMuted
                      ? 'bg-red-600 text-white border-red-600'
                      : 'bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                  }`}
                >
                  {micMuted ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
                  {micMuted ? 'Mic Muted' : 'Mute Mic'}
                </button>

                <button
                  type="button"
                  onClick={() => onEqChange({ ...eqSettings, bypassProcessing: !eqSettings.bypassProcessing })}
                  title="Compare raw vs. processed sound in real time"
                  className={`ml-auto px-2.5 py-1.5 rounded-lg font-medium border cursor-pointer ${
                    eqSettings.bypassProcessing
                      ? 'bg-amber-600 text-white border-amber-600'
                      : 'bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  A/B: {eqSettings.bypassProcessing ? 'Raw Bypass' : 'Studio Processed'}
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Live Moment Flags Bar while recording */}
        {status !== 'idle' && config.features.momentFlags && (
          <div className="pt-3 border-t border-slate-200/80 dark:border-slate-800 space-y-2">
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={flagNote}
                onChange={(e) => setFlagNote(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddFlag();
                  }
                }}
                placeholder="Note for this moment (e.g. Main speech started)…"
                aria-label="Bookmark note"
                className="flex-1 min-h-[38px] px-3 py-1.5 text-xs rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
              />
              <button
                type="button"
                onClick={handleAddFlag}
                className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[38px] rounded-lg bg-blue-600 text-white text-xs font-medium hover:bg-blue-700 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Flag className="w-3.5 h-3.5" />
                Mark Moment
              </button>
            </div>
            {bookmarks.length > 0 && (
              <div className="space-y-1 max-h-36 overflow-y-auto">
                {bookmarks.map((bm) => (
                  <div
                    key={bm.id}
                    className="flex items-center justify-between gap-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 px-2.5 py-1.5 text-xs"
                  >
                    {editingFlagId === bm.id ? (
                      <div className="flex items-center gap-1.5 w-full">
                        <span className="font-mono tabular-nums text-blue-600 dark:text-blue-400">
                          {formatDuration(bm.timeSec)}
                        </span>
                        <input
                          type="text"
                          value={editingFlagText}
                          onChange={(e) => setEditingFlagText(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') handleSaveFlagEdit(bm.id);
                            else if (e.key === 'Escape') setEditingFlagId(null);
                          }}
                          className="flex-1 min-h-[28px] px-2 py-0.5 text-xs rounded border border-blue-500 bg-slate-50 dark:bg-slate-950"
                          autoFocus
                        />
                        <button
                          type="button"
                          onClick={() => handleSaveFlagEdit(bm.id)}
                          aria-label="Save edited flag"
                          className="p-1 rounded bg-blue-600 text-white cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <>
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="font-mono tabular-nums text-blue-600 dark:text-blue-400">
                            {formatDuration(bm.timeSec)}
                          </span>
                          <span className="truncate text-slate-700 dark:text-slate-200">{bm.note}</span>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingFlagId(bm.id);
                              setEditingFlagText(bm.note);
                            }}
                            aria-label="Edit flag note"
                            className="p-1 text-slate-500 hover:text-blue-600 cursor-pointer"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteFlag(bm.id)}
                            aria-label="Delete flag"
                            className="p-1 text-slate-500 hover:text-red-600 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Intelligent Show/Hide Section Toggle Strip (Remembered Automatically) */}
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Workspace sections">
        <button
          type="button"
          onClick={() => onPanelsChange({ sessionDetails: !panels.sessionDetails })}
          aria-expanded={panels.sessionDetails}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[34px] rounded-xl text-xs font-semibold border transition-colors cursor-pointer ${
            panels.sessionDetails
              ? 'bg-slate-900 dark:bg-sky-500 text-white dark:text-slate-950 border-slate-900 dark:border-sky-500'
              : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-blue-500'
          }`}
        >
          <HardDrive className="w-3.5 h-3.5" />
          <span>Session &amp; Format ({recordingFormat.toUpperCase()})</span>
          {panels.sessionDetails ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
        </button>

        {config.features.liveEqualizer && (
          <button
            type="button"
            onClick={() => onPanelsChange({ equalizer: !panels.equalizer })}
            aria-expanded={panels.equalizer}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[34px] rounded-xl text-xs font-semibold border transition-colors cursor-pointer ${
              panels.equalizer
                ? 'bg-slate-900 dark:bg-sky-500 text-white dark:text-slate-950 border-slate-900 dark:border-sky-500'
                : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-blue-500'
            }`}
          >
            <Sliders className="w-3.5 h-3.5" />
            <span>Equalizer</span>
            {panels.equalizer ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
        )}

        {config.features.stemMixer && (
          <button
            type="button"
            onClick={() => onPanelsChange({ liveMixer: !panels.liveMixer })}
            aria-expanded={panels.liveMixer}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[34px] rounded-xl text-xs font-semibold border transition-colors cursor-pointer ${
              panels.liveMixer
                ? 'bg-slate-900 dark:bg-sky-500 text-white dark:text-slate-950 border-slate-900 dark:border-sky-500'
                : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-blue-500'
            }`}
          >
            <Music className="w-3.5 h-3.5" />
            <span>Live Instruments</span>
            {panels.liveMixer ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
        )}

        <button
          type="button"
          onClick={() => onPanelsChange({ library: !panels.library })}
          aria-expanded={panels.library}
          className={`ml-auto inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[34px] rounded-xl text-xs font-semibold border transition-colors cursor-pointer ${
            panels.library
              ? 'bg-blue-50 dark:bg-blue-950/50 border-blue-300 dark:border-blue-800 text-blue-700 dark:text-blue-300'
              : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
          }`}
        >
          <span>{panels.library ? 'Hide Recordings List' : 'Show Recordings List'}</span>
        </button>
      </div>

      {/* SECTION 1 (Collapsible): Session Details, Format, Quality, Scenarios, Non-Stop, VOX & Auto-Save Folder */}
      {panels.sessionDetails && (
        <div className="pt-4 border-t border-slate-200/80 dark:border-slate-800 space-y-4">
          {/* Novice One-Tap Scenario Cards */}
          <div className="space-y-1.5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-blue-600 dark:text-sky-400" />
              One-Tap Studio Setup (For Beginners)
            </div>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => applyQuickScenario('meeting')}
                className="px-2.5 py-1.5 min-h-[30px] rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-medium hover:border-blue-500 cursor-pointer"
              >
                Meeting / Lecture
              </button>
              <button
                type="button"
                onClick={() => applyQuickScenario('event')}
                className="px-2.5 py-1.5 min-h-[30px] rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-medium hover:border-blue-500 cursor-pointer"
              >
                Live Event / Church Band
              </button>
              <button
                type="button"
                onClick={() => applyQuickScenario('compact-speech')}
                className="px-2.5 py-1.5 min-h-[30px] rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-medium hover:border-blue-500 cursor-pointer"
              >
                8h+ Marathon Speech
              </button>
              <button
                type="button"
                onClick={() => applyQuickScenario('music')}
                className="px-2.5 py-1.5 min-h-[30px] rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-medium hover:border-blue-500 cursor-pointer"
              >
                Lossless Studio Music
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
            <div className="sm:col-span-5">
              <label htmlFor="rec-title" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Title (optional)
              </label>
              <input
                id="rec-title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Client call or Sunday service"
                className="w-full min-h-[38px] px-3 py-1.5 text-sm rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800"
              />
            </div>

            <div className="sm:col-span-4">
              <label htmlFor="rec-worker" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Your name (optional)
              </label>
              <input
                id="rec-worker"
                type="text"
                value={workerTag}
                onChange={(e) => setWorkerTag(e.target.value)}
                placeholder="e.g. Sarah"
                className="w-full min-h-[38px] px-3 py-1.5 text-sm rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800"
              />
            </div>

            <div className="sm:col-span-3">
              <label htmlFor="rec-folder" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Folder
              </label>
              <select
                id="rec-folder"
                value={folder}
                onChange={(e) => setFolder(e.target.value as RecordingItem['folder'])}
                className="w-full min-h-[38px] px-2.5 py-1.5 text-sm rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800"
              >
                {FOLDERS.map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </select>
            </div>

            <div className="sm:col-span-4">
              <label htmlFor="rec-format" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Recording Format
              </label>
              <select
                id="rec-format"
                disabled={status !== 'idle' || isFinalizing}
                value={recordingFormat}
                onChange={(e) => onRecordingFormatChange(e.target.value as RecordingFormat)}
                className="w-full min-h-[38px] px-2.5 py-1.5 text-sm rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 disabled:opacity-50"
              >
                <option value="mp3">MP3 (.mp3 · Universal)</option>
                <option value="wav">WAV (.wav · Lossless)</option>
                <option value="webm">WebM (.webm · Native)</option>
              </select>
            </div>

            <div className="sm:col-span-4">
              <label htmlFor="rec-bitrate" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Audio Quality
              </label>
              <select
                id="rec-bitrate"
                disabled={status !== 'idle' || recordingFormat === 'wav'}
                value={recordingBitrateKbps}
                onChange={(e) => onRecordingBitrateChange(Number(e.target.value) as RecordingBitrateKbps)}
                className="w-full min-h-[38px] px-2.5 py-1.5 text-xs rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 disabled:opacity-50"
              >
                {BITRATES.map((b) => (
                  <option key={b.value} value={b.value}>
                    {b.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="sm:col-span-4">
              <label htmlFor="mic-picker" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Microphone Input
              </label>
              <select
                id="mic-picker"
                disabled={status !== 'idle'}
                value={selectedDeviceId}
                onChange={(e) => setSelectedDeviceId(e.target.value)}
                className="w-full min-h-[38px] px-2.5 py-1.5 text-xs rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 disabled:opacity-50"
              >
                <option value="">System Default Mic</option>
                {devices.map((d, idx) => (
                  <option key={d.deviceId || idx} value={d.deviceId}>
                    {d.label || `Microphone ${idx + 1}`}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Non-Stop Recording & Smart Auto-Pause on Silence (VOX) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <label className="flex items-center justify-between gap-2 p-3 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 cursor-pointer">
              <div>
                <div className="font-semibold text-slate-900 dark:text-slate-100">
                  Non-Stop Recording (Unlimited)
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  Record 6–12+ hours straight until you click Stop yourself.
                </div>
              </div>
              <input
                type="checkbox"
                checked={nonStopRecording}
                onChange={(e) => onNonStopRecordingChange(e.target.checked)}
                className="h-4 w-4 rounded accent-blue-600 shrink-0"
              />
            </label>

            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 space-y-2">
              <label className="flex items-center justify-between gap-2 cursor-pointer">
                <div>
                  <div className="font-semibold text-slate-900 dark:text-slate-100">
                    Smart Auto-Pause on Silence (VOX)
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    Pauses during quiet gaps &amp; resumes automatically on sound.
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={voxAutoPauseEnabled}
                  onChange={(e) => onVoxAutoPauseChange(e.target.checked)}
                  className="h-4 w-4 rounded accent-blue-600 shrink-0"
                />
              </label>
              {voxAutoPauseEnabled && (
                <div className="flex items-center justify-between gap-2 pt-1 text-[11px] text-slate-600 dark:text-slate-300">
                  <span>Pause after quiet (sec):</span>
                  <input
                    type="number"
                    min={1}
                    max={30}
                    value={voxSilenceDelaySec}
                    onChange={(e) =>
                      onVoxConfigChange({ voxSilenceDelaySec: Math.max(1, Math.min(30, Number(e.target.value))) })
                    }
                    className="w-16 px-2 py-0.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-mono text-center"
                  />
                </div>
              )}
            </div>
          </div>

          {config.features.localBrowserTranscription && supportsSpeechApi && (
            <label className="flex items-center justify-between gap-3 p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 text-xs cursor-pointer">
              <span className="text-slate-700 dark:text-slate-300">
                Browser Live Dictation Draft {isOnline ? '(when online)' : '(requires online speech service)'}
              </span>
              <input
                type="checkbox"
                disabled={!isOnline || status !== 'idle'}
                checked={liveDictationEnabled}
                onChange={(e) => setLiveDictationEnabled(e.target.checked)}
                className="h-4 w-4 rounded accent-blue-600"
              />
            </label>
          )}

          {/* Auto-Save Disk Folder Info */}
          <div className="rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-slate-600 dark:text-slate-300 truncate min-w-0">
              <strong className="text-slate-800 dark:text-slate-100">Auto-saves straight to:</strong>{' '}
              <span className="font-mono text-[11px]">
                {autoSaveInfo?.recordingsPath || 'Local Device Storage'}
              </span>
            </span>
            {autoSaveInfo?.canOpenFolder && (
              <div className="flex items-center gap-1.5 shrink-0">
                {onOpenAutoSaveFolder && (
                  <button
                    type="button"
                    onClick={onOpenAutoSaveFolder}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] font-medium cursor-pointer"
                  >
                    <FolderOpen className="w-3 h-3" />
                    Open
                  </button>
                )}
                {status === 'idle' && autoSaveInfo.canChangeFolder && onChangeAutoSaveFolder && (
                  <button
                    type="button"
                    onClick={onChangeAutoSaveFolder}
                    className="px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] font-medium cursor-pointer"
                  >
                    Change
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* SECTION 2 (Collapsible): 6-Style 7-Band Live Equalizer */}
      {panels.equalizer && config.features.liveEqualizer && (
        <EqualizerConsole
          settings={eqSettings}
          eqStyle={eqStyle}
          onEqStyleChange={onEqStyleChange}
          onChange={onEqChange}
          customPresets={customPresets}
          liveStemLevels={liveStemLevels}
          onSaveCustomPreset={onSaveCustomPreset}
          onLoadCustomPreset={onLoadCustomPreset}
          onDeleteCustomPreset={onDeleteCustomPreset}
          isRecording={status !== 'idle'}
          isClipping={meter.isClipping}
        />
      )}

      {/* SECTION 3 (Collapsible): Live 8-Channel Input Instrument & Vocal Balance */}
      {panels.liveMixer && config.features.stemMixer && (
        <LiveInstrumentMixer levels={liveStemLevels} onChange={onLiveStemLevelsChange} />
      )}

      {/* Errors / Notices */}
      {errorMsg && (
        <div role="alert" className="rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 p-3 text-xs text-red-700 dark:text-red-300">
          {errorMsg}
        </div>
      )}
      {noticeMsg && (
        <div role="status" className="rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-900/60 p-3 text-xs text-blue-800 dark:text-blue-200">
          {noticeMsg}
        </div>
      )}
    </div>
  );
};
