"""Gooderer AI background removal node for ComfyUI (Character 3D).

Runs BiRefNet-general-lite (BiRefNet-general-bb_swin_v1_tiny-epoch_232.onnx,
from rembg) on the CPU with onnxruntime, falling back cleanly to IS-Net
general-use (isnet-general-use.onnx) if BiRefNet has not been downloaded yet.

Composites the isolated subject onto pure white, crops around it and pads it
into a centered square so the subject fills about 78% of the frame — the input
style Hunyuan3D-2mv expects — and also emits an unmasked `aligned_original`
image in the exact same square coordinate frame (including the surrounding
margin from the original photo) so Gooderer's Step 1 Keep/Restore brush can
paint back clipped details (like the top of a head) at 1:1 pixel alignment.

Only onnxruntime (CPU), numpy and Pillow are needed; all ship prebuilt Windows
wheels for Python 3.11/3.12, so no C++ build tools are required.
"""

import os

import numpy as np
from PIL import Image

BIREFNET_MODEL_FILENAME = "BiRefNet-general-bb_swin_v1_tiny-epoch_232.onnx"
ISNET_MODEL_FILENAME = "isnet-general-use.onnx"
MODEL_FILENAME = BIREFNET_MODEL_FILENAME

MODEL_SPECS = (
    {
        "filename": BIREFNET_MODEL_FILENAME,
        "label": "BiRefNet-general-lite",
        "kind": "birefnet",
        "input_size": 1024,
        "mean": (0.485, 0.456, 0.406),
        "std": (0.229, 0.224, 0.225),
        "sigmoid": True,
    },
    {
        "filename": "birefnet-general-lite.onnx",
        "label": "BiRefNet-general-lite",
        "kind": "birefnet",
        "input_size": 1024,
        "mean": (0.485, 0.456, 0.406),
        "std": (0.229, 0.224, 0.225),
        "sigmoid": True,
    },
    {
        "filename": ISNET_MODEL_FILENAME,
        "label": "IS-Net general-use",
        "kind": "isnet",
        "input_size": 1024,
        "mean": (0.5, 0.5, 0.5),
        "std": (1.0, 1.0, 1.0),
        "sigmoid": False,
    },
)

MODEL_INPUT_SIZE = 1024
FOREGROUND_THRESHOLD = 0.15
SUBJECT_FILL = 0.78  # subject long side / square side (~11% margin per side)
OUTPUT_SIZE = 512
MIN_FOREGROUND_FRACTION = 0.002

_SESSION = None
_SESSION_PATH = None
_SESSION_SPEC = None


def _candidate_model_paths(filename=MODEL_FILENAME):
    paths = []
    try:
        import folder_paths  # ComfyUI

        models_dir = folder_paths.models_dir
        paths.append(os.path.join(models_dir, "rembg", filename))
        paths.append(os.path.join(models_dir, "onnx", filename))
    except Exception:
        pass
    here = os.path.dirname(os.path.abspath(__file__))
    comfy_root = os.path.dirname(here)
    paths.append(os.path.join(comfy_root, "models", "rembg", filename))
    paths.append(os.path.join(comfy_root, "models", "onnx", filename))
    return paths


def find_model():
    """Return (path, spec) for the highest-priority installed cutout model."""
    for spec in MODEL_SPECS:
        for path in _candidate_model_paths(spec["filename"]):
            if os.path.isfile(path) and os.path.getsize(path) > 0:
                return path, spec
    return None, None


def find_model_path():
    path, _ = find_model()
    return path


def get_session():
    global _SESSION, _SESSION_PATH, _SESSION_SPEC
    path, spec = find_model()
    if path is None or spec is None:
        raise RuntimeError(
            "Gooderer background-removal model not found ("
            + BIREFNET_MODEL_FILENAME
            + " or "
            + ISNET_MODEL_FILENAME
            + "). Run: powershell -ExecutionPolicy Bypass -File download-models.ps1 -Character3D"
        )
    if _SESSION is None or _SESSION_PATH != path:
        import onnxruntime as ort

        options = ort.SessionOptions()
        options.log_severity_level = 3
        _SESSION = ort.InferenceSession(path, sess_options=options, providers=["CPUExecutionProvider"])
        _SESSION_PATH = path
        _SESSION_SPEC = spec
    return _SESSION, _SESSION_SPEC


def _sigmoid(x):
    clipped = np.clip(np.asarray(x, dtype=np.float32), -60.0, 60.0)
    return 1.0 / (1.0 + np.exp(-clipped))


