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

import hashlib
import json
import os
import platform
import shutil
import subprocess
import sys
import tempfile
import threading
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable

import numpy as np
from PIL import Image, ImageFilter

from scripts.image_weights import ONE_AT_A_TIME as _SAM2_LOCK, SAM, SAM_REPO as SAM2_REPO_ID, ensure_sam, tools_dir as _tools_dir

_VISION_LOCK = threading.Lock()
_VISION_BIN_CACHE: Path | None = None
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
    person: bool = False
    face: float = 0.0                 # how high the face is that they show, as a share of the photo
    home: Image.Image | None = None   # the untouched photo right around them, see _homes()
    home_at: tuple[float, float, float, float] | None = None
    hole: Image.Image | None = None   # on the background: what was painted anew
    gloss: float = 0.0                # on the background: how much of a mirror the floor is, read off somebody's mirror image


def sam2_dir() -> Path:
    return SAM.path().parent


def _starts(tool: Path) -> bool:
    """The program runs on this Mac: with nothing to do it says how it is used and ends with 2."""
    try:
        return subprocess.run([str(tool)], capture_output=True, timeout=20, check=False).returncode == 2
    except (OSError, subprocess.SubprocessError):
        return False


def _vision_bin_path() -> Path | None:
    """The cut-out program. It comes finished with the Studio (scripts/bin, made by scripts/build_vision_seg.sh), since
    a Mac without Apple's developer tools cannot build one. Only another source than the one it was made from is built here."""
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
        try:
            source = hashlib.sha256(src.read_bytes()).hexdigest()
            out_bin = cache_root / f"phos_vision_seg_{source[:12]}"
            if not out_bin.is_file():
                tmp_bin, shipped = cache_root / f".phos_vision_seg.{os.getpid()}", src.parent / "bin" / "vision_seg"
                try:
                    ours = json.loads((shipped.parent / "vision_seg.json").read_text(encoding="utf-8")).get("source_sha256") == source
                except (OSError, ValueError):
                    ours = False
                if ours and shipped.is_file():
                    shutil.copyfile(shipped, tmp_bin)            # the contents alone, no mark of a download
                    tmp_bin.chmod(0o755)
                    ours = _starts(tmp_bin)
                if not ours:
                    # Asked first, because calling the compiler where there is none opens an installer window.
                    if subprocess.run(["xcode-select", "-p"], capture_output=True, timeout=10, check=False).returncode != 0:
                        tmp_bin.unlink(missing_ok=True)
                        return None
                    r = subprocess.run(["swiftc", "-O", str(src), "-o", str(tmp_bin)], capture_output=True, text=True, timeout=90, check=False)
                    if r.returncode != 0 or not _starts(tmp_bin):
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


def _refine_matte_and_decontaminate(
    rgb_u8: np.ndarray,
    alpha_u8: np.ndarray,
    *,
    decontaminate: bool = True,
    pockets: bool = True,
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
    deep_hair_band = rim_deep & is_hairy & bright_bg_behind_dark_hair & ((a0 < 0.95) | pixel_looks_like_bright_bg) & pockets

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


def _to_the_edge(mask: np.ndarray) -> np.ndarray:
    """The Mac's outline of whoever stands out fades over the last pixels before the photo's edge (151, 213, 243, 253 of 255), as
    if there was nothing beyond it. Whoever the edge cuts goes on there. The fade is the same all along a side, so it is read off
    the mask itself and taken out. With it, a woman cut at the hips passed for somebody who ends there, and turned without legs."""
    out = np.array(mask, dtype=np.float32)
    for side in (out, out[::-1], out.T, out.T[::-1]):                           # each edge of the photo as the first rows
        reach = min(max(10, round(len(side) * 0.012)), len(side) // 4)
        solid = side[reach] > 250
        if solid.sum() < 8:
            continue
        left = np.median(side[:reach, solid], axis=1) / np.median(side[reach][solid])
        if left[0] > 0.4:                                                       # less is no fade: they end before the edge
            side[:reach] = np.where(left < 0.99, np.minimum(255.0, side[:reach].T / np.maximum(left, 0.4)), side[:reach].T).T
    return np.round(out).astype(np.uint8)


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
        alpha = _to_the_edge(np.asarray(Image.open(m_p).convert("L"), dtype=np.uint8))
        if mode == "background":
            alpha = 255 - alpha
        res = _compose_result(
            img,
            alpha,
            method="apple_vision",
            decontaminate=decontaminate,
            instances=int(meta.get("instances") or meta.get("total_instances") or 1),
        )
        return res if mode == "background" or not decontaminate else _with_hair(img, res, in_p)


def _with_hair(img: Image.Image, res: SegmentResult, photo: Path) -> SegmentResult:
    """The same cut-out, the hair solved strand by strand when a face is in the photo."""
    try:
        from scripts import hair_matte  # noqa: PLC0415
        faces = [f["box"] for f in detect_faces(photo)]
        if not faces:
            return res
        rgb, alpha = hair_matte.refine(
            np.asarray(img.convert("RGB"), dtype=np.uint8), np.asarray(res.mask, dtype=np.uint8), faces,
            np.asarray(res.cutout_rgba, dtype=np.uint8)[..., :3])
    except Exception:  # noqa: BLE001 - the plain cut-out is always good enough to go on with
        return res
    res.mask = Image.fromarray(alpha, mode="L")
    res.cutout_rgba = Image.fromarray(np.dstack([rgb, alpha]), mode="RGBA")
    return res


def _homes(photo: np.ndarray, layers: list, outlines: list, hole: np.ndarray | None) -> None:
    """The photo right around everybody, wherever the background was painted anew.

    Laid under a cut-out for as long as it stands where it was cut: a photo that was
    only taken apart still is that photo, down to the last hair and the cup next to
    the hand. Each spot belongs to the nearest person."""
    import cv2  # noqa: PLC0415
    if hole is None or not layers:
        return
    H, W = hole.shape
    off = np.stack([cv2.distanceTransform((o < 128).astype(np.uint8), cv2.DIST_L2, 5) for o in outlines])
    owner = off.argmin(0)
    for i, item in enumerate(layers):
        alpha = np.where(owner == i, hole, 0.0)
        # Deep inside, the cut-out covers it anyway.
        cut = np.zeros((H, W), np.uint8)
        own = np.asarray(item.image)[..., 3]
        left, top = round(item.x * W), round(item.y * H)
        cut[top:top + own.shape[0], left:left + own.shape[1]] = own[:H - top, :W - left]
        alpha[cv2.erode((cut > 253).astype(np.uint8), np.ones((9, 9), np.uint8), borderValue=1) > 0] = 0
        ys, xs = np.where(alpha > 0.004)
        if not len(xs):
            continue
        x0, y0, x1, y1 = int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1
        a = (np.clip(alpha[y0:y1, x0:x1], 0, 1) * 255).round().astype(np.uint8)
        item.home = Image.fromarray(np.dstack([photo[y0:y1, x0:x1] * (a > 0)[..., None], a]).astype(np.uint8), mode="RGBA")
        item.home_at = (x0 / W, y0 / H, (x1 - x0) / W, (y1 - y0) / H)


#: The background is painted anew this far around an outline, in pixels across. A cup next
#: to a hand has to stay a cup, so it is narrow: hair has its own, wider reach.
BESIDE_PX = 15


def _on(outline: np.ndarray, face: tuple) -> bool:
    """Does this face belong to whoever has this outline?"""
    H, W = outline.shape
    return bool(outline[min(H - 1, max(0, int((face[1] + face[3] / 2) * H))), min(W - 1, max(0, int((face[0] + face[2] / 2) * W)))] > 127)


def _strand_by_strand(photo: np.ndarray, alpha: np.ndarray, colour: np.ndarray, faces: list, outline: np.ndarray):
    """The hair of the one this outline belongs to. Returns colours and opacity."""
    own = [b for b in faces if _on(outline, b)]
    if own:
        try:
            from scripts import hair_matte  # noqa: PLC0415
            return hair_matte.refine(photo, alpha, own, colour)
        except Exception:  # noqa: BLE001 - the plain cut-out is always good enough to go on with
            pass
    return colour, alpha


def _worn(photo: np.ndarray, outline: np.ndarray, faces: list) -> np.ndarray:
    """The outline with what sits on the head: Vision leaves a crown, a wreath or a tall hat to the background.
    Three places right above the hair are looked at. A thing that is worn is the same thing from all three, a
    window or a flag behind the head is not. Ten test photos: the one crown, and nothing else."""
    import cv2  # noqa: PLC0415
    H, W = outline.shape
    solid = outline > 127
    for box in faces:
        fx, fy, fw, fh = box[0] * W, box[1] * H, box[2] * W, box[3] * H
        if fh < 0.05 * H or not _on(outline, box):
            continue
        mid = fx + fw / 2
        hair = np.flatnonzero(solid[:int(fy + fh / 2), max(0, int(mid - fw / 4)):int(mid + fw / 4)].any(1))
        top = int(hair[0]) if len(hair) else int(fy)
        if fy - top > 0.5 * fh or top < 0.09 * fh:
            continue                                     # a hat that was found, or the edge of the photo
        x0, x1, y0, y1 = int(max(0, mid - 1.7 * fw)), int(min(W, mid + 1.7 * fw)), int(max(0, top - 1.3 * fh)), int(min(H, fy + fh))
        w, h, own = x1 - x0, y1 - y0, solid[y0:y1, x0:x1]
        crop, seen = Image.fromarray(photo[y0:y1, x0:x1]), []
        for side in (0.0, -0.22, 0.22):
            res = _run_sam2(crop, [((mid + side * fw - x0) / w, (top - 0.07 * fh - y0) / h, True), ((mid - x0) / w, (fy + fh / 2 - y0) / h, False)], decontaminate=False)
            thing = np.asarray(res.mask) > 127 if res is not None else np.zeros((h, w), bool)
            ys, xs = np.where(thing)
            if not len(xs) or not 0.02 < len(xs) / (fw * fh) < 1.2 or xs.min() <= 1 or xs.max() >= w - 2 or ys.max() >= h - 2 or (ys.min() <= 1 and y0 > 0):
                break
            touching = np.flatnonzero((thing & (cv2.dilate(own.astype(np.uint8), np.ones((9, 9), np.uint8)) > 0)).any(0))
            if not len(touching) or np.ptp(touching) < 0.5 * np.ptp(xs) or np.ptp(xs) < 0.45 * fw or abs((xs.min() + xs.max()) / 2 + x0 - mid) > 0.6 * fw:
                break
            if seen and (thing & seen[0]).sum() < 0.7 * (thing | seen[0]).sum():
                break
            seen.append(thing)
        else:
            soft = cv2.GaussianBlur((np.sum(seen, axis=0) >= 2).astype(np.float32), (0, 0), max(0.6, fh / 400))
            outline = outline.copy()
            outline[y0:y1, x0:x1] = np.maximum(outline[y0:y1, x0:x1], (soft * 255).astype(np.uint8))
    return outline


def _hanging(photo: np.ndarray, outline: np.ndarray, arms: list, taken: np.ndarray) -> np.ndarray:
    """The outline with what hangs from a hand. A lantern on its thin wire stands out to nobody: it stayed in the air
    when its keeper walked away. `arms` are wrists and elbows, `taken` is everybody's outline together. A thing is
    looked for straight below the hand and has to be the same thing from two places. Ten test photos: the one
    lantern, and nothing else."""
    import cv2  # noqa: PLC0415
    H, W = outline.shape
    solid = taken > 127
    for wx, wy, ex, ey, _sure in arms:
        arm = float(np.hypot((wx - ex) * W, (wy - ey) * H))
        hx, hy = (wx + 0.4 * (wx - ex)) * W, (wy + 0.4 * (wy - ey)) * H                       # the palm
        if arm < 0.05 * H or not (0 <= hx < W and 0 <= hy < H):
            continue
        r = max(3, int(0.25 * arm))
        if not (outline[max(0, int(hy) - r):int(hy) + r, max(0, int(hx) - r):int(hx) + r] > 127).any():
            continue                                     # somebody else's hand
        x0, x1, y0, y1 = int(max(0, hx - 2.2 * arm)), int(min(W, hx + 2.2 * arm)), int(max(0, hy - 0.8 * arm)), int(min(H, hy + 3 * arm))
        w, h, crop, last, thing = x1 - x0, y1 - y0, Image.fromarray(photo[y0:y1, x0:x1]), None, None
        for down in (0.5, 0.8, 1.1, 1.5):
            y = hy + down * arm
            now = None
            if y < H - 2 and not solid[int(y), int(hx)]:
                res = _run_sam2(crop, [((hx - x0) / w, (y - y0) / h, True)], decontaminate=False)
                if res is None:
                    break
                m = np.asarray(res.mask) > 127
                ys, xs = np.where(m)
                if len(xs) and xs.min() > 1 and ys.min() > 1 and xs.max() < w - 2 and ys.max() < h - 2 and 0.1 < len(xs) / arm ** 2 < 4 \
                        and -0.2 < (ys.min() + y0 - hy) / arm < 0.9 and abs((xs.min() + xs.max()) / 2 + x0 - hx) < 0.35 * np.ptp(xs) \
                        and np.ptp(xs) < 1.6 * arm and (m & solid[y0:y1, x0:x1]).sum() < 0.1 * len(xs):
                    now = m
            if now is not None and last is not None and (now & last).sum() > 0.8 * (now | last).sum():
                thing = now
                break
            last = now
        if thing is None:
            continue
        # The wire: something thin that reaches from the hand to the thing.
        luma = cv2.cvtColor(photo[y0:y1, x0:x1], cv2.COLOR_RGB2GRAY)
        k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * max(2, int(0.03 * arm)) + 1,) * 2)
        thin = np.maximum(cv2.morphologyEx(luma, cv2.MORPH_BLACKHAT, k), cv2.morphologyEx(luma, cv2.MORPH_TOPHAT, k))
        own = outline[y0:y1, x0:x1] > 127
        free = ~(own | thing)
        free[:max(0, int(hy - y0 - 0.2 * arm))] = False
        free[int(np.where(thing)[0].min() + 0.35 * np.ptp(np.where(thing)[0])):] = False
        n, parts = cv2.connectedComponents(((thin > 14) & free).astype(np.uint8), connectivity=8)
        near = [set(np.unique(parts[(cv2.dilate(q.astype(np.uint8), np.ones((7, 7), np.uint8)) > 0) & free])) - {0} for q in (own, thing)]
        wire = np.isin(parts, list(near[0] & near[1])) if n > 1 else np.zeros_like(thing)
        soft = cv2.GaussianBlur((thing | wire).astype(np.float32), (0, 0), max(0.6, H / 1400))
        outline = outline.copy()
        outline[y0:y1, x0:x1] = np.maximum(outline[y0:y1, x0:x1], (soft * 255).astype(np.uint8))
    return outline


