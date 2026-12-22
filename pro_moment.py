"""pro_moment.py - data-driven registry of post-render Pro speed-up lines for finished Free renders.

Every released speed-up in pro_perks.json that applies to a finished Free render is declared as one
data row in LANES (never copied if-blocks), or given a written reason in EXEMPTIONS. The staleness
guard (`staleness_problems()`) fails the test suite if a new speed-up is added to pro_perks.json
without a lane or an exemption, or without measured numbers, receipts, RAM ranges, and translations
across all 12 locales.

Pure and stdlib-only (plus pro_perks, pro_speed, pro_speedup, ram_limits); no engine import needed.
"""
from __future__ import annotations

import math
import re
from pathlib import Path
from typing import Callable

import pro_perks
import pro_speed
import pro_speedup
from ram_limits import ram_limit

# Python twins of webapp/js/queue.js proHintFmtTime / proHintFmtSaved.
fmt_duration_short = pro_speedup.fmt_duration_short
fmt_saved_words = pro_speedup.fmt_saved_words

REQUIRED_LOCALES: tuple[str, ...] = (
    "ar", "de", "es", "fr", "it", "ja", "ko", "pt", "ru", "tr", "zh-Hans", "zh-Hant",
)

# Conservative outlier ceiling when no fleet p75 exists for this Mac/engine: allows slower M1/M2
# chips (3-5x slower than the 64 GB M4 Max baseline) while rejecting stalled/sleeping-Mac spikes.
MAX_OUTLIER_MULT = 8.0

# Released speed-ups in pro_perks.json that deliberately have NO post-render speed-up note, with reason.
EXEMPTIONS: dict[str, str] = {
    "h3-second-take": (
        "Saves only 17.8 s on 64 GB (below the 20 s minimum saving floor), explicitly promises no "
        "customer time in pro_perks.json, and applies only when re-rendering the exact same prompt "
        "and start picture."
    ),
    "h3-p1-small-macs": (
        "Post-render Pro moment for streamed Hailuo H3 High Speed Fast on 16 to 35 GB Macs is already "
        "covered by lane h3_high_fast_5s via h3-p1; this row exists for small-Mac What's New copy."
    ),
    "ltx-pro-24gb": (
        "Post-render Pro moment for streamed 720p LTX on 24 GB Macs is already covered by lane "
        "ltx_small_mac_720_5s via ltx-pro-small-macs; this row exists for 24 GB What's New copy."
    ),
}

