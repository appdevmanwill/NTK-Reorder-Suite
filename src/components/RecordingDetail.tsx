import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Check,
  Copy,
  Download,
  Edit3,
  FileText,
  Flag,
  FolderOpen,
  Layers,
  Loader2,
  Pause,
  Pencil,
  Play,
  RotateCcw,
  Scissors,
  Share2,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { StemMixerSection } from './StemMixerSection';
import type {
  AIPromptButton,
  EqSettings,
  PublicAppConfig,
  RecordingItem,
  StemLevels,
  TranscriptSegment,
} from '../types';
import {
  formatDuration,
  formatFileSize,
  generateSrt,
  generateVtt,
} from '../audio/audioMath';
import {
  parseTimestampInput,
  removeBookmark,
  updateBookmark,
  upsertBookmark,
} from '../audio/bookmarkUtils';
import {
  analyzeRecordingSegmentsOffline,
  autoDetectTrimPoints,
  exportRecordingAsMp3,
  exportRecordingAsWav,
  extractWaveformPeaks,
  getAudioExtensionFromMime,
  sliceAudioBlobForApi,
  triggerFileDownload,
} from '../audio/audioTools';
import {
  parseSubtitleOrTextImport,
  runOfflineRuleAction,
} from '../audio/offlineNotesEngine';
import {
  buildLiveSoundIsolationGraph,
  normalizeStemLevels,
  type LiveSoundIsolationGraph,
} from '../audio/stemMixerEngine';
import { saveOrDownloadBlob, shareAudioNative } from '../utils/nativeBridge';

interface RecordingDetailProps {
  recording: RecordingItem;
  config: PublicAppConfig;
  advancedMode: boolean;
  eqSettings: EqSettings;
  playbackRate?: number;
  onPlaybackRateChange?: (rate: number) => void;
  onUpdate: (updated: RecordingItem) => void;
  onDelete: (id: string) => void;
  onStartVoiceOver: (recording: RecordingItem) => void;
  onOpenAutoSaveFolder?: () => void;
  onClose?: () => void;
  isSheet?: boolean;
}

const SPEEDS = [1, 1.25, 1.5, 2];

