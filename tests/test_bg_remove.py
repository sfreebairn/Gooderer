import os
import sys
import unittest
import numpy as np
from PIL import Image

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
COMFY_NODES_DIR = os.path.join(REPO_ROOT, "comfy-nodes")
if COMFY_NODES_DIR not in sys.path:
    sys.path.insert(0, COMFY_NODES_DIR)

import gooderer_bg_remove as bg  # noqa: E402


class TestGoodererBgRemove(unittest.TestCase):
    def test_preprocess_image_shape_and_dtype(self):
        img = Image.new("RGB", (128, 96), color=(120, 80, 200))
        spec = {
            "input_size": 64,
            "mean": (0.485, 0.456, 0.406),
            "std": (0.229, 0.224, 0.225),
            "sigmoid": True,
        }
        tensor = bg.preprocess_image(img, spec)
        self.assertEqual(tensor.shape, (1, 3, 64, 64))
        self.assertEqual(tensor.dtype, np.float32)
        self.assertTrue(np.isfinite(tensor).all())

    def test_postprocess_prediction_normalizes_to_unit_range(self):
        raw = np.zeros((1, 1, 32, 32), dtype=np.float32)
        raw[:, :, 8:24, 8:24] = 4.0
        matte = bg.postprocess_prediction(raw, (64, 48), apply_sigmoid=True)
        self.assertEqual(matte.shape, (48, 64))
        self.assertEqual(matte.dtype, np.float32)
        self.assertGreaterEqual(float(matte.min()), 0.0)
        self.assertLessEqual(float(matte.max()), 1.0)
        self.assertGreater(float(matte[24, 32]), 0.8)
        self.assertLess(float(matte[0, 0]), 0.2)

    def test_isolate_subject_crops_centers_and_aligns_original(self):
        rgb = np.full((100, 120, 3), 20, dtype=np.uint8)
        # Put a bright red subject box at y=[30..70), x=[40..80)
        rgb[30:70, 40:80] = (220, 40, 40)
        img = Image.fromarray(rgb, mode="RGB")

        alpha = np.zeros((100, 120), dtype=np.float32)
        alpha[30:70, 40:80] = 1.0

        result = bg.isolate_subject(img, alpha, fill=0.78, output_size=128)
        self.assertIsNotNone(result)
        cutout, aligned_orig, info = result
        self.assertEqual(cutout.size, (128, 128))
        self.assertEqual(aligned_orig.size, (128, 128))
        self.assertEqual(info["bbox"], (40, 30, 79, 69))

        cutout_arr = np.asarray(cutout)
        aligned_arr = np.asarray(aligned_orig)
        # Corner of cutout is pure white background; corner of aligned_orig retains dark photo margin
        self.assertTrue((cutout_arr[0, 0] >= 250).all())
        self.assertTrue((aligned_arr[0, 0] <= 40).all())
        # Center pixel of both is the red subject
        self.assertGreater(int(cutout_arr[64, 64, 0]), 180)
        self.assertGreater(int(aligned_arr[64, 64, 0]), 180)

    def test_isolate_subject_returns_none_for_empty_matte(self):
        img = Image.new("RGB", (64, 64), color=(100, 100, 100))
        empty_alpha = np.zeros((64, 64), dtype=np.float32)
        self.assertIsNone(bg.isolate_subject(img, empty_alpha))


if __name__ == "__main__":
    unittest.main()
