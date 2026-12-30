"""Universal edit polish for Phosphene Image Studio 2.0.

Promotes masked & diff-detected unedited-pixel restoration (snapback) to work
across EVERY image-edit engine (Ideogram 4.6 Dev, FLUX 3 Klein, Qwen Reference
Edit, MiniMax-H3-Image, P-H3-Image, Ming-Image 0.2 Design) and adds original
CIE-Lab multi-scale low-frequency + border-ring color calibration so masked
inpainting and multi-turn edits never shift exposure or tint against untouched
pixels.

Also provides model-agnostic helpers for:
  - Drag-edge Outpainting canvas/mask preparation (`prepare_outpaint_canvas`)
  - Click-to-Pin (1) prompt & region-prior composition (`compose_pin_prompt`)
"""
from __future__ import annotations

import math
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable

import numpy as np
from PIL import Image, ImageChops, ImageFilter

DEFAULT_CHANGE_THRESHOLD = 15.0
DEFAULT_BLUR = 6.0
DEFAULT_FEATHER = 28.0


def _try_cv2():
    try:
        import cv2  # noqa: PLC0415
        return cv2
    except ImportError:
        return None


def _rgb_to_lab_f32(rgb_f32: np.ndarray) -> np.ndarray:
    """Convert float32 RGB in [0, 255] to OpenCV float32 CIE-Lab (L:0..100, a/b:-127..127)."""
    cv2 = _try_cv2()
    clipped = np.clip(rgb_f32, 0.0, 255.0).astype(np.float32) / 255.0
    if cv2 is not None:
        return cv2.cvtColor(clipped, cv2.COLOR_RGB2LAB)
    # Pure-NumPy sRGB -> XYZ -> Lab fallback when OpenCV is absent
    lin = np.where(clipped <= 0.04045, clipped / 12.92, ((clipped + 0.055) / 1.055) ** 2.4)
    x = (lin[..., 0] * 0.4124564 + lin[..., 1] * 0.3575761 + lin[..., 2] * 0.1804375) / 0.95047
    y = (lin[..., 0] * 0.2126729 + lin[..., 1] * 0.7151522 + lin[..., 2] * 0.0721750) / 1.00000
    z = (lin[..., 0] * 0.0193339 + lin[..., 1] * 0.1191920 + lin[..., 2] * 0.9503041) / 1.08883
    eps = 216.0 / 24389.0
    kap = 24389.0 / 27.0
    fx = np.where(x > eps, np.cbrt(np.maximum(x, 0.0)), (kap * x + 16.0) / 116.0)
    fy = np.where(y > eps, np.cbrt(np.maximum(y, 0.0)), (kap * y + 16.0) / 116.0)
    fz = np.where(z > eps, np.cbrt(np.maximum(z, 0.0)), (kap * z + 16.0) / 116.0)
    L = 116.0 * fy - 16.0
    a = 500.0 * (fx - fy)
    b = 200.0 * (fy - fz)
    return np.stack([L, a, b], axis=-1).astype(np.float32)


def _lab_to_rgb_f32(lab_f32: np.ndarray) -> np.ndarray:
    """Convert float32 CIE-Lab back to float32 RGB in [0, 255]."""
    cv2 = _try_cv2()
    if cv2 is not None:
        rgb = cv2.cvtColor(lab_f32.astype(np.float32), cv2.COLOR_LAB2RGB)
        return np.clip(rgb, 0.0, 1.0) * 255.0
    L = lab_f32[..., 0]
    a = lab_f32[..., 1]
    b = lab_f32[..., 2]
    fy = (L + 16.0) / 116.0
    fx = a / 500.0 + fy
    fz = fy - b / 200.0
    eps = 216.0 / 24389.0
    kap = 24389.0 / 27.0
    xr = np.where(fx ** 3 > eps, fx ** 3, (116.0 * fx - 16.0) / kap)
    yr = np.where(L > kap * eps, ((L + 16.0) / 116.0) ** 3, L / kap)
    zr = np.where(fz ** 3 > eps, fz ** 3, (116.0 * fz - 16.0) / kap)
    x = xr * 0.95047
    y = yr * 1.00000
    z = zr * 1.08883
    r = x * 3.2404542 - y * 1.5371385 - z * 0.4985314
    g = -x * 0.9692660 + y * 1.8760108 + z * 0.0415560
    bl = x * 0.0556434 - y * 0.2040259 + z * 1.0572252
    rgb_lin = np.clip(np.stack([r, g, bl], axis=-1), 0.0, 1.0)
    srgb = np.where(rgb_lin <= 0.0031308, 12.92 * rgb_lin, 1.055 * (rgb_lin ** (1.0 / 2.4)) - 0.055)
    return np.clip(srgb, 0.0, 1.0) * 255.0


def _low_freq_decompose(arr_f32: np.ndarray, levels: int = 5) -> tuple[np.ndarray, np.ndarray]:
    """Separate an HxWx3 image into (high_freq, low_freq) via multi-scale Gaussian smoothing.

    Using a multi-scale pyramid preserves generated micro-texture (fabric weave,
    film grain, skin pores) inside `high_freq` while isolating macro exposure and
    colour cast in `low_freq`.
    """
    cv2 = _try_cv2()
    low = arr_f32.astype(np.float32, copy=True)
    h, w = low.shape[:2]
    sigma = max(4.0, min(h, w) / float(2 ** max(2, levels)))
    if cv2 is not None:
        # Iterated separable Gaussian approximates an a-trous wavelet residual cleanly
        cur = low
        for step in range(levels):
            r = max(1.0, (2 ** step) * 1.25)
            cur = cv2.GaussianBlur(cur, (0, 0), sigmaX=r, borderType=cv2.BORDER_REFLECT_101)
        low = cur
    else:
        im = Image.fromarray(np.clip(low, 0, 255).astype(np.uint8), mode="RGB")
        low = np.asarray(im.filter(ImageFilter.GaussianBlur(radius=sigma)), dtype=np.float32)
    high = arr_f32 - low
    return high, low


