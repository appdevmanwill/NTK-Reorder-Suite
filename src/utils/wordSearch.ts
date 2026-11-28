import type { RecordingItem } from '../types';
import { formatDuration } from '../audio/audioMath';

export interface SpokenWordMatch {
  id: string;
  source: 'transcript' | 'bookmark';
  timeSec: number;
  endSec?: number;
  snippet: string;
  matchText: string;
  speaker?: string;
}

/**
 * Finds spoken words inside transcript segments (interpolating the exact word offset timestamp)
 * and Moment Flags/Bookmarks so a user can jump straight to where the word started.
 */
export function searchSpokenWordsInRecording(
  recording: Pick<RecordingItem, 'transcriptSegments' | 'transcriptText' | 'bookmarks' | 'durationSec'>,
  rawQuery: string,
  limit = 40
): SpokenWordMatch[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return [];

  const matches: SpokenWordMatch[] = [];
  const seenKeys = new Set<string>();

  for (const bm of recording.bookmarks || []) {
    const idx = bm.note.toLowerCase().indexOf(query);
    if (idx >= 0) {
      const timeSec = Math.max(0, Math.round(bm.timeSec * 10) / 10);
      const dedupeKey = `bm_${Math.round(timeSec)}_${bm.note}`;
      if (!seenKeys.has(dedupeKey)) {
        seenKeys.add(dedupeKey);
        matches.push({
          id: `bm_${bm.id}`,
          source: 'bookmark',
          timeSec,
          snippet: bm.note,
          matchText: bm.note.slice(idx, idx + query.length),
        });
      }
    }
  }

  const segments = Array.isArray(recording.transcriptSegments) ? recording.transcriptSegments : [];
  for (let sIdx = 0; sIdx < segments.length; sIdx++) {
    const seg = segments[sIdx];
    const text = seg.text || '';
    const lower = text.toLowerCase();
    let searchFrom = 0;

    while (searchFrom < lower.length) {
      const idx = lower.indexOf(query, searchFrom);
      if (idx < 0) break;

      const segDur = Math.max(0, (seg.endSec || seg.startSec) - seg.startSec);
      const ratio = text.length > 0 ? idx / text.length : 0;
      const estimatedStart = Math.max(0, Math.round((seg.startSec + ratio * segDur) * 10) / 10);

      const snippetStart = Math.max(0, idx - 28);
      const snippetEnd = Math.min(text.length, idx + query.length + 40);
      const prefix = snippetStart > 0 ? '…' : '';
      const suffix = snippetEnd < text.length ? '…' : '';
      const snippet = `${prefix}${text.slice(snippetStart, snippetEnd).trim()}${suffix}`;

      const dedupeKey = `tr_${Math.round(estimatedStart * 2)}_${sIdx}_${idx}`;
      if (!seenKeys.has(dedupeKey)) {
        seenKeys.add(dedupeKey);
        matches.push({
          id: `tr_${sIdx}_${idx}`,
          source: 'transcript',
          timeSec: estimatedStart,
          endSec: seg.endSec,
          snippet,
          matchText: text.slice(idx, idx + query.length),
          speaker: seg.speaker,
        });
      }

      searchFrom = idx + Math.max(1, query.length);
      if (matches.length >= limit) break;
    }
    if (matches.length >= limit) break;
  }

  // Fallback if transcriptText exists without granular segments
  if (segments.length === 0 && recording.transcriptText) {
    const lower = recording.transcriptText.toLowerCase();
    const idx = lower.indexOf(query);
    if (idx >= 0) {
      const ratio = recording.transcriptText.length > 0 ? idx / recording.transcriptText.length : 0;
      const estimatedStart = Math.round(ratio * Math.max(0, recording.durationSec || 0) * 10) / 10;
      const snippetStart = Math.max(0, idx - 32);
      const snippetEnd = Math.min(recording.transcriptText.length, idx + query.length + 48);
      matches.push({
        id: `txt_${idx}`,
        source: 'transcript',
        timeSec: estimatedStart,
        snippet: recording.transcriptText.slice(snippetStart, snippetEnd).trim(),
        matchText: recording.transcriptText.slice(idx, idx + query.length),
      });
    }
  }

  return matches.sort((a, b) => a.timeSec - b.timeSec).slice(0, limit);
}

/**
 * Formats Moment Flags cleanly into a chapter list (`00:12:45 Topic`).
 */
export function formatChapterList(recording: Pick<RecordingItem, 'title' | 'bookmarks'>): string {
  const sorted = [...(recording.bookmarks || [])].sort((a, b) => a.timeSec - b.timeSec);
  if (sorted.length === 0) {
    return `${recording.title}\n00:00 Start`;
  }
  const lines = sorted.map((b) => `${formatDuration(b.timeSec)} ${b.note}`);
  return `${recording.title} — Chapters\n${lines.join('\n')}`;
}

/**
 * Builds a complete shareable plain-text/Markdown studio session report.
 */
export function formatSessionReport(recording: RecordingItem): string {
  const sections: string[] = [
    `# ${recording.title}`,
    `Duration: ${formatDuration(recording.durationSec)} | Folder: ${recording.folder}${recording.workerTag ? ` | Recorded by: ${recording.workerTag}` : ''}`,
    `Date: ${new Date(recording.createdAt).toLocaleString()}`,
  ];

  if (recording.bookmarks.length > 0) {
    sections.push(
      '## Moment Flags / Chapters\n' +
        [...recording.bookmarks]
          .sort((a, b) => a.timeSec - b.timeSec)
          .map((b) => `- [${formatDuration(b.timeSec)}] ${b.note}`)
          .join('\n')
    );
  }

  if (recording.aiResults.length > 0) {
    sections.push(
      '## Notes & Summaries\n' +
        recording.aiResults.map((r) => `### ${r.label} (${r.providerUsed})\n${r.output}`).join('\n\n')
    );
  }

  if (recording.transcriptText.trim()) {
    if (recording.transcriptSegments.length > 0) {
      sections.push(
        '## Timestamped Transcript\n' +
          recording.transcriptSegments
            .map((s) => `[${formatDuration(s.startSec)}]${s.speaker ? ` ${s.speaker}:` : ''} ${s.text}`)
            .join('\n')
      );
    } else {
      sections.push(`## Transcript\n${recording.transcriptText}`);
    }
  }

  return sections.join('\n\n');
}
