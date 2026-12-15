"""Pro speed-up for LTX-2.5 clips: which renders ask for it, and what to say about their sound.

The Pro side decides whether and how a render is sped up; this file only decides whether the
Studio asks. It asks for the renders that were measured (Balanced text or picture to video, up to
10 seconds, landscape, vertical or square, on a Mac the Pro side says it can serve: 32 GB or more,
and since 5.0.20 16 to 24 GB too) and never for anything else, so a Pro member's other renders are
exactly the Free ones.

Measured on an M4 Max 64 GB against the same renders on Free, same prompt and seed: a 5-second
clip about a quarter faster, a 10-second clip about a fifth. The sound of a sped-up clip can come
out quieter, so the Studio levels every one of them (h3_loudness, the same pass H3 clips get) and
says so plainly when a clip that asked for sound came out near silent.

Pure functions only: unit-tested without a model, a GPU or a licence.
"""
from __future__ import annotations

from ram_limits import ram_limit, ram_setting
import math
import os
import re

import pro_perks

# Unified per-lane gate tables for LTX-2.5 Pro speed-up, Fast draft, and Native 1080p.
# Every supported variation (Quick, Balanced, Standard, Native 1080p; landscape, portrait,
# square, 4:5, ultra-wide; 3s to 10s, plus 20s on Quick; t2v, i2v, i2v_clean_audio, Inspire;
# Q4 and Q8) is admitted from this table. High / High 720p, Keyframe, Extend, Control/Remake,
# HDR, A2V, and user styles/characters remain closed with cited engine breaks.
QUALITIES = ("quick", "balanced")
SPEEDUP_QUALITIES = ("quick", "balanced", "standard")
MODES = ("t2v", "i2v", "i2v_clean_audio")
MAX_FRAMES = 241            # 10 s at 24 fps
QUICK_MAX_FRAMES = 481      # 20 s at 24 fps (Quick 640x448 only)
QUICK_MAX_PIXELS = 640 * 448
QUICK_MAX_SIDE = 640
MAX_PIXELS = 1024 * 576     # compact / balanced / clamped Standard canvases (16 GB+ streamed or resident)
MAX_SIDE = 1024
# Standard 720p Pro gate: off by default (PHOSPHENE_LTX_FAST_720=1; ON in Mac app). Covers
# over-Balanced canvases up to 1280x704 (1280x704, 704x1280, 768x960, 1408x608),
# up to 241 frames (10 s), Q4 or Q8 pack, on any resident Mac passing the scaled live-memory
# snapshot guard (normal kernel pressure level, pressure < 82%, swap validated as a number
# and never declining alone, available memory >= standard_min_headroom_gb(w, h, frames)).
#
# Measured basis:
#   - 16 GB rig (768x448, 121f, Q4 streamed): 6.20 GiB MLX / 7.04 GiB proc (Fits)
#   - 24 GB rig (1024x576, 121f, Q4 streamed): 7.92 GiB MLX / 8.63 GiB proc (Fits)
#   - 32 GB rig (1024x576, 121f, Q4 resident): 17.50 GiB MLX / 21.03 GiB proc (Fits)
#   - Order L proof 5 (M4 Max 64 GB, 5 s / 121f, 1280x704 = 14,080 tokens, Q8 resident):
#     MLX peak 28.69 GiB; avail drop 57.0 -> 37.1 GiB (19.9 GiB draw) + 4.1 GiB margin = 24.0 GiB.
FAST_720_ENV = "PHOSPHENE_LTX_FAST_720"
STANDARD_CANVASES = ((1280, 704), (704, 1280), (768, 960), (1408, 608))
STANDARD_MAX_PIXELS = 1280 * 704
STANDARD_MAX_SIDE = 1408
STANDARD_FRAMES = (73, 121, 169, 241)
STANDARD_MAX_FRAMES = 241
STANDARD_MIN_RAM_GB = None
STANDARD_MIN_HEADROOM_GB = ram_limit("ltx.standard_anchor")
STANDARD_PACKS = ("q4", "q8")
# Native 1080p Pro size: off by default (PHOSPHENE_LTX_FAST_1080=1; ON in Mac app), admitted
# for 1920x1088 landscape and 1088x1920 portrait, up to 241 frames (10 s) at 24 fps, Q4 or Q8
# pack, on any unclamped resident Mac passing the scaled live-memory snapshot guard.
#
# Measured basis (Order M proofs 2 & 3, M4 Max 64 GB, 5 s / 121f, 1920x1088 = 32,640 tokens, Q8):
#   - MLX peak: 28.92-31.94 GiB
#   - Kernel available-memory drop during render: 33.2 GiB (proof 2) and 35.2 GiB (proof 3)
#   - Floor at 5 s anchor: 35.2 GiB worst measured draw + 2.8 GiB margin = 38.0 GiB.
FAST_1080_ENV = "PHOSPHENE_LTX_FAST_1080"
NATIVE_1080_QUALITY = "1080p"
NATIVE_1080_WIDTH = 1920
NATIVE_1080_HEIGHT = 1088
NATIVE_1080_CANVASES = ((1920, 1088), (1088, 1920))
NATIVE_1080_FRAMES = 121
NATIVE_1080_MAX_FRAMES = 241
NATIVE_1080_MIN_RAM_GB = None
_LX_H_FLOOR_GB = ram_limit("ltx.native_anchor")
NATIVE_1080_PACKS = ("q4", "q8")
NATIVE_1080_MEMORY_MSG = (
    "This Mac does not have enough free memory for 1080p right now. Pick Standard (720p) or close other apps."
)
NATIVE_1080_MEM_RULES = frozenset((
    "memory_policy", "vae_decode", "full_decode_cutoff",
    "pressure_pct", "swap", "pressure_level", "headroom",
))
FPS = 24.0
OFF_VALUES = ("0", "false", "off", "no")
WAIT_FOR_DOWNLOAD_MAX_SEC = 45.0
STANDARD_FREE_MEMORY_RULES = frozenset(("headroom", "pressure_pct", "pressure_level"))
SKIP_REASONS = frozenset((
    "switched_off",
    "shape",
    "quality",
    "character_or_styles",
    "not_ready",
    "engine_contract",
    "memory",
    "other",
))

