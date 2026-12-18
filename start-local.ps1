param(
  [string]$ComfyDirectory = (Join-Path $PSScriptRoot "services\ComfyUI"),
  [switch]$NoBrowser
)

$ErrorActionPreference = "Stop"

$comfyPython = Join-Path $ComfyDirectory "venv\Scripts\python.exe"
if (-not (Test-Path $comfyPython)) {
  throw "ComfyUI is not installed. Run install.bat first."
}

if (-not (Test-Path (Join-Path $ComfyDirectory "main.py"))) {
  throw "ComfyUI is missing from $ComfyDirectory."
}

Write-Host "Starting local ComfyUI..."
$comfyArguments = "-NoExit", "-Command", "Set-Location '$ComfyDirectory'; & '$comfyPython' main.py --enable-cors-header '*'"
Start-Process -FilePath "powershell.exe" -ArgumentList $comfyArguments

Write-Host "Starting Gooderer..."
if ($NoBrowser) {
  & (Join-Path $PSScriptRoot "start.ps1") -NoBrowser
} else {
  & (Join-Path $PSScriptRoot "start.ps1")
}
