import { useCallback, useEffect, useState } from 'react';
import { isNativeApp } from '../utils/nativeBridge';

const PWA_INSTALLED_STORAGE_KEY = 'ntk_pwa_installed';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

interface RelatedApp {
  platform: string;
  url?: string;
  id?: string;
}

function isRunningStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const displayModes = [
    '(display-mode: standalone)',
    '(display-mode: minimal-ui)',
    '(display-mode: fullscreen)',
    '(display-mode: window-controls-overlay)',
  ];
  const matchedDisplayMode = displayModes.some((q) => {
    try {
      return window.matchMedia(q).matches;
    } catch {
      return false;
    }
  });
  const iosStandalone =
    (window.navigator as unknown as { standalone?: boolean }).standalone === true;
  const androidTwa =
    typeof document !== 'undefined' && document.referrer.startsWith('android-app://');

  return matchedDisplayMode || iosStandalone || androidTwa;
}

function readPersistedInstalledFlag(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(PWA_INSTALLED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function persistInstalledFlag(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PWA_INSTALLED_STORAGE_KEY, '1');
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  // Synchronously detect standalone mode or persisted device install flag so Install App never flashes
  const [isInstalled, setIsInstalled] = useState<boolean>(() => {
    if (isNativeApp()) {
      return true;
    }
    const standalone = isRunningStandalone();
    if (standalone) {
      persistInstalledFlag();
      return true;
    }
    return readPersistedInstalledFlag();
  });
  const [isIOS, setIsIOS] = useState(false);

  const markAsInstalled = useCallback(() => {
    persistInstalledFlag();
    setIsInstalled(true);
    setDeferredPrompt(null);
  }, []);

  useEffect(() => {
    const ua = window.navigator.userAgent.toLowerCase();
    setIsIOS(/iphone|ipad|ipod/.test(ua));

    if (isRunningStandalone() || readPersistedInstalledFlag()) {
      markAsInstalled();
    }

    // Check Chromium's getInstalledRelatedApps API if supported
    const navWithRelated = window.navigator as unknown as {
      getInstalledRelatedApps?: () => Promise<RelatedApp[]>;
    };
    if (typeof navWithRelated.getInstalledRelatedApps === 'function') {
      navWithRelated
        .getInstalledRelatedApps()
        .then((apps) => {
          if (Array.isArray(apps) && apps.length > 0) {
            markAsInstalled();
          }
        })
        .catch(() => {});
    }

    const handleBeforeInstall = (e: Event) => {
      e.preventDefault();
      // Once installed on this device, never surface the install prompt button again
      if (readPersistedInstalledFlag() || isRunningStandalone()) {
        markAsInstalled();
        return;
      }
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const handleInstalled = () => {
      markAsInstalled();
    };

    const standaloneQuery = window.matchMedia('(display-mode: standalone)');
    const handleDisplayModeChange = (e: MediaQueryListEvent) => {
      if (e.matches) {
        markAsInstalled();
      }
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstall);
    window.addEventListener('appinstalled', handleInstalled);
    standaloneQuery.addEventListener?.('change', handleDisplayModeChange);

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstall);
      window.removeEventListener('appinstalled', handleInstalled);
      standaloneQuery.removeEventListener?.('change', handleDisplayModeChange);
    };
  }, [markAsInstalled]);

  const install = async () => {
    if (!deferredPrompt) return false;
    await deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      markAsInstalled();
      return true;
    }
    return false;
  };

  return {
    isInstallable: Boolean(deferredPrompt) && !isInstalled,
    isInstalled,
    isIOS,
    install,
    markAsInstalled,
  };
}

export function useOnlineStatus() {
  const [isOnline, setIsOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true);
  useEffect(() => {
    const on = () => setIsOnline(true);
    const off = () => setIsOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);
  return isOnline;
}

export function useWakeLock(active: boolean) {
  useEffect(() => {
    let sentinel: { release: () => Promise<void> } | null = null;
    const nav = navigator as unknown as {
      wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
    };
    if (!active || !nav.wakeLock) return;

    let canceled = false;
    nav.wakeLock
      .request('screen')
      .then((s) => {
        if (canceled) {
          s.release().catch(() => {});
        } else {
          sentinel = s;
        }
      })
      .catch(() => {});

    return () => {
      canceled = true;
      sentinel?.release().catch(() => {});
    };
  }, [active]);
}
