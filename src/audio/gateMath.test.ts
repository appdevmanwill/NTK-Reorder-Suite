import test from 'node:test';
import assert from 'node:assert/strict';
import { createGateState, stepSmoothNoiseGate } from './gateMath.ts';

test('disabled gate always stays transparent at 1.0', () => {
  const state = createGateState();
  const res = stepSmoothNoiseGate(state, -60, {
    enabled: false,
    thresholdDb: -48,
    dtSec: 0.025,
  });
  assert.equal(res.targetGain, 1.0);
  assert.equal(res.isOpen, true);
});

test('gate opens on speech, stays open across brief 40ms syllable gaps, and closes smoothly on sustained silence', () => {
  const state = createGateState();

  // Sustained speech above -50 dB opens gate quickly
  let last = stepSmoothNoiseGate(state, -24, {
    enabled: true,
    thresholdDb: -50,
    dtSec: 0.025,
  });
  last = stepSmoothNoiseGate(state, -24, {
    enabled: true,
    thresholdDb: -50,
    dtSec: 0.025,
  });
  assert.equal(last.isOpen, true);
  assert.equal(last.targetGain, 1.0);

  // Brief 50ms silence (2 ticks of 25ms) between words must NOT slam gate shut
  for (let i = 0; i < 2; i++) {
    last = stepSmoothNoiseGate(state, -62, {
      enabled: true,
      thresholdDb: -50,
      dtSec: 0.025,
    });
  }
  assert.equal(last.isOpen, true);
  assert.equal(last.targetGain, 1.0);

  // Sustained silence (> 600ms) closes smoothly to gentle floor 0.22
  for (let i = 0; i < 30; i++) {
    last = stepSmoothNoiseGate(state, -65, {
      enabled: true,
      thresholdDb: -50,
      dtSec: 0.025,
    });
  }
  assert.equal(last.isOpen, false);
  assert.equal(last.targetGain, 0.22);

  // New speech re-opens cleanly
  for (let i = 0; i < 2; i++) {
    last = stepSmoothNoiseGate(state, -22, {
      enabled: true,
      thresholdDb: -50,
      dtSec: 0.025,
    });
  }
  assert.equal(last.isOpen, true);
  assert.equal(last.targetGain, 1.0);
});
