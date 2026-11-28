import type { Bookmark, RecordingItem } from '../types';
import type { WavHeaderInfo } from '../audio/streamingDiskEncoder';
import {
  appendCrashChunk,
  clearCrashDraft,
  getCrashDraft,
  saveRecording,
  updateCrashDraftMetadata,
  type CrashDraft,
} from '../storage/recordingDB';
import {
  base64ToUint8Array,
  getDesktopBridge,
  getNtkNativeFilesPlugin,
  isCapacitorNative,
  isElectronDesktop,
  uint8ToBase64,
  type DiskRecoverySummary,
} from './nativeBridge';

export interface AutoSaveLocationDisplay {
  mode: 'desktop' | 'android' | 'browser';
  recordingsPath: string;
  livePath: string;
  description: string;
  canOpenFolder: boolean;
  canChangeFolder: boolean;
  isPortableData: boolean;
}

export interface LiveMetaSnapshot {
  title: string;
  workerTag: string;
  folder: RecordingItem['folder'];
  durationSec: number;
  bookmarks: Bookmark[];
}

export async function getAutoSaveLocationInfo(): Promise<AutoSaveLocationDisplay> {
  const desktop = getDesktopBridge();
  if (desktop?.getAutoSaveInfo) {
    try {
      const info = await desktop.getAutoSaveInfo();
      return {
        mode: 'desktop',
        recordingsPath: info.recordingsDir,
        livePath: info.liveDir,
        description: info.isPortableData
          ? 'Portable NTK-Data folder next to the app'
          : 'Documents → NTK Reorder Suite folder',
        canOpenFolder: true,
        canChangeFolder: Boolean(info.canChangeFolder),
        isPortableData: Boolean(info.isPortableData),
      };
    } catch {
      // Fall through
    }
  }

  const nativeFiles = isCapacitorNative() ? getNtkNativeFilesPlugin() : null;
  if (nativeFiles?.getAutoSaveInfo) {
    try {
      const info = await nativeFiles.getAutoSaveInfo();
      return {
        mode: 'android',
        recordingsPath: info.recordingsDir,
        livePath: info.liveDir,
        description: 'Android Downloads → NTK Reorder Suite → Recordings (plus live flash backup)',
        canOpenFolder: false,
        canChangeFolder: false,
        isPortableData: false,
      };
    } catch {
      // Fall through
    }
  }

  return {
    mode: isElectronDesktop() ? 'desktop' : isCapacitorNative() ? 'android' : 'browser',
    recordingsPath: 'Browser Local Storage (IndexedDB on this device)',
    livePath: 'Browser Local Storage (IndexedDB Crash Drafts)',
    description: 'Saved locally inside this browser; use Download or Backup (.zip) to copy files to a folder.',
    canOpenFolder: false,
    canChangeFolder: false,
    isPortableData: false,
  };
}

export async function openAutoSaveFolder(target: 'recordings' | 'live' | 'base' = 'recordings'): Promise<boolean> {
  const desktop = getDesktopBridge();
  if (!desktop?.openAutoSaveFolder) return false;
  const res = await desktop.openAutoSaveFolder(target);
  return Boolean(res?.ok);
}

export async function chooseAutoSaveFolder(): Promise<AutoSaveLocationDisplay | null> {
  const desktop = getDesktopBridge();
  if (!desktop?.chooseAutoSaveFolder) return null;
  const res = await desktop.chooseAutoSaveFolder();
  if (!res || res.canceled) return null;
  return getAutoSaveLocationInfo();
}

/**
 * Direct-to-disk streaming controller.
 * On Desktop and Android, audio chunks stream straight to disk (keeping RAM flat across 6–12+ hours)
 * without duplicating gigabytes into IndexedDB crash_chunks. On pure Browser web apps, IndexedDB
 * provides the crash-safe chunk fallback.
 */
export class LiveAutoSaveController {
  public readonly draftId: string;
  private mimeType: string;
  private startedAt: number;
  private seq = 0;
  private sizeBytes = 0;
  private queue: Promise<void> = Promise.resolve();
  private diskBacked = false;
  private diskStarted = false;
  private latestMeta: LiveMetaSnapshot;

