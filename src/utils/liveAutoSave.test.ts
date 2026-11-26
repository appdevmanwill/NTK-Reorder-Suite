import test from 'node:test';
import assert from 'node:assert/strict';
import {
  findRecoverableDraft,
  getAutoSaveLocationInfo,
  LiveAutoSaveController,
} from './liveAutoSave.ts';

function withMockWindow(mockWin: Record<string, unknown> | undefined, fn: () => Promise<void>) {
  const prev = (globalThis as { window?: unknown }).window;
  if (mockWin === undefined) {
    delete (globalThis as { window?: unknown }).window;
  } else {
    (globalThis as { window?: unknown }).window = mockWin;
  }
  return fn().finally(() => {
    if (prev === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prev;
    }
  });
}

test('getAutoSaveLocationInfo reports Desktop, Android, and Browser paths clearly', async () => {
  await withMockWindow({}, async () => {
    const info = await getAutoSaveLocationInfo();
    assert.equal(info.mode, 'browser');
    assert.match(info.recordingsPath, /IndexedDB/i);
    assert.equal(info.canOpenFolder, false);
  });

  await withMockWindow(
    {
      ntkDesktop: {
        isDesktop: true,
        getAutoSaveInfo: async () => ({
          baseDir: 'C:\\Users\\Demo\\Documents\\NTK Reorder Suite',
          recordingsDir: 'C:\\Users\\Demo\\Documents\\NTK Reorder Suite\\Recordings',
          liveDir: 'C:\\Users\\Demo\\Documents\\NTK Reorder Suite\\Live-AutoSave',
          platform: 'win32',
          isPortableData: false,
          canChangeFolder: true,
        }),
      },
    },
    async () => {
      const info = await getAutoSaveLocationInfo();
      assert.equal(info.mode, 'desktop');
      assert.equal(info.recordingsPath, 'C:\\Users\\Demo\\Documents\\NTK Reorder Suite\\Recordings');
      assert.equal(info.canOpenFolder, true);
      assert.equal(info.canChangeFolder, true);
    }
  );
});

test('LiveAutoSaveController flushes chunks sequentially to disk and preserves edited flags', async () => {
  const events: string[] = [];
  let totalDiskBytes = 0;

  await withMockWindow(
    {
      ntkDesktop: {
        isDesktop: true,
        liveStart: async (p: { draftId: string }) => {
          events.push(`start:${p.draftId}`);
          return { ok: true };
        },
        liveAppend: async (p: { chunkBytes: Uint8Array; bookmarks: Array<{ note: string }> }) => {
          events.push(`append:${p.chunkBytes.length}`);
          totalDiskBytes += p.chunkBytes.length;
          return { ok: true, sizeBytes: totalDiskBytes, savedAt: 123456 };
        },
        liveUpdateMeta: async (p: { bookmarks: Array<{ note: string }> }) => {
          events.push(`meta:${p.bookmarks.map((b) => b.note).join(',')}`);
          return { ok: true };
        },
        liveFinalize: async (p: { title: string }) => {
          events.push(`finalize:${p.title}`);
          return { ok: true, savedFilePath: 'C:\\Docs\\NTK Reorder Suite\\Recordings\\final.webm' };
        },
      },
    },
    async () => {
      const ctrl = new LiveAutoSaveController({
        draftId: 'test_draft_1',
        title: 'Shift Handover',
        workerTag: 'Alex',
        folder: 'Meetings',
        mimeType: 'audio/webm',
        startedAt: 1000,
      });
      const started = await ctrl.start();
      assert.equal(started.diskBacked, true);

      const c1 = new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/webm' });
      const c2 = new Blob([new Uint8Array([4, 5, 6, 7])], { type: 'audio/webm' });
      const r1 = await ctrl.appendChunk(c1, {
        title: 'Shift Handover',
        workerTag: 'Alex',
        folder: 'Meetings',
        durationSec: 2,
        bookmarks: [{ id: 'b1', timeSec: 1, note: 'Initial note' }],
      });
      assert.equal(r1.diskBacked, true);
      assert.equal(r1.sizeBytes, 3);

      await ctrl.updateMetadata({
        bookmarks: [{ id: 'b1', timeSec: 1.5, note: 'Edited note' }],
      });

      const r2 = await ctrl.appendChunk(c2, {
        title: 'Shift Handover',
        workerTag: 'Alex',
        folder: 'Meetings',
        durationSec: 4,
        bookmarks: [{ id: 'b1', timeSec: 1.5, note: 'Edited note' }],
      });
      assert.equal(r2.sizeBytes, 7);

      const fin = await ctrl.finalize(new Blob([new Uint8Array(7)], { type: 'audio/webm' }), {
        title: 'Shift Handover',
        workerTag: 'Alex',
        folder: 'Meetings',
        durationSec: 4,
        bookmarks: [{ id: 'b1', timeSec: 1.5, note: 'Edited note' }],
      });
      assert.equal(fin.savedFilePath, 'C:\\Docs\\NTK Reorder Suite\\Recordings\\final.webm');
      assert.deepEqual(events, [
        'start:test_draft_1',
        'append:3',
        'meta:Edited note',
        'append:4',
        'finalize:Shift Handover',
      ]);
    }
  );
});

test('findRecoverableDraft recovers unfinished disk recordings even if IndexedDB is unavailable', async () => {
  await withMockWindow(
    {
      ntkDesktop: {
        isDesktop: true,
        liveListRecovery: async () => [
          {
            draftId: 'power_loss_99',
            title: 'Board Call',
            workerTag: 'Sam',
            folder: 'Meetings',
            mimeType: 'audio/webm',
            startedAt: 1000,
            updatedAt: 5000,
            durationSec: 14,
            sizeBytes: 84000,
            audioPath: 'C:\\Docs\\NTK Reorder Suite\\Live-AutoSave\\LIVE_power_loss_99.webm',
            bookmarks: [{ id: 'f1', timeSec: 6.5, note: 'Budget approved' }],
          },
        ],
      },
    },
    async () => {
      const recovered = await findRecoverableDraft();
      assert.ok(recovered);
      assert.equal(recovered.source, 'disk');
      assert.equal(recovered.draftId, 'power_loss_99');
      assert.equal(recovered.bookmarks[0]?.note, 'Budget approved');
    }
  );
});
