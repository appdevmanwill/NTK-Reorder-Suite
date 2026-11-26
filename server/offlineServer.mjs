import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const CANDIDATE_DISTS = [
  path.resolve(SCRIPT_DIR, 'dist'),
  path.resolve(SCRIPT_DIR, '..', 'dist'),
  path.resolve(process.cwd(), 'dist'),
];
const DIST_DIR = CANDIDATE_DISTS.find((d) => fs.existsSync(path.join(d, 'index.html'))) || CANDIDATE_DISTS[0];

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.webm': 'audio/webm',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'microphone=(self), display-capture=(self)',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; media-src 'self' blob: data:; connect-src 'self'; worker-src 'self' blob:; frame-ancestors 'self'; base-uri 'self'",
};

function sendJson(res, status, payload) {
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(payload));
}

const server = http.createServer((req, res) => {
  const urlObj = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
  let decodedPath = '/';
  try {
    decodedPath = decodeURIComponent(urlObj.pathname);
  } catch {
    res.writeHead(400, SECURITY_HEADERS);
    res.end('Bad Request');
    return;
  }

  if (decodedPath === '/api/health') {
    sendJson(res, 200, {
      ok: true,
      app: 'NTK Reorder Suite',
      mode: 'offline-standalone',
      runtime: 'node',
      storageOk: true,
    });
    return;
  }

  if (decodedPath.startsWith('/api/')) {
    sendJson(res, 503, {
      error: 'Running in pure offline standalone mode (Optional AI server not enabled).',
    });
    return;
  }

  // Strictly forbid path traversal outside DIST_DIR
  if (decodedPath.includes('..') || decodedPath.includes('\\')) {
    res.writeHead(403, SECURITY_HEADERS);
    res.end('Forbidden');
    return;
  }

  const relativePath = decodedPath === '/' ? 'index.html' : decodedPath.replace(/^\/+/, '');
  let targetFile = path.resolve(DIST_DIR, relativePath);
  if (targetFile !== DIST_DIR && !targetFile.startsWith(DIST_DIR + path.sep)) {
    res.writeHead(403, SECURITY_HEADERS);
    res.end('Forbidden');
    return;
  }

  if (!fs.existsSync(targetFile) || fs.statSync(targetFile).isDirectory()) {
    targetFile = path.join(DIST_DIR, 'index.html');
  }

  if (!fs.existsSync(targetFile)) {
    res.writeHead(404, SECURITY_HEADERS);
    res.end('Missing dist/index.html. Run npm run build first.');
    return;
  }

  const ext = path.extname(targetFile).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const cacheControl =
    targetFile.endsWith('sw.js') || targetFile.endsWith('index.html')
      ? 'no-cache'
      : 'public, max-age=31536000, immutable';

  res.writeHead(200, {
    ...SECURITY_HEADERS,
    'Content-Type': contentType,
    'Cache-Control': cacheControl,
  });
  fs.createReadStream(targetFile).pipe(res);
});

server.listen(PORT, HOST, () => {
  console.log(`NTK Reorder Suite (100% Offline Standalone) running at http://${HOST}:${PORT}`);
});
