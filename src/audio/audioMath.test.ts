import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clampEqGain,
  createStudioPreset,
  detectSilenceBounds,
  encodePcmToWav,
  formatDuration,
  formatSrtTimestamp,
  planAudioChunks,
} from './audioMath';

test('formatDuration and formatSrtTimestamp format cleanly', () => {
  assert.equal(formatDuration(0), '00:00');
  assert.equal(formatDuration(75), '01:15');
  assert.equal(formatDuration(3665), '01:01:05');
  assert.equal(formatSrtTimestamp(62.45), '00:01:02,450');
});

test('encodePcmToWav produces valid RIFF/WAVE header and exact byte size for mono and stereo', () => {
  const samples = new Float32Array([0, 0.5, -0.5, 1.0, -1.0]);
  const wav = encodePcmToWav(samples, 16000);
  assert.equal(wav.byteLength, 44 + samples.length * 2);
  const riff = String.fromCharCode(wav[0], wav[1], wav[2], wav[3]);
  const wave = String.fromCharCode(wav[8], wav[9], wav[10], wav[11]);
  assert.equal(riff, 'RIFF');
  assert.equal(wave, 'WAVE');
  const monoView = new DataView(wav.buffer);
  assert.equal(monoView.getUint16(22, true), 1);

  const left = new Float32Array([0.2, -0.4, 0.8, 0]);
  const right = new Float32Array([-0.2, 0.4, -0.8, 0]);
  const stereoWav = encodePcmToWav([left, right], 44100);
  assert.equal(stereoWav.byteLength, 44 + left.length * 4);
  const stereoView = new DataView(stereoWav.buffer);
  assert.equal(stereoView.getUint16(22, true), 2);
  assert.equal(stereoView.getUint32(24, true), 44100);
  assert.equal(stereoView.getUint16(32, true), 4);
});

test('detectSilenceBounds trims leading and trailing dead air accurately', () => {
  const sampleRate = 1000;
  const buf = new Float32Array(5000); // 5 seconds
  // Loud speech between 1.5s and 3.5s
  for (let i = 1500; i < 3500; i++) {
    buf[i] = 0.4;
  }
  const bounds = detectSilenceBounds(buf, sampleRate, 0.02);
  assert.ok(bounds.startSec >= 1.3 && bounds.startSec <= 1.5, `Unexpected startSec: ${bounds.startSec}`);
  assert.ok(bounds.endSec >= 3.5 && bounds.endSec <= 3.7, `Unexpected endSec: ${bounds.endSec}`);
});

test('planAudioChunks splits long recordings into <15 MB segments', () => {
  const chunks = planAudioChunks(1000, 360);
  assert.equal(chunks.length, 3);
  assert.deepEqual(chunks[0], { index: 0, startSec: 0, endSec: 360 });
  assert.deepEqual(chunks[1], { index: 1, startSec: 360, endSec: 720 });
  assert.deepEqual(chunks[2], { index: 2, startSec: 720, endSec: 1000 });
});

test('EQ presets initialize 7 bands and clamp out-of-range gain values', () => {
  const voice = createStudioPreset('office-voice');
  assert.equal(voice.bands.length, 7);
  assert.equal(clampEqGain(25), 12);
  assert.equal(clampEqGain(-30), -18);
});
