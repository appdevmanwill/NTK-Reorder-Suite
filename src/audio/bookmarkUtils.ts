import type { Bookmark } from '../types';

/**
 * Parses a timestamp string (`mm:ss`, `h:mm:ss`, `mm:ss.s`, or numeric seconds)
 * and clamps it to `[0, maxSec]` rounded to 0.1s. Returns `null` if invalid.
 */
export function parseTimestampInput(input: string, maxSec: number): number | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  let seconds: number | null = null;
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    seconds = Number(trimmed);
  } else {
    const parts = trimmed.split(':').map((p) => p.trim());
    if (parts.length === 2) {
      if (!/^\d+$/.test(parts[0]) || !/^\d+(\.\d+)?$/.test(parts[1])) return null;
      const mins = Number(parts[0]);
      const secs = Number(parts[1]);
      if (secs >= 60) return null;
      seconds = mins * 60 + secs;
    } else if (parts.length === 3) {
      if (!/^\d+$/.test(parts[0]) || !/^\d+$/.test(parts[1]) || !/^\d+(\.\d+)?$/.test(parts[2])) {
        return null;
      }
      const hrs = Number(parts[0]);
      const mins = Number(parts[1]);
      const secs = Number(parts[2]);
      if (mins >= 60 || secs >= 60) return null;
      seconds = hrs * 3600 + mins * 60 + secs;
    } else {
      return null;
    }
  }

  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) {
    return null;
  }

  const ceiling = Number.isFinite(maxSec) && maxSec > 0 ? maxSec : Number.POSITIVE_INFINITY;
  const clamped = Math.min(ceiling, Math.max(0, seconds));
  return Math.round(clamped * 10) / 10;
}

export function upsertBookmark(list: Bookmark[], next: Bookmark): Bookmark[] {
  const cleanedNote = next.note.trim() || `Moment at ${next.timeSec}s`;
  const normalized: Bookmark = {
    ...next,
    timeSec: Math.max(0, Math.round(next.timeSec * 10) / 10),
    note: cleanedNote,
  };
  const idx = list.findIndex((b) => b.id === normalized.id);
  const updated = idx >= 0 ? list.map((b, i) => (i === idx ? normalized : b)) : [...list, normalized];
  return updated.sort((a, b) => a.timeSec - b.timeSec);
}

export function updateBookmark(
  list: Bookmark[],
  id: string,
  patch: { note?: string; timeSec?: number },
  maxSec?: number
): Bookmark[] {
  const updated = list.map((b) => {
    if (b.id !== id) return b;
    const nextNote =
      typeof patch.note === 'string' && patch.note.trim().length > 0 ? patch.note.trim() : b.note;
    let nextTime = b.timeSec;
    if (typeof patch.timeSec === 'number' && Number.isFinite(patch.timeSec)) {
      const ceiling =
        typeof maxSec === 'number' && Number.isFinite(maxSec) && maxSec > 0
          ? maxSec
          : Number.POSITIVE_INFINITY;
      nextTime = Math.round(Math.min(ceiling, Math.max(0, patch.timeSec)) * 10) / 10;
    }
    return { ...b, note: nextNote, timeSec: nextTime };
  });
  return updated.sort((a, b) => a.timeSec - b.timeSec);
}

export function removeBookmark(list: Bookmark[], id: string): Bookmark[] {
  return list.filter((b) => b.id !== id);
}
