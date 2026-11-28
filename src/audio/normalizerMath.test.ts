import test from 'node:test';
import assert from 'node:assert/strict';
import { createNormalizerState, stepAutoNormalizer } from './normalizerMath.ts';

test('auto-normalizer boosts consistently quiet speech smoothly toward target level', () => {
  const state = createNormalizerState();
  let last = stepAutoNormalizer(state, -30, { enabled: true, targetDb: -18, dtSec: 0.05 });
  for (let i = 0; i < 60; i++) {
    last = stepAutoNormalizer(state, -30, { enabled: true, targetDb: -18, dtSec: 0.05 });
  }
  assert.equal(last.active, true);
  assert.ok(last.gainDb > 6, `Expected positive boost for -30 dB input, got ${last.gainDb} dB`);
  assert.ok(last.targetGain > 2.0 && last.targetGain <= 3.2);
});

test('auto-normalizer attenuates loud input without exceeding bounds', () => {
  const state = createNormalizerState();
  let last = stepAutoNormalizer(state, -6, { enabled: true, targetDb: -18, dtSec: 0.05 });
  for (let i = 0; i < 60; i++) {
    last = stepAutoNormalizer(state, -6, { enabled: true, targetDb: -18, dtSec: 0.05 });
  }
  assert.ok(last.gainDb <= -8 && last.gainDb >= -9.1, `Expected attenuation near -9 dB, got ${last.gainDb}`);
  assert.ok(last.targetGain < 0.45);
});

test('auto-normalizer ignores deep room silence so noise floor is never boosted', () => {
  const state = createNormalizerState();
  for (let i = 0; i < 40; i++) {
    const res = stepAutoNormalizer(state, -58, { enabled: true, targetDb: -18, dtSec: 0.05 });
    assert.equal(res.active, false);
    assert.ok(res.targetGain <= 1.05);
  }
});
