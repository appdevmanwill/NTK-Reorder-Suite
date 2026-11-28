import test from 'node:test';
import assert from 'node:assert/strict';
import { createVoxState, stepVoxAutoPause } from './voxMath.ts';

test('VOX auto-pauses after configured silence delay and resumes when sound returns', () => {
  const state = createVoxState();

  // 3.5 seconds of silence with 4s threshold -> still recording
  for (let i = 0; i < 35; i++) {
    const res = stepVoxAutoPause(state, -55, {
      enabled: true,
      manualPaused: false,
      thresholdDb: -44,
      silenceDelaySec: 4,
      dtSec: 0.1,
    });
    assert.equal(res.status, 'recording');
    assert.equal(res.changed, false);
  }

  // Push past 4.0 seconds -> triggers auto-pause
  let pausedEvent = false;
  for (let i = 0; i < 10; i++) {
    const res = stepVoxAutoPause(state, -55, {
      enabled: true,
      manualPaused: false,
      thresholdDb: -44,
      silenceDelaySec: 4,
      dtSec: 0.1,
    });
    if (res.action === 'auto-pause') pausedEvent = true;
  }
  assert.equal(pausedEvent, true);
  assert.equal(state.status, 'auto-paused');

  // Sound returns above hysteresis (-44 + 3.5 = -40.5 -> -30 dB passes easily)
  const resumed = stepVoxAutoPause(state, -30, {
    enabled: true,
    manualPaused: false,
    thresholdDb: -44,
    silenceDelaySec: 4,
    dtSec: 0.1,
  });
  assert.equal(resumed.action, 'auto-resume');
  assert.equal(resumed.status, 'recording');
});

test('VOX never triggers when disabled or manually paused', () => {
  const state = createVoxState();
  for (let i = 0; i < 80; i++) {
    const res = stepVoxAutoPause(state, -60, {
      enabled: false,
      manualPaused: false,
      thresholdDb: -44,
      silenceDelaySec: 2,
      dtSec: 0.1,
    });
    assert.equal(res.action, 'none');
    assert.equal(res.status, 'recording');
  }

  for (let i = 0; i < 80; i++) {
    const res = stepVoxAutoPause(state, -60, {
      enabled: true,
      manualPaused: true,
      thresholdDb: -44,
      silenceDelaySec: 2,
      dtSec: 0.1,
    });
    assert.equal(res.action, 'none');
  }
});