# Declarative lane table, evaluated in priority order. Each entry describes the exact measured
# shape (resolution, length, quality/tier, mode) and Mac RAM class with a cited receipt in
# pro_perks.json. Ratios are never carried across shapes or outside the measured RAM range.
LANES: tuple[dict, ...] = (
    # ---- LTX-2.5 -----------------------------------------------------------------------------
    {
        "id": "ltx_small_mac_720_5s",
        "perk_id": "ltx-pro-small-macs",
        "engine": "ltx",
        "modes": ("i2v", "i2v_clean_audio"),
        "qualities": ("standard",),
        "frames": 121,
        "canvas": "720p_landscape",
        "streamed": True,
        "min_ram_gate": "ltx.streamed_standard_pro",
        "ltx_packs": ("q4",),
        "plain_ltx": True,
        "row_key": "streamed_720p",
        "show_perk_note": False,
    },
    {
        "id": "ltx_small_mac_5s",
        "perk_id": "ltx-pro-small-macs",
        "engine": "ltx",
        "modes": ("t2v", "i2v", "i2v_clean_audio"),
        "qualities": ("balanced", "standard"),
        "frames": 121,
        "canvas": "576p_landscape",
        "streamed": True,
        "min_ram_gate": "ltx.streamed_plain_pro",
        "ltx_packs": ("q4",),
        "plain_ltx": True,
        "row_key": None,
        "show_perk_note": True,
    },
    {
        "id": "ltx_faster_768_10s",
        "perk_id": "ltx-faster",
        "engine": "ltx",
        "modes": ("t2v", "i2v", "i2v_clean_audio"),
        "qualities": ("balanced", "standard"),
        "frames": 241,
        "canvas": "448p_landscape",
        "streamed": True,
        "min_ram_gate": "install.ltx_speedup",
        "ltx_packs": ("q4",),
        "plain_ltx": True,
        "row_key": "streamed_768_10s",
        "show_perk_note": True,
    },
    {
        "id": "ltx_standard_720_5s",
        "perk_id": "ltx-standard",
        "engine": "ltx",
        "modes": ("i2v", "i2v_clean_audio"),
        "qualities": ("standard",),
        "frames": 121,
        "canvas": "720p_landscape",
        "streamed": False,
        "min_ram_gate": "ltx.standard",
        "ltx_packs": ("q4",),
        "plain_ltx": True,
        "row_key": None,
        "show_perk_note": True,
    },
    {
        "id": "ltx_fast_draft_5s",
        "perk_id": "ltx-fast-draft",
        "engine": "ltx",
        "modes": ("t2v", "i2v", "i2v_clean_audio"),
        "qualities": ("balanced",),
        "frames": 121,
        "canvas": "576p_landscape",
        "streamed": False,
        "min_ram_gate": "ltx.fast_draft",
        "ltx_packs": None,
        "plain_ltx": True,
        "row_source": "fast_draft",
        "show_perk_note": True,
    },
    {
        "id": "ltx_faster_5s",
        "perk_id": "ltx-faster",
        "engine": "ltx",
        "modes": ("t2v", "i2v", "i2v_clean_audio"),
        "qualities": ("standard", "balanced"),
        "frames": 121,
        "canvas": "576p_landscape",
        "streamed": False,
        "min_ram_gate": "install.ltx_speedup",
        "ltx_packs": None,
        "plain_ltx": True,
        "row_key": None,
        "show_perk_note": True,
    },
    # ---- Hailuo H3 video ---------------------------------------------------------------------
    {
        "id": "h3_flex_turbo_high_5s",
        "perk_id": "h3-flex-turbo-high",
        "engine": "h3",
        "modes": ("i2v",),
        "qualities": ("high",),
        "h3_lengths": ("5s",),
        "frames": 124,
        "canvas": "h3_high_landscape",
        "h3_speed": "flex_turbo",
        "min_ram_gate": "install.hp3",
        "h3_packs": (None, "small"),
        "plain_h3": True,
        "row_key": None,
        "show_perk_note": True,
    },
    {
        "id": "h3_high_fast_5s",
        "perk_id": "h3-p1",
        "engine": "h3",
        "modes": ("i2v",),
        "qualities": ("high",),
        "h3_lengths": ("5s",),
        "frames": 124,
        "canvas": "h3_high_landscape",
        "h3_speed": "fast",
        "min_ram_gate": "install.hp1",  # receipt:ramc-fit-50d32b2f4269 (16 GB streamed squeeze exact)
        "streamed_below_ram_gate": "h3.high_i2v",  # 36 GB: pack stops hp1 streaming at 36 GB
        "resident_ram_gate": "h3.fast_hd",  # 48 GB: resident hp1 floor
        "h3_packs": (None,),
        "plain_h3": True,
        "row_key": None,
        "show_perk_note": False,
    },
    {
        "id": "h3_high_i2v_5s",
        "perk_id": "h3-faster",
        "engine": "h3",
        "modes": ("i2v",),
        "qualities": ("high",),
        "h3_lengths": ("5s",),
        "frames": 124,
        "canvas": "h3_high_landscape",
        "h3_speed": "best",
        "min_ram_gate": "h3.high_i2v",
        "h3_packs": (None,),
        "plain_h3": True,
        "row_key": None,
        "show_perk_note": False,
    },
    # ---- Image engines -----------------------------------------------------------------------
    {
        "id": "ming_design_4mp",
        "perk_id": "ming-design-faster-high",
        "engine": "ming",
        "modes": ("image",),
        "tiers": ("high",),
        "image_count": 1,
        "min_ram_gate": "ming.pro",
        "row_key": None,
        "show_perk_note": True,
    },
    {
        "id": "ming_design_1mp",
        "perk_id": "ming-design-faster",
        "engine": "ming",
        "modes": ("image",),
        "tiers": ("standard",),
        "image_count": 1,
        "min_ram_gate": "ming.pro",
        "row_key": None,
        "show_perk_note": True,
    },
    {
        "id": "h3_image_repeat",
        "perk_id": "h3-image-keep",
        "engine": "h3image",
        "modes": ("image",),
        "tiers": ("draft", "standard"),
        "image_count": 1,
        "min_ram_gate": "h3image.keep",
        "repeat_flag": "repeat_h3image",
        "row_key_by_tier": {"draft": None, "standard": "standard"},
        "show_perk_note": True,
    },
    {
        "id": "ph3_image_fast",
        "perk_id": "ph3-image-fast-pro",
        "engine": "ph3image",
        "modes": ("image",),
        "tiers": ("fast",),
        "image_count": 1,
        "min_ram_gb": 32.0,
        "repeat_flag": "repeat_ph3image",
        "row_key": None,
        "show_perk_note": True,
    },
)

