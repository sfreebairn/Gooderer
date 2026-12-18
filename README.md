# Gooderer
Make old videos gooder. 

## Windows installer

Run `install.bat` to install local ComfyUI under `services\ComfyUI`. The installer
requires Git and Python 3.10 or newer.
It also installs the ComfyUI Frame Interpolation custom nodes for RIFE/FILM workflows
and Video Helper Suite for MP4 output.
The initial install downloads RIFE 4.9 into
`services\ComfyUI\models\frame_interpolation\`. Model files are ignored by Git.

To choose FILM instead:

```bat
install.bat -InterpolationEngine FILM
```

Flux and SDXL are not downloaded by default. Add either optional switch:

```bat
install.bat -DownloadFlux
install.bat -DownloadSDXL
```

After ComfyUI is installed, rerun model setup with:

```bat
setup-models.bat -InterpolationEngine RIFE
setup-models.bat -InterpolationEngine FILM
```

After installation, run `start-local.bat` to start both ComfyUI and Gooderer locally.
Open `http://127.0.0.1:8765/` for Gooderer. ComfyUI runs at
`http://127.0.0.1:8188/`.

To start only the browser app, run `start.bat`.

## Native setup (no compiled installer)

No `.exe` installer is produced. Download this project, then double-click
`install.bat`. It launches `install.ps1` and uses Windows Package Manager to install
Git and Python when they are missing.

## Local frame interpolation

The app can send image sequences to a local ComfyUI server using RIFE or FILM.
Start ComfyUI with CORS enabled for local browser access and choose ComfyUI + RIFE
or ComfyUI + FILM in Gooderer. Gooderer builds the ComfyUI workflow automatically,
then encodes and saves an MP4 through ComfyUI Video Helper Suite.

Example workflow startup:

```bash
python main.py --enable-cors-header "*"
```