_STANDARD_AVAIL_SCALE = {
    "base_gib": ram_setting("ltx.standard_anchor", "base_gib"),
    "var_gib": ram_setting("ltx.standard_anchor", "var_gib"),
    "ref_tokens": ram_setting("ltx.standard_anchor", "ref_tokens"),
    "min_gib": ram_limit("ltx.standard_min"), "max_gib": ram_limit("ltx.standard_max"), "anchor_gib": STANDARD_MIN_HEADROOM_GB,
}
_NATIVE_1080_AVAIL_SCALE = {
    "base_gib": ram_setting("ltx.native_anchor", "base_gib"),
    "var_gib": ram_setting("ltx.native_anchor", "var_gib"),
    "ref_tokens": ram_setting("ltx.native_anchor", "ref_tokens"),
    "min_gib": ram_limit("ltx.native_min"), "max_gib": ram_limit("ltx.native_max"), "anchor_gib": _LX_H_FLOOR_GB,
}

LANE_GATES = {
    "speedup": {
        "qualities": SPEEDUP_QUALITIES,
        "modes": MODES,
        "packs": STANDARD_PACKS,
        "compact_max_pixels": MAX_PIXELS,
        "compact_max_side": MAX_SIDE,
        "quick_max_pixels": QUICK_MAX_PIXELS,
        "quick_max_side": QUICK_MAX_SIDE,
        "quick_max_frames": QUICK_MAX_FRAMES,
        "standard_canvases": STANDARD_CANVASES,
        "standard_max_pixels": STANDARD_MAX_PIXELS,
        "standard_max_side": STANDARD_MAX_SIDE,
        "max_frames": MAX_FRAMES,
        "fps": FPS,
        "streamed_compact": True,
        "streamed_over_balanced": False,
        "avail_scale_720": _STANDARD_AVAIL_SCALE,
    },
    "fast_draft": {
        "qualities": SPEEDUP_QUALITIES,
        "modes": MODES,
        "packs": STANDARD_PACKS,
        "compact_max_pixels": MAX_PIXELS,
        "compact_max_side": MAX_SIDE,
        "quick_max_pixels": QUICK_MAX_PIXELS,
        "quick_max_side": QUICK_MAX_SIDE,
        "quick_max_frames": QUICK_MAX_FRAMES,
        "standard_canvases": STANDARD_CANVASES,
        "standard_max_pixels": STANDARD_MAX_PIXELS,
        "standard_max_side": STANDARD_MAX_SIDE,
        "max_frames": MAX_FRAMES,
        "fps": FPS,
        "streamed_compact": True,
        "streamed_over_balanced": False,
        "avail_scale_720": _STANDARD_AVAIL_SCALE,
    },
    "native_1080": {
        "qualities": (NATIVE_1080_QUALITY,),
        "modes": MODES,
        "packs": NATIVE_1080_PACKS,
        "canvases": NATIVE_1080_CANVASES,
        "max_frames": NATIVE_1080_MAX_FRAMES,
        "fps": FPS,
        "streamed_ok": False,
        "avail_scale": _NATIVE_1080_AVAIL_SCALE,
    },
}


def latent_tokens(width: int, height: int, frames: int) -> int:
    """Video latent token count F * H * W for an LTX-2.5 render."""
    w = _strict_int(width, positive=True)
    h = _strict_int(height, positive=True)
    f = _strict_int(frames, positive=True)
    if None in (w, h, f):
        return 0
    return ((f - 1) // 8 + 1) * (w // 32) * (h // 32)


def _scaled_headroom_gb(scale: dict, width: int, height: int, frames: int) -> float:
    tok = latent_tokens(width, height, frames)
    ref = int(scale["ref_tokens"])
    if tok <= 0 or ref <= 0 or tok == ref:
        return float(scale["anchor_gib"])
    gib = round(float(scale["base_gib"]) + float(scale["var_gib"]) * (tok / float(ref)), 1)
    return max(float(scale["min_gib"]), min(float(scale["max_gib"]), gib))


def standard_min_headroom_gb(width: int = 1280, height: int = 704, frames: int = 121) -> float:
    """Scaled live available-memory floor (GiB) for over-Balanced Standard 720p cells."""
    return _scaled_headroom_gb(_STANDARD_AVAIL_SCALE, width, height, frames)


def native_1080_min_headroom_gb(width: int = 1920, height: int = 1088, frames: int = 121) -> float:
    """Scaled live available-memory floor (GiB) for Native 1080p cells."""
    return _scaled_headroom_gb(_NATIVE_1080_AVAIL_SCALE, width, height, frames)


def is_over_balanced_canvas(width: int, height: int) -> bool:
    """True when (width, height) exceeds the compact/Balanced pixel or side ceiling."""
    w = _strict_int(width, non_negative=True) or 0
    h = _strict_int(height, non_negative=True) or 0
    return w * h > MAX_PIXELS or max(w, h) > MAX_SIDE


def standard_canvas_ok(width: int, height: int) -> bool:
    """True when (width, height) fits the Standard 720p canvas table."""
    w = _strict_int(width, positive=True)
    h = _strict_int(height, positive=True)
    if w is None or h is None or (w % 32) != 0 or (h % 32) != 0:
        return False
    return w * h <= STANDARD_MAX_PIXELS and max(w, h) <= STANDARD_MAX_SIDE


def native_1080_canvas_ok(width: int, height: int) -> bool:
    """True for admitted Native 1080p canvases (1920x1088 landscape or 1088x1920 portrait)."""
    w = _strict_int(width, positive=True)
    h = _strict_int(height, positive=True)
    if w is None or h is None:
        return False
    return (w, h) in NATIVE_1080_CANVASES


def max_frames_for(quality: str, width: int, height: int) -> int:
    """Maximum frame count admitted for this quality and canvas."""
    q = str(quality or "").strip().lower()
    w = _strict_int(width, positive=True) or 0
    h = _strict_int(height, positive=True) or 0
    if q == "quick" and w > 0 and h > 0 and w * h <= QUICK_MAX_PIXELS and max(w, h) <= QUICK_MAX_SIDE:
        return QUICK_MAX_FRAMES
    return MAX_FRAMES


def fast_720_enabled(env=None) -> bool:
    """Whether the Standard 720p Pro speed-up switch is on (OFF by default)."""
    src = os.environ if env is None else env
    return str(src.get(FAST_720_ENV) or "").strip() == "1"


def _strict_float(value, *, positive: bool = False, non_negative: bool = False) -> float | None:
    """Parse a finite real number; None, bool, NaN, Inf or malformed values return None."""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        v = float(value)
    elif isinstance(value, str):
        s = value.strip()
        if not s:
            return None
        try:
            v = float(s)
        except ValueError:
            return None
    else:
        return None
    if not math.isfinite(v):
        return None
    if positive and v <= 0.0:
        return None
    if non_negative and v < 0.0:
        return None
    return v


def _strict_int(value, *, positive: bool = False, non_negative: bool = False) -> int | None:
    """Parse a finite exact integer; None, bool, fractional, NaN, Inf or malformed return None."""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, int):
        v = value
    elif isinstance(value, float):
        if not math.isfinite(value) or not value.is_integer():
            return None
        v = int(value)
    elif isinstance(value, str):
        s = value.strip()
        if not s or not re.fullmatch(r"[+-]?\d+", s):
            return None
        v = int(s)
    else:
        return None
    if positive and v <= 0:
        return None
    if non_negative and v < 0:
        return None
    return v


