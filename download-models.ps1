param(
  [string]$ComfyDirectory = (Join-Path $PSScriptRoot "services\ComfyUI"),
  [ValidateSet("RIFE", "FILM")]
  [string]$InterpolationEngine = "RIFE",
  [switch]$DownloadFlux,
  [switch]$DownloadSDXL,
  [switch]$AiMotion,
  [switch]$Character3D
)

$ErrorActionPreference = "Stop"

function Test-DownloadedFile {
  param([string]$Path)
  return (Test-Path -LiteralPath $Path) -and ((Get-Item -LiteralPath $Path).Length -gt 0)
}

function Move-LegacyModel {
  param(
    [string]$LegacyPath,
    [string]$Destination
  )

  # Earlier versions of Gooderer saved frame interpolation models directly in
  # models\frame_interpolation\. ComfyUI-Frame-Interpolation looks for them in
  # the rife\ and film\ subfolders, so move an existing copy there instead of
  # downloading it again.
  if (Test-Path -LiteralPath $Destination) {
    return
  }
  if (-not (Test-DownloadedFile $LegacyPath)) {
    return
  }

  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Destination) | Out-Null
  try {
    Move-Item -LiteralPath $LegacyPath -Destination $Destination
    Write-Host "Moved existing model into place: $Destination"
  } catch {
    Write-Warning "Could not move ${LegacyPath} to ${Destination}: $($_.Exception.Message)"
  }
}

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
    # Windows PowerShell 5.1 may not enable TLS 1.2 by default, which GitHub and
    # Hugging Face require. Newer runtimes may not allow changing this setting.
    try {
      [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    } catch {
    }


    # Prefer Windows' built-in curl.exe; fall back to Invoke-WebRequest if it is
    # unavailable or the download fails.
    $downloaded = $false
    $curl = Get-Command curl.exe -ErrorAction SilentlyContinue
    if ($curl) {
      try {
        & $curl.Source --fail --location --continue-at - --retry 3 --retry-delay 2 --output $temporaryDestination $Url
        if ($LASTEXITCODE -eq 0) {
          $downloaded = Test-DownloadedFile $temporaryDestination
        }
      } catch {
        $downloaded = $false
      }
      if (-not $downloaded) {
        Write-Host "curl.exe could not download the file; trying PowerShell instead..."
        Remove-Item -LiteralPath $temporaryDestination -Force -ErrorAction SilentlyContinue
      }
    }

    if (-not $downloaded) {
      # Avoid the slow progress bar in Windows PowerShell 5.1.
      $ProgressPreference = "SilentlyContinue"
      Invoke-WebRequest -Uri $Url -OutFile $temporaryDestination -UseBasicParsing
    }

    if (-not (Test-DownloadedFile $temporaryDestination)) {
      throw "The downloaded file was missing or empty."
    }

    Move-Item -LiteralPath $temporaryDestination -Destination $Destination -Force
  } catch {
    Remove-Item -LiteralPath $temporaryDestination -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $Destination -Force -ErrorAction SilentlyContinue
    throw "Could not download $(Split-Path -Leaf $Destination): $($_.Exception.Message)"
  }
}

$modelsDirectory = Join-Path $ComfyDirectory "models"
$frameInterpolationDirectory = Join-Path $modelsDirectory "frame_interpolation"
$rifeDirectory = Join-Path $frameInterpolationDirectory "rife"
$filmDirectory = Join-Path $frameInterpolationDirectory "film"
New-Item -ItemType Directory -Force -Path $rifeDirectory | Out-Null
New-Item -ItemType Directory -Force -Path $filmDirectory | Out-Null

$rifeModel = Join-Path $rifeDirectory "rife49.pth"
$filmModel = Join-Path $filmDirectory "film_net_fp32.pt"

Move-LegacyModel -LegacyPath (Join-Path $frameInterpolationDirectory "rife49.pth") -Destination $rifeModel
Move-LegacyModel -LegacyPath (Join-Path $frameInterpolationDirectory "film_net_fp32.pt") -Destination $filmModel

$frameInterpolationNode = Join-Path $ComfyDirectory "custom_nodes\ComfyUI-Frame-Interpolation"
$configFile = Join-Path $frameInterpolationNode "config.yaml"
if (Test-Path $configFile) {
  $config = Get-Content -LiteralPath $configFile -Raw
  $config = [regex]::Replace($config, 'ckpts_path:\s*.*', 'ckpts_path: "../../models/frame_interpolation"')
  Set-Content -LiteralPath $configFile -Value $config -NoNewline
}

