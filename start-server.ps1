# AbuSubtitle · 工业级字幕工作站 V1.0 local server - Windows PowerShell 5.1+
# Browsers block WASM/model loading from file://, so a tiny local server is required.
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$listener = $null
$port = 0
$basePort = 18764
if ($env:ABSUB_PORT -match '^\d+$') { $basePort = [int]$env:ABSUB_PORT }

for ($try = 0; $try -lt 12; $try++) {
  $candidate = $basePort + $try
  $l = New-Object System.Net.HttpListener
  try {
    $l.Prefixes.Add('http://localhost:' + $candidate + '/')
    $l.Start()
    $listener = $l
    $port = $candidate
    break
  } catch {
    try { $l.Close() } catch { }
  }
}

if ($null -eq $listener) {
  Write-Host 'Cannot start local server: all candidate ports are in use.' -ForegroundColor Red
  exit 1
}

$mime = @{
  '.html' = 'text/html; charset=utf-8'
  '.js'   = 'text/javascript; charset=utf-8'
  '.css'  = 'text/css; charset=utf-8'
  '.json' = 'application/json; charset=utf-8'
  '.wasm' = 'application/wasm'
  '.onnx' = 'application/octet-stream'
  '.mp3'  = 'audio/mpeg'
  '.wav'  = 'audio/wav'
  '.m4a'  = 'audio/mp4'
  '.mp4'  = 'video/mp4'
  '.webm' = 'video/webm'
  '.svg'  = 'image/svg+xml'
  '.png'  = 'image/png'
  '.jpg'  = 'image/jpeg'
  '.ttf'  = 'font/ttf'
  '.woff2'= 'font/woff2'
}

function Get-Mime([string]$path) {
  $ext = [IO.Path]::GetExtension($path).ToLowerInvariant()
  if ($mime.ContainsKey($ext)) { return $mime[$ext] }
  return 'application/octet-stream'
}

$entry = if (Test-Path (Join-Path $PSScriptRoot 'home.html')) { 'home.html' } else { 'index.html' }
$url = 'http://localhost:' + $port + '/' + $entry
Write-Host ('AbuSubtitle 工业级字幕工作站 V1.0 ready: ' + $url) -ForegroundColor Green
Write-Host 'All processing stays on this computer. Close this window to stop the server.' -ForegroundColor DarkGray

$pf = [Environment]::GetFolderPath('ProgramFiles')
$pf86 = [Environment]::GetFolderPath('ProgramFilesX86')
$la = [Environment]::GetFolderPath('LocalApplicationData')
$browser = @(
  (Join-Path $pf 'Google\Chrome\Application\chrome.exe'),
  (Join-Path $pf86 'Google\Chrome\Application\chrome.exe'),
  (Join-Path $la 'Google\Chrome\Application\chrome.exe'),
  (Join-Path $pf 'Microsoft\Edge\Application\msedge.exe'),
  (Join-Path $pf86 'Microsoft\Edge\Application\msedge.exe')
)
if ($env:ABSUB_NO_BROWSER -ne '1') {
  $opened = $false
  foreach ($b in $browser) {
    if (Test-Path $b) { Start-Process -FilePath $b -ArgumentList $url; $opened = $true; break }
  }
  if (-not $opened) { Start-Process $url }
}

try {
  while ($listener.IsListening) {
    $ctx = $listener.GetContext()
    try {
      if ($env:ABSUB_DEBUG -eq '1') { Write-Host ('REQ ' + $ctx.Request.Url.AbsolutePath) }
      $reqPath = [Uri]::UnescapeDataString($ctx.Request.Url.AbsolutePath.TrimStart('/'))
      if ([string]::IsNullOrWhiteSpace($reqPath)) { $reqPath = 'index.html' }
      $rel = $reqPath.Replace('/', [IO.Path]::DirectorySeparatorChar)
      $target = [IO.Path]::GetFullPath([IO.Path]::Combine($root, $rel))
      if (-not $target.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) {
        $ctx.Response.StatusCode = 403
        $ctx.Response.Close()
        continue
      }
      if (-not (Test-Path $target -PathType Leaf)) {
        $ctx.Response.StatusCode = 404
        $ctx.Response.Close()
        continue
      }
      $item = Get-Item $target
      if ($env:ABSUB_DEBUG -eq '1') { Write-Host ('FILE ' + $target + ' ' + $item.Length) }
      $ctx.Response.ContentType = Get-Mime $target
      if ($ctx.Request.HttpMethod -eq 'HEAD') {
        $ctx.Response.ContentLength64 = $item.Length
        if ($env:ABSUB_DEBUG -eq '1') { Write-Host 'HEAD SENT' }
      } else {
        $bytes = [IO.File]::ReadAllBytes($target)
        $ctx.Response.ContentLength64 = $bytes.Length
        $ctx.Response.OutputStream.Write($bytes, 0, $bytes.Length)
        if ($env:ABSUB_DEBUG -eq '1') { Write-Host 'SENT' }
      }
    } catch {
      try { $ctx.Response.StatusCode = 500 } catch { }
    } finally {
      try { $ctx.Response.Close() } catch { }
    }
  }
} finally {
  $listener.Stop()
  $listener.Close()
}
