"""Local 2x upscaling using tiled Real-ESRGAN or a Lanczos fallback."""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

from scripts.image_weights import ESRGAN, ONE_AT_A_TIME, tools_dir

MAX_OUTPUT_SIDE = 4096


def download_realesrgan(scale: int = 2, root: str | Path | None = None) -> dict:
    if scale != 2:
        raise ValueError("Only 2x upscaling is available.")
    ESRGAN.ensure(root)
    return weights_status(root)


@dataclass
class UpscaleResult:
    image: Image.Image
    width: int
    height: int
    scale: int
    method: str  # "realesrgan_mps" | "realesrgan_cpu" | "detail_lanczos"


def weights_status(root: str | Path | None = None) -> dict:
    tdir = tools_dir(root)
    mps = False
    try:
        import torch  # noqa: PLC0415
        mps = bool(torch.backends.mps.is_available())
    except Exception:
        pass
    w2 = ESRGAN.path(root)
    ready = w2.is_file() and w2.stat().st_size == ESRGAN.size
    return {
        "tools_dir": str(tdir),
        "mps_available": mps,
        "realesrgan_x2": ready,
        "ready_neural": ready,
    }


def _build_rrdbnet(scale: int, num_feat: int = 64, num_block: int = 23, num_grow_ch: int = 32):
    """Original clean PyTorch RRDBNet implementation compatible with standard Real-ESRGAN weights."""
    import torch  # noqa: PLC0415
    import torch.nn as nn  # noqa: PLC0415
    import torch.nn.functional as F  # noqa: PLC0415

    class ResidualDenseBlock(nn.Module):
        def __init__(self, nf: int, gc: int) -> None:
            super().__init__()
            self.conv1 = nn.Conv2d(nf, gc, 3, 1, 1)
            self.conv2 = nn.Conv2d(nf + gc, gc, 3, 1, 1)
            self.conv3 = nn.Conv2d(nf + 2 * gc, gc, 3, 1, 1)
            self.conv4 = nn.Conv2d(nf + 3 * gc, gc, 3, 1, 1)
            self.conv5 = nn.Conv2d(nf + 4 * gc, nf, 3, 1, 1)
            self.lrelu = nn.LeakyReLU(negative_slope=0.2, inplace=True)

        def forward(self, x):
            x1 = self.lrelu(self.conv1(x))
            x2 = self.lrelu(self.conv2(torch.cat((x, x1), 1)))
            x3 = self.lrelu(self.conv3(torch.cat((x, x1, x2), 1)))
            x4 = self.lrelu(self.conv4(torch.cat((x, x1, x2, x3), 1)))
            x5 = self.conv5(torch.cat((x, x1, x2, x3, x4), 1))
            return x5 * 0.2 + x

    class RRDB(nn.Module):
        def __init__(self, nf: int, gc: int) -> None:
            super().__init__()
            self.rdb1 = ResidualDenseBlock(nf, gc)
            self.rdb2 = ResidualDenseBlock(nf, gc)
            self.rdb3 = ResidualDenseBlock(nf, gc)

        def forward(self, x):
            out = self.rdb1(x)
            out = self.rdb2(out)
            out = self.rdb3(out)
            return out * 0.2 + x

    class RRDBNet(nn.Module):
        def __init__(self, sc: int) -> None:
            super().__init__()
            self.scale = sc
            in_ch = 12 if sc == 2 else 3
            self.conv_first = nn.Conv2d(in_ch, num_feat, 3, 1, 1)
            self.body = nn.Sequential(*[RRDB(num_feat, num_grow_ch) for _ in range(num_block)])
            self.conv_body = nn.Conv2d(num_feat, num_feat, 3, 1, 1)
            self.conv_up1 = nn.Conv2d(num_feat, num_feat, 3, 1, 1)
            self.conv_up2 = nn.Conv2d(num_feat, num_feat, 3, 1, 1)
            self.conv_hr = nn.Conv2d(num_feat, num_feat, 3, 1, 1)
            self.conv_last = nn.Conv2d(num_feat, 3, 3, 1, 1)
            self.lrelu = nn.LeakyReLU(negative_slope=0.2, inplace=True)

        def forward(self, x):
            feat = F.pixel_unshuffle(x, 2) if self.scale == 2 else x
            feat = self.conv_first(feat)
            body_feat = self.conv_body(self.body(feat))
            feat = feat + body_feat
            feat = self.lrelu(self.conv_up1(F.interpolate(feat, scale_factor=2, mode="nearest")))
            feat = self.lrelu(self.conv_up2(F.interpolate(feat, scale_factor=2, mode="nearest")))
            return self.conv_last(self.lrelu(self.conv_hr(feat)))

    return RRDBNet(scale)


