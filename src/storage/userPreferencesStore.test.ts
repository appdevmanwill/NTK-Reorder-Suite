import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createDefaultUserPreferences,
  loadUserPreferences,
  normalizeUserPreferences,
  saveUserPreferences,
  updateUserPreferences,
} from './userPreferencesStore.ts';
import { createStudioPreset } from '../audio/audioMath.ts';

function withMockLocalStorage(fn: () => void) {
  const store = new Map<string, string>();
  const prevWin = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    },
  };
  try {
    fn();
  } finally {
    if (prevWin === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWin;
    }
  }
}

test('userPreferencesStore persists recording format, EQ, mic, folder, and playback speed', () => {
  withMockLocalStorage(() => {
    const initial = loadUserPreferences();
    assert.equal(initial.recordingFormat, 'mp3');
    assert.equal(initial.defaultFolder, 'General');
    assert.equal(initial.playbackRate, 1);

    const customEq = createStudioPreset('broadcast', {
      headphoneMonitor: true,
      monitorVolume: 1.05,
      inputGain: 1.4,
    });
    customEq.bands[3].gain = 4.5;

    saveUserPreferences({
      ...initial,
      recordingFormat: 'wav',
      defaultFolder: 'Meetings',
      workerTag: 'Sarah',
      selectedDeviceId: 'mic-usb-1',
      liveDictationEnabled: true,
      playbackRate: 1.5,
      eqSettings: customEq,
    });

    const reloaded = loadUserPreferences();
    assert.equal(reloaded.recordingFormat, 'wav');
    assert.equal(reloaded.defaultFolder, 'Meetings');
    assert.equal(reloaded.workerTag, 'Sarah');
    assert.equal(reloaded.selectedDeviceId, 'mic-usb-1');
    assert.equal(reloaded.liveDictationEnabled, true);
    assert.equal(reloaded.playbackRate, 1.5);
    assert.equal(reloaded.eqSettings.preset, 'broadcast');
    assert.equal(reloaded.eqSettings.headphoneMonitor, true);
    assert.equal(reloaded.eqSettings.monitorVolume, 1.05);
    assert.equal(reloaded.eqSettings.inputGain, 1.4);
    assert.equal(reloaded.eqSettings.bands[3].gain, 4.5);

    const updated = updateUserPreferences({ recordingFormat: 'webm' });
    assert.equal(updated.recordingFormat, 'webm');
    assert.equal(loadUserPreferences().recordingFormat, 'webm');
    assert.equal(loadUserPreferences().defaultFolder, 'Meetings');
  });
});

test('normalizeUserPreferences recovers safely from invalid values and corrupt JSON', () => {
  const sanitized = normalizeUserPreferences({
    recordingFormat: 'flac' as unknown as 'mp3',
    playbackRate: 99,
    defaultFolder: 'Unknown' as unknown as 'General',
    eqSettings: {
      ...createDefaultUserPreferences().eqSettings,
      inputGain: 99,
      noiseGateThreshold: -2,
      monitorVolume: 5,
    },
  });

  assert.equal(sanitized.recordingFormat, 'mp3');
  assert.equal(sanitized.playbackRate, 1);
  assert.equal(sanitized.defaultFolder, 'General');
  assert.equal(sanitized.eqSettings.inputGain, 3.0);
  assert.equal(sanitized.eqSettings.noiseGateThreshold, -20);
  assert.equal(sanitized.eqSettings.monitorVolume, 1.2);
});
