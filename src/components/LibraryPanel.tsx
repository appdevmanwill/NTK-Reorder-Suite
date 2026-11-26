import React, { useMemo, useRef, useState } from 'react';
import {
  Archive,
  ChevronRight,
  FolderOpen,
  HardDrive,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import type { PublicAppConfig, RecordingItem } from '../types';
import { formatDuration, formatFileSize } from '../audio/audioMath';
import { getAudioExtensionFromMime } from '../audio/audioTools';
import type { AutoSaveLocationDisplay } from '../utils/liveAutoSave';

interface LibraryPanelProps {
  recordings: RecordingItem[];
  selectedId: string | null;
  config: PublicAppConfig;
  activeProfile: string;
  onSelect: (id: string) => void;
  onRestore: (id: string) => void;
  onPermanentDelete: (id: string) => void;
  onEmptyTrash: () => void;
  onExportZip: () => void;
  onLoadSample: () => void;
  onImportAudio: (files: File[]) => Promise<{ imported: RecordingItem[]; rejected: Array<{ name: string; reason: string }> }>;
  onRestoreZip: (file: File) => Promise<{ restored: number; skippedDuplicates: number; rejected: string[] }>;
  isExportingZip: boolean;
  autoSaveInfo?: AutoSaveLocationDisplay | null;
  onOpenAutoSaveFolder?: () => void;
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
  autoSaveInfo,
  onOpenAutoSaveFolder,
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

  const visible = useMemo(() => {
    const source = showTrash ? trashList : activeList;
    const q = search.trim().toLowerCase();
    return source.filter((item) => {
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
    });
  }, [showTrash, trashList, activeList, folderFilter, search, config.features.optionalProfiles, activeProfile]);

  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
            {showTrash ? 'Recently Deleted (7-Day Safety Bin)' : 'Shared Office Recordings'}
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
            {showTrash
              ? `${trashList.length} item${trashList.length === 1 ? '' : 's'} recoverable`
              : `${activeList.length} saved on this device${
                  config.policies.retentionDays > 0
                    ? ` · Auto-clears after ${config.policies.retentionDays}d`
                    : ' · Kept until cleared'
                }`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!showTrash && (
            <>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                Import Audio / .zip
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
              className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer disabled:opacity-50"
            >
              <Archive className="w-3.5 h-3.5" aria-hidden="true" />
              {isExportingZip ? 'Zipping…' : 'Backup (.zip)'}
            </button>
          )}
          {!showTrash && autoSaveInfo?.canOpenFolder && onOpenAutoSaveFolder && (
            <button
              type="button"
              onClick={onOpenAutoSaveFolder}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer"
            >
              <FolderOpen className="w-3.5 h-3.5" aria-hidden="true" />
              Save Folder
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setShowTrash((v) => !v);
              setConfirmEmptyTrash(false);
            }}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] rounded-lg text-xs font-medium whitespace-nowrap cursor-pointer transition-colors ${
              showTrash
                ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700'
            }`}
          >
            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
            {showTrash ? 'Back to Library' : `Trash (${trashList.length})`}
          </button>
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

      {/* Search & Folder Filters */}
      <div className="mt-4 space-y-3">
        <div className="relative">
          <Search
            className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by title, worker name, bookmark, or spoken words…"
            aria-label="Search recordings"
            className="w-full min-h-[40px] pl-9 pr-3 py-2 text-sm rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600"
          />
        </div>

        {!showTrash && (
          <div className="flex items-center gap-1 overflow-x-auto pb-1" role="group" aria-label="Folder filter">
            {FOLDER_FILTERS.map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setFolderFilter(f)}
                className={`px-3 py-1.5 min-h-[34px] text-xs font-medium rounded-lg whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  folderFilter === f
                    ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                    : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {f}
              </button>
            ))}
          </div>
        )}

        {showTrash && trashList.length > 0 && (
          <div className="flex flex-wrap items-center justify-end gap-2">
            {confirmEmptyTrash ? (
              <>
                <span className="text-xs text-red-600 dark:text-red-400">
                  Permanently delete {trashList.length} item(s)?
                </span>
                <button
                  type="button"
                  onClick={() => {
                    onEmptyTrash();
                    setConfirmEmptyTrash(false);
                  }}
                  className="px-2.5 py-1 text-xs font-semibold rounded-md bg-red-600 text-white hover:bg-red-700 cursor-pointer"
                >
                  Confirm Permanent Delete
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmEmptyTrash(false)}
                  className="px-2.5 py-1 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 cursor-pointer"
                >
                  Cancel
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmEmptyTrash(true)}
                className="text-xs font-medium text-red-600 dark:text-red-400 hover:underline cursor-pointer"
              >
                Empty Trash Permanently
              </button>
            )}
          </div>
        )}
      </div>

      {/* Recordings List */}
      <div className="mt-4 divide-y divide-slate-100 dark:divide-slate-800">
        {visible.length === 0 ? (
          <div className="py-10 text-center">
            <FolderOpen className="w-8 h-8 text-slate-300 dark:text-slate-700 mx-auto mb-2.5" aria-hidden="true" />
            <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
              {showTrash ? 'Trash is empty' : 'No recordings on this device yet'}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              {showTrash
                ? 'Deleted items stay here for 7 days before automatic removal.'
                : 'Record with your microphone, import a local audio file, or load a sample clip to test the 8-Channel Mixer.'}
            </p>
            {!showTrash && activeList.length === 0 && (
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={onLoadSample}
                  className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[36px] rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-semibold hover:bg-slate-800 dark:hover:bg-white cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                  Load Sample Recording
                </button>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[36px] rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                  Import Audio File
                </button>
              </div>
            )}
          </div>
        ) : (
          visible.map((rec) => {
            const isSelected = selectedId === rec.id;
            return (
              <div
                key={rec.id}
                className={`py-3 flex items-center justify-between gap-3 transition-colors ${
                  isSelected && !showTrash
                    ? 'bg-blue-50/70 dark:bg-blue-950/30 -mx-3 px-3 rounded-xl'
                    : ''
                }`}
              >
                <button
                  type="button"
                  onClick={() => !showTrash && onSelect(rec.id)}
                  className="flex-1 min-w-0 text-left py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 rounded-lg cursor-pointer"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                      {rec.title}
                    </span>
                    <span className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300 shrink-0">
                      {formatDuration(rec.durationSec)}
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400">
                    <span>{rec.folder}</span>
                    {rec.workerTag && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{rec.workerTag}</span>
                      </>
                    )}
                    <span aria-hidden="true">·</span>
                    <span>{formatRelativeTime(rec.createdAt)}</span>
                    <span aria-hidden="true">·</span>
                    <span className="uppercase font-mono">{getAudioExtensionFromMime(rec.mimeType)}</span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">{formatFileSize(rec.sizeBytes)}</span>
                    {rec.transcriptText && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-blue-600 dark:text-blue-400 font-medium">Transcript ready</span>
                      </>
                    )}
                  </div>
                </button>

                {showTrash ? (
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => onRestore(rec.id)}
                      aria-label={`Restore ${rec.title}`}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 min-h-[36px] rounded-lg bg-slate-100 dark:bg-slate-800 text-xs font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                      Restore
                    </button>
                    <button
                      type="button"
                      onClick={() => onPermanentDelete(rec.id)}
                      aria-label={`Permanently delete ${rec.title}`}
                      className="px-2.5 py-1.5 min-h-[36px] rounded-lg text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer"
                    >
                      Delete
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => onSelect(rec.id)}
                    aria-label={`Open ${rec.title}`}
                    className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0 cursor-pointer"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                )}
              </div>
            );
          })
        )}
      </div>

      {autoSaveInfo && (
        <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
          <HardDrive className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">
            Auto-saved to: <span className="font-mono">{autoSaveInfo.recordingsPath}</span>
          </span>
        </div>
      )}
    </div>
  );
};
