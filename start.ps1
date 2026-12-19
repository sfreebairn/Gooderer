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
  if ($firstLine -match "^POST\s+(\S+)\s+HTTP/") {
    $postPath = (($Matches[1] -split "\?")[0]).TrimEnd("/")
    if ($postPath -eq "/api/shutdown") {
      Handle-Shutdown $stream $request
    } else {
      $text = [System.Text.Encoding]::UTF8.GetBytes("Not found")
      Send-Bytes $stream 404 "Not Found" "text/plain; charset=utf-8" $text
    }
    return
  }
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


$runtimeFile = Join-Path $PSScriptRoot ".gooderer-runtime.json"
$script:shutdownRequested = $false

function Read-RuntimeInfo {
  if (-not (Test-Path -LiteralPath $runtimeFile -PathType Leaf)) { return $null }
  try {
    return (Get-Content -LiteralPath $runtimeFile -Raw | ConvertFrom-Json)
  } catch {
    return $null
  }
}

function Write-RuntimeInfo([int]$Port) {
  $existing = Read-RuntimeInfo
  $comfyPid = 0
  $launcherPid = 0
  if ($env:GOODERER_COMFY_PID) { [void][int]::TryParse($env:GOODERER_COMFY_PID, [ref]$comfyPid) }
  if ($env:GOODERER_LAUNCHER_PID) { [void][int]::TryParse($env:GOODERER_LAUNCHER_PID, [ref]$launcherPid) }
  # Keep a ComfyUI PID recorded by an earlier start-local.bat run if this server was started alone.
  if ($comfyPid -le 0 -and $existing -and $existing.comfyPid) {
    $candidate = [int]$existing.comfyPid
    if ($candidate -gt 0 -and (Get-Process -Id $candidate -ErrorAction SilentlyContinue)) { $comfyPid = $candidate }
  }
  $info = [ordered]@{
    goodererPid = $PID
    port        = $Port
    comfyPid    = $comfyPid
    launcherPid = $launcherPid
    startedAt   = (Get-Date).ToString("s")
  }
  try {
    ($info | ConvertTo-Json) | Set-Content -LiteralPath $runtimeFile -Encoding ASCII
  } catch {
    Write-Host "Could not write $runtimeFile : $($_.Exception.Message)"
  }
}

function Remove-RuntimeInfo {
  $existing = Read-RuntimeInfo
  if ($existing -and [int]$existing.goodererPid -eq $PID) {
    Remove-Item -LiteralPath $runtimeFile -Force -ErrorAction SilentlyContinue
  }
}

function Invoke-ComfyPost([string]$Path, [string]$Body) {
  try {
    if ($Body) {
      $null = Invoke-WebRequest -Uri "http://127.0.0.1:8188$Path" -Method POST -Body $Body -ContentType "application/json" -TimeoutSec 3 -UseBasicParsing
    } else {
      $null = Invoke-WebRequest -Uri "http://127.0.0.1:8188$Path" -Method POST -TimeoutSec 3 -UseBasicParsing
    }
    return $true
  } catch {
    return $false
  }
}

function Stop-ProcessTree([int]$ProcessId) {
  if ($ProcessId -le 0 -or $ProcessId -eq $PID) { return $false }
  if (-not (Get-Process -Id $ProcessId -ErrorAction SilentlyContinue)) { return $false }
  $isWindows = ($env:OS -eq "Windows_NT") -or (-not $IsLinux -and -not $IsMacOS -and $PSVersionTable.PSVersion.Major -lt 6)
  if ($isWindows) {
    # Native stderr must not become a terminating error under PowerShell 5.1 with Stop.
    $previous = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
      $null = & taskkill.exe /PID $ProcessId /T /F 2>&1
    } catch {
    } finally {
      $ErrorActionPreference = $previous
    }
  } else {
    try { Stop-Process -Id $ProcessId -ErrorAction Stop } catch {}
  }
  return $true
}