export const RecordingDetail: React.FC<RecordingDetailProps> = ({
  recording,
  config,
  advancedMode,
  eqSettings,
  playbackRate: controlledPlaybackRate,
  onPlaybackRateChange,
  onUpdate,
  onDelete,
  onStartVoiceOver,
  onOpenAutoSaveFolder,
  onClose,
  isSheet = false,
}) => {
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(recording.trimStartSec || 0);
  const [duration, setDuration] = useState(recording.durationSec || 1);
  const [localPlaybackRate, setLocalPlaybackRate] = useState(1);
  const playbackRate = controlledPlaybackRate ?? localPlaybackRate;
  const [titleDraft, setTitleDraft] = useState(recording.title);
  const [activeSubTab, setActiveSubTab] = useState<'notes' | 'trim' | 'stems'>('notes');
  const [peaks, setPeaks] = useState<number[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [newFlagNote, setNewFlagNote] = useState('');
  const [editingBookmarkId, setEditingBookmarkId] = useState<string | null>(null);
  const [editBookmarkNote, setEditBookmarkNote] = useState('');
  const [editBookmarkTime, setEditBookmarkTime] = useState('');
  const [bookmarkEditError, setBookmarkEditError] = useState<string | null>(null);
  const [busyMessage, setBusyMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [stemLevels, setStemLevels] = useState<StemLevels>(() =>
    normalizeStemLevels(recording.stemLevels)
  );
  const [editingTranscript, setEditingTranscript] = useState(false);
  const [transcriptDraft, setTranscriptDraft] = useState(recording.transcriptText);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const stemGraphRef = useRef<LiveSoundIsolationGraph | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const transcriptImportRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setTitleDraft(recording.title);
    setTranscriptDraft(recording.transcriptText);
    setEditingTranscript(false);
    setDuration(recording.durationSec || 1);
    setCurrentTime(recording.trimStartSec || 0);
    setStemLevels(normalizeStemLevels(recording.stemLevels));
    setErrorMsg(null);
    setStatusMessage(null);
    setIsPlaying(false);
    setEditingBookmarkId(null);
    setBookmarkEditError(null);

    if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
    const url = URL.createObjectURL(recording.audioBlob);
    audioUrlRef.current = url;

    if (audioRef.current) {
      audioRef.current.src = url;
      audioRef.current.currentTime = recording.trimStartSec || 0;
      audioRef.current.playbackRate = playbackRate;
    }

    void extractWaveformPeaks(recording.audioBlob, 90).then(setPeaks);

    return () => {
      if (audioUrlRef.current) {
        URL.revokeObjectURL(audioUrlRef.current);
        audioUrlRef.current = null;
      }
    };
  }, [recording.id]);

  // Dispose Web AudioContext cleanly when unmounting
  useEffect(() => {
    return () => {
      stemGraphRef.current?.disconnect();
      stemGraphRef.current = null;
      if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
        audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
    };
  }, []);

  // Update live 8-channel Mid/Side + surgical sound isolation graph in real time
  useEffect(() => {
    stemGraphRef.current?.updateLevels(stemLevels);
  }, [stemLevels]);

  // Draw waveform canvas for Trimmer
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || peaks.length === 0) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    const startRatio = duration > 0 ? recording.trimStartSec / duration : 0;
    const endRatio =
      duration > 0 && recording.trimEndSec > 0 ? recording.trimEndSec / duration : 1;
    const playRatio = duration > 0 ? currentTime / duration : 0;

    const barWidth = w / peaks.length;
    peaks.forEach((p, idx) => {
      const ratio = idx / peaks.length;
      const inTrim = ratio >= startRatio && ratio <= endRatio;
      const barH = Math.max(6, p * (h - 14));
      const x = idx * barWidth;
      const y = (h - barH) / 2;

      if (!inTrim) {
        ctx.fillStyle = '#CBD5E1';
      } else if (ratio <= playRatio) {
        ctx.fillStyle = '#2563EB';
      } else {
        ctx.fillStyle = '#64748B';
      }
      ctx.fillRect(x + 1, y, Math.max(2, barWidth - 2), barH);
    });
  }, [peaks, recording.trimStartSec, recording.trimEndSec, currentTime, duration, activeSubTab]);

  const ensurePlaybackGraph = () => {
    const el = audioRef.current;
    if (!el || audioCtxRef.current) return;
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx();
      const source = ctx.createMediaElementSource(el);
      stemGraphRef.current = buildLiveSoundIsolationGraph(
        ctx,
        source,
        ctx.destination,
        stemLevels
      );
      audioCtxRef.current = ctx;
    } catch {
      // Standard direct audio playback remains functional
    }
  };

  const togglePlay = async () => {
    const el = audioRef.current;
    if (!el) return;
    ensurePlaybackGraph();
    if (audioCtxRef.current?.state === 'suspended') {
      await audioCtxRef.current.resume().catch(() => {});
    }
    if (isPlaying) {
      el.pause();
      setIsPlaying(false);
    } else {
      const endLimit = recording.trimEndSec > 0 ? recording.trimEndSec : duration;
      if (el.currentTime < recording.trimStartSec || el.currentTime >= endLimit - 0.1) {
        el.currentTime = recording.trimStartSec;
      }
      el.playbackRate = playbackRate;
      await el.play().catch(() => {});
      setIsPlaying(true);
    }
  };

  const seekTo = (sec: number) => {
    const clamped = Math.max(0, Math.min(duration, sec));
    setCurrentTime(clamped);
    if (audioRef.current) {
      audioRef.current.currentTime = clamped;
    }
  };

  const cycleSpeed = () => {
    const idx = SPEEDS.indexOf(playbackRate);
    const next = SPEEDS[(idx + 1) % SPEEDS.length];
    setLocalPlaybackRate(next);
    onPlaybackRateChange?.(next);
    if (audioRef.current) audioRef.current.playbackRate = next;
  };

  const commitTitle = () => {
    const clean = titleDraft.trim();
    if (clean && clean !== recording.title) {
      onUpdate({ ...recording, title: clean });
    } else {
      setTitleDraft(recording.title);
    }
  };

  const handleAddBookmark = () => {
    const note = newFlagNote.trim() || `Marked at ${formatDuration(currentTime)}`;
    const nextBookmarks = upsertBookmark(recording.bookmarks, {
      id: `bm_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      timeSec: currentTime,
      note,
    });
    onUpdate({
      ...recording,
      bookmarks: nextBookmarks,
    });
    setNewFlagNote('');
  };

  const startEditBookmark = (bm: { id: string; timeSec: number; note: string }) => {
    setEditingBookmarkId(bm.id);
    setEditBookmarkNote(bm.note);
    setEditBookmarkTime(formatDuration(bm.timeSec));
    setBookmarkEditError(null);
  };

  const handleSaveBookmarkEdit = (id: string) => {
    const parsedTime = parseTimestampInput(editBookmarkTime, duration || recording.durationSec || 3600);
    if (parsedTime === null) {
      setBookmarkEditError('Enter a valid time like 01:25 or 85.');
      return;
    }
    const nextBookmarks = updateBookmark(
      recording.bookmarks,
      id,
      { note: editBookmarkNote, timeSec: parsedTime },
      duration || recording.durationSec
    );
    onUpdate({ ...recording, bookmarks: nextBookmarks });
    setEditingBookmarkId(null);
    setBookmarkEditError(null);
  };

  const handleDeleteBookmark = (id: string) => {
    const nextBookmarks = removeBookmark(recording.bookmarks, id);
    onUpdate({ ...recording, bookmarks: nextBookmarks });
    if (editingBookmarkId === id) {
      setEditingBookmarkId(null);
      setBookmarkEditError(null);
    }
  };

  const handleTranscribe = async () => {
    setErrorMsg(null);
    setStatusMessage(null);
    setBusyMessage('Preparing audio chunks for free AI rotation…');

    try {
      const chunks = await sliceAudioBlobForApi(
        recording.audioBlob,
        recording.trimStartSec,
        recording.trimEndSec
      );
      const combinedTexts: string[] = [];
      const combinedSegments: TranscriptSegment[] = [];
      let lastProvider = '';

      for (let i = 0; i < chunks.length; i++) {
        setBusyMessage(
          chunks.length > 1
            ? `Transcribing chunk ${i + 1} of ${chunks.length} via auto-rotation…`
            : 'Transcribing audio via free API rotation…'
        );
        const form = new FormData();
        form.append('audio', chunks[i].blob, chunks[i].filename);
        form.append('language', config.policies.defaultLanguage);

        const res = await fetch('/api/transcribe', { method: 'POST', body: form });
        const data = (await res.json()) as {
          text?: string;
          segments?: TranscriptSegment[];
          providerUsed?: string;
          error?: string;
        };
        if (!res.ok) {
          throw new Error(data.error || 'Transcription request failed');
        }
        if (data.text) combinedTexts.push(data.text.trim());
        if (Array.isArray(data.segments)) {
          data.segments.forEach((seg) => {
            combinedSegments.push({
              ...seg,
              startSec: seg.startSec + chunks[i].startSec,
              endSec: seg.endSec > 0 ? seg.endSec + chunks[i].startSec : 0,
            });
          });
        }
        if (data.providerUsed) lastProvider = data.providerUsed;
      }

      const fullText = combinedTexts.join('\n\n').trim();
      onUpdate({
        ...recording,
        transcriptText: fullText,
        transcriptSegments: combinedSegments,
        transcriptProvider: lastProvider || 'AI Pool',
      });
      setStatusMessage(`Transcribed via ${lastProvider || 'AI Pool'}.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Transcription failed.');
    } finally {
      setBusyMessage(null);
    }
  };

  const handleAnalyzeOfflineSpeech = async () => {
    setErrorMsg(null);
    setBusyMessage('Analyzing speech activity offline…');
    try {
      const analysis = await analyzeRecordingSegmentsOffline(
        recording.rawAudioBlob || recording.audioBlob,
        recording.trimStartSec,
        recording.trimEndSec
      );
      if (analysis.segments.length === 0) {
        setStatusMessage('Offline VAD found mostly silence in the selected range.');
      } else {
        onUpdate({
          ...recording,
          transcriptSegments: analysis.segments,
          transcriptProvider: recording.transcriptText
            ? recording.transcriptProvider || 'Offline Speech Segments'
            : 'Offline Speech Segments',
        });
        setStatusMessage(
          `Detected ${analysis.segments.length} speech segment${analysis.segments.length === 1 ? '' : 's'} offline (${analysis.speechSec}s spoken / ${analysis.silenceSec}s pause, ${Math.round(analysis.speechRatio * 100)}% active).`
        );
      }
    } catch {
      setErrorMsg('Could not decode audio stream for offline segment detection.');
    } finally {
      setBusyMessage(null);
    }
  };

  const handleSaveTranscriptEdit = () => {
    const clean = transcriptDraft.trim();
    const lines = clean
      .split(/\n+/)
      .map((l) => l.trim())
      .filter(Boolean);
    const segments: TranscriptSegment[] =
      lines.length > 0
        ? lines.map((line, i) => ({
            startSec: i === 0 ? 0 : Math.round((duration / lines.length) * i * 10) / 10,
            endSec: Math.round((duration / lines.length) * (i + 1) * 10) / 10,
            text: line,
          }))
        : [];
    onUpdate({
      ...recording,
      transcriptText: clean,
      transcriptSegments: segments,
      transcriptProvider: clean ? 'Manual / Offline Note' : undefined,
    });
    setEditingTranscript(false);
    setStatusMessage('Transcript saved offline.');
  };

  const handleImportTranscriptFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const content = await file.text();
      const parsed = parseSubtitleOrTextImport(content);
      if (!parsed.text) {
        setErrorMsg('Imported file contained no readable text.');
        return;
      }
      setTranscriptDraft(parsed.text);
      onUpdate({
        ...recording,
        transcriptText: parsed.text,
        transcriptSegments: parsed.segments,
        transcriptProvider: `Imported (${file.name})`,
      });
      setStatusMessage(`Imported ${parsed.segments.length} transcript segment(s) from ${file.name} offline.`);
    } catch {
      setErrorMsg('Failed to read transcript file.');
    }
  };

  const handleRunAiPrompt = async (prompt: AIPromptButton) => {
    const sourceText = recording.transcriptText.trim();
    if (!sourceText) {
      setErrorMsg('Add, dictate, or import a transcript first so notes can be generated.');
      return;
    }
    setErrorMsg(null);
    setStatusMessage(null);

    const saveNoteOutput = (output: string, providerUsed: string) => {
      const nextResults = [
        {
          promptId: prompt.id,
          label: prompt.label,
          output,
          providerUsed,
          createdAt: Date.now(),
        },
        ...recording.aiResults.filter((r) => r.promptId !== prompt.id),
      ];
      onUpdate({ ...recording, aiResults: nextResults });
      setStatusMessage(`Generated “${prompt.label}” via ${providerUsed}.`);
    };

    const meta = {
      title: recording.title,
      workerTag: recording.workerTag,
      durationSec: duration,
      bookmarks: recording.bookmarks,
    };

    if (!config.features.aiModeEnabled || !navigator.onLine) {
      const offlineOut = runOfflineRuleAction(prompt.id, prompt.instruction, sourceText, meta);
      saveNoteOutput(offlineOut, 'Offline Rule Engine');
      return;
    }

    setBusyMessage(`Running “${prompt.label}”…`);

    try {
      const res = await fetch('/api/ai-action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          transcript: sourceText,
          promptId: prompt.id,
          instruction: prompt.instruction,
        }),
      });
      const data = (await res.json()) as { output?: string; providerUsed?: string; error?: string };
      if (!res.ok || !data.output) {
        throw new Error(data.error || 'AI note request failed');
      }
      saveNoteOutput(data.output, data.providerUsed || 'Online AI Pool');
    } catch {
      const fallbackOut = runOfflineRuleAction(prompt.id, prompt.instruction, sourceText, meta);
      saveNoteOutput(fallbackOut, 'Offline Rule Engine (Fallback)');
    } finally {
      setBusyMessage(null);
    }
  };

  const handleExportFormat = async (format: 'original' | 'wav' | 'mp3', clearAfter = false) => {
    setBusyMessage(`Exporting ${format.toUpperCase()}…`);
    setErrorMsg(null);
    try {
      const safeName =
        recording.title.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 48) || 'recording';
      let blob = recording.audioBlob;
      let ext = getAudioExtensionFromMime(recording.mimeType);

      if (format === 'wav') {
        blob = await exportRecordingAsWav(recording, advancedMode ? eqSettings : undefined, stemLevels);
        ext = 'wav';
      } else if (format === 'mp3') {
        blob = await exportRecordingAsMp3(recording, advancedMode ? eqSettings : undefined, stemLevels);
        ext = 'mp3';
      }

      const saveResult = await saveOrDownloadBlob(blob, `${safeName}.${ext}`);
      setStatusMessage(
        saveResult.method === 'android' && saveResult.savedPath
          ? `Saved to ${saveResult.savedPath}`
          : `Downloaded ${safeName}.${ext}`
      );
      if (clearAfter) {
        onDelete(recording.id);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Export failed.');
    } finally {
      setBusyMessage(null);
    }
  };

  const handleShare = async () => {
    const ext = getAudioExtensionFromMime(recording.mimeType);
    const safeName = `${recording.title.replace(/[^a-zA-Z0-9_-]+/g, '_') || 'recording'}.${ext}`;
    const shareText = recording.transcriptText
      ? recording.transcriptText.slice(0, 240)
      : 'Shared from NTK Reorder Suite';

    const shared = await shareAudioNative(
      recording.audioBlob,
      safeName,
      recording.title,
      shareText
    );
    if (!shared) {
      void handleExportFormat('original');
    }
  };

  const handleAutoTrimSilence = async () => {
    setBusyMessage('Detecting dead air at start and end…');
    try {
      const bounds = await autoDetectTrimPoints(recording.rawAudioBlob || recording.audioBlob);
      onUpdate({ ...recording, trimStartSec: bounds.startSec, trimEndSec: bounds.endSec });
      setStatusMessage(
        `Trimmed silence: ${formatDuration(bounds.startSec)} to ${formatDuration(bounds.endSec)}`
      );
    } catch {
      setErrorMsg('Could not analyze waveform for silence trimming.');
    } finally {
      setBusyMessage(null);
    }
  };

  const handleResetTrim = () => {
    onUpdate({ ...recording, trimStartSec: 0, trimEndSec: duration });
    setStatusMessage('Restored original full length.');
  };

  const copyText = async (id: string, text: string) => {
    await navigator.clipboard.writeText(text).catch(() => {});
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1600);
  };

  const filteredSegments = useMemo(() => {
    if (!searchTerm.trim()) return recording.transcriptSegments;
    const q = searchTerm.toLowerCase();
    return recording.transcriptSegments.filter((s) => s.text.toLowerCase().includes(q));
  }, [recording.transcriptSegments, searchTerm]);

  const enabledPrompts = config.aiPrompts.filter((p) => p.enabled);

  return (
    <div
      className={
        isSheet
          ? 'bg-white dark:bg-slate-900 rounded-t-3xl border-t border-slate-200 dark:border-slate-800 max-h-[86vh] overflow-y-auto p-5 pb-8'
          : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6'
      }
    >
      {isSheet && (
        <div className="w-10 h-1.5 bg-slate-300 dark:bg-slate-700 rounded-full mx-auto mb-4" aria-hidden="true" />
      )}

      {/* Hidden Audio Element */}
      <audio
        ref={audioRef}
        onTimeUpdate={(e) => {
          const t = e.currentTarget.currentTime;
          setCurrentTime(t);
          const endLimit = recording.trimEndSec > 0 ? recording.trimEndSec : duration;
          if (t >= endLimit && isPlaying) {
            e.currentTarget.pause();
            setIsPlaying(false);
          }
        }}
        onLoadedMetadata={(e) => {
          if (Number.isFinite(e.currentTarget.duration) && e.currentTarget.duration > 0) {
            setDuration(e.currentTarget.duration);
          }
        }}
        onEnded={() => setIsPlaying(false)}
      />

      {/* Header & Inline Rename */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex-1 min-w-0">
          <input
            type="text"
            value={titleDraft}
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={commitTitle}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
            }}
            aria-label="Recording title"
            className="w-full text-base font-semibold text-slate-900 dark:text-slate-100 bg-transparent border-b border-transparent hover:border-slate-300 dark:hover:border-slate-700 focus:border-blue-600 focus:outline-none pb-0.5 truncate"
          />
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            <span>{formatDuration(duration)}</span>
            <span aria-hidden="true">·</span>
            <span>{recording.folder}</span>
            {recording.workerTag && (
              <>
                <span aria-hidden="true">·</span>
                <span>{recording.workerTag}</span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span className="uppercase font-mono">{getAudioExtensionFromMime(recording.mimeType)}</span>
            <span aria-hidden="true">·</span>
            <span>{formatFileSize(recording.sizeBytes)}</span>
          </div>
          {recording.localFilePath && (
            <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
              <span className="truncate font-mono">Saved: {recording.localFilePath}</span>
              {onOpenAutoSaveFolder && (
                <button
                  type="button"
                  onClick={onOpenAutoSaveFolder}
                  className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 hover:underline font-sans font-medium shrink-0 cursor-pointer"
                >
                  <FolderOpen className="w-3 h-3" aria-hidden="true" />
                  Open Folder
                </button>
              )}
            </div>
          )}
        </div>

        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close recording details"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Player Controls */}
      <div className="mt-4 pt-4 border-t border-slate-100 dark:border-slate-800">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => void togglePlay()}
            aria-label={isPlaying ? 'Pause recording' : 'Play recording'}
            className="min-h-[44px] min-w-[44px] rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 flex items-center justify-center hover:bg-slate-800 dark:hover:bg-white transition-colors shrink-0 cursor-pointer"
          >
            {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
          </button>

          <div className="flex-1 min-w-0">
            <input
              type="range"
              min={0}
              max={duration || 1}
              step={0.1}
              value={currentTime}
              aria-label="Playback position"
              onChange={(e) => seekTo(Number(e.target.value))}
              className="studio-slider w-full"
            />
            <div className="flex justify-between text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-1">
              <span>{formatDuration(currentTime)}</span>
              <span>{formatDuration(duration)}</span>
            </div>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => seekTo(currentTime - 10)}
            className="px-3 py-1.5 min-h-[36px] text-xs font-medium rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 cursor-pointer"
          >
            -10s
          </button>
          <button
            type="button"
            onClick={() => seekTo(currentTime + 10)}
            className="px-3 py-1.5 min-h-[36px] text-xs font-medium rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 cursor-pointer"
          >
            +10s
          </button>
          <button
            type="button"
            onClick={cycleSpeed}
            aria-label={`Playback speed ${playbackRate}x`}
            className="px-3 py-1.5 min-h-[36px] text-xs font-mono font-medium rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 tabular-nums cursor-pointer"
          >
            {playbackRate}x Speed
          </button>

          <div className="ml-auto flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleShare()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              <Share2 className="w-3.5 h-3.5" aria-hidden="true" />
              Share
            </button>
            <button
              type="button"
              onClick={() => void handleExportFormat('original')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              Download
            </button>
          </div>
        </div>
      </div>

      {/* Multi-Format Export & Shared PC Kiosk Actions */}
      <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center gap-2 text-xs">
        {config.features.multiFormatExport && (
          <>
            <button
              type="button"
              onClick={() => void handleExportFormat('wav')}
              className="px-2.5 py-1.5 min-h-[36px] rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              Export WAV
            </button>
            <button
              type="button"
              onClick={() => void handleExportFormat('mp3')}
              className="px-2.5 py-1.5 min-h-[36px] rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              Export MP3
            </button>
          </>
        )}

        {advancedMode && config.features.voiceOverLayering && (
          <button
            type="button"
            onClick={() => onStartVoiceOver(recording)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 min-h-[36px] rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            <Layers className="w-3.5 h-3.5" aria-hidden="true" />
            Record Voice-Over
          </button>
        )}

        {config.policies.showSaveAndClear && (
          <button
            type="button"
            onClick={() => void handleExportFormat('original', true)}
            className="px-2.5 py-1.5 min-h-[36px] rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            Save & Clear
          </button>
        )}

        <button
          type="button"
          onClick={() => onDelete(recording.id)}
          aria-label={`Move ${recording.title} to Trash`}
          className="ml-auto inline-flex items-center gap-1 px-2.5 py-1.5 min-h-[36px] rounded-lg text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer"
        >
          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
          Trash
        </button>
      </div>

      {/* Status / Busy / Error Feedback */}
      {busyMessage && (
        <div className="mt-4 flex items-center gap-2 text-xs text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-900/60 rounded-lg px-3 py-2">
          <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
          <span>{busyMessage}</span>
        </div>
      )}
      {statusMessage && !busyMessage && (
        <div className="mt-4 text-xs text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900/60 rounded-lg px-3 py-2">
          {statusMessage}
        </div>
      )}
      {errorMsg && (
        <div
          role="alert"
          className="mt-4 text-xs text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 rounded-lg px-3 py-2"
        >
          {errorMsg}
        </div>
      )}

      {/* Sub-navigation Tabs (Transcript & AI Notes, Stem Mixer, and Advanced Waveform Trimmer) */}
      {(config.features.stemMixer || (advancedMode && config.features.audioTrimmer)) && (
        <div
          role="tablist"
          aria-label="Recording tools"
          className="mt-5 flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-800/80"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeSubTab === 'notes'}
            onClick={() => setActiveSubTab('notes')}
            className={`flex-1 px-3 py-2 min-h-[36px] text-xs font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
              activeSubTab === 'notes'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            Transcript &amp; AI Notes
          </button>
          {advancedMode && config.features.audioTrimmer && (
            <button
              type="button"
              role="tab"
              aria-selected={activeSubTab === 'trim'}
              onClick={() => setActiveSubTab('trim')}
              className={`flex-1 px-3 py-2 min-h-[36px] text-xs font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                activeSubTab === 'trim'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Trim Audio
            </button>
          )}
          {config.features.stemMixer && (
            <button
              type="button"
              role="tab"
              aria-selected={activeSubTab === 'stems'}
              onClick={() => setActiveSubTab('stems')}
              className={`flex-1 px-3 py-2 min-h-[36px] text-xs font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                activeSubTab === 'stems'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Stem Mixer
            </button>
          )}
        </div>
      )}

      {/* TAB 1: Transcript, Bookmarks & Offline Rule-Based / Optional AI Notes */}
      {(activeSubTab === 'notes' || (!config.features.stemMixer && !advancedMode)) && (
        <div className="mt-5 space-y-5">
          {/* One-Click Note & Speech Tools */}
          {config.features.aiButtonsEnabled && (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center gap-2">
                {config.features.aiModeEnabled && (
                  <button
                    type="button"
                    disabled={Boolean(busyMessage)}
                    onClick={() => void handleTranscribe()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[40px] rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-semibold hover:bg-slate-800 dark:hover:bg-white disabled:opacity-50 cursor-pointer"
                  >
                    <FileText className="w-3.5 h-3.5" aria-hidden="true" />
                    {recording.transcriptText ? 'Re-Transcribe (Online AI)' : 'AI Transcribe (Online)'}
                  </button>
                )}

                <button
                  type="button"
                  disabled={Boolean(busyMessage)}
                  onClick={() => void handleAnalyzeOfflineSpeech()}
                  className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[40px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                >
                  <Activity className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                  Analyze Speech (Offline)
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setTranscriptDraft(recording.transcriptText);
                    setEditingTranscript((v) => !v);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[40px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <Edit3 className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
                  {editingTranscript ? 'Cancel Edit' : 'Edit / Paste Text'}
                </button>

                <button
                  type="button"
                  onClick={() => transcriptImportRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[40px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
                  Import .txt/.srt/.vtt
                </button>
                <input
                  ref={transcriptImportRef}
                  type="file"
                  accept=".txt,.srt,.vtt,text/plain,text/vtt"
                  onChange={(e) => void handleImportTranscriptFile(e)}
                  className="hidden"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {enabledPrompts.map((prompt) => (
                  <button
                    key={prompt.id}
                    type="button"
                    disabled={Boolean(busyMessage)}
                    onClick={() => void handleRunAiPrompt(prompt)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[38px] rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100 text-xs font-medium hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-50 cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
                    {prompt.label}
                  </button>
                ))}
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  {config.features.aiModeEnabled
                    ? 'Online AI active (offline rules on fallback)'
                    : '100% Offline Rule Engine'}
                </span>
              </div>
            </div>
          )}

          {editingTranscript && (
            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 space-y-2.5">
              <label htmlFor="transcript-editor" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Edit or paste spoken text (stored offline in browser IndexedDB)
              </label>
              <textarea
                id="transcript-editor"
                rows={4}
                value={transcriptDraft}
                onChange={(e) => setTranscriptDraft(e.target.value)}
                placeholder="Type or paste meeting notes / transcript here, then run Short Summary, Action Items, Formal Email, or Clean Grammar offline…"
                className="w-full px-3 py-2 text-sm rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingTranscript(false)}
                  className="px-3 py-1.5 min-h-[36px] text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleSaveTranscriptEdit}
                  className="px-3.5 py-1.5 min-h-[36px] text-xs font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
                >
                  Save Transcript Offline
                </button>
              </div>
            </div>
          )}

          {/* Moment Flags */}
          {config.features.momentFlags && (
            <div className="pt-4 border-t border-slate-100 dark:border-slate-800">
              <div className="flex items-center justify-between gap-2 mb-2.5">
                <h4 className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                  <Flag className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
                  Moment Flags ({recording.bookmarks.length})
                </h4>
              </div>
              <div className="flex gap-2 mb-2.5">
                <input
                  type="text"
                  value={newFlagNote}
                  onChange={(e) => setNewFlagNote(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddBookmark();
                    }
                  }}
                  placeholder={`Flag ${formatDuration(currentTime)} with a short note…`}
                  aria-label="Add flag note at current playback time"
                  className="flex-1 min-h-[38px] px-3 py-1.5 text-xs rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100"
                />
                <button
                  type="button"
                  onClick={handleAddBookmark}
                  className="px-3 py-1.5 min-h-[38px] rounded-lg bg-slate-100 dark:bg-slate-800 text-xs font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 cursor-pointer"
                >
                  Add Flag
                </button>
              </div>
              {recording.bookmarks.length > 0 && (
                <div className="space-y-1.5">
                  {recording.bookmarks.map((bm) =>
                    editingBookmarkId === bm.id ? (
                      <div
                        key={bm.id}
                        className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-blue-300 dark:border-blue-800 space-y-2"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            type="text"
                            value={editBookmarkNote}
                            onChange={(e) => setEditBookmarkNote(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                handleSaveBookmarkEdit(bm.id);
                              } else if (e.key === 'Escape') {
                                setEditingBookmarkId(null);
                                setBookmarkEditError(null);
                              }
                            }}
                            aria-label="Edit flag note"
                            placeholder="Flag note"
                            className="flex-1 min-w-[160px] min-h-[34px] px-2.5 py-1 text-xs rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                            autoFocus
                          />
                          <input
                            type="text"
                            value={editBookmarkTime}
                            onChange={(e) => {
                              setEditBookmarkTime(e.target.value);
                              setBookmarkEditError(null);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                handleSaveBookmarkEdit(bm.id);
                              }
                            }}
                            aria-label="Edit flag timestamp (mm:ss)"
                            placeholder="mm:ss"
                            className="w-20 min-h-[34px] px-2.5 py-1 text-xs font-mono tabular-nums rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                          />
                          <button
                            type="button"
                            onClick={() => setEditBookmarkTime(formatDuration(currentTime))}
                            title="Set timestamp to current playback position"
                            className="px-2.5 py-1 min-h-[34px] text-[11px] font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                          >
                            Now ({formatDuration(currentTime)})
                          </button>
                        </div>
                        {bookmarkEditError && (
                          <p className="text-[11px] text-red-600 dark:text-red-400">{bookmarkEditError}</p>
                        )}
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingBookmarkId(null);
                              setBookmarkEditError(null);
                            }}
                            className="px-2.5 py-1 min-h-[30px] text-xs rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 cursor-pointer"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            onClick={() => handleSaveBookmarkEdit(bm.id)}
                            className="inline-flex items-center gap-1 px-3 py-1 min-h-[30px] text-xs font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
                          >
                            <Check className="w-3.5 h-3.5" aria-hidden="true" />
                            Save Flag
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div
                        key={bm.id}
                        className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors"
                      >
                        <button
                          type="button"
                          onClick={() => seekTo(bm.timeSec)}
                          className="flex-1 min-w-0 text-left flex items-center justify-between gap-2 py-0.5 cursor-pointer"
                        >
                          <span className="text-xs text-slate-700 dark:text-slate-200 truncate">{bm.note}</span>
                          <span className="text-xs font-mono tabular-nums text-blue-600 dark:text-blue-400 shrink-0">
                            {formatDuration(bm.timeSec)}
                          </span>
                        </button>
                        <div className="flex items-center gap-0.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => startEditBookmark(bm)}
                            aria-label={`Edit flag ${bm.note}`}
                            className="p-1.5 rounded-md text-slate-400 hover:text-blue-600 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                          >
                            <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteBookmark(bm.id)}
                            aria-label={`Delete flag ${bm.note}`}
                            className="p-1.5 rounded-md text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    )
                  )}
                </div>
              )}
            </div>
          )}

          {/* Generated AI Notes */}
          {recording.aiResults.length > 0 && (
            <div className="pt-4 border-t border-slate-100 dark:border-slate-800 space-y-3">
              {recording.aiResults.map((res) => (
                <div key={res.promptId} className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      {res.label}
                      <span className="font-normal text-slate-500 dark:text-slate-400 ml-2">
                        · {res.providerUsed}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => void copyText(res.promptId, res.output)}
                      className="inline-flex items-center gap-1 px-2 py-1 text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                    >
                      {copiedId === res.promptId ? (
                        <Check className="w-3.5 h-3.5 text-emerald-600" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      {copiedId === res.promptId ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                  <div className="text-sm text-slate-700 dark:text-slate-300 whitespace-pre-wrap leading-relaxed bg-slate-50 dark:bg-slate-950/60 border border-slate-200/70 dark:border-slate-800 rounded-xl p-3.5">
                    {res.output}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Interactive Transcript */}
          <div className="pt-4 border-t border-slate-100 dark:border-slate-800">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
              <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Transcript
                {recording.transcriptProvider && (
                  <span className="font-normal text-slate-500 dark:text-slate-400 ml-1.5">
                    · {recording.transcriptProvider}
                  </span>
                )}
              </div>
              {recording.transcriptText && (
                <div className="flex items-center gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => void copyText('transcript', recording.transcriptText)}
                    className="text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                  >
                    {copiedId === 'transcript' ? 'Copied' : 'Copy TXT'}
                  </button>
                  <span className="text-slate-300 dark:text-slate-700">·</span>
                  <button
                    type="button"
                    onClick={() =>
                      triggerFileDownload(
                        new Blob([recording.transcriptText], { type: 'text/plain' }),
                        `${recording.title.replace(/[^a-zA-Z0-9_-]+/g, '_')}.txt`
                      )
                    }
                    className="text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                  >
                    TXT
                  </button>
                  <span className="text-slate-300 dark:text-slate-700">·</span>
                  <button
                    type="button"
                    onClick={() =>
                      triggerFileDownload(
                        new Blob(
                          [generateSrt(recording.transcriptSegments, recording.transcriptText, duration)],
                          { type: 'text/plain' }
                        ),
                        `${recording.title.replace(/[^a-zA-Z0-9_-]+/g, '_')}.srt`
                      )
                    }
                    className="text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                  >
                    SRT
                  </button>
                  <span className="text-slate-300 dark:text-slate-700">·</span>
                  <button
                    type="button"
                    onClick={() =>
                      triggerFileDownload(
                        new Blob(
                          [generateVtt(recording.transcriptSegments, recording.transcriptText, duration)],
                          { type: 'text/vtt' }
                        ),
                        `${recording.title.replace(/[^a-zA-Z0-9_-]+/g, '_')}.vtt`
                      )
                    }
                    className="text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                  >
                    VTT
                  </button>
                </div>
              )}
            </div>

            {recording.transcriptText ? (
              <div className="space-y-2.5">
                {recording.transcriptSegments.length > 1 && (
                  <input
                    type="search"
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    placeholder="Search words inside transcript…"
                    aria-label="Search inside transcript"
                    className="w-full min-h-[36px] px-3 py-1.5 text-xs rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100"
                  />
                )}
                {filteredSegments.length > 0 ? (
                  <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                    {filteredSegments.map((seg, i) => (
                      <button
                        key={i}
                        type="button"
                        onClick={() => seekTo(seg.startSec)}
                        className="w-full text-left px-3 py-2 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors cursor-pointer"
                      >
                        <div className="flex items-center gap-2 text-[11px] font-mono tabular-nums text-blue-600 dark:text-blue-400">
                          <span>{formatDuration(seg.startSec)}</span>
                          {seg.speaker && (
                            <span className="font-sans font-semibold text-slate-600 dark:text-slate-300">
                              {seg.speaker}
                            </span>
                          )}
                        </div>
                        <p className="text-sm text-slate-700 dark:text-slate-200 mt-0.5 leading-relaxed">
                          {seg.text}
                        </p>
                      </button>
                    ))}
                  </div>
                ) : (
                  <p className="text-sm text-slate-700 dark:text-slate-200 leading-relaxed bg-slate-50 dark:bg-slate-950/60 rounded-xl p-3.5">
                    {recording.transcriptText}
                  </p>
                )}
              </div>
            ) : (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                No transcript yet. Use <strong>Edit / Paste Text</strong>, <strong>Import .txt/.srt/.vtt</strong>, or <strong>Analyze Speech (Offline)</strong> — or enable Optional Online AI Mode in Manage.
              </p>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: Non-Destructive Waveform Trimmer */}
      {advancedMode && activeSubTab === 'trim' && config.features.audioTrimmer && (
        <div className="mt-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-xs font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                <Scissors className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
                Non-Destructive Waveform Trimmer
              </h4>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Trim dead air safely — your original recording stays intact and can be restored anytime.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleAutoTrimSilence()}
                className="px-3 py-1.5 min-h-[36px] text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
              >
                Auto-Trim Silence
              </button>
              <button
                type="button"
                onClick={handleResetTrim}
                className="inline-flex items-center gap-1 px-3 py-1.5 min-h-[36px] text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                Restore Original
              </button>
            </div>
          </div>

          <canvas
            ref={canvasRef}
            width={520}
            height={88}
            data-testid="waveform-trim-canvas"
            className="w-full h-[88px] rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800"
          />

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <div className="flex justify-between text-xs mb-1">
                <label htmlFor="trim-start" className="text-slate-600 dark:text-slate-400">Start Point</label>
                <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {formatDuration(recording.trimStartSec)}
                </span>
              </div>
              <input
                id="trim-start"
                type="range"
                min={0}
                max={Math.max(0.1, (recording.trimEndSec || duration) - 0.2)}
                step={0.1}
                value={recording.trimStartSec}
                onChange={(e) => onUpdate({ ...recording, trimStartSec: Number(e.target.value) })}
                className="studio-slider w-full"
              />
            </div>

            <div>
              <div className="flex justify-between text-xs mb-1">
                <label htmlFor="trim-end" className="text-slate-600 dark:text-slate-400">End Point</label>
                <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {formatDuration(recording.trimEndSec || duration)}
                </span>
              </div>
              <input
                id="trim-end"
                type="range"
                min={Math.min(duration, recording.trimStartSec + 0.2)}
                max={duration || 1}
                step={0.1}
                value={recording.trimEndSec || duration}
                onChange={(e) => onUpdate({ ...recording, trimEndSec: Number(e.target.value) })}
                className="studio-slider w-full"
              />
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: Stem Mixer (Hugging Face Gradio Demucs + 4-Band Real-Time DSP) */}
      {activeSubTab === 'stems' && config.features.stemMixer && (
        <StemMixerSection
          recording={recording}
          config={config}
          stemLevels={stemLevels}
          onStemLevelsChange={(next) => {
            setStemLevels(next);
            onUpdate({ ...recording, stemLevels: next });
          }}
          onPauseMainPlayer={() => {
            if (audioRef.current && isPlaying) {
              audioRef.current.pause();
              setIsPlaying(false);
            }
          }}
        />
      )}
    </div>
  );
};
