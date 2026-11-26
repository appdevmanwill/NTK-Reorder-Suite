import type { Bookmark, RecordingItem, StemLevels } from '../types';
import { createDemoWavBlob, decodeBlobToAudioBuffer } from '../audio/audioTools';
import { DEFAULT_STEM_LEVELS, normalizeStemLevels } from '../audio/stemMixerEngine';

const DB_NAME = 'ntk_reorder_suite_db';
const DB_VERSION = 2;
const RECORDINGS_STORE = 'recordings';
const DRAFTS_STORE = 'crash_drafts';
const CRASH_CHUNKS_STORE = 'crash_chunks';
const MAX_IMPORT_BYTES = 150 * 1024 * 1024;
const AUDIO_EXT_MIME: Record<string, string> = {
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
  webm: 'audio/webm',
  m4a: 'audio/mp4',
  mp4: 'audio/mp4',
  ogg: 'audio/ogg',
  flac: 'audio/flac',
  aac: 'audio/aac',
};

export interface CrashDraft {
  id: 'active_draft';
  draftId?: string;
  title: string;
  workerTag: string;
  folder?: RecordingItem['folder'];
  startedAt: number;
  updatedAt: number;
  durationSec: number;
  mimeType: string;
  sizeBytes?: number;
  source?: 'disk' | 'indexeddb';
  diskPath?: string;
  chunks: Blob[];
  bookmarks: Bookmark[];
}