def _with_foot_shadow(mask: np.ndarray, outline: np.ndarray) -> None:
    """Whoever stands in the photo has darkened the floor under their shoes. That goes with them."""
    import cv2  # noqa: PLC0415
    ys, xs = np.where(outline > 128)
    H, tall = outline.shape[0], int(ys.max() - ys.min()) + 1
    if ys.max() >= H - 3 or tall < 1.5 * (int(xs.max() - xs.min()) + 1):
        return  # cut off by the photo, or sitting: no shoes on the floor
    feet = xs[ys > ys.max() - tall * 0.045]
    half = (feet.max() - feet.min()) / 2 + tall * 0.05
    cv2.ellipse(mask, (int((feet.max() + feet.min()) / 2), int(ys.max() - tall * 0.012)), (int(half), max(3, int(tall * 0.034))), 0, 0, 360, 255, -1)


def _blurred_rim(photo: np.ndarray, outline: np.ndarray) -> int:
    """How far the outline of somebody out of focus is smeared into the photo, in pixels. 0 for everybody in focus.

    Left standing, that rim said to the one who draws what was behind that somebody blurred is still there: out of the
    man at the edge of a night train came a stranger. Close to the outline somebody in focus differs from what is behind
    as much as further away (0.70 to 1.07 of it), somebody out of focus by far less (0.30 to 0.42)."""
    import cv2  # noqa: PLC0415
    H, W = outline.shape
    unit = max(H, W) / 1672
    lab = cv2.cvtColor(cv2.GaussianBlur(photo, (0, 0), 1.0), cv2.COLOR_RGB2LAB).astype(np.float32)
    lab[..., 0] *= 100 / 255
    body = np.pad((outline > 127).astype(np.uint8), 1, mode="edge")
    away = (cv2.distanceTransform(1 - body, cv2.DIST_L2, 5) - cv2.distanceTransform(body, cv2.DIST_L2, 5))[1:-1, 1:-1]
    gy, gx = np.gradient(cv2.GaussianBlur(away.astype(np.float32), (0, 0), 2.0))
    edge = round(40 * unit) + 1
    ys, xs = np.where(np.abs(away[edge:-edge, edge:-edge]) < 1.5)
    if len(ys) < 200:
        return 0
    some = np.random.default_rng(1).permutation(len(ys))[:4000]
    ys, xs = ys[some] + edge, xs[some] + edge
    n = np.hypot(gx[ys, xs], gy[ys, xs]) + 1e-6
    dx, dy = gx[ys, xs] / n, gy[ys, xs] / n
    at = lambda d: lab[np.clip(np.round(ys + dy * d), 0, H - 1).astype(int), np.clip(np.round(xs + dx * d), 0, W - 1).astype(int)]  # noqa: E731
    apart = {d: float(np.median(np.linalg.norm(at(d * unit) - at(-d * unit), axis=1))) for d in (3, 6, 10, 15, 22, 30)}
    if apart[22] < 3 or apart[3] > 0.55 * apart[22]:
        return 0
    return round(1.6 * unit * next(d for d in apart if apart[d] >= 0.93 * apart[22]))


