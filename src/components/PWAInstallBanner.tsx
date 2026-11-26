import React, { useState } from 'react';
import { Check, Download, Share, Smartphone, WifiOff, X } from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWA';

interface PWAInstallButtonProps {
  appName: string;
  compact?: boolean;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({ appName, compact = false }) => {
  const { isInstallable, isInstalled, isIOS, install, markAsInstalled } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  // Never show Install App once the PWA is installed on this device
  if (isInstalled) {
    return null;
  }

  const handleClick = async () => {
    if (isInstallable) {
      await install();
    } else {
      setShowGuide(true);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        className={`inline-flex items-center gap-2 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 font-medium transition-colors hover:bg-slate-800 dark:hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 whitespace-nowrap shrink-0 cursor-pointer ${
          compact ? 'px-3 py-1.5 text-xs min-h-[36px]' : 'px-4 py-2 text-sm min-h-[40px]'
        }`}
      >
        <Download className="w-4 h-4 shrink-0" aria-hidden="true" />
        <span>{isIOS ? 'Install on iOS' : 'Install App'}</span>
      </button>

      {showGuide && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 backdrop-blur-xs p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="pwa-install-guide-title"
        >
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 shadow-xl">
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-700 dark:text-slate-200">
                  <Smartphone className="w-5 h-5" aria-hidden="true" />
                </div>
                <div>
                  <h3
                    id="pwa-install-guide-title"
                    className="text-base font-semibold text-slate-900 dark:text-slate-100"
                  >
                    Install {appName}
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Launch directly from your desktop or home screen
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                aria-label="Close install instructions"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="mt-5 space-y-4 text-sm text-slate-600 dark:text-slate-300">
              {isIOS ? (
                <ol className="space-y-3 list-decimal list-inside">
                  <li>
                    Tap the <span className="inline-flex items-center gap-1 font-semibold text-slate-900 dark:text-white"><Share className="w-3.5 h-3.5" /> Share</span> button in Safari’s bottom toolbar.
                  </li>
                  <li>
                    Scroll down and tap <strong className="text-slate-900 dark:text-white">Add to Home Screen</strong>.
                  </li>
                  <li>
                    Tap <strong className="text-slate-900 dark:text-white">Add</strong> to launch {appName} like a native mobile app.
                  </li>
                </ol>
              ) : (
                <ol className="space-y-3 list-decimal list-inside">
                  <li>
                    Open this page in <strong className="text-slate-900 dark:text-white">Chrome, Edge, or Android Chrome</strong> outside an embedded preview frame.
                  </li>
                  <li>
                    Click the <strong className="text-slate-900 dark:text-white">Install icon</strong> in the browser address bar (or browser menu → <strong className="text-slate-900 dark:text-white">Install app</strong>).
                  </li>
                  <li>
                    Pin the icon to the office desktop or mobile home screen so any worker can launch and record in one tap.
                  </li>
                </ol>
              )}
            </div>

            <div className="mt-6 flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  markAsInstalled();
                  setShowGuide(false);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[40px] rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                <Check className="w-3.5 h-3.5" aria-hidden="true" />
                Already installed on this device
              </button>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="px-4 py-2 min-h-[40px] rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-sm font-medium hover:bg-slate-800 dark:hover:bg-white cursor-pointer"
              >
                Got it
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();
  const [dismissed, setDismissed] = useState(false);

  if (isOnline || dismissed) return null;

  return (
    <div
      role="status"
      className="fixed bottom-24 md:bottom-4 left-4 z-40 flex items-center gap-2 rounded-lg bg-slate-900 dark:bg-slate-100 border border-slate-700/60 dark:border-slate-300 px-3.5 py-2 text-xs font-medium text-white dark:text-slate-900 shadow-lg max-w-[calc(100vw-2rem)]"
    >
      <WifiOff className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      <span>Offline Mode — Full studio &amp; recordings running locally</span>
      <button
        type="button"
        onClick={() => setDismissed(true)}
        aria-label="Dismiss offline status notice"
        className="ml-1 p-1 rounded hover:bg-slate-800 dark:hover:bg-slate-200 cursor-pointer"
      >
        <X className="w-3.5 h-3.5" aria-hidden="true" />
      </button>
    </div>
  );
};