def preprocess_image(rgb_image, spec):
    """Normalize a PIL image to the (1, 3, H, W) float32 tensor expected by rembg ONNX models."""
    size = int(spec.get("input_size", MODEL_INPUT_SIZE))
    mean = spec["mean"]
    std = spec["std"]
    resized = rgb_image.convert("RGB").resize((size, size), Image.Resampling.LANCZOS)
    pixels = np.asarray(resized)
    levels = np.arange(256, dtype=np.float64) / max(float(pixels.max()), 1e-6)
    tensor = np.empty((1, 3, size, size), dtype=np.float32)
    for c in range(3):
        lookup = ((levels - float(mean[c])) / float(std[c])).astype(np.float32)
        tensor[0, c] = lookup[pixels[:, :, c]]
    return tensor


def postprocess_prediction(raw_output, target_size, apply_sigmoid=False):
    """Convert raw ONNX output (N, C, H, W) into a float32 HxW alpha matte in [0, 1]."""
    pred = np.asarray(raw_output, dtype=np.float32)[:, 0, :, :]
    if apply_sigmoid:
        pred = _sigmoid(pred)
    lo = float(pred.min())
    hi = float(pred.max())
    if hi - lo < 1e-6:
        pred = np.zeros_like(pred)
    else:
        pred = (pred - lo) / (hi - lo)
    mask = Image.fromarray((np.squeeze(pred) * 255.0).clip(0, 255).astype(np.uint8), mode="L")
    mask = mask.resize(target_size, Image.Resampling.LANCZOS)
    return np.asarray(mask).astype(np.float32) / 255.0


def predict_alpha(rgb_image, session=None, spec=None):
    """Return a float32 HxW alpha matte in [0, 1] for a PIL RGB image."""
    if session is None or spec is None:
        loaded_session, loaded_spec = get_session()
        session = session or loaded_session
        spec = spec or loaded_spec
    tensor = preprocess_image(rgb_image, spec)
    input_name = session.get_inputs()[0].name
    outputs = session.run(None, {input_name: tensor})
    return postprocess_prediction(outputs[0], rgb_image.size, apply_sigmoid=bool(spec.get("sigmoid", False)))


def isolate_subject(rgb_image, alpha, fill=SUBJECT_FILL, output_size=OUTPUT_SIZE, threshold=FOREGROUND_THRESHOLD):
    """Composite onto white, crop around the subject bbox, and center in a square.

    Returns (cutout_pil, aligned_original_pil, info dict), where
    `aligned_original_pil` is the unmasked source photo cropped to the exact
    same square coordinate frame (including surrounding margin outside the
    matte bbox so clipped details can be painted back in).
    If the matte is empty, returns None.
    """
    rgb = np.asarray(rgb_image.convert("RGB")).astype(np.float32)
    h, w = rgb.shape[:2]
    alpha = np.clip(np.asarray(alpha, dtype=np.float32), 0.0, 1.0)
    foreground = alpha > threshold
    if foreground.mean() < MIN_FOREGROUND_FRACTION:
        return None

    ys, xs = np.nonzero(foreground)
    top, bottom = int(ys.min()), int(ys.max())
    left, right = int(xs.min()), int(xs.max())

    composited = rgb * alpha[..., None] + 255.0 * (1.0 - alpha[..., None])
    crop = composited[top : bottom + 1, left : right + 1]
    crop_h, crop_w = crop.shape[:2]

    side = max(1, int(round(max(crop_w, crop_h) / float(fill))))
    off_x = (side - crop_w) // 2
    off_y = (side - crop_h) // 2

    square_cutout = np.full((side, side, 3), 255.0, dtype=np.float32)
    square_cutout[off_y : off_y + crop_h, off_x : off_x + crop_w] = crop

    # Build the unmasked aligned original in the exact same square frame.
    # Coordinates (src_x0, src_y0) in the original photo map to (0, 0) in the square.
    src_x0 = left - off_x
    src_y0 = top - off_y
    src_x1 = src_x0 + side
    src_y1 = src_y0 + side
    ix0 = max(0, src_x0)
    iy0 = max(0, src_y0)
    ix1 = min(w, src_x1)
    iy1 = min(h, src_y1)

    square_orig = np.full((side, side, 3), 255.0, dtype=np.float32)
    if ix1 > ix0 and iy1 > iy0:
        dx0 = ix0 - src_x0
        dy0 = iy0 - src_y0
        square_orig[dy0 : dy0 + (iy1 - iy0), dx0 : dx0 + (ix1 - ix0)] = rgb[iy0:iy1, ix0:ix1]

    out_cutout = Image.fromarray(square_cutout.clip(0, 255).astype(np.uint8), mode="RGB")
    out_orig = Image.fromarray(square_orig.clip(0, 255).astype(np.uint8), mode="RGB")
    if output_size and output_size > 0 and out_cutout.size != (output_size, output_size):
        resample = Image.Resampling.LANCZOS if side > output_size else Image.Resampling.BICUBIC
        out_cutout = out_cutout.resize((output_size, output_size), resample)
        out_orig = out_orig.resize((output_size, output_size), resample)

    info = {
        "bbox": (left, top, right, bottom),
        "foreground_fraction": float(foreground.mean()),
        "square_side": side,
    }
    return out_cutout, out_orig, info


