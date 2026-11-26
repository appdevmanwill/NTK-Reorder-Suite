import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractFourStemsFromGradioPayload,
  isAllowedStemProxyUrl,
  normalizeGradioSpaceBaseUrl,
  parseGradioSseOutput,
} from './gradioDemucs';

test('normalizeGradioSpaceBaseUrl strips Gradio API paths and blocks SSRF/HTTP', () => {
  const ok = normalizeGradioSpaceBaseUrl('https://abidlabs-music-separation.hf.space/gradio_api/call/predict');
  assert.equal(ok.valid, true);
  assert.equal(ok.baseUrl, 'https://abidlabs-music-separation.hf.space');

  const v3 = normalizeGradioSpaceBaseUrl('https://akhaliq-demucs.hf.space/api/predict/');
  assert.equal(v3.valid, true);
  assert.equal(v3.baseUrl, 'https://akhaliq-demucs.hf.space');

  assert.equal(normalizeGradioSpaceBaseUrl('http://localhost:7860').valid, false);
  assert.equal(normalizeGradioSpaceBaseUrl('https://169.254.169.254/latest').valid, false);
});

test('isAllowedStemProxyUrl allows hf.space and configured hosts while blocking arbitrary third-party hosts', () => {
  assert.equal(
    isAllowedStemProxyUrl('https://abidlabs-music-separation.hf.space/gradio_api/file=/tmp/vocals.wav').valid,
    true
  );
  assert.equal(
    isAllowedStemProxyUrl('https://evil.example.com/file.wav', []).valid,
    false
  );
  assert.equal(
    isAllowedStemProxyUrl('https://my-demucs.example.org/out/vocals.wav', ['https://my-demucs.example.org/api']).valid,
    true
  );
});

test('parseGradioSseOutput parses Gradio 4/5 complete and error SSE streams cleanly', () => {
  const sseOk = [
    'event: generating',
    'data: null',
    '',
    'event: complete',
    'data: [{"path":"/tmp/drums.wav"},{"path":"/tmp/vocals.wav"},{"path":"/tmp/bass.wav"},{"path":"/tmp/other.wav"}]',
  ].join('\n');

  const parsedOk = parseGradioSseOutput(sseOk);
  assert.equal(parsedOk.status, 'complete');
  assert.ok(Array.isArray(parsedOk.data));

  const sseErr = 'event: error\ndata: GPU queue full\n';
  const parsedErr = parseGradioSseOutput(sseErr);
  assert.equal(parsedErr.status, 'error');
  assert.equal(parsedErr.errorMessage, 'GPU queue full');
});

test('extractFourStemsFromGradioPayload maps 4 stems by keyword or named keys', () => {
  const base = 'https://abidlabs-music-separation.hf.space';
  const fromArray = extractFourStemsFromGradioPayload(
    [
      { path: '/tmp/out/drums.wav' },
      { path: '/tmp/out/bass.wav' },
      { path: '/tmp/out/other.wav' },
      { path: '/tmp/out/vocals.wav' },
    ],
    base
  );
  assert.ok(fromArray);
  assert.equal(fromArray.vocalsUrl, `${base}/gradio_api/file=/tmp/out/vocals.wav`);
  assert.equal(fromArray.drumsUrl, `${base}/gradio_api/file=/tmp/out/drums.wav`);
  assert.equal(fromArray.bassUrl, `${base}/gradio_api/file=/tmp/out/bass.wav`);
  assert.equal(fromArray.otherUrl, `${base}/gradio_api/file=/tmp/out/other.wav`);

  const fromNamed = extractFourStemsFromGradioPayload(
    {
      vocals: 'https://cdn.huggingface.co/v.wav',
      drums: 'https://cdn.huggingface.co/d.wav',
      bass: 'https://cdn.huggingface.co/b.wav',
      other: 'https://cdn.huggingface.co/o.wav',
    },
    base
  );
  assert.ok(fromNamed);
  assert.equal(fromNamed.vocalsUrl, 'https://cdn.huggingface.co/v.wav');
  assert.equal(fromNamed.otherUrl, 'https://cdn.huggingface.co/o.wav');
  assert.equal(fromNamed.stemCount, 4);

  const fromSixStem = extractFourStemsFromGradioPayload(
    [
      { path: '/tmp/out/vocals.wav' },
      { path: '/tmp/out/drums.wav' },
      { path: '/tmp/out/bass.wav' },
      { path: '/tmp/out/piano.wav' },
      { path: '/tmp/out/guitar.wav' },
      { path: '/tmp/out/other.wav' },
    ],
    base
  );
  assert.ok(fromSixStem);
  assert.equal(fromSixStem.stemCount, 6);
  assert.equal(fromSixStem.pianoUrl, `${base}/gradio_api/file=/tmp/out/piano.wav`);
  assert.equal(fromSixStem.guitarUrl, `${base}/gradio_api/file=/tmp/out/guitar.wav`);
});
