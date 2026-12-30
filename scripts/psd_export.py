"""Pure-Python Layered Adobe Photoshop (.psd) Exporter for Phosphene Image Studio 2.0.

Zero external dependencies beyond Pillow + stdlib `struct`. Writes a spec-compliant
Photoshop PSD v1 (8BPS, 8-bit RGB/RGBA) file with:
  - Intact individual transparent RGBA layers (exact bounds, opacity, visibility,
    blend mode, layer name, PackBits RLE channel compression).
  - Full flattened RGB composite image section so macOS Finder QuickLook, Preview,
    Photoshop, Affinity Photo, Pixelmator Pro, and Photopea all open cleanly.
"""
from __future__ import annotations

import struct
from pathlib import Path
from typing import Iterable

from PIL import Image

# Canvas 2D globalCompositeOperation -> Photoshop 4-char blend mode key
_BLEND_MAP = {
    "source-over": b"norm",
    "normal": b"norm",
    "multiply": b"mul ",
    "screen": b"scrn",
    "overlay": b"over",
    "darken": b"dark",
    "lighten": b"lite",
    "color-dodge": b"div ",
    "color-burn": b"idiv",
    "hard-light": b"hLit",
    "soft-light": b"sLit",
    "difference": b"diff",
    "exclusion": b"smud",
    "hue": b"hue ",
    "saturation": b"sat ",
    "color": b"colr",
    "luminosity": b"lum ",
}


def _packbits_row(row: bytes) -> bytes:
    """Adobe PackBits RLE encoder for one scanline (safe & fast in pure Python)."""
    n = len(row)
    if n == 0:
        return b""
    out = bytearray()
    i = 0
    while i < n:
        # Check for run of >= 3 identical bytes
        run = 1
        b0 = row[i]
        while i + run < n and run < 128 and row[i + run] == b0:
            run += 1
        if run >= 3:
            out.append((257 - run) & 0xFF)
            out.append(b0)
            i += run
            continue
        # Literal span until next run of >= 3 or 128 bytes
        lit_start = i
        i += 1
        while i < n and (i - lit_start) < 128:
            if i + 2 < n and row[i] == row[i + 1] == row[i + 2]:
                break
            i += 1
        lit_len = i - lit_start
        out.append(lit_len - 1)
        out.extend(row[lit_start:i])
    return bytes(out)


def _encode_channel_rle(ch_img: Image.Image) -> tuple[bytes, list[int]]:
    """Compress a single 'L' channel image using PackBits RLE."""
    w, h = ch_img.size
    raw = ch_img.tobytes()
    row_bytes: list[bytes] = []
    row_lens: list[int] = []
    for y in range(h):
        comp = _packbits_row(raw[y * w : (y + 1) * w])
        row_bytes.append(comp)
        row_lens.append(len(comp))
    return b"".join(row_bytes), row_lens


def _pascal_name(name: str, pad_multiple: int = 4) -> bytes:
    raw = (name or "Layer").encode("ascii", errors="replace")[:255]
    out = bytes([len(raw)]) + raw
    rem = len(out) % pad_multiple
    if rem:
        out += b"\x00" * (pad_multiple - rem)
    return out


def _unicode_name_block(name: str) -> bytes:
    """Optional `luni` Additional Layer Information block for full UTF-8/Unicode names."""
    txt = name or "Layer"
    u16 = txt.encode("utf-16-be")
    body = struct.pack(">I", len(txt)) + u16
    if len(body) % 4:
        body += b"\x00" * (4 - (len(body) % 4))
    return b"8BIMluni" + struct.pack(">I", len(body)) + body


