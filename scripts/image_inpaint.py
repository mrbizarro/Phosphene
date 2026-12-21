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

import threading
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from PIL import Image

from scripts.image_weights import LAMA, tools_dir

_LOCK = threading.Lock()
_CACHE: dict[str, object] = {}


@dataclass
class InpaintResult:
    image: Image.Image
    method: str  # "lama_mps" | "lama_cpu" | "opencv_telea"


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
            sm_rgb = cv2.copyMakeBorder(sm_rgb, 0, ph, 0, pw, cv2.BORDER_REFLECT)
            sm_bin = cv2.copyMakeBorder(sm_bin, 0, ph, 0, pw, cv2.BORDER_CONSTANT, value=0)

        im_t = torch.from_numpy(sm_rgb.astype(np.float32) / 255.0).permute(2, 0, 1).unsqueeze(0).to(dev)
        mk_t = torch.from_numpy((sm_bin > 127).astype(np.float32)).unsqueeze(0).unsqueeze(0).to(dev)
        with _LOCK, torch.no_grad():
            pred = model(im_t, mk_t)[0].clamp(0.0, 1.0).permute(1, 2, 0).cpu().numpy()

        pred = pred[:sh, :sw]
        out_u8 = np.clip(pred * 255.0, 0.0, 255.0).round().astype(np.uint8)
        out_full = cv2.resize(out_u8, (orig_w, orig_h), interpolation=cv2.INTER_CUBIC)

        # Preserve 100% razor-sharp untouched background pixels outside the dilated hole
        k_full = max(9, int(dilate_px)) | 1
        dil_full = cv2.dilate((mask_u8 > 8).astype(np.uint8) * 255, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k_full, k_full)))
        soft = cv2.GaussianBlur(dil_full.astype(np.float32) / 255.0, (0, 0), sigmaX=6.0)[..., None]
        comp = rgb_u8.astype(np.float32) * (1.0 - soft) + out_full.astype(np.float32) * soft
        out_img = Image.fromarray(np.clip(comp, 0.0, 255.0).round().astype(np.uint8), mode="RGB")
        return InpaintResult(image=out_img, method=f"lama_{dev}")

    # Fallback only if big-lama.pt is not downloaded yet
    dil = cv2.dilate((mask_u8 > 16).astype(np.uint8) * 255, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (17, 17)))
    bg_bgr = cv2.inpaint(cv2.cvtColor(rgb_u8, cv2.COLOR_RGB2BGR), dil, 9, cv2.INPAINT_TELEA)
    return InpaintResult(image=Image.fromarray(cv2.cvtColor(bg_bgr, cv2.COLOR_BGR2RGB), mode="RGB"), method="opencv_telea")
