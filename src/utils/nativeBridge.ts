import type { Bookmark, RecordingItem, ThemeMode } from '../types';

export interface AutoSaveFolderInfo {
  baseDir?: string;
  recordingsDir: string;
  liveDir: string;
  platform: string;
  isPortableData?: boolean;
  canChangeFolder?: boolean;
}

export interface DiskRecoverySummary {
  draftId: string;
  title: string;
  workerTag: string;
  folder: RecordingItem['folder'];
  mimeType: string;
  startedAt: number;
  updatedAt: number;
  durationSec: number;
  sizeBytes: number;
  audioPath?: string;
  bookmarks: Bookmark[];
}

export interface NtkDesktopBridge {
  isDesktop?: boolean;
  platform?: string;
  setTheme?: (mode: ThemeMode, isDark: boolean) => void;
  getAutoSaveInfo?: () => Promise<AutoSaveFolderInfo>;
  openAutoSaveFolder?: (target?: 'recordings' | 'live' | 'base') => Promise<{ ok: boolean; path?: string }>;
  chooseAutoSaveFolder?: () => Promise<{ canceled: boolean; info: AutoSaveFolderInfo }>;
  liveStart?: (payload: {
    draftId: string;
    title: string;
    workerTag: string;
    folder: string;
    mimeType: string;
    startedAt: number;
    bookmarks: Bookmark[];
  }) => Promise<{ ok: boolean; audioPath?: string; liveDir?: string; recordingsDir?: string }>;
  liveAppend?: (payload: {
    draftId: string;
    chunkBytes: Uint8Array;
    durationSec: number;
    bookmarks: Bookmark[];
    title?: string;
    workerTag?: string;
    folder?: string;
  }) => Promise<{ ok: boolean; sizeBytes?: number; savedAt?: number; audioPath?: string }>;
  liveUpdateMeta?: (payload: {
    draftId: string;
    bookmarks: Bookmark[];
    title?: string;
    workerTag?: string;
    folder?: string;
    durationSec?: number;
  }) => Promise<{ ok: boolean; updatedAt?: number }>;
  liveFinalize?: (payload: {
    draftId: string;
    title: string;
    workerTag: string;
    folder: string;
    mimeType: string;
    startedAt?: number;
    durationSec?: number;
    bookmarks?: Bookmark[];
    finalBytes?: Uint8Array;
  }) => Promise<{ ok: boolean; savedFilePath?: string; recordingsDir?: string }>;
  liveDiscard?: (draftId: string) => Promise<{ ok: boolean }>;
  liveListRecovery?: () => Promise<DiskRecoverySummary[]>;
  liveReadRecovery?: (
    draftId: string
  ) => Promise<{ ok: boolean; bytes?: Uint8Array; meta?: DiskRecoverySummary; audioPath?: string }>;
}

export interface NtkNativeFilesPlugin {
  requestMicrophonePermission: () => Promise<{ granted: boolean }>;
  getAutoSaveInfo?: () => Promise<AutoSaveFolderInfo>;
  startLiveDraft?: (opts: {
    draftId: string;
    title: string;
    workerTag: string;
    folder: string;
    mimeType: string;
    startedAt: number;
    bookmarksJson: string;
  }) => Promise<{ ok: boolean; audioPath?: string; liveDir?: string }>;
  appendLiveChunk?: (opts: {
    draftId: string;
    base64Chunk: string;
    durationSec: number;
    bookmarksJson: string;
    title?: string;
    workerTag?: string;
    folder?: string;
  }) => Promise<{ ok: boolean; sizeBytes?: number; savedAt?: number; audioPath?: string }>;
  updateLiveMeta?: (opts: {
    draftId: string;
    bookmarksJson: string;
    title?: string;
    workerTag?: string;
    folder?: string;
    durationSec?: number;
  }) => Promise<{ ok: boolean; updatedAt?: number }>;
  finalizeLiveDraft?: (opts: {
    draftId: string;
    title: string;
    mimeType: string;
    base64Final?: string;
  }) => Promise<{ ok: boolean; savedFilePath?: string }>;
  listLiveDrafts?: () => Promise<{ drafts?: DiskRecoverySummary[] }>;
  readLiveDraft?: (opts: {
    draftId: string;
  }) => Promise<{ ok: boolean; base64Data?: string; metaJson?: string; audioPath?: string }>;
  discardLiveDraft?: (opts: { draftId: string }) => Promise<{ ok: boolean }>;
  saveExportFile: (opts: {
    filename: string;
    mimeType: string;
    base64Data: string;
  }) => Promise<{ savedPath?: string; filename?: string }>;
  shareExportFile: (opts: {
    filename: string;
    mimeType: string;
    base64Data: string;
    title?: string;
    text?: string;
  }) => Promise<{ shared?: boolean }>;
}

interface CapacitorWindowLike {
  ntkDesktop?: NtkDesktopBridge;
  Capacitor?: {
    isNativePlatform?: () => boolean;
    getPlatform?: () => string;
    Plugins?: {
      NtkNativeFiles?: NtkNativeFilesPlugin;
    };
  };
}