def standard_720_estimate(chip: str, ram_gb: float, *, frames: int, width: int, height: int,
                          pack: str, measured: dict | None = None) -> dict | None:
    """Format Standard 720p display times ONLY from an entitled Pro pack measurement matching
    this exact hardware/pack/canvas configuration; without one, returns None."""
    if not isinstance(measured, dict) or not measured:
        return None
    w_i = _strict_int(width, positive=True)
    h_i = _strict_int(height, positive=True)
    f_i = _strict_int(frames, positive=True)
    ram_v = _strict_float(ram_gb, positive=True)
    mw = _strict_int(measured.get("width"), positive=True)
    mh = _strict_int(measured.get("height"), positive=True)
    mf = _strict_int(measured.get("frames"), positive=True)
    mram = _strict_float(measured.get("ram_gb"), positive=True)
    today_s = _strict_float(measured.get("today_s"), positive=True)
    faster_s = _strict_float(measured.get("faster_s"), positive=True)
    draft_s = _strict_float(measured.get("draft_s"), positive=True)
    if (None in (w_i, h_i, f_i, ram_v, mw, mh, mf, mram, today_s, faster_s, draft_s)
            or (w_i, h_i) not in ((mw, mh), (mh, mw)) or f_i != mf):
        return None
    if str(pack or "").strip().lower() != str(measured.get("pack") or "").strip().lower():
        return None
    if ram_v != mram:
        return None
    if str(chip or "").strip() != str(measured.get("chip") or "").strip():
        return None
    return {
        "today_s": today_s,
        "faster_s": faster_s,
        "draft_s": draft_s,
        "faster_min": round(faster_s / 60.0, 2),
        "draft_min": round(draft_s / 60.0, 2),
        "where": str(measured.get("where") or ""),
    }


def standard_strict_snapshot_check(snapshot: dict | None, *,
                                   min_headroom_gb: float | None = None) -> tuple[bool, str]:
    """(ok, rule) for hostinfo.strict_memory_snapshot(); unknown or invalid raw fields decline."""
    if not isinstance(snapshot, dict) or not snapshot:
        return False, "memory_reading_unknown"
    total_bytes = _strict_int(snapshot.get("total_bytes"), positive=True)
    if total_bytes is None:
        return False, "memory_reading_unknown"
    if _strict_int(snapshot.get("page_size"), positive=True) is None:
        return False, "memory_reading_unknown"
    if _strict_int(snapshot.get("used_bytes"), positive=True) is None:
        return False, "memory_reading_unknown"
    pressure_pct = _strict_float(snapshot.get("pressure_pct"), positive=True)
    if pressure_pct is None:
        return False, "memory_reading_unknown"
    if pressure_pct >= ram_setting("ltx.decode_swap", "pressure_percent"):
        return False, "pressure_pct"
    swap_gb = _strict_float(snapshot.get("swap_gb"), non_negative=True)
    if swap_gb is None:
        return False, "memory_reading_unknown"
    lvl = _strict_int(snapshot.get("level"), positive=True)
    if lvl is None:
        return False, "memory_reading_unknown"
    if lvl > 1:
        return False, "pressure_level"
    av = _strict_float(snapshot.get("avail_gb"), positive=True)
    if av is None:
        return False, "memory_reading_unknown"
    floor = STANDARD_MIN_HEADROOM_GB if min_headroom_gb is None else float(min_headroom_gb)
    if av < floor:
        return False, "headroom"
    return True, "ok"


