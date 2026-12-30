"""Fast Local Neural Large-Mask Inpainting (LaMa / big-lama, Apache-2.0 on Apple MPS).

Powers two instant local workflows in Phosphene Image Studio 2.0:
  1. Split Layers background reconstruction — genuinely renders the occluded
     scene behind removed subjects (waves, walls, sky, interiors) in ~0.2-0.8s
     instead of OpenCV PDE blur smears.
  2. 1-Click Erase Object — cleanly removes any brushed or auto-selected object
     in <0.5s with zero diffusion latency.

License: Big-LaMa (Samsung SAIC / advimman/lama) is Apache-2.0. Phosphene does
not re-host weights; `big-lama.pt` (~205 MB) is downloaded on demand from the
Sanster TorchScript export into the configured image tools directory.
"""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import numpy as np
from PIL import Image

from scripts.image_weights import LAMA, ONE_AT_A_TIME as _LOCK, tools_dir

_CACHE: dict[str, object] = {}


@dataclass
class InpaintResult:
    image: Image.Image
    method: str  # "lama_mps" | "lama_cpu" | "opencv_telea"
    hole: np.ndarray | None = None  # 0..1, how much of every pixel is painted anew


def lama_path(root: str | Path | None = None) -> Path:
    return LAMA.path(root)


def lama_status(root: str | Path | None = None) -> dict:
    p = lama_path(root)
    mps = False
    try:
        import torch  # noqa: PLC0415
        mps = bool(torch.backends.mps.is_available())
    except Exception:
        pass
    return {
        "ready": p.is_file() and p.stat().st_size == LAMA.size,
        "path": str(p),
        "license": "Apache-2.0",
        "mps_available": mps,
    }


def download_lama(root: str | Path | None = None) -> dict:
    """Download Apache-2.0 big-lama.pt TorchScript weights (~205 MB) into image_tools/."""
    LAMA.ensure(root)
    return lama_status(root)


def _load_lama(root: str | Path | None = None):
    p = lama_path(root)
    if not p.is_file():
        return None, ""
    import torch  # noqa: PLC0415

    with _LOCK:
        if _CACHE.get("path") == str(p) and _CACHE.get("model") is not None:
            return _CACHE["model"], str(_CACHE["device"])
        devices = ["mps", "cpu"] if torch.backends.mps.is_available() else ["cpu"]
        for dev in devices:
            p = LAMA.ensure(root)
            try:
                m = torch.jit.load(str(p), map_location=dev).eval()
                # Fast smoke check to confirm FFT ops work on this device
                with torch.no_grad():
                    _ = m(
                        torch.zeros((1, 3, 64, 64), device=dev),
                        torch.zeros((1, 1, 64, 64), device=dev),
                    )
                _CACHE["path"] = str(p)
                _CACHE["model"] = m
                _CACHE["device"] = dev
                return m, dev
            except Exception:
                continue
    return None, ""


