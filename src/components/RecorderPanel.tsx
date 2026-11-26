import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Flag,
  FolderOpen,
  HardDrive,
  Layers,
  Mic,
  MonitorSpeaker,
  Pause,
  Pencil,
  Play,
  RotateCcw,
  SlidersHorizontal,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import type { Bookmark, EqSettings, PublicAppConfig, RecordingFormat, RecordingItem } from '../types';
import { formatDuration, formatFileSize, formatTimerMs } from '../audio/audioMath';
import { encodeBlobToTargetFormat } from '../audio/audioTools';
import { removeBookmark, updateBookmark, upsertBookmark } from '../audio/bookmarkUtils';
import {
  getBestAudioMimeType,
  isDesktopSystemAudioSupported,
  LiveSoundEngine,
  type LiveMeterSnapshot,
} from '../audio/soundEngineer';
import type { CrashDraft } from '../storage/recordingDB';
import { useOnlineStatus, useWakeLock } from '../hooks/usePWA';
import { ensureNativeMicrophonePermission, formatMicPermissionError } from '../utils/nativeBridge';
import { LiveAutoSaveController, type AutoSaveLocationDisplay } from '../utils/liveAutoSave';
import { EqualizerConsole } from './EqualizerConsole';

interface RecorderPanelProps {
  config: PublicAppConfig;
  advancedMode: boolean;
  onToggleAdvanced: (next: boolean) => void;
  eqSettings: EqSettings;
  onEqChange: (next: EqSettings) => void;
  recordingFormat: RecordingFormat;
  onRecordingFormatChange: (next: RecordingFormat) => void;
  defaultFolder: RecordingItem['folder'];
  onDefaultFolderChange: (next: RecordingItem['folder']) => void;
  workerTag: string;
  onWorkerTagChange: (next: string) => void;
  selectedDeviceId: string;
  onSelectedDeviceIdChange: (next: string) => void;
  liveDictationEnabled: boolean;
  onLiveDictationEnabledChange: (next: boolean) => void;
  activeProfile: string;
  voiceOverTarget: RecordingItem | null;
  onCancelVoiceOver: () => void;
  crashDraft: CrashDraft | null;
  onRecoverDraft: () => void;
  onDiscardDraft: () => void;
  onRecordingSaved: (recording: RecordingItem) => void;
  onRecordingStateChange?: (state: 'idle' | 'recording' | 'paused') => void;
  externalTriggerCount?: number;
  autoSaveInfo: AutoSaveLocationDisplay | null;
  onOpenAutoSaveFolder?: () => void;
  onChangeAutoSaveFolder?: () => void;
}

const FOLDERS: RecordingItem['folder'][] = ['General', 'Meetings', 'Interviews', 'Voice Notes'];

