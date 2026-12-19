"""Gooderer AI background removal node for ComfyUI (Character 3D).

Runs IS-Net general-use (isnet-general-use.onnx, from rembg) on the CPU with
onnxruntime, composites the isolated subject onto pure white, crops tightly
around it and pads it into a centered square so the subject fills about 80% of
the frame - the input style Hunyuan3D-2mv expects.

Only onnxruntime (CPU), numpy and Pillow are needed; all ship prebuilt Windows
wheels for Python 3.11/3.12, so no C++ build tools are required.
"""

import os

import numpy as np
from PIL import Image

MODEL_FILENAME = "isnet-general-use.onnx"
MODEL_INPUT_SIZE = 1024
FOREGROUND_THRESHOLD = 0.15
SUBJECT_FILL = 0.80  # subject long side / square side  (~10-12% white margin)
OUTPUT_SIZE = 512
MIN_FOREGROUND_FRACTION = 0.002

_SESSION = None
_SESSION_PATH = None


def _candidate_model_paths():
    paths = []
    try:
        import folder_paths  # ComfyUI

        models_dir = folder_paths.models_dir
        paths.append(os.path.join(models_dir, "rembg", MODEL_FILENAME))
        paths.append(os.path.join(models_dir, "onnx", MODEL_FILENAME))
    except Exception:
        pass
    here = os.path.dirname(os.path.abspath(__file__))
    comfy_root = os.path.dirname(here)
    paths.append(os.path.join(comfy_root, "models", "rembg", MODEL_FILENAME))
    paths.append(os.path.join(comfy_root, "models", "onnx", MODEL_FILENAME))
    return paths


def find_model_path():
    for path in _candidate_model_paths():
        if os.path.isfile(path) and os.path.getsize(path) > 0:
            return path
    return None


def get_session():
    global _SESSION, _SESSION_PATH
    path = find_model_path()
    if path is None:
        raise RuntimeError(
            "Gooderer background-removal model not found ("
            + MODEL_FILENAME
            + "). Run: powershell -ExecutionPolicy Bypass -File download-models.ps1 -Character3D"
        )
    if _SESSION is None or _SESSION_PATH != path:
        import onnxruntime as ort

        options = ort.SessionOptions()
        options.log_severity_level = 3
        _SESSION = ort.InferenceSession(path, sess_options=options, providers=["CPUExecutionProvider"])
        _SESSION_PATH = path
    return _SESSION


def predict_alpha(rgb_image, session=None):
    """Return a float32 HxW alpha matte in [0, 1] for a PIL RGB image."""
    session = session or get_session()
    resized = rgb_image.convert("RGB").resize((MODEL_INPUT_SIZE, MODEL_INPUT_SIZE), Image.Resampling.LANCZOS)
    pixels = np.asarray(resized)
    levels = np.arange(256, dtype=np.float64) / max(float(pixels.max()), 1e-6)
    tensor = np.empty((1, 3, MODEL_INPUT_SIZE, MODEL_INPUT_SIZE), dtype=np.float32)
    for c in range(3):
        lookup = ((levels - 0.5) / 1.0).astype(np.float32)
        tensor[0, c] = lookup[pixels[:, :, c]]
    input_name = session.get_inputs()[0].name
    outputs = session.run(None, {input_name: tensor})
    pred = np.asarray(outputs[0], dtype=np.float32)[:, 0, :, :]
    lo = float(pred.min())
    hi = float(pred.max())
    if hi - lo < 1e-6:
        pred = np.zeros_like(pred)
    else:
        pred = (pred - lo) / (hi - lo)
    mask = Image.fromarray((np.squeeze(pred) * 255.0).clip(0, 255).astype(np.uint8), mode="L")
    mask = mask.resize(rgb_image.size, Image.Resampling.LANCZOS)
    return np.asarray(mask).astype(np.float32) / 255.0


def isolate_subject(rgb_image, alpha, fill=SUBJECT_FILL, output_size=OUTPUT_SIZE, threshold=FOREGROUND_THRESHOLD):
    """Composite onto white, crop to the subject bbox and center in a square.

    Returns (PIL RGB image, info dict). If the matte is empty, returns None.
    """
    rgb = np.asarray(rgb_image.convert("RGB")).astype(np.float32)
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
    square = np.full((side, side, 3), 255.0, dtype=np.float32)
    off_x = (side - crop_w) // 2
    off_y = (side - crop_h) // 2
    square[off_y : off_y + crop_h, off_x : off_x + crop_w] = crop

    out = Image.fromarray(square.clip(0, 255).astype(np.uint8), mode="RGB")
    if output_size and output_size > 0 and out.size != (output_size, output_size):
        resample = Image.Resampling.LANCZOS if side > output_size else Image.Resampling.BICUBIC
        out = out.resize((output_size, output_size), resample)
    info = {
        "bbox": (left, top, right, bottom),
        "foreground_fraction": float(foreground.mean()),
        "square_side": side,
    }
    return out, info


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

    RETURN_TYPES = ("IMAGE",)
    RETURN_NAMES = ("image",)
    FUNCTION = "remove_background"
    CATEGORY = "gooderer"

    def remove_background(self, image, subject_fill=SUBJECT_FILL, output_size=OUTPUT_SIZE):
        import torch

        session = get_session()
        results = []
        for index in range(image.shape[0]):
            pil = _tensor_to_pil(image[index])
            try:
                alpha = predict_alpha(pil, session)
                isolated = isolate_subject(pil, alpha, fill=float(subject_fill), output_size=int(output_size))
            except Exception as error:  # never crash the 3D build on a matte failure
                print(f"[Gooderer] Background removal failed on image {index}: {error}; using the original image.")
                isolated = None
            if isolated is None:
                print(f"[Gooderer] Background removal found no clear subject in image {index}; using the original image.")
                fallback = pil
                if output_size and output_size > 0:
                    # Keep batch outputs the same size.
                    w, h = fallback.size
                    scale = float(output_size) / max(w, h)
                    fallback = fallback.resize((max(1, round(w * scale)), max(1, round(h * scale))), Image.Resampling.LANCZOS)
                    canvas = Image.new("RGB", (output_size, output_size), (255, 255, 255))
                    canvas.paste(fallback, ((output_size - fallback.size[0]) // 2, (output_size - fallback.size[1]) // 2))
                    fallback = canvas
                results.append(_pil_to_array(fallback))
            else:
                out_img, info = isolated
                print(
                    f"[Gooderer] Background removal image {index}: "
                    f"foreground {info['foreground_fraction'] * 100:.1f}%, "
                    f"bbox {info['bbox']} -> {out_img.size[0]}x{out_img.size[1]}"
                )
                results.append(_pil_to_array(out_img))
        return (torch.from_numpy(np.stack(results, axis=0)).float(),)


NODE_CLASS_MAPPINGS = {
    "GoodererRemoveBackground": GoodererRemoveBackground,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "GoodererRemoveBackground": "Gooderer Remove Background (AI, CPU)",
}