def _flow(rgb: np.ndarray, hole: np.ndarray) -> np.ndarray:
    """The colours at the edge of a hole meet in it like in a soap film, worked out from small to large."""
    import cv2  # noqa: PLC0415
    known = (hole == 0).astype(np.float32)
    sizes = [(rgb.shape[1], rgb.shape[0])]
    while min(sizes[-1]) > 12:
        sizes.append(tuple((v + 1) // 2 for v in sizes[-1]))
    out = None
    for size in reversed(sizes):
        sure = cv2.resize(known, size, interpolation=cv2.INTER_AREA)
        colour = cv2.resize(rgb.astype(np.float32) * known[..., None], size, interpolation=cv2.INTER_AREA) / np.maximum(sure, 1e-3)[..., None]
        edge = (sure > 0.3)[..., None]
        if out is None:
            out = np.broadcast_to((colour * edge).sum((0, 1)) / max(1, int(edge.sum())), colour.shape).astype(np.float32)
        else:
            out = cv2.resize(out, size, interpolation=cv2.INTER_LINEAR)
        for _ in range(60 if max(size) < 500 else 12):
            out = cv2.blur(np.where(edge, colour, out), (3, 3), borderType=cv2.BORDER_REPLICATE)
        out = np.where(edge, colour, out)
    return out


def _calm(fill: np.ndarray, photo: np.ndarray, hole: np.ndarray) -> np.ndarray:
    """A large hole comes back with a faint weave in every colour. Deep inside it the
    colours are evened out, the weave is smoothed, and the photo's own grain is laid over."""
    import cv2  # noqa: PLC0415
    depth = cv2.distanceTransform((hole > 0).astype(np.uint8), cv2.DIST_L2, 5)
    reach = max(fill.shape[:2]) / 1024
    if depth.max() < 40 * reach:
        return fill
    deep = np.clip((depth - 10 * reach) / (50 * reach), 0, 1)[..., None]
    ycc = cv2.cvtColor(fill, cv2.COLOR_RGB2YCrCb)
    light = cv2.bilateralFilter(ycc[..., 0], 0, 16, 3.2 * reach)
    tint = cv2.GaussianBlur(ycc[..., 1:], (0, 0), 9 * reach)
    even = cv2.cvtColor(np.dstack([light, tint]), cv2.COLOR_YCrCb2RGB).astype(np.float32)
    grey = cv2.cvtColor(photo, cv2.COLOR_RGB2GRAY).astype(np.float32)
    fine = np.abs(grey - cv2.GaussianBlur(grey, (0, 0), 1.2))[hole == 0]
    grain = min(4.0, float(np.median(fine)) * 1.48) if fine.size else 0.0
    even += np.random.default_rng(7).normal(0, 1, grey.shape).astype(np.float32)[..., None] * grain
    return np.clip(fill * (1 - deep) + even * deep, 0, 255).astype(np.uint8)


def erase_from_cut_out(img: Image.Image, mask: Image.Image, **kw) -> InpaintResult:
    """Erase something on a cut-out. On the figure (a badge, a stain) it is filled with what is around it.
    Where it stands out from the figure (a hat's feather, a bit of the old room) it becomes see-through."""
    import cv2  # noqa: PLC0415
    rgba = np.asarray(img.convert("RGBA")).copy()
    alpha = rgba[..., 3]
    spot = np.asarray(mask.convert("L").resize(img.size, Image.Resampling.BILINEAR))
    solid, r = (alpha > 127).astype(np.uint8), max(4, round(max(img.size) * 0.012))
    ring = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1, 2 * r + 1))
    n, part = cv2.connectedComponents((spot > 60).astype(np.uint8))
    gone, fill = np.zeros_like(spot), np.zeros_like(spot)
    for i in range(1, n):
        here = (part == i).astype(np.uint8)
        around = (cv2.dilate(here, ring) > 0) & (here == 0)
        (fill if solid[around].mean() >= 0.55 else gone)[here > 0] = 255
    out, method, hole = rgba[..., :3], "cut", np.zeros(alpha.shape, np.float32)
    if (fill > 0)[alpha > 8].any():
        # Beyond the outline there is no picture: the figure's own edge goes on there, or it would fill with black.
        _, near = cv2.distanceTransformWithLabels(1 - solid, cv2.DIST_L2, 3, labelType=cv2.DIST_LABEL_PIXEL)
        ys, xs = np.nonzero(solid)
        table = np.zeros((int(near.max()) + 1, 3), np.uint8)
        table[near[ys, xs]] = rgba[ys, xs, :3]
        whole = np.where(solid[..., None] > 0, rgba[..., :3], table[near])
        res = inpaint_background(Image.fromarray(whole), fill, **kw)
        a = res.hole[..., None]
        out = np.clip(out * (1 - a) + np.asarray(res.image, np.float32) * a, 0, 255).astype(np.uint8)
        method, hole = res.method, res.hole
    if gone.any():
        alpha = np.clip(alpha * (1 - cv2.GaussianBlur(gone, (0, 0), 1.6) / 255.0), 0, 255).astype(np.uint8)
    return InpaintResult(image=Image.fromarray(np.dstack([out, alpha])), method=method, hole=hole)


