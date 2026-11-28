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
  Search,
  Share2,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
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
  getRecordingSourceBlob,
  repairAndNormalizeAudioBlob,
  resolveRecordingPlaybackInfo,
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
import {
  mergeTranscriptSegments,
  runTextAiHybrid,
  transcribeRecordingTargetedHybrid,
} from '../utils/hybridAiClient';
import {
  formatChapterList,
  formatSessionReport,
  searchSpokenWordsInRecording,
} from '../utils/wordSearch';
import { saveOrDownloadBlob, shareAudioNative } from '../utils/nativeBridge';

interface RecordingDetailProps {
  recording: RecordingItem;
  config: PublicAppConfig;
  eqSettings: EqSettings;
  playbackRate?: number;
  onPlaybackRateChange?: (rate: number) => void;
  jumpToTimeRequest?: { timeSec: number; nonce: number } | null;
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
  eqSettings,
  playbackRate: controlledPlaybackRate,
  onPlaybackRateChange,
  jumpToTimeRequest,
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
  const [stemLevels, setStemLevels] = useState<StemLevels>(() => normalizeStemLevels(recording.stemLevels));
  const [editingTranscript, setEditingTranscript] = useState(false);
  const [transcriptDraft, setTranscriptDraft] = useState(recording.transcriptText);

  // Targeted / Partial Transcription state
  const [showPartialPanel, setShowPartialPanel] = useState(false);
  const [partialMode, setPartialMode] = useState<'full' | 'range' | 'around-flag' | 'flag-to-flag' | 'all-flags'>('full');
  const [rangeStartStr, setRangeStartStr] = useState('00:00');
  const [rangeEndStr, setRangeEndStr] = useState(formatDuration(recording.durationSec || 60));
  const [selectedFlagId, setSelectedFlagId] = useState<string>(recording.bookmarks[0]?.id || '');
  const [selectedEndFlagId, setSelectedEndFlagId] = useState<string>(recording.bookmarks[1]?.id || '');

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<{ url: string; revoke: boolean } | null>(null);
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
    setRangeStartStr('00:00');
    setRangeEndStr(formatDuration(recording.durationSec || 60));
    setSelectedFlagId(recording.bookmarks[0]?.id || '');
    setSelectedEndFlagId(recording.bookmarks[1]?.id || '');
    setStemLevels(normalizeStemLevels(recording.stemLevels));
    setErrorMsg(null);
    setStatusMessage(null);
    setIsPlaying(false);
    setEditingBookmarkId(null);
    setBookmarkEditError(null);

    if (audioUrlRef.current?.revoke) {
      URL.revokeObjectURL(audioUrlRef.current.url);
    }
    const media = resolveRecordingPlaybackInfo(recording);
    audioUrlRef.current = media.url ? { url: media.url, revoke: media.revokeOnCleanup } : null;

    if (audioRef.current && media.url) {
      audioRef.current.src = media.url;
      audioRef.current.currentTime = recording.trimStartSec || 0;
      audioRef.current.playbackRate = playbackRate;
    }

    if (recording.audioBlob.size > 0 && recording.audioBlob.size < 45 * 1024 * 1024) {
      void extractWaveformPeaks(recording.audioBlob, 90).then(setPeaks);
    } else {
      setPeaks(Array.from({ length: 90 }, (_, i) => 0.25 + Math.abs(Math.sin(i * 0.42)) * 0.5));
    }

