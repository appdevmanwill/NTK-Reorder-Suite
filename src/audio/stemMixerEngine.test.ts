import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_STEM_LEVELS,
  isStemMixModified,
  levelToSurgicalDb,
  normalizeStemLevels,
  SOUND_CHANNELS,
  SOUND_MIX_PRESETS,
} from './stemMixerEngine';

test('SOUND_CHANNELS exposes all 8 individual sound controls requested by user', () => {
  const keys = SOUND_CHANNELS.map((c) => c.key);
  assert.deepEqual(keys, [
    'leadVoice',
    'backupVoice',
    'drums',
    'bass',
    'keyboard',
    'trumpet',
    'guitar',
    'other',
  ]);
});

test('normalizeStemLevels upgrades legacy 4-stem saved records cleanly and clamps out-of-range values', () => {
  const legacy = normalizeStemLevels({ vocals: 0.6, drums: 0.25, bass: 1.2, other: 0.8 });
  assert.equal(legacy.leadVoice, 0.6);
  assert.equal(legacy.backupVoice, 0.6);
  assert.equal(legacy.drums, 0.25);
  assert.equal(legacy.bass, 1.2);
  assert.equal(legacy.keyboard, 0.8);
  assert.equal(legacy.trumpet, 0.8);
  assert.equal(legacy.guitar, 0.8);
  assert.equal(legacy.other, 0.8);

  const clamped = normalizeStemLevels({ trumpet: -5, drums: 9 });
  assert.equal(clamped.trumpet, 0);
  assert.equal(clamped.drums, 1.6);
});

test('levelToSurgicalDb stays transparent (0 dB) at 100%, cuts cleanly down to -26 dB, and boosts gently above 100%', () => {
  assert.equal(levelToSurgicalDb(1), 0);
  assert.equal(levelToSurgicalDb(0), -26);
  assert.ok(levelToSurgicalDb(0.25) < -12 && levelToSurgicalDb(0.25) > -18);
  assert.ok(levelToSurgicalDb(1.5) > 4 && levelToSurgicalDb(1.5) <= 6);
});

test('isStemMixModified and quick reduction presets target individual instruments cleanly', () => {
  assert.equal(isStemMixModified(DEFAULT_STEM_LEVELS), false);

  const reduceTrumpet = SOUND_MIX_PRESETS.find((p) => p.id === 'reduce-trumpet');
  assert.ok(reduceTrumpet);
  assert.equal(isStemMixModified(reduceTrumpet.levels), true);
  assert.equal(reduceTrumpet.levels.trumpet, 0.2);
  assert.equal(reduceTrumpet.levels.leadVoice, 1);
  assert.equal(reduceTrumpet.levels.drums, 1);
  assert.equal(reduceTrumpet.levels.keyboard, 1);

  const reduceBackup = SOUND_MIX_PRESETS.find((p) => p.id === 'reduce-backup');
  assert.ok(reduceBackup);
  assert.equal(reduceBackup.levels.backupVoice, 0.15);
  assert.equal(reduceBackup.levels.leadVoice, 1);
});
