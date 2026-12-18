param(
  [string]$ComfyDirectory = (Join-Path $PSScriptRoot "services\ComfyUI"),
  [switch]$SkipComfyUI,
  [ValidateSet("RIFE", "FILM")]
  [string]$InterpolationEngine = "RIFE",
  [switch]$DownloadFlux,
  [switch]$DownloadSDXL
)

$ErrorActionPreference = "Stop"

Write-Host "Gooderer local installer"
Write-Host ""

function Find-Python {
  $candidates = @(
    @{ Command = "python"; Arguments = @() },
    @{ Command = "python3"; Arguments = @() },
    @{ Command = (Join-Path $env:LocalAppData "Programs\Python\Python311\python.exe"); Arguments = @() },
    @{ Command = (Join-Path $env:LocalAppData "Programs\Python\Python312\python.exe"); Arguments = @() },
    @{ Command = (Join-Path $env:ProgramFiles "Python311\python.exe"); Arguments = @() },
    @{ Command = (Join-Path $env:ProgramFiles "Python312\python.exe"); Arguments = @() }
  )
  foreach ($candidate in $candidates) {
    if (Get-Command $candidate.Command -ErrorAction SilentlyContinue) {
      $probeArguments = $candidate.Arguments + @("--version")
      $probeOutput = & $candidate.Command @probeArguments 2>&1
      if ($LASTEXITCODE -eq 0) {
        return $candidate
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
    throw "Python 3.11 was installed but is not available in PATH. Open a new terminal and run install.bat again."
  }

  $serviceParent = Split-Path -Parent $ComfyDirectory
  New-Item -ItemType Directory -Force -Path $serviceParent | Out-Null

  if (-not (Test-Path (Join-Path $ComfyDirectory ".git"))) {
    Write-Host "Downloading ComfyUI..."
    git clone https://github.com/comfyanonymous/ComfyUI.git $ComfyDirectory
  } else {
    Write-Host "ComfyUI already exists."
  }

  $venvDirectory = Join-Path $ComfyDirectory "venv"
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
  }

  $venvPython = Join-Path $venvDirectory "Scripts\python.exe"
  Write-Host "Installing ComfyUI dependencies..."
  & $venvPython -m pip install --upgrade pip
  & $venvPython -m pip install -r (Join-Path $ComfyDirectory "requirements.txt")

  $customNodesDirectory = Join-Path $ComfyDirectory "custom_nodes"
  $frameInterpolationDirectory = Join-Path $customNodesDirectory "ComfyUI-Frame-Interpolation"
  if (-not (Test-Path (Join-Path $frameInterpolationDirectory ".git"))) {
    Write-Host "Installing ComfyUI frame interpolation nodes..."
    New-Item -ItemType Directory -Force -Path $customNodesDirectory | Out-Null
    git clone https://github.com/Fannovel16/ComfyUI-Frame-Interpolation.git $frameInterpolationDirectory
  } else {
    Write-Host "ComfyUI frame interpolation nodes already exist."
  }

  $frameRequirements = Join-Path $frameInterpolationDirectory "requirements.txt"
  if (Test-Path $frameRequirements) {
    Write-Host "Installing frame interpolation node dependencies..."
    & $venvPython -m pip install -r $frameRequirements
  }

  $videoHelperDirectory = Join-Path $customNodesDirectory "ComfyUI-VideoHelperSuite"
  if (-not (Test-Path (Join-Path $videoHelperDirectory ".git"))) {
    Write-Host "Installing ComfyUI Video Helper Suite..."
    Invoke-External "git" @("clone", "https://github.com/Kosinkadink/ComfyUI-VideoHelperSuite.git", $videoHelperDirectory)
  } else {
    Write-Host "ComfyUI Video Helper Suite already exists."
  }

  $videoHelperRequirements = Join-Path $videoHelperDirectory "requirements.txt"
  if (-not (Test-Path $videoHelperRequirements)) {
    throw "ComfyUI Video Helper Suite requirements were not found at '$videoHelperRequirements'."
  }
  Write-Host "Installing video output node dependencies..."
  Invoke-External $venvPython @("-m", "pip", "install", "-r", $videoHelperRequirements)

  Write-Host "Downloading $InterpolationEngine frame interpolation model..."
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
