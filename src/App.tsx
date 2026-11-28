import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FolderOpen,
  Maximize2,
  Mic,
  Minimize2,
  Pin,
  PinOff,
  RotateCcw,
  Settings,
  Square,
  Users,
} from 'lucide-react';
import type {
  ActiveView,
  CustomStudioPreset,
  DeleteBehavior,
  PublicAppConfig,
  RecordingItem,
  ThemeMode,
  UserPreferences,
} from './types';
import { triggerFileDownload } from './audio/audioTools';
import {
  deleteActualDiskFile,
  getDesktopBridge,
  getNtkNativeFilesPlugin,
  isCapacitorNative,
  isNativeApp,
  syncNativeTheme,
} from './utils/nativeBridge';
import {
  loadLocalConfig,
  mergeServerIntoLocalConfig,
  saveLocalConfig,
} from './storage/localConfigStore';
import {
  loadUserPreferences,
  normalizeUserPreferences,
  saveUserPreferences,
} from './storage/userPreferencesStore';
import {
  clearAllRecordings,
  createSampleRecording,
  enforceRetentionPolicy,
  exportAllBackupZip,
  getAllRecordings,
  importAudioFiles,
  permanentlyDeleteRecording,
  restoreBackupZip,
  saveRecording,
  type CrashDraft,
} from './storage/recordingDB';
import {
  chooseAutoSaveFolder,
  discardRecoverableDraft,
  findRecoverableDraft,
  getAutoSaveLocationInfo,
  openAutoSaveFolder,
  restoreRecoverableDraft,
  type AutoSaveLocationDisplay,
} from './utils/liveAutoSave';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallBanner';
import { RecorderPanel } from './components/RecorderPanel';
import { LibraryPanel } from './components/LibraryPanel';
import { RecordingDetail } from './components/RecordingDetail';
import { DeleteChoiceModal } from './components/DeleteChoiceModal';

const ManageConsole = React.lazy(() =>
  import('./components/ManageConsole').then((m) => ({ default: m.ManageConsole }))
);
const DeployPanel = React.lazy(() =>
  import('./components/DeployPanel').then((m) => ({ default: m.DeployPanel }))
);

