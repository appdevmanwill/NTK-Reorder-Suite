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

test('userPreferencesStore persists V2 format, EQ style, visualizer style, VOX, delete choice, and panels', () => {
  withMockLocalStorage(() => {
    const initial = loadUserPreferences();
    assert.equal(initial.recordingFormat, 'mp3');
    assert.equal(initial.recordingBitrateKbps, 128);
    assert.equal(initial.eqStyle, 'knobs');
    assert.equal(initial.visualizerStyle, 'waveform');
    assert.equal(initial.voxAutoPauseEnabled, false);
    assert.equal(initial.deleteBehavior, 'ask');
    assert.equal(initial.eqSettings.autoNormalizerEnabled, true);

    const customEq = createStudioPreset('broadcast', {
      headphoneMonitor: true,
      monitorVolume: 1.05,
      inputGain: 1.4,
      autoNormalizerEnabled: false,
    });
    customEq.bands[3].gain = 4.5;

    saveUserPreferences({
      ...initial,
      recordingFormat: 'wav',
      recordingBitrateKbps: 192,
      eqStyle: 'curve',
      visualizerStyle: 'spectrum',
      voxAutoPauseEnabled: true,
      voxSilenceDelaySec: 6,
      deleteBehavior: 'app-and-disk',
      compactMode: true,
      alwaysOnTop: true,
      defaultFolder: 'Meetings',
      workerTag: 'Sarah',
      selectedDeviceId: 'mic-usb-1',
      liveDictationEnabled: true,
      playbackRate: 1.5,
      eqSettings: customEq,
      panels: {
        volumeBar: true,
        sessionDetails: true,
        equalizer: true,
        liveMixer: true,
        library: false,
      },
    });

    const reloaded = loadUserPreferences();
    assert.equal(reloaded.recordingFormat, 'wav');
    assert.equal(reloaded.recordingBitrateKbps, 192);
    assert.equal(reloaded.eqStyle, 'curve');
    assert.equal(reloaded.visualizerStyle, 'spectrum');
    assert.equal(reloaded.voxAutoPauseEnabled, true);
    assert.equal(reloaded.voxSilenceDelaySec, 6);
    assert.equal(reloaded.deleteBehavior, 'app-and-disk');
    assert.equal(reloaded.compactMode, true);
    assert.equal(reloaded.alwaysOnTop, true);
    assert.equal(reloaded.panels.library, false);
    assert.equal(reloaded.panels.liveMixer, true);
    assert.equal(reloaded.eqSettings.bands[3].gain, 4.5);

    const updated = updateUserPreferences({ recordingFormat: 'webm' });
    assert.equal(updated.recordingFormat, 'webm');
    assert.equal(loadUserPreferences().recordingFormat, 'webm');
    assert.equal(loadUserPreferences().defaultFolder, 'Meetings');
  });
});

test('normalizeUserPreferences recovers safely from invalid values', () => {
  const sanitized = normalizeUserPreferences({
    recordingFormat: 'flac' as unknown as 'mp3',
    recordingBitrateKbps: 999 as unknown as 128,
    eqStyle: 'invalid' as unknown as 'knobs',
    visualizerStyle: 'invalid' as unknown as 'waveform',
    deleteBehavior: 'bogus' as unknown as 'ask',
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
  assert.equal(sanitized.recordingBitrateKbps, 128);
  assert.equal(sanitized.eqStyle, 'knobs');
  assert.equal(sanitized.visualizerStyle, 'waveform');
  assert.equal(sanitized.deleteBehavior, 'ask');
  assert.equal(sanitized.playbackRate, 1);
  assert.equal(sanitized.defaultFolder, 'General');
  assert.equal(sanitized.eqSettings.inputGain, 3.0);
  assert.equal(sanitized.eqSettings.noiseGateThreshold, -20);
  assert.equal(sanitized.eqSettings.monitorVolume, 1.2);
});
