const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ntkDesktop', {
  isDesktop: true,
  platform: process.platform,
  setTheme: (mode, isDark) => {
    ipcRenderer.send('ntk:set-theme', { mode, isDark });
  },
  getAutoSaveInfo: () => ipcRenderer.invoke('ntk:get-autosave-info'),
  openAutoSaveFolder: (target) => ipcRenderer.invoke('ntk:open-autosave-folder', { target }),
  chooseAutoSaveFolder: () => ipcRenderer.invoke('ntk:choose-autosave-folder'),
  liveStart: (payload) => ipcRenderer.invoke('ntk:live-start', payload),
  liveAppend: (payload) => ipcRenderer.invoke('ntk:live-append', payload),
  liveUpdateMeta: (payload) => ipcRenderer.invoke('ntk:live-update-meta', payload),
  liveFinalize: (payload) => ipcRenderer.invoke('ntk:live-finalize', payload),
  liveDiscard: (draftId) => ipcRenderer.invoke('ntk:live-discard', { draftId }),
  liveListRecovery: () => ipcRenderer.invoke('ntk:live-list-recovery'),
  liveReadRecovery: (draftId) => ipcRenderer.invoke('ntk:live-read-recovery', { draftId }),
  simulatePowerLoss: (draftId) => ipcRenderer.invoke('ntk:smoke-simulate-power-loss', { draftId }),
});