function Find-ComfyListenerPid {
  # Fallback when no PID was recorded: find whatever listens on ComfyUI's port 8188.
  try {
    if (Get-Command Get-NetTCPConnection -ErrorAction SilentlyContinue) {
      $conn = Get-NetTCPConnection -LocalPort 8188 -State Listen -ErrorAction Stop | Select-Object -First 1
      if ($conn) { return [int]$conn.OwningProcess }
    }
  } catch {}
  return 0
}

function Get-ParentProcessId([int]$ProcessId) {
  try {
    $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$ProcessId" -ErrorAction Stop
    if ($proc) { return [int]$proc.ParentProcessId }
  } catch {}
  return 0
}

function Stop-ComfyUI {
  $result = [ordered]@{ interrupt = $false; freed = $false; stoppedPids = @() }
  $result.interrupt = Invoke-ComfyPost "/interrupt" $null
  $result.freed = Invoke-ComfyPost "/free" '{"unload_models": true, "free_memory": true}'
  Start-Sleep -Milliseconds 300

  $targets = New-Object System.Collections.Generic.List[int]
  $runtime = Read-RuntimeInfo
  if ($runtime -and $runtime.comfyPid -and [int]$runtime.comfyPid -gt 0) {
    $targets.Add([int]$runtime.comfyPid)
  }
  $listenerPid = Find-ComfyListenerPid
  if ($listenerPid -gt 0) {
    # start-local.ps1 runs ComfyUI inside a "powershell -NoExit" window; stop that window too.
    $parentPid = Get-ParentProcessId $listenerPid
    if ($parentPid -gt 0 -and $parentPid -ne $PID) {
      try {
        $parent = Get-Process -Id $parentPid -ErrorAction Stop
        if ($parent.ProcessName -match "^(powershell|pwsh)$") { $targets.Add($parentPid) }
      } catch {}
    }
    $targets.Add($listenerPid)
  }
  foreach ($target in ($targets | Select-Object -Unique)) {
    if (Stop-ProcessTree $target) { $result.stoppedPids += $target }
  }
  return $result
}

function Get-RequestHeader([string]$Request, [string]$Name) {
  foreach ($line in ($Request -split "`r`n")) {
    if ($line -eq "") { break }
    if ($line -match ("^" + [regex]::Escape($Name) + "\s*:\s*(.*)$")) { return $Matches[1].Trim() }
  }
  return $null
}

function Send-Json($stream, $status, $statusText, $object) {
  $json = ($object | ConvertTo-Json -Compress -Depth 5)
  Send-Bytes $stream $status $statusText "application/json; charset=utf-8" ([System.Text.Encoding]::UTF8.GetBytes($json))
}

function Handle-Shutdown($stream, $request) {
  # Local-only: the listener is bound to 127.0.0.1, and the custom header forces a
  # CORS preflight for any other website, which this server never approves.
  $marker = Get-RequestHeader $request "X-Gooderer-Shutdown"
  $origin = Get-RequestHeader $request "Origin"
  $originOk = (-not $origin) -or ($origin -match "^http://(127\.0\.0\.1|localhost)(:\d+)?$")
  if ($marker -ne "1" -or -not $originOk) {
    Send-Json $stream 403 "Forbidden" @{ ok = $false; error = "Shutdown requests must come from the Gooderer page." }
    return
  }
  Write-Host "Shutdown requested from Gooderer."
  $comfy = Stop-ComfyUI
  Send-Json $stream 200 "OK" @{ ok = $true; message = "Gooderer and ComfyUI are shutting down."; comfy = $comfy }
  $script:shutdownRequested = $true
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
Write-RuntimeInfo $port
Write-Host "Gooderer is running at $url"
Write-Host "Close this window to stop it."
if (-not $NoBrowser) { Start-Process $url }

try {
  while (-not $script:shutdownRequested) {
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
  Remove-RuntimeInfo
  if ($script:shutdownRequested) {
    # Also close the start-local.ps1 window that launched this server, if any.
    $launcherPid = 0
    if ($env:GOODERER_LAUNCHER_PID) { [void][int]::TryParse($env:GOODERER_LAUNCHER_PID, [ref]$launcherPid) }
    Write-Host "Gooderer stopped."
    if ($launcherPid -gt 0 -and $launcherPid -ne $PID) { [void](Stop-ProcessTree $launcherPid) }
  }
}