    return () => {
      if (audioUrlRef.current?.revoke) {
        URL.revokeObjectURL(audioUrlRef.current.url);
      }
      audioUrlRef.current = null;
    };
  }, [recording.id]);

  // Handle jump-to-timestamp requests from Spoken-Word Library Search
  useEffect(() => {
    if (!jumpToTimeRequest || !audioRef.current) return;
    const t = Math.max(0, Math.min(duration, jumpToTimeRequest.timeSec));
    setCurrentTime(t);
    audioRef.current.currentTime = t;
    audioRef.current.play().then(() => setIsPlaying(true)).catch(() => {});
  }, [jumpToTimeRequest, duration]);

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

  useEffect(() => {
    stemGraphRef.current?.updateLevels(stemLevels);
  }, [stemLevels]);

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

      ctx.fillStyle = !inTrim ? '#CBD5E1' : ratio <= playRatio ? '#2563EB' : '#64748B';
      ctx.fillRect(x + 1, y, Math.max(2, barWidth - 2), barH);
    });

    // Draw auto clip markers in red
    (recording.clipEvents || []).forEach((clipSec) => {
      const cx = (clipSec / Math.max(1, duration)) * w;
      ctx.fillStyle = '#EF4444';
      ctx.fillRect(cx - 1, 0, 2, h);
    });
  }, [peaks, recording.trimStartSec, recording.trimEndSec, recording.clipEvents, currentTime, duration, activeSubTab]);

  const ensurePlaybackGraph = () => {
    const el = audioRef.current;
    if (!el || audioCtxRef.current) return;
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx();
      const source = ctx.createMediaElementSource(el);
      stemGraphRef.current = buildLiveSoundIsolationGraph(ctx, source, ctx.destination, stemLevels);
      audioCtxRef.current = ctx;
    } catch {
      // Standard direct playback stays functional (for disk streaming across CORS if ever needed)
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

  const seekTo = (sec: number, autoPlay = false) => {
    const clamped = Math.max(0, Math.min(duration, sec));
    setCurrentTime(clamped);
    if (audioRef.current) {
      audioRef.current.currentTime = clamped;
      if (autoPlay) {
        audioRef.current.play().then(() => setIsPlaying(true)).catch(() => {});
      }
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
    onUpdate({ ...recording, bookmarks: nextBookmarks });
    setNewFlagNote('');
  };

  const startEditBookmark = (bm: { id: string; timeSec: number; note: string }) => {
    setEditingBookmarkId(bm.id);
    setEditBookmarkNote(bm.note);
    setEditBookmarkTime(formatDuration(bm.timeSec));
    setBookmarkEditError(null);
  };

  const handleSaveBookmarkEdit = (id: string) => {
    const parsedTime = parseTimestampInput(editBookmarkTime, duration || recording.durationSec || 36000);
    if (parsedTime === null) {
      setBookmarkEditError('Enter a valid time like 01:25 or 01:15:00.');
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

  const resolveTargetedRanges = (): Array<{ startSec: number; endSec: number; label: string }> => {
    const total = Math.max(1, duration || recording.durationSec || 1);
    if (partialMode === 'range') {
      const s = parseTimestampInput(rangeStartStr, total) ?? 0;
      const e = parseTimestampInput(rangeEndStr, total) ?? total;
      const safeStart = Math.min(s, Math.max(0, e - 1));
      const safeEnd = Math.max(safeStart + 1, e);
      return [{ startSec: safeStart, endSec: safeEnd, label: `${formatDuration(safeStart)}–${formatDuration(safeEnd)}` }];
    }
    if (partialMode === 'around-flag') {
      const bm = recording.bookmarks.find((b) => b.id === selectedFlagId) || recording.bookmarks[0];
      if (!bm) return [{ startSec: 0, endSec: total, label: 'Full Recording' }];
      const s = Math.max(0, bm.timeSec - 15);
      const e = Math.min(total, bm.timeSec + 120);
      return [{ startSec: s, endSec: e, label: bm.note }];
    }
    if (partialMode === 'flag-to-flag') {
      const b1 = recording.bookmarks.find((b) => b.id === selectedFlagId);
      const b2 = recording.bookmarks.find((b) => b.id === selectedEndFlagId);
      if (!b1 || !b2) return [{ startSec: 0, endSec: total, label: 'Selected Chapters' }];
      const s = Math.min(b1.timeSec, b2.timeSec);
      const e = Math.max(b1.timeSec, b2.timeSec);
      return [{ startSec: s, endSec: Math.max(s + 1, e), label: `${b1.note} → ${b2.note}` }];
    }
    if (partialMode === 'all-flags' && recording.bookmarks.length > 0) {
      return [...recording.bookmarks]
        .sort((a, b) => a.timeSec - b.timeSec)
        .map((b) => ({
          startSec: Math.max(0, b.timeSec - 10),
          endSec: Math.min(total, b.timeSec + 60),
          label: b.note,
        }));
    }
    return [
      {
        startSec: recording.trimStartSec || 0,
        endSec: recording.trimEndSec > 0 ? recording.trimEndSec : total,
        label: 'Full Recording',
      },
    ];
  };

  const handleTranscribe = async () => {
    setErrorMsg(null);
    setStatusMessage(null);
    const ranges = resolveTargetedRanges();
    setBusyMessage('Preparing selected audio for free Hybrid AI / Local Whisper…');

    try {
      const res = await transcribeRecordingTargetedHybrid({
        recording,
        ranges,
        language: config.policies.defaultLanguage,
        onProgress: (m) => setBusyMessage(m),
      });
      const merged =
        partialMode === 'full'
          ? {
              segments: res.segments,
              text: res.segments.map((s) => s.text).join(' ').trim(),
            }
          : mergeTranscriptSegments(recording.transcriptSegments, res.segments);

      onUpdate({
        ...recording,
        transcriptText: merged.text,
        transcriptSegments: merged.segments,
        transcriptProvider: res.providerUsed,
      });
      setStatusMessage(
        `Transcribed ${ranges.length} section(s) via ${res.providerUsed}. Spoken-word search is ready.`
      );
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
      const srcBlob = await getRecordingSourceBlob(recording);
      if (!srcBlob) throw new Error('Audio unavailable');
      const analysis = await analyzeRecordingSegmentsOffline(
        srcBlob,
        recording.trimStartSec,
        recording.trimEndSec
      );
      if (analysis.segments.length === 0) {
        setStatusMessage('Offline VAD found mostly silence in the selected range.');
      } else {
        onUpdate({
          ...recording,
          transcriptSegments: analysis.segments,
          transcriptProvider: recording.transcriptProvider || 'Offline Speech Segments',
        });
        setStatusMessage(
          `Detected ${analysis.segments.length} spoken segment(s) offline (${analysis.speechSec}s spoken / ${analysis.silenceSec}s silent).`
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
      setStatusMessage(`Imported ${parsed.segments.length} transcript segment(s).`);
    } catch {
      setErrorMsg('Failed to read transcript file.');
    }
  };

  const handleRunAiPrompt = async (prompt: AIPromptButton) => {
    const sourceText = recording.transcriptText.trim();
    if (!sourceText) {
      setErrorMsg('Add, dictate, import, or transcribe text first before generating notes.');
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

    setBusyMessage(`Running “${prompt.label}” via Hybrid AI…`);
    try {
      const hybridRes = await runTextAiHybrid(prompt.instruction, sourceText);
      saveNoteOutput(hybridRes.output, hybridRes.providerUsed);
    } catch {
      const fallbackOut = runOfflineRuleAction(prompt.id, prompt.instruction, sourceText, meta);
      saveNoteOutput(fallbackOut, 'Offline Rule Engine (Fallback)');
    } finally {
      setBusyMessage(null);
    }
  };

  const handleOneClickRepair = async () => {
    setErrorMsg(null);
    setBusyMessage('Normalizing loudness and cleaning low-frequency room noise…');
    try {
      const repaired = await repairAndNormalizeAudioBlob(recording);
      onUpdate({
        ...recording,
        rawAudioBlob: recording.rawAudioBlob || recording.audioBlob,
        audioBlob: repaired.blob,
        mimeType: repaired.mimeType,
        sizeBytes: repaired.blob.size,
      });
      setStatusMessage('Audio repaired & normalized cleanly. Original backup kept safely.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to repair audio.');
    } finally {
      setBusyMessage(null);
    }
  };

  const handleExportFormat = async (
    format: 'original' | 'wav' | 'mp3',
    clearAfter = false,
    overrideRange?: { startSec: number; endSec: number; tag?: string }
  ) => {
    setBusyMessage(`Exporting ${format.toUpperCase()}…`);
    setErrorMsg(null);
    try {
      const safeName =
        recording.title.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 48) || 'recording';
      const suffix = overrideRange?.tag ? `_${overrideRange.tag}` : '';
      let blob: Blob | null = null;
      let ext = getAudioExtensionFromMime(recording.mimeType);

      if (format === 'wav') {
        blob = await exportRecordingAsWav(recording, eqSettings, stemLevels, overrideRange);
        ext = 'wav';
      } else if (format === 'mp3') {
        blob = await exportRecordingAsMp3(
          recording,
          eqSettings,
          stemLevels,
          overrideRange,
          recording.recordingBitrateKbps === 192 || recording.recordingBitrateKbps === 320 ? recording.recordingBitrateKbps : 128
        );
        ext = 'mp3';
      } else {
        blob = await getRecordingSourceBlob(recording);
      }

      if (!blob) throw new Error('Audio data could not be loaded for export.');
      const saveResult = await saveOrDownloadBlob(blob, `${safeName}${suffix}.${ext}`);
      setStatusMessage(
        saveResult.method === 'android' && saveResult.savedPath
          ? `Saved to ${saveResult.savedPath}`
          : `Downloaded ${safeName}${suffix}.${ext}`
      );
      if (clearAfter) onDelete(recording.id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Export failed.');
    } finally {
      setBusyMessage(null);
    }
  };

  const handleShare = async () => {
    const srcBlob = await getRecordingSourceBlob(recording);
    if (!srcBlob) {
      void handleExportFormat('original');
      return;
    }
    const ext = getAudioExtensionFromMime(recording.mimeType);
    const safeName = `${recording.title.replace(/[^a-zA-Z0-9_-]+/g, '_') || 'recording'}.${ext}`;
    const shared = await shareAudioNative(
      srcBlob,
      safeName,
      recording.title,
      recording.transcriptText.slice(0, 240) || 'Shared from NTK Reorder Suite'
    );
    if (!shared) void handleExportFormat('original');
  };

  const handleAutoTrimSilence = async () => {
    setBusyMessage('Detecting dead air at start and end…');
    try {
      const srcBlob = await getRecordingSourceBlob(recording);
      if (!srcBlob) throw new Error('Audio unavailable');
      const bounds = await autoDetectTrimPoints(srcBlob);
      onUpdate({ ...recording, trimStartSec: bounds.startSec, trimEndSec: bounds.endSec });
      setStatusMessage(`Trimmed silence: ${formatDuration(bounds.startSec)} to ${formatDuration(bounds.endSec)}`);
    } catch {
      setErrorMsg('Could not analyze waveform for silence trimming.');
    } finally {
      setBusyMessage(null);
    }
  };

  const copyText = async (id: string, text: string) => {
    await navigator.clipboard.writeText(text).catch(() => {});
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1600);
  };

  const spokenWordMatches = useMemo(
    () => (searchTerm.trim() ? searchSpokenWordsInRecording(recording, searchTerm) : []),
    [recording, searchTerm]
  );

  const enabledPrompts = config.aiPrompts.filter((p) => p.enabled);

  return (
    <div
      className={
        isSheet
          ? 'bg-white dark:bg-slate-900 rounded-t-3xl border-t border-slate-200 dark:border-slate-800 max-h-[86vh] overflow-y-auto p-5 pb-8'
          : 'studio-card border border-slate-200/90 dark:border-slate-800 rounded-2xl p-4 sm:p-5'
      }
    >
      {isSheet && (
        <div className="w-10 h-1.5 bg-slate-300 dark:bg-slate-700 rounded-full mx-auto mb-4" aria-hidden="true" />
      )}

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
            className="w-full text-base font-bold text-slate-900 dark:text-white bg-transparent border-b border-transparent hover:border-slate-300 dark:hover:border-slate-700 focus:border-blue-600 focus:outline-none pb-0.5 truncate"
          />
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            <span>{formatDuration(duration)}</span>
            <span>·</span>
            <span>{recording.folder}</span>
            {recording.workerTag && (
              <>
                <span>·</span>
                <span>{recording.workerTag}</span>
              </>
            )}
            <span>·</span>
            <span className="uppercase font-mono">{getAudioExtensionFromMime(recording.mimeType)}</span>
            <span>·</span>
            <span>{formatFileSize(recording.sizeBytes)}</span>
          </div>
          {recording.localFilePath && (
            <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
              <span className="truncate font-mono">{recording.localFilePath}</span>
              {onOpenAutoSaveFolder && (
                <button
                  type="button"
                  onClick={onOpenAutoSaveFolder}
                  className="inline-flex items-center gap-1 text-blue-600 dark:text-sky-400 hover:underline font-sans font-medium shrink-0 cursor-pointer"
                >
                  <FolderOpen className="w-3 h-3" />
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
            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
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
            className="min-h-[42px] min-w-[42px] rounded-xl bg-slate-900 dark:bg-sky-500 text-white dark:text-slate-950 flex items-center justify-center shrink-0 cursor-pointer"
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

        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => seekTo(currentTime - 10)}
            className="px-2.5 py-1.5 min-h-[32px] text-xs font-medium rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 cursor-pointer"
          >
            -10s
          </button>
          <button
            type="button"
            onClick={() => seekTo(currentTime + 10)}
            className="px-2.5 py-1.5 min-h-[32px] text-xs font-medium rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 cursor-pointer"
          >
            +10s
          </button>
          <button
            type="button"
            onClick={cycleSpeed}
            className="px-2.5 py-1.5 min-h-[32px] text-xs font-mono font-medium rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 tabular-nums cursor-pointer"
          >
            {playbackRate}x
          </button>

          <button
            type="button"
            disabled={Boolean(busyMessage)}
            onClick={() => void handleOneClickRepair()}
            title="Fix quiet volume & remove low fan/room rumble in 1 click"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 min-h-[32px] text-xs font-medium rounded-lg border border-emerald-300 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 cursor-pointer disabled:opacity-50"
          >
            <Wand2 className="w-3.5 h-3.5" />
            Fix Quiet / Noisy
          </button>

          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleShare()}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 min-h-[32px] text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 cursor-pointer"
            >
              <Share2 className="w-3.5 h-3.5" />
              Share
            </button>
            <button
              type="button"
              onClick={() => void handleExportFormat('original')}
              className="inline-flex items-center gap-1 px-3 py-1.5 min-h-[32px] text-xs font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Download
            </button>
          </div>
        </div>
      </div>

      {/* Multi-Format & Action Strip */}
      <div className="mt-3 pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center gap-1.5 text-xs">
        {config.features.multiFormatExport && (
          <>
            <button
              type="button"
              onClick={() => void handleExportFormat('wav')}
              className="px-2.5 py-1.5 min-h-[32px] rounded-lg border border-slate-200 dark:border-slate-700 cursor-pointer"
            >
              Export WAV
            </button>
            <button
              type="button"
              onClick={() => void handleExportFormat('mp3')}
              className="px-2.5 py-1.5 min-h-[32px] rounded-lg border border-slate-200 dark:border-slate-700 cursor-pointer"
            >
              Export MP3
            </button>
          </>
        )}

        {config.features.voiceOverLayering && (
          <button
            type="button"
            onClick={() => onStartVoiceOver(recording)}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 min-h-[32px] rounded-lg border border-slate-200 dark:border-slate-700 cursor-pointer"
          >
            <Layers className="w-3.5 h-3.5" />
            Voice-Over
          </button>
        )}

        <button
          type="button"
          onClick={() => onDelete(recording.id)}
          className="ml-auto inline-flex items-center gap-1 px-2.5 py-1.5 min-h-[32px] rounded-lg text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 font-medium cursor-pointer"
        >
          <Trash2 className="w-3.5 h-3.5" />
          Delete
        </button>
      </div>

      {/* Busy / Status / Error */}
      {busyMessage && (
        <div className="mt-3 flex items-center gap-2 text-xs text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-900/60 rounded-lg px-3 py-2">
          <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
          <span>{busyMessage}</span>
        </div>
      )}
      {statusMessage && !busyMessage && (
        <div className="mt-3 text-xs text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900/60 rounded-lg px-3 py-2">
          {statusMessage}
        </div>
      )}
      {errorMsg && (
        <div role="alert" className="mt-3 text-xs text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 rounded-lg px-3 py-2">
          {errorMsg}
        </div>
      )}

      {/* Sub-Tabs */}
      <div role="tablist" aria-label="Recording tools" className="mt-4 flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-800/80">
        <button
          type="button"
          role="tab"
          aria-selected={activeSubTab === 'notes'}
          onClick={() => setActiveSubTab('notes')}
          className={`flex-1 px-3 py-1.5 min-h-[34px] text-xs font-medium rounded-lg cursor-pointer ${
            activeSubTab === 'notes' ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs' : 'text-slate-600 dark:text-slate-300'
          }`}
        >
          Search, Transcript &amp; Notes
        </button>
        {config.features.audioTrimmer && (
          <button
            type="button"
            role="tab"
            aria-selected={activeSubTab === 'trim'}
            onClick={() => setActiveSubTab('trim')}
            className={`flex-1 px-3 py-1.5 min-h-[34px] text-xs font-medium rounded-lg cursor-pointer ${
              activeSubTab === 'trim' ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs' : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            Trim &amp; Clip Export
          </button>
        )}
        {config.features.stemMixer && (
          <button
            type="button"
            role="tab"
            aria-selected={activeSubTab === 'stems'}
            onClick={() => setActiveSubTab('stems')}
            className={`flex-1 px-3 py-1.5 min-h-[34px] text-xs font-medium rounded-lg cursor-pointer ${
              activeSubTab === 'stems' ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs' : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            8-Channel Mixer
          </button>
        )}
      </div>

      {/* TAB 1: Spoken-Word Jump Search, Targeted Transcription, Moment Flags & Rule/AI Notes */}
      {activeSubTab === 'notes' && (
        <div className="mt-4 space-y-4">
          {/* Spoken-Word Jump Search */}
          <div className="space-y-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search spoken words or Moment Flags to jump straight to that exact second…"
                className="w-full min-h-[36px] pl-8 pr-3 py-1.5 text-xs rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800"
              />
            </div>
            {searchTerm.trim() && (
              <div className="p-2.5 rounded-xl bg-blue-50/60 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-900/60 space-y-1.5">
                <div className="text-[11px] font-semibold text-blue-800 dark:text-blue-200">
                  {spokenWordMatches.length > 0
                    ? `${spokenWordMatches.length} jump match(es) — click to play from exact start:`
                    : 'No matching spoken words yet. Transcribe the part you need or edit text below.'}
                </div>
                {spokenWordMatches.length > 0 && (
                  <div className="max-h-36 overflow-y-auto space-y-1">
                    {spokenWordMatches.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => seekTo(m.timeSec, true)}
                        className="w-full text-left flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-blue-200/70 dark:border-blue-800 text-xs hover:border-blue-500 cursor-pointer"
                      >
                        <Play className="w-3 h-3 text-blue-600 shrink-0 fill-current" />
                        <span className="font-mono font-semibold text-blue-600 dark:text-sky-400 shrink-0">
                          {formatDuration(m.timeSec)}
                        </span>
                        <span className="truncate text-slate-700 dark:text-slate-200">{m.snippet}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Targeted Transcription + Rule/AI Actions */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center gap-2">
              {config.features.aiModeEnabled && (
                <>
                  <button
                    type="button"
                    disabled={Boolean(busyMessage)}
                    onClick={() => void handleTranscribe()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] rounded-lg bg-slate-900 dark:bg-sky-500 text-white dark:text-slate-950 text-xs font-semibold cursor-pointer disabled:opacity-50"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    {partialMode === 'full' ? 'Transcribe Audio' : 'Transcribe Selected Part'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowPartialPanel((v) => !v)}
                    className={`px-2.5 py-1.5 min-h-[36px] rounded-lg text-xs font-medium border cursor-pointer ${
                      showPartialPanel || partialMode !== 'full'
                        ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300'
                        : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                    }`}
                  >
                    Choose Part / Flag Range
                  </button>
                </>
              )}

              <button
                type="button"
                disabled={Boolean(busyMessage)}
                onClick={() => void handleAnalyzeOfflineSpeech()}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 min-h-[36px] rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium cursor-pointer"
              >
                <Activity className="w-3.5 h-3.5 text-emerald-600" />
                Analyze Speech (Offline)
              </button>

              <button
                type="button"
                onClick={() => {
                  setTranscriptDraft(recording.transcriptText);
                  setEditingTranscript((v) => !v);
                }}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 min-h-[36px] rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium cursor-pointer"
              >
                <Edit3 className="w-3.5 h-3.5" />
                {editingTranscript ? 'Cancel' : 'Edit Text'}
              </button>

              <button
                type="button"
                onClick={() => transcriptImportRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 min-h-[36px] rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                Import .srt/.txt
              </button>
              <input
                ref={transcriptImportRef}
                type="file"
                accept=".txt,.srt,.vtt,text/plain,text/vtt"
                onChange={(e) => void handleImportTranscriptFile(e)}
                className="hidden"
              />
            </div>

            {/* Targeted Partial Transcription Controls */}
            {config.features.aiModeEnabled && showPartialPanel && (
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 space-y-2.5 text-xs">
                <div className="font-semibold text-slate-800 dark:text-slate-100">
                  Choose which part of the recording to transcribe (saves free API quota on marathon recordings):
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      { id: 'full', label: 'Full Recording' },
                      { id: 'range', label: 'Custom Start → End' },
                      { id: 'around-flag', label: 'Around 1 Moment Flag' },
                      { id: 'flag-to-flag', label: 'Between Two Flags' },
                      { id: 'all-flags', label: `All Flags (${recording.bookmarks.length})` },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setPartialMode(opt.id)}
                      className={`px-2.5 py-1 rounded-lg font-medium cursor-pointer ${
                        partialMode === opt.id
                          ? 'bg-blue-600 text-white'
                          : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                {partialMode === 'range' && (
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="flex items-center gap-1">
                      From:
                      <input
                        type="text"
                        value={rangeStartStr}
                        onChange={(e) => setRangeStartStr(e.target.value)}
                        className="w-20 px-2 py-1 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-mono"
                      />
                    </label>
                    <label className="flex items-center gap-1">
                      To:
                      <input
                        type="text"
                        value={rangeEndStr}
                        onChange={(e) => setRangeEndStr(e.target.value)}
                        className="w-20 px-2 py-1 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-mono"
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() => setRangeStartStr(formatDuration(currentTime))}
                      className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 cursor-pointer"
                    >
                      Start = Now
                    </button>
                    <button
                      type="button"
                      onClick={() => setRangeEndStr(formatDuration(currentTime))}
                      className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 cursor-pointer"
                    >
                      End = Now
                    </button>
                  </div>
                )}

                {(partialMode === 'around-flag' || partialMode === 'flag-to-flag') && (
                  <div className="flex flex-wrap items-center gap-2">
                    {recording.bookmarks.length === 0 ? (
                      <span className="text-amber-600 dark:text-amber-400">
                        Add at least 1 Moment Flag below first to transcribe by flag position.
                      </span>
                    ) : (
                      <>
                        <select
                          value={selectedFlagId}
                          onChange={(e) => setSelectedFlagId(e.target.value)}
                          className="px-2 py-1 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700"
                        >
                          {recording.bookmarks.map((b) => (
                            <option key={b.id} value={b.id}>
                              [{formatDuration(b.timeSec)}] {b.note}
                            </option>
                          ))}
                        </select>
                        {partialMode === 'flag-to-flag' && (
                          <select
                            value={selectedEndFlagId}
                            onChange={(e) => setSelectedEndFlagId(e.target.value)}
                            className="px-2 py-1 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700"
                          >
                            {recording.bookmarks.map((b) => (
                              <option key={b.id} value={b.id}>
                                → [{formatDuration(b.timeSec)}] {b.note}
                              </option>
                            ))}
                          </select>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
            )}

            {config.features.aiButtonsEnabled && (
              <div className="flex flex-wrap items-center gap-1.5">
                {enabledPrompts.map((prompt) => (
                  <button
                    key={prompt.id}
                    type="button"
                    disabled={Boolean(busyMessage)}
                    onClick={() => void handleRunAiPrompt(prompt)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 min-h-[34px] rounded-lg bg-slate-100 dark:bg-slate-800 text-xs font-medium hover:bg-slate-200 dark:hover:bg-slate-700 cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-blue-600 dark:text-sky-400" />
                    {prompt.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          {editingTranscript && (
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 space-y-2">
              <textarea
                rows={4}
                value={transcriptDraft}
                onChange={(e) => setTranscriptDraft(e.target.value)}
                placeholder="Type or paste spoken text here…"
                className="w-full px-3 py-2 text-sm rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingTranscript(false)}
                  className="px-3 py-1 text-xs rounded-lg border border-slate-200 dark:border-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleSaveTranscriptEdit}
                  className="px-3 py-1 text-xs font-semibold rounded-lg bg-blue-600 text-white cursor-pointer"
                >
                  Save Transcript
                </button>
              </div>
            </div>
          )}

          {/* Moment Flags (Editable Time & Text + Chapter Export) */}
          {config.features.momentFlags && (
            <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                  <Flag className="w-3.5 h-3.5 text-blue-600 dark:text-sky-400" />
                  Moment Flags ({recording.bookmarks.length})
                </h4>
                <div className="flex items-center gap-2 text-[11px]">
                  <button
                    type="button"
                    onClick={() => void copyText('chapters', formatChapterList(recording))}
                    className="text-slate-500 hover:text-blue-600 cursor-pointer"
                  >
                    {copiedId === 'chapters' ? 'Copied Chapters' : 'Copy Chapters'}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      triggerFileDownload(
                        new Blob([formatSessionReport(recording)], { type: 'text/plain' }),
                        `${recording.title.replace(/[^a-zA-Z0-9_-]+/g, '_')}_Report.txt`
                      )
                    }
                    className="text-slate-500 hover:text-blue-600 cursor-pointer"
                  >
                    Export Report
                  </button>
                </div>
              </div>

              <div className="flex gap-2">
                <input
                  type="text"
                  value={newFlagNote}
                  onChange={(e) => setNewFlagNote(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleAddBookmark();
                  }}
                  placeholder={`Flag ${formatDuration(currentTime)} with a note…`}
                  className="flex-1 min-h-[36px] px-3 py-1.5 text-xs rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800"
                />
                <button
                  type="button"
                  onClick={handleAddBookmark}
                  className="px-3 py-1.5 min-h-[36px] rounded-lg bg-slate-100 dark:bg-slate-800 text-xs font-medium cursor-pointer"
                >
                  Add Flag
                </button>
              </div>

              {recording.bookmarks.length > 0 && (
                <div className="space-y-1">
                  {recording.bookmarks.map((bm) =>
                    editingBookmarkId === bm.id ? (
                      <div key={bm.id} className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-blue-300 space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            type="text"
                            value={editBookmarkNote}
                            onChange={(e) => setEditBookmarkNote(e.target.value)}
                            className="flex-1 min-w-[140px] min-h-[32px] px-2 text-xs rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                            autoFocus
                          />
                          <input
                            type="text"
                            value={editBookmarkTime}
                            onChange={(e) => {
                              setEditBookmarkTime(e.target.value);
                              setBookmarkEditError(null);
                            }}
                            className="w-20 min-h-[32px] px-2 text-xs font-mono rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                          />
                          <button
                            type="button"
                            onClick={() => setEditBookmarkTime(formatDuration(currentTime))}
                            className="px-2 py-1 text-[11px] rounded border border-slate-200 dark:border-slate-700 cursor-pointer"
                          >
                            Now
                          </button>
                        </div>
                        {bookmarkEditError && <p className="text-[11px] text-red-600">{bookmarkEditError}</p>}
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setEditingBookmarkId(null)}
                            className="px-2.5 py-1 text-xs rounded border border-slate-200 cursor-pointer"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            onClick={() => handleSaveBookmarkEdit(bm.id)}
                            className="px-3 py-1 text-xs font-semibold rounded bg-blue-600 text-white cursor-pointer"
                          >
                            Save Flag
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div key={bm.id} className="flex items-center justify-between gap-2 px-2.5 py-1 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800/60">
                        <button
                          type="button"
                          onClick={() => seekTo(bm.timeSec, true)}
                          className="flex-1 min-w-0 text-left flex items-center justify-between gap-2 cursor-pointer"
                        >
                          <span className="text-xs text-slate-700 dark:text-slate-200 truncate">{bm.note}</span>
                          <span className="text-xs font-mono tabular-nums text-blue-600 dark:text-sky-400 shrink-0">
                            {formatDuration(bm.timeSec)}
                          </span>
                        </button>
                        <div className="flex items-center gap-0.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => startEditBookmark(bm)}
                            aria-label={`Edit flag ${bm.note}`}
                            className="p-1 text-slate-400 hover:text-blue-600 cursor-pointer"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteBookmark(bm.id)}
                            aria-label={`Delete flag ${bm.note}`}
                            className="p-1 text-slate-400 hover:text-red-600 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    )
                  )}
                </div>
              )}
            </div>
          )}

          {/* Notes Output */}
          {recording.aiResults.length > 0 && (
            <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
              {recording.aiResults.map((res) => (
                <div key={res.promptId} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-900 dark:text-white">
                      {res.label} <span className="font-normal text-slate-400">· {res.providerUsed}</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => void copyText(res.promptId, res.output)}
                      className="inline-flex items-center gap-1 text-slate-500 hover:text-slate-900 cursor-pointer"
                    >
                      {copiedId === res.promptId ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                      {copiedId === res.promptId ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                  <div className="text-xs sm:text-sm text-slate-700 dark:text-slate-300 whitespace-pre-wrap bg-slate-50 dark:bg-slate-950/60 border border-slate-200/70 dark:border-slate-800 rounded-xl p-3">
                    {res.output}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Transcript List */}
          <div className="pt-3 border-t border-slate-100 dark:border-slate-800">
            <div className="flex items-center justify-between gap-2 mb-2 text-xs">
              <span className="font-semibold text-slate-700 dark:text-slate-300">
                Transcript {recording.transcriptProvider ? `· ${recording.transcriptProvider}` : ''}
              </span>
              {recording.transcriptText && (
                <div className="flex items-center gap-2">
                  <button type="button" onClick={() => void copyText('tr', recording.transcriptText)} className="text-slate-500 hover:text-slate-900 cursor-pointer">
                    {copiedId === 'tr' ? 'Copied' : 'Copy'}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      triggerFileDownload(
                        new Blob([generateSrt(recording.transcriptSegments, recording.transcriptText, duration)], { type: 'text/plain' }),
                        `${recording.title.replace(/[^a-zA-Z0-9_-]+/g, '_')}.srt`
                      )
                    }
                    className="text-slate-500 hover:text-slate-900 cursor-pointer"
                  >
                    SRT
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      triggerFileDownload(
                        new Blob([generateVtt(recording.transcriptSegments, recording.transcriptText, duration)], { type: 'text/vtt' }),
                        `${recording.title.replace(/[^a-zA-Z0-9_-]+/g, '_')}.vtt`
                      )
                    }
                    className="text-slate-500 hover:text-slate-900 cursor-pointer"
                  >
                    VTT
                  </button>
                </div>
              )}
            </div>

            {recording.transcriptSegments.length > 0 ? (
              <div className="space-y-1 max-h-56 overflow-y-auto pr-1">
                {recording.transcriptSegments.map((seg, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => seekTo(seg.startSec, true)}
                    className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800/60 cursor-pointer"
                  >
                    <div className="text-[11px] font-mono text-blue-600 dark:text-sky-400">
                      {formatDuration(seg.startSec)} {seg.speaker ? `· ${seg.speaker}` : ''}
                    </div>
                    <p className="text-xs sm:text-sm text-slate-700 dark:text-slate-200">{seg.text}</p>
                  </button>
                ))}
              </div>
            ) : recording.transcriptText ? (
              <p className="text-xs sm:text-sm text-slate-700 dark:text-slate-200 bg-slate-50 dark:bg-slate-950/60 rounded-xl p-3">
                {recording.transcriptText}
              </p>
            ) : (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                No transcript yet. Use <strong>Edit Text</strong>, <strong>Analyze Speech (Offline)</strong>, or enable Hybrid mode in Settings to transcribe full or flagged parts.
              </p>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: Trim & Clip Export */}
      {activeSubTab === 'trim' && config.features.audioTrimmer && (
        <div className="mt-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-xs font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                <Scissors className="w-3.5 h-3.5 text-blue-600" />
                Waveform Trimmer &amp; Highlight Clip Export
              </h4>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Trim edges non-destructively or export only the selected Start → End highlight clip.
              </p>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => void handleAutoTrimSilence()}
                className="px-2.5 py-1.5 text-xs font-medium rounded-lg bg-blue-600 text-white cursor-pointer"
              >
                Auto-Trim Silence
              </button>
              <button
                type="button"
                onClick={() =>
                  void handleExportFormat('mp3', false, {
                    startSec: recording.trimStartSec,
                    endSec: recording.trimEndSec || duration,
                    tag: 'clip',
                  })
                }
                className="px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 cursor-pointer"
              >
                Export Selected Clip (MP3)
              </button>
              <button
                type="button"
                onClick={() => onUpdate({ ...recording, trimStartSec: 0, trimEndSec: duration })}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                Reset
              </button>
            </div>
          </div>

          <canvas
            ref={canvasRef}
            width={520}
            height={84}
            className="w-full h-[84px] rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800"
          />

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div>
              <div className="flex justify-between mb-1">
                <span>Start Point</span>
                <span className="font-mono">{formatDuration(recording.trimStartSec)}</span>
              </div>
              <input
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
              <div className="flex justify-between mb-1">
                <span>End Point</span>
                <span className="font-mono">{formatDuration(recording.trimEndSec || duration)}</span>
              </div>
              <input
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

      {/* TAB 3: Post-Recording 8-Channel Stem Mixer */}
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
