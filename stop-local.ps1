# Stops Gooderer and the local ComfyUI started by start-local.bat.
$ErrorActionPreference = "Stop"
$runtimeFile = Join-Path $PSScriptRoot ".gooderer-runtime.json"

function Read-RuntimeInfo {
  if (-not (Test-Path -LiteralPath $runtimeFile -PathType Leaf)) { return $null }
  try {
    return (Get-Content -LiteralPath $runtimeFile -Raw | ConvertFrom-Json)
  } catch {
    return $null
  }
}

function Test-ProcessAlive([int]$ProcessId) {
  if ($ProcessId -le 0) { return $false }
  return [bool](Get-Process -Id $ProcessId -ErrorAction SilentlyContinue)
}

function Stop-ProcessTree([int]$ProcessId) {
  if (-not (Test-ProcessAlive $ProcessId)) { return $false }
  $previous = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try {
    $null = & taskkill.exe /PID $ProcessId /T /F 2>&1
  } catch {
  } finally {
    $ErrorActionPreference = $previous
  }
  return $true
}

function Invoke-ShutdownRequest([int]$Port) {
  try {
    $response = Invoke-WebRequest -Uri "http://127.0.0.1:$Port/api/shutdown" -Method POST -Headers @{ "X-Gooderer-Shutdown" = "1" } -TimeoutSec 20 -UseBasicParsing
    return ($response.StatusCode -eq 200)
  } catch {
    return $false
  }
}

$runtime = Read-RuntimeInfo
$stoppedByApi = $false

if ($runtime -and $runtime.port -and (Test-ProcessAlive ([int]$runtime.goodererPid))) {
  Write-Host "Asking Gooderer on port $($runtime.port) to shut down..."
  $stoppedByApi = Invoke-ShutdownRequest ([int]$runtime.port)
} else {
  foreach ($candidatePort in 8765..8865) {
    if (Invoke-ShutdownRequest $candidatePort) {
      $stoppedByApi = $true
      Write-Host "Gooderer on port $candidatePort accepted the shutdown request."
      break
    }
  }
}

if ($stoppedByApi) {
  Start-Sleep -Seconds 2
}

# Clean up anything still recorded as running.
$runtime = Read-RuntimeInfo
if ($runtime) {
  foreach ($name in @("comfyPid", "goodererPid", "launcherPid")) {
    $target = 0
    if ($runtime.$name) { $target = [int]$runtime.$name }
    if ($target -gt 0 -and (Stop-ProcessTree $target)) {
      Write-Host "Stopped $name $target."
    }
  }
  Remove-Item -LiteralPath $runtimeFile -Force -ErrorAction SilentlyContinue
} elseif (-not $stoppedByApi) {
  # Nothing recorded: stop a ComfyUI listener on port 8188 if one exists.
  try {
    if (Get-Command Get-NetTCPConnection -ErrorAction SilentlyContinue) {
      $conn = Get-NetTCPConnection -LocalPort 8188 -State Listen -ErrorAction Stop | Select-Object -First 1
      if ($conn -and (Stop-ProcessTree ([int]$conn.OwningProcess))) {
        Write-Host "Stopped ComfyUI (PID $($conn.OwningProcess))."
      }
    }
  } catch {}
}

if ($stoppedByApi) {
  Write-Host "Gooderer and ComfyUI have shut down."
} else {
  Write-Host "Gooderer was not running (or did not respond); cleaned up any recorded processes."
}