def standard_memory_plan_check(memory_plan: dict | None, *, frames: int, clamped: bool = False,
                               pressure_level=None, avail_gb=None,
                               min_headroom_gb: float | None = None) -> tuple[bool, str]:
    """(ok, rule) for Standard 720p per-job memory plan and live readings.
    Unknown is no: zero, missing, non-finite or malformed readings always decline."""
    if clamped:
        return False, "clamped"
    if not isinstance(memory_plan, dict) or not memory_plan:
        return False, "memory_reading_unknown"
    f_i = _strict_int(frames, positive=True)
    if f_i is None:
        return False, "frames"
    effective = str(memory_plan.get("effective") or "").strip().lower()
    if effective not in ("auto", "fast"):
        return False, "memory_policy"
    vae_decode = str(memory_plan.get("vae_decode") or "").strip().lower()
    if vae_decode != "full":
        return False, "vae_decode"
    tier = str(memory_plan.get("tier") or "").strip().lower()
    if not tier or tier == "base":
        return False, "memory_tier"
    full_max = _strict_int(memory_plan.get("full_decode_max_frames"), non_negative=True)
    if full_max is None:
        return False, "memory_reading_unknown"
    if full_max < f_i:
        return False, "full_decode_cutoff"
    pressure_pct = _strict_float(memory_plan.get("pressure_pct"), positive=True)
    if pressure_pct is None:
        return False, "memory_reading_unknown"
    if pressure_pct >= ram_setting("ltx.decode_swap", "pressure_percent"):
        return False, "pressure_pct"
    swap_gb = _strict_float(memory_plan.get("swap_gb"), non_negative=True)
    if swap_gb is None:
        return False, "memory_reading_unknown"
    lvl = _strict_int(pressure_level, positive=True)
    if lvl is None:
        return False, "memory_reading_unknown"
    if lvl > 1:
        return False, "pressure_level"
    av = _strict_float(avail_gb, positive=True)
    if av is None:
        return False, "memory_reading_unknown"
    floor = STANDARD_MIN_HEADROOM_GB if min_headroom_gb is None else float(min_headroom_gb)
    if av < floor:
        return False, "headroom"
    return True, "ok"


def standard_memory_plan_ok(memory_plan: dict | None, *, frames: int, clamped: bool = False,
                            pressure_level=None, avail_gb=None,
                            min_headroom_gb: float | None = None) -> bool:
    """True only when this render's per-job memory plan is plain resident with valid headroom."""
    ok, _ = standard_memory_plan_check(
        memory_plan, frames=frames, clamped=clamped,
        pressure_level=pressure_level, avail_gb=avail_gb,
        min_headroom_gb=min_headroom_gb,
    )
    return ok


def fast_1080_enabled(env=None) -> bool:
    """Whether the 1080p Pro size switch is on (OFF by default)."""
    src = os.environ if env is None else env
    return str(src.get(FAST_1080_ENV) or "").strip() == "1"


def native_1080_strict_snapshot_check(snapshot: dict | None, *,
                                      min_headroom_gb: float | None = None) -> tuple[bool, str]:
    """(ok, rule) for 1080p from hostinfo.strict_memory_snapshot(): keeps every strict check
    from Standard 720p unchanged and applies 1080p's scaled available-memory floor."""
    floor = _LX_H_FLOOR_GB if min_headroom_gb is None else float(min_headroom_gb)
    return standard_strict_snapshot_check(snapshot, min_headroom_gb=floor)


def native_1080_estimate(chip: str, ram_gb: float, *, frames: int, width: int, height: int,
                         pack: str, measured: dict | None = None) -> dict | None:
    """Format Native 1080p display time ONLY from an entitled Pro pack measurement matching
    this exact hardware/pack/canvas configuration; without one, returns None."""
    if not isinstance(measured, dict) or not measured:
        return None
    w_i = _strict_int(width, positive=True)
    h_i = _strict_int(height, positive=True)
    f_i = _strict_int(frames, positive=True)
    ram_v = _strict_float(ram_gb, positive=True)
    mw = _strict_int(measured.get("width"), positive=True)
    mh = _strict_int(measured.get("height"), positive=True)
    mf = _strict_int(measured.get("frames"), positive=True)
    mram = _strict_float(measured.get("ram_gb"), positive=True)
    pro_s = _strict_float(measured.get("pro_s"), positive=True)
    if (None in (w_i, h_i, f_i, ram_v, mw, mh, mf, mram, pro_s)
            or (w_i, h_i) not in ((mw, mh), (mh, mw)) or f_i != mf):
        return None
    if str(pack or "").strip().lower() != str(measured.get("pack") or "").strip().lower():
        return None
    if ram_v != mram:
        return None
    if str(chip or "").strip() != str(measured.get("chip") or "").strip():
        return None
    return {
        "pro_s": pro_s,
        "pro_min": round(pro_s / 60.0, 2),
        "where": str(measured.get("where") or ""),
    }


def is_1080_request(*, engine: str, mode: str, quality: str, width: int, height: int,
                    pro_1080: bool = False) -> bool:
    """True when an LTX video job asks for 1080p (by quality key, pro_1080 flag, or >=1920 canvas)."""
    if str(engine or "ltx").strip().lower() != "ltx":
        return False
    m = str(mode or "t2v").strip().lower()
    if m in ("image", "music", "speech", "train", "voice_train", "voice_prepare",
             "revoice", "revoice_detect", "remake"):
        return False
    if pro_1080 is True or str(quality or "").strip().lower() == NATIVE_1080_QUALITY:
        return True
    if m == "upscale":
        return False
    w = _strict_int(width, non_negative=True) or 0
    h = _strict_int(height, non_negative=True) or 0
    return (
        (w == NATIVE_1080_WIDTH and h == NATIVE_1080_HEIGHT)
        or (w == NATIVE_1080_HEIGHT and h == NATIVE_1080_WIDTH)
        or (m in ("t2v", "i2v", "extend", "keyframe") and max(w, h) >= NATIVE_1080_WIDTH)
    )