LANE_IDS: frozenset[str] = frozenset(l["id"] for l in LANES)
LANE_BY_ID: dict[str, dict] = {l["id"]: l for l in LANES}

_H3_WORD_RE = re.compile(r"\bh3\b", re.I)


def _safe_int(v, default: int = 0) -> int:
    try:
        return int(v)
    except (TypeError, ValueError):
        return default


def _safe_float(v, default: float = 0.0) -> float:
    try:
        f = float(v)
        return f if math.isfinite(f) else default
    except (TypeError, ValueError):
        return default


def _normalize_engine_and_tier(params: dict) -> tuple[str, str]:
    """Resolve canonical engine ('ltx', 'h3', 'ming', 'h3image', 'ph3image', ...) and image tier."""
    mode = str(params.get("mode") or "").strip().lower()
    raw_engine = str(params.get("engine") or "").strip().lower()
    override = str(params.get("engine_override") or "").strip().lower()
    if mode == "image":
        if raw_engine == "ming" or override.startswith("ming_"):
            tier = str(params.get("ming_tier") or params.get("tier") or "").strip().lower()
            if not tier:
                tier = "high" if override == "ming_high_inline" else "standard"
            return "ming", tier
        if raw_engine == "h3image" or override.startswith("h3image_"):
            tier = str(params.get("h3image_tier") or params.get("tier") or "").strip().lower()
            if not tier and override.startswith("h3image_") and override.endswith("_inline"):
                tier = override[len("h3image_"):-len("_inline")]
            return "h3image", tier
        if raw_engine == "ph3image" or override.startswith("ph3image_"):
            tier = str(params.get("ph3image_tier") or params.get("tier") or "").strip().lower()
            if not tier:
                if override == "ph3image_fast_inline":
                    tier = "fast"
                elif override == "ph3image_draft_inline":
                    tier = "draft"
                elif override == "ph3image_standard_inline":
                    tier = "standard"
                elif override == "ph3image_inline":
                    tier = "high"
            return "ph3image", tier
        return raw_engine or override or "image", str(params.get("tier") or "").strip().lower()
    return raw_engine or "ltx", ""


def _h3_speed_of(params: dict) -> str:
    if params.get("h3_flex_turbo"):
        return "flex_turbo"
    if params.get("h3_tristep"):
        return "fast"
    if params.get("h3_turbo"):
        return "turbo"
    if params.get("h3_flex"):
        return "flex"
    sampler = str(params.get("h3_sampler") or "").strip().lower()
    if sampler == "flex_turbo":
        return "flex_turbo"
    if sampler == "fast":
        return "fast"
    if sampler in ("turbo", "flex", "fast_draft", "ultra_draft"):
        return sampler
    return "best"


