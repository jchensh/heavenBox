# Embercrown Royale - local play server for the packaged build.
# Serves the "game" folder next to this file at http://localhost:<port>/ and opens the browser.
# The game needs the browser's GPU feature, which browsers only allow on localhost or https,
# and it needs the two "Cross-Origin" headers below for multi-threading. Opening index.html directly does not work.
# Works with the PowerShell that ships with Windows; nothing to install. Keep this file ASCII only.
param([int]$Port = 8801, [switch]$NoBrowser)
$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot 'game'))
# [IO.File]::Exists, not Test-Path: Test-Path treats [ ] in a folder name as wildcards.
if (-not [IO.File]::Exists((Join-Path $root 'index.html'))) { Write-Host 'The "game" folder is missing. Unzip the whole package first.'; exit 1 }
$types = @{
  '.html' = 'text/html; charset=utf-8'; '.js' = 'text/javascript'; '.mjs' = 'text/javascript'; '.css' = 'text/css'; '.json' = 'application/json'
  '.wasm' = 'application/wasm'; '.png' = 'image/png'; '.webp' = 'image/webp'; '.jpg' = 'image/jpeg'; '.svg' = 'image/svg+xml'; '.ico' = 'image/x-icon'
  '.woff2' = 'font/woff2'; '.webm' = 'video/webm'; '.mp4' = 'video/mp4'; '.ogg' = 'audio/ogg'; '.mp3' = 'audio/mpeg'; '.wav' = 'audio/wav'
}
$listener = $null
foreach ($try in $Port..($Port + 20)) {
  $candidate = New-Object Net.HttpListener
  $candidate.Prefixes.Add("http://localhost:$try/")
  try { $candidate.Start(); $listener = $candidate; $Port = $try; break } catch { $candidate.Close() }
}
if ($null -eq $listener) { Write-Host "No free port between $Port and $($Port + 20)."; exit 1 }
$url = "http://localhost:$Port/"
Write-Host ''
Write-Host "  Embercrown Royale is running at $url"
Write-Host '  Keep this window open while playing. Close it to stop.'
Write-Host ''
if (-not $NoBrowser) { Start-Process $url }

function Send-File($context) {
  $response = $context.Response
  $response.Headers['Cross-Origin-Opener-Policy'] = 'same-origin'
  $response.Headers['Cross-Origin-Embedder-Policy'] = 'require-corp'
  $response.Headers['Cross-Origin-Resource-Policy'] = 'cross-origin'
  $response.Headers['Cache-Control'] = 'no-cache'
  # HTTP.sys opens the port on every network card; only the Host header keeps other machines out. Serve this machine only.
  if (-not [Net.IPAddress]::IsLoopback($context.Request.RemoteEndPoint.Address)) { $response.StatusCode = 403; return }
  $path = [Uri]::UnescapeDataString($context.Request.Url.AbsolutePath)
  if ($path -eq '/') { $path = '/index.html' }
  $file = [IO.Path]::GetFullPath((Join-Path $root $path.TrimStart('/')))
  if (-not $file.StartsWith($root + [IO.Path]::DirectorySeparatorChar)) { $response.StatusCode = 404; return }
  # Windows PowerShell 5.1 cannot open paths longer than 259 characters unless they carry the \\?\ prefix (deep unzip folders).
  $open = $file
  if ($file -match '^[A-Za-z]:\\') { $open = '\\?\' + $file }
  if (-not [IO.File]::Exists($open)) { $response.StatusCode = 404; return }
  $type = $types[[IO.Path]::GetExtension($file).ToLowerInvariant()]
  if ($null -eq $type) { $type = 'application/octet-stream' }
  $response.ContentType = $type
  $response.Headers['Accept-Ranges'] = 'bytes'
  $stream = [IO.File]::Open($open, 'Open', 'Read', 'ReadWrite')
  try {
    $size = $stream.Length; $start = 0; $end = $size - 1
    # Videos on the class select screen seek and loop with Range requests.
    $range = [regex]::Match([string]$context.Request.Headers['Range'], '^bytes=(\d*)-(\d*)$')
    if ($range.Success -and ($range.Groups[1].Value -ne '' -or $range.Groups[2].Value -ne '')) {
      if ($range.Groups[1].Value -eq '') { $start = [Math]::Max(0, $size - [long]$range.Groups[2].Value) }
      else { $start = [long]$range.Groups[1].Value; if ($range.Groups[2].Value -ne '') { $end = [Math]::Min($size - 1, [long]$range.Groups[2].Value) } }
      if ($start -gt $end -or $start -ge $size) { $response.StatusCode = 416; $response.Headers['Content-Range'] = "bytes */$size"; return }
      $response.StatusCode = 206
      $response.Headers['Content-Range'] = "bytes $start-$end/$size"
    }
    $response.ContentLength64 = $end - $start + 1
    if ($context.Request.HttpMethod -eq 'HEAD') { return }
    $stream.Position = $start
    $left = $end - $start + 1
    $buffer = New-Object byte[] 262144
    while ($left -gt 0) {
      $read = $stream.Read($buffer, 0, [Math]::Min($buffer.Length, $left))
      if ($read -le 0) { break }
      $response.OutputStream.Write($buffer, 0, $read)
      $left -= $read
    }
  } finally { $stream.Dispose() }
}

try {
  while ($listener.IsListening) {
    $context = $listener.GetContext()
    # A closed tab or a cancelled download must not stop the server.
    try { Send-File $context } catch { }
    try { $context.Response.Close() } catch { }
  }
} finally { $listener.Stop() }
