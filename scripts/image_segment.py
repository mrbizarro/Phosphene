"""1-Click Local Neural Auto-Select, Multi-Point SAM 2.1, Apple Vision & Layer Split.

100% local Apple Silicon segmentation & layer decomposition — zero cloud calls,
zero AGPL / non-commercial weight dependencies:
  1. Apple Vision Neural Engine (`scripts/vision_seg.swift`, macOS 14+ built-in):
       * 0 MB download, ~0.24s on Apple Silicon ANE.
       * Studio-grade foreground instance matting (`subject`, `background`,
         single-instance click, and multi-subject `split_into_layers`).
  2. Meta SAM 2.1 (`facebook/sam2.1-hiera-small`, Apache-2.0):
       * Loaded natively via Hugging Face `transformers.Sam2Model` on Apple MPS.
       * Pixel-exact semantic interactive `+` include / `−` exclude multi-point
         selection of ANY region (coat, hat, lamp, window, sky, or person).
  3. Edge Halo Decontamination (`decontaminate=True`):
       * Replaces background color spill in semi-transparent boundary pixels
         (0.04 < alpha < 0.94) with nearby definite-foreground color so cutouts
         composite cleanly over any background without fringes.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable

import numpy as np
from PIL import Image, ImageFilter

from scripts.image_weights import SAM, SAM_REPO as SAM2_REPO_ID, ensure_sam, tools_dir as _tools_dir

_VISION_LOCK = threading.Lock()
_VISION_BIN_CACHE: Path | None = None
_SAM2_LOCK = threading.Lock()
_SAM2_CACHE: dict[str, object] = {}


@dataclass
class SegmentResult:
    mask: Image.Image        # mode="L", 255 = selected region, 0 = unselected
    cutout_rgba: Image.Image # mode="RGBA", halo-decontaminated transparent cutout
    method: str              # "apple_vision" | "sam2_mps" | "sam2_cpu" | "grabcut_guided" | ...
    coverage_pct: float      # fraction of image selected (0..100)
    instances: int = 1
    hint: str = ""


@dataclass
class SplitLayerItem:
    name: str
    kind: str                # "background" | "instance"
    image: Image.Image       # mode="RGBA" for instances, "RGB" for background
    x: float                 # normalized 0..1
    y: float                 # normalized 0..1
    w: float                 # normalized 0..1
    h: float                 # normalized 0..1
    rgba: bool


def sam2_dir() -> Path:
    return SAM.path().parent


def _vision_bin_path() -> Path | None:
    """Compile and cache scripts/vision_seg.swift once on macOS."""
    global _VISION_BIN_CACHE
    if sys.platform != "darwin":
        return None
    if os.environ.get("PHOSPHENE_DISABLE_VISION_SEG") == "1":
        return None
    with _VISION_LOCK:
        if _VISION_BIN_CACHE and _VISION_BIN_CACHE.is_file():
            return _VISION_BIN_CACHE
        src = Path(__file__).resolve().parent / "vision_seg.swift"
        if not src.is_file():
            return None
        cache_root = Path(os.environ.get("LTX_STATE_DIR") or tempfile.gettempdir()) / "bin"
        cache_root.mkdir(parents=True, exist_ok=True)
        out_bin = cache_root / "phos_vision_seg"
        try:
            need_build = (not out_bin.is_file()) or (out_bin.stat().st_mtime < src.stat().st_mtime)
            if need_build:
                tmp_bin = cache_root / f".phos_vision_seg.{os.getpid()}"
                r = subprocess.run(
                    ["swiftc", "-O", str(src), "-o", str(tmp_bin)],
                    capture_output=True,
                    text=True,
                    timeout=45,
                    check=False,
                )
                if r.returncode != 0:
                    tmp_bin.unlink(missing_ok=True)
                    return None
                os.replace(tmp_bin, out_bin)
            _VISION_BIN_CACHE = out_bin
            return out_bin
        except Exception:
            return None


def _import_sam2_model():
    """Return transformers' Sam2Model class, or raise the real import error."""
    import transformers  # noqa: PLC0415

    cls = getattr(transformers, "Sam2Model", None)
    if cls is not None:
        return cls
    from transformers.models.sam2.modeling_sam2 import Sam2Model  # noqa: PLC0415

    return Sam2Model


def segment_tools_status() -> dict:
    """Report availability of local Apple Vision ANE and SAM 2.1 (Apache-2.0)."""
    sdir = sam2_dir()
    weights_file = sdir / "model.safetensors"
    sam_weights_ready = (
        weights_file.is_file()
        and weights_file.stat().st_size == SAM.size
        and (sdir / "config.json").is_file()
    )
    has_sam2_code = False
    mps = False
    sam2_error = ""
    try:
        import torch  # noqa: PLC0415
        mps = bool(torch.backends.mps.is_available())
    except Exception as exc:  # noqa: BLE001
        sam2_error = f"PyTorch unavailable: {exc}"
    if not sam2_error:
        try:
            _import_sam2_model()
            has_sam2_code = True
        except Exception as exc:  # noqa: BLE001
            sam2_error = f"transformers Sam2Model unavailable: {exc}"
    return {
        "apple_vision_available": sys.platform == "darwin" and _vision_bin_path() is not None,
        "sam2_supported": has_sam2_code,
        "sam2_weights_ready": sam_weights_ready,
        "sam2_ready": sam_weights_ready and has_sam2_code,
        "sam2_error": sam2_error,
        "sam2_repo": SAM2_REPO_ID,
        "sam2_license": "Apache-2.0",
        "sam2_dir": str(sdir),
        "mps_available": mps,
    }


def download_sam2() -> dict:
    """Download Meta SAM 2.1 Small (Apache-2.0, ~185 MB) directly from Hugging Face."""
    ensure_sam()
    return segment_tools_status()


