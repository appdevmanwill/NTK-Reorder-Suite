import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseTimestampInput,
  removeBookmark,
  updateBookmark,
  upsertBookmark,
} from './bookmarkUtils.ts';

test('parseTimestampInput handles mm:ss, h:mm:ss, decimals, numeric seconds, and clamping', () => {
  assert.equal(parseTimestampInput('01:15', 300), 75);
  assert.equal(parseTimestampInput('0:08.5', 300), 8.5);
  assert.equal(parseTimestampInput('1:02:03', 5000), 3723);
  assert.equal(parseTimestampInput('42.4', 300), 42.4);
  assert.equal(parseTimestampInput('10:00', 120), 120);
  assert.equal(parseTimestampInput('bad', 120), null);
  assert.equal(parseTimestampInput('01:75', 120), null);
  assert.equal(parseTimestampInput('-5', 120), null);
  assert.equal(parseTimestampInput('', 120), null);
});

test('upsertBookmark, updateBookmark, and removeBookmark keep moment flags sorted and editable', () => {
  let list = upsertBookmark([], { id: 'b2', timeSec: 25, note: 'Second point' });
  list = upsertBookmark(list, { id: 'b1', timeSec: 5.4, note: 'First point' });
  assert.deepEqual(
    list.map((b) => b.id),
    ['b1', 'b2']
  );

  // Edit note and move timestamp past b2 so sort order updates
  list = updateBookmark(list, 'b1', { note: '  Updated intro  ', timeSec: 40 }, 100);
  assert.deepEqual(
    list.map((b) => [b.id, b.timeSec, b.note]),
    [
      ['b2', 25, 'Second point'],
      ['b1', 40, 'Updated intro'],
    ]
  );

  // Blank note retains existing note instead of wiping it
  list = updateBookmark(list, 'b2', { note: '   ' }, 100);
  assert.equal(list[0].note, 'Second point');

  list = removeBookmark(list, 'b2');
  assert.deepEqual(
    list.map((b) => b.id),
    ['b1']
  );
});