def inpaint_background(
    img: Image.Image,
    mask: Image.Image | np.ndarray,
    *,
    dilate_px: int = 27,
    max_side: int = 1024,
    auto_download: bool = False,
    root: str | Path | None = None,
) -> InpaintResult:
    """Reconstruct occluded background regions cleanly using LaMa (Apache-2.0) on MPS."""
    import cv2  # noqa: PLC0415

    rgb_img = img.convert("RGB")
    rgb_u8 = np.asarray(rgb_img, dtype=np.uint8)
    orig_h, orig_w = rgb_u8.shape[:2]

    if isinstance(mask, Image.Image):
        m_img = mask.convert("L")
        if m_img.size != (orig_w, orig_h):
            m_img = m_img.resize((orig_w, orig_h), Image.Resampling.BILINEAR)
        mask_u8 = np.asarray(m_img, dtype=np.uint8)
    else:
        mask_u8 = np.asarray(mask, dtype=np.uint8)
        if mask_u8.shape[:2] != (orig_h, orig_w):
            mask_u8 = cv2.resize(mask_u8, (orig_w, orig_h), interpolation=cv2.INTER_LINEAR)

    if auto_download and not lama_status(root)["ready"]:
        try:
            download_lama(root)
        except Exception:
            pass

    model, dev = _load_lama(root)
    if model is not None:
        import torch  # noqa: PLC0415

        scale = min(1.0, float(max_side) / float(max(orig_w, orig_h)))
        sw = max(64, int(round(orig_w * scale)))
        sh = max(64, int(round(orig_h * scale)))
        pw = (8 - sw % 8) % 8
        ph = (8 - sh % 8) % 8

        sm_rgb = cv2.resize(rgb_u8, (sw, sh), interpolation=cv2.INTER_AREA)
        sm_m = cv2.resize(mask_u8, (sw, sh), interpolation=cv2.INTER_LINEAR)
        # Low threshold (8) + generous dilation catches wispy backlit hair & glow fringes
        sm_bin = (sm_m > 8).astype(np.uint8) * 255
        k_sm = max(7, int(round(dilate_px * scale))) | 1
        sm_bin = cv2.dilate(sm_bin, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k_sm, k_sm)))

        if pw or ph:
            # The rows added below mirror the last ones, so what is hidden there is hidden here too. Counted as known,
            # they showed the suit of a man cut by the lower edge, and the filling grew him back from below.
            sm_rgb, sm_bin = (cv2.copyMakeBorder(x, 0, ph, 0, pw, cv2.BORDER_REFLECT) for x in (sm_rgb, sm_bin))

        im_t = torch.from_numpy(sm_rgb.astype(np.float32) / 255.0).permute(2, 0, 1).unsqueeze(0)
        mk_t = torch.from_numpy((sm_bin > 127).astype(np.float32)).unsqueeze(0).unsqueeze(0)
        with _LOCK, torch.no_grad():
            im_t, mk_t = im_t.to(dev), mk_t.to(dev)
            pred = model(im_t, mk_t)[0].clamp(0.0, 1.0).permute(1, 2, 0).cpu().numpy()

        pred = pred[:sh, :sw]
        out_u8 = np.clip(pred * 255.0, 0.0, 255.0).round().astype(np.uint8)
        out_full = cv2.resize(out_u8, (orig_w, orig_h), interpolation=cv2.INTER_CUBIC)

        # Preserve 100% razor-sharp untouched background pixels outside the dilated hole
        k_full = max(9, int(dilate_px)) | 1
        dil_full = cv2.dilate((mask_u8 > 8).astype(np.uint8) * 255, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k_full, k_full)))
        out_full = _calm(out_full, rgb_u8, dil_full)
        soft = cv2.GaussianBlur(dil_full.astype(np.float32) / 255.0, (0, 0), sigmaX=min(6.0, dilate_px / 5))[..., None]
        comp = rgb_u8.astype(np.float32) * (1.0 - soft) + out_full.astype(np.float32) * soft
        out_img = Image.fromarray(np.clip(comp, 0.0, 255.0).round().astype(np.uint8), mode="RGB")
        return InpaintResult(image=out_img, method=f"lama_{dev}", hole=soft[..., 0])

    # Fallback only if big-lama.pt is not downloaded yet
    dil = cv2.dilate((mask_u8 > 16).astype(np.uint8) * 255, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (17, 17)))
    bg = cv2.cvtColor(cv2.inpaint(cv2.cvtColor(rgb_u8, cv2.COLOR_RGB2BGR), dil, 9, cv2.INPAINT_TELEA), cv2.COLOR_BGR2RGB)
    # Good for a spot. Where a person stood it leaves hard rays, so further in the colours just flow together.
    deep = np.clip(cv2.distanceTransform((dil > 0).astype(np.uint8), cv2.DIST_L2, 5) / max(12.0, 0.03 * max(orig_w, orig_h)) - 0.25, 0, 1)[..., None]
    if deep.max() > 0:
        bg = _calm(np.clip(bg * (1 - deep) + _flow(rgb_u8, dil) * deep, 0, 255).astype(np.uint8), rgb_u8, dil)
    return InpaintResult(image=Image.fromarray(bg, mode="RGB"), method="opencv_telea", hole=(dil > 0).astype(np.float32))