def _multi_scale_masked_fill(rgb_f32: np.ndarray, mask_bool: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Propagate known pixel colors outward using 2-scale normalized Gaussian diffusion."""
    import cv2  # noqa: PLC0415

    w_map = mask_bool.astype(np.float32)
    src = rgb_f32 * w_map[..., None]
    fg_s = cv2.GaussianBlur(src, (0, 0), sigmaX=5.0)
    w_s = cv2.GaussianBlur(w_map, (0, 0), sigmaX=5.0)
    fg_l = cv2.GaussianBlur(src, (0, 0), sigmaX=16.0)
    w_l = cv2.GaussianBlur(w_map, (0, 0), sigmaX=16.0)

    use_s = w_s > 0.04
    use_l = w_l > 1e-3
    est_s = fg_s / np.maximum(w_s[..., None], 1e-4)
    est_l = fg_l / np.maximum(w_l[..., None], 1e-4)
    est = np.where(use_s[..., None], est_s, np.where(use_l[..., None], est_l, rgb_f32))
    valid = use_s | use_l
    return est, valid


def _refine_matte_and_decontaminate(
    rgb_u8: np.ndarray,
    alpha_u8: np.ndarray,
    *,
    decontaminate: bool = True,
) -> tuple[np.ndarray, np.ndarray]:
    """Hair-adaptive local trimap color-line matting + foreground color estimation.

    Refines coarse segmentation silhouettes (especially curly hair, fur, and soft
    fringe against bright walls) by detecting high-frequency textured hair rims,
    solving I = alpha*F + (1-alpha)*B along the local (F - B) color vector so
    trapped background pockets vanish cleanly, and replacing contaminated fringe
    RGB with true interior foreground color F for halo-free dark compositing.
    """
    import cv2  # noqa: PLC0415

    a0 = alpha_u8.astype(np.float32) / 255.0
    rgb_f = rgb_u8.astype(np.float32) / 255.0

    # Deep exterior sure_bg (9px outside silhouette) for uncontaminated local B
    k_bg = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (19, 19))
    sure_bg = cv2.erode((a0 <= 0.04).astype(np.uint8), k_bg) > 0
    if not sure_bg.any():
        sure_bg = a0 <= 0.04
    if not sure_bg.any() or not (a0 >= 0.90).any():
        return (rgb_u8, alpha_u8)

    # Smooth 2-scale background color B propagated inward across up to ~30px
    w_b = sure_bg.astype(np.float32)
    wb_s = cv2.GaussianBlur(w_b, (0, 0), 8.0)
    wb_l = cv2.GaussianBlur(w_b, (0, 0), 26.0)
    B_s = cv2.GaussianBlur(rgb_f * w_b[..., None], (0, 0), 8.0) / np.maximum(wb_s[..., None], 1e-4)
    B_l = cv2.GaussianBlur(rgb_f * w_b[..., None], (0, 0), 26.0) / np.maximum(wb_l[..., None], 1e-4)
    B = np.where((wb_s > 0.03)[..., None], B_s, np.where((wb_l > 1e-3)[..., None], B_l, rgb_f))

    # Tight 3px rim on smooth/solid objects (preserves black bowties, eyes, crisp props)
    # + deeper 26px rim ONLY in high-frequency hair/fur zones (curly hair against bright walls).
    k_tight = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7))
    k_deep = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (53, 53))
    rim_tight = (a0 > 0.02) & (cv2.erode((a0 >= 0.94).astype(np.uint8), k_tight) == 0)
    rim_deep = (a0 > 0.02) & (cv2.erode((a0 >= 0.90).astype(np.uint8), k_deep) == 0)
    if not (cv2.erode((a0 >= 0.90).astype(np.uint8), k_tight) > 0).any():
        # Thin object fallback (glasses, stems, icons) — never erode interior away
        k_thin = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
        rim_tight = (a0 > 0.02) & (cv2.erode((a0 >= 0.90).astype(np.uint8), k_thin) == 0)
        rim_deep = rim_tight

    dist_to_bg = np.linalg.norm(rgb_f - B, axis=2)
    gray = cv2.cvtColor(rgb_u8, cv2.COLOR_RGB2GRAY).astype(np.float32) / 255.0
    gx = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3)
    tex = cv2.GaussianBlur(np.sqrt(gx * gx + gy * gy), (0, 0), 9.0)
    is_hairy = cv2.GaussianBlur((tex > 0.14).astype(np.float32), (0, 0), 7.0) > 0.25

    # Pure local foreground color F seeded strictly from high-confidence non-BG interior
    fg_seed = (a0 >= 0.94) & (~rim_tight) & (dist_to_bg > 0.16)
    if int(fg_seed.sum()) < 64:
        fg_seed = (a0 >= 0.94) & (~rim_tight)
    if int(fg_seed.sum()) < 32:
        fg_seed = a0 >= 0.90
    if not fg_seed.any():
        return (rgb_u8, alpha_u8)

    w_f = fg_seed.astype(np.float32)
    wf_s = cv2.GaussianBlur(w_f, (0, 0), 9.0)
    wf_l = cv2.GaussianBlur(w_f, (0, 0), 26.0)
    F_s = cv2.GaussianBlur(rgb_f * w_f[..., None], (0, 0), 9.0) / np.maximum(wf_s[..., None], 1e-4)
    F_l = cv2.GaussianBlur(rgb_f * w_f[..., None], (0, 0), 26.0) / np.maximum(wf_l[..., None], 1e-4)
    F = np.where((wf_s > 0.03)[..., None], F_s, np.where((wf_l > 1e-3)[..., None], F_l, rgb_f))

    # Deep hair-pocket refinement ONLY triggers for Apple Vision's own soft hair fringes
    # (never on opaque a0 >= 0.96 solid interiors — prevents eating holes out of roast
    # chickens, bulldogs, brass lamps, or dark sunglasses on bright backgrounds!).
    luma_B = 0.299 * B[..., 0] + 0.587 * B[..., 1] + 0.114 * B[..., 2]
    luma_F = 0.299 * F[..., 0] + 0.587 * F[..., 1] + 0.114 * F[..., 2]
    luma_I = gray
    bright_bg_behind_dark_hair = (luma_B - luma_F) > 0.18
    pixel_looks_like_bright_bg = (dist_to_bg < 0.20) & ((luma_I - luma_F) > 0.16)
    deep_hair_band = rim_deep & is_hairy & bright_bg_behind_dark_hair & ((a0 < 0.95) | pixel_looks_like_bright_bg)

    # Smooth/solid objects: ONLY refine already-soft edge pixels (0.02 < a0 < 0.92).
    soft_edge = (a0 > 0.02) & (a0 < 0.92)
    uncertain = soft_edge | deep_hair_band
    sure_fg = (a0 >= 0.95) & (~deep_hair_band)
    if not uncertain.any():
        return (rgb_u8, alpha_u8)

    # Closed-form local color-line alpha = dot(I - B, F - B) / ||F - B||^2
    diff = F - B
    dist2 = np.sum(diff * diff, axis=2)
    dist = np.sqrt(np.maximum(dist2, 1e-8))
    proj = np.sum((rgb_f - B) * diff, axis=2) / (dist2 + 1e-4)
    a_color = np.clip((proj - 0.12) / 0.78, 0.0, 1.0)

    # Require strong local FG-vs-BG separation before color-line alpha can lower opacity
    conf = np.clip((dist - 0.16) / 0.20, 0.0, 1.0)
    conf = conf * conf * (3.0 - 2.0 * conf)

    allow_reduce = (a0 < 0.92) | deep_hair_band
    w_ref = np.where(uncertain & (~sure_bg) & allow_reduce, conf * 0.94, 0.0)
    a_ref = a0 * (1.0 - w_ref) + np.minimum(a0 * 1.12, a_color) * w_ref
    a_ref = np.where(sure_fg, 1.0, np.where(sure_bg | (a0 <= 0.01), 0.0, a_ref))
    a_sm = cv2.GaussianBlur(a_ref.astype(np.float32), (0, 0), 0.5)
    a_ref = np.where(uncertain, a_sm, a_ref)
    a_ref = np.where(a_ref < 0.03, 0.0, np.where(a_ref > 0.97, 1.0, a_ref))
    out_alpha = (np.clip(a_ref, 0.0, 1.0) * 255.0).round().astype(np.uint8)

    if not decontaminate:
        return (rgb_u8, out_alpha)

    # True interior foreground color replacement across all semi-transparent fringe pixels
    edge = (a_ref > 0.005) & (a_ref < 0.98)
    if not edge.any():
        return (rgb_u8, out_alpha)

    unpre = np.clip((rgb_f - (1.0 - a_ref[..., None]) * B) / np.maximum(a_ref[..., None], 0.35), 0.0, 1.0)
    t_f = np.power(np.clip(1.0 - a_ref, 0.0, 1.0), 0.55)[..., None]
    est_clean = unpre * (1.0 - t_f) + F * t_f
    w_decon = np.where(edge, np.clip((0.98 - a_ref) / 0.45, 0.0, 1.0), 0.0)[..., None]
    hair_spill = uncertain & is_hairy & (a_ref > 0.01) & (a_ref < 0.98)
    w_decon = np.where(hair_spill[..., None], np.maximum(w_decon, (1.0 - a_ref[..., None]) * 0.92), w_decon)
    out_rgb_f = rgb_f * (1.0 - w_decon) + est_clean * w_decon
    out_rgb = (np.clip(out_rgb_f, 0.0, 1.0) * 255.0).round().astype(np.uint8)
    return (out_rgb, out_alpha)


def _decontaminate_edges(rgb_u8: np.ndarray, alpha_u8: np.ndarray) -> np.ndarray:
    """Pure outer-edge color decontamination ONLY — strictly preserves `alpha_u8` untouched.

    Used for SAM 2.1 object cutouts & Pin-to-Layer objects (roast chicken, bulldog, lamps,
    hats, props) so solid interiors stay 100.0% opaque while removing 1-2px background fringe.
    """
    import cv2  # noqa: PLC0415

    a = alpha_u8.astype(np.float32) / 255.0
    edge = (a > 0.01) & (a < 0.88)
    if not edge.any():
        return rgb_u8
    fg_seed = a >= 0.95
    if int(fg_seed.sum()) < 16:
        return rgb_u8
    rgb_f = rgb_u8.astype(np.float32) / 255.0
    w_f = fg_seed.astype(np.float32)
    wf = cv2.GaussianBlur(w_f, (0, 0), 5.0)
    F = cv2.GaussianBlur(rgb_f * w_f[..., None], (0, 0), 5.0) / np.maximum(wf[..., None], 1e-4)
    w_blend = np.where(edge & (wf > 0.02), np.clip((0.88 - a) / 0.70, 0.0, 0.85), 0.0)[..., None]
    out_f = rgb_f * (1.0 - w_blend) + F * w_blend
    return (np.clip(out_f, 0.0, 1.0) * 255.0).round().astype(np.uint8)


def _compose_result(
    rgb_img: Image.Image,
    alpha_u8: np.ndarray,
    *,
    method: str,
    decontaminate: bool = True,
    instances: int = 1,
    hint: str = "",
    refine_matte: bool = True,
) -> SegmentResult:
    rgb_u8 = np.asarray(rgb_img.convert("RGB"), dtype=np.uint8)
    if alpha_u8.shape[:2] != rgb_u8.shape[:2]:
        alpha_img = Image.fromarray(alpha_u8, mode="L").resize(rgb_img.size, Image.Resampling.BILINEAR)
        alpha_u8 = np.asarray(alpha_img, dtype=np.uint8)
    if refine_matte:
        clean_rgb, alpha_u8 = _refine_matte_and_decontaminate(rgb_u8, alpha_u8, decontaminate=decontaminate)
    else:
        clean_rgb = _decontaminate_edges(rgb_u8, alpha_u8) if decontaminate else rgb_u8
    rgba = np.dstack([clean_rgb, alpha_u8])
    cov = float((alpha_u8 > 127).mean() * 100.0)
    return SegmentResult(
        mask=Image.fromarray(alpha_u8, mode="L"),
        cutout_rgba=Image.fromarray(rgba, mode="RGBA"),
        method=method,
        coverage_pct=round(cov, 2),
        instances=instances,
        hint=hint,
    )


def _run_apple_vision(
    img: Image.Image,
    *,
    mode: str = "subject",
    point: tuple[float, float] | None = None,
    decontaminate: bool = True,
) -> SegmentResult | None:
    """Run native macOS Vision.framework foreground instance matte on ANE."""
    vbin = _vision_bin_path()
    if not vbin:
        return None
    with tempfile.TemporaryDirectory(prefix="phos-vis-") as td:
        tdp = Path(td)
        in_p = tdp / "in.png"
        m_p = tdp / "mask.png"
        c_p = tdp / "cut.png"
        img.convert("RGB").save(in_p, format="PNG")
        if mode == "point" and point is not None:
            cmd = [str(vbin), "point", str(in_p), str(m_p), str(c_p), f"{point[0]:.6f}", f"{point[1]:.6f}"]
        else:
            cmd = [str(vbin), "subject", str(in_p), str(m_p), str(c_p)]
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=30, check=False)
        if r.returncode != 0 or not m_p.is_file():
            return None
        meta = {}
        try:
            meta = json.loads((r.stdout or "").strip().splitlines()[-1])
        except Exception:
            pass
        alpha = np.asarray(Image.open(m_p).convert("L"), dtype=np.uint8)
        if mode == "background":
            alpha = 255 - alpha
        return _compose_result(
            img,
            alpha,
            method="apple_vision",
            decontaminate=decontaminate,
            instances=int(meta.get("instances") or meta.get("total_instances") or 1),
        )


def release_mps_cache(*, evict_models: bool = False) -> None:
    """Flush PyTorch MPS temporary buffers (and optionally unload cached SAM2/LaMa
    models) so macOS unified memory stays free for hot diffusion workers."""
    import gc  # noqa: PLC0415
    if evict_models:
        with _SAM2_LOCK:
            _SAM2_CACHE.clear()
        from scripts import image_inpaint as _iinp
        with _iinp._LOCK:
            _iinp._CACHE.clear()
    try:
        import torch  # noqa: PLC0415
        if torch.backends.mps.is_available():
            torch.mps.empty_cache()
    except Exception:
        pass
    gc.collect()


def _run_sam2(
    img: Image.Image,
    pts: list[tuple[float, float, bool]],
    *,
    box: tuple[float, float, float, float] | None = None,
    decontaminate: bool = True,
) -> SegmentResult | None:
    """Run Meta SAM 2.1 (Apache-2.0) natively via pure PyTorch MPS (zero torchvision needed).

    Caches the image embedding per image so subsequent +/- clicks take ~10ms.
    """
    if not pts and box is None:
        return None
    st = segment_tools_status()
    if not st["sam2_ready"]:
        return None
    try:
        import hashlib  # noqa: PLC0415
        import torch  # noqa: PLC0415
        import torch.nn.functional as F  # noqa: PLC0415
        Sam2Model = _import_sam2_model()
    except Exception:
        return None

    with _SAM2_LOCK:
        device = "mps" if torch.backends.mps.is_available() else "cpu"
        if "model" not in _SAM2_CACHE:
            sdir = str(ensure_sam())
            model = Sam2Model.from_pretrained(sdir, local_files_only=True, use_safetensors=True)
            model.eval().to(device)
            _SAM2_CACHE["model"] = model
            _SAM2_CACHE["device"] = device
        model = _SAM2_CACHE["model"]
        device = str(_SAM2_CACHE["device"])

        rgb = img.convert("RGB")
        w, h = rgb.size
        sm = np.asarray(rgb.resize((1024, 1024), Image.Resampling.BILINEAR), dtype=np.float32) / 255.0
        img_key = hashlib.md5(sm[::8, ::8].tobytes()).hexdigest() + f":{w}x{h}"

        if _SAM2_CACHE.get("emb_key") == img_key and _SAM2_CACHE.get("emb") is not None:
            img_embs = _SAM2_CACHE["emb"]
        else:
            mean = np.array([0.485, 0.456, 0.406], dtype=np.float32)[:, None, None]
            std = np.array([0.229, 0.224, 0.225], dtype=np.float32)[:, None, None]
            pix = (sm.transpose(2, 0, 1) - mean) / std
            pix_t = torch.from_numpy(pix).unsqueeze(0).to(device)
            with torch.no_grad():
                img_embs = model.get_image_embeddings(pix_t)
            _SAM2_CACHE["emb_key"] = img_key
            _SAM2_CACHE["emb"] = img_embs

        def _predict_candidates(point_list: list[tuple[float, float, bool]], use_box=None):
            kw: dict = {"image_embeddings": img_embs, "multimask_output": True}
            if point_list:
                kw["input_points"] = torch.tensor(
                    [[[[px * 1024.0, py * 1024.0] for (px, py, _pos) in point_list]]],
                    dtype=torch.float32,
                    device=device,
                )
                kw["input_labels"] = torch.tensor(
                    [[[1 if pos else 0 for (_px, _py, pos) in point_list]]],
                    dtype=torch.int64,
                    device=device,
                )
            if use_box is not None:
                bx0, by0, bx1, by1 = use_box
                kw["input_boxes"] = torch.tensor(
                    [[[bx0 * 1024.0, by0 * 1024.0, bx1 * 1024.0, by1 * 1024.0]]],
                    dtype=torch.float32,
                    device=device,
                )
            with torch.no_grad():
                o3 = model(**kw)
            sc3 = o3.iou_scores[0, 0].cpu().numpy().reshape(-1)
            pm3 = o3.pred_masks[0, 0].float().cpu().numpy()
            cands = [(float(sc3[i]), pm3[i]) for i in range(pm3.shape[0])]
            if len(point_list) >= 2 and use_box is None:
                kw1 = dict(kw, multimask_output=False)
                with torch.no_grad():
                    o1 = model(**kw1)
                sc1 = o1.iou_scores[0, 0].cpu().numpy().reshape(-1)
                pm1 = o1.pred_masks[0, 0].float().cpu().numpy()
                for i in range(pm1.shape[0]):
                    cands.append((float(sc1[i]), pm1[i]))
            return cands

        def _pick_single_best(cands: list[tuple[float, np.ndarray]], point_list: list[tuple[float, float, bool]], allow_whole: bool = True) -> tuple[float, np.ndarray, int]:
            scored = []
            for sc_val, mask_lg in cands:
                mh, mw = mask_lg.shape
                ok_cnt = 0
                for (px, py, pos) in point_list:
                    inside = bool(mask_lg[min(mh - 1, max(0, int(py * mh))), min(mw - 1, max(0, int(px * mw)))] > 0.0)
                    if inside == bool(pos):
                        ok_cnt += 1
                area = float((mask_lg > 0.0).mean())
                scored.append((ok_cnt, sc_val, area, mask_lg))
            # Always prioritize masks that satisfy the user's +/- pins!
            max_ok = max((s[0] for s in scored), default=0)
            pool = [s for s in scored if s[0] == max_ok]
            pool.sort(key=lambda s: (1 if 0.0005 < s[2] < 0.88 else 0, s[1]), reverse=True)
            best_ok, best_sc, best_area, best_lg = pool[0]
            # For single positive click, prefer whole-object granularity over tiny sub-part when confidence is strong
            if allow_whole and box is None and len(point_list) == 1 and point_list[0][2] and len(pool) >= 2:
                for ok_c, sc_c, area_c, lg_c in sorted(pool, key=lambda s: s[2]):
                    if area_c > best_area * 1.25 and area_c <= 0.52 and sc_c >= max(0.72, best_sc - 0.20):
                        best_ok, best_sc, best_area, best_lg = ok_c, sc_c, area_c, lg_c
            return best_sc, best_lg, best_ok

        joint_cands = _predict_candidates(pts, box)
        joint_sc, chosen_lg, joint_ok = _pick_single_best(joint_cands, pts, allow_whole=(len(pts) == 1))

        # Multi-positive-pin human rule: if the user dropped 2+ positive pins (e.g. hat + face + shirt,
        # or two separate objects) and the joint mask has low confidence (<0.74) or missed a pin,
        # union each positive pin's crisp SAM 2.1 mask (respecting all negative pins) so every + pin
        # genuinely GROWS the selection cleanly without speckles or dropped parts!
        pos_pts = [(px, py) for (px, py, pos) in pts if pos]
        neg_pts = [(px, py) for (px, py, pos) in pts if not pos]
        if box is None and len(pos_pts) >= 2 and (joint_ok < len(pts) or joint_sc < 0.74):
            part_masks: list[np.ndarray] = []
            for (px, py) in pos_pts:
                sub_pts = [(px, py, True)] + [(nx, ny, False) for (nx, ny) in neg_pts]
                p_cands = _predict_candidates(sub_pts, None)
                _psc, p_lg, _pok = _pick_single_best(p_cands, sub_pts, allow_whole=True)
                part_masks.append(p_lg)
            if part_masks:
                chosen_lg = np.maximum.reduce(part_masks)
                if neg_pts:
                    # Carve out any negative-pin region cleanly if a positive part spilled onto it
                    for (nx, ny) in neg_pts:
                        n_cands = _predict_candidates([(nx, ny, True)] + [(px, py, False) for (px, py) in pos_pts], None)
                        _nsc, n_lg, _nok = _pick_single_best(n_cands, [(nx, ny, True)], allow_whole=False)
                        if float((n_lg > 0.0).mean()) <= 0.45:
                            chosen_lg = np.where(n_lg > 0.0, np.minimum(chosen_lg, -2.0), chosen_lg)

        logits = torch.from_numpy(chosen_lg)[None, None]
        up = F.interpolate(logits.float(), size=(h, w), mode="bilinear", align_corners=False)[0, 0].numpy()
        alpha_u8 = ((up > 0.0).astype(np.uint8) * 255)

        # Fill small interior holes (badges, buttons, dark shadows) that do NOT contain a user negative pin
        import cv2  # noqa: PLC0415
        if len(pos_pts) >= 2:
            alpha_u8 = cv2.morphologyEx(alpha_u8, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (11, 11)))
        bin_fg = (alpha_u8 > 127).astype(np.uint8)
        n_holes, hole_labels, hole_stats, _ = cv2.connectedComponentsWithStats(1 - bin_fg, connectivity=8)
        if n_holes > 1:
            # Border components are true background; non-border components without negative pins are interior holes
            border_ids = set(np.unique(hole_labels[0, :]).tolist()) | set(np.unique(hole_labels[-1, :]).tolist()) | set(np.unique(hole_labels[:, 0]).tolist()) | set(np.unique(hole_labels[:, -1]).tolist())
            neg_ids: set[int] = set()
            for (nx, ny) in neg_pts:
                neg_ids.add(int(hole_labels[min(h - 1, max(0, int(ny * h))), min(w - 1, max(0, int(nx * w)))]))
            max_hole_area = int(h * w * 0.03)
            for hid in range(1, n_holes):
                if hid in border_ids or hid in neg_ids:
                    continue
                if int(hole_stats[hid, cv2.CC_STAT_AREA]) <= max_hole_area:
                    alpha_u8[hole_labels == hid] = 255

        alpha_u8 = _edge_aware_alpha(np.asarray(rgb, dtype=np.uint8), alpha_u8, feather_px=1.2)
        if device == "mps":
            try:
                torch.mps.empty_cache()
            except Exception:
                pass
        return _compose_result(
            rgb,
            alpha_u8,
            method=f"sam2_{device}",
            decontaminate=decontaminate,
            instances=1,
            refine_matte=False,
        )


def _edge_aware_alpha(rgb_u8: np.ndarray, binary_mask: np.ndarray, feather_px: float = 2.0) -> np.ndarray:
    """Refine a hard binary segmentation mask into a smooth anti-aliased alpha matte."""
    import cv2  # noqa: PLC0415

    m = (binary_mask > 0).astype(np.uint8) * 255
    k_close = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    k_open = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    m = cv2.morphologyEx(m, cv2.MORPH_CLOSE, k_close)
    m = cv2.morphologyEx(m, cv2.MORPH_OPEN, k_open)

    guide = cv2.cvtColor(rgb_u8, cv2.COLOR_RGB2GRAY).astype(np.float32) / 255.0
    src = m.astype(np.float32) / 255.0

    r = max(2, int(round(feather_px * 2.5)))
    ksize = (2 * r + 1, 2 * r + 1)
    eps = 1e-3
    mean_I = cv2.boxFilter(guide, cv2.CV_32F, ksize)
    mean_p = cv2.boxFilter(src, cv2.CV_32F, ksize)
    corr_I = cv2.boxFilter(guide * guide, cv2.CV_32F, ksize)
    corr_Ip = cv2.boxFilter(guide * src, cv2.CV_32F, ksize)
    var_I = np.maximum(0.0, corr_I - mean_I * mean_I)
    cov_Ip = corr_Ip - mean_I * mean_p
    a = cov_Ip / (var_I + eps)
    b = mean_p - a * mean_I
    mean_a = cv2.boxFilter(a, cv2.CV_32F, ksize)
    mean_b = cv2.boxFilter(b, cv2.CV_32F, ksize)
    refined = np.clip(mean_a * guide + mean_b, 0.0, 1.0)

    eroded = cv2.erode(m, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7))) > 127
    dilated = cv2.dilate(m, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7))) > 127
    band = dilated & ~eroded
    alpha = np.where(eroded, 1.0, np.where(band, refined, 0.0))
    return (np.clip(alpha, 0.0, 1.0) * 255.0).round().astype(np.uint8)


def _normalize_points(
    point: tuple[float, float] | None,
    points: Iterable[dict] | None,
) -> list[tuple[float, float, bool]]:
    out: list[tuple[float, float, bool]] = []
    if points:
        for p in points:
            if not isinstance(p, dict):
                continue
            try:
                px = max(0.01, min(0.99, float(p.get("x", 0.5))))
                py = max(0.01, min(0.99, float(p.get("y", 0.5))))
                pos = bool(p.get("positive", True))
                out.append((px, py, pos))
            except (TypeError, ValueError):
                continue
    if not out and point is not None:
        try:
            out.append((max(0.01, min(0.99, float(point[0]))), max(0.01, min(0.99, float(point[1]))), True))
        except (TypeError, ValueError):
            pass
    return out


def _grabcut_segment(
    img: Image.Image,
    *,
    mode: str = "subject",
    point: tuple[float, float] | None = None,
    points: Iterable[dict] | None = None,
    feather: float = 2.0,
    decontaminate: bool = True,
) -> SegmentResult:
    """Fallback OpenCV GrabCut + guided filter (used only if Vision/SAM2 unavailable)."""
    import cv2  # noqa: PLC0415

    rgb = np.asarray(img.convert("RGB"), dtype=np.uint8)
    orig_h, orig_w = rgb.shape[:2]
    max_side = 512
    scale = min(1.0, max_side / float(max(orig_w, orig_h)))
    sw = max(32, int(round(orig_w * scale)))
    sh = max(32, int(round(orig_h * scale)))
    small_rgb = cv2.resize(rgb, (sw, sh), interpolation=cv2.INTER_AREA)
    small_bgr = cv2.cvtColor(small_rgb, cv2.COLOR_RGB2BGR)

    gc_mask = np.full((sh, sw), cv2.GC_PR_BGD, dtype=np.uint8)
    bg_model = np.zeros((1, 65), np.float64)
    fg_model = np.zeros((1, 65), np.float64)

    pts = _normalize_points(point, points)
    used_multi = len(pts) > 1

    if mode == "point" and pts:
        bw = max(2, sw // 40)
        bh = max(2, sh // 40)
        gc_mask[:bh, :] = cv2.GC_PR_BGD
        gc_mask[-bh:, :] = cv2.GC_PR_BGD
        gc_mask[:, :bw] = cv2.GC_PR_BGD
        gc_mask[:, -bw:] = cv2.GC_PR_BGD
        r_fg = max(8, int(min(sw, sh) * 0.055))
        r_pr = max(22, int(min(sw, sh) * 0.14))
        r_bg = max(10, int(min(sw, sh) * 0.065))
        for px_n, py_n, pos in pts:
            cx = int(round(px_n * sw))
            cy = int(round(py_n * sh))
            if pos:
                cv2.circle(gc_mask, (cx, cy), r_pr, int(cv2.GC_PR_FGD), -1)
        for px_n, py_n, pos in pts:
            cx = int(round(px_n * sw))
            cy = int(round(py_n * sh))
            if pos:
                cv2.circle(gc_mask, (cx, cy), r_fg, int(cv2.GC_FGD), -1)
            else:
                cv2.circle(gc_mask, (cx, cy), r_bg, int(cv2.GC_BGD), -1)
        if not np.any((gc_mask == cv2.GC_FGD) | (gc_mask == cv2.GC_PR_FGD)):
            cv2.circle(gc_mask, (sw // 2, sh // 2), r_fg, int(cv2.GC_FGD), -1)
        cv2.grabCut(small_bgr, gc_mask, None, bg_model, fg_model, 5, cv2.GC_INIT_WITH_MASK)
    else:
        lab = cv2.cvtColor(small_rgb, cv2.COLOR_RGB2LAB).astype(np.float32)
        border = np.concatenate([lab[0, :], lab[-1, :], lab[:, 0], lab[:, -1]], axis=0)
        bg_med = np.median(border, axis=0)
        dist = np.linalg.norm(lab - bg_med[None, None, :], axis=2)
        dist_n = dist / (np.percentile(dist, 98) + 1e-5)

        rx = max(2, int(round(sw * 0.06)))
        ry = max(2, int(round(sh * 0.05)))
        rect = (rx, ry, max(8, sw - 2 * rx), max(8, sh - 2 * ry))
        cv2.grabCut(small_bgr, gc_mask, rect, bg_model, fg_model, 4, cv2.GC_INIT_WITH_RECT)

        gc_mask[dist_n > 0.72] = np.where(
            gc_mask[dist_n > 0.72] == cv2.GC_BGD,
            cv2.GC_BGD,
            cv2.GC_PR_FGD,
        )
        cv2.grabCut(small_bgr, gc_mask, None, bg_model, fg_model, 2, cv2.GC_INIT_WITH_MASK)

    bin_small = np.where((gc_mask == cv2.GC_FGD) | (gc_mask == cv2.GC_PR_FGD), 255, 0).astype(np.uint8)
    if bin_small.mean() < 3.0 or bin_small.mean() > 252.0:
        bin_small = np.zeros((sh, sw), dtype=np.uint8)
        cv2.ellipse(bin_small, (sw // 2, sh // 2), (int(sw * 0.34), int(sh * 0.42)), 0, 0, 360, 255, -1)

    if mode == "background":
        bin_small = 255 - bin_small

    bin_full = cv2.resize(bin_small, (orig_w, orig_h), interpolation=cv2.INTER_LINEAR)
    alpha_u8 = _edge_aware_alpha(rgb, bin_full > 127, feather_px=feather)
    return _compose_result(
        img,
        alpha_u8,
        method="grabcut_multipoint" if used_multi else "grabcut_guided",
        decontaminate=decontaminate,
        hint="install_sam2" if mode == "point" else "",
    )


def segment_image(
    img: Image.Image,
    *,
    mode: str = "subject",
    point: tuple[float, float] | None = None,
    points: Iterable[dict] | None = None,
    feather: float | None = None,
    feather_px: float = 2.0,
    decontaminate: bool = True,
) -> SegmentResult:
    """Segment subject, background, or multi-point region locally on Apple Silicon."""
    fpx = float(feather if feather is not None else feather_px)
    pts = _normalize_points(point, points)

    # 1. Interactive multi-point or point click -> SAM 2.1 (Apache-2.0) first!
    if mode == "point" and pts:
        sam_res = _run_sam2(img, pts, decontaminate=decontaminate)
        if sam_res is not None:
            return sam_res
        # If single positive click (or first positive click), try Apple Vision exact instance!
        pos_pts = [(x, y) for (x, y, pos) in pts if pos]
        if len(pts) == 1 and pos_pts:
            vis_pt = _run_apple_vision(img, mode="point", point=pos_pts[0], decontaminate=decontaminate)
            if vis_pt is not None:
                return vis_pt

    # 2. Subject / Background -> Apple Vision Neural Engine (0.24s, 0 MB, studio matting)!
    if mode in ("subject", "background"):
        vis_res = _run_apple_vision(img, mode=mode, decontaminate=decontaminate)
        if vis_res is not None:
            return vis_res

    # 3. Fallback (non-macOS or background click without SAM 2.1 installed yet)
    try:
        return _grabcut_segment(
            img,
            mode=mode,
            point=point,
            points=pts and [{"x": x, "y": y, "positive": p} for x, y, p in pts],
            feather=fpx,
            decontaminate=decontaminate,
        )
    except Exception:
        rgb = img.convert("RGB")
        w, h = rgb.size
        yy, xx = np.ogrid[:h, :w]
        ell = (((xx - w / 2.0) / max(1.0, w * 0.36)) ** 2 + ((yy - h / 2.0) / max(1.0, h * 0.44)) ** 2) <= 1.0
        if mode == "background":
            ell = ~ell
        m = Image.fromarray((ell.astype(np.uint8) * 255), mode="L").filter(ImageFilter.GaussianBlur(radius=3))
        rgba = rgb.copy()
        rgba.putalpha(m)
        cov = float((np.asarray(m) > 127).mean() * 100.0)
        return SegmentResult(mask=m, cutout_rgba=rgba, method="pil_fallback", coverage_pct=round(cov, 2))


def split_into_layers(img: Image.Image, *, decontaminate: bool = True) -> tuple[list[SplitLayerItem], str]:
    """1-click Layer Split: separates every foreground instance + neural LaMa background.

    Uses Apple Vision Neural Engine (`split` mode) for pixel-exact subject RGBA
    separation plus LaMa (Apache-2.0 on Apple MPS) to genuinely render the occluded
    background scene so any subject can be dragged, scaled, or replaced freely.
    """
    from scripts import image_inpaint as _iinpaint  # noqa: PLC0415

    rgb_img = img.convert("RGB")
    w, h = rgb_img.size
    rgb_u8 = np.asarray(rgb_img, dtype=np.uint8)

    vbin = _vision_bin_path()
    layers: list[SplitLayerItem] = []
    bg_method = "opencv_telea"

    if vbin:
        with tempfile.TemporaryDirectory(prefix="phos-split-") as td:
            tdp = Path(td)
            in_p = tdp / "in.png"
            out_dir = tdp / "out"
            rgb_img.save(in_p, format="PNG")
            r = subprocess.run([str(vbin), "split", str(in_p), str(out_dir)], capture_output=True, text=True, timeout=35, check=False)
            if r.returncode == 0:
                meta = {}
                try:
                    meta = json.loads((r.stdout or "").strip().splitlines()[-1])
                except Exception:
                    pass
                inst_ids = meta.get("instance_ids") or []
                all_m_path = out_dir / "all_mask.png"
                if all_m_path.is_file():
                    all_m = np.asarray(Image.open(all_m_path).convert("L"), dtype=np.uint8)
                    bg_res = _iinpaint.inpaint_background(rgb_img, all_m, dilate_px=33, max_side=1024)
                    bg_method = bg_res.method
                    layers.append(SplitLayerItem(
                        name="Background",
                        kind="background",
                        image=bg_res.image,
                        x=0.0, y=0.0, w=1.0, h=1.0,
                        rgba=False,
                    ))
                for idx, iid in enumerate(inst_ids, start=1):
                    mp = out_dir / f"inst_{iid}_mask.png"
                    if not mp.is_file():
                        continue
                    alpha_u8 = np.asarray(Image.open(mp).convert("L"), dtype=np.uint8)
                    ys, xs = np.where(alpha_u8 > 16)
                    if len(xs) < 25:
                        continue
                    pad = 6
                    x0 = max(0, int(xs.min()) - pad)
                    y0 = max(0, int(ys.min()) - pad)
                    x1 = min(w, int(xs.max()) + pad + 1)
                    y1 = min(h, int(ys.max()) + pad + 1)
                    crop_rgb = rgb_u8[y0:y1, x0:x1]
                    crop_a = alpha_u8[y0:y1, x0:x1]
                    crop_rgb, crop_a = _refine_matte_and_decontaminate(crop_rgb, crop_a, decontaminate=decontaminate)
                    crop_rgba = Image.fromarray(np.dstack([crop_rgb, crop_a]), mode="RGBA")
                    layers.append(SplitLayerItem(
                        name=f"Subject {idx}",
                        kind="instance",
                        image=crop_rgba,
                        x=round(x0 / w, 4),
                        y=round(y0 / h, 4),
                        w=round((x1 - x0) / w, 4),
                        h=round((y1 - y0) / h, 4),
                        rgba=True,
                    ))
                if len(layers) >= 2:
                    return layers, f"apple_vision+{bg_method}"

    # Fallback: single subject split via segment_image + neural LaMa background fill
    res = segment_image(rgb_img, mode="subject", decontaminate=decontaminate)
    alpha_u8 = np.asarray(res.mask, dtype=np.uint8)
    bg_res = _iinpaint.inpaint_background(rgb_img, alpha_u8, dilate_px=33, max_side=1024)
    layers = [
        SplitLayerItem(name="Background", kind="background", image=bg_res.image, x=0.0, y=0.0, w=1.0, h=1.0, rgba=False),
        SplitLayerItem(name="Subject 1", kind="instance", image=res.cutout_rgba, x=0.0, y=0.0, w=1.0, h=1.0, rgba=True),
    ]
    return layers, f"{res.method}+{bg_res.method}"


def _snap_brush_mask_to_object(
    rgb_img: Image.Image,
    raw_alpha: np.ndarray,
    *,
    decontaminate: bool = True,
) -> tuple[np.ndarray, np.ndarray, str] | None:
    """Snap a rough user brush scribble onto exact object edges using SAM 2.1 (box + core points).

    Returns `(clean_rgb, refined_alpha, method)` on a strong match, or None to fall back
    to the caller's exact mask.
    """
    import cv2  # noqa: PLC0415

    h, w = raw_alpha.shape[:2]
    fg_bin = (raw_alpha > 127).astype(np.uint8)
    ys, xs = np.where(fg_bin > 0)
    if len(xs) < 64:
        return None
    x0, x1 = int(xs.min()), int(xs.max())
    y0, y1 = int(ys.min()), int(ys.max())
    bw, bh = max(1, x1 - x0), max(1, y1 - y0)

    # Box padded slightly around the brush stroke (SAM 2.1 excels with a tight object box)
    pad_x = max(6, int(round(bw * 0.05)))
    pad_y = max(6, int(round(bh * 0.05)))
    bx0 = max(0.0, (x0 - pad_x) / float(w))
    by0 = max(0.0, (y0 - pad_y) / float(h))
    bx1 = min(1.0, (x1 + pad_x) / float(w))
    by1 = min(1.0, (y1 + pad_y) / float(h))

    # Pick 3-4 well-spaced interior foreground points along the distance-transform skeleton
    # (deepest inside the brush stroke -> guaranteed on the object, never on the wall/table)
    dist = cv2.distanceTransform(fg_bin, cv2.DIST_L2, 5)
    pts: list[tuple[float, float, bool]] = []
    min_sep = max(16.0, min(bw, bh) * 0.22)
    dist_work = dist.copy()
    for _ in range(4):
        idx = int(np.argmax(dist_work))
        py, px = divmod(idx, w)
        val = float(dist_work[py, px])
        if val < 4.0:
            break
        pts.append((px / float(w), py / float(h), True))
        cv2.circle(dist_work, (px, py), int(round(min_sep)), 0.0, -1)

    if not pts:
        pts.append((float(xs.mean()) / float(w), float(ys.mean()) / float(h), True))

    # Add 4-6 negative points just outside the dilated brush stroke so background stays excluded
    dil = cv2.dilate(fg_bin, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (29, 29)))
    neg_ring_candidates = [
        (max(2, x0 - 14), max(2, y0 - 14)),
        (min(w - 3, x1 + 14), max(2, y0 - 14)),
        (max(2, x0 - 14), min(h - 3, y1 + 14)),
        (min(w - 3, x1 + 14), min(h - 3, y1 + 14)),
        (max(2, x0 - 14), (y0 + y1) // 2),
        (min(w - 3, x1 + 14), (y0 + y1) // 2),
    ]
    for nx_p, ny_p in neg_ring_candidates:
        if dil[ny_p, nx_p] == 0:
            pts.append((nx_p / float(w), ny_p / float(h), False))

    sam_res = _run_sam2(rgb_img, pts, box=(bx0, by0, bx1, by1), decontaminate=decontaminate)
    if sam_res is None:
        return None

    sam_a = np.asarray(sam_res.mask.convert("L"), dtype=np.uint8)
    sam_bin = sam_a > 127
    brush_bin = fg_bin > 0
    inter = int((sam_bin & brush_bin).sum())
    union = int((sam_bin | brush_bin).sum())
    sam_area = int(sam_bin.sum())
    brush_area = int(brush_bin.sum())
    if sam_area < 64 or union == 0:
        return None
    iou = inter / float(union)
    overlap_of_sam = inter / float(max(1, sam_area))
    if iou < 0.22 or overlap_of_sam < 0.45 or sam_area > brush_area * 2.4:
        return None
    rgba_arr = np.asarray(sam_res.cutout_rgba.convert("RGBA"), dtype=np.uint8)
    return rgba_arr[:, :, :3], rgba_arr[:, :, 3], f"snap_{sam_res.method}"


def extract_masked_layer(
    img: Image.Image,
    mask: Image.Image,
    *,
    name: str = "Extracted Object",
    decontaminate: bool = True,
    snap_to_object: bool = True,
) -> tuple[SplitLayerItem, SplitLayerItem, str]:
    """Pop ANY selected/masked object (duck, lamp, lighthouse, hat, cup) into its own
    draggable RGBA layer, and cleanly render the background behind it using LaMa MPS.

    When `snap_to_object=True` (default for rough brush masks), uses SAM 2.1 (box + core
    interior points + exterior negatives) to snap a quick rough brush stroke pixel-exact
    onto the object's real silhouette before extracting and inpainting.

    Returns `(background_layer, object_layer, method)`.
    """
    from scripts import image_inpaint as _iinpaint  # noqa: PLC0415

    rgb_img = img.convert("RGB")
    w, h = rgb_img.size
    rgb_u8 = np.asarray(rgb_img, dtype=np.uint8)
    m_im = mask.convert("L")
    if m_im.size != (w, h):
        m_im = m_im.resize((w, h), Image.Resampling.BILINEAR)
    alpha_u8 = np.asarray(m_im, dtype=np.uint8)

    ys, xs = np.where(alpha_u8 > 20)
    if len(xs) < 16:
        raise ValueError("Selected mask is empty — click or brush an object first.")

    snap_tag = "extract"
    clean_full_rgb = rgb_u8
    if snap_to_object:
        try:
            snapped = _snap_brush_mask_to_object(rgb_img, alpha_u8, decontaminate=decontaminate)
            if snapped is not None:
                clean_full_rgb, alpha_u8, snap_tag = snapped
                ys, xs = np.where(alpha_u8 > 20)
        except Exception:
            pass

    if len(xs) < 16:
        raise ValueError("Selected mask is empty — click or brush an object first.")

    pad = 6
    x0 = max(0, int(xs.min()) - pad)
    y0 = max(0, int(ys.min()) - pad)
    x1 = min(w, int(xs.max()) + pad + 1)
    y1 = min(h, int(ys.max()) + pad + 1)

    crop_rgb = clean_full_rgb[y0:y1, x0:x1]
    crop_a = alpha_u8[y0:y1, x0:x1]
    if snap_tag == "extract" and decontaminate:
        crop_rgb, crop_a = _refine_matte_and_decontaminate(crop_rgb, crop_a, decontaminate=True)
    obj_rgba = Image.fromarray(np.dstack([crop_rgb, crop_a]), mode="RGBA")

    bg_res = _iinpaint.inpaint_background(rgb_img, alpha_u8, dilate_px=25, max_side=1024)
    bg_item = SplitLayerItem(
        name="Background",
        kind="background",
        image=bg_res.image,
        x=0.0, y=0.0, w=1.0, h=1.0,
        rgba=False,
    )
    obj_item = SplitLayerItem(
        name=name,
        kind="instance",
        image=obj_rgba,
        x=round(x0 / w, 4),
        y=round(y0 / h, 4),
        w=round((x1 - x0) / w, 4),
        h=round((y1 - y0) / h, 4),
        rgba=True,
    )
    return bg_item, obj_item, f"{snap_tag}+{bg_res.method}"


def extract_pin_edit_layers(
    orig_img: Image.Image,
    edited_img: Image.Image,
    pins: list[dict],
    *,
    decontaminate: bool = True,
    max_coverage_pct: float = 58.0,
) -> tuple[list[SplitLayerItem], str]:
    """Lift localized Pin Edit additions/edits out of `edited_img` as movable,
    halo-free transparent RGBA layers so they float cleanly over the untouched
    original photo `orig_img`.

    Uses SAM 2.1 MPS (when installed, else Apple Vision / GrabCut fallback)
    seeded at each pin's local perceptual-delta peak against `orig_img`, with
    far-field negative anchors so untouched subjects & background stay excluded.
    Returns `(layers, method)`.
    """
    if not pins:
        return [], "none"

    ed_rgb = edited_img.convert("RGB")
    w, h = ed_rgb.size
    orig_rgb = orig_img.convert("RGB")
    if orig_rgb.size != (w, h):
        orig_rgb = orig_rgb.resize((w, h), Image.Resampling.LANCZOS)

    # Compute combined perceptual Lab color delta + structural gradient delta so dark
    # added objects against dark backgrounds (e.g. a brown roast chicken in front of
    # a dark brown wood wall) still produce a strong, complete full-object delta map!
    ed_u8 = np.asarray(ed_rgb, dtype=np.uint8)
    or_u8 = np.asarray(orig_rgb, dtype=np.uint8)
    try:
        import cv2 as _cv2  # noqa: PLC0415
        orig_lab = _cv2.cvtColor(or_u8, _cv2.COLOR_RGB2LAB).astype(np.float32)
        edit_lab = _cv2.cvtColor(ed_u8, _cv2.COLOR_RGB2LAB).astype(np.float32)
        de_col = np.linalg.norm(edit_lab - orig_lab, axis=2)
        g_a = _cv2.cvtColor(or_u8, _cv2.COLOR_RGB2GRAY).astype(np.float32) / 255.0
        g_b = _cv2.cvtColor(ed_u8, _cv2.COLOR_RGB2GRAY).astype(np.float32) / 255.0
        gx_d = _cv2.Sobel(g_b - g_a, _cv2.CV_32F, 1, 0, ksize=3)
        gy_d = _cv2.Sobel(g_b - g_a, _cv2.CV_32F, 0, 1, ksize=3)
        de_edge = np.sqrt(gx_d * gx_d + gy_d * gy_d) * 65.0
        de_sm = _cv2.GaussianBlur(np.maximum(de_col, de_edge), (15, 15), 0)
    except Exception:
        de_sm = np.linalg.norm(ed_u8.astype(np.float32) - or_u8.astype(np.float32), axis=2)

    norm_pins: list[tuple[float, float, str]] = []
    for p in pins:
        if not isinstance(p, dict):
            continue
        try:
            rx = float(p.get("x", 0.5))
            ry = float(p.get("y", 0.5))
        except (TypeError, ValueError):
            continue
        nx = rx / 100.0 if rx > 1.0 else rx
        ny = ry / 100.0 if ry > 1.0 else ry
        nx = max(0.01, min(0.99, nx))
        ny = max(0.01, min(0.99, ny))
        norm_pins.append((nx, ny, str(p.get("text") or p.get("ref_name") or "").strip()))

    if not norm_pins:
        return [], "none"

    items: list[SplitLayerItem] = []
    used_method = "none"
    neg_candidates = [
        (0.04, 0.04), (0.96, 0.04), (0.04, 0.96), (0.96, 0.96),
        (0.50, 0.04), (0.50, 0.96), (0.04, 0.50), (0.96, 0.50),
    ]

    for idx, (nx, ny, text) in enumerate(norm_pins, start=1):
        # Find where the model ACTUALLY added/edited the object using perceptual delta `de_sm`.
        # Diffusion models often place an object onto the nearest natural surface (e.g. a
        # tabletop 15-25% beside the pin). Within a tight ROI crop, search the whole crop;
        # on full-frame edits, search within a generous 32% radius of the pin.
        px_c = int(round(nx * (w - 1)))
        py_c = int(round(ny * (h - 1)))
        search_frac = 0.55 if max_coverage_pct > 65.0 else 0.32
        rad = max(32, int(round(max(w, h) * search_frac)))
        y_lo, y_hi = max(0, py_c - rad), min(h, py_c + rad + 1)
        x_lo, x_hi = max(0, px_c - rad), min(w, px_c + rad + 1)
        patch = de_sm[y_lo:y_hi, x_lo:x_hi]

        # Build a clean delta-guided foreground blob around the strongest genuine change
        # near the pin so SAM 2.1 gets a tight object box + interior core points (never untouched wall!)
        snapped_x, snapped_y = nx, ny
        delta_box: tuple[float, float, float, float] | None = None
        delta_pts: list[tuple[float, float, bool]] = []
        if patch.size > 0 and float(patch.max()) > 20.0:
            peak_val = float(patch.max())
            dy_p, dx_p = np.unravel_index(int(np.argmax(patch)), patch.shape)
            snapped_x = (x_lo + int(dx_p)) / max(1.0, float(w))
            snapped_y = (y_lo + int(dy_p)) / max(1.0, float(h))
            try:
                import cv2 as _cv2  # noqa: PLC0415
                thr = max(10.0, peak_val * 0.16)
                blob_full = np.zeros((h, w), dtype=np.uint8)
                blob_full[y_lo:y_hi, x_lo:x_hi] = (patch >= thr).astype(np.uint8)
                # Bridge low-contrast internal patches (e.g. brown chicken over brown wood)
                blob_full = _cv2.morphologyEx(
                    blob_full,
                    _cv2.MORPH_CLOSE,
                    _cv2.getStructuringElement(_cv2.MORPH_ELLIPSE, (27, 27)),
                )
                # Keep the connected component containing the peak change
                num_cc, labels = _cv2.connectedComponents(blob_full)
                peak_lbl = int(labels[y_lo + int(dy_p), x_lo + int(dx_p)])
                if num_cc > 1 and peak_lbl > 0:
                    comp = (labels == peak_lbl).astype(np.uint8)
                    cys, cxs = np.where(comp > 0)
                    if len(cxs) >= 64:
                        cx0, cx1 = int(cxs.min()), int(cxs.max())
                        cy0, cy1 = int(cys.min()), int(cys.max())
                        bw_c, bh_c = max(1, cx1 - cx0), max(1, cy1 - cy0)
                        px_pad = max(16, int(round(bw_c * 0.16)))
                        py_pad = max(16, int(round(bh_c * 0.16)))
                        delta_box = (
                            max(0.0, (cx0 - px_pad) / float(w)),
                            max(0.0, (cy0 - py_pad) / float(h)),
                            min(1.0, (cx1 + px_pad) / float(w)),
                            min(1.0, (cy1 + py_pad) / float(h)),
                        )
                        dist_c = _cv2.distanceTransform(comp, _cv2.DIST_L2, 5)
                        dist_w = dist_c.copy()
                        min_sep = max(14.0, min(bw_c, bh_c) * 0.25)
                        for _ in range(3):
                            d_idx = int(np.argmax(dist_w))
                            dpy, dpx = divmod(d_idx, w)
                            if float(dist_w[dpy, dpx]) < 3.0:
                                break
                            delta_pts.append((dpx / float(w), dpy / float(h), True))
                            _cv2.circle(dist_w, (dpx, dpy), int(round(min_sep)), 0.0, -1)
                        # Place negative anchors strictly on UNCHANGED pixels outside the delta box
                        for ax, ay in neg_candidates:
                            ix = max(0, min(w - 1, int(round(ax * (w - 1)))))
                            iy = max(0, min(h - 1, int(round(ay * (h - 1)))))
                            if comp[iy, ix] == 0 and float(de_sm[iy, ix]) < 16.0:
                                delta_pts.append((ax, ay, False))
            except Exception:
                delta_box = None
                delta_pts = []

        res = None
        if delta_box is not None and delta_pts:
            res = _run_sam2(ed_rgb, delta_pts, box=delta_box, decontaminate=decontaminate)
        if res is None:
            pts: list[dict] = [{"x": snapped_x, "y": snapped_y, "positive": True}]
            neg_added = 0
            for ax, ay in neg_candidates:
                ix = max(0, min(w - 1, int(round(ax * (w - 1)))))
                iy = max(0, min(h - 1, int(round(ay * (h - 1)))))
                if float(de_sm[iy, ix]) < 18.0 and ((ax - snapped_x) ** 2 + (ay - snapped_y) ** 2) > 0.08:
                    pts.append({"x": ax, "y": ay, "positive": False})
                    neg_added += 1
                    if neg_added >= 4:
                        break
            res = segment_image(ed_rgb, mode="point", points=pts, feather=1.5, decontaminate=decontaminate)
        used_method = res.method

        # Verify the lifted mask actually covers the changed region (never untouched wall!)
        rm_bin = np.asarray(res.mask.convert("L"), dtype=np.uint8) > 127
        mean_change = float(de_sm[rm_bin].mean()) if rm_bin.any() else 0.0

        # Fallback for tight ROI crops: if point segmentation missed or grabbed untouched wall,
        # try Apple Vision foreground subject detection on the edited crop (requires genuine delta vs orig).
        if res.coverage_pct < 0.15 or res.coverage_pct > max_coverage_pct or mean_change < 14.0:
            if max_coverage_pct > 65.0:
                vis_fb = _run_apple_vision(ed_rgb, mode="subject", decontaminate=decontaminate)
                if vis_fb is not None and 1.0 <= vis_fb.coverage_pct <= max_coverage_pct:
                    vm = np.asarray(vis_fb.mask.convert("L"), dtype=np.uint8) > 127
                    if vm.any() and float(de_sm[vm].mean()) > 16.0:
                        res = vis_fb
                        used_method = f"{vis_fb.method}_roi_fb"
                        rm_bin = vm
                        mean_change = float(de_sm[rm_bin].mean())
        if res.coverage_pct < 0.15 or res.coverage_pct > max_coverage_pct or mean_change < 12.0:
            continue

        # Pin-to-Layer objects are discrete solid additions — keep only the main object
        # component (dropping stray nearby glasses/specks) and keep SAM 2.1's interior 100% solid.
        cut = res.cutout_rgba.convert("RGBA")
        cut_arr = np.asarray(cut, dtype=np.uint8).copy()
        alpha = cut_arr[:, :, 3]
        try:
            import cv2 as _cv2  # noqa: PLC0415
            bin_m = (alpha > 96).astype(np.uint8)
            # Keep only the connected component containing the peak change (or largest component)
            dil_conn = _cv2.dilate(bin_m, _cv2.getStructuringElement(_cv2.MORPH_ELLIPSE, (7, 7)))
            n_cc, cc_lbl, cc_stats, _ = _cv2.connectedComponentsWithStats(dil_conn)
            if n_cc > 2:
                best_cc = 1 + int(np.argmax(cc_stats[1:, _cv2.CC_STAT_AREA]))
                px_s = max(0, min(w - 1, int(round(snapped_x * (w - 1)))))
                py_s = max(0, min(h - 1, int(round(snapped_y * (h - 1)))))
                if cc_lbl[py_s, px_s] > 0 and cc_stats[cc_lbl[py_s, px_s], _cv2.CC_STAT_AREA] >= cc_stats[best_cc, _cv2.CC_STAT_AREA] * 0.25:
                    best_cc = int(cc_lbl[py_s, px_s])
                keep_cc = (cc_lbl == best_cc)
                alpha[~keep_cc] = 0
                bin_m = (alpha > 127).astype(np.uint8)
            contours, _ = _cv2.findContours(bin_m, _cv2.RETR_EXTERNAL, _cv2.CHAIN_APPROX_SIMPLE)
            if contours:
                filled = np.zeros_like(bin_m)
                _cv2.drawContours(filled, contours, -1, 1, thickness=-1)
                holes = (filled > 0) & (alpha < 245)
                inner_solid = _cv2.erode(filled, _cv2.getStructuringElement(_cv2.MORPH_ELLIPSE, (5, 5))) > 0
                fill_mask = holes & inner_solid
                if fill_mask.any():
                    alpha[fill_mask] = 255
                    cut_arr[fill_mask, :3] = ed_u8[fill_mask]
            cut_arr[:, :, 3] = alpha
            cut = Image.fromarray(cut_arr, mode="RGBA")
        except Exception:
            pass
        ys, xs = np.where(alpha > 12)
        if len(xs) < 16:
            continue
        pad = 5
        x0 = max(0, int(xs.min()) - pad)
        y0 = max(0, int(ys.min()) - pad)
        x1 = min(w, int(xs.max()) + pad + 1)
        y1 = min(h, int(ys.max()) + pad + 1)
        crop = cut.crop((x0, y0, x1, y1))

        short_txt = text[:26].rstrip(" .,;") + ("…" if len(text) > 26 else "")
        layer_name = f"Pin · {short_txt}" if short_txt else f"Pin Layer {idx}"
        items.append(SplitLayerItem(
            name=layer_name,
            kind="instance",
            image=crop,
            x=round(x0 / w, 4),
            y=round(y0 / h, 4),
            w=round((x1 - x0) / w, 4),
            h=round((y1 - y0) / h, 4),
            rgba=True,
        ))

    return items, f"pin_layer+{used_method}"