def _canvas_ok(rule: str | None, width: int, height: int) -> bool:
    if not rule:
        return True
    if rule == "448p_landscape":
        return (width, height) == (768, 448)
    if rule == "576p_landscape":
        return (width, height) == (1024, 576)
    if rule == "720p_landscape":
        return (width, height) == (1280, 704)
    if rule == "h3_high_landscape":
        return (width, height) == (1024, 576)
    return False


def _plain_ltx_ok(params: dict, active_model_version: str) -> bool:
    if str(params.get("model_version") or active_model_version) != "ltx25":
        return False
    up = str(params.get("upscale") or "off").strip().lower()
    if up not in ("off", "", "native", "fit_720p"):
        return False
    if up == "fit_720p" and str(params.get("upscale_method") or "lanczos").strip().lower() != "lanczos":
        return False
    if (params.get("loras") or params.get("character_id") or params.get("character_face_lora")
            or params.get("hdr") or params.get("voice_route") or params.get("voice_adapter")
            or params.get("voice_phrases") or params.get("crisper_detail") or params.get("take")):
        return False
    if str(params.get("schedule_preset") or "").strip().lower() not in ("", "default"):
        return False
    if str(params.get("accel") or "off").strip().lower() not in ("", "off"):
        return False
    if str(params.get("temporal_mode") or "native").strip().lower() not in ("", "native"):
        return False
    if str(params.get("long_mode") or "native").strip().lower() not in ("", "native"):
        return False
    fps = _safe_float(params.get("frame_rate") or params.get("fps") or pro_speedup.FPS, 0.0)
    if fps != pro_speedup.FPS:
        return False
    return True


def _plain_h3_ok(params: dict) -> bool:
    if _safe_int(params.get("h3_chain_windows"), 1) != 1:
        return False
    if params.get("loras") or params.get("h3_loras"):
        return False
    if (params.get("h3_references") or params.get("h3_refs")
            or params.get("h3_reference") or params.get("h3_reference2") or params.get("h3_reference3")):
        return False
    if params.get("face_to_keep") or params.get("h3_face_to_keep"):
        return False
    if _safe_int(params.get("h3_steps"), 0) > 0:
        return False
    return True


def _lane_min_ram(lane: dict, perk: dict, speed_doc: dict | None) -> float:
    floors = []
    if lane.get("min_ram_gate"):
        floors.append(float(ram_limit(lane["min_ram_gate"])))
    if lane.get("min_ram_gb"):
        floors.append(float(lane["min_ram_gb"]))
    cond = pro_speed.conditions(lane["perk_id"], perk, speed_doc)
    if cond.get("min_ram_gb"):
        floors.append(float(cond["min_ram_gb"]))
    return max(floors) if floors else 0.0


def _ram_in_measured_range(ram_gb: float, row: dict) -> bool:
    """True only when ram_gb sits inside the measured row's [min_gb, max_gb] range(s)."""
    ranges = row.get("ram_ranges")
    if isinstance(ranges, (list, tuple)) and ranges:
        for rr in ranges:
            if not isinstance(rr, (list, tuple)) or len(rr) != 2:
                continue
            lo = _safe_float(rr[0], 0.0)
            if lo <= 0 or ram_gb < lo:
                continue
            hi_raw = rr[1]
            if hi_raw is None:
                return True
            hi = _safe_float(hi_raw, 0.0)
            if hi > 0 and ram_gb <= hi:
                return True
        return False
    rr = row.get("ram_range")
    if not isinstance(rr, (list, tuple)) or len(rr) != 2:
        return False
    lo = _safe_float(rr[0], 0.0)
    if lo <= 0 or ram_gb < lo:
        return False
    hi_raw = rr[1]
    if hi_raw is not None:
        hi = _safe_float(hi_raw, 0.0)
        if hi <= 0 or ram_gb > hi:
            return False
    return True


