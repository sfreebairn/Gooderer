# Gooderer
Make old videos gooder. 

See the [roadmap](ROADMAP.md) for the project plan and iteration status.

## Windows installer

Run `install.bat` to install local ComfyUI under `services\ComfyUI`. The installer
requires Git and Python 3.11 or 3.12. If an existing ComfyUI
virtual environment was created with a different Python version, the installer
recreates it automatically.
If an NVIDIA GPU is detected, the installer installs CUDA-enabled PyTorch so ComfyUI can
use GPU acceleration; otherwise it installs CPU PyTorch and ComfyUI runs in CPU mode.
To install CPU PyTorch even on an NVIDIA machine, run `install.bat -ForceCpu`.
It also installs the ComfyUI Frame Interpolation custom nodes for RIFE/FILM workflows
and Video Helper Suite for MP4 output, and downloads both RIFE 4.9 (`rife49.pth`)
and FILM (`film_net_fp32.pt`) into
`services\ComfyUI\models\frame_interpolation\rife\` and `services\ComfyUI\models\frame_interpolation\film\`. If an earlier install saved them directly in `models\frame_interpolation\`, model setup moves them into those subfolders. Model files are ignored by Git.

Flux and SDXL are not downloaded by default. Add either optional switch:

```bat
install.bat -DownloadFlux
install.bat -DownloadSDXL
```

After ComfyUI is installed, rerun model setup to ensure both frame interpolation
models are present:

```bat
setup-models.bat
```

After installation, run `start-local.bat` to start both ComfyUI and Gooderer locally.
It detects whether CUDA is available and starts ComfyUI with `--cpu` when it is not.
To force CPU mode, run `start-local.bat -Cpu`.
Open `http://127.0.0.1:8765/` for Gooderer. ComfyUI runs at
`http://127.0.0.1:8188/`.

To start only the browser app, run `start.bat`.

## Native setup (no compiled installer)

No `.exe` installer is produced. Download this project, then double-click
`install.bat`. It launches `install.ps1` and uses Windows Package Manager to install
Git and Python when they are missing.

## Local AI motion (LTX-Video)

For large pose changes or wider gaps between stills where optical flow (RIFE/FILM) warps,
choose **ComfyUI + LTX-Video (AI motion)** in Gooderer. It generates real intermediate motion
between each consecutive pair of frames locally using LTX-Video 0.9.8 2B Distilled (tuned for
11 GB GPUs like the GTX 1080 Ti, with the T5 text encoder running on CPU RAM).

Download the AI motion models once (~11.2 GB total, public Hugging Face links, no token needed):

```bat
powershell -ExecutionPolicy Bypass -File download-models.ps1 -AiMotion
```

Then start `start-local.bat` as usual and select **ComfyUI + LTX-Video (AI motion)**.

## Local Character-to-3D (.glb)

Open the **Character 3D (.glb)** panel in Gooderer to generate a local 3D character mesh
from any 1–4 angle images (Front, Left, Back, Right — no particular angle is required, and
different scenes are fine). Each angle slot can use a frame from the loaded clip, the currently
selected frame, or a separate image uploaded (or dropped) straight into that slot without adding
it to the video clip using stock ComfyUI nodes and **Hunyuan3D-2mv Turbo** (FP16, ~6 GB VRAM, zero extra
custom nodes or C++ build tools needed). Outputs an untextured 3D geometry `.glb` sculpt
that you can inspect right in Gooderer's built-in 3D viewer and save for Blender.

Download the 3D model once (~4.93 GB, public Hugging Face link, no token needed):

```bat
powershell -ExecutionPolicy Bypass -File download-models.ps1 -Character3D
```

This also downloads the AI background-removal model (IS-Net general-use ONNX, ~179 MB),
installs Gooderer's `GoodererRemoveBackground` ComfyUI node, and installs `onnxruntime`
(CPU, prebuilt wheel, no C++ build tools) into ComfyUI's Python environment. Restart ComfyUI
afterwards so the new node loads.

Then start `start-local.bat`, load 1–4 character frames in Gooderer, expand **Character 3D (.glb)**,
and click **Build 3D model (.glb)**. **Auto-remove background (AI)** is on by default: each angle
image is isolated on a clean white background and centered (about 80% of the square) on the CPU
before Hunyuan3D sees it, so backgrounds like the Muybridge grid are not sculpted as slabs.

## Local frame interpolation

The app can send image sequences to a local ComfyUI server using RIFE or FILM.
Start ComfyUI with CORS enabled for local browser access and choose ComfyUI + RIFE
or ComfyUI + FILM in Gooderer. Gooderer builds the ComfyUI workflow automatically,
then encodes and saves an MP4 through ComfyUI Video Helper Suite.

Example workflow startup:

```bash
python main.py --enable-cors-header "*"
```

## Running Tests

Gooderer includes a zero-dependency regression test suite covering workflow generation,
offline 3D projective texturing, progress/cleanup utilities, and the background-removal node:

```bash
# JavaScript unit tests (Node.js built-in test runner)
node --test tests/*.test.mjs

# Python unit tests (ComfyUI background-removal node)
python3 -m unittest discover -s tests
```