interface CrashChunkRecord {
  key: string;
  draftId: string;
  seq: number;
  blob: Blob;
}

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(RECORDINGS_STORE)) {
        db.createObjectStore(RECORDINGS_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(DRAFTS_STORE)) {
        db.createObjectStore(DRAFTS_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(CRASH_CHUNKS_STORE)) {
        const chunkStore = db.createObjectStore(CRASH_CHUNKS_STORE, { keyPath: 'key' });
        chunkStore.createIndex('by_draft', 'draftId', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function getAllRecordings(): Promise<RecordingItem[]> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(RECORDINGS_STORE, 'readonly');
    const req = tx.objectStore(RECORDINGS_STORE).getAll();
    req.onsuccess = () => {
      const list = (req.result as RecordingItem[]).sort((a, b) => b.createdAt - a.createdAt);
      resolve(list);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function saveRecording(item: RecordingItem): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(RECORDINGS_STORE, 'readwrite');
    tx.objectStore(RECORDINGS_STORE).put(item);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function permanentlyDeleteRecording(id: string): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(RECORDINGS_STORE, 'readwrite');
    tx.objectStore(RECORDINGS_STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function clearAllRecordings(): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(RECORDINGS_STORE, 'readwrite');
    tx.objectStore(RECORDINGS_STORE).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function enforceRetentionPolicy(retentionDays: number): Promise<number> {
  const all = await getAllRecordings();
  const now = Date.now();
  const trashExpiryMs = 7 * 24 * 60 * 60 * 1000;
  let removed = 0;

  for (const item of all) {
    if (item.deletedAt && now - item.deletedAt > trashExpiryMs) {
      await permanentlyDeleteRecording(item.id);
      removed++;
      continue;
    }
    if (!item.isDemo && retentionDays > 0 && !item.deletedAt) {
      const ageMs = now - item.createdAt;
      if (ageMs > retentionDays * 24 * 60 * 60 * 1000) {
        await permanentlyDeleteRecording(item.id);
        removed++;
      }
    }
  }
  return removed;
}

export async function saveCrashDraft(draft: CrashDraft): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DRAFTS_STORE, 'readwrite');
    tx.objectStore(DRAFTS_STORE).put(draft);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function appendCrashChunk(
  meta: Omit<CrashDraft, 'chunks'>,
  seq: number,
  chunk: Blob
): Promise<void> {
  const db = await openDB();
  const draftId = meta.draftId || 'default';
  const chunkRecord: CrashChunkRecord = {
    key: `${draftId}_${String(seq).padStart(6, '0')}`,
    draftId,
    seq,
    blob: chunk,
  };
  const metaRecord: CrashDraft = {
    ...meta,
    id: 'active_draft',
    draftId,
    chunks: [],
  };
  return new Promise((resolve, reject) => {
    const tx = db.transaction([DRAFTS_STORE, CRASH_CHUNKS_STORE], 'readwrite');
    tx.objectStore(CRASH_CHUNKS_STORE).put(chunkRecord);
    tx.objectStore(DRAFTS_STORE).put(metaRecord);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function updateCrashDraftMetadata(
  patch: Partial<Omit<CrashDraft, 'id' | 'chunks'>>
): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DRAFTS_STORE, 'readwrite');
    const store = tx.objectStore(DRAFTS_STORE);
    const getReq = store.get('active_draft');
    getReq.onsuccess = () => {
      const existing = getReq.result as CrashDraft | undefined;
      if (existing) {
        store.put({ ...existing, ...patch, id: 'active_draft', updatedAt: Date.now() });
      }
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getCrashDraft(): Promise<CrashDraft | null> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([DRAFTS_STORE, CRASH_CHUNKS_STORE], 'readonly');
    const draftReq = tx.objectStore(DRAFTS_STORE).get('active_draft');
    const chunksReq = tx.objectStore(CRASH_CHUNKS_STORE).getAll();
    tx.oncomplete = () => {
      const draft = (draftReq.result as CrashDraft | undefined) || null;
      const chunkRows = ((chunksReq.result as CrashChunkRecord[] | undefined) || []).sort(
        (a, b) => a.seq - b.seq
      );
      if (!draft) {
        if (chunkRows.length === 0) {
          resolve(null);
          return;
        }
        const totalSize = chunkRows.reduce((sum, r) => sum + r.blob.size, 0);
        resolve({
          id: 'active_draft',
          draftId: chunkRows[0].draftId,
          title: 'Recovered Recording',
          workerTag: '',
          folder: 'General',
          startedAt: Date.now(),
          updatedAt: Date.now(),
          durationSec: Math.max(2, chunkRows.length * 2),
          mimeType: chunkRows[0].blob.type || 'audio/webm',
          sizeBytes: totalSize,
          source: 'indexeddb',
          chunks: chunkRows.map((r) => r.blob),
          bookmarks: [],
        });
        return;
      }

      const targetId = draft.draftId;
      const matchingChunks = targetId
        ? chunkRows.filter((r) => r.draftId === targetId).map((r) => r.blob)
        : chunkRows.map((r) => r.blob);
      const chunks = matchingChunks.length > 0 ? matchingChunks : draft.chunks || [];
      if (chunks.length === 0) {
        resolve(null);
        return;
      }
      const sizeBytes = chunks.reduce((sum, c) => sum + c.size, 0);
      resolve({
        ...draft,
        sizeBytes,
        source: draft.source || 'indexeddb',
        chunks,
      });
    };
    tx.onerror = () => reject(tx.error);
  });
}

export async function clearCrashDraft(): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([DRAFTS_STORE, CRASH_CHUNKS_STORE], 'readwrite');
    tx.objectStore(DRAFTS_STORE).delete('active_draft');
    tx.objectStore(CRASH_CHUNKS_STORE).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

interface BackupManifestEntry {
  id: string;
  title: string;
  workerTag: string;
  folder: RecordingItem['folder'];
  createdAt: string | number;
  durationSec: number;
  mimeType?: string;
  trimStartSec?: number;
  trimEndSec?: number;
  stemLevels?: Partial<StemLevels>;
  audioFileName?: string;
  bookmarks: Bookmark[];
}

function getFileExtension(name: string): string {
  const idx = name.lastIndexOf('.');
  return idx >= 0 ? name.slice(idx + 1).toLowerCase() : '';
}

function inferAudioMimeType(filename: string, fallbackMime = ''): string {
  const ext = getFileExtension(filename);
  if (AUDIO_EXT_MIME[ext]) return AUDIO_EXT_MIME[ext];
  if (fallbackMime.startsWith('audio/')) return fallbackMime;
  return 'audio/webm';
}

function isValidFolder(folder: unknown): folder is RecordingItem['folder'] {
  return folder === 'General' || folder === 'Meetings' || folder === 'Interviews' || folder === 'Voice Notes';
}

async function detectAudioDurationSec(blob: Blob): Promise<number> {
  try {
    const buf = await decodeBlobToAudioBuffer(blob);
    if (Number.isFinite(buf.duration) && buf.duration > 0) {
      return Math.round(buf.duration * 10) / 10;
    }
  } catch {
    // Fallback to <audio> element metadata
  }
  if (typeof document !== 'undefined') {
    const dur = await new Promise<number>((resolve) => {
      const url = URL.createObjectURL(blob);
      const el = document.createElement('audio');
      el.preload = 'metadata';
      const finish = (val: number) => {
        URL.revokeObjectURL(url);
        resolve(val);
      };
      el.onloadedmetadata = () => finish(Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 1);
      el.onerror = () => finish(1);
      el.src = url;
    });
    return Math.round(dur * 10) / 10;
  }
  return 1;
}

export async function exportAllBackupZip(recordings: RecordingItem[]): Promise<Blob> {
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  const active = recordings.filter((r) => !r.deletedAt);
  const manifest: BackupManifestEntry[] = active.map((r, idx) => {
    const safeName = r.title.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 40) || `recording_${idx + 1}`;
    const ext = r.mimeType.includes('wav')
      ? 'wav'
      : r.mimeType.includes('mp4')
        ? 'm4a'
        : r.mimeType.includes('mpeg')
          ? 'mp3'
          : 'webm';
    const audioFileName = `${String(idx + 1).padStart(2, '0')}_${safeName}.${ext}`;
    const basePrefix = `${String(idx + 1).padStart(2, '0')}_${safeName}`;

    zip.file(audioFileName, r.audioBlob);
    if (r.transcriptText) {
      zip.file(`${basePrefix}_transcript.txt`, r.transcriptText);
    }
    if (r.aiResults.length > 0) {
      const notes = r.aiResults.map((a) => `## ${a.label}\n${a.output}`).join('\n\n');
      zip.file(`${basePrefix}_notes.txt`, notes);
    }

    return {
      id: r.id,
      title: r.title,
      workerTag: r.workerTag,
      folder: r.folder,
      createdAt: new Date(r.createdAt).toISOString(),
      durationSec: r.durationSec,
      mimeType: r.mimeType,
      trimStartSec: r.trimStartSec,
      trimEndSec: r.trimEndSec,
      stemLevels: r.stemLevels,
      audioFileName,
      bookmarks: r.bookmarks,
    };
  });

  zip.file('recordings-index.json', JSON.stringify(manifest, null, 2));
  return zip.generateAsync({ type: 'blob' });
}

export async function restoreBackupZip(
  file: File
): Promise<{ restored: number; skippedDuplicates: number; rejected: string[] }> {
  if (file.size > MAX_IMPORT_BYTES) {
    return { restored: 0, skippedDuplicates: 0, rejected: [`${file.name}: Exceeds 150 MB safety limit.`] };
  }

  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(file);
  const existing = await getAllRecordings();
  const existingIds = new Set(existing.map((r) => r.id));

  let restored = 0;
  let skippedDuplicates = 0;
  const rejected: string[] = [];

  const indexEntry = zip.file('recordings-index.json');
  if (indexEntry) {
    let manifest: unknown;
    try {
      manifest = JSON.parse(await indexEntry.async('text'));
    } catch {
      return { restored: 0, skippedDuplicates: 0, rejected: ['recordings-index.json is malformed.'] };
    }

    if (Array.isArray(manifest)) {
      for (let i = 0; i < manifest.length; i++) {
        const entry = manifest[i] as Partial<BackupManifestEntry>;
        const id = typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : `restored_${Date.now()}_${i}`;
        if (existingIds.has(id)) {
          skippedDuplicates++;
          continue;
        }

        let matchedAudioFile = entry.audioFileName ? zip.file(entry.audioFileName) : null;
        if (!matchedAudioFile) {
          const prefix = `${String(i + 1).padStart(2, '0')}_`;
          const candidate = Object.keys(zip.files).find(
            (name) => name.startsWith(prefix) && AUDIO_EXT_MIME[getFileExtension(name)]
          );
          if (candidate) matchedAudioFile = zip.file(candidate);
        }

        if (!matchedAudioFile) {
          rejected.push(entry.title || `Entry #${i + 1}: Missing audio track`);
          continue;
        }

        const audioBlobRaw = await matchedAudioFile.async('blob');
        if (audioBlobRaw.size > MAX_IMPORT_BYTES) {
          rejected.push(`${matchedAudioFile.name}: Exceeds 150 MB limit`);
          continue;
        }
        const mimeType = inferAudioMimeType(matchedAudioFile.name, entry.mimeType);
        const audioBlob = new Blob([audioBlobRaw], { type: mimeType });

        const basePrefix = matchedAudioFile.name.replace(/\.[^.]+$/, '');
        const transcriptFile = zip.file(`${basePrefix}_transcript.txt`);
        const transcriptText = transcriptFile ? (await transcriptFile.async('text')).trim() : '';

        const parsedCreated =
          typeof entry.createdAt === 'number'
            ? entry.createdAt
            : Date.parse(String(entry.createdAt || '')) || Date.now();
        const durationSec =
          typeof entry.durationSec === 'number' && entry.durationSec > 0
            ? entry.durationSec
            : await detectAudioDurationSec(audioBlob);

        const rec: RecordingItem = {
          id,
          title: typeof entry.title === 'string' && entry.title.trim() ? entry.title.trim() : matchedAudioFile.name,
          workerTag: typeof entry.workerTag === 'string' ? entry.workerTag : '',
          folder: isValidFolder(entry.folder) ? entry.folder : 'General',
          createdAt: parsedCreated,
          durationSec,
          mimeType,
          sizeBytes: audioBlob.size,
          audioBlob,
          rawAudioBlob: audioBlob,
          trimStartSec: typeof entry.trimStartSec === 'number' ? Math.max(0, entry.trimStartSec) : 0,
          trimEndSec: typeof entry.trimEndSec === 'number' && entry.trimEndSec > 0 ? entry.trimEndSec : durationSec,
          bookmarks: Array.isArray(entry.bookmarks) ? entry.bookmarks : [],
          transcriptText,
          transcriptSegments: transcriptText ? [{ startSec: 0, endSec: durationSec, text: transcriptText }] : [],
          transcriptProvider: transcriptText ? 'Restored Backup' : undefined,
          aiResults: [],
          stemLevels: normalizeStemLevels(entry.stemLevels),
          deletedAt: null,
        };
        await saveRecording(rec);
        existingIds.add(id);
        restored++;
      }
      return { restored, skippedDuplicates, rejected };
    }
  }

  // Fallback: import raw audio files inside any zip without manifest
  for (const name of Object.keys(zip.files)) {
    const zf = zip.files[name];
    if (zf.dir) continue;
    const ext = getFileExtension(name);
    if (!AUDIO_EXT_MIME[ext]) continue;
    const rawBlob = await zf.async('blob');
    if (rawBlob.size > MAX_IMPORT_BYTES) {
      rejected.push(`${name}: Exceeds 150 MB limit`);
      continue;
    }
    const mimeType = AUDIO_EXT_MIME[ext];
    const audioBlob = new Blob([rawBlob], { type: mimeType });
    const durationSec = await detectAudioDurationSec(audioBlob);
    const id = `rec_zip_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const rec: RecordingItem = {
      id,
      title: name.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, ''),
      workerTag: '',
      folder: 'General',
      createdAt: Date.now(),
      durationSec,
      mimeType,
      sizeBytes: audioBlob.size,
      audioBlob,
      rawAudioBlob: audioBlob,
      trimStartSec: 0,
      trimEndSec: durationSec,
      bookmarks: [],
      transcriptText: '',
      transcriptSegments: [],
      aiResults: [],
      stemLevels: { ...DEFAULT_STEM_LEVELS },
      deletedAt: null,
    };
    await saveRecording(rec);
    restored++;
  }

  return { restored, skippedDuplicates, rejected };
}

export async function importAudioFiles(
  files: File[]
): Promise<{ imported: RecordingItem[]; rejected: Array<{ name: string; reason: string }> }> {
  const imported: RecordingItem[] = [];
  const rejected: Array<{ name: string; reason: string }> = [];

  for (const file of files) {
    const ext = getFileExtension(file.name);
    const isSupportedExt = Boolean(AUDIO_EXT_MIME[ext]);
    const isSupportedMime = file.type.startsWith('audio/');
    if (!isSupportedExt && !isSupportedMime) {
      rejected.push({ name: file.name, reason: 'Unsupported audio format' });
      continue;
    }
    if (file.size === 0) {
      rejected.push({ name: file.name, reason: 'Empty file' });
      continue;
    }
    if (file.size > MAX_IMPORT_BYTES) {
      rejected.push({ name: file.name, reason: 'Exceeds 150 MB safety limit' });
      continue;
    }

    const mimeType = inferAudioMimeType(file.name, file.type);
    const blob = new Blob([file], { type: mimeType });
    const durationSec = await detectAudioDurationSec(blob);
    const cleanTitle = file.name.replace(/\.[^.]+$/, '').slice(0, 80) || 'Imported Audio';

    const item: RecordingItem = {
      id: `rec_imp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      title: cleanTitle,
      workerTag: '',
      folder: 'General',
      createdAt: Date.now(),
      durationSec,
      mimeType,
      sizeBytes: blob.size,
      audioBlob: blob,
      rawAudioBlob: blob,
      trimStartSec: 0,
      trimEndSec: durationSec,
      bookmarks: [],
      transcriptText: '',
      transcriptSegments: [],
      aiResults: [],
      stemLevels: { ...DEFAULT_STEM_LEVELS },
      deletedAt: null,
    };
    await saveRecording(item);
    imported.push(item);
  }

  return { imported, rejected };
}

/**
 * Explicitly creates and stores a local sample recording when the user chooses to test
 * playback, waveform trimming, offline rule notes, and 8-channel stem mixing.
 */
export async function createSampleRecording(): Promise<RecordingItem> {
  const demoBlob = createDemoWavBlob();
  const sample: RecordingItem = {
    id: `demo_office_briefing_${Date.now()}`,
    title: 'Weekly Operations Standup (Sample)',
    workerTag: 'Front Desk',
    folder: 'Meetings',
    createdAt: Date.now(),
    durationSec: 8,
    mimeType: 'audio/wav',
    sizeBytes: demoBlob.size,
    audioBlob: demoBlob,
    rawAudioBlob: demoBlob,
    trimStartSec: 0,
    trimEndSec: 8,
    bookmarks: [
      { id: 'bm_1', timeSec: 1.5, note: 'Supplier timeline confirmed' },
      { id: 'bm_2', timeSec: 5.2, note: 'Inventory reorder due Thursday' },
    ],
    transcriptText:
      'Good morning team. Quick operations update: the new shipment schedule is confirmed for Wednesday afternoon, and we need to finalize the monthly inventory reorder sheet before Thursday at 3 PM. Please share any urgent updates with the front desk.',
    transcriptSegments: [
      {
        startSec: 0,
        endSec: 2.6,
        speaker: 'Speaker 1',
        text: 'Good morning team. Quick operations update: the new shipment schedule is confirmed for Wednesday afternoon.',
      },
      {
        startSec: 2.6,
        endSec: 5.8,
        speaker: 'Speaker 1',
        text: 'We need to finalize the monthly inventory reorder sheet before Thursday at 3 PM.',
      },
      {
        startSec: 5.8,
        endSec: 8,
        speaker: 'Speaker 1',
        text: 'Please share any urgent updates with the front desk.',
      },
    ],
    transcriptProvider: 'Sample Briefing',
    aiResults: [],
    stemLevels: { ...DEFAULT_STEM_LEVELS },
    deletedAt: null,
    isDemo: true,
  };

  await saveRecording(sample);
  return sample;
}