def calibrate_color_lab(
    edited: np.ndarray,
    reference: np.ndarray,
    mask_u8: np.ndarray,
    *,
    ring_px: int = 24,
    wavelet_blend: float = 0.22,
    max_l_shift: float = 8.0,
    max_ab_shift: float = 6.5,
) -> np.ndarray:
    """Match exposure and white-balance drift across masked edit seams in CIE-Lab.

    Measures the untouched border ring immediately outside `mask_u8` in both
    `edited` and `reference`, applies clamped Lab mean/scale correction to the
    edited patch, and blends a gentle low-frequency pyramid anchor so seams melt
    invisibly without undoing intentional colour changes (e.g. changing a coat
    from green to burgundy).
    """
    cv2 = _try_cv2()
    core = mask_u8 > 0
    core_frac = float(core.mean())
    if not core.any() or core_frac > 0.88:
        return edited

    # Compute the untouched outer border ring around the edit region
    ring_r = max(4, min(64, int(ring_px)))
    if cv2 is not None:
        ksz = 2 * ring_r + 1
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (ksz, ksz))
        dilated = cv2.dilate(core.astype(np.uint8), kernel).astype(bool)
    else:
        m_im = Image.fromarray((core.astype(np.uint8) * 255), mode="L")
        dilated = np.asarray(m_im.filter(ImageFilter.MaxFilter(size=min(25, ring_r | 1)))) > 127
    ring = dilated & ~core
    if int(ring.sum()) < 48:
        return edited

    # Gentle multi-scale low-frequency anchor keeps macro illumination consistent
    ed_work = edited.astype(np.float32, copy=True)
    if wavelet_blend > 0.0:
        ed_hi, ed_lo = _low_freq_decompose(ed_work, levels=4)
        _, ref_lo = _low_freq_decompose(reference.astype(np.float32), levels=4)
        # Apply low-frequency anchor strongest near the border ring, softer deep inside
        if cv2 is not None:
            dist_in = cv2.distanceTransform(core.astype(np.uint8), cv2.DIST_L2, 5)
            border_weight = np.exp(-dist_in / max(8.0, float(ring_r)))[..., None]
        else:
            border_weight = np.full(core.shape + (1,), 0.5, dtype=np.float32)
        w = float(wavelet_blend) * border_weight
        ed_work = np.clip(ed_hi + ed_lo * (1.0 - w) + ref_lo * w, 0.0, 255.0)

    ed_lab = _rgb_to_lab_f32(ed_work)
    ref_lab = _rgb_to_lab_f32(reference.astype(np.float32))

    # Border-ring Lab shift + gentle contrast scale calibration (clamped)
    limits = (max_l_shift, max_ab_shift, max_ab_shift)
    for c in range(3):
        ed_ring = ed_lab[..., c][ring]
        ref_ring = ref_lab[..., c][ring]
        ed_mean = float(ed_ring.mean())
        ref_mean = float(ref_ring.mean())
        delta = max(-limits[c], min(limits[c], ref_mean - ed_mean))

        ed_std = float(ed_ring.std())
        ref_std = float(ref_ring.std())
        if ed_std > 1.5 and ref_std > 1.5:
            scale = max(0.88, min(1.12, ref_std / ed_std))
        else:
            scale = 1.0

        ed_lab[..., c] = (ed_lab[..., c] - ed_mean) * scale + ed_mean + delta

    return _lab_to_rgb_f32(ed_lab)


