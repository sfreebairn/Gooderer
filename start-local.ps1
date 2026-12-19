param(
  [string]$ComfyDirectory = (Join-Path $PSScriptRoot "services\ComfyUI"),
  [switch]$NoBrowser,
  [switch]$Cpu
)

$ErrorActionPreference = "Stop"

$comfyPython = Join-Path $ComfyDirectory "venv\Scripts\python.exe"
if (-not (Test-Path $comfyPython)) {
  throw "ComfyUI is not installed. Run install.bat first."
}

if (-not (Test-Path (Join-Path $ComfyDirectory "main.py"))) {
  throw "ComfyUI is missing from $ComfyDirectory."
}

function Test-CudaAvailable {
  param([string]$Python)
  # Returns $true only when the installed PyTorch can use a CUDA GPU.
  try {
    $null = & $Python -c "import torch; raise SystemExit(0 if torch.cuda.is_available() else 1)" 2>$null
    return ($LASTEXITCODE -eq 0)
  } catch {
    return $false
  }
}

# Keep the Gooderer AI background-removal node in sync with this copy of Gooderer.
$bgNodeSource = Join-Path $PSScriptRoot "comfy-nodes\gooderer_bg_remove.py"
$customNodesDirectory = Join-Path $ComfyDirectory "custom_nodes"
if ((Test-Path -LiteralPath $bgNodeSource) -and (Test-Path -LiteralPath $customNodesDirectory)) {
  $bgNodeTarget = Join-Path $customNodesDirectory "gooderer_bg_remove.py"
  $bgNodeNeedsCopy = $true
  if (Test-Path -LiteralPath $bgNodeTarget) {
    try {
      $bgNodeSourceHash = (Get-FileHash -LiteralPath $bgNodeSource -Algorithm SHA256).Hash
      $bgNodeTargetHash = (Get-FileHash -LiteralPath $bgNodeTarget -Algorithm SHA256).Hash
      $bgNodeNeedsCopy = ($bgNodeSourceHash -ne $bgNodeTargetHash)
    } catch {
      $bgNodeNeedsCopy = $true
    }
  }
  if ($bgNodeNeedsCopy) {
    Copy-Item -LiteralPath $bgNodeSource -Destination $bgNodeTarget -Force
    Write-Host "Updated ComfyUI custom node: gooderer_bg_remove.py"
  }
}

$useCpu = $true
if ($Cpu) {
  Write-Host "-Cpu specified: starting local ComfyUI in CPU mode..."
} elseif (Test-CudaAvailable -Python $comfyPython) {
  $useCpu = $false
  Write-Host "Starting local ComfyUI with CUDA GPU acceleration..."
} else {
  Write-Host "Starting local ComfyUI in CPU mode (no CUDA GPU available)..."
}

$mainArguments = if ($useCpu) { "main.py --cpu --enable-cors-header '*'" } else { "main.py --enable-cors-header '*'" }
$comfyArguments = "-NoExit", "-Command", "Set-Location '$ComfyDirectory'; & '$comfyPython' $mainArguments"
$comfyProcess = Start-Process -FilePath "powershell.exe" -ArgumentList $comfyArguments -PassThru
# Record the launched process IDs so Shutdown / stop-local.bat can stop them cleanly.
if ($comfyProcess) { $env:GOODERER_COMFY_PID = [string]$comfyProcess.Id }
$env:GOODERER_LAUNCHER_PID = [string]$PID

Write-Host "Starting Gooderer..."
if ($NoBrowser) {
  & (Join-Path $PSScriptRoot "start.ps1") -NoBrowser
} else {
  & (Join-Path $PSScriptRoot "start.ps1")
}