def _tiled_rrdb_upscale(
    rgb: Image.Image,
    root: str | Path | None,
    scale: int,
    *,
    tile: int = 384,
    pad: int = 24,
) -> tuple[Image.Image, str]:
    """Run memory-safe tiled RRDBNet inference on Apple Silicon MPS (or CPU fallback)."""
    _check_size(rgb.size, scale, MAX_OUTPUT_SIDE)
    weight_path = ESRGAN.ensure(root)
    with ONE_AT_A_TIME:
        return _upscaled(rgb, weight_path, scale, tile, pad)


def _upscaled(rgb: Image.Image, weight_path: Path, scale: int, tile: int, pad: int) -> tuple[Image.Image, str]:
    import torch  # noqa: PLC0415

    device = torch.device("mps") if torch.backends.mps.is_available() else torch.device("cpu")
    ckpt = torch.load(str(weight_path), map_location="cpu", weights_only=True)
    state = ckpt.get("params_ema") or ckpt.get("params") or ckpt
    model = _build_rrdbnet(scale)
    model.load_state_dict(state, strict=True)
    model.eval().to(device)

    arr = np.asarray(rgb, dtype=np.float32) / 255.0
    h, w, _ = arr.shape
    out_arr = np.zeros((h * scale, w * scale, 3), dtype=np.float32)

    with torch.no_grad():
        for y in range(0, h, tile):
            for x in range(0, w, tile):
                y0 = max(0, y - pad)
                x0 = max(0, x - pad)
                y1 = min(h, y + tile + pad)
                x1 = min(w, x + tile + pad)
                patch = arr[y0:y1, x0:x1, :]
                ten = torch.from_numpy(patch.transpose(2, 0, 1)).unsqueeze(0).to(device)
                pred = model(ten).clamp(0.0, 1.0).squeeze(0).cpu().numpy().transpose(1, 2, 0)
                # Crop padding overlap cleanly
                oy0 = (y - y0) * scale
                ox0 = (x - x0) * scale
                oy1 = oy0 + min(tile, h - y) * scale
                ox1 = ox0 + min(tile, w - x) * scale
                out_arr[y * scale : (y + min(tile, h - y)) * scale,
                        x * scale : (x + min(tile, w - x)) * scale] = pred[oy0:oy1, ox0:ox1]

    if device.type == "mps":
        try:
            torch.mps.empty_cache()
        except Exception:
            pass
    out_u8 = (out_arr.clip(0.0, 1.0) * 255.0).round().astype(np.uint8)
    return Image.fromarray(out_u8, mode="RGB"), ("realesrgan_mps" if device.type == "mps" else "realesrgan_cpu")


def _detail_lanczos_upscale(img: Image.Image, target_w: int, target_h: int) -> Image.Image:
    """Fast edge-preserving detail recovery upscale with chroma protection & alpha support."""
    has_alpha = img.mode == "RGBA"
    alpha_up = None
    if has_alpha:
        alpha_up = img.split()[-1].resize((target_w, target_h), Image.Resampling.LANCZOS)

    rgb = img.convert("RGB")
    up = rgb.resize((target_w, target_h), Image.Resampling.LANCZOS)

    try:
        import cv2  # noqa: PLC0415

        arr = np.asarray(up, dtype=np.uint8)
        lab = cv2.cvtColor(arr, cv2.COLOR_RGB2LAB).astype(np.float32)
        L = lab[..., 0]
        blur_fine = cv2.GaussianBlur(L, (0, 0), sigmaX=1.0)
        blur_med = cv2.GaussianBlur(L, (0, 0), sigmaX=2.4)
        detail = np.clip((L - blur_fine) * 0.55 + (L - blur_med) * 0.22, -16.0, 16.0)
        lab[..., 0] = np.clip(L + detail, 0.0, 255.0)
        lab[..., 1] = cv2.GaussianBlur(lab[..., 1], (0, 0), sigmaX=0.6)
        lab[..., 2] = cv2.GaussianBlur(lab[..., 2], (0, 0), sigmaX=0.6)
        out_arr = cv2.cvtColor(lab.astype(np.uint8), cv2.COLOR_LAB2RGB)
        out = Image.fromarray(out_arr, mode="RGB")
    except Exception:
        out = up.filter(ImageFilter.UnsharpMask(radius=1.2, percent=115, threshold=2))

    if has_alpha and alpha_up is not None:
        out = out.convert("RGBA")
        out.putalpha(alpha_up)
    return out


