const {
  app,
  BrowserWindow,
  Menu,
  desktopCapturer,
  dialog,
  ipcMain,
  nativeTheme,
  net,
  protocol,
  session,
  shell,
} = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const APP_SCHEME = 'app';
const APP_HOST = 'ntk-reorder-suite';
const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}/`;
const IS_SMOKE_TEST = process.argv.includes('--ntk-smoke-test');
const DIST_DIR = path.resolve(__dirname, '..', 'dist');

// If launched as Windows Portable with an existing NTK-Data folder next to the exe, keep data portable.
let isPortableDataMode = false;
if (process.env.PORTABLE_EXECUTABLE_DIR) {
  const portableDataDir = path.join(process.env.PORTABLE_EXECUTABLE_DIR, 'NTK-Data');
  if (fs.existsSync(portableDataDir)) {
    isPortableDataMode = true;
    app.setPath('userData', portableDataDir);
  }
}

// Register privileged scheme before app is ready so IndexedDB, Web Audio, MediaRecorder, and ESM work offline.
protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

const gotSingleInstanceLock = IS_SMOKE_TEST ? true : app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}

let mainWindow = null;
const activeLiveStreams = new Map();

function getSettingsPath() {
  return path.join(app.getPath('userData'), 'ntk-desktop-settings.json');
}

function readDesktopSettings() {
  try {
    const raw = fs.readFileSync(getSettingsPath(), 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeJsonAtomic(filePath, payload) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp`;
  const data = Buffer.from(JSON.stringify(payload, null, 2), 'utf8');
  const fd = fs.openSync(tmpPath, 'w');
  try {
    fs.writeSync(fd, data, 0, data.length);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpPath, filePath);
}

function getDefaultBaseDir() {
  if (isPortableDataMode && process.env.PORTABLE_EXECUTABLE_DIR) {
    return path.join(process.env.PORTABLE_EXECUTABLE_DIR, 'NTK-Data');
  }
  return path.join(app.getPath('documents'), 'NTK Reorder Suite');
}

function getAutoSavePaths() {
  const settings = readDesktopSettings();
  let baseDir = getDefaultBaseDir();
  if (typeof settings.autoSaveDir === 'string' && settings.autoSaveDir.trim()) {
    const candidate = path.resolve(settings.autoSaveDir.trim());
    try {
      fs.mkdirSync(candidate, { recursive: true });
      baseDir = candidate;
    } catch {
      // Fall back to default Documents folder if custom path is unavailable
    }
  }
  const recordingsDir = path.join(baseDir, 'Recordings');
  const liveDir = path.join(baseDir, 'Live-AutoSave');
  fs.mkdirSync(recordingsDir, { recursive: true });
  fs.mkdirSync(liveDir, { recursive: true });
  return {
    baseDir,
    recordingsDir,
    liveDir,
    platform: process.platform,
    isPortableData: isPortableDataMode,
    canChangeFolder: true,
  };
}

function sanitizeId(raw) {
  const clean = String(raw || '').replace(/[^a-zA-Z0-9_-]+/g, '_');
  return clean.slice(0, 64) || `draft_${Date.now()}`;
}

function sanitizeFilenamePart(raw) {
  const clean = String(raw || 'Recording')
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 64);
  return clean || 'Recording';
}

function mimeToExt(mimeType) {
  const lower = String(mimeType || '').toLowerCase();
  if (lower.includes('wav')) return 'wav';
  if (lower.includes('mp4') || lower.includes('m4a')) return 'm4a';
  if (lower.includes('mpeg') || lower.includes('mp3')) return 'mp3';
  if (lower.includes('ogg')) return 'ogg';
  return 'webm';
}

function formatStampForFile(ts) {
  const d = new Date(ts || Date.now());
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
}

