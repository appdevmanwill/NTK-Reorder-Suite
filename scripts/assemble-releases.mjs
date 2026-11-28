import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
const VERSION = PKG.version || '1.0.0';

const ELECTRON_OUT = path.join(ROOT_DIR, 'WORKING', 'electron-build');
const APK_RELEASE = path.join(ROOT_DIR, 'android', 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');
const RELEASES_DIR = path.join(ROOT_DIR, 'DEPLOY_MANUAL', 'NTK-Reorder-Suite-Releases');
const LEGACY_OFFLINE_DIR = path.join(ROOT_DIR, 'DEPLOY_MANUAL', 'NTK-Reorder-Suite-Offline');

const DIRS = {
  winInstaller: path.join(RELEASES_DIR, '01-Windows-Installer'),
  winPortable: path.join(RELEASES_DIR, '02-Windows-Portable'),
  linux: path.join(RELEASES_DIR, '03-Linux'),
  android: path.join(RELEASES_DIR, '04-Android-APK'),
};

fs.rmSync(RELEASES_DIR, { recursive: true, force: true });
if (fs.existsSync(LEGACY_OFFLINE_DIR)) {
  fs.rmSync(LEGACY_OFFLINE_DIR, { recursive: true, force: true });
}
Object.values(DIRS).forEach((d) => fs.mkdirSync(d, { recursive: true }));

function copyRequired(src, dest, label) {
  if (!fs.existsSync(src)) {
    throw new Error(`Missing ${label} artifact at: ${src}`);
  }
  fs.copyFileSync(src, dest);
  const sizeMb = (fs.statSync(dest).size / (1024 * 1024)).toFixed(1);
  console.log(`Copied ${label} -> ${path.relative(ROOT_DIR, dest)} (${sizeMb} MB)`);
}

copyRequired(
  path.join(ELECTRON_OUT, `NTK-Reorder-Suite-Setup-${VERSION}.exe`),
  path.join(DIRS.winInstaller, `NTK-Reorder-Suite-Setup-${VERSION}.exe`),
  'Windows Installer'
);

copyRequired(
  path.join(ELECTRON_OUT, `NTK-Reorder-Suite-Portable-${VERSION}.exe`),
  path.join(DIRS.winPortable, `NTK-Reorder-Suite-Portable-${VERSION}.exe`),
  'Windows Portable'
);

copyRequired(
  path.join(ELECTRON_OUT, `NTK-Reorder-Suite-${VERSION}-amd64.deb`),
  path.join(DIRS.linux, `NTK-Reorder-Suite-${VERSION}-amd64.deb`),
  'Linux Debian (.deb)'
);

copyRequired(
  path.join(ELECTRON_OUT, `NTK-Reorder-Suite-${VERSION}-Linux-Portable-x64.tar.gz`),
  path.join(DIRS.linux, `NTK-Reorder-Suite-${VERSION}-Linux-Portable-x64.tar.gz`),
  'Linux Portable (.tar.gz)'
);

copyRequired(
  APK_RELEASE,
  path.join(DIRS.android, `NTK-Reorder-Suite-v${VERSION}-Android-8-to-Latest.apk`),
  'Android APK (8.0+)'
);

const rootReadme = `NTK Reorder Suite v${VERSION} — Self-Sufficient Offline & Hybrid Studio
=====================================================================

Every app in this folder runs 100% offline in Rule-Based mode with zero
internet required, and supports optional Hybrid Free AI & Local Models
(Ollama, LM Studio, Whisper) inside Settings.

What's New in v${VERSION}
-------------------------
- Non-Stop Marathon Recording (6–12+ hours straight to disk, no 90-min limit)
- Smart Auto-Pause on Silence & Auto-Resume (VOX, optional)
- Real-Time Auto-Normalizer + One-Click Volume Control Drawer
- 6 Equalizer Styles (Knobs, Vertical Faders, Curve, 3-Tone, LED Rack, Classic)
- 6 Live Visualizer Styles + Live 8-Channel Instrument & Voice Balance
- Compact Mini-Monitor Mode (with Always-on-Top & Ctrl+Shift+R/P/M shortcuts)
- Targeted Flag/Range Transcription + Spoken-Word Jump-to-Second Search
- Flexible PC vs App Delete + Empty Trash + Unified Zero-Duplicate Settings

Where Your Recordings Auto-Save Automatically
---------------------------------------------
- Windows Installer & Portable:
    C:\\Users\\<YourName>\\Documents\\NTK Reorder Suite\\Recordings\\
    (Live 2-second crash/power-outage stream: ...\\Live-AutoSave\\)
    *Tip: On Portable, create an empty "NTK-Data" folder next to the .exe
     before launching to keep all data beside the portable app.*
- Linux (.deb & Portable):
    ~/Documents/NTK Reorder Suite/Recordings/
- Android APK (Android 8.0 to Latest):
    Downloads/NTK Reorder Suite/Recordings/ (Android 10–16)
    App external Downloads/NTK Reorder Suite/Recordings/ (Android 8–9)
    Includes background Foreground Service so screen-off marathon capture keeps running.

Power-Outage Protection & Editable Moment Flags
-----------------------------------------------
- You can choose your Recording Format (MP3, WAV, or WebM) directly in the
  Recorder before recording. Every setting you change (format, EQ, mic,
  folder, playback speed, and theme) is automatically remembered on relaunch.
- While recording, audio is flushed physically to disk every 2 seconds.
  If your PC loses power or shuts down unexpectedly, open the app again
  and click "Restore" on the top recovery banner.
- You can add, edit, or delete Moment Flags both while recording and
  after saving (including note text and timestamp).
- For smooth, clear live headphone monitoring ("Hear Live Mix"), wear
  headphones so speaker echo does not loop into the microphone.

Choose the Folder for Your Device
---------------------------------
1. 01-Windows-Installer/  -> Install permanently on Windows (Start Menu & Desktop icon)
2. 02-Windows-Portable/   -> Run on Windows from USB or Downloads with zero install
3. 03-Linux/              -> Ubuntu/Debian .deb installer + Portable .tar.gz
4. 04-Android-APK/        -> Android APK (Android 8.0 through latest Android)
`;

const winInstallerGuide = `How to Install NTK Reorder Suite on Windows
===========================================

1. Double-click: NTK-Reorder-Suite-Setup-${VERSION}.exe
2. If Windows SmartScreen appears, click "More info" -> "Run anyway".
3. Follow the installer wizard and click Finish.
4. Launch "NTK Reorder Suite" from your Desktop or Start Menu.
5. Allow Microphone access when prompted.

Where Files Auto-Save:
- Finished recordings: Documents\\NTK Reorder Suite\\Recordings\\
- Live 2-second power-outage backup: Documents\\NTK Reorder Suite\\Live-AutoSave\\
- Click "Open Folder" or "Change" right inside the Recorder or Manage tab.
`;

const winPortableGuide = `How to Run NTK Reorder Suite Portable on Windows
================================================

1. Copy NTK-Reorder-Suite-Portable-${VERSION}.exe to any folder or USB drive.
2. Double-click to launch immediately — zero installation needed.
3. Allow Microphone access when prompted.

Where Files Auto-Save:
- By default: Documents\\NTK Reorder Suite\\Recordings\\
- Optional USB Mode: Create an empty folder named "NTK-Data" beside this .exe
  before opening it, and recordings will auto-save into NTK-Data\\Recordings\\.
- Every 2 seconds while recording, audio is flushed to disk so a sudden power
  cut will not erase your recording. Relaunch and click "Restore" to recover it.
`;

const linuxGuide = `How to Install or Run NTK Reorder Suite on Linux (64-bit)
=========================================================

Option A — Ubuntu / Debian / Linux Mint (.deb Installer):
  1. Double-click NTK-Reorder-Suite-${VERSION}-amd64.deb, OR in Terminal run:
       sudo apt install ./NTK-Reorder-Suite-${VERSION}-amd64.deb
  2. Launch "NTK Reorder Suite" from Applications or run:
       ntk-reorder-suite

Option B — Any 64-bit Linux Distribution (Portable .tar.gz):
  1. Extract the archive:
       tar -xzf NTK-Reorder-Suite-${VERSION}-Linux-Portable-x64.tar.gz
  2. Open the extracted NTK-Reorder-Suite folder and run:
       ./Launch-NTK-Reorder-Suite.sh

Where Files Auto-Save:
- Finished recordings: ~/Documents/NTK Reorder Suite/Recordings/
- Live 2-second power-outage backup: ~/Documents/NTK Reorder Suite/Live-AutoSave/
- Click "Open Folder" or "Change" inside the app to view or relocate anytime.
`;

const androidGuide = `How to Install NTK Reorder Suite on Android (Android 8.0 to Latest)
===================================================================

1. Copy NTK-Reorder-Suite-v${VERSION}-Android-8-to-Latest.apk to your phone.
2. Tap the APK file in your Android Files app.
3. If prompted, tap "Settings" -> enable "Allow from this source" -> Back -> "Install".
4. Open "NTK Reorder Suite" and tap "Allow" for Microphone access.

Where Files Auto-Save:
- Finished recordings & exports: Downloads / NTK Reorder Suite / Recordings
  (On Android 8–9: Android/data/com.ntk.reordersuite/files/Documents/ or Downloads/)
- Live 2-second crash backup runs automatically while recording so unexpected
  shutdowns can be restored on next launch.
`;

fs.writeFileSync(path.join(RELEASES_DIR, 'START-HERE-READ-ME.txt'), rootReadme.replace(/\n/g, '\r\n'));
fs.writeFileSync(path.join(DIRS.winInstaller, 'HOW-TO-INSTALL-WINDOWS.txt'), winInstallerGuide.replace(/\n/g, '\r\n'));
fs.writeFileSync(path.join(DIRS.winPortable, 'HOW-TO-RUN-PORTABLE.txt'), winPortableGuide.replace(/\n/g, '\r\n'));
fs.writeFileSync(path.join(DIRS.linux, 'HOW-TO-INSTALL-LINUX.txt'), linuxGuide);
fs.writeFileSync(path.join(DIRS.android, 'HOW-TO-INSTALL-ANDROID.txt'), androidGuide.replace(/\n/g, '\r\n'));

console.log(`\nAll releases organized cleanly at: ${RELEASES_DIR}`);