def _all_of_blurred(photo: np.ndarray, outline: np.ndarray, rim: int, others: np.ndarray | None = None) -> np.ndarray:
    """The outline of somebody out of focus, followed to where they really end.

    Around a blurred elbow the outline curls in early. What stays behind there is as dark as the jacket and no edge lies
    in between: the one who draws the place without them made a heap of fur of it, and the cut-out had no elbow."""
    import cv2  # noqa: PLC0415
    if not rim:
        return outline
    H, W = outline.shape
    k = 400 / max(H, W)
    w, h = max(8, round(W * k)), max(8, round(H * k))
    small = lambda x: cv2.resize(x, (w, h), interpolation=cv2.INTER_AREA)  # noqa: E731
    lab = cv2.cvtColor(cv2.GaussianBlur(small(photo), (0, 0), 1.2), cv2.COLOR_RGB2LAB).astype(np.float32)
    lab[..., 0] *= 100 / 255
    body = small(outline) > 127
    away = cv2.distanceTransform(np.pad((~body).astype(np.uint8), 1, mode="edge"), cv2.DIST_L2, 5)[1:-1, 1:-1]
    deep = cv2.distanceTransform(np.pad(body.astype(np.uint8), 1, mode="edge"), cv2.DIST_L2, 5)[1:-1, 1:-1]
    r = max(2.0, rim * k)
    # Their own colour just inside, carried outwards.
    strip = (body & (deep > 0.8 * r) & (deep < 0.8 * r + 0.05 * h)).astype(np.float32)
    if strip.sum() < 30:
        return outline
    far = 0.17 * h
    total, share = np.zeros_like(lab), np.zeros((h, w), np.float32)
    for size, weight in ((0.03 * h, 1.0), (0.07 * h, 0.02)):                     # what is nearest counts, further away only where nothing is near
        total += weight * cv2.GaussianBlur(lab * strip[..., None], (0, 0), size)
        share += weight * cv2.GaussianBlur(strip, (0, 0), size)
    same = (np.linalg.norm(lab - total / np.maximum(share, 1e-6)[..., None], axis=2) < 7.0) & (away < far)
    if others is not None:
        same &= small(others) < 60
    joined, beside = np.zeros((h, w), bool), cv2.dilate(body.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
    count, parts, size, _ = cv2.connectedComponentsWithStats(cv2.morphologyEx((same & ~body).astype(np.uint8), cv2.MORPH_OPEN, np.ones((3, 3), np.uint8)), connectivity=4)
    for i in range(1, count):
        # A piece of them hangs together with them on its whole width and without any edge: from the jacket to its elbow
        # the colour changes by 0.2. To a wall as grey as they are it was 4 and more.
        part = parts == i
        out, within = beside & part, body & (cv2.dilate(part.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0)
        if size[i, cv2.CC_STAT_AREA] >= 12 and out.sum() > 0.5 * size[i, cv2.CC_STAT_AREA] ** 0.5 and np.linalg.norm(lab[within].mean(0) - lab[out].mean(0)) < 2.0:
            joined |= part
    if not joined.any() or joined.sum() > 0.35 * body.sum():
        return outline
    # Found is what shows them alone. Half of the smeared edge around it is theirs too, a good third of the rim.
    edge = max(1, round(0.37 * r))
    joined = cv2.dilate(joined.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * edge + 1, 2 * edge + 1)))
    if others is not None:
        joined[small(others) >= 60] = 0
    more = cv2.GaussianBlur(cv2.resize(joined.astype(np.float32), (W, H), interpolation=cv2.INTER_LINEAR), (0, 0), 0.4 / k)
    return np.maximum(outline, (np.clip(more * 1.6 - 0.3, 0, 1) * 255).astype(np.uint8))


def _with_blurred_rim(mask: np.ndarray, outline: np.ndarray, rim: int) -> None:
    """`rim` comes from the Mac's own outline. Measured again around the elbow it was half as wide again: the hole took a cup
    from the table with it, and what was drawn there was fluff instead of a chair."""
    import cv2  # noqa: PLC0415
    if rim:
        np.maximum(mask, cv2.dilate(outline, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * rim + 1, 2 * rim + 1))), out=mask)


#: From here on the floor below somebody counts as a mirror. Of 96 figures pasted on eight floors without a mirror
#: image one came to 0.79 and the others stayed below 0.74; a rider on wet ice has 0.84.
MIRRORED = 0.75
#: So much of somebody a perfect mirror of ours shows right under their feet (what the page draws).
_PERFECT = 0.72


def _with_mirror_image(photo: np.ndarray, mask: np.ndarray, outline: np.ndarray) -> float:
    """Ice, a wet street or a polished floor shows whoever stands there a second time, upside down. That goes with them.

    The one above is turned over below the feet, and what is there must be dark and bright where they are. Returns how much
    of a mirror that floor is, 0..1: it goes on mirroring them wherever they stand or turn (`gloss`)."""
    import cv2  # noqa: PLC0415
    H, W = outline.shape
    h, w = 360, max(8, round(W * 360 / H))
    who = cv2.resize(outline, (w, h), interpolation=cv2.INTER_AREA) > 100
    ys = np.where(who.any(1))[0]
    if not len(ys) or ys.max() >= h - 4:
        return 0.0  # nobody, or the photo ends before the floor does
    foot, tall = int(ys.max()), int(ys.max() - ys.min()) + 1
    lab = cv2.cvtColor(cv2.GaussianBlur(cv2.resize(photo, (w, h), interpolation=cv2.INTER_AREA), (0, 0), 2.0), cv2.COLOR_RGB2LAB).astype(np.float32)
    beside = np.ones((1, 2 * max(3, int(0.1 * tall)) + 1), np.uint8)

    def alike(rows: np.ndarray, line: int, how_much: bool = False) -> float:
        up = 2 * line - rows
        around = cv2.dilate(who[up].astype(np.uint8), beside)[..., None].astype(np.float32)
        n = np.maximum(around.sum(1, keepdims=True), 1)
        # Within a row: the floor has a brightness of its own, and it fades towards the front.
        a, b = ((x - (x * around).sum(1, keepdims=True) / n) * around for x in (lab[rows], lab[up]))
        return float((a * b).sum() / (((b * b).sum() if how_much else np.sqrt((a * a).sum() * (b * b).sum())) + 1e-6))

    best, line = 0.0, 0
    for at in range(int(foot - 0.06 * tall), int(foot + 0.14 * tall) + 1):
        rows = np.arange(at + 1, min(h, at + 1 + int(0.6 * tall), 2 * at + 1))
        if len(rows) >= max(8, 0.1 * tall) and (score := alike(rows, at)) > best:
            best, line = score, at
    if best < MIRRORED:
        return 0.0
    # Down to where it can still be seen: a wet street often shows the legs only.
    end, step = line, max(6, int(0.12 * tall))
    while end < min(h, 2 * line + 1) - 6 and alike(np.arange(end + 1, min(h, end + 1 + step, 2 * line + 1)), line) > 0.35:
        end += step
    k = H / h
    rows = np.arange(round(line * k), min(H, round(end * k) + 1))
    up = np.clip(round(2 * line * k) - rows, 0, H - 1)
    seen = np.zeros_like(outline)
    seen[rows] = np.where(outline[up] > 40, 255, 0)
    feet = np.arange(round(foot * k) - int(0.02 * tall * k), rows[0])
    if len(feet):
        seen[feet] = np.where(outline[feet[0]] > 40, 255, 0)
    r = max(3, round(0.03 * tall * k))
    np.maximum(mask, cv2.dilate(seen, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1, 2 * r + 1))), out=mask)
    near = np.arange(line + 1, min(h, line + 1 + max(8, int(0.2 * tall)), 2 * line + 1))
    return round(float(np.clip(alike(near, line, True) / _PERFECT, 0.0, 1.0)), 3)


def _with_loose_hair(photo: np.ndarray, mask: np.ndarray, faces: list) -> np.ndarray:
    """Everything to paint over behind the people: also the strands that fly further out."""
    try:
        from scripts import hair_matte  # noqa: PLC0415
        return np.maximum(mask, hair_matte.loose(photo, mask, faces)) if faces else mask.copy()
    except Exception:  # noqa: BLE001
        return mask.copy()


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
            with _SAM2_LOCK:
                torch.mps.empty_cache()
    except Exception:
        pass
    gc.collect()


