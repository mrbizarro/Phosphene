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

import math
import os
import re

import pro_perks

# What was measured, and nothing past it.
QUALITIES = ("balanced",)
MODES = ("t2v", "i2v")
MAX_FRAMES = 241            # 10 s at 24 fps
MAX_PIXELS = 1024 * 576     # landscape 1024x576, vertical 576x1024, square 768x768
MAX_SIDE = 1024
# Standard 720p Pro gate: off by default (PHOSPHENE_LTX_FAST_720=1). Runs for Phosphene
# Pro at exact 1280x704 landscape, 121 frames (5 s), Q4 or Q8 pack, on any unclamped
# resident Mac that passes the lane's strict live memory snapshot (normal kernel pressure
# level, pressure < 82%, swap validated as a number and never declining alone, and
# available memory at least STANDARD_MIN_HEADROOM_GB; no 64 GB installed-RAM lock).
#
# Measured basis (Order L proof 5, M4 Max 64 GB, 5 s / 121 frames, 1280x704, Q8):
#   - MLX peak: 28.69 GiB
#   - Kernel available-memory drop during render: 57.0 -> 37.1 GiB (19.9 GiB draw)
#   - Floor: 19.9 GiB measured draw + 4.1 GiB margin = 24.0 GiB.
FAST_720_ENV = "PHOSPHENE_LTX_FAST_720"
STANDARD_CANVASES = ((1280, 704),)
STANDARD_FRAMES = (121,)
STANDARD_MIN_RAM_GB = None
STANDARD_MIN_HEADROOM_GB = 24.0
STANDARD_PACKS = ("q4", "q8")
# Native 1080p Pro size: off by default (PHOSPHENE_LTX_FAST_1080=1), admitted only for
# exact 1920x1088 landscape, 5 s (121 frames), 24 fps, Q4 or Q8 pack, text/picture-to-video
# on any unclamped resident Mac that passes the lane's strict live memory snapshot (normal
# kernel pressure level, pressure < 82%, swap validated as a number and never declining
# alone; no 64 GB installed-RAM lock).
#
# Measured basis (Order M proofs 2 & 3, M4 Max 64 GB, 5 s / 121 frames, 1920x1088, Q8):
#   - MLX peak: 28.92-31.94 GiB
#   - Kernel available-memory drop during render: 33.2 GiB (proof 2) and 35.2 GiB (proof 3)
#   - Floor: 35.2 GiB worst measured draw + 2.8 GiB margin = 38.0 GiB.
FAST_1080_ENV = "PHOSPHENE_LTX_FAST_1080"
NATIVE_1080_QUALITY = "1080p"
NATIVE_1080_WIDTH = 1920
NATIVE_1080_HEIGHT = 1088
NATIVE_1080_FRAMES = 121
NATIVE_1080_MIN_RAM_GB = None
_LX_H_FLOOR_GB = 38.0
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
            or (w_i, h_i) != (mw, mh) or f_i != mf):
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


def standard_strict_snapshot_check(snapshot: dict | None) -> tuple[bool, str]:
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
    if pressure_pct >= 82.0:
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
    if av < STANDARD_MIN_HEADROOM_GB:
        return False, "headroom"
    return True, "ok"


def standard_memory_plan_check(memory_plan: dict | None, *, frames: int, clamped: bool = False,
                               pressure_level=None, avail_gb=None) -> tuple[bool, str]:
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
    if pressure_pct >= 82.0:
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
    if av < STANDARD_MIN_HEADROOM_GB:
        return False, "headroom"
    return True, "ok"


def standard_memory_plan_ok(memory_plan: dict | None, *, frames: int, clamped: bool = False,
                            pressure_level=None, avail_gb=None) -> bool:
    """True only when this render's per-job memory plan is plain resident with valid headroom."""
    ok, _ = standard_memory_plan_check(
        memory_plan, frames=frames, clamped=clamped,
        pressure_level=pressure_level, avail_gb=avail_gb,
    )
    return ok


def fast_1080_enabled(env=None) -> bool:
    """Whether the 1080p Pro size switch is on (OFF by default)."""
    src = os.environ if env is None else env
    return str(src.get(FAST_1080_ENV) or "").strip() == "1"


