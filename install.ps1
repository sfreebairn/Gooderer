param(
  [string]$ComfyDirectory = (Join-Path $PSScriptRoot "services\ComfyUI"),
  [switch]$SkipComfyUI,
  [ValidateSet("RIFE", "FILM")]
  [string]$InterpolationEngine = "RIFE",
  [switch]$DownloadFlux,
  [switch]$DownloadSDXL,
  [switch]$ForceCpu
)

$ErrorActionPreference = "Stop"

Write-Host "Gooderer local installer"
Write-Host ""

function Get-PythonVersion {
  param([string]$Command, [string[]]$Arguments = @())
  try {
    $probeArguments = @($Arguments) + @("--version")
    $probeOutput = & $Command @probeArguments
    if ($LASTEXITCODE -ne 0) {
      return $null
    }
    return (($probeOutput | ForEach-Object { "$_" }) -join " ").Trim()
  } catch {
    return $null
  }
}

function Test-SupportedPythonVersion {
  param([string]$VersionText)
  # ComfyUI, PyTorch, and kornia-rs ship prebuilt Windows wheels for Python 3.11 and 3.12.
  if ([string]::IsNullOrWhiteSpace($VersionText)) {
    return $false
  }
  $match = [regex]::Match($VersionText, "Python (\d+)\.(\d+)")
  if (-not $match.Success) {
    return $false
  }
  $major = [int]$match.Groups[1].Value
  $minor = [int]$match.Groups[2].Value
  return ($major -eq 3 -and ($minor -eq 11 -or $minor -eq 12))
}

function Find-Python {
  # Check known Python 3.11/3.12 install locations first.
  $fileCandidates = @(
    (Join-Path $env:LocalAppData "Programs\Python\Python311\python.exe"),
    (Join-Path $env:LocalAppData "Programs\Python\Python312\python.exe"),
    (Join-Path $env:ProgramFiles "Python311\python.exe"),
    (Join-Path $env:ProgramFiles "Python312\python.exe")
  )
  foreach ($path in $fileCandidates) {
    if ($path -and (Test-Path -LiteralPath $path -PathType Leaf)) {
      if (Test-SupportedPythonVersion (Get-PythonVersion -Command $path)) {
        return @{ Command = $path; Arguments = @() }
      }
    }
  }
  # Only accept python/python3 from PATH when they are Python 3.11 or 3.12.
  # The py launcher is intentionally not used (see "Avoid unavailable py runtime").
  foreach ($name in @("python", "python3")) {
    if (Get-Command $name -ErrorAction SilentlyContinue) {
      if (Test-SupportedPythonVersion (Get-PythonVersion -Command $name)) {
        return @{ Command = $name; Arguments = @() }
      }
    }
  }
  return $null
}

function Invoke-External {
  param([string]$Command, [string[]]$Arguments)
  & $Command @Arguments
  if ($LASTEXITCODE -ne 0) {
    throw "Command failed with exit code ${LASTEXITCODE}: $Command $($Arguments -join ' ')"
  }
}

function Test-NvidiaGpu {
  # nvidia-smi first; fall back to the display adapter list from WMI/CIM.
  $nvidiaSmiCandidates = @("nvidia-smi")
  if ($env:SystemRoot) {
    $nvidiaSmiCandidates += (Join-Path $env:SystemRoot "System32\nvidia-smi.exe")
  }
  if ($env:ProgramFiles) {
    $nvidiaSmiCandidates += (Join-Path $env:ProgramFiles "NVIDIA Corporation\NVSMI\nvidia-smi.exe")
  }
  foreach ($candidate in $nvidiaSmiCandidates) {
    try {
      if ($candidate -ne "nvidia-smi" -and -not (Test-Path -LiteralPath $candidate -PathType Leaf)) {
        continue
      }
      if ($candidate -eq "nvidia-smi" -and -not (Get-Command nvidia-smi -ErrorAction SilentlyContinue)) {
        continue
      }
      $null = & $candidate -L
      if ($LASTEXITCODE -eq 0) {
        return $true
      }
    } catch {
      # Try the next candidate.
    }
  }
  try {
    $adapters = @(Get-CimInstance -ClassName Win32_VideoController -ErrorAction Stop)
    foreach ($adapter in $adapters) {
      if ($adapter -and "$($adapter.Name)" -match "NVIDIA") {
        return $true
      }
    }
  } catch {
    Write-Warning "Could not query display adapters: $($_.Exception.Message)"
  }
  return $false
}

function Test-CudaTorchInstalled {
  param([string]$Python)
  # True only when an importable torch was built with CUDA (torch.version.cuda is set).
  try {
    $null = & $Python -c "import torch; raise SystemExit(0 if getattr(torch.version, 'cuda', None) else 1)" 2>$null
    return ($LASTEXITCODE -eq 0)
  } catch {
    return $false
  }
}

$CudaTorchIndexUrl = "https://download.pytorch.org/whl/cu126"