def _lane_matches(lane: dict, ctx: dict, perk: dict) -> bool:
    # Distribution check (Mac app vs Pinokio) from the single conditions source of truth.
    cond = pro_speed.conditions(lane["perk_id"], perk, ctx["speed_doc"])
    if cond["mac_app_only"] and not ctx["mac_app"]:
        return False

    if ctx["engine"] != lane["engine"]:
        return False
    if ctx["mode"] not in lane["modes"]:
        return False

    ram_gb = ctx["ram_gb"]
    if ram_gb < _lane_min_ram(lane, perk, ctx["speed_doc"]):
        return False
    stream_below_gate = lane.get("streamed_below_ram_gate")
    res_gate = lane.get("resident_ram_gate")
    if stream_below_gate and res_gate:
        stream_ceiling = float(ram_limit(stream_below_gate))
        res_floor = float(ram_limit(res_gate))
        if ram_gb >= stream_ceiling and ram_gb + 0.5 < res_floor:
            return False

    streamed_req = lane.get("streamed")
    if streamed_req is not None and bool(ctx["low_memory_mac"]) != bool(streamed_req):
        return False

    if lane.get("plain_ltx") and not _plain_ltx_ok(ctx["params"], ctx["active_model_version"]):
        return False
    if lane.get("plain_h3") and not _plain_h3_ok(ctx["params"]):
        return False

    if lane.get("qualities"):
        q = ctx["h3_quality"] if lane["engine"] == "h3" else ctx["quality"]
        if q not in lane["qualities"]:
            return False

    if lane.get("tiers") and ctx["tier"] not in lane["tiers"]:
        return False

    if lane.get("image_count") is not None:
        img_n = _safe_int(ctx["params"].get("n"), 1)
        if img_n != int(lane["image_count"]):
            return False

    if lane.get("h3_lengths") and ctx["h3_length"] not in lane["h3_lengths"]:
        return False

    if lane.get("h3_speed") and ctx["h3_speed"] != lane["h3_speed"]:
        return False

    if lane.get("frames") is not None and ctx["frames"] != int(lane["frames"]):
        return False

    if lane.get("ltx_packs") is not None and ctx["ltx_pack"] not in lane["ltx_packs"]:
        return False

    if lane.get("h3_packs") is not None and ctx["h3_pack"] not in lane["h3_packs"]:
        return False

    if not _canvas_ok(lane.get("canvas"), ctx["width"], ctx["height"]):
        return False

    # Repeat-only image speed-ups (evidence is repeat-only, never first picture).
    rep_flag = lane.get("repeat_flag")
    if rep_flag and not ctx.get(rep_flag):
        return False

    return True


def _measured_row(lane: dict, ctx: dict, perks_path: Path | None = None) -> dict | None:
    """Locate the measured row in pro_perks.json for this lane and tier."""
    pid = lane["perk_id"]
    rows = pro_perks.rows(pid, perks_path)
    if not isinstance(rows, dict):
        return None
    if lane.get("row_source") == "fast_draft":
        cls = pro_speedup.mac_class(ctx["low_memory_mac"])
        target = rows.get(cls)
        return target if isinstance(target, dict) else None
    row_key = lane.get("row_key")
    if lane.get("row_key_by_tier"):
        row_key = lane["row_key_by_tier"].get(ctx["tier"])
    target = rows.get(row_key) if row_key else rows
    return target if isinstance(target, dict) else None


