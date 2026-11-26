import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatMicPermissionError,
  isCapacitorNative,
  isElectronDesktop,
  isNativeApp,
} from './nativeBridge.ts';

function withMockWindow(mockWin: Record<string, unknown> | undefined, fn: () => void) {
  const prev = (globalThis as { window?: unknown }).window;
  if (mockWin === undefined) {
    delete (globalThis as { window?: unknown }).window;
  } else {
    (globalThis as { window?: unknown }).window = mockWin;
  }
  try {
    fn();
  } finally {
    if (prev === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prev;
    }
  }
}

test('runtime detection defaults to browser when window bridges are absent', () => {
  withMockWindow(undefined, () => {
    assert.equal(isElectronDesktop(), false);
    assert.equal(isCapacitorNative(), false);
    assert.equal(isNativeApp(), false);
  });

  withMockWindow({}, () => {
    assert.equal(isElectronDesktop(), false);
    assert.equal(isCapacitorNative(), false);
    assert.equal(isNativeApp(), false);
  });
});

test('runtime detection identifies Electron desktop and Capacitor native platforms', () => {
  withMockWindow({ ntkDesktop: { isDesktop: true, platform: 'win32' } }, () => {
    assert.equal(isElectronDesktop(), true);
    assert.equal(isCapacitorNative(), false);
    assert.equal(isNativeApp(), true);
  });

  withMockWindow({ Capacitor: { isNativePlatform: () => true } }, () => {
    assert.equal(isElectronDesktop(), false);
    assert.equal(isCapacitorNative(), true);
    assert.equal(isNativeApp(), true);
  });
});

test('formatMicPermissionError gives tailored novice instructions per platform', () => {
  withMockWindow({}, () => {
    const msg = formatMicPermissionError('NotAllowedError: Permission denied');
    assert.match(msg, /browser address bar/i);
  });

  withMockWindow({ ntkDesktop: { isDesktop: true } }, () => {
    const msg = formatMicPermissionError('Permission denied');
    assert.match(msg, /Privacy Settings/i);
  });

  withMockWindow({ Capacitor: { isNativePlatform: () => true } }, () => {
    const msg = formatMicPermissionError('Microphone permission denied');
    assert.match(msg, /Android Settings/i);
  });
});
