import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanTranscriptGrammar,
  composeFormalEmailOffline,
  detectSpeechSegmentsOffline,
  extractActionItems,
  parseSubtitleOrTextImport,
  runOfflineRuleAction,
  summarizeTranscriptOffline,
} from './offlineNotesEngine';

test('cleanTranscriptGrammar strips fillers, repeated stutters, and fixes capitalization', () => {
  const dirty = 'um we we need to uh, uh, confirm the order order today. you know i think it works';
  const cleaned = cleanTranscriptGrammar(dirty);
  assert.equal(cleaned.includes('uh'), false);
  assert.equal(cleaned.includes('you know'), false);
  assert.match(cleaned, /I think it works\.$/);
  assert.equal(/\border\s+order\b/i.test(cleaned), false);
});

test('extractActionItems finds checklist items and deadline hints offline', () => {
  const text =
    'Good morning team. We need to finalize the reorder sheet by Thursday at 3 PM. The warehouse is painted blue. Please email Sarah tomorrow.';
  const out = extractActionItems(text, [{ id: 'b1', timeSec: 12, note: 'Follow up with vendor by Friday' }]);
  assert.match(out, /- \[ \] We need to finalize the reorder sheet/);
  assert.match(out, /\(Due: by Thursday at 3 PM\)/);
  assert.match(out, /- \[ \] Please email Sarah tomorrow/);
  assert.match(out, /- \[ \] Follow up with vendor by Friday/);
  assert.equal(out.includes('painted blue'), false);

  assert.equal(
    extractActionItems('The sky was clear and calm.'),
    'No explicit action items or follow-up tasks were detected in this transcript.'
  );
});

test('summarizeTranscriptOffline extracts key bullet points offline', () => {
  const text =
    'Good morning everyone. Today the supplier budget of $4200 was approved and shipment is confirmed for Wednesday. ' +
    'We also checked the weather outside. Remember to prepare the Q4 inventory sheet before Friday.';
  const summary = summarizeTranscriptOffline(text, {
    bookmarks: [{ id: 'bm1', timeSec: 5, note: 'Approved $4200 budget' }],
  });
  const lines = summary.split('\n');
  assert.ok(lines.length >= 3 && lines.length <= 5);
  assert.ok(lines.every((l) => l.startsWith('• ')));
  assert.match(summary, /\$4200/);
});

test('composeFormalEmailOffline formats subject, bullets, next steps, and signature', () => {
  const email = composeFormalEmailOffline(
    'Shipping is confirmed for Wednesday. Please send the signed invoice by Friday.',
    { title: 'Vendor Sync', workerTag: 'Alex' }
  );
  assert.match(email, /^Subject: Update — Vendor Sync/);
  assert.match(email, /Next Steps:/);
  assert.match(email, /- \[ \] Please send the signed invoice/);
  assert.match(email, /Alex$/);
});

test('runOfflineRuleAction routes built-in and custom instructions deterministically', () => {
  const sample = 'um please update the pricing sheet by Friday. We confirmed 12 units.';
  assert.match(runOfflineRuleAction('grammar', '', sample), /^Please update/);
  assert.match(runOfflineRuleAction('actions', '', sample), /- \[ \] Please update/);
  assert.match(runOfflineRuleAction('summary', '', sample), /^• /);
  assert.match(runOfflineRuleAction('email', '', sample), /^Subject: Update/);
  assert.match(
    runOfflineRuleAction('custom_1', 'Find follow-up tasks', sample),
    /- \[ \] Please update/
  );
  assert.match(
    runOfflineRuleAction('custom_2', 'Word report', sample),
    /Offline metrics:/
  );
});

test('detectSpeechSegmentsOffline identifies spoken windows vs silence accurately', () => {
  const sr = 1000;
  const buf = new Float32Array(4000); // 4 seconds
  // Speech burst 1: 0.5s -> 1.5s
  for (let i = 500; i < 1500; i++) buf[i] = 0.25;
  // Silence gap 1.5s -> 2.5s
  // Speech burst 2: 2.5s -> 3.5s
  for (let i = 2500; i < 3500; i++) buf[i] = 0.3;

  const vad = detectSpeechSegmentsOffline(buf, sr, {
    threshold: 0.02,
    minSpeechSec: 0.35,
    minPauseSec: 0.45,
  });
  assert.equal(vad.segments.length, 2);
  assert.equal(vad.segments[0].text, 'Speech segment #1');
  assert.equal(vad.segments[1].text, 'Speech segment #2');
  assert.ok(vad.speechSec >= 1.8 && vad.speechSec <= 2.2);
  assert.ok(vad.silenceSec >= 1.8 && vad.silenceSec <= 2.2);
  assert.ok(vad.speechRatio >= 0.45 && vad.speechRatio <= 0.55);
});

test('parseSubtitleOrTextImport handles SRT, VTT, and plain text offline', () => {
  const srt = `1\n00:00:01,500 --> 00:00:04,200\nHello team.\n\n2\n00:00:05,000 --> 00:00:07,000\nMeeting started.\n`;
  const parsedSrt = parseSubtitleOrTextImport(srt);
  assert.equal(parsedSrt.segments.length, 2);
  assert.equal(parsedSrt.segments[0].startSec, 1.5);
  assert.equal(parsedSrt.segments[1].endSec, 7);
  assert.equal(parsedSrt.text, 'Hello team. Meeting started.');

  const vtt = `WEBVTT\n\n00:01.250 --> 00:03.500\nFirst cue\n`;
  const parsedVtt = parseSubtitleOrTextImport(vtt);
  assert.equal(parsedVtt.segments.length, 1);
  assert.equal(parsedVtt.segments[0].startSec, 1.25);

  const txt = parseSubtitleOrTextImport('Plain office note.');
  assert.equal(txt.text, 'Plain office note.');
  assert.equal(txt.segments.length, 1);
});