export default function App() {
  const [config, setConfig] = useState<PublicAppConfig>(() => loadLocalConfig());
  const [activeView, setActiveView] = useState<ActiveView>(() =>
    window.location.hash === '#manage' ? 'manage' : 'recorder'
  );
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => {
    const saved = localStorage.getItem('ntk_theme');
    return saved === 'light' || saved === 'dark' || saved === 'system' ? saved : 'system';
  });
  const [userPrefs, setUserPrefs] = useState<UserPreferences>(() => loadUserPreferences());

  const updateUserPrefs = useCallback((patch: Partial<UserPreferences>) => {
    setUserPrefs((prev) => {
      const next = normalizeUserPreferences({ ...prev, ...patch });
      saveUserPreferences(next);
      return next;
    });
  }, []);

  const [recordings, setRecordings] = useState<RecordingItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [jumpToTimeRequest, setJumpToTimeRequest] = useState<{ timeSec: number; nonce: number } | null>(null);
  const [mobileSheetOpen, setMobileSheetOpen] = useState(false);
  const [crashDraft, setCrashDraft] = useState<CrashDraft | null>(null);
  const [voiceOverTarget, setVoiceOverTarget] = useState<RecordingItem | null>(null);
  const [pendingDeleteItem, setPendingDeleteItem] = useState<RecordingItem | null>(null);
  const [undoDeleteItem, setUndoDeleteItem] = useState<RecordingItem | null>(null);
  const [isExportingZip, setIsExportingZip] = useState(false);
  const [recordingStatus, setRecordingStatus] = useState<'idle' | 'recording' | 'paused'>('idle');
  const [mobileRecordTrigger, setMobileRecordTrigger] = useState(0);
  const [desktopShortcutAction, setDesktopShortcutAction] = useState<{
    action: 'toggle-record' | 'toggle-pause' | 'mark-flag';
    nonce: number;
  } | null>(null);
  const [savedMobileItem, setSavedMobileItem] = useState<RecordingItem | null>(null);
  const [autoSaveInfo, setAutoSaveInfo] = useState<AutoSaveLocationDisplay | null>(null);
  const [newProfileName, setNewProfileName] = useState('');

  const handleConfigChange = useCallback((next: PublicAppConfig) => {
    saveLocalConfig(next);
    setConfig(next);
  }, []);

  // Adaptive System / Light / Dark theming synchronized cleanly (controlled from Settings)
  useEffect(() => {
    const media = window.matchMedia?.('(prefers-color-scheme: dark)');
    const applyResolvedTheme = () => {
      const isDark = themeMode === 'dark' || (themeMode === 'system' && Boolean(media?.matches));
      document.documentElement.classList.toggle('dark', isDark);
      document.documentElement.dataset.theme = themeMode;
      const metaTheme = document.querySelector('meta[name="theme-color"]');
      if (metaTheme) {
        metaTheme.setAttribute('content', isDark ? '#020617' : '#F8FAFC');
      }
      void syncNativeTheme(themeMode, isDark);
    };

    localStorage.setItem('ntk_theme', themeMode);
    applyResolvedTheme();

    if (themeMode === 'system' && media) {
      media.addEventListener?.('change', applyResolvedTheme);
      return () => media.removeEventListener?.('change', applyResolvedTheme);
    }
    return undefined;
  }, [themeMode]);

  useEffect(() => {
    document.title = config.policies.appName || 'NTK Reorder Suite';
  }, [config.policies.appName]);

  useEffect(() => {
    const onHash = () => {
      if (window.location.hash === '#manage') setActiveView('manage');
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  // Sync recording state to Desktop tray/guard + Android Foreground Service for lock-screen 6h+ capture
  useEffect(() => {
    const desktop = getDesktopBridge();
    desktop?.setRecordingState?.(recordingStatus);

    if (isCapacitorNative()) {
      const nativeFiles = getNtkNativeFilesPlugin();
      if (recordingStatus === 'recording') {
        void nativeFiles?.startForegroundRecording?.({ title: 'Live capture saving safely' });
      } else if (recordingStatus === 'idle') {
        void nativeFiles?.stopForegroundRecording?.();
      }
    }
  }, [recordingStatus]);

  // Listen to Electron global hotkeys (Ctrl+Shift+R/P/M)
  useEffect(() => {
    const desktop = getDesktopBridge();
    if (!desktop?.onGlobalShortcut) return;
    return desktop.onGlobalShortcut((action) => {
      setDesktopShortcutAction((prev) => ({ action, nonce: (prev?.nonce || 0) + 1 }));
    });
  }, []);

  // Load IndexedDB recordings immediately offline
  useEffect(() => {
    let active = true;
    const initialLocal = loadLocalConfig();
    navigator.storage?.persist?.().catch(() => {});

    const loadLocalRecordings = async (retentionDays: number) => {
      await enforceRetentionPolicy(retentionDays).catch(() => {});
      const list = await getAllRecordings().catch(() => []);
      if (!active) return;
      setRecordings(list);
      const firstActive = list.find((r) => !r.deletedAt);
      if (firstActive) setSelectedId(firstActive.id);

      const draft = await findRecoverableDraft().catch(() => null);
      if (active && draft) setCrashDraft(draft);
    };

    void loadLocalRecordings(initialLocal.policies.retentionDays);
    void getAutoSaveLocationInfo().then((info) => {
      if (active) setAutoSaveInfo(info);
    });

    if (navigator.onLine) {
      fetch('/api/config')
        .then((r) => {
          const ct = r.headers.get('content-type') || '';
          return r.ok && ct.includes('application/json') ? r.json() : null;
        })
        .then((serverCfg: PublicAppConfig | null) => {
          if (!active || !serverCfg) return;
          const merged = mergeServerIntoLocalConfig(loadLocalConfig(), serverCfg);
          saveLocalConfig(merged);
          setConfig(merged);
        })
        .catch(() => {});
    }

    return () => {
      active = false;
    };
  }, []);

  const handleCompactModeChange = useCallback(
    (compact: boolean) => {
      updateUserPrefs({ compactMode: compact });
      const desktop = getDesktopBridge();
      void desktop?.setCompactMode?.({ compact, alwaysOnTop: userPrefs.alwaysOnTop });
    },
    [updateUserPrefs, userPrefs.alwaysOnTop]
  );

  const handleAlwaysOnTopChange = useCallback(
    (alwaysOnTop: boolean) => {
      updateUserPrefs({ alwaysOnTop });
      const desktop = getDesktopBridge();
      void desktop?.setAlwaysOnTop?.(alwaysOnTop);
    },
    [updateUserPrefs]
  );

  const handleRecordingSaved = async (item: RecordingItem) => {
    await saveRecording(item);
    const updated = await getAllRecordings();
    setRecordings(updated);
    setSelectedId(item.id);
    if (typeof window !== 'undefined' && window.innerWidth < 1024) {
      setSavedMobileItem(item);
      setTimeout(() => {
        setSavedMobileItem((curr) => (curr?.id === item.id ? null : curr));
      }, 8000);
    }
  };

  const handleUpdateRecording = async (updated: RecordingItem) => {
    await saveRecording(updated);
    setRecordings((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
  };

  const executeSoftDelete = async (target: RecordingItem, deleteDiskToo: boolean) => {
    const trashed: RecordingItem = {
      ...target,
      deletedAt: Date.now(),
      pendingDiskDelete: deleteDiskToo,
    };
    await saveRecording(trashed);
    setRecordings((prev) => prev.map((r) => (r.id === target.id ? trashed : r)));
    setUndoDeleteItem(trashed);
    if (selectedId === target.id) {
      const nextActive = recordings.find((r) => r.id !== target.id && !r.deletedAt);
      setSelectedId(nextActive ? nextActive.id : null);
      setMobileSheetOpen(false);
    }
    setTimeout(() => {
      setUndoDeleteItem((curr) => (curr?.id === target.id ? null : curr));
    }, 10_000);
  };

  const handleRequestDelete = (id: string) => {
    const target = recordings.find((r) => r.id === id);
    if (!target) return;
    if (target.localFilePath && userPrefs.deleteBehavior === 'ask') {
      setPendingDeleteItem(target);
      return;
    }
    const alsoDeleteDisk = Boolean(target.localFilePath && userPrefs.deleteBehavior === 'app-and-disk');
    void executeSoftDelete(target, alsoDeleteDisk);
  };

  const handleConfirmDeleteModal = (mode: Exclude<DeleteBehavior, 'ask'>, rememberChoice: boolean) => {
    if (!pendingDeleteItem) return;
    const target = pendingDeleteItem;
    setPendingDeleteItem(null);
    if (rememberChoice) {
      updateUserPrefs({ deleteBehavior: mode });
    }
    void executeSoftDelete(target, mode === 'app-and-disk');
  };

  const handleRestoreRecording = async (id: string) => {
    const target = recordings.find((r) => r.id === id);
    if (!target) return;
    const restored: RecordingItem = { ...target, deletedAt: null, pendingDiskDelete: false };
    await saveRecording(restored);
    setRecordings((prev) => prev.map((r) => (r.id === id ? restored : r)));
    setUndoDeleteItem((curr) => (curr?.id === id ? null : curr));
  };

  const handlePermanentDelete = async (id: string) => {
    const target = recordings.find((r) => r.id === id);
    if (target?.localFilePath && target.pendingDiskDelete) {
      await deleteActualDiskFile(target.localFilePath, false).catch(() => {});
    }
    await permanentlyDeleteRecording(id);
    setRecordings((prev) => prev.filter((r) => r.id !== id));
  };

  const handleEmptyTrash = async () => {
    const trashed = recordings.filter((r) => Boolean(r.deletedAt));
    for (const item of trashed) {
      if (item.localFilePath && item.pendingDiskDelete) {
        await deleteActualDiskFile(item.localFilePath, false).catch(() => {});
      }
      await permanentlyDeleteRecording(item.id);
    }
    setRecordings((prev) => prev.filter((r) => !r.deletedAt));
  };

  const handleLoadSample = async () => {
    const sample = await createSampleRecording();
    const updated = await getAllRecordings();
    setRecordings(updated);
    setSelectedId(sample.id);
  };

  const handleImportAudio = async (files: File[]) => {
    const summary = await importAudioFiles(files);
    const updated = await getAllRecordings();
    setRecordings(updated);
    if (summary.imported.length > 0) setSelectedId(summary.imported[0].id);
    return summary;
  };

  const handleRestoreZip = async (file: File) => {
    const summary = await restoreBackupZip(file);
    const updated = await getAllRecordings();
    setRecordings(updated);
    const firstActive = updated.find((r) => !r.deletedAt);
    if (firstActive && !selectedId) setSelectedId(firstActive.id);
    return summary;
  };

  const handleRecoverDraft = async () => {
    if (!crashDraft) return;
    const recovered = await restoreRecoverableDraft(crashDraft);
    setCrashDraft(null);
    const updated = await getAllRecordings();
    setRecordings(updated);
    setSelectedId(recovered.id);
  };

  const handleDiscardDraft = async () => {
    await discardRecoverableDraft(crashDraft);
    setCrashDraft(null);
  };

  const handleOpenAutoSaveFolder = useCallback(() => {
    void openAutoSaveFolder('recordings');
  }, []);

  const handleChangeAutoSaveFolder = useCallback(async () => {
    const next = await chooseAutoSaveFolder();
    if (next) setAutoSaveInfo(next);
  }, []);

  const handleExportZip = async () => {
    setIsExportingZip(true);
    try {
      const zipBlob = await exportAllBackupZip(recordings);
      triggerFileDownload(
        zipBlob,
        `${config.policies.appName.replace(/[^a-zA-Z0-9_-]+/g, '_')}_Backup.zip`
      );
    } finally {
      setIsExportingZip(false);
    }
  };

  const handleClearSharedStorage = async () => {
    await clearAllRecordings();
    await discardRecoverableDraft(crashDraft);
    setCrashDraft(null);
    setRecordings([]);
    setSelectedId(null);
    setMobileSheetOpen(false);
  };

  const selectedRecording = useMemo(
    () => recordings.find((r) => r.id === selectedId && !r.deletedAt) || null,
    [recordings, selectedId]
  );

  const navigateTo = useCallback((view: ActiveView) => {
    setActiveView(view);
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
    if (view === 'manage') {
      window.history.replaceState(null, '', '#manage');
    } else if (window.location.hash === '#manage') {
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, []);

  const backStateRef = useRef({ mobileSheetOpen, activeView, recordingStatus });
  backStateRef.current = { mobileSheetOpen, activeView, recordingStatus };

  useEffect(() => {
    if (!isCapacitorNative()) return;
    let removeListener: (() => Promise<void>) | undefined;
    let active = true;
    void import('@capacitor/app')
      .then(({ App: CapApp }) => {
        if (!active) return;
        void CapApp.addListener('backButton', () => {
          const current = backStateRef.current;
          if (current.mobileSheetOpen) {
            setMobileSheetOpen(false);
          } else if (current.activeView !== 'recorder') {
            navigateTo('recorder');
          } else if (current.recordingStatus === 'idle') {
            void CapApp.minimizeApp();
          }
        }).then((handle) => {
          if (active) removeListener = () => handle.remove();
          else void handle.remove();
        });
      })
      .catch(() => {});

    return () => {
      active = false;
      if (removeListener) void removeListener();
    };
  }, [navigateTo]);

  const handleSelectRecording = (id: string, jumpToSec?: number) => {
    setSelectedId(id);
    if (typeof jumpToSec === 'number') {
      setJumpToTimeRequest((prev) => ({ timeSec: jumpToSec, nonce: (prev?.nonce || 0) + 1 }));
    }
    if (window.innerWidth < 1024) {
      setMobileSheetOpen(true);
    }
  };

  const handleSaveCustomPreset = (name: string) => {
    const newPreset: CustomStudioPreset = {
      id: `preset_${Date.now()}`,
      name,
      eqSettings: userPrefs.eqSettings,
      stemLevels: userPrefs.liveStemLevels,
      createdAt: Date.now(),
    };
    updateUserPrefs({ customPresets: [...userPrefs.customPresets, newPreset] });
  };

  const handleLoadCustomPreset = (preset: CustomStudioPreset) => {
    updateUserPrefs({ eqSettings: preset.eqSettings, liveStemLevels: preset.stemLevels });
  };

  const handleDeleteCustomPreset = (id: string) => {
    updateUserPrefs({ customPresets: userPrefs.customPresets.filter((p) => p.id !== id) });
  };

  const handleAddProfile = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newProfileName.trim();
    if (!clean) return;
    const nextProfiles = userPrefs.profiles.includes(clean)
      ? userPrefs.profiles
      : [...userPrefs.profiles, clean];
    updateUserPrefs({ profiles: nextProfiles, activeProfile: clean });
    setNewProfileName('');
  };

  const showSideLibrary = userPrefs.panels.library && !userPrefs.compactMode;

  return (
    <div className="min-h-screen bg-slate-100/80 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col">
      {/* Clean Header Bar (No front-screen mode/storage/theme clutter) */}
      {!userPrefs.compactMode && (
        <header className="sticky top-0 z-30 min-h-14 pt-safe bg-white/90 dark:bg-slate-900/90 backdrop-blur-md border-b border-slate-200/80 dark:border-slate-800">
          <div className="max-w-7xl mx-auto h-14 px-4 sm:px-6 flex items-center justify-between gap-4">
            <a
              href="#recorder"
              onClick={(e) => {
                e.preventDefault();
                navigateTo('recorder');
              }}
              className="text-base sm:text-lg font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0 truncate max-w-[210px] sm:max-w-none flex items-center gap-2"
            >
              <span className="w-2.5 h-2.5 rounded-full bg-blue-600 dark:bg-sky-400 shrink-0" />
              {config.policies.appName}
            </a>

            <nav
              aria-label="Primary navigation"
              className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600 dark:text-slate-300"
            >
              {(
                [
                  { id: 'recorder', label: 'Studio' },
                  { id: 'library', label: 'Recordings' },
                  { id: 'manage', label: 'Settings' },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => navigateTo(item.id)}
                  className={`py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer border-b-2 ${
                    activeView === item.id || (item.id === 'manage' && activeView === 'deploy')
                      ? 'text-slate-900 dark:text-white border-blue-600 dark:border-sky-400'
                      : 'border-transparent hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </nav>

            <div className="flex items-center gap-2 shrink-0">
              {isNativeApp() && (
                <button
                  type="button"
                  onClick={() => handleAlwaysOnTopChange(!userPrefs.alwaysOnTop)}
                  title="Keep window Always on Top"
                  className={`hidden sm:inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-xs font-medium cursor-pointer ${
                    userPrefs.alwaysOnTop
                      ? 'bg-blue-600 text-white border-blue-600'
                      : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  {userPrefs.alwaysOnTop ? <Pin className="w-3.5 h-3.5" /> : <PinOff className="w-3.5 h-3.5" />}
                  <span className="hidden lg:inline">Pin</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  navigateTo('recorder');
                  handleCompactModeChange(true);
                }}
                title="Switch to Compact Mini-Monitor"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <Minimize2 className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Compact</span>
              </button>
              <PWAInstallButton appName={config.policies.appName} compact />
            </div>
          </div>
        </header>
      )}

      {/* Main Workspace */}
      <main
        className={
          userPrefs.compactMode
            ? 'flex-1 w-full p-2.5 sm:p-3 flex flex-col justify-center'
            : 'flex-1 max-w-7xl w-full mx-auto px-3 sm:px-6 py-4 sm:py-6 pb-24 md:pb-10'
        }
      >
        {/* Optional Multi-User Profiles (only when enabled inside Settings) */}
        {!userPrefs.compactMode && config.features.optionalProfiles && (
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400 inline-flex items-center gap-1.5">
              <Users className="w-3.5 h-3.5" />
              Profile:
            </span>
            {userPrefs.profiles.map((prof) => (
              <button
                key={prof}
                type="button"
                onClick={() => updateUserPrefs({ activeProfile: prof })}
                className={`px-3 py-1 text-xs font-medium rounded-lg cursor-pointer ${
                  userPrefs.activeProfile === prof
                    ? 'bg-slate-900 dark:bg-sky-500 text-white dark:text-slate-950'
                    : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800'
                }`}
              >
                {prof}
              </button>
            ))}
            <form onSubmit={handleAddProfile} className="inline-flex">
              <input
                type="text"
                value={newProfileName}
                onChange={(e) => setNewProfileName(e.target.value)}
                placeholder="Add profile"
                className="w-28 px-2.5 py-1 text-xs rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
              />
            </form>
          </div>
        )}

        {/* Active Background Recording Banner when browsing Recordings or Settings */}
        {!userPrefs.compactMode && recordingStatus !== 'idle' && activeView !== 'recorder' && (
          <div
            role="status"
            className="mb-4 rounded-xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900 px-4 py-2 flex items-center justify-between gap-3"
          >
            <div className="flex items-center gap-2 text-xs font-semibold text-red-700 dark:text-red-200">
              <span className="w-2.5 h-2.5 rounded-full bg-red-600 animate-pulse shrink-0" />
              <span>
                {recordingStatus === 'paused' ? 'Recording paused safely' : 'Recording live to disk'}
              </span>
            </div>
            <button
              type="button"
              onClick={() => navigateTo('recorder')}
              className="px-3 py-1 rounded-lg bg-red-600 text-white text-xs font-semibold cursor-pointer"
            >
              Return to Studio
            </button>
          </div>
        )}

        {/* VIEW: Studio Recorder (kept mounted so tab switching never drops live recording) */}
        <div
          className={
            activeView === 'recorder'
              ? userPrefs.compactMode
                ? 'max-w-md mx-auto w-full'
                : 'grid grid-cols-1 lg:grid-cols-12 gap-5 items-start'
              : 'hidden'
          }
        >
          <div className={showSideLibrary ? 'lg:col-span-7 space-y-5' : 'lg:col-span-12 space-y-5'}>
            <RecorderPanel
              config={config}
              eqSettings={userPrefs.eqSettings}
              onEqChange={(eqSettings) => updateUserPrefs({ eqSettings })}
              eqStyle={userPrefs.eqStyle}
              onEqStyleChange={(eqStyle) => updateUserPrefs({ eqStyle })}
              visualizerStyle={userPrefs.visualizerStyle}
              onVisualizerStyleChange={(visualizerStyle) => updateUserPrefs({ visualizerStyle })}
              liveStemLevels={userPrefs.liveStemLevels}
              onLiveStemLevelsChange={(liveStemLevels) => updateUserPrefs({ liveStemLevels })}
              recordingFormat={userPrefs.recordingFormat}
              onRecordingFormatChange={(recordingFormat) => updateUserPrefs({ recordingFormat })}
              recordingBitrateKbps={userPrefs.recordingBitrateKbps}
              onRecordingBitrateChange={(recordingBitrateKbps) =>
                updateUserPrefs({ recordingBitrateKbps })
              }
              defaultFolder={userPrefs.defaultFolder}
              onDefaultFolderChange={(defaultFolder) => updateUserPrefs({ defaultFolder })}
              workerTag={userPrefs.workerTag}
              onWorkerTagChange={(workerTag) => updateUserPrefs({ workerTag })}
              selectedDeviceId={userPrefs.selectedDeviceId}
              onSelectedDeviceIdChange={(selectedDeviceId) => updateUserPrefs({ selectedDeviceId })}
              liveDictationEnabled={userPrefs.liveDictationEnabled}
              onLiveDictationEnabledChange={(liveDictationEnabled) =>
                updateUserPrefs({ liveDictationEnabled })
              }
              nonStopRecording={config.policies.nonStopRecording}
              onNonStopRecordingChange={(nonStopRecording) =>
                handleConfigChange({
                  ...config,
                  policies: {
                    ...config.policies,
                    nonStopRecording,
                    maxDurationMinutes: nonStopRecording ? 0 : config.policies.maxDurationMinutes || 360,
                  },
                })
              }
              voxAutoPauseEnabled={userPrefs.voxAutoPauseEnabled}
              onVoxAutoPauseChange={(voxAutoPauseEnabled) =>
                updateUserPrefs({ voxAutoPauseEnabled })
              }
              voxThresholdDb={userPrefs.voxThresholdDb}
              voxSilenceDelaySec={userPrefs.voxSilenceDelaySec}
              onVoxConfigChange={(patch) => updateUserPrefs(patch)}
              panels={userPrefs.panels}
              onPanelsChange={(patch) =>
                updateUserPrefs({ panels: { ...userPrefs.panels, ...patch } })
              }
              compactMode={userPrefs.compactMode}
              onCompactModeChange={handleCompactModeChange}
              alwaysOnTop={userPrefs.alwaysOnTop}
              onAlwaysOnTopChange={handleAlwaysOnTopChange}
              customPresets={userPrefs.customPresets}
              onSaveCustomPreset={handleSaveCustomPreset}
              onLoadCustomPreset={handleLoadCustomPreset}
              onDeleteCustomPreset={handleDeleteCustomPreset}
              activeProfile={userPrefs.activeProfile}
              voiceOverTarget={voiceOverTarget}
              onCancelVoiceOver={() => setVoiceOverTarget(null)}
              crashDraft={crashDraft}
              onRecoverDraft={() => void handleRecoverDraft()}
              onDiscardDraft={() => void handleDiscardDraft()}
              onRecordingSaved={(rec) => void handleRecordingSaved(rec)}
              onRecordingStateChange={setRecordingStatus}
              externalTriggerCount={mobileRecordTrigger}
              desktopShortcutAction={desktopShortcutAction}
              autoSaveInfo={autoSaveInfo}
              onOpenAutoSaveFolder={handleOpenAutoSaveFolder}
              onChangeAutoSaveFolder={() => void handleChangeAutoSaveFolder()}
            />

            {!userPrefs.compactMode && selectedRecording && (
              <div className="hidden lg:block">
                <RecordingDetail
                  recording={selectedRecording}
                  config={config}
                  eqSettings={userPrefs.eqSettings}
                  playbackRate={userPrefs.playbackRate}
                  onPlaybackRateChange={(playbackRate) => updateUserPrefs({ playbackRate })}
                  jumpToTimeRequest={jumpToTimeRequest}
                  onUpdate={(u) => void handleUpdateRecording(u)}
                  onDelete={handleRequestDelete}
                  onStartVoiceOver={(rec) => setVoiceOverTarget(rec)}
                  onOpenAutoSaveFolder={
                    autoSaveInfo?.canOpenFolder ? handleOpenAutoSaveFolder : undefined
                  }
                />
              </div>
            )}
          </div>

          {showSideLibrary && (
            <div className="lg:col-span-5 lg:sticky lg:top-20">
              <LibraryPanel
                recordings={recordings}
                selectedId={selectedId}
                config={config}
                activeProfile={userPrefs.activeProfile}
                onSelect={handleSelectRecording}
                onRestore={(id) => void handleRestoreRecording(id)}
                onPermanentDelete={(id) => void handlePermanentDelete(id)}
                onEmptyTrash={() => void handleEmptyTrash()}
                onExportZip={() => void handleExportZip()}
                onLoadSample={() => void handleLoadSample()}
                onImportAudio={handleImportAudio}
                onRestoreZip={handleRestoreZip}
                isExportingZip={isExportingZip}
                onHidePanel={() =>
                  updateUserPrefs({ panels: { ...userPrefs.panels, library: false } })
                }
              />
            </div>
          )}
        </div>

        {/* VIEW: Dedicated Recordings */}
        {!userPrefs.compactMode && activeView === 'library' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            <div className="lg:col-span-5">
              <LibraryPanel
                recordings={recordings}
                selectedId={selectedId}
                config={config}
                activeProfile={userPrefs.activeProfile}
                onSelect={handleSelectRecording}
                onRestore={(id) => void handleRestoreRecording(id)}
                onPermanentDelete={(id) => void handlePermanentDelete(id)}
                onEmptyTrash={() => void handleEmptyTrash()}
                onExportZip={() => void handleExportZip()}
                onLoadSample={() => void handleLoadSample()}
                onImportAudio={handleImportAudio}
                onRestoreZip={handleRestoreZip}
                isExportingZip={isExportingZip}
              />
            </div>
            <div className="lg:col-span-7 hidden lg:block">
              {selectedRecording ? (
                <RecordingDetail
                  recording={selectedRecording}
                  config={config}
                  eqSettings={userPrefs.eqSettings}
                  playbackRate={userPrefs.playbackRate}
                  onPlaybackRateChange={(playbackRate) => updateUserPrefs({ playbackRate })}
                  jumpToTimeRequest={jumpToTimeRequest}
                  onUpdate={(u) => void handleUpdateRecording(u)}
                  onDelete={handleRequestDelete}
                  onStartVoiceOver={(rec) => {
                    setVoiceOverTarget(rec);
                    navigateTo('recorder');
                  }}
                  onOpenAutoSaveFolder={
                    autoSaveInfo?.canOpenFolder ? handleOpenAutoSaveFolder : undefined
                  }
                />
              ) : (
                <div className="studio-card border border-slate-200 dark:border-slate-800 rounded-2xl p-10 text-center text-sm text-slate-500 dark:text-slate-400">
                  Select a recording to play, search spoken words, mix 8 channels, transcribe chapters, or export.
                </div>
              )}
            </div>
          </div>
        )}

        {/* VIEW: Settings & Deploy */}
        {!userPrefs.compactMode && (activeView === 'manage' || activeView === 'deploy') && (
          <Suspense
            fallback={
              <div className="studio-card border border-slate-200 dark:border-slate-800 rounded-2xl p-8 text-center text-xs text-slate-500">
                Loading settings…
              </div>
            }
          >
            {activeView === 'manage' && (
              <ManageConsole
                config={config}
                onConfigChange={handleConfigChange}
                onClearLocalStorage={() => void handleClearSharedStorage()}
                onNavigateDeploy={() => navigateTo('deploy')}
                autoSaveInfo={autoSaveInfo}
                onOpenAutoSaveFolder={handleOpenAutoSaveFolder}
                onChangeAutoSaveFolder={() => void handleChangeAutoSaveFolder()}
                themeMode={themeMode}
                onThemeModeChange={setThemeMode}
                deleteBehavior={userPrefs.deleteBehavior}
                onDeleteBehaviorChange={(deleteBehavior) => updateUserPrefs({ deleteBehavior })}
              />
            )}
            {activeView === 'deploy' && <DeployPanel config={config} />}
          </Suspense>
        )}
      </main>

      {/* Delete Choice Prompt Modal */}
      {pendingDeleteItem && (
        <DeleteChoiceModal
          recording={pendingDeleteItem}
          onConfirm={handleConfirmDeleteModal}
          onCancel={() => setPendingDeleteItem(null)}
        />
      )}

      {/* Mobile Bottom Sheet Detail */}
      {mobileSheetOpen && selectedRecording && (
        <div
          className="fixed inset-0 z-50 lg:hidden flex flex-col justify-end bg-slate-950/60 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
        >
          <button
            type="button"
            aria-label="Dismiss sheet"
            onClick={() => setMobileSheetOpen(false)}
            className="flex-1 w-full cursor-default"
          />
          <RecordingDetail
            recording={selectedRecording}
            config={config}
            eqSettings={userPrefs.eqSettings}
            playbackRate={userPrefs.playbackRate}
            onPlaybackRateChange={(playbackRate) => updateUserPrefs({ playbackRate })}
            jumpToTimeRequest={jumpToTimeRequest}
            onUpdate={(u) => void handleUpdateRecording(u)}
            onDelete={handleRequestDelete}
            onStartVoiceOver={(rec) => {
              setVoiceOverTarget(rec);
              setMobileSheetOpen(false);
              navigateTo('recorder');
            }}
            onOpenAutoSaveFolder={
              autoSaveInfo?.canOpenFolder ? handleOpenAutoSaveFolder : undefined
            }
            onClose={() => setMobileSheetOpen(false)}
            isSheet
          />
        </div>
      )}

      {/* Mobile Saved Toast */}
      {savedMobileItem && !mobileSheetOpen && (
        <div
          role="status"
          className="fixed bottom-20 left-3 right-3 z-40 lg:hidden flex items-center justify-between gap-2 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 px-3.5 py-2.5 text-xs shadow-lg"
        >
          <span className="truncate">Saved “{savedMobileItem.title}”</span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                setSelectedId(savedMobileItem.id);
                setMobileSheetOpen(true);
                setSavedMobileItem(null);
              }}
              className="px-2.5 py-1 rounded-md bg-blue-600 text-white font-semibold cursor-pointer"
            >
              Open
            </button>
            <button type="button" onClick={() => setSavedMobileItem(null)} className="cursor-pointer">
              Close
            </button>
          </div>
        </div>
      )}

      {/* Undo Trash Toast */}
      {undoDeleteItem && (
        <div
          role="status"
          className="fixed bottom-20 md:bottom-5 right-4 z-40 flex items-center gap-3 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 px-4 py-2.5 text-xs shadow-lg"
        >
          <span>Moved “{undoDeleteItem.title}” to Trash.</span>
          <button
            type="button"
            onClick={() => void handleRestoreRecording(undoDeleteItem.id)}
            className="inline-flex items-center gap-1 font-semibold underline cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Undo
          </button>
        </div>
      )}

      <OfflineIndicator />

      {/* Compact Interactive Mobile Bottom Dock */}
      {!userPrefs.compactMode && (
        <nav
          aria-label="Mobile navigation"
          className="md:hidden fixed bottom-0 left-0 right-0 z-30 h-14 pb-safe bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 grid grid-cols-4 items-center px-2"
        >
          <button
            type="button"
            onClick={() => navigateTo('recorder')}
            className={`flex flex-col items-center justify-center text-[10px] font-medium cursor-pointer ${
              activeView === 'recorder' ? 'text-blue-600 dark:text-sky-400' : 'text-slate-500'
            }`}
          >
            <Mic className="w-4 h-4" />
            <span className="mt-0.5">Studio</span>
          </button>

          <button
            type="button"
            onClick={() => {
              if (activeView !== 'recorder') navigateTo('recorder');
              setMobileRecordTrigger((n) => n + 1);
            }}
            aria-label={recordingStatus === 'idle' ? 'Quick start recording' : 'Stop recording'}
            className="flex items-center justify-center cursor-pointer"
          >
            <span
              className={`w-10 h-10 rounded-full flex items-center justify-center text-white shadow-md ${
                recordingStatus === 'idle' ? 'bg-red-600' : 'bg-slate-900 dark:bg-red-600'
              }`}
            >
              {recordingStatus === 'idle' ? (
                <Mic className="w-4 h-4" />
              ) : (
                <Square className="w-3.5 h-3.5 fill-current" />
              )}
            </span>
          </button>

          <button
            type="button"
            onClick={() => navigateTo('library')}
            className={`flex flex-col items-center justify-center text-[10px] font-medium cursor-pointer ${
              activeView === 'library' ? 'text-blue-600 dark:text-sky-400' : 'text-slate-500'
            }`}
          >
            <FolderOpen className="w-4 h-4" />
            <span className="mt-0.5">Recordings</span>
          </button>

          <button
            type="button"
            onClick={() => navigateTo('manage')}
            className={`flex flex-col items-center justify-center text-[10px] font-medium cursor-pointer ${
              activeView === 'manage' || activeView === 'deploy' ? 'text-blue-600 dark:text-sky-400' : 'text-slate-500'
            }`}
          >
            <Settings className="w-4 h-4" />
            <span className="mt-0.5">Settings</span>
          </button>
        </nav>
      )}

      {userPrefs.compactMode && (
        <div className="fixed bottom-2 right-2 z-30">
          <button
            type="button"
            onClick={() => handleCompactModeChange(false)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-slate-900/80 text-white text-[11px] font-medium cursor-pointer md:hidden"
          >
            <Maximize2 className="w-3 h-3" />
            Full View
          </button>
        </div>
      )}
    </div>
  );
}
