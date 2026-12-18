param([switch]$NoBrowser)

$ErrorActionPreference = "Stop"
$root = $PSScriptRoot
if (-not $root.EndsWith("\")) { $root = $root + "\" }

$mime = @{
  ".html" = "text/html; charset=utf-8"
  ".js"   = "text/javascript; charset=utf-8"
  ".mjs"  = "text/javascript; charset=utf-8"
  ".css"  = "text/css; charset=utf-8"
  ".txt"  = "text/plain; charset=utf-8"
  ".png"  = "image/png"
  ".jpg"  = "image/jpeg"
  ".jpeg" = "image/jpeg"
  ".gif"  = "image/gif"
  ".webp" = "image/webp"
  ".svg"  = "image/svg+xml"
  ".ico"  = "image/x-icon"
}

function Send-Bytes($stream, $status, $statusText, $contentType, [byte[]]$body) {
  $header = "HTTP/1.1 $status $statusText`r`nContent-Type: $contentType`r`nContent-Length: $($body.Length)`r`nConnection: close`r`nCache-Control: no-store`r`n`r`n"
  $headerBytes = [System.Text.Encoding]::ASCII.GetBytes($header)
  $stream.Write($headerBytes, 0, $headerBytes.Length)
  if ($body.Length -gt 0) {
    $stream.Write($body, 0, $body.Length)
  }
  $stream.Flush()
}

function Handle-Client($client) {
  $stream = $client.GetStream()
  $stream.ReadTimeout = 5000
  $memory = New-Object System.IO.MemoryStream
  $buffer = New-Object byte[] 4096
  $deadline = [DateTime]::UtcNow.AddSeconds(3)
  try {
    while ([DateTime]::UtcNow -lt $deadline -and $memory.Length -lt 16384) {
      if (-not $stream.DataAvailable) {
        if ($memory.Length -gt 0) {
          $partial = [System.Text.Encoding]::ASCII.GetString($memory.ToArray())
          if ($partial.Contains("`r`n`r`n")) { break }
        }
        Start-Sleep -Milliseconds 15
        continue
      }
      $count = $stream.Read($buffer, 0, $buffer.Length)
      if ($count -le 0) { break }
      $memory.Write($buffer, 0, $count)
      $partial = [System.Text.Encoding]::ASCII.GetString($memory.ToArray())
      if ($partial.Contains("`r`n`r`n")) { break }
    }
  } catch {
    return
  }

  $request = [System.Text.Encoding]::ASCII.GetString($memory.ToArray())
  $firstLine = ""
  if ($request.Length -gt 0) { $firstLine = ($request -split "`r`n")[0] }
  if ($firstLine -notmatch "^GET\s+(\S+)\s+HTTP/") {
    $text = [System.Text.Encoding]::UTF8.GetBytes("Bad request")
    Send-Bytes $stream 400 "Bad Request" "text/plain; charset=utf-8" $text
    return
  }

  $rawPath = ($Matches[1] -split "\?")[0]
  $decoded = [System.Uri]::UnescapeDataString($rawPath)
  if ($decoded -eq "/") { $decoded = "/index.html" }
  $relative = $decoded.TrimStart("/").Replace("/", "\")
  $full = [System.IO.Path]::GetFullPath((Join-Path $root $relative))
  $rootFull = [System.IO.Path]::GetFullPath($root)
  if (-not $rootFull.EndsWith("\")) { $rootFull = $rootFull + "\" }
  if (-not $full.StartsWith($rootFull, [System.StringComparison]::OrdinalIgnoreCase)) {
    $text = [System.Text.Encoding]::UTF8.GetBytes("Forbidden")
    Send-Bytes $stream 403 "Forbidden" "text/plain; charset=utf-8" $text
    return
  }
  if (-not (Test-Path -LiteralPath $full -PathType Leaf)) {
    $text = [System.Text.Encoding]::UTF8.GetBytes("Not found")
    Send-Bytes $stream 404 "Not Found" "text/plain; charset=utf-8" $text
    return
  }

  $extension = [System.IO.Path]::GetExtension($full).ToLowerInvariant()
  $contentType = $mime[$extension]
  if (-not $contentType) { $contentType = "application/octet-stream" }
  $bytes = [System.IO.File]::ReadAllBytes($full)
  Send-Bytes $stream 200 "OK" $contentType $bytes
}

$listener = $null
$port = 0
for ($candidatePort = 8765; $candidatePort -le 8865; $candidatePort++) {
  $candidate = New-Object System.Net.Sockets.TcpListener ([System.Net.IPAddress]::Loopback, $candidatePort)
  try {
    $candidate.Start()
    $listener = $candidate
    $port = $candidatePort
    break
  } catch {
    try { $candidate.Stop() } catch {}
  }
}
if (-not $listener) { throw "Could not open a local port between 8765 and 8865." }

$url = "http://127.0.0.1:$port/"
Write-Host "Gooderer is running at $url"
Write-Host "Close this window to stop it."
if (-not $NoBrowser) { Start-Process $url }

try {
  while ($true) {
    $client = $listener.AcceptTcpClient()
    try {
      Handle-Client $client
    } catch {
      Write-Host $_.Exception.Message
    } finally {
      $client.Close()
    }
  }
} finally {
  $listener.Stop()
}