def _sam2_look(img: Image.Image):
    """SAM 2.1, where it runs, and what it sees in this picture (kept: the next question about the same one takes 10 ms).
    Called with `_SAM2_LOCK` held."""
    import hashlib  # noqa: PLC0415
    import torch  # noqa: PLC0415
    if "model" not in _SAM2_CACHE:
        device = "mps" if torch.backends.mps.is_available() else "cpu"
        model = _import_sam2_model().from_pretrained(str(ensure_sam()), local_files_only=True, use_safetensors=True)
        model.eval().to(device)
        _SAM2_CACHE["model"] = model
        _SAM2_CACHE["device"] = device
    model = _SAM2_CACHE["model"]
    device = str(_SAM2_CACHE["device"])
    rgb = img.convert("RGB")
    sm = np.asarray(rgb.resize((1024, 1024), Image.Resampling.BILINEAR), dtype=np.float32) / 255.0
    img_key = hashlib.md5(sm[::8, ::8].tobytes()).hexdigest() + f":{rgb.width}x{rgb.height}"
    if _SAM2_CACHE.get("emb_key") != img_key or _SAM2_CACHE.get("emb") is None:
        mean = np.array([0.485, 0.456, 0.406], dtype=np.float32)[:, None, None]
        std = np.array([0.229, 0.224, 0.225], dtype=np.float32)[:, None, None]
        pix_t = torch.from_numpy((sm.transpose(2, 0, 1) - mean) / std).unsqueeze(0).to(device)
        with torch.no_grad():
            _SAM2_CACHE["emb"] = model.get_image_embeddings(pix_t)
        _SAM2_CACHE["emb_key"] = img_key
    return model, device, _SAM2_CACHE["emb"]


def _sam2_masks(img: Image.Image, asks: list[tuple]) -> list[tuple[float, np.ndarray]] | None:
    """Every outline SAM 2.1 offers for every ask: [(how sure it is, mask)], in the size of the picture. None when it is not there.
    An ask is (points, box): points [(x, y, wanted)] and box (left, top, right, bottom) in shares of the picture, either may be None."""
    if not segment_tools_status()["sam2_ready"]:
        return None
    try:
        import torch  # noqa: PLC0415
        import torch.nn.functional as F  # noqa: PLC0415
        out: list[tuple[float, np.ndarray]] = []
        with _SAM2_LOCK:
            model, device, seen = _sam2_look(img)
            for points, box in asks:
                kw: dict = {"image_embeddings": seen, "multimask_output": True}
                if points:
                    kw["input_points"] = torch.tensor([[[[x * 1024.0, y * 1024.0] for x, y, _ in points]]], dtype=torch.float32, device=device)
                    kw["input_labels"] = torch.tensor([[[1 if on else 0 for *_, on in points]]], dtype=torch.int64, device=device)
                if box:
                    kw["input_boxes"] = torch.tensor([[[v * 1024.0 for v in box]]], dtype=torch.float32, device=device)
                with torch.no_grad():
                    o = model(**kw)
                sure = o.iou_scores[0, 0].float().cpu().numpy().reshape(-1)
                up = F.interpolate(o.pred_masks[0, 0].float().cpu()[:, None], size=(img.height, img.width), mode="bilinear", align_corners=False)
                out += [(float(sure[i]), up[i, 0].numpy() > 0.0) for i in range(up.shape[0])]
        return out
    except Exception:  # noqa: BLE001
        return None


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
        import torch  # noqa: PLC0415
        import torch.nn.functional as F  # noqa: PLC0415
        _import_sam2_model()
    except Exception:
        return None

    with _SAM2_LOCK:
        model, device, img_embs = _sam2_look(img)
        rgb = img.convert("RGB")
        w, h = rgb.size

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


class NothingToCut(ValueError):
    """One plain colour: nobody is in it, and GrabCut never comes back from a picture without two colours to tell apart."""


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
    if int(np.ptp(small_rgb.reshape(-1, 3), axis=0).max()) < 8:
        raise NothingToCut("There is nobody in this picture.")
    # A grain nobody sees: large areas of exactly one colour (a drawing, a logo) keep its sorting into colours going for ever.
    grain = np.random.default_rng(7).integers(-2, 3, small_rgb.shape, dtype=np.int16)
    small_bgr = cv2.cvtColor(np.clip(small_rgb.astype(np.int16) + grain, 0, 255).astype(np.uint8), cv2.COLOR_RGB2BGR)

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
    except NothingToCut:
        raise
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


# Smaller than this (share of the picture's height), somebody in the background is part of the place.
EXTRA_TALL = 0.22


def _everybody(front: list[np.ndarray], people: list[np.ndarray], photo: np.ndarray | None = None) -> list[tuple[np.ndarray, bool]]:
    """One outline (uint8) for everybody to cut out, and whether it is a person, those at the back first.
    `front` is what stands out in the photo; `people` are the persons in it, more roughly outlined: with the
    `photo` at hand they are outlined again, exactly. Whoever does not stand out, seen from behind at the edge
    or sitting in the back, comes on top. Two people who touch stand out as one: they are taken apart where one
    ends and the other begins."""
    import cv2  # noqa: PLC0415
    if not front and not people:
        return []
    high = (front or people)[0].shape[0]
    bodies = [p > 127 for p in people]
    exact = lambda i: _crisp(photo, people[i], bodies[:i] + bodies[i + 1:]) if photo is not None else None  # noqa: E731
    tall = lambda b: (np.flatnonzero(b.any(1))[[0, -1]] @ [-1, 1] + 1) / high if b.any() else 0.0  # noqa: E731
    out = []
    for f in front:
        solid = f > 127
        size = max(1, int(solid.sum()))
        inside = [i for i, b in enumerate(bodies)
                  if b.any() and (b & solid).sum() > max(0.6 * b.sum(), 0.12 * size) and tall(b & solid) > 0.35 * tall(solid)]
        if len(inside) < 2:
            out.append((f, bool(inside) or any((b & solid).sum() > 0.5 * size for b in bodies)))
            continue
        own = [e if e is not None else people[i] for i, e in ((i, exact(i)) for i in inside)]
        soft = [cv2.GaussianBlur(p.astype(np.float32) / 255, (0, 0), max(1.0, high / 700)) for p in own]
        far = [cv2.distanceTransform((p < 128).astype(np.uint8), cv2.DIST_L2, 5) for p in own]
        # Hair, a bag, a sleeve that belongs to nobody for sure goes to whoever is nearest.
        whose = np.argmax([s - np.clip(d / high, 0, 1) * (s < 0.15) for s, d in zip(soft, far)], axis=0)
        for n in range(len(inside)):
            share = cv2.GaussianBlur((whose == n).astype(np.float32), (0, 0), 0.8)
            out.append(((f * share).astype(np.uint8), True))
    taken = np.max(front, axis=0) if front else np.zeros_like(people[0])
    for i, (p, b) in enumerate(zip(people, bodies)):
        if tall(b) >= EXTRA_TALL and (b & (taken > 127)).sum() < 0.4 * b.sum():
            clear = exact(i)
            p = p if clear is None else clear
            mine = np.minimum(p, 255 - taken)
            out.append((mine, True))
            taken = np.maximum(taken, p)
    low = lambda o: int(np.flatnonzero((o[0] > 127).any(1))[-1]) if (o[0] > 127).any() else 0  # noqa: E731
    return sorted(out, key=low)


def _crisp(photo: np.ndarray, rough: np.ndarray, others: list[np.ndarray]) -> np.ndarray | None:
    """The exact outline (uint8) of somebody who is only roughly outlined. None when the two do not agree."""
    import cv2  # noqa: PLC0415
    body = rough > 127
    H, W = body.shape
    ys, xs = np.where(body)
    if not len(xs):
        return None
    box = [int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1]
    by = int(0.12 * max(box[2] - box[0], box[3] - box[1])) + 8
    x0, y0, x1, y1 = max(0, box[0] - by), max(0, box[1] - by), min(W, box[2] + by), min(H, box[3] + by)
    w, h = x1 - x0, y1 - y0

    def inner(mask, count):
        # Points well inside, apart from each other.
        deep = cv2.distanceTransform(cv2.copyMakeBorder(mask[y0:y1, x0:x1].astype(np.uint8), 1, 1, 1, 1, cv2.BORDER_CONSTANT), cv2.DIST_L2, 5)[1:-1, 1:-1]
        out = []
        for _ in range(count):
            y, x = np.unravel_index(int(deep.argmax()), deep.shape)
            if deep[y, x] < 4:
                break
            out.append(((x + 0.5) / w, (y + 0.5) / h))
            cv2.circle(deep, (int(x), int(y)), max(6, int(1.4 * deep[y, x])), 0.0, -1)
        return out
    pts = [(x, y, True) for x, y in inner(body, 3)] + [(x, y, False) for o in others for x, y in inner(o & ~body, 1)]
    if not pts or not pts[0][2]:
        return None
    res = _run_sam2(Image.fromarray(photo[y0:y1, x0:x1]), pts, box=((box[0] - x0) / w, (box[1] - y0) / h, (box[2] - x0) / w, (box[3] - y0) / h), decontaminate=False)
    if res is None:
        return None
    out = np.zeros((H, W), np.uint8)
    out[y0:y1, x0:x1] = np.asarray(res.mask)
    found = out > 127
    if (found & body).sum() < 0.62 * (found | body).sum():
        return None
    # Well inside there are no holes, a white collar belongs to the coat. Right at the edge hair stays as soft as it was.
    near = max(6.0, 0.012 * max(H, W))
    deep = cv2.distanceTransform(cv2.copyMakeBorder(body.astype(np.uint8), 1, 1, 1, 1, cv2.BORDER_REPLICATE), cv2.DIST_L2, 5)[1:-1, 1:-1]
    fall = np.clip(1.25 - cv2.distanceTransform((~found).astype(np.uint8), cv2.DIST_L2, 5) / near, 0, 1)
    return np.maximum(np.where(deep > 0.8 * near, 255, out), rough * fall).astype(np.uint8)