def _measured_evidence(lane: dict, ctx: dict, perk: dict, perks_path: Path | None = None) -> tuple[float, float, str] | None:
    """Return (free_s, pro_s, receipt) from measured data with a cited receipt and RAM range, or None."""
    row = _measured_row(lane, ctx, perks_path)
    if not isinstance(row, dict):
        return None
    receipt = str(row.get("receipt") or "").strip()
    if not receipt:
        return None
    if not _ram_in_measured_range(ctx["ram_gb"], row):
        return None
    row_frames = _safe_int(row.get("frames"), 0)
    if row_frames and row_frames != ctx["frames"]:
        return None

    # Prefer an exact (chip, ram, perk) measured row from pro-speed.json when available for this lane.
    pid = lane["perk_id"]
    row_key = lane.get("row_key")
    if lane.get("row_key_by_tier"):
        row_key = lane["row_key_by_tier"].get(ctx["tier"])
    speed_doc = ctx.get("speed_doc")
    if row_key is None and lane.get("row_source") != "fast_draft" and isinstance(speed_doc, dict):
        chip = ctx["chip"]
        ram_i = int(round(ctx["ram_gb"]))
        for r in speed_doc.get("rows") or ():
            if (isinstance(r, dict) and r.get("kind") == "measured"
                    and r.get("perk") == pid and r.get("chip") == chip and r.get("ram") == ram_i):
                fs, ps = _safe_float(r.get("free_s"), 0.0), _safe_float(r.get("pro_s"), 0.0)
                if fs > ps > 0:
                    return fs, ps, receipt

    free_s = _safe_float(row.get("free_s"), 0.0)
    pro_s = _safe_float(row.get("pro_s"), 0.0)
    if not (free_s > pro_s > 0):
        return None
    return free_s, pro_s, receipt


def _clean_perk_note(lane: dict, perk: dict, lang: str | None) -> str:
    """Small muted public feature name (e.g. 'Faster Flex Turbo at High'), never bare 'H3' or internals."""
    if not lane.get("show_perk_note"):
        return ""
    name = pro_perks._word(perk, "name", lang).strip()
    if not name or _H3_WORD_RE.search(name):
        return ""
    if "—" in name:
        return ""
    return name


