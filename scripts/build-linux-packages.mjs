import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ELECTRON_BUILD_DIR = path.join(ROOT_DIR, 'WORKING', 'electron-build');
const LINUX_UNPACKED = path.join(ELECTRON_BUILD_DIR, 'linux-unpacked');
const ICON_PNG = path.join(ROOT_DIR, 'build', 'icon.png');
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8')).version || '1.0.0';

if (!fs.existsSync(LINUX_UNPACKED)) {
  console.error(`Missing ${LINUX_UNPACKED}. Run electron-builder --linux first.`);
  process.exit(1);
}

function toWslPath(winPath) {
  const normalized = path.resolve(winPath).replace(/\\/g, '/');
  const match = normalized.match(/^([A-Za-z]):\/(.*)$/);
  if (!match) throw new Error(`Cannot convert path to WSL: ${winPath}`);
  return `/mnt/${match[1].toLowerCase()}/${match[2]}`;
}

const wslUnpacked = toWslPath(LINUX_UNPACKED);
const wslIcon = toWslPath(ICON_PNG);
const debOutWin = path.join(ELECTRON_BUILD_DIR, `NTK-Reorder-Suite-${VERSION}-amd64.deb`);
const tarOutWin = path.join(ELECTRON_BUILD_DIR, `NTK-Reorder-Suite-${VERSION}-Linux-Portable-x64.tar.gz`);
const wslDebOut = toWslPath(debOutWin);
const wslTarOut = toWslPath(tarOutWin);

const bashScript = `
set -euo pipefail
WORK_TMP="/tmp/ntk-linux-pkg-$$"
trap 'rm -rf "$WORK_TMP"' EXIT
mkdir -p "$WORK_TMP"

# 1. Build Debian .deb package
DEB_ROOT="$WORK_TMP/deb"
mkdir -p "$DEB_ROOT/DEBIAN"
mkdir -p "$DEB_ROOT/opt/ntk-reorder-suite"
mkdir -p "$DEB_ROOT/usr/bin"
mkdir -p "$DEB_ROOT/usr/share/applications"
mkdir -p "$DEB_ROOT/usr/share/icons/hicolor/512x512/apps"

cp -a "${wslUnpacked}/." "$DEB_ROOT/opt/ntk-reorder-suite/"
cp "${wslIcon}" "$DEB_ROOT/usr/share/icons/hicolor/512x512/apps/ntk-reorder-suite.png"

chmod 0755 "$DEB_ROOT/opt/ntk-reorder-suite/ntk-reorder-suite"
if [ -f "$DEB_ROOT/opt/ntk-reorder-suite/chrome_crashpad_handler" ]; then
  chmod 0755 "$DEB_ROOT/opt/ntk-reorder-suite/chrome_crashpad_handler"
fi
if [ -f "$DEB_ROOT/opt/ntk-reorder-suite/chrome-sandbox" ]; then
  chmod 0755 "$DEB_ROOT/opt/ntk-reorder-suite/chrome-sandbox"
fi

cat > "$DEB_ROOT/usr/bin/ntk-reorder-suite" << 'EOF'
#!/usr/bin/env sh
APP_DIR="/opt/ntk-reorder-suite"
APP_BIN="$APP_DIR/ntk-reorder-suite"
SANDBOX_BIN="$APP_DIR/chrome-sandbox"
EXTRA_FLAGS=""
if [ ! -u "$SANDBOX_BIN" ]; then
  EXTRA_FLAGS="--no-sandbox"
fi
exec "$APP_BIN" $EXTRA_FLAGS "$@"
EOF
chmod 0755 "$DEB_ROOT/usr/bin/ntk-reorder-suite"

cat > "$DEB_ROOT/usr/share/applications/ntk-reorder-suite.desktop" << 'EOF'
[Desktop Entry]
Name=NTK Reorder Suite
Comment=Offline-first voice recorder and 8-channel audio studio
Exec=/usr/bin/ntk-reorder-suite %U
Terminal=false
Type=Application
Icon=ntk-reorder-suite
Categories=AudioVideo;Audio;Recorder;
StartupWMClass=NTK Reorder Suite
EOF
chmod 0644 "$DEB_ROOT/usr/share/applications/ntk-reorder-suite.desktop"

cat > "$DEB_ROOT/DEBIAN/control" << 'EOF'
Package: ntk-reorder-suite
Version: ${VERSION}
Section: sound
Priority: optional
Architecture: amd64
Maintainer: NTK Group <support@ntk.local>
Depends: libgtk-3-0, libnotify4, libnss3, libxss1, libxtst6, xdg-utils, libatspi2.0-0, libuuid1, libsecret-1-0
Description: NTK Reorder Suite - Offline-first voice recorder and 8-channel audio studio
 Self-sufficient desktop application with 7-band Live EQ, 8-channel sound
 isolation mixer, WAV/MP3 export, ZIP backup/restore, and rule-based notes.
 Works 100% offline with zero internet required.
EOF
chmod 0644 "$DEB_ROOT/DEBIAN/control"

dpkg-deb --build --root-owner-group "$DEB_ROOT" "${wslDebOut}"

# 2. Build Portable Linux .tar.gz with novice launcher
PORT_ROOT="$WORK_TMP/portable/NTK-Reorder-Suite"
mkdir -p "$PORT_ROOT"
cp -a "${wslUnpacked}/." "$PORT_ROOT/"
chmod 0755 "$PORT_ROOT/ntk-reorder-suite"
if [ -f "$PORT_ROOT/chrome_crashpad_handler" ]; then
  chmod 0755 "$PORT_ROOT/chrome_crashpad_handler"
fi
if [ -f "$PORT_ROOT/chrome-sandbox" ]; then
  chmod 0755 "$PORT_ROOT/chrome-sandbox"
fi

cat > "$PORT_ROOT/Launch-NTK-Reorder-Suite.sh" << 'EOF'
#!/usr/bin/env sh
set -eu
DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
APP_BIN="$DIR/ntk-reorder-suite"
SANDBOX_BIN="$DIR/chrome-sandbox"
EXTRA_FLAGS=""
if [ ! -u "$SANDBOX_BIN" ]; then
  EXTRA_FLAGS="--no-sandbox"
fi
exec "$APP_BIN" $EXTRA_FLAGS "$@"
EOF
chmod 0755 "$PORT_ROOT/Launch-NTK-Reorder-Suite.sh"

tar -czf "${wslTarOut}" -C "$WORK_TMP/portable" NTK-Reorder-Suite
echo "Built Linux .deb and portable .tar.gz cleanly."
`;

const bashScriptPathWin = path.join(ROOT_DIR, 'WORKING', 'build-linux.sh');
fs.writeFileSync(bashScriptPathWin, bashScript.replace(/\r\n/g, '\n'), { encoding: 'utf8' });
const wslScriptPath = toWslPath(bashScriptPathWin);

try {
  execFileSync('wsl', ['-d', 'Ubuntu', '--', 'bash', wslScriptPath], { stdio: 'inherit' });
} finally {
  fs.rmSync(bashScriptPathWin, { force: true });
}
console.log(`Linux .deb: ${debOutWin}`);
console.log(`Linux Portable: ${tarOutWin}`);