def _signs(found: dict, mask: np.ndarray) -> bool:
    """Can a face, a few joints or a whole body be made out in this outline? An armchair and a curtain have none.

    The body is for somebody seen from behind: in 70 pictures drawn for rooms every real person had one (0.56 and more),
    and nothing else did."""
    H, W = mask.shape
    within = lambda q: bool(mask[min(H - 1, max(0, int(q[1] * H))), min(W - 1, max(0, int(q[0] * W)))])  # noqa: E731
    if any(within(q) for q in found.get("faces") or []) or sum(q[2] > 0.3 and within(q) for q in found.get("joints") or []) >= 3:
        return True
    for x, y, w, h, sure in found.get("bodies") or []:
        there = int(mask[max(0, int(y * H)):int((y + h) * H) + 1, max(0, int(x * W)):int((x + w) * W) + 1].sum())
        if sure >= 0.4 and there > 0.4 * mask.sum() and there > 0.25 * w * h * mask.size:
            return True
    return False


def _somebody(found: dict, mask: np.ndarray, alone: bool) -> bool:
    """Is somebody the Mac outlined really there? In a photo of an empty restaurant it saw a person: scraps of three red
    armchairs, a twelfth of the box around them. A blurred man in front of the camera has no face, no joints and no body either,
    but he fills two thirds of his, and he stands out. `alone`: nothing stands out in this photo."""
    solid = mask > 127
    if not solid.any():
        return False
    if _signs(found, solid):
        return True
    box = int(np.ptp(np.flatnonzero(solid.any(1))) + 1) * int(np.ptp(np.flatnonzero(solid.any(0))) + 1)
    return not alone and int(solid.sum()) > 0.25 * box


# So many closer looks at most, 0.7 s each and three at a time.
LOOKS = 9


def _standing(found: dict) -> list[tuple[float, float, float, float]]:
    """Where a body was seen, one box (x, y, w, h) for each. The Mac tells of the whole body and of the upper half of the same person."""
    out: list[tuple[float, float, float, float]] = []
    for x, y, w, h, _ in sorted(found.get("bodies") or [], key=lambda b: -b[2] * b[3]):
        x, y, w, h = max(0.0, x), max(0.0, y), min(1.0, x + w) - max(0.0, x), min(1.0, y + h) - max(0.0, y)
        same = lambda o: max(0.0, min(x + w, o[0] + o[2]) - max(x, o[0])) * max(0.0, min(y + h, o[1] + o[3]) - max(y, o[1])) > 0.7 * w * h  # noqa: E731
        if w > 0 and h > 0 and not any(same(o) for o in out):
            out.append((x, y, w, h))
    return out


def _closer(photo: np.ndarray, found: dict, front: list[np.ndarray], people: list[np.ndarray], faces: list[tuple], look):
    """`front`, `people` and `faces`, and those the first look missed. In a very wide photo, or where people are less than half as high
    as it, the Mac still knows that bodies are there, but outlines nobody and sees no face: four men in a hall stayed on the wall as part
    of it. Round each of them the photo is looked at again, closer, and every one of them had an outline and a face. The outline is finer
    too: the Mac draws it about 1000 pixels wide, however wide the photo is.
    `look(picture)` gives what was found, what stands out in it, the people and their faces."""
    H, W = photo.shape[:2]
    todo = []
    for x, y, w, h in _standing(found):
        x0, y0, x1, y1 = int(x * W), int(y * H), int((x + w) * W) + 1, int((y + h) * H) + 1
        known = any((p[y0:y1, x0:x1] > 127).mean() > 0.2 for p in people)
        faced = any(x <= f[0] + f[2] / 2 <= x + w and y <= f[1] + f[3] / 2 <= y + h for f in faces)
        high = min(H, int(1.35 * h * H))
        wide = min(W, max(int(1.2 * high), int(2.2 * w * W)))
        # Somebody that large who shows no face is seen from behind: closer there is nothing more to see.
        if not known or not faced and h < 0.75 or max(W, H) > 2 * max(wide, high):
            left, top = (int(min(max(0, mid - side / 2), full - side)) for mid, side, full in (((x + w / 2) * W, wide, W), ((y + h / 2) * H, high, H)))
            todo.append((h, (x0, y0, x1, y1), (left, top, left + wide, top + high)))
    todo = sorted(todo, key=lambda t: -t[0])[:LOOKS]
    if not todo:
        return front, people, faces
    both = lambda a, b: int(((a > 127) & (b > 127)).sum())  # noqa: E731

    def one_look(t):
        _, (x0, y0, x1, y1), (left, top, right, low) = t
        for again in (True, False):
            there, stand, outlines, near = look(photo[top:low, left:right])
            who, best = None, 0
            for one in outlines:
                own = int((one[max(0, y0 - top):max(0, y1 - top), max(0, x0 - left):max(0, x1 - left)] > 127).sum())
                # Theirs is the body it was about: a neighbour whom the edge of this look cuts has a look of their own.
                if own > best and own > 0.3 * (one > 127).sum() and _somebody(there, one, not outlines):
                    best, who = own, one
            if who is None:
                return None
            solid, more = who > 127, (int(0.6 * (right - left)), int(0.9 * (low - top)))
            # Known by the upper half alone, they go on below the edge of this look. Then it is made wider there, once.
            out = (left - more[0] if left > 0 and solid[:, :3].any() else left, top - more[1] if top > 0 and solid[:3].any() else top,
                   right + more[0] if right < W and solid[:, -3:].any() else right, low + more[1] if low < H and solid[-3:].any() else low)
            out = max(0, out[0]), max(0, out[1]), min(W, out[2]), min(H, out[3])
            if not again or out == (left, top, right, low):
                break
            left, top, right, low = out

        def whole(part):
            full = np.zeros((H, W), np.uint8)
            full[top:low, left:right] = part
            return full
        fine = next((f for f in stand if both(f, who) > 0.6 * ((f > 127) | (who > 127)).sum()), None)
        return whole(who), None if fine is None else whole(fine), [((left + x * (right - left)) / W, (top + y * (low - top)) / H, w * (right - left) / W, h * (low - top) / H) for x, y, w, h in near]

    with ThreadPoolExecutor(3) as pool:
        seen = [q for q in pool.map(one_look, todo) if q]
    front, people, faces = list(front), list(people), list(faces)
    for who, fine, near in seen:
        size = both(who, who)
        if fine is not None:
            # In place of the coarse outline, unless that one holds somebody else as well.
            for i, f in enumerate(front):
                if both(f, fine) > 0.6 * ((f > 127) | (fine > 127)).sum():
                    front[i] = fine
        same = [i for i, p in enumerate(people) if both(who, p) > 0.5 * min(size, both(p, p))]
        if not same:
            people.append(fine if fine is not None else who)
        elif both(people[same[0]], people[same[0]]) < 0.7 * size:
            people[same[0]] = who
        for face in near:
            mid = face[0] + face[2] / 2, face[1] + face[3] / 2
            if _on(who, face) and not any(f[0] <= mid[0] <= f[0] + f[2] and f[1] <= mid[1] <= f[1] + f[3] for f in faces):
                faces.append(face)
    return front, people, faces