function uniqueTargetPath(dir, baseName, ext) {
  let candidate = path.join(dir, `${baseName}.${ext}`);
  let idx = 2;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${baseName}_${idx}.${ext}`);
    idx++;
  }
  return candidate;
}

function closeActiveStream(draftId) {
  const entry = activeLiveStreams.get(draftId);
  if (!entry) return null;
  try {
    fs.fsyncSync(entry.fd);
  } catch {
    // Ignore fsync failure on close
  }
  try {
    fs.closeSync(entry.fd);
  } catch {
    // Ignore close failure
  }
  activeLiveStreams.delete(draftId);
  return entry;
}

function createAppMenu() {
  const template = [
    {
      label: 'File',
      submenu: [
        { role: 'reload', label: 'Reload Studio' },
        { type: 'separator' },
        { role: 'quit', label: 'Exit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function registerAppProtocol() {
  protocol.handle(APP_SCHEME, async (request) => {
    const reqUrl = new URL(request.url);
    let pathname = '/';
    try {
      pathname = decodeURIComponent(reqUrl.pathname || '/');
    } catch {
      return new Response('Bad Request', { status: 400 });
    }

    if (pathname === '/api/health') {
      return new Response(
        JSON.stringify({
          ok: true,
          app: 'NTK Reorder Suite',
          mode: 'offline-desktop',
          runtime: 'electron',
          storageOk: true,
        }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
        }
      );
    }

    if (pathname.startsWith('/api/')) {
      return new Response(
        JSON.stringify({
          error: 'Running in pure offline desktop mode (Optional AI server not enabled).',
        }),
        {
          status: 503,
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
        }
      );
    }

    if (pathname.includes('..') || pathname.includes('\\')) {
      return new Response('Forbidden', { status: 403 });
    }

    const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    let targetFile = path.resolve(DIST_DIR, rel);
    if (targetFile !== DIST_DIR && !targetFile.startsWith(DIST_DIR + path.sep)) {
      return new Response('Forbidden', { status: 403 });
    }

    if (!fs.existsSync(targetFile) || fs.statSync(targetFile).isDirectory()) {
      targetFile = path.join(DIST_DIR, 'index.html');
    }

    return net.fetch(pathToFileURL(targetFile).toString());
  });
}

function configurePermissionsAndDownloads() {
  const allowedPermissions = new Set([
    'media',
    'audioCapture',
    'display-capture',
    'clipboard-read',
    'clipboard-sanitized-write',
    'notifications',
  ]);

  session.defaultSession.setPermissionCheckHandler((_wc, permission) => {
    return allowedPermissions.has(permission);
  });

  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(allowedPermissions.has(permission));
  });

  if (typeof session.defaultSession.setDisplayMediaRequestHandler === 'function') {
    session.defaultSession.setDisplayMediaRequestHandler(async (_request, callback) => {
      try {
        const sources = await desktopCapturer.getSources({ types: ['screen'] });
        if (sources.length > 0) {
          callback({ video: sources[0], audio: 'loopback' });
          return;
        }
      } catch {
        // Ignore if display capture is unavailable
      }
      callback({});
    });
  }

  session.defaultSession.on('will-download', (_event, item) => {
    const paths = getAutoSavePaths();
    item.setSaveDialogOptions({
      title: 'Save File — NTK Reorder Suite',
      defaultPath: path.join(paths.recordingsDir, item.getFilename()),
    });
  });
}

function registerDesktopIpc() {
  ipcMain.handle('ntk:get-autosave-info', () => {
    return getAutoSavePaths();
  });

  ipcMain.handle('ntk:open-autosave-folder', async (_ev, payload) => {
    const paths = getAutoSavePaths();
    const target =
      payload?.target === 'live'
        ? paths.liveDir
        : payload?.target === 'base'
          ? paths.baseDir
          : paths.recordingsDir;
    const errMsg = await shell.openPath(target);
    return { ok: !errMsg, path: target, error: errMsg || undefined };
  });

  ipcMain.handle('ntk:choose-autosave-folder', async () => {
    const current = getAutoSavePaths();
    const res = await dialog.showOpenDialog(mainWindow || undefined, {
      title: 'Choose Auto-Save Folder for NTK Reorder Suite',
      defaultPath: current.baseDir,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || !res.filePaths || res.filePaths.length === 0) {
      return { canceled: true, info: current };
    }
    const chosen = path.resolve(res.filePaths[0]);
    const testRecordings = path.join(chosen, 'Recordings');
    const testLive = path.join(chosen, 'Live-AutoSave');
    fs.mkdirSync(testRecordings, { recursive: true });
    fs.mkdirSync(testLive, { recursive: true });

    const settings = readDesktopSettings();
    settings.autoSaveDir = chosen;
    writeJsonAtomic(getSettingsPath(), settings);
    return { canceled: false, info: getAutoSavePaths() };
  });

  ipcMain.handle('ntk:live-start', (_ev, payload) => {
    const paths = getAutoSavePaths();
    const draftId = sanitizeId(payload?.draftId);
    closeActiveStream(draftId);

    const ext = mimeToExt(payload?.mimeType);
    const audioFileName = `LIVE_${draftId}.${ext}`;
    const metaFileName = `LIVE_${draftId}.meta.json`;
    const audioPath = path.join(paths.liveDir, audioFileName);
    const metaPath = path.join(paths.liveDir, metaFileName);

    const meta = {
      draftId,
      title: String(payload?.title || 'Live Recording'),
      workerTag: String(payload?.workerTag || ''),
      folder: String(payload?.folder || 'General'),
      mimeType: String(payload?.mimeType || 'audio/webm'),
      startedAt: Number(payload?.startedAt || Date.now()),
      updatedAt: Date.now(),
      durationSec: 0,
      sizeBytes: 0,
      audioFileName,
      bookmarks: Array.isArray(payload?.bookmarks) ? payload.bookmarks : [],
    };

    const fd = fs.openSync(audioPath, 'a');
    writeJsonAtomic(metaPath, meta);
    activeLiveStreams.set(draftId, {
      fd,
      audioPath,
      metaPath,
      sizeBytes: fs.existsSync(audioPath) ? fs.statSync(audioPath).size : 0,
      meta,
    });

    return {
      ok: true,
      draftId,
      audioPath,
      metaPath,
      liveDir: paths.liveDir,
      recordingsDir: paths.recordingsDir,
    };
  });

  ipcMain.handle('ntk:live-append', (_ev, payload) => {
    const draftId = sanitizeId(payload?.draftId);
    const entry = activeLiveStreams.get(draftId);
    if (!entry) {
      return { ok: false, error: 'Live stream not open' };
    }
    const raw = payload?.chunkBytes;
    const buf = raw instanceof Uint8Array ? Buffer.from(raw) : Buffer.from(raw || []);
    if (buf.length > 0) {
      fs.writeSync(entry.fd, buf, 0, buf.length);
      fs.fsyncSync(entry.fd);
      entry.sizeBytes += buf.length;
    }

    entry.meta = {
      ...entry.meta,
      title: typeof payload?.title === 'string' && payload.title ? payload.title : entry.meta.title,
      workerTag: typeof payload?.workerTag === 'string' ? payload.workerTag : entry.meta.workerTag,
      folder: typeof payload?.folder === 'string' && payload.folder ? payload.folder : entry.meta.folder,
      durationSec:
        typeof payload?.durationSec === 'number' && Number.isFinite(payload.durationSec)
          ? payload.durationSec
          : entry.meta.durationSec,
      bookmarks: Array.isArray(payload?.bookmarks) ? payload.bookmarks : entry.meta.bookmarks,
      sizeBytes: entry.sizeBytes,
      updatedAt: Date.now(),
    };
    writeJsonAtomic(entry.metaPath, entry.meta);

    return {
      ok: true,
      sizeBytes: entry.sizeBytes,
      savedAt: entry.meta.updatedAt,
      audioPath: entry.audioPath,
    };
  });

  ipcMain.handle('ntk:live-update-meta', (_ev, payload) => {
    const draftId = sanitizeId(payload?.draftId);
    const entry = activeLiveStreams.get(draftId);
    if (!entry) {
      return { ok: false, error: 'Live stream not open' };
    }
    entry.meta = {
      ...entry.meta,
      title: typeof payload?.title === 'string' && payload.title ? payload.title : entry.meta.title,
      workerTag: typeof payload?.workerTag === 'string' ? payload.workerTag : entry.meta.workerTag,
      folder: typeof payload?.folder === 'string' && payload.folder ? payload.folder : entry.meta.folder,
      durationSec:
        typeof payload?.durationSec === 'number' && Number.isFinite(payload.durationSec)
          ? payload.durationSec
          : entry.meta.durationSec,
      bookmarks: Array.isArray(payload?.bookmarks) ? payload.bookmarks : entry.meta.bookmarks,
      updatedAt: Date.now(),
    };
    writeJsonAtomic(entry.metaPath, entry.meta);
    return { ok: true, updatedAt: entry.meta.updatedAt };
  });

  ipcMain.handle('ntk:live-finalize', (_ev, payload) => {
    const paths = getAutoSavePaths();
    const draftId = sanitizeId(payload?.draftId);
    const entry = closeActiveStream(draftId);

    const ext = mimeToExt(payload?.mimeType || entry?.meta?.mimeType);
    const titlePart = sanitizeFilenamePart(payload?.title || entry?.meta?.title || 'Recording');
    const stamp = formatStampForFile(payload?.startedAt || entry?.meta?.startedAt || Date.now());
    const targetPath = uniqueTargetPath(paths.recordingsDir, `${stamp}_${titlePart}`, ext);

    const finalBytes = payload?.finalBytes;
    if (finalBytes && (finalBytes instanceof Uint8Array || Array.isArray(finalBytes)) && finalBytes.length > 0) {
      const buf = Buffer.from(finalBytes);
      const outFd = fs.openSync(targetPath, 'w');
      try {
        fs.writeSync(outFd, buf, 0, buf.length);
        fs.fsyncSync(outFd);
      } finally {
        fs.closeSync(outFd);
      }
    } else if (entry && fs.existsSync(entry.audioPath)) {
      fs.copyFileSync(entry.audioPath, targetPath);
    }

    if (entry) {
      fs.rmSync(entry.audioPath, { force: true });
      fs.rmSync(entry.metaPath, { force: true });
    }

    return {
      ok: true,
      savedFilePath: targetPath,
      recordingsDir: paths.recordingsDir,
    };
  });

  ipcMain.handle('ntk:live-discard', (_ev, payload) => {
    const paths = getAutoSavePaths();
    const draftId = sanitizeId(payload?.draftId);
    const entry = closeActiveStream(draftId);
    if (entry) {
      fs.rmSync(entry.audioPath, { force: true });
      fs.rmSync(entry.metaPath, { force: true });
    } else {
      const entries = fs.readdirSync(paths.liveDir);
      for (const name of entries) {
        if (name.startsWith(`LIVE_${draftId}.`)) {
          fs.rmSync(path.join(paths.liveDir, name), { force: true });
        }
      }
    }
    return { ok: true };
  });

  ipcMain.handle('ntk:live-list-recovery', () => {
    const paths = getAutoSavePaths();
    const files = fs.readdirSync(paths.liveDir);
    const items = [];
    const claimedAudio = new Set();

    for (const file of files) {
      if (!file.startsWith('LIVE_') || !file.endsWith('.meta.json')) continue;
      const metaPath = path.join(paths.liveDir, file);
      try {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
        const draftId = sanitizeId(meta.draftId);
        if (activeLiveStreams.has(draftId)) continue;
        const audioPath = meta.audioFileName
          ? path.resolve(paths.liveDir, path.basename(meta.audioFileName))
          : '';
        if (!audioPath || !fs.existsSync(audioPath)) continue;
        const stat = fs.statSync(audioPath);
        if (stat.size <= 0) continue;
        claimedAudio.add(path.basename(audioPath));
        items.push({
          ...meta,
          draftId,
          sizeBytes: stat.size,
          audioPath,
        });
      } catch {
        // Ignore malformed metadata
      }
    }

    // Also recover orphan audio files if power died before initial meta.json rename
    for (const file of files) {
      if (!file.startsWith('LIVE_') || file.endsWith('.json') || file.endsWith('.tmp')) continue;
      if (claimedAudio.has(file)) continue;
      const audioPath = path.join(paths.liveDir, file);
      const stat = fs.statSync(audioPath);
      if (stat.size <= 0) continue;
      const draftId = sanitizeId(file.replace(/^LIVE_/, '').replace(/\.[^.]+$/, ''));
      if (activeLiveStreams.has(draftId)) continue;
      items.push({
        draftId,
        title: `Recovered Power-Loss Recording (${formatStampForFile(stat.mtimeMs)})`,
        workerTag: '',
        folder: 'General',
        mimeType: file.endsWith('.m4a') ? 'audio/mp4' : 'audio/webm',
        startedAt: stat.birthtimeMs || stat.mtimeMs,
        updatedAt: stat.mtimeMs,
        durationSec: Math.max(2, Math.round(stat.size / 6000)),
        sizeBytes: stat.size,
        audioFileName: file,
        audioPath,
        bookmarks: [],
      });
    }

    items.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    return items;
  });

  ipcMain.handle('ntk:live-read-recovery', (_ev, payload) => {
    const paths = getAutoSavePaths();
    const draftId = sanitizeId(payload?.draftId);
    const files = fs.readdirSync(paths.liveDir);
    const metaFile = `LIVE_${draftId}.meta.json`;
    let meta = null;
    let audioPath = null;

    if (files.includes(metaFile)) {
      try {
        meta = JSON.parse(fs.readFileSync(path.join(paths.liveDir, metaFile), 'utf8'));
        if (meta?.audioFileName) {
          const safeAudio = path.basename(String(meta.audioFileName));
          const resolved = path.resolve(paths.liveDir, safeAudio);
          if (resolved.startsWith(paths.liveDir + path.sep) && fs.existsSync(resolved)) {
            audioPath = resolved;
          }
        }
      } catch {
        meta = null;
      }
    }

    if (!audioPath) {
      const candidate = files.find(
        (f) => f.startsWith(`LIVE_${draftId}.`) && !f.endsWith('.json') && !f.endsWith('.tmp')
      );
      if (candidate) {
        audioPath = path.join(paths.liveDir, candidate);
      }
    }

    if (!audioPath || !fs.existsSync(audioPath)) {
      return { ok: false, error: 'Recovery audio file missing' };
    }

    const bytes = fs.readFileSync(audioPath);
    return {
      ok: true,
      bytes: new Uint8Array(bytes),
      meta: meta || {
        draftId,
        title: 'Recovered Recording',
        workerTag: '',
        folder: 'General',
        mimeType: 'audio/webm',
        startedAt: Date.now(),
        durationSec: Math.max(2, Math.round(bytes.length / 6000)),
        bookmarks: [],
      },
      audioPath,
    };
  });

  if (IS_SMOKE_TEST) {
    ipcMain.handle('ntk:smoke-simulate-power-loss', (_ev, payload) => {
      const draftId = sanitizeId(payload?.draftId);
      const entry = closeActiveStream(draftId);
      return { ok: Boolean(entry), audioPath: entry?.audioPath || null };
    });
  }
}

function createMainWindow() {
  const iconPng = path.join(__dirname, '..', 'public', 'pwa-512x512.png');
  const win = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 380,
    minHeight: 620,
    show: !IS_SMOKE_TEST,
    title: 'NTK Reorder Suite',
    icon: fs.existsSync(iconPng) ? iconPng : undefined,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#020617' : '#F8FAFC',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  if (IS_SMOKE_TEST) {
    const errors = [];
    win.webContents.on('console-message', (ev) => {
      if (ev.level === 'error') errors.push(`console:${ev.message}`);
    });
    win.webContents.on('render-process-gone', (_ev, details) => {
      errors.push(`render-gone:${details.reason}`);
    });
    win.webContents.on('did-fail-load', (_ev, errorCode, errorDesc) => {
      errors.push(`did-fail-load:${errorCode}:${errorDesc}`);
    });
    win.webContents.once('did-finish-load', async () => {
      try {
        await new Promise((r) => setTimeout(r, 900));
        const info = await win.webContents.executeJavaScript(`(async () => {
          const root = document.getElementById('root');
          const api = window.ntkDesktop;
          let autoSaveInfo = null;
          let powerOutageRecoveryOk = false;
          let editedFlagPreserved = false;
          if (api && api.liveStart) {
            autoSaveInfo = await api.getAutoSaveInfo();
            const testId = 'smoke_' + Date.now();
            await api.liveStart({
              draftId: testId,
              title: 'Smoke Test Recording',
              workerTag: 'Tester',
              folder: 'General',
              mimeType: 'audio/webm',
              startedAt: Date.now(),
              bookmarks: [{ id: 'bm_smoke', timeSec: 1.5, note: 'Initial Flag' }],
            });
            await api.liveAppend({
              draftId: testId,
              chunkBytes: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]),
              durationSec: 2,
              bookmarks: [{ id: 'bm_smoke', timeSec: 1.5, note: 'Initial Flag' }],
            });
            await api.liveUpdateMeta({
              draftId: testId,
              bookmarks: [{ id: 'bm_smoke', timeSec: 3.2, note: 'Edited Flag Note' }],
              durationSec: 4,
            });
            await api.simulatePowerLoss(testId);
            const list = await api.liveListRecovery();
            const found = list.find((d) => d.draftId === testId);
            const readRes = found ? await api.liveReadRecovery(testId) : null;
            powerOutageRecoveryOk = Boolean(
              found && readRes && readRes.ok && readRes.bytes && readRes.bytes.length === 8
            );
            editedFlagPreserved = Boolean(
              readRes &&
                readRes.meta &&
                Array.isArray(readRes.meta.bookmarks) &&
                readRes.meta.bookmarks[0] &&
                readRes.meta.bookmarks[0].note === 'Edited Flag Note' &&
                readRes.meta.bookmarks[0].timeSec === 3.2
            );
            await api.liveDiscard(testId);
          }
          return {
            title: document.title,
            rootLength: root ? root.innerHTML.length : 0,
            hasBodyText: (document.body?.innerText || '').trim().length > 0,
            isDesktopBridge: Boolean(api && api.isDesktop),
            origin: window.location.origin,
            hasFormatSelector: Boolean(document.getElementById('rec-format')),
            autoSaveRecordingsDir: autoSaveInfo ? autoSaveInfo.recordingsDir : null,
            powerOutageRecoveryOk,
            editedFlagPreserved,
          };
        })()`);
        const ok = Boolean(
          info.rootLength > 100 &&
            info.hasBodyText &&
            info.isDesktopBridge &&
            info.hasFormatSelector &&
            info.powerOutageRecoveryOk &&
            info.editedFlagPreserved &&
            errors.length === 0
        );
        console.log(JSON.stringify({ ok, ...info, errors }));
        app.exit(ok ? 0 : 1);
      } catch (err) {
        console.error(JSON.stringify({ ok: false, error: String(err), errors }));
        app.exit(1);
      }
    });
  }

  void win.loadURL(APP_ORIGIN);
  mainWindow = win;
  return win;
}

ipcMain.on('ntk:set-theme', (_event, payload) => {
  try {
    const mode = payload?.mode;
    const isDark = Boolean(payload?.isDark);
    if (mode === 'light' || mode === 'dark' || mode === 'system') {
      nativeTheme.themeSource = mode;
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setBackgroundColor(isDark ? '#020617' : '#F8FAFC');
    }
  } catch {
    // Ignore theme sync errors
  }
});

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.on('before-quit', () => {
  for (const draftId of Array.from(activeLiveStreams.keys())) {
    closeActiveStream(draftId);
  }
});

app.whenReady().then(() => {
  if (!IS_SMOKE_TEST) createAppMenu();
  registerAppProtocol();
  configurePermissionsAndDownloads();
  registerDesktopIpc();
  createMainWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
