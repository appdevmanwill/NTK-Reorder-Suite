import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FolderOpen,
  Laptop,
  Mic,
  Moon,
  RotateCcw,
  Settings,
  ShieldCheck,
  Sparkles,
  Square,
  Sun,
  Users,
} from 'lucide-react';
import type {
  ActiveView,
  PublicAppConfig,
  RecordingFormat,
  RecordingItem,
  ThemeMode,
  UserPreferences,
} from './types';
import { triggerFileDownload } from './audio/audioTools';
import { isCapacitorNative, syncNativeTheme } from './utils/nativeBridge';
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
  const [advancedMode, setAdvancedMode] = useState<boolean>(() => {
    return localStorage.getItem('ntk_advanced_mode') === '1';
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
  const [mobileSheetOpen, setMobileSheetOpen] = useState(false);
  const [crashDraft, setCrashDraft] = useState<CrashDraft | null>(null);
  const [voiceOverTarget, setVoiceOverTarget] = useState<RecordingItem | null>(null);
  const [undoDeleteItem, setUndoDeleteItem] = useState<RecordingItem | null>(null);
  const [isExportingZip, setIsExportingZip] = useState(false);
  const [recordingStatus, setRecordingStatus] = useState<'idle' | 'recording' | 'paused'>('idle');
  const [mobileRecordTrigger, setMobileRecordTrigger] = useState(0);
  const [savedMobileItem, setSavedMobileItem] = useState<RecordingItem | null>(null);
  const [autoSaveInfo, setAutoSaveInfo] = useState<AutoSaveLocationDisplay | null>(null);

  // Optional Profiles state (persisted, strictly hidden unless Manager Console enables Optional Profiles)
  const [newProfileName, setNewProfileName] = useState('');

  const handleConfigChange = useCallback((next: PublicAppConfig) => {
    saveLocalConfig(next);
    setConfig(next);
  }, []);

  // Adaptive System / Light / Dark theming synchronized with OS preference and browser theme-color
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

  // Sync document title with App Name
  useEffect(() => {
    document.title = config.policies.appName || 'NTK Reorder Suite';
  }, [config.policies.appName]);

  // Listen to #manage hash changes
  useEffect(() => {
    const onHash = () => {
      if (window.location.hash === '#manage') setActiveView('manage');
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  // Load IndexedDB recordings immediately offline, protect storage, and best-effort sync optional server config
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
      if (active && draft) {
        setCrashDraft(draft);
      }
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
        .catch(() => {
          // Pure static/offline host — continue silently with local config
        });
    }

    return () => {
      active = false;
    };
  }, []);

  const handleToggleAdvanced = (next: boolean) => {
    setAdvancedMode(next);
    localStorage.setItem('ntk_advanced_mode', next ? '1' : '0');
  };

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

  const handleSoftDelete = async (id: string) => {
    const target = recordings.find((r) => r.id === id);
    if (!target) return;
    const trashed: RecordingItem = { ...target, deletedAt: Date.now() };
    await saveRecording(trashed);
    setRecordings((prev) => prev.map((r) => (r.id === id ? trashed : r)));
    setUndoDeleteItem(target);
    if (selectedId === id) {
      const nextActive = recordings.find((r) => r.id !== id && !r.deletedAt);
      setSelectedId(nextActive ? nextActive.id : null);
      setMobileSheetOpen(false);
    }
    setTimeout(() => {
      setUndoDeleteItem((curr) => (curr?.id === id ? null : curr));
    }, 10_000);
  };

  const handleRestoreRecording = async (id: string) => {
    const target = recordings.find((r) => r.id === id);
    if (!target) return;
    const restored: RecordingItem = { ...target, deletedAt: null };
    await saveRecording(restored);
    setRecordings((prev) => prev.map((r) => (r.id === id ? restored : r)));
    setUndoDeleteItem((curr) => (curr?.id === id ? null : curr));
  };

  const handlePermanentDelete = async (id: string) => {
    await permanentlyDeleteRecording(id);
    setRecordings((prev) => prev.filter((r) => r.id !== id));
  };

  const handleEmptyTrash = async () => {
    const trashed = recordings.filter((r) => Boolean(r.deletedAt));
    for (const item of trashed) {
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
    if (summary.imported.length > 0) {
      setSelectedId(summary.imported[0].id);
    }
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
    void import('@capacitor/app').then(({ App: CapApp }) => {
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
        if (active) {
          removeListener = () => handle.remove();
        } else {
          void handle.remove();
        }
      });
    }).catch(() => {});

    return () => {
      active = false;
      if (removeListener) void removeListener();
    };
  }, [navigateTo]);

  const handleSelectRecording = (id: string) => {
    setSelectedId(id);
    if (window.innerWidth < 1024) {
      setMobileSheetOpen(true);
    }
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

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 min-h-14 md:min-h-16 pt-safe bg-white/90 dark:bg-slate-900/90 backdrop-blur-md border-b border-slate-200 dark:border-slate-800">
        <div className="max-w-7xl mx-auto h-14 md:h-16 px-4 sm:px-6 flex items-center justify-between gap-8">
          <a
            href="#recorder"
            onClick={(e) => {
              e.preventDefault();
              navigateTo('recorder');
            }}
            className="text-base sm:text-lg font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0 truncate max-w-[200px] sm:max-w-none"
          >
            {config.policies.appName}
          </a>

          <nav
            aria-label="Primary navigation"
            className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600 dark:text-slate-300"
          >
            {(
              [
                { id: 'recorder', label: 'Recorder' },
                { id: 'library', label: 'Library' },
                { id: 'manage', label: 'Manage' },
                { id: 'deploy', label: 'Deploy' },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => navigateTo(item.id)}
                className={`py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer border-b-2 ${
                  activeView === item.id
                    ? 'text-slate-900 dark:text-white border-blue-600'
                    : 'border-transparent hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <PWAInstallButton appName={config.policies.appName} compact />
          </div>
        </div>
      </header>

      {/* Main Content Workspace */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-5 sm:py-7 pb-24 md:pb-10">
        {/* Compact Workspace Utility Strip (Mode Pill + Optional Profiles + 3-Way Adaptive Theme) */}
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => navigateTo('manage')}
              title="Open Manage Console to switch Offline vs Optional Online AI Mode"
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 min-h-[30px] rounded-full text-xs font-medium border transition-colors cursor-pointer ${
                config.features.aiModeEnabled
                  ? 'bg-blue-50 dark:bg-blue-950/50 border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300'
                  : 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
              }`}
            >
              {config.features.aiModeEnabled ? (
                <Sparkles className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              ) : (
                <ShieldCheck className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              )}
              <span>
                {config.features.aiModeEnabled
                  ? 'Online AI Mode (Optional)'
                  : 'Offline Rule-Based Mode'}
              </span>
            </button>

            {config.features.optionalProfiles ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-medium text-slate-500 dark:text-slate-400 inline-flex items-center gap-1.5">
                  <Users className="w-3.5 h-3.5" aria-hidden="true" />
                  Profile:
                </span>
                {userPrefs.profiles.map((prof) => (
                  <button
                    key={prof}
                    type="button"
                    onClick={() => updateUserPrefs({ activeProfile: prof })}
                    className={`px-3 py-1.5 min-h-[34px] text-xs font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                      userPrefs.activeProfile === prof
                        ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                        : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {prof}
                  </button>
                ))}
                <form onSubmit={handleAddProfile} className="inline-flex items-center gap-1">
                  <input
                    type="text"
                    value={newProfileName}
                    onChange={(e) => setNewProfileName(e.target.value)}
                    placeholder="Add profile"
                    aria-label="New optional profile name"
                    className="w-28 min-h-[34px] px-2.5 py-1 text-xs rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
                  />
                </form>
              </div>
            ) : (
              <span className="hidden sm:inline text-xs text-slate-500 dark:text-slate-400 truncate">
                Local-first storage · Zero login required
              </span>
            )}
          </div>

          {/* 3-Way Adaptive Theme Selector (System Default / Light / Dark) */}
          <div
            role="group"
            aria-label="Appearance theme"
            className="inline-flex items-center p-0.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shrink-0"
          >
            {(
              [
                { id: 'system', label: 'System', icon: Laptop },
                { id: 'light', label: 'Light', icon: Sun },
                { id: 'dark', label: 'Dark', icon: Moon },
              ] as const
            ).map((opt) => {
              const Icon = opt.icon;
              const active = themeMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setThemeMode(opt.id)}
                  className={`inline-flex items-center gap-1 px-2.5 py-1.5 min-h-[32px] rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                    active
                      ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                  <span className="hidden sm:inline">{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Active Background Recording Indicator when viewing Library / Manage / Deploy */}
        {recordingStatus !== 'idle' && activeView !== 'recorder' && (
          <div
            role="status"
            className="mb-4 rounded-xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900 px-4 py-2.5 flex items-center justify-between gap-3"
          >
            <div className="flex items-center gap-2 text-xs font-semibold text-red-700 dark:text-red-200">
              <span className="w-2.5 h-2.5 rounded-full bg-red-600 animate-pulse shrink-0" aria-hidden="true" />
              <span>
                {recordingStatus === 'paused'
                  ? 'Recording paused in background'
                  : 'Recording active in background'}
              </span>
            </div>
            <button
              type="button"
              onClick={() => navigateTo('recorder')}
              className="px-3 py-1.5 min-h-[34px] rounded-lg bg-red-600 text-white text-xs font-semibold hover:bg-red-700 shrink-0 cursor-pointer"
            >
              Return to Recording
            </button>
          </div>
        )}

        {/* VIEW: Recorder (kept mounted so switching tabs never drops an active recording) */}
        <div
          className={
            activeView === 'recorder'
              ? 'grid grid-cols-1 lg:grid-cols-12 gap-6 items-start'
              : 'hidden'
          }
        >
            <div className="lg:col-span-7 space-y-6">
              <RecorderPanel
                config={config}
                advancedMode={advancedMode}
                onToggleAdvanced={handleToggleAdvanced}
                eqSettings={userPrefs.eqSettings}
                onEqChange={(eqSettings) => updateUserPrefs({ eqSettings })}
                recordingFormat={userPrefs.recordingFormat}
                onRecordingFormatChange={(recordingFormat: RecordingFormat) =>
                  updateUserPrefs({ recordingFormat })
                }
                defaultFolder={userPrefs.defaultFolder}
                onDefaultFolderChange={(defaultFolder) => updateUserPrefs({ defaultFolder })}
                workerTag={userPrefs.workerTag}
                onWorkerTagChange={(workerTag) => updateUserPrefs({ workerTag })}
                selectedDeviceId={userPrefs.selectedDeviceId}
                onSelectedDeviceIdChange={(selectedDeviceId) =>
                  updateUserPrefs({ selectedDeviceId })
                }
                liveDictationEnabled={userPrefs.liveDictationEnabled}
                onLiveDictationEnabledChange={(liveDictationEnabled) =>
                  updateUserPrefs({ liveDictationEnabled })
                }
                activeProfile={userPrefs.activeProfile}
                voiceOverTarget={voiceOverTarget}
                onCancelVoiceOver={() => setVoiceOverTarget(null)}
                crashDraft={crashDraft}
                onRecoverDraft={() => void handleRecoverDraft()}
                onDiscardDraft={() => void handleDiscardDraft()}
                onRecordingSaved={(rec) => void handleRecordingSaved(rec)}
                onRecordingStateChange={setRecordingStatus}
                externalTriggerCount={mobileRecordTrigger}
                autoSaveInfo={autoSaveInfo}
                onOpenAutoSaveFolder={handleOpenAutoSaveFolder}
                onChangeAutoSaveFolder={() => void handleChangeAutoSaveFolder()}
              />

              {selectedRecording && (
                <div className="hidden lg:block">
                  <RecordingDetail
                    recording={selectedRecording}
                    config={config}
                    advancedMode={advancedMode}
                    eqSettings={userPrefs.eqSettings}
                    playbackRate={userPrefs.playbackRate}
                    onPlaybackRateChange={(playbackRate) => updateUserPrefs({ playbackRate })}
                    onUpdate={(u) => void handleUpdateRecording(u)}
                    onDelete={(id) => void handleSoftDelete(id)}
                    onStartVoiceOver={(rec) => setVoiceOverTarget(rec)}
                    onOpenAutoSaveFolder={
                      autoSaveInfo?.canOpenFolder ? handleOpenAutoSaveFolder : undefined
                    }
                  />
                </div>
              )}
            </div>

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
                autoSaveInfo={autoSaveInfo}
                onOpenAutoSaveFolder={handleOpenAutoSaveFolder}
              />
            </div>
          </div>

        {/* VIEW: Dedicated Library */}
        {activeView === 'library' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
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
                autoSaveInfo={autoSaveInfo}
                onOpenAutoSaveFolder={handleOpenAutoSaveFolder}
              />
            </div>
            <div className="lg:col-span-7 hidden lg:block">
              {selectedRecording ? (
                <RecordingDetail
                  recording={selectedRecording}
                  config={config}
                  advancedMode={advancedMode}
                  eqSettings={userPrefs.eqSettings}
                  playbackRate={userPrefs.playbackRate}
                  onPlaybackRateChange={(playbackRate) => updateUserPrefs({ playbackRate })}
                  onUpdate={(u) => void handleUpdateRecording(u)}
                  onDelete={(id) => void handleSoftDelete(id)}
                  onStartVoiceOver={(rec) => {
                    setVoiceOverTarget(rec);
                    navigateTo('recorder');
                  }}
                  onOpenAutoSaveFolder={
                    autoSaveInfo?.canOpenFolder ? handleOpenAutoSaveFolder : undefined
                  }
                />
              ) : (
                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-10 text-center text-sm text-slate-500 dark:text-slate-400">
                  Select any recording on the left to play back, mix 8 sound channels, trim, generate offline notes, or export.
                </div>
              )}
            </div>
          </div>
        )}

        {/* VIEW: Manager Console & Phase 5 Deployment (lazy-loaded & precached offline) */}
        {(activeView === 'manage' || activeView === 'deploy') && (
          <Suspense
            fallback={
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-8 text-center text-xs text-slate-500 dark:text-slate-400">
                Loading view…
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
                recordingFormat={userPrefs.recordingFormat}
                onRecordingFormatChange={(recordingFormat) =>
                  updateUserPrefs({ recordingFormat })
                }
              />
            )}
            {activeView === 'deploy' && <DeployPanel config={config} />}
          </Suspense>
        )}
      </main>

      {/* Mobile Native Bottom Sheet for Recording Playback / AI / Trim / Stems */}
      {mobileSheetOpen && selectedRecording && (
        <div
          className="fixed inset-0 z-50 lg:hidden flex flex-col justify-end bg-slate-950/50 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-label="Recording playback and notes"
        >
          <button
            type="button"
            aria-label="Dismiss playback sheet"
            onClick={() => setMobileSheetOpen(false)}
            className="flex-1 w-full cursor-default"
          />
          <RecordingDetail
            recording={selectedRecording}
            config={config}
            advancedMode={advancedMode}
            eqSettings={userPrefs.eqSettings}
            playbackRate={userPrefs.playbackRate}
            onPlaybackRateChange={(playbackRate) => updateUserPrefs({ playbackRate })}
            onUpdate={(u) => void handleUpdateRecording(u)}
            onDelete={(id) => void handleSoftDelete(id)}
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

      {/* Mobile Saved Recording Quick-Open Toast */}
      {savedMobileItem && !mobileSheetOpen && (
        <div
          role="status"
          className="fixed bottom-24 left-4 right-4 z-40 lg:hidden flex items-center justify-between gap-3 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 px-4 py-3 text-xs shadow-lg"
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
            <button
              type="button"
              onClick={() => setSavedMobileItem(null)}
              className="text-slate-300 dark:text-slate-600 font-medium cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Undo Delete Safety Toast */}
      {undoDeleteItem && (
        <div
          role="status"
          className="fixed bottom-20 md:bottom-6 right-4 z-40 flex items-center gap-3 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 px-4 py-3 text-xs shadow-lg"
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

      {/* Offline Status Banner */}
      <OfflineIndicator />

      {/* Mobile Native Fixed Bottom Dock */}
      <nav
        aria-label="Mobile navigation"
        className="md:hidden fixed bottom-0 left-0 right-0 z-30 min-h-[4rem] pt-1 pb-[calc(0.35rem+env(safe-area-inset-bottom,0px))] bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 grid grid-cols-4 items-center px-2"
      >
        <button
          type="button"
          onClick={() => navigateTo('recorder')}
          className={`flex flex-col items-center justify-center min-h-[48px] text-[11px] font-medium cursor-pointer ${
            activeView === 'recorder'
              ? 'text-blue-600 dark:text-blue-400'
              : 'text-slate-500 dark:text-slate-400'
          }`}
        >
          <Mic className="w-5 h-5" aria-hidden="true" />
          <span className="mt-0.5">Recorder</span>
        </button>

        <button
          type="button"
          onClick={() => {
            if (activeView !== 'recorder') navigateTo('recorder');
            setMobileRecordTrigger((n) => n + 1);
          }}
          aria-label={recordingStatus === 'idle' ? 'Quick start recording' : 'Stop recording'}
          className="flex flex-col items-center justify-center min-h-[48px] cursor-pointer"
        >
          <span
            className={`w-11 h-11 rounded-full flex items-center justify-center text-white shadow-sm ${
              recordingStatus === 'idle' ? 'bg-red-600' : 'bg-slate-900 dark:bg-red-700'
            }`}
          >
            {recordingStatus === 'idle' ? (
              <Mic className="w-5 h-5" aria-hidden="true" />
            ) : (
              <Square className="w-4 h-4 fill-current" aria-hidden="true" />
            )}
          </span>
        </button>

        <button
          type="button"
          onClick={() => navigateTo('library')}
          className={`flex flex-col items-center justify-center min-h-[48px] text-[11px] font-medium cursor-pointer ${
            activeView === 'library'
              ? 'text-blue-600 dark:text-blue-400'
              : 'text-slate-500 dark:text-slate-400'
          }`}
        >
          <FolderOpen className="w-5 h-5" aria-hidden="true" />
          <span className="mt-0.5">Library</span>
        </button>

        <button
          type="button"
          onClick={() => navigateTo('manage')}
          className={`flex flex-col items-center justify-center min-h-[48px] text-[11px] font-medium cursor-pointer ${
            activeView === 'manage' || activeView === 'deploy'
              ? 'text-blue-600 dark:text-blue-400'
              : 'text-slate-500 dark:text-slate-400'
          }`}
        >
          <Settings className="w-5 h-5" aria-hidden="true" />
          <span className="mt-0.5">Manage</span>
        </button>
      </nav>
    </div>
  );
}