  constructor(opts: {
    draftId?: string;
    title: string;
    workerTag: string;
    folder: RecordingItem['folder'];
    mimeType: string;
    startedAt: number;
    bookmarks?: Bookmark[];
  }) {
    this.draftId = opts.draftId || `draft_${opts.startedAt}_${Math.random().toString(36).slice(2, 6)}`;
    this.mimeType = opts.mimeType || 'audio/webm';
    this.startedAt = opts.startedAt;
    this.latestMeta = {
      title: opts.title,
      workerTag: opts.workerTag,
      folder: opts.folder,
      durationSec: 0,
      bookmarks: opts.bookmarks ? [...opts.bookmarks] : [],
    };
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  public start(headerBytes?: Uint8Array): Promise<{ diskBacked: boolean }> {
    return this.enqueue(async () => {
      const desktop = getDesktopBridge();
      if (desktop?.liveStart) {
        try {
          const res = await desktop.liveStart({
            draftId: this.draftId,
            title: this.latestMeta.title,
            workerTag: this.latestMeta.workerTag,
            folder: this.latestMeta.folder,
            mimeType: this.mimeType,
            startedAt: this.startedAt,
            bookmarks: this.latestMeta.bookmarks,
            headerBytes,
          });
          this.diskBacked = Boolean(res?.ok);
          this.diskStarted = this.diskBacked;
          if (headerBytes) this.sizeBytes += headerBytes.byteLength;
          return { diskBacked: this.diskBacked };
        } catch {
          // Continue with IndexedDB
        }
      }

      const nativeFiles = isCapacitorNative() ? getNtkNativeFilesPlugin() : null;
      if (nativeFiles?.startLiveDraft) {
        try {
          const res = await nativeFiles.startLiveDraft({
            draftId: this.draftId,
            title: this.latestMeta.title,
            workerTag: this.latestMeta.workerTag,
            folder: this.latestMeta.folder,
            mimeType: this.mimeType,
            startedAt: this.startedAt,
            bookmarksJson: JSON.stringify(this.latestMeta.bookmarks),
            headerBase64: headerBytes ? uint8ToBase64(headerBytes) : undefined,
          });
          this.diskBacked = Boolean(res?.ok);
          this.diskStarted = this.diskBacked;
          if (headerBytes) this.sizeBytes += headerBytes.byteLength;
          return { diskBacked: this.diskBacked };
        } catch {
          // Continue with IndexedDB
        }
      }

      return { diskBacked: false };
    });
  }

  public appendBytes(
    bytes: Uint8Array,
    meta: LiveMetaSnapshot
  ): Promise<{ sizeBytes: number; savedAt: number; diskBacked: boolean }> {
    this.latestMeta = { ...meta, bookmarks: [...meta.bookmarks] };
    return this.enqueue(async () => {
      const seq = this.seq++;
      this.sizeBytes += bytes.byteLength;
      let savedAt = Date.now();
      let diskOk = false;

      const desktop = getDesktopBridge();
      if (desktop?.liveAppend && this.diskStarted) {
        try {
          const res = await desktop.liveAppend({
            draftId: this.draftId,
            chunkBytes: bytes,
            durationSec: meta.durationSec,
            bookmarks: meta.bookmarks,
            title: meta.title,
            workerTag: meta.workerTag,
            folder: meta.folder,
          });
          if (res?.ok) {
            diskOk = true;
            this.diskBacked = true;
            if (typeof res.sizeBytes === 'number') this.sizeBytes = res.sizeBytes;
            if (typeof res.savedAt === 'number') savedAt = res.savedAt;
          }
        } catch {
          // Fall back to IDB below
        }
      } else if (isCapacitorNative() && this.diskStarted) {
        const nativeFiles = getNtkNativeFilesPlugin();
        if (nativeFiles?.appendLiveChunk) {
          try {
            const res = await nativeFiles.appendLiveChunk({
              draftId: this.draftId,
              base64Chunk: uint8ToBase64(bytes),
              durationSec: meta.durationSec,
              bookmarksJson: JSON.stringify(meta.bookmarks),
              title: meta.title,
              workerTag: meta.workerTag,
              folder: meta.folder,
            });
            if (res?.ok) {
              diskOk = true;
              this.diskBacked = true;
              if (typeof res.sizeBytes === 'number') this.sizeBytes = res.sizeBytes;
              if (typeof res.savedAt === 'number') savedAt = res.savedAt;
            }
          } catch {
            // Fall back to IDB below
          }
        }
      }

      // Only buffer chunks in IndexedDB when NOT already streamed safely to native disk
      if (!diskOk) {
        await appendCrashChunk(
          {
            id: 'active_draft',
            draftId: this.draftId,
            title: meta.title,
            workerTag: meta.workerTag,
            folder: meta.folder,
            startedAt: this.startedAt,
            updatedAt: savedAt,
            durationSec: meta.durationSec,
            mimeType: this.mimeType,
            sizeBytes: this.sizeBytes,
            source: 'indexeddb',
            bookmarks: meta.bookmarks,
          },
          seq,
          new Blob([Uint8Array.from(bytes)], { type: this.mimeType })
        ).catch(() => {});
      }

      return { sizeBytes: this.sizeBytes, savedAt, diskBacked: diskOk };
    });
  }

  public async appendChunk(
    chunk: Blob,
    meta: LiveMetaSnapshot
  ): Promise<{ sizeBytes: number; savedAt: number; diskBacked: boolean }> {
    if (chunk.type) {
      this.mimeType = chunk.type;
    }
    const bytes = new Uint8Array(await chunk.arrayBuffer());
    return this.appendBytes(bytes, meta);
  }

  public updateMetadata(meta: Partial<LiveMetaSnapshot>): Promise<void> {
    this.latestMeta = {
      ...this.latestMeta,
      ...meta,
      bookmarks: meta.bookmarks ? [...meta.bookmarks] : this.latestMeta.bookmarks,
    };
    return this.enqueue(async () => {
      const desktop = getDesktopBridge();
      if (desktop?.liveUpdateMeta && this.diskStarted) {
        await desktop
          .liveUpdateMeta({
            draftId: this.draftId,
            title: this.latestMeta.title,
            workerTag: this.latestMeta.workerTag,
            folder: this.latestMeta.folder,
            durationSec: this.latestMeta.durationSec,
            bookmarks: this.latestMeta.bookmarks,
          })
          .catch(() => {});
      }

      const nativeFiles = isCapacitorNative() ? getNtkNativeFilesPlugin() : null;
      if (nativeFiles?.updateLiveMeta && this.diskStarted) {
        await nativeFiles
          .updateLiveMeta({
            draftId: this.draftId,
            title: this.latestMeta.title,
            workerTag: this.latestMeta.workerTag,
            folder: this.latestMeta.folder,
            durationSec: this.latestMeta.durationSec,
            bookmarksJson: JSON.stringify(this.latestMeta.bookmarks),
          })
          .catch(() => {});
      }

      if (!this.diskBacked) {
        await updateCrashDraftMetadata({
          title: this.latestMeta.title,
          workerTag: this.latestMeta.workerTag,
          folder: this.latestMeta.folder,
          durationSec: this.latestMeta.durationSec,
          bookmarks: this.latestMeta.bookmarks,
        }).catch(() => {});
      }
    });
  }

  public finalize(
    finalBlob: Blob | null,
    meta: LiveMetaSnapshot,
    options?: { patchWavHeader?: WavHeaderInfo }
  ): Promise<{ savedFilePath?: string; sizeBytes?: number }> {
    this.latestMeta = { ...meta, bookmarks: [...meta.bookmarks] };
    return this.enqueue(async () => {
      let savedFilePath: string | undefined;
      let finalSizeBytes = finalBlob ? finalBlob.size : this.sizeBytes;

      const desktop = getDesktopBridge();
      if (desktop?.liveFinalize) {
        try {
          // If already streamed straight to disk (direct-to-disk), pass no finalBytes -> instant file move!
          const finalBytes =
            !this.diskBacked && finalBlob && finalBlob.size > 0
              ? new Uint8Array(await finalBlob.arrayBuffer())
              : undefined;
          const res = await desktop.liveFinalize({
            draftId: this.draftId,
            title: meta.title,
            workerTag: meta.workerTag,
            folder: meta.folder,
            mimeType: finalBlob?.type || this.mimeType,
            startedAt: this.startedAt,
            durationSec: meta.durationSec,
            bookmarks: meta.bookmarks,
            finalBytes,
            patchWavHeader: options?.patchWavHeader,
          });
          if (res?.ok && res.savedFilePath) {
            savedFilePath = res.savedFilePath;
            if (typeof res.sizeBytes === 'number' && res.sizeBytes > 0) {
              finalSizeBytes = res.sizeBytes;
            }
          }
        } catch {
          // Ignore finalize error
        }
      } else if (isCapacitorNative()) {
        const nativeFiles = getNtkNativeFilesPlugin();
        if (nativeFiles?.finalizeLiveDraft) {
          try {
            const base64Final =
              !this.diskBacked && finalBlob && finalBlob.size > 0
                ? uint8ToBase64(new Uint8Array(await finalBlob.arrayBuffer()))
                : undefined;
            const res = await nativeFiles.finalizeLiveDraft({
              draftId: this.draftId,
              title: meta.title,
              mimeType: finalBlob?.type || this.mimeType,
              base64Final,
              patchWavHeader: options?.patchWavHeader,
            });
            if (res?.ok && res.savedFilePath) {
              savedFilePath = res.savedFilePath;
              if (typeof res.sizeBytes === 'number' && res.sizeBytes > 0) {
                finalSizeBytes = res.sizeBytes;
              }
            }
          } catch {
            // Ignore finalize error
          }
        }
      }

      await clearCrashDraft().catch(() => {});
      return { savedFilePath, sizeBytes: finalSizeBytes };
    });
  }

  public discard(): Promise<void> {
    return this.enqueue(async () => {
      const desktop = getDesktopBridge();
      if (desktop?.liveDiscard) {
        await desktop.liveDiscard(this.draftId).catch(() => {});
      }
      const nativeFiles = isCapacitorNative() ? getNtkNativeFilesPlugin() : null;
      if (nativeFiles?.discardLiveDraft) {
        await nativeFiles.discardLiveDraft({ draftId: this.draftId }).catch(() => {});
      }
      await clearCrashDraft().catch(() => {});
    });
  }
}

export async function findRecoverableDraft(): Promise<CrashDraft | null> {
  const desktop = getDesktopBridge();
  if (desktop?.liveListRecovery) {
    try {
      const diskDrafts = await desktop.liveListRecovery();
      if (Array.isArray(diskDrafts) && diskDrafts.length > 0) {
        const top = diskDrafts[0];
        return {
          id: 'active_draft',
          draftId: top.draftId,
          title: top.title || 'Recovered Power-Loss Recording',
          workerTag: top.workerTag || '',
          folder: (top.folder as RecordingItem['folder']) || 'General',
          startedAt: top.startedAt || Date.now(),
          updatedAt: top.updatedAt || Date.now(),
          durationSec: Math.max(1, top.durationSec || Math.round((top.sizeBytes || 1) / 6000)),
          mimeType: top.mimeType || 'audio/webm',
          sizeBytes: top.sizeBytes || 0,
          source: 'disk',
          diskPath: top.audioPath,
          chunks: [],
          bookmarks: Array.isArray(top.bookmarks) ? top.bookmarks : [],
        };
      }
    } catch {
      // Fall through to IDB
    }
  }

  const nativeFiles = isCapacitorNative() ? getNtkNativeFilesPlugin() : null;
  if (nativeFiles?.listLiveDrafts) {
    try {
      const res = await nativeFiles.listLiveDrafts();
      const diskDrafts = res?.drafts || [];
      if (diskDrafts.length > 0) {
        const top = diskDrafts[0];
        return {
          id: 'active_draft',
          draftId: top.draftId,
          title: top.title || 'Recovered Recording',
          workerTag: top.workerTag || '',
          folder: (top.folder as RecordingItem['folder']) || 'General',
          startedAt: top.startedAt || Date.now(),
          updatedAt: top.updatedAt || Date.now(),
          durationSec: Math.max(1, top.durationSec || Math.round((top.sizeBytes || 1) / 6000)),
          mimeType: top.mimeType || 'audio/webm',
          sizeBytes: top.sizeBytes || 0,
          source: 'disk',
          diskPath: top.audioPath,
          chunks: [],
          bookmarks: Array.isArray(top.bookmarks) ? top.bookmarks : [],
        };
      }
    } catch {
      // Fall through to IDB
    }
  }

  const idbDraft = await getCrashDraft().catch(() => null);
  if (idbDraft && (idbDraft.chunks.length > 0 || (idbDraft.sizeBytes || 0) > 0)) {
    return idbDraft;
  }
  return null;
}

export async function restoreRecoverableDraft(draft: CrashDraft): Promise<RecordingItem> {
  let blob: Blob | null = null;
  let metaTitle = draft.title;
  let metaWorker = draft.workerTag;
  let metaFolder: RecordingItem['folder'] = draft.folder || 'General';
  let metaMime = draft.mimeType || 'audio/webm';
  let metaDuration = Math.max(1, draft.durationSec || 1);
  let metaBookmarks = Array.isArray(draft.bookmarks) ? [...draft.bookmarks] : [];
  let savedFilePath: string | undefined;
  let sizeBytes = draft.sizeBytes || 0;

  if (draft.source === 'disk' && draft.draftId) {
    const desktop = getDesktopBridge();
    if (desktop?.liveReadRecovery && desktop?.liveFinalize) {
      const readRes = await desktop.liveReadRecovery(draft.draftId);
      if (readRes?.ok) {
        if (readRes.meta) {
          metaTitle = readRes.meta.title || metaTitle;
          metaWorker = readRes.meta.workerTag ?? metaWorker;
          metaFolder = (readRes.meta.folder as RecordingItem['folder']) || metaFolder;
          metaMime = readRes.meta.mimeType || metaMime;
          metaDuration = Math.max(1, readRes.meta.durationSec || metaDuration);
          if (Array.isArray(readRes.meta.bookmarks)) {
            metaBookmarks = readRes.meta.bookmarks;
          }
        }
        sizeBytes = readRes.sizeBytes || readRes.bytes?.length || sizeBytes;
        const wavPatch =
          metaMime.includes('wav') && sizeBytes > 44
            ? { dataByteLength: sizeBytes - 44, sampleRate: 48000, channels: 1 }
            : undefined;
        const fin = await desktop
          .liveFinalize({
            draftId: draft.draftId,
            title: `${metaTitle} (Recovered)`,
            workerTag: metaWorker,
            folder: metaFolder,
            mimeType: metaMime,
            startedAt: draft.startedAt,
            durationSec: metaDuration,
            bookmarks: metaBookmarks,
            finalBytes: readRes.bytes,
            patchWavHeader: wavPatch,
          })
          .catch(() => null);
        savedFilePath = fin?.savedFilePath;
        if (readRes.bytes) {
          blob = new Blob([Uint8Array.from(readRes.bytes)], { type: metaMime });
        }
      }
    } else if (isCapacitorNative()) {
      const nativeFiles = getNtkNativeFilesPlugin();
      if (nativeFiles?.readLiveDraft && nativeFiles?.finalizeLiveDraft) {
        const readRes = await nativeFiles.readLiveDraft({ draftId: draft.draftId });
        if (readRes?.ok) {
          if (readRes.metaJson) {
            try {
              const parsed = JSON.parse(readRes.metaJson) as Partial<DiskRecoverySummary>;
              metaTitle = parsed.title || metaTitle;
              metaWorker = parsed.workerTag ?? metaWorker;
              metaFolder = (parsed.folder as RecordingItem['folder']) || metaFolder;
              metaMime = parsed.mimeType || metaMime;
              metaDuration = Math.max(1, parsed.durationSec || metaDuration);
              if (Array.isArray(parsed.bookmarks)) metaBookmarks = parsed.bookmarks;
            } catch {
              // Ignore
            }
          }
          sizeBytes = readRes.sizeBytes || sizeBytes;
          const bytes = readRes.base64Data ? base64ToUint8Array(readRes.base64Data) : null;
          if (bytes) {
            blob = new Blob([Uint8Array.from(bytes)], { type: metaMime });
          }
          const fin = await nativeFiles
            .finalizeLiveDraft({
              draftId: draft.draftId,
              title: `${metaTitle} (Recovered)`,
              mimeType: metaMime,
              base64Final: readRes.base64Data || undefined,
            })
            .catch(() => null);
          savedFilePath = fin?.savedFilePath;
        }
      }
    }
  }

  if (!blob) {
    blob = draft.chunks.length > 0 ? new Blob(draft.chunks, { type: metaMime }) : new Blob([], { type: metaMime });
  }

  const recovered: RecordingItem = {
    id: `rec_recovered_${Date.now()}`,
    title: metaTitle.includes('(Recovered)') ? metaTitle : `${metaTitle} (Recovered)`,
    workerTag: metaWorker,
    folder: metaFolder,
    createdAt: draft.startedAt || Date.now(),
    durationSec: metaDuration,
    mimeType: metaMime,
    sizeBytes: sizeBytes || blob.size,
    audioBlob: blob,
    rawAudioBlob: blob.size > 0 ? blob : undefined,
    trimStartSec: 0,
    trimEndSec: metaDuration,
    bookmarks: metaBookmarks,
    transcriptText: '',
    transcriptSegments: [],
    aiResults: [],
    localFilePath: savedFilePath,
    storageMode: savedFilePath && blob.size === 0 ? 'disk' : 'indexeddb',
    deletedAt: null,
  };

  await saveRecording(recovered);
  await clearCrashDraft().catch(() => {});
  return recovered;
}

export async function discardRecoverableDraft(draft: CrashDraft | null): Promise<void> {
  if (draft?.draftId) {
    const desktop = getDesktopBridge();
    if (desktop?.liveDiscard) {
      await desktop.liveDiscard(draft.draftId).catch(() => {});
    }
    const nativeFiles = isCapacitorNative() ? getNtkNativeFilesPlugin() : null;
    if (nativeFiles?.discardLiveDraft) {
      await nativeFiles.discardLiveDraft({ draftId: draft.draftId }).catch(() => {});
    }
  }
  await clearCrashDraft().catch(() => {});
}