def write_layered_psd(
    out_path: str | Path,
    canvas_w: int,
    canvas_h: int,
    layers: Iterable[dict],
    composite_img: Image.Image | None = None,
) -> Path:
    """Write a multi-layer PSD file from a list of layer dicts.

    Each item in `layers` (bottom-to-top order):
      - `image`: PIL.Image (will be converted to RGBA)
      - `name`: str
      - `left`: int (pixel X offset on canvas, default 0)
      - `top`: int (pixel Y offset on canvas, default 0)
      - `opacity`: float in [0, 1] (default 1.0)
      - `visible`: bool (default True)
      - `blend`: str canvas blend mode (default "source-over")
    """
    W = max(1, min(30000, int(canvas_w)))
    H = max(1, min(30000, int(canvas_h)))
    prepared: list[dict] = []

    for idx, spec in enumerate(layers):
        im = spec.get("image")
        if im is None:
            continue
        rgba = im.convert("RGBA")
        lx = int(round(spec.get("left", 0)))
        ly = int(round(spec.get("top", 0)))
        lw, lh = rgba.size

        # Clip cleanly to canvas bounds if layer extends slightly outside
        cx0 = max(0, lx)
        cy0 = max(0, ly)
        cx1 = min(W, lx + lw)
        cy1 = min(H, ly + lh)
        if cx1 <= cx0 or cy1 <= cy0:
            # Keep an empty 1x1 transparent layer record so layer stack count matches
            rgba = Image.new("RGBA", (1, 1), (0, 0, 0, 0))
            cx0, cy0, cx1, cy1 = 0, 0, 1, 1
        elif cx0 != lx or cy0 != ly or cx1 != lx + lw or cy1 != ly + lh:
            rgba = rgba.crop((cx0 - lx, cy0 - ly, cx1 - lx, cy1 - ly))

        prepared.append({
            "image": rgba,
            "name": str(spec.get("name") or f"Layer {idx + 1}"),
            "top": cy0,
            "left": cx0,
            "bottom": cy1,
            "right": cx1,
            "opacity": max(0, min(255, int(round(float(spec.get("opacity", 1.0)) * 255.0)))),
            "visible": bool(spec.get("visible", True)),
            "blend": _BLEND_MAP.get(str(spec.get("blend") or "source-over").lower(), b"norm"),
        })

    if not prepared:
        fallback = (composite_img or Image.new("RGBA", (W, H), (0, 0, 0, 255))).convert("RGBA").resize((W, H))
        prepared.append({
            "image": fallback,
            "name": "Background",
            "top": 0, "left": 0, "bottom": H, "right": W,
            "opacity": 255, "visible": True, "blend": b"norm",
        })

    # Build merged composite if not supplied
    if composite_img is None:
        comp = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        for p in prepared:
            if not p["visible"]:
                continue
            src = p["image"]
            if p["opacity"] < 255:
                r, g, b, a = src.split()
                a = a.point(lambda v, op=p["opacity"]: (v * op) // 255)
                src = Image.merge("RGBA", (r, g, b, a))
            comp.alpha_composite(src, dest=(p["left"], p["top"]))
        comp_rgb = comp.convert("RGB")
    else:
        comp_rgb = composite_img.convert("RGB").resize((W, H), Image.Resampling.LANCZOS)

    # Encode all layer channels (channel IDs: -1=Alpha, 0=R, 1=G, 2=B)
    layer_records = bytearray()
    layer_pixel_data = bytearray()
    for p in prepared:
        r_ch, g_ch, b_ch, a_ch = p["image"].split()
        ch_pairs = [(-1, a_ch), (0, r_ch), (1, g_ch), (2, b_ch)]
        ch_info_bytes = bytearray()
        ch_data_bytes = bytearray()
        lh = p["bottom"] - p["top"]
        for ch_id, ch_img in ch_pairs:
            rle_payload, row_lens = _encode_channel_rle(ch_img)
            # 2 bytes compression (1 = RLE) + 2*lh byte-count table + rle_payload
            ch_block = (
                struct.pack(">H", 1)
                + struct.pack(f">{lh}H", *row_lens)
                + rle_payload
            )
            ch_info_bytes.extend(struct.pack(">hI", ch_id, len(ch_block)))
            ch_data_bytes.extend(ch_block)

        flags = 0x00 if p["visible"] else 0x02  # bit 1 = hidden
        pname = _pascal_name(p["name"], 4)
        luni = _unicode_name_block(p["name"])
        extra = (
            struct.pack(">I", 0)  # layer mask data length = 0
            + struct.pack(">I", 0)  # layer blending ranges length = 0
            + pname
            + luni
        )
        layer_records.extend(
            struct.pack(">iiii", p["top"], p["left"], p["bottom"], p["right"])
            + struct.pack(">H", len(ch_pairs))
            + ch_info_bytes
            + b"8BIM"
            + p["blend"]
            + struct.pack(">BBBB", p["opacity"], 0, flags, 0)
            + struct.pack(">I", len(extra))
            + extra
        )
        layer_pixel_data.extend(ch_data_bytes)

    # Layer Info sub-section: layer_count (positive; negative means first alpha = transparency)
    layer_info_body = (
        struct.pack(">h", len(prepared))
        + bytes(layer_records)
        + bytes(layer_pixel_data)
    )
    if len(layer_info_body) % 2:
        layer_info_body += b"\x00"

    layer_and_mask_body = (
        struct.pack(">I", len(layer_info_body))
        + layer_info_body
        + struct.pack(">I", 0)  # global layer mask info length = 0
    )

    # Flattened composite RGB image section (compression = 1 RLE, planar R then G then B)
    comp_r, comp_g, comp_b = comp_rgb.split()
    all_row_lens: list[int] = []
    all_rle_chunks: list[bytes] = []
    for ch_img in (comp_r, comp_g, comp_b):
        payload, rlens = _encode_channel_rle(ch_img)
        all_row_lens.extend(rlens)
        all_rle_chunks.append(payload)
    merged_section = (
        struct.pack(">H", 1)
        + struct.pack(f">{len(all_row_lens)}H", *all_row_lens)
        + b"".join(all_rle_chunks)
    )

    # Assemble full PSD file
    header = struct.pack(
        ">4sH6sHIIHH",
        b"8BPS",
        1,              # version
        b"\x00" * 6,    # reserved
        3,              # merged composite channels (RGB)
        H,
        W,
        8,              # bits per channel
        3,              # color mode = RGB
    )
    out = Path(out_path)
    out.parent.mkdir(parents=True, exist_ok=True)
    with out.open("wb") as f:
        f.write(header)
        f.write(struct.pack(">I", 0))  # Color Mode Data length
        f.write(struct.pack(">I", 0))  # Image Resources length
        f.write(struct.pack(">I", len(layer_and_mask_body)))
        f.write(layer_and_mask_body)
        f.write(merged_section)
    return out