def _tensor_to_pil(image_tensor):
    array = image_tensor.detach().cpu().numpy() if hasattr(image_tensor, "detach") else np.asarray(image_tensor)
    array = (np.clip(array, 0.0, 1.0) * 255.0).round().astype(np.uint8)
    if array.ndim == 2:
        return Image.fromarray(array, mode="L").convert("RGB")
    if array.shape[-1] == 4:
        rgba = Image.fromarray(array, mode="RGBA")
        white = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
        return Image.alpha_composite(white, rgba).convert("RGB")
    return Image.fromarray(array[..., :3], mode="RGB")


def _pil_to_array(pil_image):
    return np.asarray(pil_image.convert("RGB")).astype(np.float32) / 255.0


class GoodererRemoveBackground:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "image": ("IMAGE",),
            },
            "optional": {
                "subject_fill": ("FLOAT", {"default": SUBJECT_FILL, "min": 0.4, "max": 1.0, "step": 0.01}),
                "output_size": ("INT", {"default": OUTPUT_SIZE, "min": 64, "max": 2048, "step": 8}),
            },
        }

    RETURN_TYPES = ("IMAGE", "IMAGE")
    RETURN_NAMES = ("image", "aligned_original")
    FUNCTION = "remove_background"
    CATEGORY = "gooderer"

    def remove_background(self, image, subject_fill=SUBJECT_FILL, output_size=OUTPUT_SIZE):
        import torch

        session, spec = get_session()
        model_label = spec["label"]
        cutout_results = []
        orig_results = []
        for index in range(image.shape[0]):
            pil = _tensor_to_pil(image[index])
            try:
                alpha = predict_alpha(pil, session=session, spec=spec)
                isolated = isolate_subject(pil, alpha, fill=float(subject_fill), output_size=int(output_size))
            except Exception as error:  # never crash the 3D build on a matte failure
                print(
                    f"[Gooderer] Background removal ({model_label}) failed on image {index}: {error}; "
                    "using the original image."
                )
                isolated = None
            if isolated is None:
                print(
                    f"[Gooderer] Background removal ({model_label}) found no clear subject in image {index}; "
                    "using the original image."
                )
                fallback = pil
                if output_size and output_size > 0:
                    # Keep batch outputs the same size.
                    w, h = fallback.size
                    scale = float(output_size) / max(w, h)
                    fallback = fallback.resize(
                        (max(1, round(w * scale)), max(1, round(h * scale))),
                        Image.Resampling.LANCZOS,
                    )
                    canvas = Image.new("RGB", (output_size, output_size), (255, 255, 255))
                    canvas.paste(
                        fallback,
                        ((output_size - fallback.size[0]) // 2, (output_size - fallback.size[1]) // 2),
                    )
                    fallback = canvas
                arr = _pil_to_array(fallback)
                cutout_results.append(arr)
                orig_results.append(arr)
            else:
                out_img, aligned_orig, info = isolated
                print(
                    f"[Gooderer] Background removal ({model_label}) image {index}: "
                    f"foreground {info['foreground_fraction'] * 100:.1f}%, "
                    f"bbox {info['bbox']} -> {out_img.size[0]}x{out_img.size[1]}"
                )
                cutout_results.append(_pil_to_array(out_img))
                orig_results.append(_pil_to_array(aligned_orig))
        return (
            torch.from_numpy(np.stack(cutout_results, axis=0)).float(),
            torch.from_numpy(np.stack(orig_results, axis=0)).float(),
        )


NODE_CLASS_MAPPINGS = {
    "GoodererRemoveBackground": GoodererRemoveBackground,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "GoodererRemoveBackground": "Gooderer Remove Background (AI, CPU)",
}