_NATIVE_1080_RULE_MESSAGES = {
    "switch_off": "1080p for LTX is not enabled on this install. Pick Standard (720p) or Balanced instead.",
    "pro_required": "1080p for LTX is part of Phosphene Pro. Pick Standard (720p) or Balanced instead.",
    "not_offered": "1080p for LTX is not available in this install. Pick Standard (720p) or Balanced instead.",
    "not_ready": "1080p is getting ready on this Mac (one-time Pro setup). Wait for setup to finish or pick Standard (720p) instead.",
    "version": "1080p is for LTX-2.5 only. Pick Standard (720p) or Balanced instead.",
    "mode": "1080p is for Text-to-Video and Image-to-Video only. Pick Standard (720p) or Balanced instead.",
    "quality": "Pick the 1080p size for 1920x1088 renders, or choose Standard (720p) instead.",
    "canvas": "1080p supports 1920x1088 landscape and 1088x1920 portrait only. Pick Standard (720p) or Balanced instead.",
    "frames": "1080p supports clips up to 10 seconds (241 frames) at 24 fps. Pick 3s to 10s or choose Standard (720p) instead.",
    "fps": "1080p supports native clips up to 10 seconds at 24 fps. Pick 3s to 10s or choose Standard (720p) instead.",
    "windows": "1080p supports native clips up to 10 seconds at 24 fps. Pick 3s to 10s or choose Standard (720p) instead.",
    "styles": "1080p does not support extra styles, characters, HDR, or speed overrides. Pick Standard (720p) or Balanced instead.",
    "character": "1080p does not support extra styles, characters, HDR, or speed overrides. Pick Standard (720p) or Balanced instead.",
    "hdr": "1080p does not support extra styles, characters, HDR, or speed overrides. Pick Standard (720p) or Balanced instead.",
    "inspire": "1080p does not support extra styles, characters, HDR, or speed overrides. Pick Standard (720p) or Balanced instead.",
    "accel": "1080p does not support extra styles, characters, HDR, or speed overrides. Pick Standard (720p) or Balanced instead.",
    "schedule_preset": "1080p does not support extra styles, characters, HDR, or speed overrides. Pick Standard (720p) or Balanced instead.",
    "toggle_off": "1080p requires the Pro speed-up switch to be on. Turn it on or pick Standard (720p) instead.",
    "pack": "1080p requires the LTX-2.5 model on disk. Install it in Settings -> Models or pick Standard (720p) instead.",
    "ram_floor": NATIVE_1080_MEMORY_MSG,
    "streamed": "1080p needs a Mac running resident without size limits. Pick Standard (720p) or Balanced instead.",
    "clamped": "1080p needs a Mac running resident without size limits. Pick Standard (720p) or Balanced instead.",
    "memory_policy": NATIVE_1080_MEMORY_MSG,
    "vae_decode": NATIVE_1080_MEMORY_MSG,
    "memory_tier": "1080p needs a Mac running resident without size limits. Pick Standard (720p) or Balanced instead.",
    "full_decode_cutoff": NATIVE_1080_MEMORY_MSG,
    "pressure_pct": NATIVE_1080_MEMORY_MSG,
    "swap": NATIVE_1080_MEMORY_MSG,
    "pressure_level": NATIVE_1080_MEMORY_MSG,
    "headroom": NATIVE_1080_MEMORY_MSG,
    "memory_reading_unknown": NATIVE_1080_MEMORY_MSG,
}


def native_1080_refusal_for_rule(rule: str) -> str:
    """Plain-English refusal back to today's sizes for a unified admission rule code."""
    return _NATIVE_1080_RULE_MESSAGES.get(
        str(rule or ""),
        "1080p is not available for this render right now. Pick Standard (720p) or Balanced instead.",
    )


def native_1080_refusal(
    *, engine: str, mode: str, quality: str, width: int, height: int, frames: int, fps: float,
    version: str, pro_active: bool, offered: bool, ready: bool, fits_mac: bool, q8_ready: bool,
    toggle, added_styles, character: bool, hdr: bool, inspire: bool, accel: str,
    schedule_preset: str, windows: bool, temporal_mode: str = "native",
    memory_plan_ok: bool = True, memory_plan_rule: str = "ok", env=None,
    pro_1080: bool = False,
) -> str | None:
    """Plain-English refusal back to today's sizes when a 1080p LTX request cannot run.
    Free installs are always refused for any 1080p request (explicit quality='1080p',
    pro_1080=True, or raw >=1920 canvas) regardless of PHOSPHENE_LTX_FAST_1080."""
    if not is_1080_request(engine=engine, mode=mode, quality=quality, width=width, height=height, pro_1080=pro_1080):
        return None
    if not pro_active:
        return native_1080_refusal_for_rule("pro_required")
    if not fast_1080_enabled(env):
        return native_1080_refusal_for_rule("switch_off")
    if not offered:
        return native_1080_refusal_for_rule("not_offered")
    if version != "ltx25":
        return native_1080_refusal_for_rule("version")
    if not fits_mac:
        return native_1080_refusal_for_rule("clamped")
    m = str(mode or "t2v").strip().lower()
    if m not in MODES:
        return native_1080_refusal_for_rule("mode")
    if str(quality or "").strip().lower() != NATIVE_1080_QUALITY:
        return native_1080_refusal_for_rule("quality")
    w_i = _strict_int(width, positive=True)
    h_i = _strict_int(height, positive=True)
    if not native_1080_canvas_ok(w_i, h_i):
        return native_1080_refusal_for_rule("canvas")
    f_i = _strict_int(frames, positive=True)
    fps_v = _strict_float(fps, positive=True)
    if (windows or str(temporal_mode or "native").strip().lower() != "native"
            or fps_v != FPS or f_i is None or not 0 < f_i <= NATIVE_1080_MAX_FRAMES):
        return native_1080_refusal_for_rule("frames")
    if (added_styles or character or hdr
            or str(accel or "off").strip().lower() != "off"
            or (schedule_preset or "") not in ("", "default")):
        return native_1080_refusal_for_rule("styles")
    if not toggle_on(toggle):
        return native_1080_refusal_for_rule("toggle_off")
    if not ready:
        return native_1080_refusal_for_rule("not_ready")
    if not q8_ready:
        return native_1080_refusal_for_rule("pack")
    if not memory_plan_ok:
        return native_1080_refusal_for_rule(memory_plan_rule or "memory_policy")
    return None

