import test from 'node:test';
import assert from 'node:assert/strict';
import { formatChapterList, searchSpokenWordsInRecording } from './wordSearch.ts';

test('searchSpokenWordsInRecording interpolates word start timestamps inside segments and bookmarks', () => {
  const matches = searchSpokenWordsInRecording(
    {
      durationSec: 120,
      transcriptText: 'Opening check. Please confirm the Wednesday budget and ship the reorder pallet.',
      transcriptSegments: [
        {
          startSec: 10,
          endSec: 20,
          speaker: 'Speaker 1',
          text: 'Opening check. Please confirm the Wednesday budget and ship the reorder pallet.',
        },
      ],
      bookmarks: [{ id: 'bm_1', timeSec: 45, note: 'Confirm Wednesday invoice' }],
    },
    'wednesday'
  );

  assert.equal(matches.length, 2);
  assert.equal(matches[0].source, 'transcript');
  assert.ok(matches[0].timeSec > 13 && matches[0].timeSec < 17, `Expected ~14s offset, got ${matches[0].timeSec}`);
  assert.equal(matches[0].speaker, 'Speaker 1');
  assert.equal(matches[1].source, 'bookmark');
  assert.equal(matches[1].timeSec, 45);
});

test('formatChapterList orders bookmarks chronologically', () => {
  const out = formatChapterList({
    title: '6h Marathon',
    bookmarks: [
      { id: '2', timeSec: 3665, note: 'Part two' },
      { id: '1', timeSec: 12, note: 'Intro' },
    ],
  });
  assert.match(out, /00:12 Intro\n01:01:05 Part two/);
});