Download-Model `
  -Url "https://huggingface.co/marduk191/rife/resolve/main/rife49.pth" `
  -Destination $rifeModel

Download-Model `
  -Url "https://github.com/dajes/frame-interpolation-pytorch/releases/download/v1.0.0/film_net_fp32.pt" `
  -Destination $filmModel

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

if ($AiMotion) {
  Write-Host ""
  Write-Host "Downloading local AI motion models (LTX-Video 0.9.8 2B Distilled + T5-XXL)..."
  $ltxCheckpoint = Join-Path $modelsDirectory "checkpoints\ltxv-2b-0.9.8-distilled.safetensors"
  $t5Encoder = Join-Path $modelsDirectory "text_encoders\t5xxl_fp8_e4m3fn.safetensors"
  Download-Model `
    -Url "https://huggingface.co/Lightricks/LTX-Video/resolve/main/ltxv-2b-0.9.8-distilled.safetensors" `
    -Destination $ltxCheckpoint
  Download-Model `
    -Url "https://huggingface.co/comfyanonymous/flux_text_encoders/resolve/main/t5xxl_fp8_e4m3fn.safetensors" `
    -Destination $t5Encoder
  Write-Host "LTX-Video checkpoint: $ltxCheckpoint"
  Write-Host "T5-XXL text encoder: $t5Encoder"
}

Write-Host ""
if ($Character3D) {
  Write-Host ""
  Write-Host "Downloading local Character-to-3D model (Hunyuan3D-2mv Turbo FP16, ~4.93 GB)..."
  $hy3dCheckpoint = Join-Path $modelsDirectory "checkpoints\hunyuan3d-dit-v2-mv-turbo_fp16.safetensors"
  Download-Model `
    -Url "https://huggingface.co/Comfy-Org/Hunyuan3D_2.0_repackaged/resolve/main/split_files/hunyuan3d-dit-v2-mv-turbo_fp16.safetensors" `
    -Destination $hy3dCheckpoint
  Write-Host "Hunyuan3D-2mv Turbo checkpoint: $hy3dCheckpoint"

  Write-Host ""
  Write-Host "Setting up AI background removal for Character 3D (BiRefNet-general-lite ONNX, ~214 MB, runs on CPU)..."
  $bgModel = Join-Path $modelsDirectory "rembg\BiRefNet-general-bb_swin_v1_tiny-epoch_232.onnx"
  Download-Model `
    -Url "https://github.com/danielgatis/rembg/releases/download/v0.0.0/BiRefNet-general-bb_swin_v1_tiny-epoch_232.onnx" `
    -Destination $bgModel
  Write-Host "Background-removal model: $bgModel"

  $bgNodeSource = Join-Path $PSScriptRoot "comfy-nodes\gooderer_bg_remove.py"
  $customNodesDirectory = Join-Path $ComfyDirectory "custom_nodes"
  $bgNodeDestination = Join-Path $customNodesDirectory "gooderer_bg_remove.py"
  if (-not (Test-Path -LiteralPath $bgNodeSource)) {
    throw "Missing $bgNodeSource. Pull the latest Gooderer files (git pull) and try again."
  }
  New-Item -ItemType Directory -Force -Path $customNodesDirectory | Out-Null
  Copy-Item -LiteralPath $bgNodeSource -Destination $bgNodeDestination -Force
  Write-Host "Installed ComfyUI node: $bgNodeDestination"

  $comfyPython = Join-Path $ComfyDirectory "venv\Scripts\python.exe"
  if (Test-Path -LiteralPath $comfyPython) {
    $prevErrorAction = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
      & $comfyPython -c "import importlib.util, sys; sys.exit(0 if importlib.util.find_spec('onnxruntime') else 1)"
      $hasOnnx = ($LASTEXITCODE -eq 0)
      if (-not $hasOnnx) {
        Write-Host "Installing onnxruntime (CPU, prebuilt wheel) into the ComfyUI environment..."
        & $comfyPython -m pip install onnxruntime
        if ($LASTEXITCODE -ne 0) {
          throw "Could not install onnxruntime into $comfyPython."
        }
      } else {
        Write-Host "onnxruntime is already installed."
      }
    } finally {
      $ErrorActionPreference = $prevErrorAction
    }
  } else {
    Write-Warning "ComfyUI Python environment not found at $comfyPython. Run install.bat, then rerun this command."
  }
  Write-Host "Restart ComfyUI (close its window and run start-local.bat) so the new node loads."
}

Write-Host "Model setup complete."
Write-Host "RIFE: $rifeModel"
Write-Host "FILM: $filmModel"
