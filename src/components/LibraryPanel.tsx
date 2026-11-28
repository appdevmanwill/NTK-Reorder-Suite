import React, { useMemo, useRef, useState } from 'react';
import {
  Archive,
  ChevronRight,
  EyeOff,
  FolderOpen,
  HardDrive,
  Play,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import type { PublicAppConfig, RecordingItem } from '../types';
import { formatDuration, formatFileSize } from '../audio/audioMath';
import { getAudioExtensionFromMime } from '../audio/audioTools';
import { searchSpokenWordsInRecording } from '../utils/wordSearch';

interface LibraryPanelProps {
  recordings: RecordingItem[];
  selectedId: string | null;
  config: PublicAppConfig;
  activeProfile: string;
  onSelect: (id: string, jumpToSec?: number) => void;
  onRestore: (id: string) => void;
  onPermanentDelete: (id: string) => void;
  onEmptyTrash: () => void;
  onExportZip: () => void;
  onLoadSample: () => void;
  onImportAudio: (files: File[]) => Promise<{ imported: RecordingItem[]; rejected: Array<{ name: string; reason: string }> }>;
  onRestoreZip: (file: File) => Promise<{ restored: number; skippedDuplicates: number; rejected: string[] }>;
  isExportingZip: boolean;
  onHidePanel?: () => void;
}

const FOLDER_FILTERS: Array<'All' | RecordingItem['folder']> = [
  'All',
  'Meetings',
  'Interviews',
  'Voice Notes',
  'General',
];

function formatRelativeTime(ts: number): string {
  const diffMin = Math.max(0, Math.floor((Date.now() - ts) / 60000));
  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return new Date(ts).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export const LibraryPanel: React.FC<LibraryPanelProps> = ({
  recordings,
  selectedId,
  config,
  activeProfile,
  onSelect,
  onRestore,
  onPermanentDelete,
  onEmptyTrash,
  onExportZip,
  onLoadSample,
  onImportAudio,
  onRestoreZip,
  isExportingZip,
  onHidePanel,
}) => {
  const [search, setSearch] = useState('');
  const [folderFilter, setFolderFilter] = useState<'All' | RecordingItem['folder']>('All');
  const [showTrash, setShowTrash] = useState(false);
  const [confirmEmptyTrash, setConfirmEmptyTrash] = useState(false);
  const [importFeedback, setImportFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleFilePicked = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = Array.from(e.target.files || []);
    e.target.value = '';
    if (fileList.length === 0) return;
    setImportFeedback(null);

    const zipFiles = fileList.filter((f) => f.name.toLowerCase().endsWith('.zip'));
    const audioFiles = fileList.filter((f) => !f.name.toLowerCase().endsWith('.zip'));

    const messages: string[] = [];
    const errors: string[] = [];

    for (const zipFile of zipFiles) {
      const res = await onRestoreZip(zipFile);
      messages.push(`Restored ${res.restored} recording(s), ${res.skippedDuplicates} duplicate(s) skipped.`);
      if (res.rejected.length > 0) errors.push(res.rejected.join(', '));
    }

    if (audioFiles.length > 0) {
      const res = await onImportAudio(audioFiles);
      if (res.imported.length > 0) {
        messages.push(`Imported ${res.imported.length} audio file(s).`);
      }
      if (res.rejected.length > 0) {
        errors.push(res.rejected.map((r) => `${r.name}: ${r.reason}`).join('; '));
      }
    }

    if (errors.length > 0 && messages.length === 0) {
      setImportFeedback({ type: 'err', text: errors.join(' · ') });
    } else if (messages.length > 0) {
      setImportFeedback({
        type: errors.length > 0 ? 'err' : 'ok',
        text: [messages.join(' '), errors.join(' ')].filter(Boolean).join(' · '),
      });
    }
  };

  const activeList = useMemo(() => recordings.filter((r) => !r.deletedAt), [recordings]);
  const trashList = useMemo(() => recordings.filter((r) => Boolean(r.deletedAt)), [recordings]);

  const visibleWithMatches = useMemo(() => {
    const source = showTrash ? trashList : activeList;
    const q = search.trim().toLowerCase();
    return source
      .filter((item) => {
        if (!showTrash && folderFilter !== 'All' && item.folder !== folderFilter) return false;
        if (
          !showTrash &&
          config.features.optionalProfiles &&
          activeProfile !== 'All' &&
          item.profileName !== activeProfile &&
          item.workerTag !== activeProfile
        ) {
          return false;
        }
        if (!q) return true;
        return (
          item.title.toLowerCase().includes(q) ||
          item.workerTag.toLowerCase().includes(q) ||
          item.transcriptText.toLowerCase().includes(q) ||
          item.bookmarks.some((b) => b.note.toLowerCase().includes(q))
        );
      })
      .map((item) => ({
        item,
        spokenMatches: q ? searchSpokenWordsInRecording(item, q, 4) : [],
      }));
  }, [showTrash, trashList, activeList, folderFilter, search, config.features.optionalProfiles, activeProfile]);

  return (
    <div className="studio-card border border-slate-200/90 dark:border-slate-800 rounded-2xl p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div>
          <h2 className="text-base sm:text-lg font-bold tracking-tight text-slate-900 dark:text-white">
            {showTrash ? 'Trash Bin' : 'Shared Office Recordings'}
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
            {showTrash
              ? `${trashList.length} trashed item${trashList.length === 1 ? '' : 's'}`
              : `${activeList.length} recording${activeList.length === 1 ? '' : 's'} saved`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {!showTrash && (
            <>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 min-h-[32px] rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                Import
              </button>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept="audio/*,.wav,.mp3,.webm,.m4a,.mp4,.ogg,.flac,.aac,.zip"
                onChange={(e) => void handleFilePicked(e)}
                className="hidden"
              />
            </>
          )}
          {!showTrash && activeList.length > 0 && (
            <button
              type="button"
              disabled={isExportingZip}
              onClick={onExportZip}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 min-h-[32px] rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
            >
              <Archive className="w-3.5 h-3.5" />
              {isExportingZip ? 'Zipping…' : 'Backup .zip'}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setShowTrash((v) => !v);
              setConfirmEmptyTrash(false);
            }}
            className={`inline-flex items-center gap-1 px-2.5 py-1.5 min-h-[32px] rounded-lg text-xs font-medium cursor-pointer transition-colors ${
              showTrash
                ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700'
            }`}
          >
            <Trash2 className="w-3.5 h-3.5" />
            {showTrash ? 'Recordings' : `Trash (${trashList.length})`}
          </button>
          {onHidePanel && (
            <button
              type="button"
              onClick={onHidePanel}
              title="Hide Shared Office Recordings"
              aria-label="Hide Shared Office Recordings"
              className="p-1.5 min-h-[32px] min-w-[32px] flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-slate-800 dark:hover:text-slate-100 cursor-pointer"
            >
              <EyeOff className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {importFeedback && (
        <div
          role={importFeedback.type === 'err' ? 'alert' : 'status'}
          className={`mt-3 rounded-lg px-3 py-2 text-xs border ${
            importFeedback.type === 'ok'
              ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900 text-emerald-800 dark:text-emerald-200'
              : 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900 text-red-700 dark:text-red-300'
          }`}
        >
          {importFeedback.text}
        </div>
      )}

      {/* Search (including Spoken-Word Timestamp Search) & Folder Filters */}
      <div className="mt-3.5 space-y-2.5">
        <div className="relative">
          <Search
            className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search title, spoken words, or flags to jump right there…"
            aria-label="Search recordings and spoken words"
            className="w-full min-h-[38px] pl-9 pr-3 py-1.5 text-sm rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600"
          />
        </div>

        {!showTrash && (
          <div className="flex items-center gap-1 overflow-x-auto no-scrollbar pb-0.5" role="group" aria-label="Folder filter">
            {FOLDER_FILTERS.map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setFolderFilter(f)}
                className={`px-2.5 py-1 min-h-[28px] text-xs font-medium rounded-lg whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  folderFilter === f
                    ? 'bg-slate-900 dark:bg-sky-500 text-white dark:text-slate-950'
                    : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {f}
              </button>
            ))}
          </div>
        )}

        {showTrash && trashList.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-red-50/70 dark:bg-red-950/30 border border-red-200 dark:border-red-900/60">
            <span className="text-xs text-red-700 dark:text-red-300">
              Permanently remove all trashed recordings
            </span>
            {confirmEmptyTrash ? (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    onEmptyTrash();
                    setConfirmEmptyTrash(false);
                  }}
                  className="px-2.5 py-1 text-xs font-semibold rounded-md bg-red-600 text-white hover:bg-red-700 cursor-pointer"
                >
                  Confirm Empty Trash
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmEmptyTrash(false)}
                  className="px-2 py-1 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmEmptyTrash(true)}
                className="px-3 py-1 rounded-lg bg-red-600 text-white text-xs font-semibold hover:bg-red-700 cursor-pointer"
              >
                Empty Trash
              </button>
            )}
          </div>
        )}
      </div>

      {/* Recordings List */}
      <div className="mt-3 divide-y divide-slate-100 dark:divide-slate-800">
        {visibleWithMatches.length === 0 ? (
          <div className="py-8 text-center">
            <FolderOpen className="w-8 h-8 text-slate-300 dark:text-slate-700 mx-auto mb-2" />
            <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
              {showTrash ? 'Trash is empty' : 'No recordings saved yet'}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              {showTrash
                ? 'Deleted items appear here until emptied.'
                : 'Start recording straight to disk, import an audio file, or load a sample.'}
            </p>
            {!showTrash && activeList.length === 0 && (
              <div className="mt-3.5 flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={onLoadSample}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[34px] rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-semibold cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  Load Sample
                </button>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[34px] rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  Import Audio
                </button>
              </div>
            )}
          </div>
        ) : (
          visibleWithMatches.map(({ item: rec, spokenMatches }) => {
            const isSelected = selectedId === rec.id;
            return (
              <div
                key={rec.id}
                className={`py-2.5 transition-colors ${
                  isSelected && !showTrash
                    ? 'bg-blue-50/80 dark:bg-blue-950/35 -mx-3 px-3 rounded-xl'
                    : ''
                }`}
              >
                <div className="flex items-center justify-between gap-2.5">
                  <button
                    type="button"
                    onClick={() => !showTrash && onSelect(rec.id)}
                    className="flex-1 min-w-0 text-left py-0.5 cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {rec.title}
                      </span>
                      <span className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300 shrink-0">
                        {formatDuration(rec.durationSec)}
                      </span>
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                      <span>{rec.folder}</span>
                      {rec.workerTag && (
                        <>
                          <span>·</span>
                          <span>{rec.workerTag}</span>
                        </>
                      )}
                      <span>·</span>
                      <span>{formatRelativeTime(rec.createdAt)}</span>
                      <span>·</span>
                      <span className="uppercase font-mono">{getAudioExtensionFromMime(rec.mimeType)}</span>
                      <span>·</span>
                      <span className="tabular-nums">{formatFileSize(rec.sizeBytes)}</span>
                      {rec.storageMode === 'disk' && (
                        <>
                          <span>·</span>
                          <span className="inline-flex items-center gap-0.5 text-emerald-600 dark:text-emerald-400 font-medium">
                            <HardDrive className="w-3 h-3" />
                            Disk
                          </span>
                        </>
                      )}
                      {showTrash && rec.pendingDiskDelete && (
                        <>
                          <span>·</span>
                          <span className="text-red-600 dark:text-red-400 font-medium">Removes PC file</span>
                        </>
                      )}
                    </div>
                  </button>

                  {showTrash ? (
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => onRestore(rec.id)}
                        className="inline-flex items-center gap-1 px-2 py-1 min-h-[30px] rounded-lg bg-slate-100 dark:bg-slate-800 text-xs font-medium cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" />
                        Restore
                      </button>
                      <button
                        type="button"
                        onClick={() => onPermanentDelete(rec.id)}
                        className="px-2 py-1 min-h-[30px] rounded-lg text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer"
                      >
                        Delete
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onSelect(rec.id)}
                      aria-label={`Open ${rec.title}`}
                      className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  )}
                </div>

                {/* Clickable Spoken-Word Jump Matches */}
                {!showTrash && spokenMatches.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {spokenMatches.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => onSelect(rec.id, m.timeSec)}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-blue-100/80 dark:bg-blue-950/70 text-blue-800 dark:text-blue-200 text-[11px] hover:bg-blue-200 dark:hover:bg-blue-900 transition-colors cursor-pointer"
                      >
                        <Play className="w-2.5 h-2.5 fill-current shrink-0" />
                        <span className="font-mono font-semibold">{formatDuration(m.timeSec)}</span>
                        <span className="truncate max-w-[180px]">{m.snippet}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