export const RecorderPanel: React.FC<RecorderPanelProps> = ({
  config,
  advancedMode,
  onToggleAdvanced,
  eqSettings,
  onEqChange,
  recordingFormat,
  onRecordingFormatChange,
  defaultFolder: folder,
  onDefaultFolderChange: setFolder,
  workerTag,
  onWorkerTagChange: setWorkerTag,
  selectedDeviceId,
  onSelectedDeviceIdChange: setSelectedDeviceId,
  liveDictationEnabled,
  onLiveDictationEnabledChange: setLiveDictationEnabled,
  activeProfile,
  voiceOverTarget,
  onCancelVoiceOver,
  crashDraft,
  onRecoverDraft,
  onDiscardDraft,
  onRecordingSaved,
  onRecordingStateChange,
  externalTriggerCount = 0,
  autoSaveInfo,
  onOpenAutoSaveFolder,
  onChangeAutoSaveFolder,
}) => {
  const [status, setStatus] = useState<'idle' | 'recording' | 'paused'>('idle');
  const [isFinalizing, setIsFinalizing] = useState(false);
  const [captureMode, setCaptureMode] = useState<'mic' | 'call'>('mic');
  const [title, setTitle] = useState('');
  const [elapsedMs, setElapsedMs] = useState(0);
  const [meter, setMeter] = useState<LiveMeterSnapshot>({
    level: 0,
    db: -60,
    isClipping: false,
    isSilent: false,
    silentSeconds: 0,
  });
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [flagNote, setFlagNote] = useState('');
  const [editingFlagId, setEditingFlagId] = useState<string | null>(null);
  const [editingFlagText, setEditingFlagText] = useState('');
  const [liveDiskBytes, setLiveDiskBytes] = useState(0);
  const [liveLastSavedAt, setLiveLastSavedAt] = useState<number | null>(null);
  const [liveDiskBacked, setLiveDiskBacked] = useState(false);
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

  const supportsCallAudio = isDesktopSystemAudioSupported() && config.features.callAudioCapture;
  const supportsSpeechApi =
    typeof window !== 'undefined' &&
    Boolean(
      (window as unknown as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown })
        .SpeechRecognition ||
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

  // Load audio input devices when advanced mode is opened
  useEffect(() => {
    if (!advancedMode || !navigator.mediaDevices?.enumerateDevices) return;
    navigator.mediaDevices
      .enumerateDevices()
      .then((list) => {
        const inputs = list.filter((d) => d.kind === 'audioinput');
        setDevices(inputs);
      })
      .catch(() => {});
  }, [advancedMode]);

  // Allow mobile bottom dock Record button to trigger start/stop cleanly without stale closures
  const dockTriggerRef = useRef<{ status: 'idle' | 'recording' | 'paused'; start: () => void; stop: () => void }>({
    status,
    start: () => void handleStart('mic'),
    stop: () => void handleStop(),
  });
  dockTriggerRef.current = {
    status,
    start: () => void handleStart('mic'),
    stop: () => void handleStop(),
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
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
      engineRef.current?.cleanup();
      speechRecRef.current?.stop();
      if (backingUrlRef.current) URL.revokeObjectURL(backingUrlRef.current);
    };
  }, []);

  const startLiveDictation = () => {
    if (!liveDictationEnabled || !config.features.localBrowserTranscription || !supportsSpeechApi) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setNoticeMsg('Offline mode active — audio recording continues locally without browser dictation.');
      return;
    }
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
        onerror?: (ev: { error?: string }) => void;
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
      rec.onerror = (ev) => {
        if (ev?.error === 'network' || ev?.error === 'service-not-allowed') {
          try {
            rec.stop();
          } catch {}
          speechRecRef.current = null;
          setNoticeMsg(
            'Browser dictation paused while offline — your audio recording continues locally. Use Analyze Speech (Offline) or Edit Text after saving.'
          );
        }
      };
      rec.start();
      speechRecRef.current = rec;
    } catch {
      // Optional live captioning failed silently
    }
  };

  const handleStart = async (mode: 'mic' | 'call') => {
    if (isFinalizing) return;
    setErrorMsg(null);
    setNoticeMsg(null);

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
    if (voiceOverTarget) {
      backingUrl = URL.createObjectURL(voiceOverTarget.audioBlob);
      backingUrlRef.current = backingUrl;
    }

    const startedAt = Date.now();
    const effectiveTitle =
      title.trim() ||
      (voiceOverTarget
        ? `Voice-Over: ${voiceOverTarget.title}`
        : `Recording ${new Date(startedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`);

    const liveCtrl = new LiveAutoSaveController({
      title: effectiveTitle,
      workerTag: workerTag.trim(),
      folder,
      mimeType: getBestAudioMimeType() || 'audio/webm',
      startedAt,
      bookmarks: [],
    });
    liveAutoSaveRef.current = liveCtrl;

    try {
      await engine.start({
        deviceId: selectedDeviceId || undefined,
        includeSystemAudio: mode === 'call',
        eqSettings: {
          ...eqSettings,
          noiseGateEnabled: advancedMode ? eqSettings.noiseGateEnabled : config.features.noiseCleanupDefault,
          compressorEnabled: advancedMode ? eqSettings.compressorEnabled : config.features.noiseCleanupDefault,
        },
        backingAudioUrl: backingUrl,
        maxDurationSec: config.policies.maxDurationMinutes * 60,
        autoStopSilenceSec: config.policies.autoStopSilenceMinutes * 60,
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
        onMeter: (snapshot) => setMeter(snapshot),
        onAutoStopReason: (reason) => {
          setNoticeMsg(
            reason === 'max-duration'
              ? `Reached maximum recording duration (${config.policies.maxDurationMinutes} min) and saved automatically.`
              : `Stopped automatically after ${config.policies.autoStopSilenceMinutes} minutes of silence.`
          );
          void handleStop();
        },
      });

      void liveCtrl.start().then((res) => {
        setLiveDiskBacked(res.diskBacked);
      });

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

  const handleStop = async () => {
    if (!engineRef.current || isFinalizing) return;
    setIsFinalizing(true);
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    speechRecRef.current?.stop();
    speechRecRef.current = null;

    try {
      const result = await engineRef.current.stop();
      engineRef.current = null;
      if (backingUrlRef.current) {
        URL.revokeObjectURL(backingUrlRef.current);
        backingUrlRef.current = null;
      }

      const encoded = await encodeBlobToTargetFormat(result.audioBlob, recordingFormat);
      if (encoded.fallbackUsed) {
        setNoticeMsg(
          `Saved in native WebM format because ${recordingFormat.toUpperCase()} encoding was unavailable for this short clip.`
        );
      }

      const now = Date.now();
      const finalTitle =
        title.trim() ||
        (voiceOverTarget
          ? `Voice-Over: ${voiceOverTarget.title}`
          : `Office Recording · ${new Date(now).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`);
      const finalWorker =
        workerTag.trim() || (config.features.optionalProfiles && activeProfile !== 'All' ? activeProfile : '');

      const finalized = await liveAutoSaveRef.current?.finalize(encoded.blob, {
        title: finalTitle,
        workerTag: finalWorker,
        folder,
        durationSec: result.durationSec,
        bookmarks: [...bookmarksRef.current],
      });
      liveAutoSaveRef.current = null;

      const newItem: RecordingItem = {
        id: `rec_${now}_${Math.random().toString(36).slice(2, 6)}`,
        title: finalTitle,
        workerTag: finalWorker,
        profileName: config.features.optionalProfiles && activeProfile !== 'All' ? activeProfile : undefined,
        folder,
        createdAt: now,
        durationSec: result.durationSec,
        mimeType: encoded.mimeType,
        sizeBytes: encoded.blob.size,
        audioBlob: encoded.blob,
        rawAudioBlob: result.rawAudioBlob || result.audioBlob,
        trimStartSec: 0,
        trimEndSec: result.durationSec,
        bookmarks: [...bookmarksRef.current],
        transcriptText: liveCaptionText.trim(),
        transcriptSegments: liveCaptionText.trim()
          ? [{ startSec: 0, endSec: result.durationSec, text: liveCaptionText.trim() }]
          : [],
        transcriptProvider: liveCaptionText.trim() ? 'Browser Live Dictation' : undefined,
        aiResults: [],
        eqSnapshot: { ...eqSettings },
        stemLevels: {
          leadVoice: 1,
          backupVoice: 1,
          drums: 1,
          bass: 1,
          keyboard: 1,
          trumpet: 1,
          guitar: 1,
          other: 1,
        },
        localFilePath: finalized?.savedFilePath,
        deletedAt: null,
      };

      onRecordingSaved(newItem);
      onCancelVoiceOver();
      setStatus('idle');
      setTitle('');
      setElapsedMs(0);
      setBookmarks([]);
      setEditingFlagId(null);
      setEditingFlagText('');
      setLiveDiskBytes(0);
      setLiveLastSavedAt(null);
      setLiveDiskBacked(false);
      setMeter({ level: 0, db: -60, isClipping: false, isSilent: false, silentSeconds: 0 });
    } finally {
      setIsFinalizing(false);
    }
  };

  const handleAddFlag = () => {
    if (status === 'idle') return;
    const sec = Math.round((elapsedMs / 1000) * 10) / 10;
    const note = flagNote.trim() || `Important moment at ${formatDuration(sec)}`;
    const next = upsertBookmark(bookmarksRef.current, {
      id: `bm_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      timeSec: sec,
      note,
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

  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6">
      {/* Crash Recovery Banner */}
      {crashDraft && status === 'idle' && (
        <div
          role="alert"
          className="mb-5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900/60 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        >
          <div className="text-sm text-amber-950 dark:text-amber-100">
            <p className="font-semibold">
              {crashDraft.source === 'disk'
                ? 'Unfinished recording saved before shutdown/crash'
                : 'Unfinished recording recovered'}
            </p>
            <p className="text-xs text-amber-800 dark:text-amber-200/80 mt-0.5">
              “{crashDraft.title}” ({formatDuration(crashDraft.durationSec)}
              {crashDraft.sizeBytes ? ` · ${formatFileSize(crashDraft.sizeBytes)}` : ''}) was preserved automatically on this device.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onRecoverDraft}
              className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[40px] rounded-lg bg-amber-600 text-white text-xs font-semibold hover:bg-amber-700 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Restore
            </button>
            <button
              type="button"
              onClick={onDiscardDraft}
              className="px-3 py-2 min-h-[40px] rounded-lg text-xs font-medium text-amber-900 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-900/40 cursor-pointer"
            >
              Discard
            </button>
          </div>
        </div>
      )}

      {/* Voice-Over Mode Banner */}
      {voiceOverTarget && (
        <div className="mb-5 rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-900/60 p-3.5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <Layers className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" aria-hidden="true" />
            <div className="min-w-0">
              <p className="text-xs font-semibold text-blue-950 dark:text-blue-100">
                Two-Track Voice-Over Active
              </p>
              <p className="text-xs text-blue-800 dark:text-blue-300 truncate">
                Playing “{voiceOverTarget.title}” while recording your spoken commentary
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancelVoiceOver}
            aria-label="Cancel voice-over mode"
            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/50 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Calm Header & Passive Guidance */}
      <div className="flex flex-wrap items-start justify-between gap-3 mb-5">
        <div>
          <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
            Voice Capture
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
            {config.policies.officeGreeting}
          </p>
        </div>
        <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
          {status === 'recording'
            ? captureMode === 'call'
              ? 'Recording call + mic · Live disk backup'
              : 'Recording · Live disk backup every 2s'
            : status === 'paused'
              ? 'Paused · Safe on device'
              : 'Ready · Live auto-save every 2s'}
        </span>
      </div>

      {/* Timer & Calm Horizontal Sound Meter (Primary Focal Anchor Above the Fold) */}
      <div className="rounded-2xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200/80 dark:border-slate-800 p-5 sm:p-6 text-center">
        <div
          data-testid="recording-timer"
          className="font-mono text-4xl sm:text-5xl font-semibold tracking-tight text-slate-900 dark:text-slate-50 tabular-nums"
        >
          {formatTimerMs(elapsedMs)}
        </div>

        {/* Calm Volume Bar ("Is it hearing me?") */}
        <div className="mt-4 max-w-md mx-auto">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 mb-1.5">
            <span>
              {status === 'recording'
                ? meter.isClipping
                  ? 'Too loud — step slightly back'
                  : meter.level > 0.08
                    ? 'Microphone hears you clearly'
                    : 'Listening…'
                : 'Voice level indicator'}
            </span>
            <span className="font-mono tabular-nums">
              {status === 'idle' ? '-- dB' : `${meter.db} dB`}
            </span>
          </div>
          <div className="h-2.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
            <div
              className={`h-full rounded-full transition-transform duration-75 origin-left ${
                meter.isClipping
                  ? 'bg-red-600'
                  : status === 'recording'
                    ? 'bg-blue-600 dark:bg-blue-500'
                    : 'bg-slate-400'
              }`}
              style={{
                transform: `scaleX(${status === 'recording' ? Math.max(0.03, meter.level) : 0})`,
              }}
            />
          </div>
        </div>

        {/* 5-Second Muted Mic Safety Alert */}
        {status === 'recording' && meter.isSilent && (
          <div
            role="alert"
            className="mt-4 inline-flex items-center gap-2 rounded-lg bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-900 px-3.5 py-2 text-xs font-medium text-amber-800 dark:text-amber-200"
          >
            <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>No sound detected for {meter.silentSeconds}s — check if your microphone is muted.</span>
          </div>
        )}

        {/* Primary Action Controls */}
        <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
          {status === 'idle' ? (
            <>
              <button
                type="button"
                disabled={isFinalizing}
                onClick={() => void handleStart('mic')}
                className="inline-flex items-center justify-center gap-2.5 px-7 py-3.5 min-h-[52px] rounded-xl bg-red-600 text-white font-semibold text-base hover:bg-red-700 active:scale-[0.98] transition-all shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 focus-visible:ring-offset-2 cursor-pointer disabled:opacity-50"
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
                  className="hidden md:inline-flex items-center justify-center gap-2 px-5 py-3.5 min-h-[52px] rounded-xl bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-100 font-medium text-sm hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer disabled:opacity-50"
                >
                  <MonitorSpeaker className="w-4 h-4 text-blue-600 dark:text-blue-400" aria-hidden="true" />
                  <span>Record Call + Mic</span>
                </button>
              )}
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={handlePauseToggle}
                className="inline-flex items-center justify-center gap-2 px-5 py-3 min-h-[48px] rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 font-medium text-sm hover:bg-slate-800 dark:hover:bg-white transition-colors cursor-pointer"
              >
                {status === 'recording' ? (
                  <>
                    <Pause className="w-4 h-4" aria-hidden="true" />
                    <span>Pause</span>
                  </>
                ) : (
                  <>
                    <Play className="w-4 h-4" aria-hidden="true" />
                    <span>Resume</span>
                  </>
                )}
              </button>

              <button
                type="button"
                disabled={isFinalizing}
                onClick={() => void handleStop()}
                className="inline-flex items-center justify-center gap-2 px-6 py-3 min-h-[48px] rounded-xl bg-red-600 text-white font-semibold text-sm hover:bg-red-700 transition-colors cursor-pointer disabled:opacity-60"
              >
                <Square className="w-4 h-4 fill-current" aria-hidden="true" />
                <span>{isFinalizing ? `Saving ${recordingFormat.toUpperCase()}…` : 'Finish & Save'}</span>
              </button>
            </>
          )}
        </div>

        {/* Live Moment Flag Bar while recording */}
        {status !== 'idle' && config.features.momentFlags && (
          <div className="mt-5 pt-4 border-t border-slate-200 dark:border-slate-800 max-w-md mx-auto">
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
                placeholder="Quick note for this moment (optional)"
                aria-label="Bookmark note"
                className="flex-1 min-h-[40px] px-3 py-2 text-xs rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
              />
              <button
                type="button"
                onClick={handleAddFlag}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[40px] rounded-lg bg-blue-600 text-white text-xs font-medium hover:bg-blue-700 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Flag className="w-3.5 h-3.5" aria-hidden="true" />
                Mark Moment
              </button>
            </div>
            {bookmarks.length > 0 && (
              <div className="mt-2.5 text-left space-y-1.5">
                {bookmarks.map((bm) => (
                  <div
                    key={bm.id}
                    className="flex items-center justify-between gap-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 px-2.5 py-1.5 text-xs"
                  >
                    {editingFlagId === bm.id ? (
                      <div className="flex items-center gap-1.5 w-full">
                        <span className="font-mono tabular-nums text-blue-600 dark:text-blue-400 shrink-0">
                          {formatDuration(bm.timeSec)}
                        </span>
                        <input
                          type="text"
                          value={editingFlagText}
                          onChange={(e) => setEditingFlagText(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              handleSaveFlagEdit(bm.id);
                            } else if (e.key === 'Escape') {
                              setEditingFlagId(null);
                            }
                          }}
                          aria-label="Edit moment flag note"
                          className="flex-1 min-h-[30px] px-2 py-1 text-xs rounded border border-blue-500 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                          autoFocus
                        />
                        <button
                          type="button"
                          onClick={() => handleSaveFlagEdit(bm.id)}
                          aria-label="Save moment flag note"
                          className="min-h-[30px] min-w-[30px] flex items-center justify-center rounded bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingFlagId(null)}
                          aria-label="Cancel editing flag"
                          className="min-h-[30px] min-w-[30px] flex items-center justify-center rounded text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <>
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="font-mono tabular-nums text-blue-600 dark:text-blue-400 shrink-0">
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
                            aria-label={`Edit flag at ${formatDuration(bm.timeSec)}`}
                            className="p-1.5 rounded text-slate-500 hover:text-blue-600 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                          >
                            <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteFlag(bm.id)}
                            aria-label={`Delete flag at ${formatDuration(bm.timeSec)}`}
                            className="p-1.5 rounded text-slate-500 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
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

        {/* Live Browser Dictation Preview */}
        {status !== 'idle' && liveCaptionText && (
          <div className="mt-4 max-w-md mx-auto text-left text-xs text-slate-600 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-3">
            <span className="font-semibold text-slate-900 dark:text-slate-100">Live Draft Text: </span>
            {liveCaptionText}
          </div>
        )}

        {supportsCallAudio && status === 'idle' && (
          <p className="hidden md:block mt-4 text-xs text-slate-500 dark:text-slate-400">
            Courtesy reminder: Let meeting participants know before recording an online call.
          </p>
        )}

        {status === 'recording' && (
          <p className="mt-3 text-xs text-slate-500 dark:text-slate-400 md:hidden">
            Keep your phone screen open while recording for uninterrupted capture.
          </p>
        )}
      </div>

      {/* Optional Non-Login Title / Coworker Label / Folder / Recording Format */}
      <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 mt-5">
        <div className="sm:col-span-4">
          <label htmlFor="rec-title" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
            Title (optional)
          </label>
          <input
            id="rec-title"
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g. Client call or shift handover"
            className="w-full min-h-[40px] px-3 py-2 text-sm rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600"
          />
        </div>
        <div className="sm:col-span-3">
          <label htmlFor="rec-worker" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
            Your name (optional)
          </label>
          <input
            id="rec-worker"
            type="text"
            value={workerTag}
            onChange={(e) => setWorkerTag(e.target.value)}
            placeholder="e.g. Sarah"
            className="w-full min-h-[40px] px-3 py-2 text-sm rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600"
          />
        </div>
        <div className="sm:col-span-2">
          <label htmlFor="rec-folder" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
            Folder
          </label>
          <select
            id="rec-folder"
            value={folder}
            onChange={(e) => setFolder(e.target.value as RecordingItem['folder'])}
            className="w-full min-h-[40px] px-3 py-2 text-sm rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600"
          >
            {FOLDERS.map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </select>
        </div>
        <div className="sm:col-span-3">
          <label htmlFor="rec-format" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
            Recording Format
          </label>
          <select
            id="rec-format"
            disabled={status !== 'idle' || isFinalizing}
            value={recordingFormat}
            onChange={(e) => onRecordingFormatChange(e.target.value as RecordingFormat)}
            className="w-full min-h-[40px] px-3 py-2 text-sm rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600 disabled:opacity-50"
          >
            <option value="mp3">MP3 (.mp3 · Universal)</option>
            <option value="wav">WAV (.wav · Lossless)</option>
            <option value="webm">WebM (.webm · Fast)</option>
          </select>
        </div>
      </div>

      {/* Auto-Save Folder & Power-Outage Protection Strip */}
      <div className="mt-4 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 min-w-0">
          <HardDrive
            className={`w-4 h-4 shrink-0 ${
              status !== 'idle'
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-slate-500 dark:text-slate-400'
            }`}
            aria-hidden="true"
          />
          {status !== 'idle' ? (
            <span className="text-emerald-700 dark:text-emerald-300 font-medium truncate">
              {liveDiskBacked
                ? `Power-outage backup active on disk · ${formatFileSize(liveDiskBytes)} flushed${
                    liveLastSavedAt
                      ? ` (${new Date(liveLastSavedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })})`
                      : ''
                  }`
                : `Auto-saving locally every 2s · ${formatFileSize(liveDiskBytes)} buffered`}
            </span>
          ) : (
            <span className="text-slate-600 dark:text-slate-300 truncate">
              <strong className="font-medium text-slate-800 dark:text-slate-100">Auto-saves to:</strong>{' '}
              <span className="font-mono text-[11px]">
                {autoSaveInfo?.recordingsPath || 'Local Device Storage'}
              </span>
            </span>
          )}
        </div>

        {autoSaveInfo?.canOpenFolder && (
          <div className="flex items-center gap-1.5 shrink-0">
            {onOpenAutoSaveFolder && (
              <button
                type="button"
                onClick={onOpenAutoSaveFolder}
                className="inline-flex items-center gap-1 px-2.5 py-1 min-h-[28px] rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <FolderOpen className="w-3 h-3" aria-hidden="true" />
                Open Folder
              </button>
            )}
            {status === 'idle' && autoSaveInfo.canChangeFolder && onChangeAutoSaveFolder && (
              <button
                type="button"
                onClick={onChangeAutoSaveFolder}
                className="px-2.5 py-1 min-h-[28px] rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                Change
              </button>
            )}
          </div>
        )}
      </div>

      {/* Error or Auto-Stop Notice */}
      {errorMsg && (
        <div
          role="alert"
          className="mt-4 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 p-3.5 text-xs text-red-700 dark:text-red-300"
        >
          {errorMsg}
        </div>
      )}
      {noticeMsg && (
        <div
          role="status"
          className="mt-4 rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-900/60 p-3.5 text-xs text-blue-800 dark:text-blue-200"
        >
          {noticeMsg}
        </div>
      )}

      {/* Single Unobtrusive Progressive Disclosure Toggle */}
      {config.features.showAdvancedToggle && (
        <div className="mt-5 pt-4 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-slate-500 dark:text-slate-400">
            Background noise polish is automatically active for clear office speech.
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={advancedMode}
            onClick={() => onToggleAdvanced(!advancedMode)}
            className={`inline-flex items-center gap-2 px-3.5 py-2 min-h-[40px] rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              advancedMode
                ? 'bg-blue-600 text-white'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{advancedMode ? 'Hide Advanced Tools' : 'Show Advanced Tools'}</span>
          </button>
        </div>
      )}

      {/* Advanced Tools Expansion: Mic Picker + Live Dictation + 7-Band Live Equalizer */}
      {config.features.showAdvancedToggle && advancedMode && (
        <div className="mt-5 space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-4 border-t border-slate-200 dark:border-slate-800">
            <div>
              <label htmlFor="mic-picker" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Microphone Input
              </label>
              <select
                id="mic-picker"
                disabled={status !== 'idle'}
                value={selectedDeviceId}
                onChange={(e) => setSelectedDeviceId(e.target.value)}
                className="w-full min-h-[40px] px-3 py-2 text-xs rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100 disabled:opacity-50"
              >
                <option value="">System Default Microphone</option>
                {devices.map((d, idx) => (
                  <option key={d.deviceId || idx} value={d.deviceId}>
                    {d.label || `Microphone ${idx + 1}`}
                  </option>
                ))}
              </select>
            </div>

            {config.features.localBrowserTranscription && (
              <div className="flex items-end">
                <label className="flex items-center justify-between gap-3 w-full min-h-[40px] px-3 py-2 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs cursor-pointer">
                  <span className="text-slate-700 dark:text-slate-300">
                    {!supportsSpeechApi
                      ? 'Browser Live Dictation (Chrome/Edge only)'
                      : isOnline
                        ? 'Browser Live Dictation Draft (Free / Fast)'
                        : 'Browser Live Dictation (requires browser speech service online)'}
                  </span>
                  <input
                    type="checkbox"
                    disabled={!supportsSpeechApi || !isOnline || status !== 'idle'}
                    checked={liveDictationEnabled}
                    onChange={(e) => setLiveDictationEnabled(e.target.checked)}
                    className="h-4 w-4 rounded accent-blue-600"
                  />
                </label>
              </div>
            )}
          </div>

          {config.features.liveEqualizer && (
            <EqualizerConsole
              settings={eqSettings}
              onChange={onEqChange}
              isRecording={status !== 'idle'}
              isClipping={meter.isClipping}
            />
          )}
        </div>
      )}
    </div>
  );
};