export function getDesktopBridge(): NtkDesktopBridge | null {
  if (typeof window === 'undefined') return null;
  return (window as unknown as CapacitorWindowLike)?.ntkDesktop ?? null;
}

function getBridgeWindow(): CapacitorWindowLike | undefined {
  if (typeof window === 'undefined') return undefined;
  return window as unknown as CapacitorWindowLike;
}

export function isElectronDesktop(): boolean {
  return Boolean(getBridgeWindow()?.ntkDesktop);
}

export function isCapacitorNative(): boolean {
  try {
    return Boolean(getBridgeWindow()?.Capacitor?.isNativePlatform?.());
  } catch {
    return false;
  }
}

export function isNativeApp(): boolean {
  return isElectronDesktop() || isCapacitorNative();
}

export function getNtkNativeFilesPlugin(): NtkNativeFilesPlugin | null {
  try {
    return getBridgeWindow()?.Capacitor?.Plugins?.NtkNativeFiles ?? null;
  } catch {
    return null;
  }
}

export async function syncNativeTheme(mode: ThemeMode, isDark: boolean): Promise<void> {
  const w = getBridgeWindow();
  if (w?.ntkDesktop?.setTheme) {
    try {
      w.ntkDesktop.setTheme(mode, isDark);
    } catch {
      // Ignore desktop bridge errors
    }
  }

  if (isCapacitorNative()) {
    try {
      const { StatusBar, Style } = await import('@capacitor/status-bar');
      await StatusBar.setStyle({ style: isDark ? Style.Dark : Style.Light });
      await StatusBar.setBackgroundColor({ color: isDark ? '#020617' : '#F8FAFC' });
    } catch {
      // StatusBar plugin may be unavailable on older WebViews
    }
  }
}

export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(reader.error || new Error('Failed to encode file data'));
    reader.readAsDataURL(blob);
  });
}

export function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function triggerBrowserAnchorDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export async function saveOrDownloadBlob(
  blob: Blob,
  filename: string
): Promise<{ savedPath?: string; method: 'android' | 'electron' | 'browser' }> {
  const nativeFiles = isCapacitorNative() ? getNtkNativeFilesPlugin() : null;
  if (nativeFiles) {
    try {
      const base64Data = await blobToBase64(blob);
      const res = await nativeFiles.saveExportFile({
        filename,
        mimeType: blob.type || 'application/octet-stream',
        base64Data,
      });
      return {
        savedPath: res?.savedPath || `Downloads/NTK Reorder Suite/Recordings/${res?.filename || filename}`,
        method: 'android',
      };
    } catch {
      // Fall through to anchor download if native save fails
    }
  }

  triggerBrowserAnchorDownload(blob, filename);
  return { method: isElectronDesktop() ? 'electron' : 'browser' };
}

export async function shareAudioNative(
  blob: Blob,
  filename: string,
  title: string,
  text: string
): Promise<boolean> {
  const nativeFiles = isCapacitorNative() ? getNtkNativeFilesPlugin() : null;
  if (nativeFiles) {
    try {
      const base64Data = await blobToBase64(blob);
      await nativeFiles.shareExportFile({
        filename,
        mimeType: blob.type || 'audio/webm',
        base64Data,
        title,
        text,
      });
      return true;
    } catch {
      return false;
    }
  }

  if (typeof navigator !== 'undefined' && navigator.share) {
    try {
      const file = new File([blob], filename, { type: blob.type || 'audio/webm' });
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ title, text, files: [file] });
        return true;
      }
    } catch {
      return false;
    }
  }

  return false;
}

export async function ensureNativeMicrophonePermission(): Promise<{ granted: boolean; message?: string }> {
  const nativeFiles = isCapacitorNative() ? getNtkNativeFilesPlugin() : null;
  if (!nativeFiles) {
    return { granted: true };
  }
  try {
    const res = await nativeFiles.requestMicrophonePermission();
    if (res?.granted) {
      return { granted: true };
    }
    return {
      granted: false,
      message: formatMicPermissionError('Microphone permission denied'),
    };
  } catch {
    return { granted: true };
  }
}

export function formatMicPermissionError(rawMessage: string): string {
  const lower = rawMessage.toLowerCase();
  const isDenied = lower.includes('denied') || lower.includes('notallowed') || lower.includes('permission');
  if (!isDenied) {
    return rawMessage || 'Unable to access microphone.';
  }

  if (isCapacitorNative()) {
    return 'Microphone permission is turned off. Open Android Settings → Apps → NTK Reorder Suite → Permissions → Microphone and choose Allow.';
  }
  if (isElectronDesktop()) {
    return 'Microphone access was blocked. Enable Microphone access for desktop apps in your computer Privacy Settings and try again.';
  }
  return 'Microphone permission was blocked. Allow microphone access in your browser address bar and try again.';
}
