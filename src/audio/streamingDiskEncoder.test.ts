import test from 'node:test';
import assert from 'node:assert/strict';
import { buildWavHeader, StreamingDiskEncoder } from './streamingDiskEncoder.ts';

test('StreamingDiskEncoder produces valid incremental WAV stream + header patch', async () => {
  const enc = new StreamingDiskEncoder({ format: 'wav', sampleRate: 16000 });
  const header = await enc.init();
  assert.ok(header);
  assert.equal(header.length, 44);
  assert.equal(String.fromCharCode(...header.slice(0, 4)), 'RIFF');
  assert.equal(String.fromCharCode(...header.slice(8, 12)), 'WAVE');

  const samples = new Float32Array(8000).fill(0.25);
  enc.pushFloatSamples(samples);
  const res = await enc.finish();
  assert.ok(res.wavHeaderPatch);
  assert.equal(res.wavHeaderPatch.dataByteLength, 16000);
  const patched = buildWavHeader(res.wavHeaderPatch.dataByteLength, 16000, 1);
  const view = new DataView(patched.buffer);
  assert.equal(view.getUint32(4, true), 36 + 16000);
  assert.equal(view.getUint32(40, true), 16000);
});

test('StreamingDiskEncoder encodes MP3 chunks incrementally without holding full audio in memory', async () => {
  const enc = new StreamingDiskEncoder({ format: 'mp3', sampleRate: 44100, bitrateKbps: 96 });
  await enc.init();
  const frame = new Float32Array(44100);
  for (let i = 0; i < frame.length; i++) {
    frame[i] = Math.sin((2 * Math.PI * 440 * i) / 44100) * 0.4;
  }
  const emitted: Uint8Array[] = [];
  for (let pass = 0; pass < 4; pass++) {
    const chunk = enc.pushFloatSamples(frame);
    if (chunk) emitted.push(chunk);
  }
  const done = await enc.finish();
  if (done.tailBytes) emitted.push(done.tailBytes);
  const totalBytes = emitted.reduce((s, a) => s + a.byteLength, 0);
  assert.ok(totalBytes > 10000, `Expected incremental MP3 bytes, got ${totalBytes}`);
});