# Words that say the prompt wants sound: a spoken line, music, an effect.
_SOUND_RX = re.compile(
    r"[\"“”]|\bsound|\bmusic|\bsong|\bsing|\bspeak|\bsays?\b|\bsaid\b|\btalk|\bvoice|"
    r"\bdrum|\bbeat|\bnoise|\baudio|\bhum|\broar|\blaugh|\bshout|\bwhisper|\bbark|\bbirdsong|"
    r"\bwind\b|\bsurf\b|\bwaves?\b|\bcrowd|\bapplause|\bengine|\bclink|\bhiss|\bsplash", re.I)

QUIET_NOTE = ("This clip's sound came out almost silent, and the prompt asked for sound. "
              "That can happen with the Pro speed-up. Render it again without the speed-up "
              "for the usual sound.")


def draft_on(value) -> bool:
    """The per-render Fast draft choice from the form: off unless it says on."""
    return str(value if value is not None else "off").strip().lower() in ("1", "true", "on", "yes")


# ---- Fast draft (owner, 12 Nov 2026: "LTX fast drafts for Pro") ----------------------------------
# The Speed row's Fast draft pill. On Free it runs the engine's fast schedule (about 13 % faster). For
# a Pro member, on a render the Pro speed-up serves, the Pro add-on makes the draft instead: about
# half the time of the usual clip, a different take of the same scene. How is the add-on's business.
#
# MEASURED, per Mac class, on the same clip and seed (5-second LTX-2.5 Balanced, 121 frames). A Mac
# with 24 GB or less streams the model from disk, so it gets the streamed row; 32 GB and up the
# resident one. Every number shown to a user is one of these ratios times a real time (this clip's
# own, or the fleet's for this Mac), never a guess. "where" says how it was measured.
# The numbers live in pro_perks.json (perk "ltx-fast-draft", with how it was measured),
# the one list every Pro surface reads; here they keep the shape this module always used ({free_s, draft_s,
# frames, where}). 5 s Balanced, 13 Nov 2026: Free 147.2/150.5/150.9/150.4 s, Fast draft 75.5/75.9/76.3/76.2 s
# on 64 GB.
def _draft_row(row) -> dict:
    if not isinstance(row, dict) or not row.get("free_s") or not row.get("pro_s"):
        return {}
    return {"free_s": float(row["free_s"]), "draft_s": float(row["pro_s"]),
            "frames": int(row.get("frames") or 121), "where": str(row.get("where") or "")}


FAST_DRAFT_MEASURED = {cls: r for cls, r in ((c, _draft_row(pro_perks.rows("ltx-fast-draft").get(c)))
                                            for c in ("streamed", "resident")) if r}
FAST_DRAFT_MIN_RAM_GB = ram_limit("ltx.fast_draft")
# The Pro moment never claims a saving smaller than this.
MOMENT_MIN_SAVED_SEC = 20.0


def mac_class(low_memory_mac: bool) -> str:
    return "streamed" if low_memory_mac else "resident"


def draft_ratio(cls: str, frames: int | None = None) -> float | None:
    """Fast draft / Free wall time for this Mac class, or None where nothing was measured."""
    row = FAST_DRAFT_MEASURED.get(cls) or {}
    free_s, draft_s = row.get("free_s"), row.get("draft_s")
    if not free_s or not draft_s or (frames is not None and int(frames) != int(row.get("frames") or 0)):
        return None
    return float(draft_s) / float(free_s)


def _round_half_up(x: float) -> int:
    """Round non-negative float half-up (matches JavaScript Math.round)."""
    return int(math.floor(float(x) + 0.5))


def fmt_duration_short(sec: float) -> str:
    """Compact duration for bars and notes: '45 s', '3 min 2 s', '11 min' — never '182 s'.
    Twin of proHintFmtTime() in webapp/js/queue.js."""
    s = max(1, _round_half_up(max(0.0, float(sec))))
    if s < 60:
        return f"{s} s"
    m, r = divmod(s, 60)
    return f"{m} min" if r == 0 else f"{m} min {r} s"


def _norm_lang(lang: str | None) -> str:
    if not lang:
        return "en"
    norm = str(lang).replace("_", "-").strip()
    parts = [x.lower() for x in norm.split("-") if x]
    if not parts or parts[0] == "en":
        return "en"
    if parts[0] == "zh":
        return "zh-Hant" if ({"hant", "tw", "hk", "mo"} & set(parts[1:])) else "zh-Hans"
    return parts[0]


def _ru_unit(n: int, one: str, few: str, many: str) -> str:
    n100 = abs(n) % 100
    n10 = n100 % 10
    if 11 <= n100 <= 19:
        return many
    if n10 == 1:
        return one
    if 2 <= n10 <= 4:
        return few
    return many


