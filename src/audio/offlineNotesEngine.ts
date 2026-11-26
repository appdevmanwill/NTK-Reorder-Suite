import type { Bookmark, TranscriptSegment } from '../types';

const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'been', 'being', 'but', 'by',
  'can', 'could', 'did', 'do', 'does', 'for', 'from', 'had', 'has', 'have',
  'he', 'her', 'here', 'hers', 'him', 'his', 'how', 'i', 'if', 'in', 'into',
  'is', 'it', 'its', 'just', 'may', 'me', 'might', 'more', 'most', 'my',
  'no', 'not', 'now', 'of', 'on', 'or', 'our', 'ours', 'out', 'she', 'so',
  'some', 'such', 'than', 'that', 'the', 'their', 'theirs', 'them', 'then',
  'there', 'these', 'they', 'this', 'those', 'through', 'to', 'too', 'up',
  'us', 'very', 'was', 'we', 'were', 'what', 'when', 'where', 'which', 'who',
  'will', 'with', 'would', 'you', 'your', 'yours',
]);

const ACTION_VERBS_REGEX =
  /\b(need(?:s)?\s+to|must|should|have\s+to|will|please|let's|make\s+sure|remember\s+to|follow\s+up|send|email|call|schedule|finalize|confirm|update|review|submit|prepare|order|reorder|deliver|due|deadline)\b/i;

const DEADLINE_REGEX =
  /\b(?:by\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|today|tomorrow|tonight|eod|end\s+of\s+day|noon|midnight|\d{1,2}(?::\d{2})?\s*(?:am|pm)|[a-z]+\s+\d{1,2}|\d{4}-\d{2}-\d{2})(?:\s+(?:morning|afternoon|evening|at\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?))?|(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)\s+(?:morning|afternoon|evening|at\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?)|tomorrow|today|eod|\d{1,2}(?::\d{2})?\s*(?:am|pm))\b/i;

const DECISION_SIGNAL_REGEX =
  /\b(confirm(?:ed)?|approv(?:e|ed)|decid(?:e|ed)|agree(?:d)?|schedule(?:d)?|budget|due|deadline|priority|reorder|shipment|total|cost|price|\$?\d+)\b/i;