def apply_universal_snapback(
    output: Image.Image,
    reference: Image.Image,
    mask: Image.Image | None = None,
    *,
    change_thr: float = DEFAULT_CHANGE_THRESHOLD,
    blur: float = DEFAULT_BLUR,
    feather: float = DEFAULT_FEATHER,
    color_calibrate: bool = True,
    strict_mask: bool = False,
    allow_subject_overflow: bool = False,
    change_reference: Image.Image | None = None,
) -> Image.Image:
    """Composite `output` over `reference` so unedited pixels stay bit-exact.

    Modes:
      - Explicit brush/auto-select/outpaint mask (`mask` is not None and
        `strict_mask=True`): pixels inside `mask` are taken at FULL 100%
        opacity (zero ghostly transparency!). When `allow_subject_overflow=True`
        (object replacement inpainting), connected high-diff pixels of the newly
        generated subject extending slightly beyond a tight silhouette (e.g.
        shoulders, fur, ears) within a bounded halo are cleanly included at 1.0
        opacity so subjects never get clipped or ghosted at the old outline.
      - Hybrid / natural-language edit (`mask` is None or `strict_mask=False`):
        Gaussian-smoothed RGB diff detects edited regions, unions any supplied
        `mask`, feathers with L2 distance smoothstep, and calibrates Lab colour
        across the seam ring.
    """
    has_alpha = output.mode == "RGBA" and reference.mode == "RGBA"
    out_rgb = output.convert("RGB")
    ref_rgb = reference.convert("RGB")
    if ref_rgb.size != out_rgb.size:
        ref_rgb = ref_rgb.resize(out_rgb.size, Image.Resampling.LANCZOS)

    out_arr = np.asarray(out_rgb, dtype=np.float32)
    ref_arr = np.asarray(ref_rgb, dtype=np.float32)
    cv2 = _try_cv2()

    mask_soft: np.ndarray | None = None
    if mask is not None:
        m_im = mask.convert("L")
        if m_im.size != out_rgb.size:
            m_im = m_im.resize(out_rgb.size, Image.Resampling.BILINEAR)
        mask_soft = np.asarray(m_im, dtype=np.float32) / 255.0

    if mask_soft is not None and strict_mask:
        core_u8 = (mask_soft > 0.25).astype(np.uint8)
        if not core_u8.any():
            return reference.copy()

        # Fill tiny internal holes inside the mask so inpainted subjects are 100% solid (never translucent!)
        if cv2 is not None:
            core_u8 = cv2.morphologyEx(
                core_u8, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9))
            )

        # Allow newly generated replacement subjects (e.g. furry shoulders/ears) to extend
        # naturally beyond a tight original silhouette within a bounded halo, using connected
        # diff components attached to the mask so untouched background stays 100% bit-exact.
        if allow_subject_overflow and cv2 is not None:
            cref_rgb = (change_reference or reference).convert("RGB")
            if cref_rgb.size != out_rgb.size:
                cref_rgb = cref_rgb.resize(out_rgb.size, Image.Resampling.LANCZOS)
            cref_arr = np.asarray(cref_rgb, dtype=np.float32)
            h_px, w_px = core_u8.shape
            halo_r = max(32, min(96, int(round(min(h_px, w_px) * 0.06))))
            halo_k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * halo_r + 1, 2 * halo_r + 1))
            halo_u8 = cv2.dilate(core_u8, halo_k)
            abs_d = np.abs(out_arr - cref_arr)
            d_map = np.maximum(abs_d.mean(axis=-1), abs_d.max(axis=-1) * 0.65)
            d_map = cv2.GaussianBlur(d_map, (0, 0), 3.0)
            changed = ((d_map >= max(18.0, float(change_thr))) & (halo_u8 > 0)).astype(np.uint8)
            cand = np.maximum(core_u8, changed)
            n_cc, cc_labels = cv2.connectedComponents(cand, connectivity=8)
            if n_cc > 1:
                touched = set(np.unique(cc_labels[core_u8 > 0]).tolist()) - {0}
                expanded = np.isin(cc_labels, list(touched)).astype(np.uint8)
                if change_reference is not None:
                    expanded = np.maximum(expanded, _all_of_it(core_u8, d_map, max(18.0, float(change_thr))))
                if expanded.any():
                    core_u8 = cv2.morphologyEx(
                        expanded, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (11, 11))
                    )

        if color_calibrate:
            out_arr = calibrate_color_lab(
                out_arr, ref_arr, core_u8, ring_px=max(12, int(round(feather)))
            )
        # Keep the entire core 100% SOLID (alpha=1.0) and smoothly feather ONLY outside the core
        # (never drop to 0.65 at the boundary — that caused semi-transparent ghosted edges!)
        eff_feather = max(6.0, min(20.0, float(feather))) if allow_subject_overflow else float(feather)
        if eff_feather > 0:
            if cv2 is not None:
                dist = cv2.distanceTransform(1 - core_u8, cv2.DIST_L2, 5)
                feather_alpha = np.clip(1.0 - dist / eff_feather, 0.0, 1.0)
                feather_alpha = feather_alpha * feather_alpha * (3.0 - 2.0 * feather_alpha)
                alpha = np.where(core_u8 > 0, 1.0, feather_alpha).astype(np.float32)
                alpha[dist >= eff_feather] = 0.0
            else:
                alpha = np.where(core_u8 > 0, 1.0, np.clip(mask_soft, 0.0, 1.0)).astype(np.float32)
        else:
            alpha = core_u8.astype(np.float32)
    else:
        cref_rgb = (change_reference or reference).convert("RGB")
        if cref_rgb.size != out_rgb.size:
            cref_rgb = cref_rgb.resize(out_rgb.size, Image.Resampling.LANCZOS)
        cref_arr = np.asarray(cref_rgb, dtype=np.float32)

        abs_diff = np.abs(out_arr - cref_arr)
        diff = np.maximum(abs_diff.mean(axis=-1), abs_diff.max(axis=-1) * 0.65)
        if blur > 0:
            if cv2 is not None:
                diff = cv2.GaussianBlur(diff, (0, 0), float(blur))
            else:
                d_im = Image.fromarray(np.clip(diff, 0, 255).astype(np.uint8), mode="L")
                diff = np.asarray(d_im.filter(ImageFilter.GaussianBlur(radius=float(blur))), dtype=np.float32)
        core = diff >= float(change_thr)
        if mask_soft is not None:
            core = core | (mask_soft > 0.5)
        core_u8 = core.astype(np.uint8)
        if not core_u8.any():
            return reference.copy()
        if color_calibrate:
            out_arr = calibrate_color_lab(
                out_arr, ref_arr, core_u8, ring_px=max(12, int(round(feather)))
            )
        if feather > 0 and cv2 is not None:
            dist = cv2.distanceTransform(1 - core_u8, cv2.DIST_L2, 5)
            alpha = np.clip(1.0 - dist / float(feather), 0.0, 1.0)
            alpha = alpha * alpha * (3.0 - 2.0 * alpha)
        elif feather > 0:
            m_im = Image.fromarray((core_u8 * 255).astype(np.uint8), mode="L")
            alpha = np.asarray(
                m_im.filter(ImageFilter.GaussianBlur(radius=max(1.0, float(feather) / 3.0))),
                dtype=np.float32,
            ) / 255.0
        else:
            alpha = core_u8.astype(np.float32)

    a3 = alpha[..., None]
    blended = ref_arr * (1.0 - a3) + out_arr * a3
    # Preserve exact reference uint8 bytes wherever alpha == 0
    out_u8 = blended.clip(0.0, 255.0).round().astype(np.uint8)
    ref_u8 = np.asarray(ref_rgb, dtype=np.uint8)
    exact_mask = alpha <= 1e-6
    out_u8[exact_mask] = ref_u8[exact_mask]

    result = Image.fromarray(out_u8, mode="RGB")
    if has_alpha:
        result.putalpha(reference.split()[-1])
    return result