def fmt_saved_words(sec: float, lang: str | None = None) -> str:
    """Written-out time saving for the bold Pro headline ('44 seconds', '1 minute', '5 minutes',
    '2 minutes 30 seconds'). Twin of proHintFmtSaved() in webapp/js/queue.js.

    Rounding:
    - under 60 s: whole seconds;
    - 1 to 10 min: whole minutes, or minutes plus 30 s;
    - 10 min and up: whole minutes.
    """
    raw = max(1.0, float(sec))
    whole_s = max(1, _round_half_up(raw))
    if whole_s < 60:
        mins, rem_s = 0, whole_s
    elif whole_s < 600:
        snapped = _round_half_up(raw / 30.0) * 30
        mins, rem_s = divmod(snapped, 60)
        if mins >= 10:
            rem_s = 0
    else:
        mins, rem_s = max(10, _round_half_up(raw / 60.0)), 0

    lc = _norm_lang(lang)
    if lc == "de":
        if mins == 0:
            return f"{rem_s} Sekunde" if rem_s == 1 else f"{rem_s} Sekunden"
        m_part = f"{mins} Minute" if mins == 1 else f"{mins} Minuten"
        return f"{m_part} {rem_s} Sekunden" if rem_s else m_part
    if lc == "es":
        if mins == 0:
            return f"{rem_s} segundo" if rem_s == 1 else f"{rem_s} segundos"
        m_part = f"{mins} minuto" if mins == 1 else f"{mins} minutos"
        return f"{m_part} {rem_s} segundos" if rem_s else m_part
    if lc == "fr":
        if mins == 0:
            return f"{rem_s} seconde" if rem_s == 1 else f"{rem_s} secondes"
        m_part = f"{mins} minute" if mins == 1 else f"{mins} minutes"
        return f"{m_part} {rem_s} secondes" if rem_s else m_part
    if lc == "it":
        if mins == 0:
            return f"{rem_s} secondo" if rem_s == 1 else f"{rem_s} secondi"
        m_part = f"{mins} minuto" if mins == 1 else f"{mins} minuti"
        return f"{m_part} e {rem_s} secondi" if rem_s else m_part
    if lc == "pt":
        if mins == 0:
            return f"{rem_s} segundo" if rem_s == 1 else f"{rem_s} segundos"
        m_part = f"{mins} minuto" if mins == 1 else f"{mins} minutos"
        return f"{m_part} e {rem_s} segundos" if rem_s else m_part
    if lc == "ja":
        if mins == 0:
            return f"{rem_s}秒"
        return f"{mins}分{rem_s}秒" if rem_s else f"{mins}分"
    if lc == "ko":
        if mins == 0:
            return f"{rem_s}초"
        return f"{mins}분 {rem_s}초" if rem_s else f"{mins}분"
    if lc == "zh-Hans":
        if mins == 0:
            return f"{rem_s} 秒"
        return f"{mins} 分 {rem_s} 秒" if rem_s else f"{mins} 分钟"
    if lc == "zh-Hant":
        if mins == 0:
            return f"{rem_s} 秒"
        return f"{mins} 分 {rem_s} 秒" if rem_s else f"{mins} 分鐘"
    if lc == "tr":
        if mins == 0:
            return f"{rem_s} saniye"
        return f"{mins} dakika {rem_s} saniye" if rem_s else f"{mins} dakika"
    if lc == "ru":
        if mins == 0:
            return f"{rem_s} {_ru_unit(rem_s, 'секунду', 'секунды', 'секунд')}"
        m_part = f"{mins} {_ru_unit(mins, 'минуту', 'минуты', 'минут')}"
        return f"{m_part} {rem_s} {_ru_unit(rem_s, 'секунду', 'секунды', 'секунд')}" if rem_s else m_part
    if lc == "ar":
        if mins == 0:
            return "ثانية واحدة" if rem_s == 1 else f"{rem_s} ثانية"
        if mins == 1:
            m_part = "دقيقة واحدة"
        elif mins == 2:
            m_part = "دقيقتين"
        elif 3 <= mins <= 10:
            m_part = f"{mins} دقائق"
        else:
            m_part = f"{mins} دقيقة"
        return f"{m_part} و{rem_s} ثانية" if rem_s else m_part

    # English (default)
    if mins == 0:
        return f"{rem_s} second" if rem_s == 1 else f"{rem_s} seconds"
    m_part = f"{mins} minute" if mins == 1 else f"{mins} minutes"
    return f"{m_part} {rem_s} seconds" if rem_s else m_part


def fmt_secs(sec: float, unit_of: float | None = None) -> str:
    """Compact human duration ('45 s', '3 min 2 s', '11 min'), never '182 s'."""
    return fmt_duration_short(sec)


def moment(*, took: float, cls: str, frames: int, fits: bool, ram_gb: float,
           lang: str | None = None) -> dict | None:
    """The Pro moment's numbers for one finished Free clip, or None: {"pro_sec", "saved_sec", "text"}.
    `took` is this clip's own time on this Mac; `fits` is whether Fast draft would have served it."""
    if not fits or float(ram_gb or 0) < FAST_DRAFT_MIN_RAM_GB:
        return None
    ratio = draft_ratio(cls, frames)
    try:
        took = float(took)
    except (TypeError, ValueError):
        return None
    if ratio is None or took <= 0:
        return None
    pro_sec = took * ratio
    saved_sec = took - pro_sec
    if saved_sec < MOMENT_MIN_SAVED_SEC:
        return None
    return {"pro_sec": round(pro_sec, 1), "saved_sec": round(saved_sec, 1),
            "free_sec": round(took, 1),
            "text": moment_text("ltx-fast-draft",
                                saved=fmt_saved_words(saved_sec, lang=lang), lang=lang)}


MOMENT_FALLBACK = "With Pro, this clip is ready {saved} sooner."


def moment_text(perk_id: str, *, saved: str = "", pro: str = "", free: str = "",
                lang: str | None = None) -> str:
    """The perk's own moment line from pro_perks.json, with this clip's time saving filled in."""
    t = pro_perks.moment(perk_id, lang=lang) or MOMENT_FALLBACK
    try:
        return t.format(saved=saved, pro=pro, free=free)
    except (KeyError, IndexError, ValueError):
        return MOMENT_FALLBACK.format(saved=saved or pro)


def toggle_on(value) -> bool:
    """The per-render switch from the form: on unless it says off."""
    return str(value if value is not None else "on").strip().lower() not in OFF_VALUES