def _farther(photo: np.ndarray, look) -> list[list[float]]:
    """The bodies in a photo in which the Mac found nothing at all: somebody a quarter as high as the photo is there for it only when the
    photo is looked at in pieces. Six of them, each half as wide and half as high, about 1.5 s."""
    H, W = photo.shape[:2]
    high, wide = H // 2, W // 2
    at = [(left, top) for top in (0, H - high) for left in (0, (W - wide) // 2, W - wide)]
    with ThreadPoolExecutor(3) as pool:
        seen = list(pool.map(lambda q: look(photo[q[1]:q[1] + high, q[0]:q[0] + wide])[0], at))
    return [[(left + x * wide) / W, (top + y * high) / H, w * wide / W, h * high / H, sure]
            for (left, top), there in zip(at, seen) for x, y, w, h, sure in there.get("bodies") or [] if sure >= 0.5]


def _look(picture: np.ndarray, vbin) -> tuple[dict, list[np.ndarray], list[np.ndarray], list[tuple]]:
    """One closer look: what was found, the outlines (uint8) of what stands out and of the people in it, their faces."""
    with tempfile.TemporaryDirectory(prefix="phos-closer-") as td:
        src, out = Path(td) / "in.png", Path(td) / "out"
        Image.fromarray(picture).save(src, compress_level=1)
        r = subprocess.run([str(vbin), "split", str(src), str(out)], capture_output=True, text=True, timeout=35, check=False)
        try:
            found = json.loads(r.stdout.strip().splitlines()[-1]) if r.returncode == 0 else {}
        except (ValueError, IndexError):
            found = {}
        front, people = ([np.asarray(Image.open(out / f"inst_{i}_mask.png").convert("L"), dtype=np.uint8) for i in found.get(key) or []]
                         for key in ("instance_ids", "person_ids"))
        return found, front, people, [f["box"] for f in detect_faces(src)] if people else []


def _people_in(picture: np.ndarray, held: bool = False) -> np.ndarray:
    """True where a person of some size is, for sure. `held`: and what stands out together with them, a cello, a horse."""
    found, vbin = np.zeros(picture.shape[:2], bool), _vision_bin_path()
    if not vbin:
        return found
    with tempfile.TemporaryDirectory(prefix="phos-who-") as td:
        src, out = Path(td) / "in.png", Path(td) / "out"
        Image.fromarray(picture).save(src, compress_level=1)
        r = subprocess.run([str(vbin), "split", str(src), str(out)], capture_output=True, text=True, timeout=35, check=False)
        if r.returncode != 0:
            return found
        seen = json.loads(r.stdout.strip().splitlines()[-1])
        read = lambda key: (np.asarray(Image.open(out / f"inst_{i}_mask.png").convert("L")) > 127 for i in seen.get(key) or [])  # noqa: E731
        for one in read("person_ids"):
            if one.any() and np.ptp(np.flatnonzero(one.any(1))) >= EXTRA_TALL * found.shape[0] and _signs(seen, one):
                found |= one
        if held and found.any():
            for one in read("instance_ids"):
                if (one & found).sum() > 0.2 * one.sum():
                    found = found | one
    return found


def somebody(picture: np.ndarray, where: np.ndarray) -> float:
    """How much of `where` (true: looked at) is a person of some size, 0 to 1. 0 too when nobody can tell."""
    return float((_people_in(picture) & where).sum() / where.sum()) if where.any() else 0.0


def people_in(picture: Image.Image) -> np.ndarray:
    """True where people are and what they hold, asked of a small copy: about half a second."""
    small = picture.convert("RGB")
    small.thumbnail((1024, 1024))
    return _people_in(np.asarray(small), held=True)


def split_into_layers(img: Image.Image, *, decontaminate: bool = True, people: bool = False, faces_only: bool = False) -> tuple[list[SplitLayerItem], str]:
    """1-click Layer Split: separates every foreground instance + neural LaMa background.

    Uses Apple Vision Neural Engine (`split` mode) for pixel-exact subject RGBA
    separation plus LaMa (Apache-2.0 on Apple MPS) to genuinely render the occluded
    background scene so any subject can be dragged, scaled, or replaced freely.
    `people`: only them. Nothing at all comes back when nobody is there.
    `faces_only`: those whose face is in sight, each cut out, and no background is painted. Nothing when there are fewer than two.
    """
    from scripts import image_inpaint as _iinpaint  # noqa: PLC0415

    rgb_img = img.convert("RGB")
    w, h = rgb_img.size
    rgb_u8 = np.asarray(rgb_img, dtype=np.uint8)

    vbin, meta = _vision_bin_path(), {}
    layers: list[SplitLayerItem] = []

    if vbin:
        with tempfile.TemporaryDirectory(prefix="phos-split-") as td:
            tdp = Path(td)
            in_p = tdp / "in.png"
            out_dir = tdp / "out"
            rgb_img.save(in_p, format="PNG")
            r = subprocess.run([str(vbin), "split", str(in_p), str(out_dir)], capture_output=True, text=True, timeout=35, check=False)
            if r.returncode in (0, 10):                                            # 10: nothing stands out in it
                try:
                    meta = json.loads((r.stdout or "").strip().splitlines()[-1]) if r.returncode == 0 else {}
                except Exception:
                    pass
                read = lambda ids: [_to_the_edge(np.asarray(Image.open(m).convert("L"), dtype=np.uint8))  # noqa: E731
                                    for m in (out_dir / f"inst_{i}_mask.png" for i in ids or []) if m.is_file()]
                faces = [f["box"] for f in detect_faces(in_p)]
                front = read(meta.get("instance_ids"))
                bodies = [p for p in read(meta.get("person_ids")) if _somebody(meta, p, not front)]
                look = lambda part: _look(part, vbin)  # noqa: E731
                if people and not faces_only and not meta:
                    meta["bodies"] = _farther(rgb_u8, look)
                front, bodies, faces = _closer(rgb_u8, meta, front, bodies, faces, look)
                if faces_only and len(faces) < 2:
                    return [], "one"
                outlines, rims = [], []
                # Shoulders, hands or a face in a cut-out make it a person, also where nobody was outlined as one.
                everybody = [(a, person or _signs(meta, a > 127)) for a, person in _everybody(front, bodies, rgb_u8)]
                smeared = [_blurred_rim(rgb_u8, a) if person else 0 for a, person in everybody]
                for i, rim in enumerate(smeared):
                    if rim:
                        rest = [o for k, (o, _) in enumerate(everybody) if k != i]
                        everybody[i] = _all_of_blurred(rgb_u8, everybody[i][0], rim, np.max(rest, axis=0) if rest else None), True
                taken = np.max([a for a, _ in everybody], axis=0) if everybody else None
                for idx, (alpha_u8, person) in enumerate(everybody, start=1):
                    if int((alpha_u8 > 16).sum()) < 25:
                        continue
                    if people and not (person or any(_on(alpha_u8, b) for b in faces)):
                        continue
                    if faces_only and not any(_on(alpha_u8, b) for b in faces):
                        continue
                    alpha_u8 = _worn(rgb_u8, alpha_u8, faces)
                    if person:
                        alpha_u8 = _hanging(rgb_u8, alpha_u8, meta.get("arms") or [], taken)
                    full_rgb, full_a = _refine_matte_and_decontaminate(rgb_u8, alpha_u8, decontaminate=decontaminate)
                    if decontaminate:
                        full_rgb, full_a = _strand_by_strand(rgb_u8, full_a, full_rgb, faces, alpha_u8)
                    outline = np.maximum(alpha_u8, full_a)
                    ys, xs = np.where(outline > 16)
                    pad = 6
                    x0 = max(0, int(xs.min()) - pad)
                    y0 = max(0, int(ys.min()) - pad)
                    x1 = min(w, int(xs.max()) + pad + 1)
                    y1 = min(h, int(ys.max()) + pad + 1)
                    crop_rgb, crop_a = full_rgb[y0:y1, x0:x1], full_a[y0:y1, x0:x1]
                    crop_rgba = Image.fromarray(np.dstack([crop_rgb, crop_a]), mode="RGBA")
                    layers.append(SplitLayerItem(
                        name=f"Subject {idx}",
                        kind="instance",
                        image=crop_rgba,
                        x=round(x0 / w, 6),
                        y=round(y0 / h, 6),
                        w=round((x1 - x0) / w, 6),
                        h=round((y1 - y0) / h, 6),
                        rgba=True,
                        person=person or any(_on(outline, b) for b in faces),
                        face=round(max((float(b[3]) for b in faces if _on(outline, b)), default=0.0), 4),
                    ))
                    outlines.append(outline)
                    rims.append(smeared[idx - 1])
                if faces_only:
                    return (layers if len(layers) > 1 else []), "apple_vision"
                if layers:
                    # What is painted anew is what these cut-outs leave behind, and nothing else.
                    away, gloss = _with_loose_hair(rgb_u8, np.max(outlines, axis=0), faces), 0.0
                    for item, outline, rim in zip(layers, outlines, rims):
                        _with_blurred_rim(away, outline, rim)
                        if item.person:
                            _with_foot_shadow(away, outline)
                            gloss = max(gloss, _with_mirror_image(rgb_u8, away, outline))
                    bg_res = _iinpaint.inpaint_background(rgb_img, away, dilate_px=BESIDE_PX, max_side=1024)
                    _homes(rgb_u8, layers, outlines, bg_res.hole)
                    back = SplitLayerItem(name="Background", kind="background", image=bg_res.image, x=0.0, y=0.0, w=1.0, h=1.0, rgba=False, gloss=gloss,
                                          hole=Image.fromarray(((bg_res.hole > 0.02) * 255).astype(np.uint8), mode="L"))
                    return [back, *layers], f"apple_vision+{bg_res.method}"

    if people or faces_only:
        return [], "far" if vbin and _standing(meta) else "nobody"
    # Fallback: single subject split via segment_image + neural LaMa background fill
    res = segment_image(rgb_img, mode="subject", decontaminate=decontaminate)
    alpha_u8 = np.asarray(res.mask, dtype=np.uint8)
    bg_res = _iinpaint.inpaint_background(rgb_img, alpha_u8, dilate_px=33, max_side=1024)
    subject = SplitLayerItem(name="Subject 1", kind="instance", image=res.cutout_rgba, x=0.0, y=0.0, w=1.0, h=1.0, rgba=True)
    _homes(rgb_u8, [subject], [alpha_u8], bg_res.hole)
    return [
        SplitLayerItem(name="Background", kind="background", image=bg_res.image, x=0.0, y=0.0, w=1.0, h=1.0, rgba=False,
                       hole=Image.fromarray(((bg_res.hole > 0.02) * 255).astype(np.uint8), mode="L")),
        subject,
    ], f"{res.method}+{bg_res.method}"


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
    x, y, bw, bh = (round(v, 6) for v in (x0 / w, y0 / h, (x1 - x0) / w, (y1 - y0) / h))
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
        x=x, y=y, w=bw, h=bh,
        rgba=True,
    )
    _homes(rgb_u8, [obj_item], [alpha_u8], bg_res.hole)
    return bg_item, obj_item, f"{snap_tag}+{bg_res.method}"


def _lab(rgb_u8: np.ndarray) -> np.ndarray:
    import cv2  # noqa: PLC0415
    return cv2.cvtColor(rgb_u8, cv2.COLOR_RGB2LAB).astype(np.float32)


def _sharpness(rgb_u8: np.ndarray) -> np.ndarray:
    """How sharp the picture is at each spot: the best step in colour within 2 pixels of it."""
    import cv2  # noqa: PLC0415
    lab = cv2.GaussianBlur(_lab(rgb_u8), (0, 0), 0.8)
    step = sum(cv2.Sobel(lab[:, :, k], cv2.CV_32F, 1, 0, ksize=3) ** 2 + cv2.Sobel(lab[:, :, k], cv2.CV_32F, 0, 1, ksize=3) ** 2 for k in range(3))
    return cv2.dilate(np.sqrt(step) / 4.0, np.ones((5, 5), np.uint8))


def _rim(mask: np.ndarray, sharp: np.ndarray) -> np.ndarray:
    """The sharpness along the outline of a mask, without where the picture itself ends."""
    import cv2  # noqa: PLC0415
    m = mask.astype(np.uint8)
    line = (m - cv2.erode(m, np.ones((3, 3), np.uint8))) > 0
    line[0] = line[-1] = False
    line[:, 0] = line[:, -1] = False
    return sharp[line]


def _new_thing(before: np.ndarray, after: np.ndarray, at: tuple[float, float], reach: float, others: tuple = (), most: float = 0.9) -> np.ndarray | None:
    """The outline of what was drawn into a picture near `at`: all of it, without its shadow and without its reflection in the floor.

    What the picture changed says where it is, the segmenter says what belongs together, and the outline says whether it is a thing at
    all: along a chair or the string of a balloon the picture is sharp, along a reflection or a shadow it is not (measured on twelve
    drawings: 17 to 97 Lab steps against 3 to 10). None: nothing was found that holds.
    `others`: where else something was asked for; what lies nearer to one of those is not this one's."""
    import cv2  # noqa: PLC0415
    h, w = before.shape[:2]
    shift = _lab(after) - _lab(before)
    # The whole drawing a touch darker is no change (up to 9 steps on sixteen drawings). It is read along the edge of the picture: a grand
    # piano fills more than half of it, and in the middle the piano itself was taken for the touch, and the wall for the new thing.
    edge, rim = max(4, round(0.06 * max(h, w))), np.ones((h, w), bool)
    rim[edge:-edge, edge:-edge] = False
    tone = np.median(shift[rim], axis=0)
    if np.linalg.norm(tone) <= 12.0:
        shift -= tone
    change = np.linalg.norm(cv2.GaussianBlur(shift, (0, 0), 2.0), axis=2)       # nor is a detail that moved by a pixel
    yy, xx = np.mgrid[0:h, 0:w]
    around = np.maximum(abs(xx - at[0] * w), abs(yy - at[1] * h)) <= max(32, reach * max(w, h))
    top = float(np.percentile(change[around], 99.0))
    if top < 14.0:
        return None
    new = change > max(8.0, min(14.0, 0.2 * top))
    strong = cv2.morphologyEx(((change > 0.5 * top) & around).astype(np.uint8), cv2.MORPH_OPEN, np.ones((5, 5), np.uint8))
    count, parts, stats, mid = cv2.connectedComponentsWithStats(cv2.dilate(strong, np.ones((9, 9), np.uint8)))
    away = lambda i, q: float(np.hypot(mid[i][0] / w - q[0], mid[i][1] / h - q[1]))
    mine = [i for i in range(1, count) if all(away(i, at) <= away(i, q) for q in others)]
    if not mine:
        return None
    size = {i: int(stats[i, cv2.CC_STAT_AREA]) for i in mine}
    main = max(mine, key=lambda i: size[i] / (1 + (away(i, at) / 0.25) ** 2))
    cut = {i for i in mine if stats[i, 0] <= 4 or stats[i, 1] <= 4 or stats[i, 0] + stats[i, 2] >= w - 4 or stats[i, 1] + stats[i, 3] >= h - 4}
    # A sleeve at the edge that the drawing also touched is not what was asked for.
    own = [i for i in mine if i == main or i not in cut or main in cut]
    new &= ~np.isin(parts, [i for i in range(1, count) if i not in own])
    strong = (strong > 0) & np.isin(parts, [i for i in own if size[i] >= 0.08 * size[main]])
    if strong.sum() < 40:
        return None

    def spread(part: np.ndarray, n: int) -> list[tuple[float, float, bool]]:
        """Points far from each other, each well inside a part of the picture."""
        inside = cv2.distanceTransform(part.astype(np.uint8), cv2.DIST_L2, 5)
        room, far, out = np.minimum(inside, 0.03 * max(h, w)), np.full((h, w), 0.5 * max(h, w), np.float32), []
        for _ in range(n):
            y, x = divmod(int(np.argmax(np.where(inside >= 2, room * far, 0))), w)
            if inside[y, x] < 2:
                break
            out.append((x / w, y / h, True))
            far = np.minimum(far, np.hypot(xx - x, yy - y))
        return out

    def frame(part: np.ndarray) -> tuple[float, float, float, float]:
        ys, xs = np.where(part)
        pad = 0.03 * max(h, w)
        return (max(0.0, (xs.min() - pad) / w), max(0.0, (ys.min() - pad) / h), min(1.0, (xs.max() + pad) / w), min(1.0, (ys.max() + pad) / h))

    # What changed the most is the thing (its red velvet), what changed clearly is all of it (its dark legs), and its reflection.
    clear = cv2.morphologyEx(((change > max(9.0, 0.18 * top)) & around & new).astype(np.uint8), cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    _, touching = cv2.connectedComponents(cv2.dilate(clear, np.ones((5, 5), np.uint8)))
    clear = (clear > 0) & np.isin(touching, np.unique(touching[strong]))
    points, box, wide = spread(strong, 8), frame(strong), frame(clear | strong)
    found = _sam2_masks(Image.fromarray(after), [(None, box), (points[:5], box), (points[:5], None), (None, wide), (points[:5], wide)]
                        + [([q], None) for q in points + spread(clear & ~strong, 5)])
    if not found:
        return None
    # What the Mac itself takes for the subject there, as one more opinion: it knows a candle on a pile of books as one thing.
    x0, y0, x1, y1 = (int(round(v * n)) for v, n in zip(wide, (w, h, w, h)))
    seen = _run_apple_vision(Image.fromarray(after[y0:y1, x0:x1]), mode="subject", decontaminate=False) if min(x1 - x0, y1 - y0) >= 32 else None
    if seen is not None:
        m = np.zeros((h, w), bool)
        m[y0:y1, x0:x1] = np.asarray(seen.mask.convert("L").resize((x1 - x0, y1 - y0)), dtype=np.uint8) > 127
        found.append((0.9, m & cv2.dilate((clear | strong).astype(np.uint8), np.ones((9, 9), np.uint8)).astype(bool)))

    sharp = _sharpness(after)
    good = [np.percentile(_rim(m, sharp), 75) for _, m in found if m.any() and (strong & m).sum() > 0.6 * strong.sum() and new[m].mean() > 0.6]
    usual = float(max(good)) if good else float(np.percentile(sharp[strong], 75))
    crisp = min(14.0, 0.35 * usual)                                             # reflections and shadows: 3 to 10; the dullest chair leg: 17

    def worth(sure: float, m: np.ndarray) -> float:
        """1 = everything that changed, nothing that did not, and a sharp outline all the way round."""
        edge = _rim(m, sharp)
        if not len(edge):
            return 0.0
        true, whole = float(new[m].mean()), float((strong & m).sum() / strong.sum())
        return sure ** 0.5 * 2 * true * whole / max(1e-6, true + whole) * float((edge > crisp).mean())

    ranked = sorted(((worth(max(0.05, sure), m), sure, m) for sure, m in found if 40 < m.sum() < most * h * w), key=lambda r: -r[0])
    if not ranked or ranked[0][0] <= 0:
        return None
    best, sure, thing = ranked[0]
    for value, sure2, m in sorted(ranked[1:], key=lambda r: r[2].sum()):
        more = m & ~cv2.dilate(thing.astype(np.uint8), np.ones((5, 5), np.uint8)).astype(bool)
        if more.sum() < 16:
            continue
        both = thing | m
        edge = _rim(more, sharp)
        # The string of the balloon, the second raven: as new and as sharp as the rest. A reflection is new too, but never sharp.
        if new[more].mean() > 0.75 and len(edge) and np.median(edge) > 1.2 * crisp and worth(min(sure, sure2), both) >= 0.93 * best:
            thing, best, sure = both, max(best, worth(min(sure, sure2), both)), min(sure, sure2)
    if best < 0.3:
        return None

    # Holes: what shows through a chair is the room, what is missing in a face is the face.
    holes, label = cv2.connectedComponents((~thing).astype(np.uint8), connectivity=4)
    edge_of_picture = set(np.unique(np.concatenate([label[0], label[-1], label[:, 0], label[:, -1]])).tolist())
    out = thing.copy()
    for i in range(1, holes):
        spot = label == i
        if i not in edge_of_picture and (spot.sum() < 12 or new[spot].mean() > 0.6):
            out[spot] = True
    # Crumbs: what is neither near the size of the rest nor part of what changed the most.
    count, parts, stats, _ = cv2.connectedComponentsWithStats(cv2.dilate(out.astype(np.uint8), np.ones((3, 3), np.uint8)))
    big = stats[1:, cv2.CC_STAT_AREA].max()
    keep = [i for i in range(1, count) if stats[i, cv2.CC_STAT_AREA] >= 0.12 * big or (stats[i, cv2.CC_STAT_AREA] >= 0.01 * big and strong[parts == i].mean() > 0.5)]
    return out & np.isin(parts, keep)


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

    def put(cut: Image.Image, alpha: np.ndarray, text: str, idx: int) -> None:
        """Keep one thing as a layer, cropped to what there is of it."""
        ys, xs = np.where(alpha > 12)
        if len(xs) < 16:
            return
        pad = 5
        x0, y0 = max(0, int(xs.min()) - pad), max(0, int(ys.min()) - pad)
        x1, y1 = min(w, int(xs.max()) + pad + 1), min(h, int(ys.max()) + pad + 1)
        short_txt = text[:26].rstrip(" .,;") + ("…" if len(text) > 26 else "")
        items.append(SplitLayerItem(
            name=f"Pin · {short_txt}" if short_txt else f"Pin Layer {idx}",
            kind="instance",
            image=cut.crop((x0, y0, x1, y1)),
            x=round(x0 / w, 4),
            y=round(y0 / h, 4),
            w=round((x1 - x0) / w, 4),
            h=round((y1 - y0) / h, 4),
            rgba=True,
        ))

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
        others = tuple((ox, oy) for k, (ox, oy, _t) in enumerate(norm_pins, start=1) if k != idx)
        whole = _new_thing(or_u8, ed_u8, (nx, ny), search_frac, others, max_coverage_pct / 100.0)
        if whole is not None:
            alpha = _edge_aware_alpha(ed_u8, whole.astype(np.uint8) * 255, feather_px=1.2)
            thin = Image.fromarray(whole.astype(np.uint8) * 255, mode="L").filter(ImageFilter.GaussianBlur(0.7))
            res = _compose_result(ed_rgb, np.maximum(alpha, np.asarray(thin)), method="sam2_change", decontaminate=decontaminate, refine_matte=False)
            used_method = res.method
            put(res.cutout_rgba, np.asarray(res.mask), text, idx)
            continue

        # Without SAM 2.1 (it is a download of its own), or when nothing it offers fits what changed:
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

        # Fallback when SAM 2.1 isn't installed or GrabCut missed the added character:
        # 1) Try Apple Vision foreground subject inside the tight delta_box crop around the changed
        #    region (0.15s on Apple Neural Engine — razor-sharp person/character cutout!).
        # 2) If still missed on a tight ROI crop, try full-crop Apple Vision subject.
        # 3) Final fallback: use the perceptual delta connected component itself so Pin + Character
        #    ALWAYS lifts cleanly onto its own movable RGBA layer instead of flattening the canvas!
        if res.coverage_pct < 0.15 or res.coverage_pct > max_coverage_pct or mean_change < 14.0:
            if delta_box is not None:
                bx0 = max(0, int(round(delta_box[0] * w)))
                by0 = max(0, int(round(delta_box[1] * h)))
                bx1 = min(w, int(round(delta_box[2] * w)))
                by1 = min(h, int(round(delta_box[3] * h)))
                if (bx1 - bx0) >= 32 and (by1 - by0) >= 32:
                    sub_im = ed_rgb.crop((bx0, by0, bx1, by1))
                    vis_box = _run_apple_vision(sub_im, mode="subject", decontaminate=decontaminate)
                    if vis_box is not None and 4.0 <= vis_box.coverage_pct <= 94.0:
                        full_alpha = np.zeros((h, w), dtype=np.uint8)
                        sub_m = np.asarray(vis_box.mask.convert("L"), dtype=np.uint8)
                        if sub_m.shape != (by1 - by0, bx1 - bx0):
                            sub_m = np.asarray(vis_box.mask.convert("L").resize((bx1 - bx0, by1 - by0), Image.Resampling.LANCZOS), dtype=np.uint8)
                        full_alpha[by0:by1, bx0:bx1] = sub_m
                        # Intersect with a soft-dilated perceptual delta mask so untouched
                        # foreground objects overlapping delta_box (e.g. a nearby goose or glass)
                        # are NEVER accidentally copied onto the new character's layer!
                        try:
                            import cv2 as _cv2  # noqa: PLC0415
                            chg_m = (de_sm >= max(9.0, float(de_sm[by0:by1, bx0:bx1].max()) * 0.14)).astype(np.uint8)
                            chg_m = _cv2.dilate(chg_m, _cv2.getStructuringElement(_cv2.MORPH_ELLIPSE, (13, 13)))
                            chg_soft = _cv2.GaussianBlur(chg_m.astype(np.float32), (9, 9), 0)
                            full_alpha = np.clip(full_alpha.astype(np.float32) * chg_soft, 0, 255).astype(np.uint8)
                        except Exception:
                            pass
                        vm = full_alpha > 127
                        cov_full = float(vm.mean() * 100.0)
                        if vm.any() and 0.15 <= cov_full <= max_coverage_pct and float(de_sm[vm].mean()) >= 12.0:
                            rgba_full = np.dstack([ed_u8, full_alpha])
                            res = SegmentResult(
                                mask=Image.fromarray(full_alpha, mode="L"),
                                cutout_rgba=Image.fromarray(rgba_full, mode="RGBA"),
                                method=f"{vis_box.method}_delta_box",
                                coverage_pct=cov_full,
                            )
                            used_method = res.method
                            rm_bin = vm
                            mean_change = float(de_sm[rm_bin].mean())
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
        put(cut, alpha, text, idx)

    return items, f"pin_layer+{used_method}"


def true_yaw(read: float) -> float:
    """Vision reads a face well up to about 55 degrees and then flattens out: a
    full side view comes back as 65 to 75. Measured on three filmed turns."""
    m = abs(float(read))
    if m > 55.0:
        m = min(95.0, 55.0 + (m - 55.0) * 2.0)
    return m if read >= 0 else -m


def detect_faces(image_path: str | Path) -> list[dict]:
    """Every face as {box: (x, y, w, h), yaw, pitch}. Yaw + looks to the picture's
    right and pitch + looks up, in degrees; 0/0 looks into the camera."""
    p = Path(image_path)
    if not p.is_file():
        return []
    bin_p = _vision_bin_path()
    if not bin_p:
        return []
    try:
        r = subprocess.run(
            [str(bin_p), "faces", str(p)],
            capture_output=True,
            text=True,
            timeout=15,
            check=False,
        )
        if r.returncode != 0 or not r.stdout.strip():
            return []
        data = json.loads(r.stdout.strip())
        turns = data.get("turns") or []
        out: list[dict] = []
        for i, item in enumerate(data.get("faces") or []):
            if isinstance(item, (list, tuple)) and len(item) == 4:
                fx, fy, fw, fh = (float(v) for v in item)
                if fw > 0.005 and fh > 0.005:
                    turn = turns[i] if i < len(turns) and len(turns[i]) == 2 else (0.0, 0.0)
                    out.append({"box": (fx, fy, fw, fh), "yaw": true_yaw(float(turn[0]) * 57.29578), "pitch": -float(turn[1]) * 57.29578})
        return out
    except Exception:
        return []
