const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ntkDesktop', {
  isDesktop: true,
  platform: process.platform,
  setTheme: (mode, isDark) => {
    ipcRenderer.send('ntk:set-theme', { mode, isDark });
  },
  getAutoSaveInfo: () => ipcRenderer.invoke('ntk:get-autosave-info'),
  getDiskSpace: () => ipcRenderer.invoke('ntk:get-disk-space'),
  openAutoSaveFolder: (target) => ipcRenderer.invoke('ntk:open-autosave-folder', { target }),
  chooseAutoSaveFolder: () => ipcRenderer.invoke('ntk:choose-autosave-folder'),
  liveStart: (payload) => ipcRenderer.invoke('ntk:live-start', payload),
  liveAppend: (payload) => ipcRenderer.invoke('ntk:live-append', payload),
  liveUpdateMeta: (payload) => ipcRenderer.invoke('ntk:live-update-meta', payload),
  liveFinalize: (payload) => ipcRenderer.invoke('ntk:live-finalize', payload),
  liveDiscard: (draftId) => ipcRenderer.invoke('ntk:live-discard', { draftId }),
  liveListRecovery: () => ipcRenderer.invoke('ntk:live-list-recovery'),
  liveReadRecovery: (draftId) => ipcRenderer.invoke('ntk:live-read-recovery', { draftId }),
  deleteDiskFile: (payload) => ipcRenderer.invoke('ntk:delete-disk-file', payload),
  readFileSlice: (payload) => ipcRenderer.invoke('ntk:read-file-slice', payload),
  setCompactMode: (payload) => ipcRenderer.invoke('ntk:set-compact-mode', payload),
  setAlwaysOnTop: (alwaysOnTop) => ipcRenderer.invoke('ntk:set-always-on-top', { alwaysOnTop }),
  setRecordingState: (state) => {
    ipcRenderer.send('ntk:set-recording-state', { state });
  },
  onGlobalShortcut: (cb) => {
    const listener = (_ev, action) => cb(action);
    ipcRenderer.on('ntk:global-shortcut', listener);
    return () => ipcRenderer.removeListener('ntk:global-shortcut', listener);
  },
  scanLocalModels: () => ipcRenderer.invoke('ntk:scan-local-models'),
  aiRequest: (payload) => ipcRenderer.invoke('ntk:ai-request', payload),
  simulatePowerLoss: (draftId) => ipcRenderer.invoke('ntk:smoke-simulate-power-loss', { draftId }),
});