def wanted(*, toggle, version: str, quality: str, mode: str, added_styles, character: bool, hdr: bool,
           inspire: bool, schedule_preset: str, fps: float, frames: int, width: int, height: int,
           windows: bool, allow_standard: bool = False, standard_pack: str | None = None,
           allow_1080: bool = False) -> tuple[bool, str]:
    """(ask?, why not). `why not` is a short reason for the log; "" when it asks."""
    if not toggle_on(toggle):
        return False, "switched off for this render"
    if version != "ltx25":
        return False, "LTX-2.5 only"
    q_s = str(quality or "").strip().lower()
    m_s = str(mode or "").strip().lower()
    w_i, h_i, f_i = int(width), int(height), int(frames)
    std_on = bool(allow_standard and fast_720_enabled())
    hi_on = bool(allow_1080 and fast_1080_enabled())
    over_bal = is_over_balanced_canvas(w_i, h_i)
    qualities = list(QUALITIES)
    if not over_bal or std_on:
        qualities.append("standard")
    if hi_on:
        qualities.append(NATIVE_1080_QUALITY)
    if q_s not in qualities or m_s not in MODES:
        return False, "Quick, Balanced or Standard text or picture to video only"
    if added_styles or character or hdr:
        return False, "not with characters or added styles"
    if (schedule_preset or "") not in ("", "default"):
        return False, "not with a speed preset"
    max_f = max_frames_for(q_s, w_i, h_i)
    if float(fps) != FPS or not 0 < f_i <= max_f:
        return False, "clips up to 20 seconds on Quick or 10 seconds at 24 fps"
    if q_s == NATIVE_1080_QUALITY:
        if windows:
            return False, "1080p native clips only"
        if not 0 < f_i <= NATIVE_1080_MAX_FRAMES:
            return False, "1080p clips up to 10 seconds only"
        if not native_1080_canvas_ok(w_i, h_i):
            return False, "1080p landscape or portrait only"
        return True, ""
    if over_bal:
        if not std_on:
            return False, "the Balanced canvas only"
        if not standard_canvas_ok(w_i, h_i):
            return False, "Standard 720p canvas only"
        if not 0 < f_i <= STANDARD_MAX_FRAMES:
            return False, "Standard clips up to 10 seconds only"
        if standard_pack is not None and str(standard_pack).strip().lower() not in STANDARD_PACKS:
            return False, "the measured Standard pack only"
        return True, ""
    return True, ""


def asks_for_sound(prompt: str) -> bool:
    return bool(_SOUND_RX.search(prompt or ""))


def came_out_quiet(sound_level: dict | None, prompt: str, silent_below: float) -> bool:
    """True when a sped-up clip's sound measured near silent and the prompt wanted sound."""
    before = (sound_level or {}).get("before") or {}
    lufs = before.get("lufs")
    if lufs is None:
        return False
    try:
        lufs = float(lufs)
    except (TypeError, ValueError):
        return False
    return lufs < silent_below and asks_for_sound(prompt)


def download_eta_sec(bytes_done, bytes_total, rate_bps) -> float | None:
    """Expected seconds left for the one-time download, or None when rate/size is unknown."""
    done = _strict_float(bytes_done, non_negative=True)
    total = _strict_float(bytes_total, positive=True)
    if done is None or total is None:
        return None
    if done >= total:
        return 0.0
    rate = _strict_float(rate_bps, positive=True)
    if rate is None:
        return None
    return (total - done) / rate


def should_wait_for_download(bytes_done, bytes_total, rate_bps, *,
                             max_wait_sec: float = WAIT_FOR_DOWNLOAD_MAX_SEC) -> tuple[bool, float | None]:
    """(wait?, eta_sec) — wait when the download is expected to finish within max_wait_sec."""
    eta = download_eta_sec(bytes_done, bytes_total, rate_bps)
    cap = _strict_float(max_wait_sec, non_negative=True)
    if eta is None or cap is None:
        return False, eta
    return eta <= cap, eta


def is_standard_free_memory_rule(rule: str) -> bool:
    """True when Standard 720p declined only because live free memory or pressure was short."""
    return str(rule or "").strip().lower() in STANDARD_FREE_MEMORY_RULES


def clean_skip_reason(value) -> str | None:
    """Validate a closed-vocabulary pro_speedup_skip_reason; anything outside SKIP_REASONS is None."""
    if isinstance(value, str) and value in SKIP_REASONS:
        return value
    return None


def classify_skip_reason(*, rule: str = "", why: str = "", toggle=None, quality: str = "",
                         mode: str = "", added_styles=None, character: bool = False,
                         hdr: bool = False, inspire: bool = False, schedule_preset: str = "",
                         windows: bool = False, frames: int = 0, fps: float = 24.0,
                         width: int = 0, height: int = 0) -> str:
    """Map an admission decline or runtime fallback into the closed SKIP_REASONS vocabulary."""
    r = str(rule or "").strip().lower()
    w = str(why or "").strip().lower()
    if r in SKIP_REASONS:
        return r
    if r == "toggle_off" or (toggle is not None and not toggle_on(toggle)) or "switched off" in w:
        return "switched_off"
    if r == "not_ready" or "one-time" in w or "not finished" in w:
        return "not_ready"
    if r in ("engine_contract", "addon_seal", "addon_missing_hook",
             "engine_version_skew", "contract_mismatch"):
        return "engine_contract"
    if r in ("headroom", "pressure_pct", "pressure_level", "memory_policy", "vae_decode",
             "memory_tier", "full_decode_cutoff", "memory_reading_unknown", "streamed",
             "clamped", "ram_floor", "mac_too_small", "swap"):
        return "memory"
    if r in ("styles", "character", "hdr") or "characters or added styles" in w:
        return "character_or_styles"
    if r == "quality":
        return "quality"
    if (r in ("canvas", "frames", "fps", "windows")
            or any(tok in w for tok in ("clips up to", "canvas", "5-second", "landscape"))):
        return "shape"
    if "balanced text or picture" in w or "balanced or standard text or picture" in w:
        if mode and str(mode).strip().lower() not in MODES:
            return "other"
        return "quality"
    if not r and not w:
        if character or added_styles or hdr:
            return "character_or_styles"
        q_s = str(quality or "").strip().lower()
        if q_s and q_s not in (*QUALITIES, "standard", NATIVE_1080_QUALITY):
            return "quality"
    return "other"