function Install-CudaTorch {
  param([string]$Python, [switch]$ForceReinstall)
  $torchArguments = @("-m", "pip", "install", "--upgrade")
  if ($ForceReinstall) {
    $torchArguments += "--force-reinstall"
  }
  $torchArguments += @("torch", "torchvision", "torchaudio", "--index-url", $CudaTorchIndexUrl)
  Invoke-External $Python $torchArguments
}

function Add-KnownCommandPaths {
  $paths = @(
    (Join-Path $env:LocalAppData "Microsoft\WindowsApps"),
    (Join-Path $env:ProgramFiles "Git\cmd"),
    (Join-Path ${env:ProgramFiles(x86)} "Git\cmd")
  )
  foreach ($path in $paths) {
    if ($path -and (Test-Path $path)) {
      $env:Path = "$path;$env:Path"
    }
  }
}

Add-KnownCommandPaths

if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
  throw "Windows Package Manager (winget) is required to install Git and Python automatically."
}

if (-not $SkipComfyUI) {
  if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    Write-Host "Installing Git..."
    Invoke-External "winget" @("install", "--exact", "--id", "Git.Git", "--accept-package-agreements", "--accept-source-agreements")
    Add-KnownCommandPaths
  }
  if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    throw "Git was installed but is not available in PATH. Open a new terminal and run install.bat again."
  }

  $pythonCommand = Find-Python
  if (-not $pythonCommand) {
    Write-Host "Installing Python 3.11..."
    Invoke-External "winget" @("install", "--exact", "--id", "Python.Python.3.11", "--accept-package-agreements", "--accept-source-agreements")
    Add-KnownCommandPaths
    $pythonCommand = Find-Python
  }
  if (-not $pythonCommand) {
    throw "Python 3.11 or 3.12 is required, but neither was found after attempting to install Python 3.11. Open a new terminal and run install.bat again."
  }
  Write-Host "Using Python: $($pythonCommand.Command) ($(Get-PythonVersion -Command $pythonCommand.Command -Arguments $pythonCommand.Arguments))"

  $serviceParent = Split-Path -Parent $ComfyDirectory
  New-Item -ItemType Directory -Force -Path $serviceParent | Out-Null

  if (-not (Test-Path (Join-Path $ComfyDirectory ".git"))) {
    Write-Host "Downloading ComfyUI..."
    git clone https://github.com/comfyanonymous/ComfyUI.git $ComfyDirectory
  } else {
    Write-Host "ComfyUI already exists."
  }

  $venvDirectory = Join-Path $ComfyDirectory "venv"
  $existingVenvPython = Join-Path $venvDirectory "Scripts\python.exe"
  if (Test-Path -LiteralPath $existingVenvPython) {
    $existingVenvVersion = Get-PythonVersion -Command $existingVenvPython
    if (-not (Test-SupportedPythonVersion $existingVenvVersion)) {
      $shownVersion = if ($existingVenvVersion) { $existingVenvVersion } else { "an unknown version" }
      Write-Host "Existing ComfyUI virtual environment uses unsupported Python ($shownVersion); recreating with Python 3.11/3.12..."
      Remove-Item -LiteralPath $venvDirectory -Recurse -Force
    } else {
      Write-Host "Existing ComfyUI virtual environment uses $existingVenvVersion."
    }
  }
  if (-not (Test-Path (Join-Path $venvDirectory "Scripts\python.exe"))) {
    Write-Host "Creating ComfyUI Python environment..."
    $venvArguments = $pythonCommand.Arguments + @("-m", "venv", $venvDirectory)
    & $pythonCommand.Command @venvArguments
    if ($LASTEXITCODE -ne 0) {
      throw "Could not create the ComfyUI virtual environment. Python command: $($pythonCommand.Command) $($venvArguments -join ' '); exit code: $LASTEXITCODE"
    }
    if (-not (Test-Path (Join-Path $venvDirectory "Scripts\python.exe"))) {
      throw "Python created no virtual environment at '$venvDirectory'."
    }
    $createdVenvVersion = Get-PythonVersion -Command (Join-Path $venvDirectory "Scripts\python.exe")
    if (-not (Test-SupportedPythonVersion $createdVenvVersion)) {
      throw "The new ComfyUI virtual environment uses unsupported Python ($createdVenvVersion). Python 3.11 or 3.12 is required."
    }
  }

  $venvPython = Join-Path $venvDirectory "Scripts\python.exe"
  Write-Host "Installing ComfyUI dependencies..."
  Invoke-External $venvPython @("-m", "pip", "install", "--upgrade", "pip")

  # Default PyPI ships CPU-only PyTorch on Windows, so install CUDA PyTorch first on
  # NVIDIA machines. ComfyUI's requirements.txt lists torch/torchvision unpinned, so
  # pip keeps the already installed CUDA wheels.
  $wantCudaTorch = $false
  if ($ForceCpu) {
    Write-Host "-ForceCpu specified: installing CPU PyTorch. ComfyUI will run in CPU mode."
  } elseif (Test-NvidiaGpu) {
    $wantCudaTorch = $true
    if (Test-CudaTorchInstalled -Python $venvPython) {
      Write-Host "NVIDIA GPU detected and CUDA PyTorch is already installed."
    } else {
      Write-Host "NVIDIA GPU detected. Installing CUDA-enabled PyTorch from $CudaTorchIndexUrl (large download)..."
      Install-CudaTorch -Python $venvPython -ForceReinstall
    }
  } else {
    Write-Host "No NVIDIA GPU detected: installing CPU PyTorch. ComfyUI will run in CPU mode."
  }

  Invoke-External $venvPython @("-m", "pip", "install", "-r", (Join-Path $ComfyDirectory "requirements.txt"))

  $customNodesDirectory = Join-Path $ComfyDirectory "custom_nodes"
  $frameInterpolationDirectory = Join-Path $customNodesDirectory "ComfyUI-Frame-Interpolation"
  if (-not (Test-Path (Join-Path $frameInterpolationDirectory ".git"))) {
    Write-Host "Installing ComfyUI frame interpolation nodes..."
    New-Item -ItemType Directory -Force -Path $customNodesDirectory | Out-Null
    git clone https://github.com/Fannovel16/ComfyUI-Frame-Interpolation.git $frameInterpolationDirectory
  } else {
    Write-Host "ComfyUI frame interpolation nodes already exist."
  }

  $bgNodeSource = Join-Path $PSScriptRoot "comfy-nodes\gooderer_bg_remove.py"
  if (Test-Path -LiteralPath $bgNodeSource) {
    Copy-Item -LiteralPath $bgNodeSource -Destination (Join-Path $customNodesDirectory "gooderer_bg_remove.py") -Force
    Write-Host "Installed Gooderer AI background-removal node."
  }
  Write-Host "Installing onnxruntime (CPU) for Character 3D background removal..."
  & $venvPython -m pip install onnxruntime
  if ($LASTEXITCODE -ne 0) {
    Write-Warning "Could not install onnxruntime. Character 3D still works with AI background removal unchecked; rerun download-models.ps1 -Character3D later."
  }

  $frameRequirements = Join-Path $frameInterpolationDirectory "requirements.txt"
  if (Test-Path $frameRequirements) {
    Write-Host "Installing frame interpolation node dependencies..."
    Invoke-External $venvPython @("-m", "pip", "install", "-r", $frameRequirements)
  }

  $videoHelperDirectory = Join-Path $customNodesDirectory "ComfyUI-VideoHelperSuite"
  if (-not (Test-Path (Join-Path $videoHelperDirectory ".git"))) {
    Write-Host "Installing ComfyUI Video Helper Suite..."
    git clone https://github.com/Kosinkadink/ComfyUI-VideoHelperSuite.git $videoHelperDirectory
  } else {
    Write-Host "ComfyUI Video Helper Suite already exists."
  }

  $videoHelperRequirements = Join-Path $videoHelperDirectory "requirements.txt"
  if (Test-Path $videoHelperRequirements) {
    Write-Host "Installing Video Helper Suite dependencies..."
    Invoke-External $venvPython @("-m", "pip", "install", "-r", $videoHelperRequirements)
  }

  if ($wantCudaTorch -and -not (Test-CudaTorchInstalled -Python $venvPython)) {
    Write-Host "A dependency replaced CUDA PyTorch with a CPU-only build; reinstalling CUDA PyTorch..."
    Install-CudaTorch -Python $venvPython -ForceReinstall
  }
  if ($wantCudaTorch) {
    if (Test-CudaTorchInstalled -Python $venvPython) {
      Write-Host "CUDA PyTorch is installed; ComfyUI will use GPU acceleration when the NVIDIA driver supports it."
    } else {
      Write-Warning "CUDA PyTorch could not be installed. ComfyUI will start in CPU mode."
    }
  }

  Write-Host "Downloading RIFE 4.9 and FILM frame interpolation models..."
  & (Join-Path $PSScriptRoot "download-models.ps1") `
    -ComfyDirectory $ComfyDirectory `
    -InterpolationEngine $InterpolationEngine `
    -DownloadFlux:$DownloadFlux `
    -DownloadSDXL:$DownloadSDXL
}

Write-Host ""
Write-Host "Installation complete."
if (-not $SkipComfyUI) {
  $launcher = Join-Path $PSScriptRoot "start-local.bat"
  if (Test-Path $launcher) {
    try {
      $desktop = [Environment]::GetFolderPath("Desktop")
      $shortcutPath = Join-Path $desktop "Gooderer.lnk"
      $shell = New-Object -ComObject WScript.Shell
      $shortcut = $shell.CreateShortcut($shortcutPath)
      $shortcut.TargetPath = $launcher
      $shortcut.WorkingDirectory = $PSScriptRoot
      $shortcut.Description = "Start Gooderer and ComfyUI locally"
      $iconPath = Join-Path $PSScriptRoot "assets\gooderer.ico"
      if (Test-Path -LiteralPath $iconPath) {
        $shortcut.IconLocation = "$iconPath,0"
      }
      $shortcut.Save()
      Write-Host "Desktop shortcut: $shortcutPath"
    } catch {
      Write-Warning "Could not create the desktop shortcut: $($_.Exception.Message)"
    }
  }
  Write-Host "Run start-local.bat to start Gooderer and ComfyUI."
} else {
  Write-Host "Run start.bat to start Gooderer."
}