function splitSentences(text: string): string[] {
  const normalized = text
    .replace(/\r\n/g, '\n')
    .replace(/\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return [];

  const parts = normalized.match(/[^.!?]+(?:[.!?]+|$)/g) || [normalized];
  return parts.map((p) => p.trim()).filter(Boolean);
}

function capitalizeSentenceStart(sentence: string): string {
  return sentence.replace(/^([a-z])/, (_m, ch: string) => ch.toUpperCase());
}

/**
 * Removes spoken fillers and duplicate word stutters, normalizes capitalization and punctuation,
 * and groups cleaned sentences into readable paragraphs.
 */
export function cleanTranscriptGrammar(rawText: string): string {
  const trimmed = rawText.trim();
  if (!trimmed) return '';

  let cleaned = trimmed
    .replace(/\r\n/g, '\n')
    .replace(/(?:^|[\s,;:])(?:um+|uh+|er+|ah+|hmm+|you know|i mean|sort of|kind of|basically|literally)(?=$|[\s,;:.!?])/gi, ' ')
    .replace(/\s+([,.!?;:])/g, '$1')
    .replace(/([,;:])(?:\s*[,;:])+/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();

  // Collapse repeated adjacent stutters (case-insensitive) e.g. "we we need" -> "we need"
  let prev = '';
  while (cleaned !== prev) {
    prev = cleaned;
    cleaned = cleaned.replace(/\b([a-zA-Z']+)\s+\1\b/gi, '$1');
  }

  cleaned = cleaned.replace(/\bi\b/g, 'I').replace(/\bi'([a-z]+)/g, "I'$1");

  const sentences = splitSentences(cleaned).map((s) => {
    let fixed = capitalizeSentenceStart(s.replace(/^[,;:\s]+/, '').trim());
    if (!fixed) return '';
    if (!/[.!?]$/.test(fixed)) {
      fixed += '.';
    }
    return fixed;
  }).filter(Boolean);

  if (sentences.length === 0) return '';

  const paragraphs: string[] = [];
  for (let i = 0; i < sentences.length; i += 3) {
    paragraphs.push(sentences.slice(i, i + 3).join(' '));
  }
  return paragraphs.join('\n\n');
}

/**
 * Extracts explicit action items, deadline hints, and actionable moment flags into a checklist.
 */
export function extractActionItems(rawText: string, bookmarks: Bookmark[] = []): string {
  const cleaned = cleanTranscriptGrammar(rawText);
  const sentences = splitSentences(cleaned);
  const items: string[] = [];
  const seen = new Set<string>();

  for (const s of sentences) {
    const cleanSentence = s.trim();
    if (!cleanSentence) continue;
    const hasActionVerb = ACTION_VERBS_REGEX.test(cleanSentence);
    const hasByDeadline = /\bby\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|today|tomorrow|eod|\d)/i.test(cleanSentence);
    if (!hasActionVerb && !hasByDeadline) continue;

    const deadlineMatch = cleanSentence.match(DEADLINE_REGEX);
    const dueSuffix = deadlineMatch ? ` (Due: ${deadlineMatch[0].trim()})` : '';
    const line = `- [ ] ${cleanSentence}${dueSuffix}`;
    const key = cleanSentence.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      items.push(line);
    }
  }

  for (const bm of bookmarks) {
    const note = (bm.note || '').trim();
    if (!note) continue;
    if (ACTION_VERBS_REGEX.test(note) || DEADLINE_REGEX.test(note)) {
      const normalized = capitalizeSentenceStart(note);
      const deadlineMatch = normalized.match(DEADLINE_REGEX);
      const dueSuffix = deadlineMatch ? ` (Due: ${deadlineMatch[0].trim()})` : '';
      const line = `- [ ] ${normalized}${dueSuffix}`;
      const key = normalized.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        items.push(line);
      }
    }
  }

  if (items.length === 0) {
    return 'No explicit action items or follow-up tasks were detected in this transcript.';
  }
  return items.join('\n');
}

function scoreSentence(sentence: string, index: number, total: number, freq: Map<string, number>): number {
  const words = sentence.toLowerCase().match(/[a-z0-9']+/g) || [];
  const meaningful = words.filter((w) => w.length > 2 && !STOPWORDS.has(w));
  let score = 0;
  for (const w of meaningful) {
    score += freq.get(w) || 0;
  }
  if (meaningful.length > 0) {
    score = score / Math.sqrt(meaningful.length);
  }
  if (index === 0) score += 2.0;
  if (index === total - 1 && total > 1) score += 1.0;
  if (DECISION_SIGNAL_REGEX.test(sentence)) score += 2.5;
  if (ACTION_VERBS_REGEX.test(sentence)) score += 1.5;
  if (DEADLINE_REGEX.test(sentence)) score += 1.5;
  return score;
}

/**
 * Generates an extractive 3-5 bullet workplace summary offline without external AI APIs.
 */
export function summarizeTranscriptOffline(
  rawText: string,
  options: { title?: string; durationSec?: number; bookmarks?: Bookmark[] } = {}
): string {
  const cleaned = cleanTranscriptGrammar(rawText);
  const sentences = splitSentences(cleaned);
  if (sentences.length === 0) {
    if (options.bookmarks && options.bookmarks.length > 0) {
      return options.bookmarks.slice(0, 5).map((b) => `• ${b.note}`).join('\n');
    }
    return '• No spoken transcript text available to summarize.';
  }

  const freq = new Map<string, number>();
  for (const s of sentences) {
    const words = s.toLowerCase().match(/[a-z0-9']+/g) || [];
    for (const w of words) {
      if (w.length > 2 && !STOPWORDS.has(w)) {
        freq.set(w, (freq.get(w) || 0) + 1);
      }
    }
  }

  const targetCount = Math.min(5, Math.max(Math.min(3, sentences.length), Math.ceil(sentences.length * 0.45)));
  const ranked = sentences
    .map((sentence, idx) => ({
      sentence,
      idx,
      score: scoreSentence(sentence, idx, sentences.length, freq),
    }))
    .sort((a, b) => b.score - a.score || a.idx - b.idx)
    .slice(0, targetCount)
    .sort((a, b) => a.idx - b.idx);

  const bullets = ranked.map((r) => `• ${r.sentence}`);
  if (options.bookmarks && options.bookmarks.length > 0) {
    for (const bm of options.bookmarks.slice(0, 3)) {
      const note = (bm.note || '').trim();
      if (note && bullets.length < 6) {
        bullets.push(`• Flagged note: ${capitalizeSentenceStart(note)}`);
      }
    }
  }

  return bullets.join('\n');
}

/**
 * Composes a clean, plain-language office email draft from the recording transcript and metadata.
 */
export function composeFormalEmailOffline(
  rawText: string,
  options: { title?: string; workerTag?: string; durationSec?: number; bookmarks?: Bookmark[] } = {}
): string {
  const topicTitle = (options.title || '').trim();
  const cleaned = cleanTranscriptGrammar(rawText);
  const firstSentence = splitSentences(cleaned)[0] || '';
  const fallbackTopic = firstSentence.replace(/[.!?]+$/, '').slice(0, 52).trim() || 'Recording Summary';
  const subjectTopic = topicTitle || fallbackTopic;

  const summaryBullets = summarizeTranscriptOffline(cleaned, options);
  const actionsText = extractActionItems(cleaned, options.bookmarks);
  const hasActions = !actionsText.startsWith('No explicit action items');
  const signature = (options.workerTag || '').trim() || 'NTK Office Team';

  const sections = [
    `Subject: Update — ${subjectTopic}`,
    '',
    'Hello Team,',
    '',
    'Here is a summary from our recent recording:',
    summaryBullets,
  ];

  if (hasActions) {
    sections.push('', 'Next Steps:', actionsText);
  }

  sections.push('', 'Best regards,', signature);
  return sections.join('\n');
}

/**
 * Routes any built-in or custom prompt button cleanly through the deterministic offline rule engine.
 */
export function runOfflineRuleAction(
  promptId: string,
  instruction: string,
  transcript: string,
  meta: { title?: string; workerTag?: string; durationSec?: number; bookmarks?: Bookmark[] } = {}
): string {
  if (promptId === 'summary') {
    return summarizeTranscriptOffline(transcript, meta);
  }
  if (promptId === 'actions') {
    return extractActionItems(transcript, meta.bookmarks);
  }
  if (promptId === 'email') {
    return composeFormalEmailOffline(transcript, meta);
  }
  if (promptId === 'grammar') {
    return cleanTranscriptGrammar(transcript);
  }

  const lower = `${promptId} ${instruction}`.toLowerCase();
  if (/(action|task|todo|follow)/.test(lower)) {
    return extractActionItems(transcript, meta.bookmarks);
  }
  if (/(email|mail|draft|reply)/.test(lower)) {
    return composeFormalEmailOffline(transcript, meta);
  }
  if (/(grammar|clean|filler|punctuat|proof)/.test(lower)) {
    return cleanTranscriptGrammar(transcript);
  }
  if (/(summar|bullet|brief|key point|note)/.test(lower)) {
    return summarizeTranscriptOffline(transcript, meta);
  }

  const cleaned = cleanTranscriptGrammar(transcript);
  const wordCount = cleaned ? cleaned.split(/\s+/).length : 0;
  const sentenceCount = splitSentences(cleaned).length;
  const summary = summarizeTranscriptOffline(cleaned, meta);
  return `${summary}\n\n(Offline metrics: ${wordCount} words, ${sentenceCount} sentences)`;
}

/**
 * Runs a real 50ms-window RMS Voice Activity Detector (VAD) on decoded PCM audio
 * to map spoken regions vs pauses without touching any network service.
 */
export function detectSpeechSegmentsOffline(
  samples: Float32Array,
  sampleRate: number,
  options: { threshold?: number; minSpeechSec?: number; minPauseSec?: number } = {}
): { segments: TranscriptSegment[]; speechSec: number; silenceSec: number; speechRatio: number } {
  if (samples.length === 0 || sampleRate <= 0) {
    return { segments: [], speechSec: 0, silenceSec: 0, speechRatio: 0 };
  }

  const threshold = options.threshold ?? 0.015;
  const minSpeechSec = options.minSpeechSec ?? 0.35;
  const minPauseSec = options.minPauseSec ?? 0.45;

  const totalSec = samples.length / sampleRate;
  const windowSec = 0.05;
  const windowSize = Math.max(1, Math.floor(sampleRate * windowSec));
  const rawActive: Array<{ start: number; end: number }> = [];

  for (let offset = 0; offset < samples.length; offset += windowSize) {
    const endIdx = Math.min(samples.length, offset + windowSize);
    let sumSq = 0;
    for (let i = offset; i < endIdx; i++) {
      const s = samples[i];
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / (endIdx - offset));
    if (rms >= threshold) {
      rawActive.push({
        start: offset / sampleRate,
        end: endIdx / sampleRate,
      });
    }
  }

  if (rawActive.length === 0) {
    return {
      segments: [],
      speechSec: 0,
      silenceSec: Math.round(totalSec * 10) / 10,
      speechRatio: 0,
    };
  }

  // Merge active frames separated by short pauses (< minPauseSec)
  const merged: Array<{ start: number; end: number }> = [{ ...rawActive[0] }];
  for (let i = 1; i < rawActive.length; i++) {
    const prev = merged[merged.length - 1];
    const curr = rawActive[i];
    if (curr.start - prev.end < minPauseSec) {
      prev.end = curr.end;
    } else {
      merged.push({ ...curr });
    }
  }

  const filtered = merged.filter((m) => m.end - m.start >= minSpeechSec);
  const segments: TranscriptSegment[] = filtered.map((m, idx) => ({
    startSec: Math.round(m.start * 100) / 100,
    endSec: Math.round(m.end * 100) / 100,
    text: `Speech segment #${idx + 1}`,
  }));

  const speechSec = filtered.reduce((sum, m) => sum + (m.end - m.start), 0);
  const roundedSpeech = Math.round(speechSec * 10) / 10;
  const roundedSilence = Math.round(Math.max(0, totalSec - speechSec) * 10) / 10;
  const speechRatio = totalSec > 0 ? Math.min(1, Math.max(0, Math.round((speechSec / totalSec) * 100) / 100)) : 0;

  return {
    segments,
    speechSec: roundedSpeech,
    silenceSec: roundedSilence,
    speechRatio,
  };
}

function parseTimestampSec(raw: string): number {
  const clean = raw.trim().replace(',', '.');
  const parts = clean.split(':').map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n))) return 0;
  if (parts.length === 3) {
    return parts[0] * 3600 + parts[1] * 60 + parts[2];
  }
  if (parts.length === 2) {
    return parts[0] * 60 + parts[1];
  }
  return parts[0] || 0;
}

/**
 * Parses imported .srt, .vtt, or plain .txt files offline into TranscriptSegment[] + joined text.
 */
export function parseSubtitleOrTextImport(rawContent: string): { text: string; segments: TranscriptSegment[] } {
  const normalized = rawContent.replace(/\uFEFF/g, '').replace(/\r\n/g, '\n').trim();
  if (!normalized) return { text: '', segments: [] };

  const timestampLineRegex = /(\d{1,2}:)?\d{2}:\d{2}[.,]\d{3}\s*-->\s*(\d{1,2}:)?\d{2}:\d{2}[.,]\d{3}/;
  if (!timestampLineRegex.test(normalized)) {
    return {
      text: normalized,
      segments: [{ startSec: 0, endSec: 0, text: normalized }],
    };
  }

  const lines = normalized.split('\n');
  const segments: TranscriptSegment[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i].trim();
    if (!line || line === 'WEBVTT' || /^\d+$/.test(line)) {
      i++;
      continue;
    }
    const tsMatch = line.match(
      /^((?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{3})\s*-->\s*((?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{3})/
    );
    if (tsMatch) {
      const startSec = parseTimestampSec(tsMatch[1]);
      const endSec = parseTimestampSec(tsMatch[2]);
      i++;
      const textLines: string[] = [];
      while (i < lines.length && lines[i].trim() !== '') {
        textLines.push(lines[i].trim());
        i++;
      }
      const cueText = textLines.join(' ').trim();
      if (cueText) {
        segments.push({ startSec, endSec, text: cueText });
      }
    } else {
      i++;
    }
  }

  const text = segments.map((s) => s.text).join(' ').trim();
  return { text, segments };
}