def _all_of_it(core: np.ndarray, change: np.ndarray, least: float) -> np.ndarray:
    """Something new came to a marked spot, and it is larger than the spot: a boat lost its bow at the edge of the area. All that
    hangs together with it comes along, however far it reaches; thin lines do not count, or the shelves of a library would hang
    together with everything. If more than three times the spot would come, the whole picture is different: then none of it."""
    import cv2  # noqa: PLC0415
    r = max(3, round(min(core.shape) * 0.008))
    disc = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1, 2 * r + 1))
    there = (change >= least).astype(np.uint8)
    body = cv2.dilate(cv2.morphologyEx(there, cv2.MORPH_OPEN, disc), disc) & there
    _n, part = cv2.connectedComponents(np.maximum(body, core), connectivity=8)
    whole = np.isin(part, np.unique(part[core > 0])).astype(np.uint8)
    return whole if 0 < whole.sum() <= 4 * core.sum() else np.zeros_like(core)


def came_back(picture: str | Path, was: str | Path) -> bool:
    """Whether an edit gave its picture back as it was, to the last pixel: the model did not follow the words, and all it had
    done was too faint to keep. "New prompts have no effect", and nobody was told (27 Dec 2026)."""
    try:
        with Image.open(picture) as a, Image.open(was) as b:
            return a.size == b.size and ImageChops.difference(a.convert("RGB"), b.convert("RGB")).getbbox() is None
    except OSError:
        return False