def _check_size(size, scale, max_side):
    if scale != 2:
        raise ValueError("Only 2x upscaling is available.")
    limit = min(max_side, MAX_OUTPUT_SIDE) // 2
    if max(size) > limit:
        raise ValueError(f"This picture is too large to upscale. Resize its longest side to {limit} pixels or less.")


def upscale_image(
    image: Image.Image,
    *,
    scale: int = 2,
    max_side: int = MAX_OUTPUT_SIDE,
    root: str | Path | None = None,
) -> UpscaleResult:
    _check_size(image.size, scale, max_side)
    s = scale
    target_w, target_h = image.width * s, image.height * s
    if ESRGAN.path(root).is_file():
        try:
            has_alpha = image.mode == "RGBA"
            alpha_up = image.split()[-1].resize((target_w, target_h), Image.Resampling.LANCZOS) if has_alpha else None
            out_rgb, method = _tiled_rrdb_upscale(image.convert("RGB"), root, s)
            if out_rgb.size != (target_w, target_h):
                out_rgb = out_rgb.resize((target_w, target_h), Image.Resampling.LANCZOS)
            if has_alpha and alpha_up is not None:
                out_rgb = out_rgb.convert("RGBA")
                out_rgb.putalpha(alpha_up)
            return UpscaleResult(image=out_rgb, width=out_rgb.width, height=out_rgb.height, scale=s, method=method)
        except Exception:
            pass

    out = _detail_lanczos_upscale(image, target_w, target_h)
    return UpscaleResult(
        image=out,
        width=out.width,
        height=out.height,
        scale=s,
        method="detail_lanczos",
    )


def upscale_seedvr2_4k(
    image: Image.Image,
    *,
    target_long_edge: int = 3840,
    root: str | Path | None = None,
) -> UpscaleResult:
    """4K Diffusion Upscaler via local MLX SeedVR2-3B (Apache-2.0) with neural Real-ESRGAN fallback."""
    import tempfile  # noqa: PLC0415

    w, h = image.size
    long_edge = max(1, max(w, h))
    max_edge = min(MAX_OUTPUT_SIDE, max(target_long_edge, long_edge * 2))
    scale_f = max_edge / float(long_edge)
    tw = max(16, int(round(w * scale_f)))
    th = max(16, int(round(h * scale_f)))
    # Round to multiples of 8 for clean diffusion tiling
    tw = max(16, (tw // 8) * 8)
    th = max(16, (th // 8) * 8)

    has_alpha = image.mode == "RGBA"
    alpha_up = image.split()[-1].resize((tw, th), Image.Resampling.LANCZOS) if has_alpha else None

    # Only invoke SeedVR2 when weights are already cached locally (never surprise-download during tests/offline use)
    hf_hub = Path.home() / ".cache" / "huggingface" / "hub"
    seedvr_cached = any(
        (hf_hub / name / "snapshots").is_dir() and any((hf_hub / name / "snapshots").iterdir())
        for name in ("models--numz--SeedVR2_comfyUI", "models--mlx-community--SeedVR2-3B-mlx-int8")
    )
    if seedvr_cached:
        try:
            from mflux.models.seedvr2.variants.upscale.seedvr2 import SeedVR2  # noqa: PLC0415
            from mflux.models.common.config.model_config import ModelConfig  # noqa: PLC0415

            with tempfile.TemporaryDirectory(prefix="phos_seedvr2_") as td:
                in_p = Path(td) / "in.png"
                image.convert("RGB").save(in_p, format="PNG")
                short_target = min(tw, th)
                vr = SeedVR2(model_config=ModelConfig.seedvr2_3b(), quantize=8)
                gen = vr.generate_image(
                    seed=42,
                    image_path=str(in_p),
                    resolution=short_target,
                    softness=0.0,
                )
                out_rgb = gen.image.convert("RGB")
                if out_rgb.size != (tw, th):
                    out_rgb = out_rgb.resize((tw, th), Image.Resampling.LANCZOS)
                if has_alpha and alpha_up is not None:
                    out_rgb = out_rgb.convert("RGBA")
                    out_rgb.putalpha(alpha_up)
                return UpscaleResult(image=out_rgb, width=out_rgb.width, height=out_rgb.height, scale=4, method="seedvr2_mlx")
        except Exception:
            pass

    # Fallback: 2x Real-ESRGAN MPS (or detail Lanczos) -> clean 4K finish
    up2 = upscale_image(image, scale=2, max_side=MAX_OUTPUT_SIDE, root=root)
    if max(up2.width, up2.height) < max_edge:
        out_final = _detail_lanczos_upscale(up2.image, tw, th)
        method = f"{up2.method}+4k"
    else:
        out_final = up2.image
        method = up2.method
    return UpscaleResult(image=out_final, width=out_final.width, height=out_final.height, scale=4, method=method)
