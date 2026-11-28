const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  desktopCapturer,
  dialog,
  globalShortcut,
  ipcMain,
  nativeImage,
  nativeTheme,
  net,
  protocol,
  session,
  shell,
} = require('electron');
const { execFile } = require('node:child_process');
const dns = require('node:dns').promises;
const fs = require('node:fs');
const netMod = require('node:net');
const path = require('node:path');
const { Readable } = require('node:stream');
const { pathToFileURL } = require('node:url');

const APP_SCHEME = 'app';
const APP_HOST = 'ntk-reorder-suite';
const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}/`;
const IS_SMOKE_TEST = process.argv.includes('--ntk-smoke-test');
const DIST_DIR = path.resolve(__dirname, '..', 'dist');

let isPortableDataMode = false;
if (process.env.PORTABLE_EXECUTABLE_DIR) {
  const portableDataDir = path.join(process.env.PORTABLE_EXECUTABLE_DIR, 'NTK-Data');
  if (fs.existsSync(portableDataDir)) {
    isPortableDataMode = true;
    app.setPath('userData', portableDataDir);
  }
}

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
let appTray = null;
let savedNormalBounds = { width: 1240, height: 820 };
let activeRecordingState = 'idle';
let isQuittingForce = false;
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
      // Fallback to default Documents folder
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

function isAllowedRecordingDiskPath(candidatePath) {
  if (!candidatePath || typeof candidatePath !== 'string') return null;
  const paths = getAutoSavePaths();
  const resolved = path.resolve(candidatePath);
  const recPrefix = path.resolve(paths.recordingsDir) + path.sep;
  const livePrefix = path.resolve(paths.liveDir) + path.sep;
  if (resolved.startsWith(recPrefix) || resolved.startsWith(livePrefix)) {
    return resolved;
  }
  return null;
}

function buildWavHeaderBuffer(dataByteLength, sampleRate, channels = 1) {
  const numChannels = Math.max(1, Math.min(2, channels || 1));
  const safeRate = Math.max(8000, Math.round(sampleRate || 48000));
  const safeData = Math.max(0, Math.floor(dataByteLength || 0));
  const bitsPerSample = 16;
  const byteRate = (safeRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const buf = Buffer.alloc(44);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + safeData, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(numChannels, 22);
  buf.writeUInt32LE(safeRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(safeData, 40);
  return buf;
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
    // Ignore
  }
  try {
    fs.closeSync(entry.fd);
  } catch {
    // Ignore
  }
  activeLiveStreams.delete(draftId);
  return entry;
}

function isLoopbackHost(hostname) {
  const lower = String(hostname || '').toLowerCase();
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '::1';
}

function isPrivateIp(ip) {
  if (netMod.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (netMod.isIPv6(ip)) {
    const low = ip.toLowerCase();
    return low === '::1' || low.startsWith('fc') || low.startsWith('fd') || low.startsWith('fe80');
  }
  return true;
}

async function validateAiUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error('Malformed endpoint URL.');
  }
  if (isLoopbackHost(parsed.hostname)) {
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('Localhost endpoint must use http:// or https://.');
    }
    return parsed.toString();
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Remote AI endpoints must use HTTPS.');
  }
  if (netMod.isIP(parsed.hostname) && isPrivateIp(parsed.hostname)) {
    throw new Error('Private network IP addresses are blocked.');
  }
  const addrs = await dns.lookup(parsed.hostname, { all: true }).catch(() => []);
  if (addrs.some((a) => isPrivateIp(a.address))) {
    throw new Error('Endpoint resolves to a blocked private address.');
  }
  return parsed.toString();
}

function createAppMenu() {
  const template = [
    {
      label: 'File',
      submenu: [
        { role: 'reload', label: 'Reload Studio' },
        { type: 'separator' },
        {
          label: 'Exit',
          click: () => {
            isQuittingForce = true;
            app.quit();
          },
        },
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

function setupSystemTray() {
  try {
    const iconPath = path.join(__dirname, '..', 'build', 'icon.png');
    if (!fs.existsSync(iconPath)) return;
    const img = nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 });
    appTray = new Tray(img);
    appTray.setToolTip('NTK Reorder Suite — Ready');
    const contextMenu = Menu.buildFromTemplate([
      {
        label: 'Show NTK Reorder Suite',
        click: () => {
          if (mainWindow) {
            mainWindow.show();
            if (mainWindow.isMinimized()) mainWindow.restore();
            mainWindow.focus();
          }
        },
      },
      {
        label: 'Start / Stop Recording (Ctrl+Shift+R)',
        click: () => mainWindow?.webContents.send('ntk:global-shortcut', 'toggle-record'),
      },
      {
        label: 'Mark Moment Flag (Ctrl+Shift+M)',
        click: () => mainWindow?.webContents.send('ntk:global-shortcut', 'mark-flag'),
      },
      { type: 'separator' },
      {
        label: 'Quit',
        click: () => {
          isQuittingForce = true;
          app.quit();
        },
      },
    ]);
    appTray.setContextMenu(contextMenu);
    appTray.on('double-click', () => {
      if (mainWindow) {
        mainWindow.show();
        mainWindow.focus();
      }
    });
  } catch {
    // Tray optional on headless Linux
  }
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

    // Direct-to-disk streaming media playback with full HTTP Range seeking for multi-hour recordings
    if (pathname === '/__local-media__') {
      const requestedPath = reqUrl.searchParams.get('file') || '';
      const safeFile = isAllowedRecordingDiskPath(requestedPath);
      if (!safeFile || !fs.existsSync(safeFile)) {
        return new Response('Not Found', { status: 404 });
      }
      const stat = fs.statSync(safeFile);
      const ext = path.extname(safeFile).toLowerCase();
      const mimeType =
        ext === '.mp3'
          ? 'audio/mpeg'
          : ext === '.wav'
            ? 'audio/wav'
            : ext === '.m4a'
              ? 'audio/mp4'
              : ext === '.ogg'
                ? 'audio/ogg'
                : 'audio/webm';

      const rangeHeader = request.headers.get('range');
      if (rangeHeader && rangeHeader.startsWith('bytes=')) {
        const parts = rangeHeader.replace('bytes=', '').split('-');
        const start = Math.max(0, Number.parseInt(parts[0], 10) || 0);
        const end = parts[1] ? Math.min(stat.size - 1, Number.parseInt(parts[1], 10)) : stat.size - 1;
        if (start > end || start >= stat.size) {
          return new Response(null, {
            status: 416,
            headers: { 'Content-Range': `bytes */${stat.size}` },
          });
        }
        const chunkLen = end - start + 1;
        const stream = fs.createReadStream(safeFile, { start, end });
        return new Response(Readable.toWeb(stream), {
          status: 206,
          headers: {
            'Content-Type': mimeType,
            'Content-Length': String(chunkLen),
            'Content-Range': `bytes ${start}-${end}/${stat.size}`,
            'Accept-Ranges': 'bytes',
          },
        });
      }

      const stream = fs.createReadStream(safeFile);
      return new Response(Readable.toWeb(stream), {
        status: 200,
        headers: {
          'Content-Type': mimeType,
          'Content-Length': String(stat.size),
          'Accept-Ranges': 'bytes',
        },
      });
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
        { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8' } }
      );
    }

    if (pathname.startsWith('/api/')) {
      return new Response(
        JSON.stringify({
          error: 'Desktop standalone mode: configure free Hybrid API keys or local models directly in Settings.',
        }),
        { status: 503, headers: { 'Content-Type': 'application/json; charset=utf-8' } }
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

  session.defaultSession.setPermissionCheckHandler((_wc, permission) => allowedPermissions.has(permission));
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) =>
    callback(allowedPermissions.has(permission))
  );

  if (typeof session.defaultSession.setDisplayMediaRequestHandler === 'function') {
    session.defaultSession.setDisplayMediaRequestHandler(async (_request, callback) => {
      try {
        const sources = await desktopCapturer.getSources({ types: ['screen'] });
        if (sources.length > 0) {
          callback({ video: sources[0], audio: 'loopback' });
          return;
        }
      } catch {
        // Ignore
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

async function probeJsonEndpoint(url, timeoutMs = 1200) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return null;
    return await res.json().catch(() => ({ ok: true }));
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function commandExists(binName) {
  return new Promise((resolve) => {
    const checker = process.platform === 'win32' ? 'where' : 'which';
    execFile(checker, [binName], { timeout: 1500 }, (err, stdout) => {
      resolve(!err && Boolean(String(stdout || '').trim()));
    });
  });
}

function registerDesktopIpc() {
  ipcMain.handle('ntk:get-autosave-info', () => getAutoSavePaths());

  ipcMain.handle('ntk:get-disk-space', () => {
    const paths = getAutoSavePaths();
    try {
      const stat = fs.statfsSync(paths.recordingsDir);
      const bsize = Number(stat.bsize || 4096);
      const freeBytes = Number(stat.bavail || 0) * bsize;
      const totalBytes = Number(stat.blocks || 0) * bsize;
      return { ok: true, freeBytes, totalBytes, recordingsDir: paths.recordingsDir };
    } catch {
      return { ok: false, freeBytes: 0, totalBytes: 0, recordingsDir: paths.recordingsDir };
    }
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
    fs.mkdirSync(path.join(chosen, 'Recordings'), { recursive: true });
    fs.mkdirSync(path.join(chosen, 'Live-AutoSave'), { recursive: true });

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

    const fd = fs.openSync(audioPath, 'w+');
    let initialBytes = 0;
    if (payload?.headerBytes && (payload.headerBytes instanceof Uint8Array || Array.isArray(payload.headerBytes))) {
      const hdr = Buffer.from(payload.headerBytes);
      if (hdr.length > 0) {
        fs.writeSync(fd, hdr, 0, hdr.length, 0);
        fs.fsyncSync(fd);
        initialBytes = hdr.length;
      }
    }

    const meta = {
      draftId,
      title: String(payload?.title || 'Live Recording'),
      workerTag: String(payload?.workerTag || ''),
      folder: String(payload?.folder || 'General'),
      mimeType: String(payload?.mimeType || 'audio/webm'),
      startedAt: Number(payload?.startedAt || Date.now()),
      updatedAt: Date.now(),
      durationSec: 0,
      sizeBytes: initialBytes,
      audioFileName,
      bookmarks: Array.isArray(payload?.bookmarks) ? payload.bookmarks : [],
    };

    writeJsonAtomic(metaPath, meta);
    activeLiveStreams.set(draftId, {
      fd,
      audioPath,
      metaPath,
      sizeBytes: initialBytes,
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
    const entry = activeLiveStreams.get(draftId);

    // Patch 44-byte RIFF WAV header in-place on disk so multi-hour WAVs finalize in milliseconds!
    if (entry && payload?.patchWavHeader && typeof payload.patchWavHeader.dataByteLength === 'number') {
      try {
        const hdr = buildWavHeaderBuffer(
          payload.patchWavHeader.dataByteLength,
          payload.patchWavHeader.sampleRate,
          payload.patchWavHeader.channels
        );
        fs.writeSync(entry.fd, hdr, 0, hdr.length, 0);
        fs.fsyncSync(entry.fd);
      } catch {
        // Ignore header patch failure
      }
    }

    const closed = closeActiveStream(draftId);
    const ext = mimeToExt(payload?.mimeType || closed?.meta?.mimeType);
    const titlePart = sanitizeFilenamePart(payload?.title || closed?.meta?.title || 'Recording');
    const stamp = formatStampForFile(payload?.startedAt || closed?.meta?.startedAt || Date.now());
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
      if (closed && fs.existsSync(closed.audioPath)) {
        fs.rmSync(closed.audioPath, { force: true });
      }
    } else if (closed && fs.existsSync(closed.audioPath)) {
      try {
        fs.renameSync(closed.audioPath, targetPath);
      } catch {
        fs.copyFileSync(closed.audioPath, targetPath);
        fs.rmSync(closed.audioPath, { force: true });
      }
    }

    if (closed && fs.existsSync(closed.metaPath)) {
      fs.rmSync(closed.metaPath, { force: true });
    }

    const finalSize = fs.existsSync(targetPath) ? fs.statSync(targetPath).size : 0;
    return {
      ok: true,
      savedFilePath: targetPath,
      recordingsDir: paths.recordingsDir,
      sizeBytes: finalSize,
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
        // Ignore
      }
    }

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
        mimeType: file.endsWith('.mp3')
          ? 'audio/mpeg'
          : file.endsWith('.wav')
            ? 'audio/wav'
            : file.endsWith('.m4a')
              ? 'audio/mp4'
              : 'audio/webm',
        startedAt: stat.birthtimeMs || stat.mtimeMs,
        updatedAt: stat.mtimeMs,
        durationSec: Math.max(2, Math.round(stat.size / 12000)),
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

    const stat = fs.statSync(audioPath);
    const maxInlineBytes = 48 * 1024 * 1024; // Avoid blowing IPC limit for multi-hour crash recovery
    const bytes = stat.size <= maxInlineBytes ? new Uint8Array(fs.readFileSync(audioPath)) : undefined;

    return {
      ok: true,
      bytes,
      sizeBytes: stat.size,
      tooLargeForInline: stat.size > maxInlineBytes,
      meta: meta || {
        draftId,
        title: 'Recovered Recording',
        workerTag: '',
        folder: 'General',
        mimeType: audioPath.endsWith('.mp3') ? 'audio/mpeg' : audioPath.endsWith('.wav') ? 'audio/wav' : 'audio/webm',
        startedAt: Date.now(),
        durationSec: Math.max(2, Math.round(stat.size / 12000)),
        bookmarks: [],
      },
      audioPath,
    };
  });

  ipcMain.handle('ntk:delete-disk-file', async (_ev, payload) => {
    const safePath = isAllowedRecordingDiskPath(payload?.filePath);
    if (!safePath) {
      return { ok: false, error: 'Refused: path is outside NTK Reorder Suite storage folder.' };
    }
    if (!fs.existsSync(safePath)) {
      return { ok: true, alreadyGone: true };
    }
    try {
      if (payload?.permanent) {
        fs.rmSync(safePath, { force: true });
      } else {
        await shell.trashItem(safePath);
      }
      return { ok: true };
    } catch (err) {
      try {
        fs.rmSync(safePath, { force: true });
        return { ok: true };
      } catch {
        return { ok: false, error: err instanceof Error ? err.message : 'Unable to delete file' };
      }
    }
  });

  ipcMain.handle('ntk:read-file-slice', (_ev, payload) => {
    const safePath = isAllowedRecordingDiskPath(payload?.filePath);
    if (!safePath || !fs.existsSync(safePath)) {
      return { ok: false, error: 'File not found on disk' };
    }
    const stat = fs.statSync(safePath);
    const maxRead = 64 * 1024 * 1024;
    const start = Math.max(0, Number(payload?.startByte || 0));
    const reqLen = Number(payload?.lengthBytes || stat.size - start);
    const length = Math.min(maxRead, Math.max(0, Math.min(stat.size - start, reqLen)));
    const buf = Buffer.alloc(length);
    const fd = fs.openSync(safePath, 'r');
    try {
      fs.readSync(fd, buf, 0, length, start);
    } finally {
      fs.closeSync(fd);
    }
    return { ok: true, bytes: new Uint8Array(buf), totalSize: stat.size };
  });

  ipcMain.handle('ntk:set-compact-mode', (_ev, payload) => {
    if (!mainWindow || mainWindow.isDestroyed()) return { ok: false };
    const compact = Boolean(payload?.compact);
    if (compact) {
      const b = mainWindow.getBounds();
      if (b.width > 560) savedNormalBounds = b;
      mainWindow.setMinimumSize(360, 230);
      mainWindow.setSize(440, 340, true);
    } else {
      mainWindow.setMinimumSize(380, 620);
      mainWindow.setSize(
        Math.max(960, savedNormalBounds.width || 1240),
        Math.max(700, savedNormalBounds.height || 820),
        true
      );
    }
    if (typeof payload?.alwaysOnTop === 'boolean') {
      mainWindow.setAlwaysOnTop(payload.alwaysOnTop, 'floating');
    }
    return { ok: true, compact };
  });

  ipcMain.handle('ntk:set-always-on-top', (_ev, payload) => {
    if (!mainWindow || mainWindow.isDestroyed()) return { ok: false };
    const flag = Boolean(payload?.alwaysOnTop);
    mainWindow.setAlwaysOnTop(flag, 'floating');
    return { ok: true, alwaysOnTop: flag };
  });

  ipcMain.on('ntk:set-recording-state', (_ev, payload) => {
    activeRecordingState = payload?.state || 'idle';
    if (appTray) {
      appTray.setToolTip(
        activeRecordingState === 'recording'
          ? 'NTK Reorder Suite — RECORDING LIVE'
          : activeRecordingState === 'paused'
            ? 'NTK Reorder Suite — PAUSED'
            : 'NTK Reorder Suite — Ready'
      );
    }
  });

  ipcMain.handle('ntk:scan-local-models', async () => {
    const models = [];
    const paths = getAutoSavePaths();

    const [ollamaRes, lmStudioRes, localAiRes, whisperSrvRes, whisperFastRes, hasWhisperCli, hasFasterWhisper] =
      await Promise.all([
        probeJsonEndpoint('http://127.0.0.1:11434/api/tags'),
        probeJsonEndpoint('http://127.0.0.1:1234/v1/models'),
        probeJsonEndpoint('http://127.0.0.1:8080/v1/models'),
        probeJsonEndpoint('http://127.0.0.1:8178/'),
        probeJsonEndpoint('http://127.0.0.1:8000/v1/models'),
        commandExists('whisper-cli').then(async (ok) => ok || (await commandExists('whisper'))),
        commandExists('faster-whisper'),
      ]);

    if (ollamaRes && Array.isArray(ollamaRes.models)) {
      for (const m of ollamaRes.models.slice(0, 8)) {
        models.push({
          engine: 'ollama',
          name: m.name || 'Ollama Local Model',
          endpoint: 'http://127.0.0.1:11434',
          capabilities: ['llm'],
          status: 'ready',
          detail: 'Running locally on Ollama (127.0.0.1:11434)',
        });
      }
    }

    if (lmStudioRes && Array.isArray(lmStudioRes.data)) {
      for (const m of lmStudioRes.data.slice(0, 6)) {
        models.push({
          engine: 'lmstudio',
          name: m.id || 'LM Studio Model',
          endpoint: 'http://127.0.0.1:1234/v1',
          capabilities: ['llm'],
          status: 'ready',
          detail: 'Running locally on LM Studio (127.0.0.1:1234)',
        });
      }
    }

    if (localAiRes && Array.isArray(localAiRes.data)) {
      for (const m of localAiRes.data.slice(0, 6)) {
        const id = String(m.id || 'LocalAI Model');
        const isStt = /whisper/i.test(id);
        models.push({
          engine: 'localai',
          name: id,
          endpoint: 'http://127.0.0.1:8080/v1',
          capabilities: isStt ? ['stt'] : ['llm'],
          status: 'ready',
          detail: 'Running locally on LocalAI (127.0.0.1:8080)',
        });
      }
    }

    if (whisperSrvRes) {
      models.push({
        engine: 'whisper-server',
        name: 'whisper.cpp HTTP Server',
        endpoint: 'http://127.0.0.1:8178/inference',
        capabilities: ['stt'],
        status: 'ready',
        detail: 'Local Whisper speech-to-text server detected',
      });
    }

    if (whisperFastRes && Array.isArray(whisperFastRes.data)) {
      for (const m of whisperFastRes.data.slice(0, 4)) {
        models.push({
          engine: 'whisper-server',
          name: m.id || 'Speaches / faster-whisper-server',
          endpoint: 'http://127.0.0.1:8000/v1',
          capabilities: ['stt'],
          status: 'ready',
          detail: 'OpenAI-compatible local Whisper server (port 8000)',
        });
      }
    }

    if (hasWhisperCli || hasFasterWhisper) {
      models.push({
        engine: 'whisper-cli',
        name: hasWhisperCli ? 'whisper-cli / whisper' : 'faster-whisper CLI',
        endpoint: 'local-cli',
        capabilities: ['stt'],
        status: 'available',
        detail: 'Installed on PATH — start local HTTP mode for in-app transcription',
      });
    }

    // Check Documents/NTK Reorder Suite/Models for offline model files (.gguf / .bin / .onnx)
    const modelsFolder = path.join(paths.baseDir, 'Models');
    if (fs.existsSync(modelsFolder)) {
      const files = fs.readdirSync(modelsFolder).filter((f) => /\.(gguf|bin|onnx)$/i.test(f));
      for (const file of files.slice(0, 6)) {
        models.push({
          engine: 'whisper-cli',
          name: file,
          endpoint: path.join(modelsFolder, file),
          capabilities: /whisper/i.test(file) ? ['stt'] : ['llm'],
          status: 'available',
          detail: 'Found in Documents/NTK Reorder Suite/Models',
        });
      }
    }

    return { ok: true, models, scannedAt: Date.now() };
  });

  ipcMain.handle('ntk:ai-request', async (_ev, payload) => {
    try {
      const url = await validateAiUrl(payload?.url);
      const method = payload?.method || 'POST';
      const headers = { ...(payload?.headers || {}) };
      let body;

      if (payload?.multipartAudio) {
        const form = new FormData();
        const audioBytes = Uint8Array.from(payload.multipartAudio.bytes || []);
        form.append(
          payload.multipartAudio.fieldName || 'file',
          new Blob([audioBytes], { type: payload.multipartAudio.mimeType || 'audio/wav' }),
          payload.multipartAudio.filename || 'chunk.wav'
        );
        const fields = payload.multipartAudio.fields || {};
        for (const [k, v] of Object.entries(fields)) {
          if (v !== undefined && v !== null) form.append(k, String(v));
        }
        body = form;
        delete headers['Content-Type'];
        delete headers['content-type'];
      } else if (payload?.binaryBody) {
        body = Uint8Array.from(payload.binaryBody);
      } else if (payload?.jsonBody !== undefined) {
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify(payload.jsonBody);
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Number(payload?.timeoutMs || 60000));
      try {
        const res = await fetch(url, {
          method,
          headers,
          body,
          signal: controller.signal,
          redirect: 'error',
        });
        const text = await res.text();
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          // Non-JSON text response
        }
        return { ok: res.ok, status: res.status, text, json };
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      return {
        ok: false,
        status: 500,
        error: err instanceof Error ? err.message : 'Request failed',
        text: '',
      };
    }
  });

  if (IS_SMOKE_TEST) {
    ipcMain.handle('ntk:smoke-simulate-power-loss', (_ev, payload) => {
      const draftId = sanitizeId(payload?.draftId);
      const entry = closeActiveStream(draftId);
      return { ok: Boolean(entry), audioPath: entry?.audioPath || null };
    });
  }
}

function registerShortcuts() {
  if (IS_SMOKE_TEST) return;
  try {
    globalShortcut.register('CommandOrControl+Shift+R', () => {
      mainWindow?.webContents.send('ntk:global-shortcut', 'toggle-record');
    });
    globalShortcut.register('CommandOrControl+Shift+P', () => {
      mainWindow?.webContents.send('ntk:global-shortcut', 'toggle-pause');
    });
    globalShortcut.register('CommandOrControl+Shift+M', () => {
      mainWindow?.webContents.send('ntk:global-shortcut', 'mark-flag');
    });
  } catch {
    // Shortcut conflict on user OS is non-fatal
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

  win.on('close', (e) => {
    if (!isQuittingForce && !IS_SMOKE_TEST && activeRecordingState !== 'idle') {
      e.preventDefault();
      if (appTray) {
        win.hide();
      } else {
        const choice = dialog.showMessageBoxSync(win, {
          type: 'warning',
          buttons: ['Keep Recording (Minimize)', 'Stop & Quit'],
          defaultId: 0,
          cancelId: 0,
          title: 'Recording in Progress',
          message: 'A live recording is currently active. Audio is safe on disk every 2 seconds.',
        });
        if (choice === 1) {
          isQuittingForce = true;
          win.close();
        } else {
          win.minimize();
        }
      }
    }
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
          let diskSpace = null;
          let localScan = null;
          let powerOutageRecoveryOk = false;
          let editedFlagPreserved = false;
          if (api && api.liveStart) {
            autoSaveInfo = await api.getAutoSaveInfo();
            diskSpace = api.getDiskSpace ? await api.getDiskSpace() : null;
            localScan = api.scanLocalModels ? await api.scanLocalModels() : null;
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
          const bodyText = document.body?.innerText || '';
          const hasFrontClutterTag = bodyText.includes('Local-first storage') || bodyText.includes('Offline Rule-Based Mode');
          return {
            title: document.title,
            rootLength: root ? root.innerHTML.length : 0,
            hasBodyText: bodyText.trim().length > 0,
            hasFrontClutterTag,
            isDesktopBridge: Boolean(api && api.isDesktop),
            origin: window.location.origin,
            autoSaveRecordingsDir: autoSaveInfo ? autoSaveInfo.recordingsDir : null,
            diskFreeOk: Boolean(diskSpace && diskSpace.ok && diskSpace.freeBytes > 0),
            localScanOk: Boolean(localScan && localScan.ok),
            powerOutageRecoveryOk,
            editedFlagPreserved,
          };
        })()`);
        const ok = Boolean(
          info.rootLength > 100 &&
            info.hasBodyText &&
            !info.hasFrontClutterTag &&
            info.isDesktopBridge &&
            info.diskFreeOk &&
            info.localScanOk &&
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
    // Ignore
  }
});

app.on('second-instance', () => {
  if (mainWindow) {
    mainWindow.show();
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.on('before-quit', () => {
  isQuittingForce = true;
  globalShortcut.unregisterAll();
  for (const draftId of Array.from(activeLiveStreams.keys())) {
    closeActiveStream(draftId);
  }
});

app.whenReady().then(() => {
  if (!IS_SMOKE_TEST) {
    createAppMenu();
    setupSystemTray();
    registerShortcuts();
  }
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
