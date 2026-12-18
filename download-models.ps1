param(
  [string]$ComfyDirectory = (Join-Path $PSScriptRoot "services\ComfyUI"),
  [ValidateSet("RIFE", "FILM")]
  [string]$InterpolationEngine = "RIFE",
  [switch]$DownloadFlux,
  [switch]$DownloadSDXL
)

$ErrorActionPreference = "Stop"

function Download-Model {
  param(
    [string]$Url,
    [string]$Destination
  )

  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Destination) | Out-Null
  if ((Test-Path $Destination) -and ((Get-Item $Destination).Length -gt 0)) {
    Write-Host "Already downloaded: $Destination"
    return
  }

  Write-Host "Downloading $(Split-Path -Leaf $Destination)..."
  $temporaryDestination = "$Destination.download"
  try {
    Remove-Item -LiteralPath $temporaryDestination -Force -ErrorAction SilentlyContinue
    Invoke-WebRequest -Uri $Url -OutFile $temporaryDestination -UseBasicParsing
    Move-Item -LiteralPath $temporaryDestination -Destination $Destination
  } catch {
    Remove-Item -LiteralPath $temporaryDestination -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $Destination -Force -ErrorAction SilentlyContinue
    throw "Could not download $(Split-Path -Leaf $Destination): $($_.Exception.Message)"
  }
}

$modelsDirectory = Join-Path $ComfyDirectory "models"
$frameInterpolationDirectory = Join-Path $modelsDirectory "frame_interpolation"
New-Item -ItemType Directory -Force -Path $frameInterpolationDirectory | Out-Null

$frameInterpolationNode = Join-Path $ComfyDirectory "custom_nodes\ComfyUI-Frame-Interpolation"
$configFile = Join-Path $frameInterpolationNode "config.yaml"
if (Test-Path $configFile) {
  $config = Get-Content -LiteralPath $configFile -Raw
  $config = [regex]::Replace($config, 'ckpts_path:\s*.*', 'ckpts_path: "../../models/frame_interpolation"')
  Set-Content -LiteralPath $configFile -Value $config -NoNewline
}

if ($InterpolationEngine -eq "RIFE") {
  Download-Model `
    -Url "https://huggingface.co/marduk191/rife/resolve/main/rife49.pth" `
    -Destination (Join-Path $frameInterpolationDirectory "rife49.pth")
} else {
  Download-Model `
    -Url "https://github.com/dajes/frame-interpolation-pytorch/releases/download/v1.0.0/film_net_fp32.pt" `
    -Destination (Join-Path $frameInterpolationDirectory "film_net_fp32.pt")
}

if ($DownloadFlux) {
  Download-Model `
    -Url "https://huggingface.co/black-forest-labs/FLUX.1-dev/resolve/main/flux1-dev.safetensors" `
    -Destination (Join-Path $modelsDirectory "unet\flux1-dev.safetensors")
}

if ($DownloadSDXL) {
  Download-Model `
    -Url "https://huggingface.co/stabilityai/stable-diffusion-xl-base-1.0/resolve/main/sd_xl_base_1.0.safetensors" `
    -Destination (Join-Path $modelsDirectory "checkpoints\sd_xl_base_1.0.safetensors")
}

Write-Host ""
Write-Host "Model setup complete."
Write-Host "Frame interpolation: $frameInterpolationDirectory"