def match_job(
    job: dict,
    edition: str,
    chip: str,
    ram_gb: float,
    *,
    low_memory_mac: bool,
    mac_app: bool,
    fleet_p75_sec: float | None = None,
    ltx_pack: str = "q4",
    h3_pack: str | None = None,
    repeat_h3image: bool = False,
    repeat_ph3image: bool = False,
    speed_doc: dict | None = None,
    active_model_version: str = "ltx25",
    lang: str | None = None,
    perks_path: Path | None = None,
    availability: Callable[[dict, dict], bool] | dict | None = None,
) -> dict | None:
    """Evaluate LANES in order and return structured Pro hint dict or None."""
    if edition != "free" or not isinstance(job, dict) or job.get("status") != "done":
        return None
    chip_s = str(chip or "").strip()
    if not chip_s.startswith("M"):
        return None
    took = _safe_float(job.get("elapsed_sec"), 0.0)
    if took <= 0:
        return None
    if fleet_p75_sec and took > 2.0 * float(fleet_p75_sec):
        return None

    p = job.get("params") or {}
    engine, tier = _normalize_engine_and_tier(p)
    # Trust pack stamped on the job itself when present, falling back to host pack.
    eff_h3_pack = p.get("h3_pack") if "h3_pack" in p else h3_pack
    if eff_h3_pack in ("", "full"):
        eff_h3_pack = None
    eff_ltx_pack = str(p.get("ltx_pack") or ltx_pack or "q4").strip().lower()

    ctx = {
        "job": job,
        "params": p,
        "engine": engine,
        "tier": tier,
        "mode": str(p.get("mode") or "").strip().lower(),
        "quality": str(p.get("quality") or "").strip().lower(),
        "h3_quality": str(p.get("h3_quality") or p.get("quality") or "").strip().lower(),
        "h3_length": str(p.get("h3_length") or "").strip().lower(),
        "h3_speed": _h3_speed_of(p),
        "width": _safe_int(p.get("width"), 0),
        "height": _safe_int(p.get("height"), 0),
        "frames": _safe_int(p.get("frames"), 0),
        "chip": chip_s,
        "ram_gb": _safe_float(ram_gb, 0.0),
        "low_memory_mac": bool(low_memory_mac),
        "mac_app": bool(mac_app),
        "ltx_pack": eff_ltx_pack,
        "h3_pack": eff_h3_pack,
        "repeat_h3image": bool(repeat_h3image),
        "repeat_ph3image": bool(repeat_ph3image),
        "speed_doc": speed_doc,
        "active_model_version": active_model_version,
    }

    cls = pro_speedup.mac_class(bool(low_memory_mac))
    for lane in LANES:
        perk = pro_perks.perk(lane["perk_id"], perks_path)
        if not perk or not pro_perks.released(perk):
            continue
        if not _lane_matches(lane, ctx, perk):
            continue
        evidence = _measured_evidence(lane, ctx, perk, perks_path)
        if not evidence:
            continue
        free_s, pro_s, receipt = evidence

        # Real availability check: installed/installable on this Mac, engine compatible, memory fits.
        if callable(availability):
            if not availability(lane, ctx):
                continue
        elif isinstance(availability, dict):
            if availability.get("installed") is False or availability.get("installable") is False:
                continue
            if availability.get("engine_compatible") is False or availability.get("memory_fits") is False:
                continue

        # Outlier guard when fleet p75 is unavailable: never promise huge savings from a stalled run.
        if not fleet_p75_sec and took > MAX_OUTLIER_MULT * free_s:
            continue

        # {free} = this job's real elapsed render time on this Mac;
        # {pro} = {free} * measured Pro/Free ratio (bounded conservatively by published perk ratio).
        ratio = pro_s / free_s
        pub_ratio = _safe_float(perk.get("ratio"), 0.0)
        if lane.get("row_key") is None and not lane.get("row_key_by_tier") and pub_ratio > 1.0:
            ratio = max(ratio, 1.0 / pub_ratio)
        ratio = max(ratio, pro_perks.TIME_RATIO_TODAY.get(lane["perk_id"], 0.0))   # never promise a dead lane's time

        est_pro_sec = took * ratio
        saved_sec = took - est_pro_sec
        if saved_sec < pro_speedup.MOMENT_MIN_SAVED_SEC or est_pro_sec <= 0:
            continue

        tpl = pro_perks.moment(lane["perk_id"], perks_path, lang=lang)
        if not tpl:
            continue
        saved_words = fmt_saved_words(saved_sec, lang=lang)
        try:
            text = tpl.format(
                saved=saved_words,
                pro=fmt_duration_short(est_pro_sec),
                free=fmt_duration_short(took),
            )
        except (KeyError, IndexError, ValueError):
            continue

        return {
            "lane": lane["id"],
            "perk_id": lane["perk_id"],
            "kind": "picture" if ctx["mode"] == "image" else "clip",
            "free_sec": round(took, 1),
            "pro_sec": round(est_pro_sec, 1),
            "saved_sec": round(saved_sec, 1),
            "mac_class": cls,
            "perk_note": _clean_perk_note(lane, perk, lang),
            "receipt": receipt,
            "text": text,
        }
    return None