def prepare_outpaint_canvas(
    image: Image.Image,
    *,
    left: int = 0,
    top: int = 0,
    right: int = 0,
    bottom: int = 0,
) -> tuple[Image.Image, Image.Image]:
    """Expand `image` outward for seamless drag-edge outpainting.

    Returns `(expanded_rgb, outpaint_mask_l)` where:
      - `expanded_rgb` places the original image verbatim in the interior and
        fills the expanded margins with soft edge-reflected blurred context
        (far cleaner for flow-matching DiT models than solid black bars).
      - `outpaint_mask_l` is black (0) in the original interior and white (255)
        in the expanded margins so `apply_universal_snapback(..., strict_mask=True)`
        locks the untouched interior pixels after generation.
    """
    l = max(0, int(left))
    t = max(0, int(top))
    r = max(0, int(right))
    b = max(0, int(bottom))
    src = image.convert("RGB")
    w, h = src.size
    nw, nh = w + l + r, h + t + b
    if l == 0 and t == 0 and r == 0 and b == 0:
        return src.copy(), Image.new("L", (w, h), 0)

    arr = np.asarray(src, dtype=np.uint8)
    cv2 = _try_cv2()
    if cv2 is not None:
        padded = cv2.copyMakeBorder(arr, t, b, l, r, borderType=cv2.BORDER_REFLECT_101)
        blurred = cv2.GaussianBlur(padded, (0, 0), sigmaX=18.0)
        # Paste exact original interior back on top of soft context border
        blurred[t : t + h, l : l + w] = arr
        expanded = Image.fromarray(blurred, mode="RGB")
    else:
        expanded = Image.new("RGB", (nw, nh), (18, 18, 20))
        expanded.paste(src, (l, t))

    mask_arr = np.full((nh, nw), 255, dtype=np.uint8)
    # Inset protected interior by a couple pixels so seam blends cleanly
    inset = min(6, w // 16, h // 16)
    mask_arr[t + inset : t + h - inset, l + inset : l + w - inset] = 0
    return expanded, Image.fromarray(mask_arr, mode="L")


#: The shapes every picture model draws in.
OUTPAINT_SHAPES = {"21:9": 1280 / 544, "16:9": 16 / 9, "3:2": 1.5, "4:3": 4 / 3, "1:1": 1.0, "3:4": 0.75, "2:3": 2 / 3, "9:16": 9 / 16}


def outpaint_plan(width: int, height: int, *, left: int = 0, top: int = 0, right: int = 0, bottom: int = 0) -> dict:
    """How a wider picture is asked for. The models draw in a few fixed shapes, and a picture widened to 21:9 but drawn as 16:9
    came back squeezed. So it is asked for in the shape that is nearest, on a canvas with a little more room on two sides, and
    cut to what was wanted afterwards.

    `aspect`: the shape; `margins`: for `prepare_outpaint_canvas`; `crop`: the wanted picture on that canvas."""
    left, top, right, bottom = (max(0, int(v)) for v in (left, top, right, bottom))
    w, h = width + left + right, height + top + bottom
    aspect, shape = min(OUTPAINT_SHAPES.items(), key=lambda kv: abs(math.log(kv[1] * h / w)))
    more_w, more_h = max(0, round(h * shape) - w), max(0, round(w / shape) - h)
    x, y = more_w // 2, more_h // 2
    return {"aspect": aspect, "crop": (x, y, x + w, y + h),
            "margins": {"left": left + x, "top": top + y, "right": right + more_w - x, "bottom": bottom + more_h - y}}


def hold_plan(width: int, height: int, *, left: int = 0, top: int = 0, right: int = 0, bottom: int = 0, area: int = 1_150_000) -> dict:
    """The same for a model that draws around the photo and keeps it in its place (scripts/flux2_hold.py). It needs no fixed
    shape, only whole tiles of 16 pixels, for the drawing and for the photo in it. `area`: with it a square picture is no
    larger than the one an ordinary change of a square picture draws and reads.

    `draw`: the size to draw in; `seen`, `at`: the photo in it; `margins` and `crop` as in `outpaint_plan`."""
    want = [max(0, int(v)) for v in (left, top, right, bottom)]
    k = math.sqrt(area / ((width + want[0] + want[2]) * (height + want[1] + want[3])))
    cols, rows = max(1, round(width * k / 16)), max(1, round(height * k / 16))
    kx, ky = cols * 16 / width, rows * 16 / height                              # the two differ by less than a tile
    more = [math.ceil(v * s / 16 - 1e-6) for v, s in zip(want, (kx, ky, kx, ky))]
    room = [round(n * 16 / s) for n, s in zip(more, (kx, ky, kx, ky))]
    x, y = max(0, room[0] - want[0]), max(0, room[1] - want[1])
    return {"draw": (16 * (more[0] + cols + more[2]), 16 * (more[1] + rows + more[3])), "seen": (16 * cols, 16 * rows),
            "at": (16 * more[0], 16 * more[1]), "margins": dict(zip(("left", "top", "right", "bottom"), room)),
            "crop": (x, y, x + width + want[0] + want[2], y + height + want[1] + want[3])}


#: The shapes the stage offers (IS2_ASPECTS in image_studio.js).
SHAPES = ("16:9", "1:1", "4:5", "9:16", "3:2", "2:3", "4:3", "3:4", "21:9")


def nearest_shape(width: int, height: int) -> str:
    """The one of our shapes a picture has, or is nearest to."""
    return min(SHAPES, key=lambda s: abs(math.log(width / height * int(s.split(":")[1]) / int(s.split(":")[0]))))


def _region_label(x_pct: float, y_pct: float) -> str:
    horiz = "left" if x_pct < 33.3 else ("right" if x_pct > 66.6 else "center")
    vert = "upper" if y_pct < 33.3 else ("lower" if y_pct > 66.6 else "middle")
    if horiz == "center" and vert == "middle":
        return "center"
    return f"{vert}-{horiz}"


_INPAINT_MODIFY_RE = re.compile(
    r"\b(make|change|turn|recolor|recolour|color|colour|paint|dye|brighten|darken|adjust|"
    r"wearing|wear|give|put|add\s+.+\s+on|smiling|smile|cry|angry|older|younger|bald|beard|"
    r"hair|eyes|skin|coat|jacket|shirt|dress|hat|glasses|sunglasses|lipstick|makeup|tattoo)\b",
    re.IGNORECASE,
)


#: "A knight", "two deer", "there should be a door here", "une porte rouge": something new comes there.
_INPAINT_NEW_RE = re.compile(
    r"^\s*(?:(?:now\s+)?there(?:'s|\s+(?:is|are|was|were|should\s+be|could\s+be|must\s+be|will\s+be))\s+|il\s+y\s+a\s+|hay\s+|now\s+)?"
    r"(?:an?|another|some|one|two|three|four|five|six|\d+|une?|des|eine?[nmr]?|una|unos|unas|uno|uma?)\s+\S", re.IGNORECASE)
#: "Nothing here", "there is no lamp", "the sofa should be gone": what is there goes.
_INPAINT_GONE_RE = re.compile(
    r"^\s*(?:there\s+(?:is|are|should\s+be)\s+)?(?:nothing|no|empty)\b|\b(?:gone|vanish\w*|disappears?|removed?|erased?|delete[ds]?)\b", re.IGNORECASE)
#: "The frame is silver", "it looks burnt": something about what is there. Said of it, in the first few words: of "a knight who is holding a
#: sword" and "an old door that looks burnt" nothing is there yet.
_INPAINT_STATE_RE = re.compile(
    r"^(?:(?!\b(?:who|that|which|whose|where|with|qui|que|che)\b)[^,.;:]){0,60}?"
    r"\b(is|are|was|has|have|looks?|becomes?|gets?|should|now|wears|ist|sind|hat|trägt|est|sont|está|están|lleva|tiene|são)\b",
    re.IGNORECASE,
)


def is_replacement_inpaint_prompt(prompt: str, *, change: bool = False) -> bool:
    """Return True when a masked inpaint prompt introduces a new replacement subject
    (e.g. 'A humanoid monkey', 'replace with a knight') rather than tweaking attributes
    of the existing subject ('make her coat red', 'the frame is polished silver').

    What was marked is wiped away before a replacement is drawn, and of a mirror that was wiped away no frame can be
    silver. `change`: whoever asks has said that it is one, so words that could be either ('green', 'broken') are.
    """
    p = (prompt or "").strip()
    if not p:
        return False
    if re.search(r"\b(replaced?|instead|swap|remove and add)\b", p, re.IGNORECASE):
        return True
    if _INPAINT_MODIFY_RE.search(p):
        return False
    if _INPAINT_NEW_RE.match(p) or _INPAINT_GONE_RE.search(p):
        return True
    return not (change or _INPAINT_STATE_RE.match(p))


def compose_mask_inpaint_prompt(
    user_prompt: str,
    mask: Image.Image,
    *,
    precleared: bool = False,
) -> str:
    """Wrap a short masked-inpaint prompt with clear spatial & scene-preservation context
    so reference-edit models (Ideogram 4.6, FLUX 3, Qwen) fit the new subject naturally
    in the exact masked region without shifting the rest of the frame.
    """
    base = (user_prompt or "").strip()
    if not base:
        return base
    if re.search(r"\bpicture\s*1\b", base, re.IGNORECASE):
        return base
    arr = np.asarray(mask.convert("L"), dtype=np.uint8)
    ys, xs = np.where(arr > 64)
    if len(xs) == 0:
        return base
    h, w = arr.shape
    cx = float(xs.mean()) / max(1, w)
    cy = float(ys.mean()) / max(1, h)
    horiz = "left" if cx < 0.36 else ("right" if cx > 0.64 else "center")
    vert = "upper" if cy < 0.34 else ("lower" if cy > 0.66 else "middle")
    loc = f"{vert}-{horiz}" if not (vert == "middle" and horiz == "center") else "center"
    if precleared:
        return (
            f"Edit picture 1: seamlessly place {base} into the open {loc} region of the scene, "
            f"fitted naturally at the right scale and posture for the surrounding space, matching "
            f"the exact lighting, color tone, camera perspective, film texture, and grounded shadows "
            f"of picture 1. Keep every other person, object, table, and background element in picture 1 "
            f"completely identical."
        )
    return (
        f"Edit picture 1: in the {loc} area, {base}, matching the exact lighting, perspective, "
        f"color tone, film texture, and shadows of picture 1. Keep everything outside that area "
        f"completely identical."
    )


_REF_MENTION_RE = re.compile(
    r"(?:@ref|(?<![A-Za-z0-9_])ref(?:erence)?)\s*#?\s*(\d+)\b",
    re.IGNORECASE,
)
_BARE_REF_RE = re.compile(r"@ref\b(?!\s*#?\s*\d)", re.IGNORECASE)


def _format_picture_list(indices: list[int]) -> str:
    clean = [int(i) for i in indices if int(i) >= 1]
    if not clean:
        return ""
    if len(clean) == 1:
        return f"picture {clean[0]}"
    if len(clean) == 2:
        return f"picture {clean[0]} and picture {clean[1]}"
    return ", ".join(f"picture {i}" for i in clean[:-1]) + f", and picture {clean[-1]}"


def translate_ref_mentions(
    prompt: str,
    *,
    has_canvas: bool,
    num_refs: int,
    ref_groups: list[list[int]] | None = None,
) -> str:
    """Translate human-friendly '@ref 1' / 'ref 1' / 'reference 1' mentions into exact
    1-based 'picture N' indices for multi-reference image models.

    When `ref_groups` is provided (e.g. a 3-picture Saved Character attached as Ref 1
    occupying `[[2, 3, 4]]`), `ref 1` expands cleanly to `"picture 2, picture 3, and picture 4"`.
    Otherwise, when `has_canvas=True`, `picture 1` is the active canvas and attached
    references start at `picture 2` (`ref 1 -> picture 2`, `ref 2 -> picture 3`).
    """
    text = (prompt or "").strip()
    groups = [g for g in (ref_groups or []) if isinstance(g, list) and g]
    if not text or (num_refs <= 0 and not groups):
        return text
    offset = 1 if has_canvas else 0

    def _for_slot(slot_1based: int) -> str | None:
        if groups:
            if 1 <= slot_1based <= len(groups):
                return _format_picture_list(groups[slot_1based - 1])
            return None
        if 1 <= slot_1based <= num_refs:
            return f"picture {slot_1based + offset}"
        return None

    def _repl(m: re.Match) -> str:
        try:
            idx = int(m.group(1))
        except (TypeError, ValueError):
            return m.group(0)
        mapped = _for_slot(idx)
        return mapped if mapped is not None else m.group(0)

    out = _REF_MENTION_RE.sub(_repl, text)
    first_mapped = _for_slot(1) or f"picture {1 + offset}"
    out = _BARE_REF_RE.sub(first_mapped, out)
    return out


def pin_at(pin: dict) -> tuple[float, float]:
    """Where a pin is, in percent of the picture. It may be given in percent (the page) or from 0 to 1 (a script or an agent)."""
    out = []
    for key in ("x", "y"):
        v = float(pin.get(key, 50.0))
        out.append(max(0.0, min(100.0, v if v > 1.0 else v * 100.0)))
    return out[0], out[1]


def compose_pin_prompt(base_prompt: str, pins: Iterable[dict] | None) -> str:
    """Merge Click-to-Pin (1) markers (with optional 1-3 picture character references)
    into a clean, model-agnostic localized edit instruction.
    """
    pin_list = [
        p for p in (pins or [])
        if isinstance(p, dict) and (
            str(p.get("text") or "").strip()
            or p.get("ref_index")
            or p.get("ref_indices")
            or str(p.get("ref_path") or "").strip()
            or (isinstance(p.get("ref_paths"), list) and len(p.get("ref_paths")) > 0)
        )
    ]
    base = (base_prompt or "").strip()
    if not pin_list:
        return base
    # Already wrapped by a previous compose_pin_prompt call? Avoid double-wrapping.
    if base.lower().startswith(("in picture 1,", "edit picture 1 ")):
        return base
    parts = []
    size_cues = {
        "s": "as a compact detail",
        "m": "clearly visible, complete, and naturally proportioned directly at that spot",
        "l": "large, prominent, and fully visible directly at that spot",
    }
    any_ref = False
    for idx, p in enumerate(pin_list, 1):
        try:
            x, y = pin_at(p)
        except (TypeError, ValueError):
            x, y = 50.0, 50.0
        txt = str(p.get("text") or "").strip()
        loc = _region_label(x, y)
        sz_key = str(p.get("size") or "m").strip().lower()
        cue = size_cues.get(sz_key, size_cues["m"])
        raw_indices = p.get("ref_indices")
        ref_indices: list[int] = []
        if isinstance(raw_indices, list):
            for v in raw_indices:
                try:
                    iv = int(v)
                    if iv >= 2 and iv not in ref_indices:
                        ref_indices.append(iv)
                except (TypeError, ValueError):
                    pass
        if not ref_indices:
            try:
                ref_idx = int(p.get("ref_index") or 0)
                if ref_idx >= 2:
                    ref_indices = [ref_idx]
            except (TypeError, ValueError):
                pass
        if ref_indices:
            any_ref = True
            pic_phrase = _format_picture_list(ref_indices)
            note_part = f", {txt}" if txt else ""
            parts.append(
                f"add the exact person/subject from {pic_phrase} into picture 1 at the {loc} area "
                f"({int(round(x))}% across, {int(round(y))}% down){note_part} — clearly visible, naturally scaled, "
                f"and fully integrated into the scene, strictly preserving their exact face, identity, hair, outfit, "
                f"and likeness from {pic_phrase} while matching picture 1's lighting, color grade, perspective, "
                f"and grounded shadows ({cue})"
            )
        else:
            parts.append(f"At pin ({idx}) ({loc}, {int(round(x))}% across, {int(round(y))}% down): add/edit {txt} ({cue})")
    joined = ". ".join(parts)
    # Check whether `base` is empty or simply duplicates the pin text(s)
    pin_texts_norm = [str(p.get("text") or "").strip().lower() for p in pin_list if str(p.get("text") or "").strip()]
    base_is_duplicate = (not base) or any(base.lower() == pt for pt in pin_texts_norm) or (
        bool(pin_texts_norm) and base.lower() == "; ".join(pin_texts_norm)
    )
    if base_is_duplicate:
        if any_ref:
            return (
                f"In picture 1, {joined}. Ignore any background from the reference photo and keep "
                f"all other people, furniture, lighting, and background elements of picture 1 unchanged."
            )
        return (
            f"Edit picture 1 by seamlessly adding or modifying ONLY this localized detail "
            f"while keeping the exact existing room, background, lighting, shadows, color grade, "
            f"camera perspective, and all surrounding subjects from picture 1 completely unchanged "
            f"— match the scene's lighting and color grade with crisp, sharp, high-detail photography: {joined}."
        )
    if any(pt in base.lower() for pt in pin_texts_norm if pt):
        return (
            f"Edit picture 1 while keeping the exact existing background, lighting, and untouched areas "
            f"completely unchanged: {base} ({joined})."
        )
    return (
        f"Edit picture 1 while keeping the exact existing background, lighting, and untouched areas "
        f"completely unchanged: {base}. {joined}."
    )


def build_pin_prior_mask(
    size: tuple[int, int],
    pins: Iterable[dict],
    *,
    radius_frac: float = 0.18,
) -> Image.Image:
    """Create a soft circular attention mask centered on pin edit points."""
    w, h = size
    canvas = np.zeros((h, w), dtype=np.float32)
    yy, xx = np.ogrid[:h, :w]
    rad = max(24.0, min(w, h) * float(radius_frac))
    for p in pins:
        try:
            px, py = pin_at(p)
        except (TypeError, ValueError):
            continue
        cx, cy = px * 0.01 * w, py * 0.01 * h
        r_local = max(20.0, float(p.get("radius_frac", radius_frac)) * min(w, h))
        dist = np.sqrt((xx - cx) ** 2 + (yy - cy) ** 2)
        blob = np.clip(1.0 - dist / max(1.0, r_local), 0.0, 1.0)
        blob = blob * blob * (3.0 - 2.0 * blob)
        canvas = np.maximum(canvas, blob)
    return Image.fromarray((canvas * 255.0).round().astype(np.uint8), mode="L")


_HIGH_DETAIL_RE = re.compile(
    r"\b(?:girl|woman|lady|man|boy|person|people|face|portrait|model|bikini|character|"
    r"dog|cat|bulldog|animal|bird|hand|hands|eyes|smile|text|sign|logo|label|letter)\b",
    re.I,
)


@dataclass
class PinRoiCrop:
    """Contextual ROI crop around localized Pin Edit(s) with automatic SuperRes scaling."""
    crop_image: Image.Image
    render_image: Image.Image
    x0: int
    y0: int
    crop_w: int
    crop_h: int
    render_w: int
    render_h: int
    full_w: int
    full_h: int
    crop_pins: list[dict]
    high_detail: bool = False


def prepare_pin_roi_crop(
    image: Image.Image,
    pins: Iterable[dict] | None,
    *,
    min_side: int = 512,
    max_side: int = 768,
    pad_frac: float = 0.42,
    max_area_ratio: float = 0.68,
    quality: str = "standard",
) -> PinRoiCrop | None:
    """Build a contextual square/near-square ROI patch around localized Pin(s).

    Automatically supersamples the ROI render patch (`render_image`) to 960-1024px
    when generating faces, people, animals, or small fine-detail regions in Standard/High
    quality so diffusion models get ~2.5x-4x more latent tokens on small subjects instead
    of blurry low-res faces.
    """
    pin_list = [
        p for p in (pins or [])
        if isinstance(p, dict) and (
            str(p.get("text") or "").strip()
            or p.get("ref_index")
            or str(p.get("ref_path") or "").strip()
        )
    ]
    if not pin_list:
        return None
    src = image.convert("RGB")
    fw, fh = src.size
    if fw * fh < 650_000:
        return None

    pxs: list[float] = []
    pys: list[float] = []
    for p in pin_list:
        try:
            nx, ny = pin_at(p)
        except (TypeError, ValueError):
            continue
        pxs.append(nx * 0.01 * fw)
        pys.append(ny * 0.01 * fh)
    if not pxs:
        return None

    # Read optional per-pin size hint ('s' | 'm' | 'l')
    size_presets = {
        "s": (384, 480, 0.28),
        "m": (512, 640, 0.40),
        "l": (640, 832, 0.58),
    }
    size_rank = {"s": 0, "m": 1, "l": 2}
    chosen_sz = None
    for p in pin_list:
        s_raw = str(p.get("size") or "").strip().lower()
        if s_raw in size_presets:
            if chosen_sz is None or size_rank[s_raw] > size_rank[chosen_sz]:
                chosen_sz = s_raw
    if chosen_sz is not None:
        min_side, max_side, pad_frac = size_presets[chosen_sz]

    base_half = max(min_side // 2, int(round(min(fw, fh) * pad_frac)))
    base_half = min(max_side // 2, base_half)
    span_w = max(pxs) - min(pxs)
    span_h = max(pys) - min(pys)
    cx = 0.5 * (min(pxs) + max(pxs))
    cy = 0.5 * (min(pys) + max(pys))

    # Snap crop size to multiples of 32 (clean latent grid for all MLX DiTs)
    raw_w = max(min_side, min(fw, int(round(span_w + 2 * base_half))))
    raw_h = max(min_side, min(fh, int(round(span_h + 2 * base_half))))
    cw = min(fw, max(min_side, ((min(raw_w, max_side) + 16) // 32) * 32))
    ch = min(fh, max(min_side, ((min(raw_h, max_side) + 16) // 32) * 32))
    cw = min(cw, (fw // 32) * 32) if fw >= 32 else fw
    ch = min(ch, (fh // 32) * 32) if fh >= 32 else fh
    if cw < 384 or ch < 384:
        return None
    if (cw * ch) / float(fw * fh) > max_area_ratio:
        return None

    x0 = int(round(cx - cw * 0.5))
    y0 = int(round(cy - ch * 0.5))
    x0 = max(0, min(fw - cw, x0))
    y0 = max(0, min(fh - ch, y0))

    crop_img = src.crop((x0, y0, x0 + cw, y0 + ch))

    # Auto-SuperRes ROI: detect whether the pin prompt needs high facial/fine detail
    # or carries a per-pin character/subject reference, and supersample `render_image`
    # into the model's sharpest ~832-1024px regime.
    joined_txt = " ".join(str(p.get("text") or "") for p in pin_list)
    has_pin_ref = any(bool(p.get("ref_path") or p.get("ref_index")) for p in pin_list)
    high_detail = bool(_HIGH_DETAIL_RE.search(joined_txt)) or has_pin_ref
    q_norm = str(quality or "standard").strip().lower()
    if q_norm == "draft":
        target_long = max(cw, ch)
    elif q_norm in ("high", "max", "4k"):
        target_long = max(cw, ch, 1024)
    else:
        # Standard: supersample faces/people/animals/small pins up to 832px (~2x pixels vs 608px, crisp & fast),
        # simple props to 704px; High uses full 1024px SuperRes; Draft stays native crop speed.
        target_long = max(cw, ch, 832 if (high_detail or max(cw, ch) <= 512) else 704)

    if target_long > max(cw, ch):
        scale = target_long / float(max(cw, ch))
        rw = max(384, ((int(round(cw * scale)) + 16) // 32) * 32)
        rh = max(384, ((int(round(ch * scale)) + 16) // 32) * 32)
        render_img = crop_img.resize((rw, rh), Image.Resampling.LANCZOS)
    else:
        rw, rh = cw, ch
        render_img = crop_img

    remapped: list[dict] = []
    for p in pin_list:
        try:
            nx, ny = pin_at(p)
        except (TypeError, ValueError):
            continue
        px, py = nx * 0.01 * fw, ny * 0.01 * fh
        # Never down to 1: up to there a number is a share of the picture (`pin_at`).
        lx = max(2.0, min(98.0, ((px - x0) / max(1.0, float(cw))) * 100.0))
        ly = max(2.0, min(98.0, ((py - y0) / max(1.0, float(ch))) * 100.0))
        remapped.append({**p, "x": round(lx, 2), "y": round(ly, 2)})

    return PinRoiCrop(
        crop_image=crop_img,
        render_image=render_img,
        x0=x0,
        y0=y0,
        crop_w=cw,
        crop_h=ch,
        render_w=rw,
        render_h=rh,
        full_w=fw,
        full_h=fh,
        crop_pins=remapped,
        high_detail=high_detail,
    )


def composite_pin_roi_result(
    full_orig: Image.Image,
    crop_edited: Image.Image,
    roi: PinRoiCrop,
    *,
    feather: float = 20.0,
    color_calibrate: bool = True,
    lifted_layers: list[tuple[Image.Image, float, float, float, float]] | None = None,
) -> Image.Image:
    """Seamlessly snapback & paste an edited ROI patch back into the full-res original.

    If the model drifted the outer ROI border (e.g. replaced the crop background) AND
    clean RGBA `lifted_layers` were extracted, composites ONLY the lifted RGBA objects
    over `full_orig` so a rectangular crop box can NEVER appear on the canvas.
    """
    ed_patch = crop_edited.convert("RGB")
    if ed_patch.size != (roi.crop_w, roi.crop_h):
        ed_patch = ed_patch.resize((roi.crop_w, roi.crop_h), Image.Resampling.LANCZOS)

    orig_patch = np.asarray(roi.crop_image, dtype=np.float32)
    ed_arr = np.asarray(ed_patch, dtype=np.float32)
    # Check whether the outer 10px border of the edited ROI stayed faithful to the scene
    b = max(4, min(12, min(roi.crop_w, roi.crop_h) // 16))
    border_diffs = [
        np.abs(ed_arr[:b, :, :] - orig_patch[:b, :, :]).mean(),
        np.abs(ed_arr[-b:, :, :] - orig_patch[-b:, :, :]).mean(),
        np.abs(ed_arr[:, :b, :] - orig_patch[:, :b, :]).mean(),
        np.abs(ed_arr[:, -b:, :] - orig_patch[:, -b:, :]).mean(),
    ]
    border_drift = float(np.median(border_diffs))

    if lifted_layers and border_drift > 18.0:
        out_rgba = full_orig.convert("RGBA").copy()
        fw, fh = out_rgba.size
        for layer_im, nx, ny, nw, nh in lifted_layers:
            px = int(round(nx * fw))
            py = int(round(ny * fh))
            pw = max(1, int(round(nw * fw)))
            ph = max(1, int(round(nh * fh)))
            li = layer_im.convert("RGBA")
            if li.size != (pw, ph):
                li = li.resize((pw, ph), Image.Resampling.LANCZOS)
            out_rgba.alpha_composite(li, (px, py))
        return out_rgba.convert("RGB")

    snapped = apply_universal_snapback(
        ed_patch,
        roi.crop_image,
        feather=feather,
        color_calibrate=color_calibrate,
        strict_mask=False,
    )
    # Soft outer-frame fade (16px) guarantees zero crop-box seam even if edit touched edge
    out = full_orig.convert("RGB").copy()
    snap_arr = np.asarray(snapped, dtype=np.float32)
    h, w = snap_arr.shape[:2]
    fade = max(8, min(24, int(round(feather * 0.9))))
    wy = np.ones((h, 1), dtype=np.float32)
    wx = np.ones((1, w), dtype=np.float32)
    ramp = np.linspace(0.0, 1.0, fade, dtype=np.float32)
    if roi.y0 > 0:
        wy[:fade, 0] = ramp
    if roi.y0 + roi.crop_h < roi.full_h:
        wy[-fade:, 0] = ramp[::-1]
    if roi.x0 > 0:
        wx[0, :fade] = ramp
    if roi.x0 + roi.crop_w < roi.full_w:
        wx[0, -fade:] = ramp[::-1]
    w2 = (wy * wx)[..., None]
    merged = np.clip(orig_patch * (1.0 - w2) + snap_arr * w2, 0.0, 255.0).round().astype(np.uint8)
    out.paste(Image.fromarray(merged, mode="RGB"), (roi.x0, roi.y0))
    return out
