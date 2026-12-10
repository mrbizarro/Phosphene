"""Unedited-pixel restoration (snapback) for Ideogram 4.6 Dev multi-turn editing.

Restores pixels that an edit did not meaningfully alter from the first reference
image, with Gaussian-smoothed diff detection, L2 distance-transform smoothstep
feathering, and Lab-space border ring shade matching so multi-turn edit chains
do not accumulate drift.
"""
from __future__ import annotations

import numpy as np
from PIL import Image, ImageFilter

DEFAULT_CHANGE_THRESHOLD = 15.0
DEFAULT_BLUR = 8.0
DEFAULT_FEATHER = 60.0


def _rgb_to_lab(rgb_u8: np.ndarray) -> np.ndarray:
    import cv2  # noqa: PLC0415
    return np.asarray(cv2.cvtColor(rgb_u8.astype(np.float32) / 255.0, cv2.COLOR_RGB2LAB))


def _lab_to_rgb(lab: np.ndarray) -> np.ndarray:
    import cv2  # noqa: PLC0415
    rgb = cv2.cvtColor(lab, cv2.COLOR_LAB2RGB)
    return np.asarray((rgb.clip(0.0, 1.0) * 255.0).round().astype(np.uint8))


def apply_snapback(
    output: Image.Image,
    reference: Image.Image,
    mask: Image.Image | None = None,
    *,
    change_thr: float = DEFAULT_CHANGE_THRESHOLD,
    blur: float = DEFAULT_BLUR,
    feather: float = DEFAULT_FEATHER,
    shade_match: bool = True,
    change_reference: Image.Image | None = None,
) -> Image.Image:
    """Blend ``output`` over ``reference``, keeping unedited pixels exact."""
    out_rgb = output.convert("RGB")
    ref_rgb = reference.convert("RGB")
    if ref_rgb.size != out_rgb.size:
        ref_rgb = ref_rgb.resize(out_rgb.size, Image.Resampling.LANCZOS)

    cref_rgb = (change_reference or reference).convert("RGB")
    if cref_rgb.size != out_rgb.size:
        cref_rgb = cref_rgb.resize(out_rgb.size, Image.Resampling.LANCZOS)

    out_arr = np.asarray(out_rgb, dtype=np.float32)
    ref_arr = np.asarray(ref_rgb, dtype=np.float32)
    cref_arr = np.asarray(cref_rgb, dtype=np.float32)

    abs_diff = np.abs(out_arr - cref_arr)
    # Combine mean-channel and max-channel diff so dark-to-dark hue changes
    # (e.g. dark forest green -> midnight navy) are detected as genuine edits
    # while small +/-2..4 VAE noise stays safely below change_thr.
    diff = np.maximum(abs_diff.mean(axis=-1), abs_diff.max(axis=-1) * 0.65)

    try:
        import cv2  # noqa: PLC0415
        has_cv2 = True
    except ImportError:
        has_cv2 = False

    if blur > 0:
        if has_cv2:
            diff = cv2.GaussianBlur(diff, (0, 0), float(blur))
        else:
            diff_im = Image.fromarray(np.clip(diff, 0.0, 255.0).astype(np.uint8), mode="L")
            diff = np.asarray(diff_im.filter(ImageFilter.GaussianBlur(radius=float(blur))), dtype=np.float32)

    core = diff >= float(change_thr)
    if mask is not None:
        m = mask.convert("L")
        if m.size != out_rgb.size:
            m = m.resize(out_rgb.size, Image.Resampling.NEAREST)
        core = core | (np.asarray(m) > 127)
    core_u8 = core.astype(np.uint8)

    if feather > 0 and has_cv2:
        dist = cv2.distanceTransform(1 - core_u8, cv2.DIST_L2, 5)
        alpha = np.clip(1.0 - dist / float(feather), 0.0, 1.0)
        alpha = alpha * alpha * (3.0 - 2.0 * alpha)
    elif feather > 0:
        # Pure-PIL fallback feather when OpenCV is absent
        m_im = Image.fromarray((core_u8 * 255).astype(np.uint8), mode="L")
        alpha = np.asarray(m_im.filter(ImageFilter.GaussianBlur(radius=max(1.0, float(feather) / 3.0))), dtype=np.float32) / 255.0
    else:
        alpha = core_u8.astype(np.float32)

    # Border-ring shade matching smooths subtle (+/-1..6 Lab) exposure drift on
    # localized edits. Skip when >35% of the frame changed (global background or
    # lighting edits) and clamp per-channel shifts so shade matching never
    # undoes an intentional colour change.
    core_frac = float(core_u8.mean())
    if shade_match and has_cv2 and core_u8.any() and core_frac <= 0.35:
        ksz = 2 * max(int(round(feather)), 1) + 1
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (ksz, ksz))
        ring = cv2.dilate(core_u8, kernel).astype(bool) & ~core_u8.astype(bool)
        if int(ring.sum()) > 50:
            lo_lab = _rgb_to_lab(out_arr.clip(0, 255).astype(np.uint8))
            lr_lab = _rgb_to_lab(ref_arr.clip(0, 255).astype(np.uint8))
            for c in range(3):
                delta = float(lr_lab[..., c][ring].mean() - lo_lab[..., c][ring].mean())
                delta = max(-6.0, min(6.0, delta))
                lo_lab[..., c] += delta
            out_arr = np.asarray(_lab_to_rgb(lo_lab), dtype=np.float32)

    a3 = alpha[..., None]
    blended = ref_arr * (1.0 - a3) + out_arr * a3
    return Image.fromarray(blended.clip(0.0, 255.0).astype(np.uint8), mode="RGB")