def staleness_problems(perks_path: Path | None = None) -> list[str]:
    """Fail when any released speed-up in pro_perks.json lacks a lane or written exemption,
    or when any lane lacks valid measured numbers, receipt, RAM range, or 12-locale translations."""
    out: list[str] = []
    all_perks = pro_perks.perks(perks_path)
    by_id = {p["id"]: p for p in all_perks}
    covered = {lane["perk_id"] for lane in LANES}

    # 1. Every released speed-up perk must have a lane OR a written exemption with reason.
    for p in all_perks:
        pid = p["id"]
        if p.get("kind") != "speed-up" or not pro_perks.released(p):
            continue
        if pid not in covered:
            reason = EXEMPTIONS.get(pid, "")
            if not isinstance(reason, str) or len(reason.strip()) < 15:
                out.append(f"{pid}: released speed-up has no pro_moment lane and no written exemption")

    # 2. Every exemption must refer to an existing released speed-up and not also have a lane.
    for pid, reason in EXEMPTIONS.items():
        p = by_id.get(pid)
        if not p:
            out.append(f"exemption {pid}: unknown perk id")
        elif not pro_perks.released(p):
            out.append(f"exemption {pid}: perk is not an active released Pro speed-up")
        if pid in covered:
            out.append(f"exemption {pid}: has both a lane and an exemption")
        if not isinstance(reason, str) or len(reason.strip()) < 15:
            out.append(f"exemption {pid}: reason must be a clear sentence")

    # 3. Every lane must have unique id, valid released speed-up perk, measured row + receipt + ram_range,
    #    and clean 12-locale moment copy.
    seen_ids: set[str] = set()
    forbidden = ("—", "keeps phosphene free", "pro moment", "upsell", "nudge", "unlock", "lora", "sigma")

    def _check_row(lid: str, pid: str, label: str, row) -> None:
        if not (isinstance(row, dict) and _safe_float(row.get("free_s")) > _safe_float(row.get("pro_s")) > 0):
            out.append(f"lane {lid}: missing measured free_s/pro_s on {pid} ({label})")
            return
        if not str(row.get("receipt") or "").strip():
            out.append(f"lane {lid}: missing receipt on {pid} ({label})")
        rr = row.get("ram_range")
        if not isinstance(rr, (list, tuple)) or len(rr) != 2 or _safe_float(rr[0]) <= 0:
            out.append(f"lane {lid}: missing valid ram_range on {pid} ({label})")

    for lane in LANES:
        lid = lane["id"]
        pid = lane["perk_id"]
        if lid in seen_ids:
            out.append(f"lane {lid}: duplicate id")
        seen_ids.add(lid)
        p = by_id.get(pid)
        if not p or p.get("kind") != "speed-up" or not pro_perks.released(p):
            out.append(f"lane {lid}: perk {pid!r} is not a released speed-up")
            continue
        rows = pro_perks.rows(pid, perks_path)
        if lane.get("row_source") == "fast_draft":
            _check_row(lid, pid, "resident", rows.get("resident"))
        elif lane.get("row_key_by_tier"):
            for tname, rkey in lane["row_key_by_tier"].items():
                _check_row(lid, pid, f"tier={tname}", rows.get(rkey) if rkey else rows)
        else:
            rkey = lane.get("row_key")
            _check_row(lid, pid, f"row_key={rkey!r}", rows.get(rkey) if rkey else rows)

        # English + 12-locale moment copy check
        en_mo = p.get("moment")
        if not isinstance(en_mo, str) or "{saved}" not in en_mo:
            out.append(f"lane {lid}: perk {pid} missing English moment template with {{saved}}")
        else:
            low = en_mo.lower()
            for bad in forbidden:
                if bad in low:
                    out.append(f"lane {lid}: perk {pid} English moment contains forbidden phrase {bad!r}")
            if _H3_WORD_RE.search(en_mo):
                out.append(f"lane {lid}: perk {pid} English moment must not mention 'H3'")
        tr = p.get("i18n") if isinstance(p.get("i18n"), dict) else {}
        for lc in REQUIRED_LOCALES:
            loc_mo = (tr.get(lc) or {}).get("moment") if isinstance(tr.get(lc), dict) else None
            if not isinstance(loc_mo, str) or "{saved}" not in loc_mo:
                out.append(f"lane {lid}: perk {pid} missing i18n.{lc}.moment with {{saved}}")
            elif "—" in loc_mo:
                out.append(f"lane {lid}: perk {pid} i18n.{lc}.moment contains em dash")
            elif _H3_WORD_RE.search(loc_mo):
                out.append(f"lane {lid}: perk {pid} i18n.{lc}.moment must not mention 'H3'")

    return out
