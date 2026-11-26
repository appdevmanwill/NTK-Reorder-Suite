import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_PNG = path.join(ROOT_DIR, 'public', 'pwa-512x512.png');
const BUILD_DIR = path.join(ROOT_DIR, 'build');
const TEMP_DIR = path.join(ROOT_DIR, 'WORKING', 'icon-tmp');

if (!fs.existsSync(SRC_PNG)) {
  console.error(`Missing source icon: ${SRC_PNG}`);
  process.exit(1);
}

fs.mkdirSync(BUILD_DIR, { recursive: true });
fs.mkdirSync(TEMP_DIR, { recursive: true });

function resizePngBatch(tasks) {
  const lines = [
    'Add-Type -AssemblyName System.Drawing',
    `$src = [System.Drawing.Image]::FromFile('${SRC_PNG.replace(/'/g, "''")}')`,
    'try {',
  ];

  for (const t of tasks) {
    const outEsc = t.outPath.replace(/'/g, "''");
    const pad = t.paddingRatio || 0;
    lines.push(`  $bmp = New-Object System.Drawing.Bitmap(${t.size}, ${t.size})`);
    lines.push('  $g = [System.Drawing.Graphics]::FromImage($bmp)');
    lines.push('  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality');
    lines.push('  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic');
    lines.push('  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality');
    lines.push('  $g.Clear([System.Drawing.Color]::Transparent)');
    if (pad > 0) {
      const inner = Math.round(t.size * (1 - pad * 2));
      const offset = Math.round((t.size - inner) / 2);
      lines.push(`  $g.DrawImage($src, ${offset}, ${offset}, ${inner}, ${inner})`);
    } else {
      lines.push(`  $g.DrawImage($src, 0, 0, ${t.size}, ${t.size})`);
    }
    lines.push(`  $bmp.Save('${outEsc}', [System.Drawing.Imaging.ImageFormat]::Png)`);
    lines.push('  $g.Dispose()');
    lines.push('  $bmp.Dispose()');
  }

  lines.push('} finally { $src.Dispose() }');
  const scriptPath = path.join(TEMP_DIR, 'resize-icons.ps1');
  fs.writeFileSync(scriptPath, lines.join('\r\n'), 'utf8');
  execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath], {
    stdio: 'inherit',
  });
}

function buildMultiSizeIco(pngBuffersWithSizes, outPath) {
  const count = pngBuffersWithSizes.length;
  const headerSize = 6;
  const dirEntrySize = 16;
  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(count, 4);

  const entries = [];
  let offset = headerSize + count * dirEntrySize;

  for (const { size, buf } of pngBuffersWithSizes) {
    const entry = Buffer.alloc(dirEntrySize);
    entry.writeUInt8(size >= 256 ? 0 : size, 0);
    entry.writeUInt8(size >= 256 ? 0 : size, 1);
    entry.writeUInt8(0, 2);
    entry.writeUInt8(0, 3);
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(buf.length, 8);
    entry.writeUInt32LE(offset, 12);
    entries.push(entry);
    offset += buf.length;
  }

  const outBuf = Buffer.concat([header, ...entries, ...pngBuffersWithSizes.map((x) => x.buf)]);
  fs.writeFileSync(outPath, outBuf);
}

const icoSizes = [16, 32, 48, 64, 128, 256];
const tasks = icoSizes.map((size) => ({
  size,
  outPath: path.join(TEMP_DIR, `ico-${size}.png`),
}));

const androidResDir = path.join(ROOT_DIR, 'android', 'app', 'src', 'main', 'res');
if (fs.existsSync(androidResDir)) {
  const mipmaps = [
    { dir: 'mipmap-mdpi', launcher: 48, foreground: 108 },
    { dir: 'mipmap-hdpi', launcher: 72, foreground: 162 },
    { dir: 'mipmap-xhdpi', launcher: 96, foreground: 216 },
    { dir: 'mipmap-xxhdpi', launcher: 144, foreground: 324 },
    { dir: 'mipmap-xxxhdpi', launcher: 192, foreground: 432 },
  ];
  for (const m of mipmaps) {
    const targetDir = path.join(androidResDir, m.dir);
    fs.mkdirSync(targetDir, { recursive: true });
    tasks.push({ size: m.launcher, outPath: path.join(targetDir, 'ic_launcher.png') });
    tasks.push({ size: m.launcher, outPath: path.join(targetDir, 'ic_launcher_round.png') });
    tasks.push({
      size: m.foreground,
      outPath: path.join(targetDir, 'ic_launcher_foreground.png'),
      paddingRatio: 0.18,
    });
  }
}

resizePngBatch(tasks);

const icoFrames = icoSizes.map((size) => ({
  size,
  buf: fs.readFileSync(path.join(TEMP_DIR, `ico-${size}.png`)),
}));
buildMultiSizeIco(icoFrames, path.join(BUILD_DIR, 'icon.ico'));
fs.copyFileSync(SRC_PNG, path.join(BUILD_DIR, 'icon.png'));

fs.rmSync(TEMP_DIR, { recursive: true, force: true });
console.log('Generated desktop icons at build/icon.ico and build/icon.png' + (fs.existsSync(androidResDir) ? ' + Android mipmaps' : ''));
