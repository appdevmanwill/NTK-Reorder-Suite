param(
  [int]$Port = 3000,
  [string]$DistDir = (Join-Path $PSScriptRoot 'dist')
)

$ErrorActionPreference = 'Stop'
$distRoot = [System.IO.Path]::GetFullPath($DistDir)
if (-not (Test-Path (Join-Path $distRoot 'index.html'))) {
  Write-Error "Missing dist\index.html at $distRoot"
  exit 1
}

$mimeTypes = @{
  '.html'        = 'text/html; charset=utf-8'
  '.js'          = 'application/javascript; charset=utf-8'
  '.mjs'         = 'application/javascript; charset=utf-8'
  '.css'         = 'text/css; charset=utf-8'
  '.json'        = 'application/json; charset=utf-8'
  '.webmanifest' = 'application/manifest+json; charset=utf-8'
  '.svg'         = 'image/svg+xml'
  '.png'         = 'image/png'
  '.ico'         = 'image/x-icon'
  '.woff'        = 'font/woff'
  '.woff2'       = 'font/woff2'
  '.wav'         = 'audio/wav'
  '.mp3'         = 'audio/mpeg'
  '.webm'        = 'audio/webm'
}

$csp = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; media-src 'self' blob: data:; connect-src 'self'; worker-src 'self' blob:; frame-ancestors 'self'; base-uri 'self'"

function Add-SecurityHeaders($res) {
  $res.Headers['X-Content-Type-Options'] = 'nosniff'
  $res.Headers['X-Frame-Options'] = 'SAMEORIGIN'
  $res.Headers['Referrer-Policy'] = 'strict-origin-when-cross-origin'
  $res.Headers['Permissions-Policy'] = 'microphone=(self), display-capture=(self)'
  $res.Headers['Content-Security-Policy'] = $csp
}

$listener = New-Object System.Net.HttpListener
$prefix = "http://127.0.0.1:$Port/"
$listener.Prefixes.Add($prefix)
$listener.Start()

Write-Host "NTK Reorder Suite (Offline Windows Zero-Install Mode) running at $prefix"

try {
  while ($listener.IsListening) {
    $ctx = $listener.GetContext()
    $req = $ctx.Request
    $res = $ctx.Response
    try {
      Add-SecurityHeaders $res
      $rawPath = $req.Url.AbsolutePath
      $decodedPath = [System.Uri]::UnescapeDataString($rawPath)

      if ($decodedPath -eq '/api/health') {
        $payload = [System.Text.Encoding]::UTF8.GetBytes('{"ok":true,"app":"NTK Reorder Suite","mode":"offline-standalone","runtime":"powershell","storageOk":true}')
        $res.StatusCode = 200
        $res.ContentType = 'application/json; charset=utf-8'
        $res.Headers['Cache-Control'] = 'no-store'
        $res.OutputStream.Write($payload, 0, $payload.Length)
        continue
      }

      if ($decodedPath.StartsWith('/api/')) {
        $payload = [System.Text.Encoding]::UTF8.GetBytes('{"error":"Pure offline standalone mode (Optional AI server not enabled)."}')
        $res.StatusCode = 503
        $res.ContentType = 'application/json; charset=utf-8'
        $res.Headers['Cache-Control'] = 'no-store'
        $res.OutputStream.Write($payload, 0, $payload.Length)
        continue
      }

      if ($decodedPath.Contains('..') -or $decodedPath.Contains('\')) {
        $res.StatusCode = 403
        $bytes = [System.Text.Encoding]::UTF8.GetBytes('Forbidden')
        $res.OutputStream.Write($bytes, 0, $bytes.Length)
        continue
      }

      $rel = if ($decodedPath -eq '/') { 'index.html' } else { $decodedPath.TrimStart('/').Replace('/', '\') }
      $fullPath = [System.IO.Path]::GetFullPath((Join-Path $distRoot $rel))

      if (-not ($fullPath.StartsWith($distRoot + '\', [System.StringComparison]::OrdinalIgnoreCase) -or $fullPath.Equals($distRoot, [System.StringComparison]::OrdinalIgnoreCase))) {
        $res.StatusCode = 403
        $bytes = [System.Text.Encoding]::UTF8.GetBytes('Forbidden')
        $res.OutputStream.Write($bytes, 0, $bytes.Length)
        continue
      }

      if (-not (Test-Path -LiteralPath $fullPath -PathType Leaf)) {
        $fullPath = Join-Path $distRoot 'index.html'
      }

      $ext = [System.IO.Path]::GetExtension($fullPath).ToLowerInvariant()
      $res.ContentType = if ($mimeTypes.ContainsKey($ext)) { $mimeTypes[$ext] } else { 'application/octet-stream' }
      $res.Headers['Cache-Control'] = if ($fullPath.EndsWith('\sw.js') -or $fullPath.EndsWith('\index.html')) { 'no-cache' } else { 'public, max-age=31536000, immutable' }
      $res.StatusCode = 200
      $fileBytes = [System.IO.File]::ReadAllBytes($fullPath)
      $res.ContentLength64 = $fileBytes.Length
      $res.OutputStream.Write($fileBytes, 0, $fileBytes.Length)
    } catch {
      try {
        $res.StatusCode = 500
      } catch {}
    } finally {
      $res.Close()
    }
  }
} finally {
  $listener.Stop()
  $listener.Close()
}
