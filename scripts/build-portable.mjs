import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST_SRC = path.join(ROOT_DIR, 'dist');
const NODE_SERVER_SRC = path.join(ROOT_DIR, 'server', 'offlineServer.mjs');
const PS1_SERVER_SRC = path.join(ROOT_DIR, 'server', 'offlineServer.ps1');
const OUT_DIR = path.join(ROOT_DIR, 'DEPLOY_MANUAL', 'NTK-Reorder-Suite-Offline');

if (!fs.existsSync(path.join(DIST_SRC, 'index.html'))) {
  console.error('Error: dist/index.html is missing. Run "npm run build" first.');
  process.exit(1);
}

fs.rmSync(OUT_DIR, { recursive: true, force: true });
fs.mkdirSync(OUT_DIR, { recursive: true });

fs.cpSync(DIST_SRC, path.join(OUT_DIR, 'dist'), { recursive: true });
fs.copyFileSync(NODE_SERVER_SRC, path.join(OUT_DIR, 'offline-server.mjs'));
fs.copyFileSync(PS1_SERVER_SRC, path.join(OUT_DIR, 'offline-server.ps1'));

const batLauncher = `@echo off
setlocal
cd /d "%~dp0"
set PORT=3000
echo Starting NTK Reorder Suite (100%% Offline)...
start "" "http://127.0.0.1:%PORT%/"
where node >nul 2>nul
if %ERRORLEVEL%==0 (
  node offline-server.mjs
) else (
  powershell -NoProfile -ExecutionPolicy Bypass -File offline-server.ps1 -Port %PORT%
)
`;

const shLauncher = `#!/usr/bin/env sh
set -eu
DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
cd "$DIR"
PORT="\${PORT:-3000}"
echo "Starting NTK Reorder Suite (100% Offline) on http://127.0.0.1:$PORT ..."
if command -v xdg-open >/dev/null 2>&1; then
  (sleep 1 && xdg-open "http://127.0.0.1:$PORT/") &
elif command -v open >/dev/null 2>&1; then
  (sleep 1 && open "http://127.0.0.1:$PORT/") &
fi
if command -v node >/dev/null 2>&1; then
  PORT="$PORT" exec node offline-server.mjs
elif command -v python3 >/dev/null 2>&1; then
  exec python3 -m http.server "$PORT" --bind 127.0.0.1 --directory dist
else
  echo "Error: Please install Node.js (v18+) or Python 3 to run the local server."
  exit 1
fi
`;

const readmeTxt = `NTK Reorder Suite — 100% Self-Sufficient Offline Package
========================================================

This folder contains everything required to run NTK Reorder Suite on a brand-new
computer with ZERO internet access, ZERO npm install, and ZERO node_modules.

All fonts (DM Sans, Plus Jakarta Sans, JetBrains Mono), UI code, audio DSP
(7-Band Live EQ + 8-Channel Individual Sound Mixer), stereo WAV/MP3 encoders,
ZIP backup/restore, and deterministic rule-based notes engine are bundled locally.

How to Launch
-------------
Windows (Zero-Install):
  Double-click "Start-NTK-Reorder-Suite.bat"
  - Uses Node.js if installed, or automatically falls back to built-in Windows PowerShell.
  - Opens http://127.0.0.1:3000 in your default browser.

macOS / Linux:
  chmod +x start-ntk-reorder-suite.sh
  ./start-ntk-reorder-suite.sh

Install as a Standalone App (PWA)
---------------------------------
1. Open http://127.0.0.1:3000 in Chrome, Edge, or Safari.
2. Click "Install App" in the header (or the browser's Install icon).
3. All assets are precached by the browser Service Worker so it launches offline anytime.
`;

fs.writeFileSync(path.join(OUT_DIR, 'Start-NTK-Reorder-Suite.bat'), batLauncher.replace(/\n/g, '\r\n'));
fs.writeFileSync(path.join(OUT_DIR, 'start-ntk-reorder-suite.sh'), shLauncher, { mode: 0o755 });
fs.writeFileSync(path.join(OUT_DIR, 'OFFLINE-README.txt'), readmeTxt);

console.log(`Portable offline package created cleanly at: ${OUT_DIR}`);