def native_1080_strict_snapshot_check(snapshot: dict | None) -> tuple[bool, str]:
    """(ok, rule) for 1080p from hostinfo.strict_memory_snapshot(): keeps every strict check
    from Standard 720p unchanged and applies 1080p's own available-memory floor."""
    ok, rule = standard_strict_snapshot_check(snapshot)
    if not ok:
        return False, rule
    av = _strict_float(snapshot.get("avail_gb"), positive=True)
    if av is None:
        return False, "memory_reading_unknown"
    if av < _LX_H_FLOOR_GB:
        return False, "headroom"
    return True, "ok"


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
            or (w_i, h_i) != (mw, mh) or f_i != mf):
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
    "canvas": "1080p supports 1920x1088 landscape only. Pick Standard (720p) or Balanced instead.",
    "frames": "1080p supports 5-second (121-frame) clips at 24 fps only. Pick 5s or choose Standard (720p) instead.",
    "fps": "1080p supports 5-second (121-frame) clips at 24 fps only. Pick 5s or choose Standard (720p) instead.",
    "windows": "1080p supports 5-second (121-frame) clips at 24 fps only. Pick 5s or choose Standard (720p) instead.",
    "styles": "1080p does not support extra styles, characters, HDR, Inspire, or speed overrides. Pick Standard (720p) or Balanced instead.",
    "character": "1080p does not support extra styles, characters, HDR, Inspire, or speed overrides. Pick Standard (720p) or Balanced instead.",
    "hdr": "1080p does not support extra styles, characters, HDR, Inspire, or speed overrides. Pick Standard (720p) or Balanced instead.",
    "inspire": "1080p does not support extra styles, characters, HDR, Inspire, or speed overrides. Pick Standard (720p) or Balanced instead.",
    "accel": "1080p does not support extra styles, characters, HDR, Inspire, or speed overrides. Pick Standard (720p) or Balanced instead.",
    "schedule_preset": "1080p does not support extra styles, characters, HDR, Inspire, or speed overrides. Pick Standard (720p) or Balanced instead.",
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
    if w_i != NATIVE_1080_WIDTH or h_i != NATIVE_1080_HEIGHT:
        return native_1080_refusal_for_rule("canvas")
    f_i = _strict_int(frames, positive=True)
    fps_v = _strict_float(fps, positive=True)
    if (windows or str(temporal_mode or "native").strip().lower() != "native"
            or fps_v != FPS or f_i != NATIVE_1080_FRAMES):
        return native_1080_refusal_for_rule("frames")
    if (added_styles or character or hdr or inspire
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
FAST_DRAFT_MIN_RAM_GB = 16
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


def fmt_secs(sec: float, unit_of: float | None = None) -> str:
    """'50 s', or '4 min' when the larger time of the pair (`unit_of`) is 10 minutes or more, so a pair
    always reads in one unit: '79 s instead of 155 s', never '79 s instead of 3 min'."""
    sec = max(1.0, float(sec))
    big = max(sec, float(unit_of or 0))
    return f"{int(round(sec))} s" if big < 600 else f"{max(1, int(round(sec / 60.0)))} min"


def moment(*, took: float, cls: str, frames: int, fits: bool, ram_gb: float) -> dict | None:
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
    if took - pro_sec < MOMENT_MIN_SAVED_SEC:
        return None
    return {"pro_sec": round(pro_sec, 1), "saved_sec": round(took - pro_sec, 1),
            "text": moment_text("ltx-fast-draft",
                                pro=fmt_secs(pro_sec, took), free=fmt_secs(took))}


MOMENT_FALLBACK = "Pro would have made this clip in about {pro} instead of {free}, with Fast draft. Pro keeps Phosphene free."


def moment_text(perk_id: str, *, pro: str, free: str) -> str:
    """The perk's own moment line from pro_perks.json, with this clip's two times filled in."""
    t = pro_perks.moment(perk_id) or MOMENT_FALLBACK
    try:
        return t.format(pro=pro, free=free)
    except (KeyError, IndexError, ValueError):
        return MOMENT_FALLBACK.format(pro=pro, free=free)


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
    std_on = bool(allow_standard and fast_720_enabled())
    hi_on = bool(allow_1080 and fast_1080_enabled())
    qualities = list(QUALITIES)
    if std_on:
        qualities.append("standard")
    if hi_on:
        qualities.append(NATIVE_1080_QUALITY)
    if quality not in qualities or mode not in MODES:
        return False, "Balanced text or picture to video only"
    if added_styles or character or hdr:
        return False, "not with characters or added styles"
    if inspire or (schedule_preset or "") not in ("", "default"):
        return False, "not with Inspire or a speed preset"
    if windows or float(fps) != FPS or not 0 < int(frames) <= MAX_FRAMES:
        return False, "clips up to 10 seconds at 24 fps"
    if quality == NATIVE_1080_QUALITY:
        if int(frames) != NATIVE_1080_FRAMES:
            return False, "1080p clips are 5 seconds only"
        if int(width) != NATIVE_1080_WIDTH or int(height) != NATIVE_1080_HEIGHT:
            return False, "1080p landscape only"
        return True, ""
    if quality == "standard":
        if int(frames) not in STANDARD_FRAMES:
            return False, "Standard 5-second clips only"
        if (int(width), int(height)) not in STANDARD_CANVASES:
            return False, "Standard 1280x704 landscape only"
        if standard_pack is not None and str(standard_pack).strip().lower() not in STANDARD_PACKS:
            return False, "the measured Standard pack only"
        return True, ""
    if int(width) * int(height) > MAX_PIXELS or max(int(width), int(height)) > MAX_SIDE:
        return False, "the Balanced canvas only"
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
