"""/image family routes — moved out of the chain (slice 4).

Bodies are verbatim from mlx_ltx_panel.py's do_GET/do_POST chains except
the two mechanical renames the move forces: `self` -> `h`, and panel
globals -> `P.<name>`. See panel/routes_stats.py for the pattern and
panel/__init__.py for why P is assigned rather than imported.
"""
from __future__ import annotations

from functools import wraps
from uuid import uuid4
from urllib.parse import parse_qs, quote as _quote
import json as _json
import re as _re
import threading as _threading

from image_history import LibraryError
from panel import feature_extensions, image_resources
from panel.routes import get, post

P = None  # the running mlx_ltx_panel module; assigned at wiring time

# Live image generation progress state (polled by GET /image/progress for the
# Image Studio 2.0 Canvas Developing Preview HUD).
_IMG_PROG_LOCK = _threading.Lock()
_IMG_PROG: dict = {
    "active": False,
    "engine": "",
    "phase": "",
    "stage": "",
    "step": 0,
    "steps": 0,
    "pct": 0,
    "started_at": 0.0,
    "elapsed_sec": 0.0,
    "eta_sec": None,
    "avg_step_sec": 0.0,
    "last_step_at": 0.0,
    "preview_url": "",
}
# Match ONLY genuine denoising steps (e.g. "step 3/8 (1.42s)", "step 3 of 8", or tqdm "3/8 [00:05<00:08")
# — NEVER file cache/download lines like "[12/12] cached model.safetensors"!
_STEP_RE = _re.compile(r"\bstep\s*(\d+)\s*(?:/|of)\s*(\d+)(?:\s*\(([0-9.]+)s\))?", _re.I)
_TQDM_STEP_RE = _re.compile(r"\b(\d+)\s*/\s*(\d+)\s*\[[0-9:]+<([0-9:]+)")
_IGNORE_PROG_RE = _re.compile(r"\b(?:cached|verified|fetching|checksum|shard|safetensors|tokenizer)\b", _re.I)


#: What a drawing is at. The page says it in the person's language by `stage`; `phase` is the same in English for everybody else.
_STAGES = {"ready": "Getting ready…", "download": "Downloading the model…", "prompt": "Working out the details…", "read": "Reading the picture…",
           "draw": "Drawing…", "finish": "Finishing the picture…", "lift": "Lifting it onto its own layer…", "set": "Putting it into the picture…"}


def _img_at(stage: str, pct: int = 0, eta: int | None = None) -> None:
    """The drawing is at this stage and at least this far. Called with `_IMG_PROG_LOCK` held."""
    _IMG_PROG["stage"] = stage
    st, tot = int(_IMG_PROG.get("step") or 0), int(_IMG_PROG.get("steps") or 0)
    _IMG_PROG["phase"] = f"Drawing · step {st} of {tot}" if stage == "draw" and tot else _STAGES[stage]
    _IMG_PROG["pct"] = max(int(_IMG_PROG.get("pct") or 0), pct)
    if eta is not None:
        _IMG_PROG["eta_sec"] = eta


def _img_prog_start(engine: str) -> None:
    now = P.time.time() if P else 0.0
    with _IMG_PROG_LOCK:
        _IMG_PROG.update({
            "active": True,
            "engine": str(engine or ""),
            "phase": _STAGES["ready"],
            "stage": "ready",
            "step": 0,
            "steps": 0,
            "pct": 4,
            "started_at": now,
            "elapsed_sec": 0.0,
            "eta_sec": None,
            "avg_step_sec": 0.0,
            "last_step_at": 0.0,
            "preview_url": "",
        })


def _img_prog_log(line: str) -> None:
    txt = str(line or "").strip()
    if not txt:
        return
    low = txt.lower()
    if _IGNORE_PROG_RE.search(txt):
        # Ignore weight-verification "[12/12] cached ..." lines so they never fool step progress
        with _IMG_PROG_LOCK:
            if _IMG_PROG["active"] and int(_IMG_PROG.get("pct") or 0) < 10:
                if "fetching" in low or "download" in low:
                    _img_at("download", 6)
        return

    now = P.time.time() if P else 0.0
    m = _STEP_RE.search(txt)
    tm = None if m else _TQDM_STEP_RE.search(txt)
    with _IMG_PROG_LOCK:
        if not _IMG_PROG["active"]:
            return
        cur_pct = int(_IMG_PROG.get("pct") or 0)
        if m:
            st = int(m.group(1) or 0)
            tot = int(m.group(2) or 0)
            dt_str = m.group(3)
            if tot > 0 and st <= tot:
                prev_st = int(_IMG_PROG.get("step") or 0)
                dt = float(dt_str) if dt_str else (
                    (now - float(_IMG_PROG.get("last_step_at") or 0.0))
                    if (_IMG_PROG.get("last_step_at") and st > prev_st) else 0.0
                )
                if dt > 0.05 and dt < 120.0:
                    prev_avg = float(_IMG_PROG.get("avg_step_sec") or 0.0)
                    _IMG_PROG["avg_step_sec"] = dt if prev_avg <= 0 else (prev_avg * 0.65 + dt * 0.35)
                _IMG_PROG["step"] = st
                _IMG_PROG["steps"] = tot
                _IMG_PROG["last_step_at"] = now
                # Honest overall pipeline: 16%..82% for denoising steps (leaving 18% for VAE decode + Pin lift/Snapback)
                step_pct = 16 + int(round((st / float(tot)) * 66.0))
                avg_s = float(_IMG_PROG.get("avg_step_sec") or 0.0)
                _img_at("draw", min(82, step_pct), max(1, int(round((tot - st) * avg_s + 3.5))) if avg_s > 0.05 else None)
        elif tm:
            st = int(tm.group(1) or 0)
            tot = int(tm.group(2) or 0)
            if tot >= 2 and st <= tot:
                _IMG_PROG["step"] = st
                _IMG_PROG["steps"] = tot
                step_pct = 16 + int(round((st / float(tot)) * 66.0))
                eta_parts = (tm.group(3) or "").split(":")
                timed = len(eta_parts) == 2 and all(p.isdigit() for p in eta_parts)
                _img_at("draw", min(82, step_pct), int(eta_parts[0]) * 60 + int(eta_parts[1]) + 3 if timed else None)
        elif "magic" in low or ("prompt" in low and "expand" in low):
            _img_at("prompt", 10)
        elif "encode" in low or "conditioning" in low or ("ref" in low and "encod" in low):
            _img_at("read", 14)
        elif "snapback" in low:
            _img_at("set", 94, 2)
        elif "download" in low:
            _img_at("download", 6)
        elif ("load" in low or "warm" in low) and cur_pct < 16:
            _img_at("ready", 9)
        elif ("vae" in low and "decod" in low) or ("decod" in low and cur_pct >= 55):
            _img_at("finish", 86, 3)


def _img_prog_finish() -> None:
    with _IMG_PROG_LOCK:
        _IMG_PROG["active"] = False
        _IMG_PROG["pct"] = 100
        _IMG_PROG["eta_sec"] = 0
        _IMG_PROG["phase"] = _IMG_PROG["stage"] = ""


@get("/image/agent/schema")
def get_image_agent_schema(h, parsed) -> None:
    _rb = h._read_form_body()
    if _rb is None:
        return
    body, form = _rb
    # Self-serve contract for an LLM agent driving Ideogram 4 layout
    # via POST /image/agent. An agent that reads ONLY this response
    # should be able to compose a valid request: it documents the
    # box model (fractions, top-left origin), every field + its
    # allowed values, the caption rules we enforce, two complete
    # worked examples, and how wait/validate_only behave. No secrets.
    h._json({
        "version": "2.0",
        "description": (
            "Phosphene Image Studio 2.0 Agent Contract — compose, edit, segment, split layers, "
            "erase objects, upscale, inspect metadata, and manage branching Edit Trees locally on Apple Silicon. "
            "POST your generation/edit spec to /image/agent (supports engine='ideogram46', 'z_image_turbo', "
            "or legacy 'ideogram4'; plus pins, mask_path, outpaint, snapback, color_calibrate, loras) or "
            "call the specialized Image Studio 2.0 endpoints listed in image_studio_2_endpoints."
        ),
        "endpoint": {
            "method": "POST",
            "path": "/image/agent",
            "content_type": "application/json",
        },
        "image_studio_2_endpoints": {
            "generate": {
                "method": "POST",
                "path": "/image/generate",
                "doc": "Universal Image Studio 2.0 generation/editing with mask_path, pins (auto-lifted as movable RGBA pin_layers when pin_to_layer=true), outpaint, Universal Snapback + CIE-Lab calibration, style loras, Edit Tree recording, z_image_turbo_inline, and user-acknowledged community_mflux.",
            },
            "segment": {
                "method": "POST",
                "path": "/image/segment",
                "doc": "1-click local Auto-Select Subject/Background (Apple Vision ANE) or multi-point +/- click-anything (SAM 2.1 Apache-2.0) producing a grayscale mask and halo-free RGBA PNG cutout.",
                "fields": ["path", "mode (subject|background|point)", "point [x,y]", "points [{x,y,positive}]", "feather", "decontaminate", "record_tree", "tree_id", "parent_id", "label"],
            },
            "split_layers": {
                "method": "POST",
                "path": "/image/split_layers",
                "doc": "1-click Layer Split: extracts every foreground subject as an RGBA layer (Apple Vision) plus a LaMa MPS inpainted background.",
                "fields": ["path", "decontaminate"],
            },
            "extract_layer": {
                "method": "POST",
                "path": "/image/extract_layer",
                "doc": "Pop any masked or clicked object (lamp, prop, sign) into its own cropped RGBA layer + LaMa MPS background fill.",
                "fields": ["path", "mask_path", "name", "decontaminate"],
            },
            "inpaint_fast": {
                "method": "POST",
                "path": "/image/inpaint_fast",
                "doc": "1-click local neural Erase Object (LaMa Apache-2.0 on Apple MPS).",
                "fields": ["path", "mask_path", "record_tree", "tree_id", "parent_id", "label"],
            },
            "upscale": {
                "method": "POST",
                "path": "/image/upscale",
                "doc": "Fast local 2x image upscaler (Real-ESRGAN MPS when installed, Lanczos fallback), preserving RGBA alpha and PNG metadata.",
                "fields": ["path", "scale (2)", "mode (fast)", "record_tree", "tree_id", "parent_id"],
            },
            "tree_get": {
                "method": "GET",
                "path": "/image/tree",
                "doc": "List recent non-destructive branching Image Edit Trees, or fetch one with ?id=<tree_id>.",
            },
            "tree_post": {
                "method": "POST",
                "path": "/image/tree",
                "doc": "Record a new version or branch node in the Image Studio Edit Tree.",
                "fields": ["path", "label", "op", "tree_id", "parent_id", "rgba"],
            },
            "metadata": {
                "method": "POST",
                "path": "/image/metadata",
                "doc": "Read embedded Phosphene PNG chunk or sidecar metadata (prompt, engine, seed, aspect, snapback).",
                "fields": ["path"],
            },
            "tools_status": {
                "method": "GET",
                "path": "/image/tools/status",
                "doc": "Report local readiness of Apple Vision ANE, MPS, LaMa, SAM 2.1, Real-ESRGAN, and warm image workers.",
            },
            "tools_download": {
                "method": "POST",
                "path": "/image/tools/download",
                "doc": "User-approved install of verified permissive local image tools (lama, sam2, realesrgan_x2).",
                "fields": ["tool"],
            },
            "community_models": {
                "method": "GET",
                "path": "/image/community_models",
                "doc": "Search independent third-party Hugging Face MLX models (?q=&family=&limit=). Phosphene does not host, verify, or endorse third-party weights.",
            },
        },
        "engines": {
            "ideogram4": {
                "doc": "Legacy Ideogram 4 layout (scene + boxes required; text-only).",
                "qualities": list(P.ideogram_caption.VALID_QUALITY),
                "aspects": list(P.ideogram_caption.VALID_ASPECT),
                "licence_key": "ideogram4",
            },
            "ideogram46": {
                "doc": (
                    "Ideogram 4.6 Dev (Free, local MLX). Accepts EITHER a plain-language "
                    "'prompt' OR 'scene' + 'boxes' layout, plus optional 1-4 'refs' image "
                    "paths for single/multi-ref editing and multi-turn edit chains (pass "
                    "the previous render's path as refs[0]), plus optional pins, mask_path, "
                    "outpaint, and Universal Snapback."
                ),
                "sizes": ["standard", "high", "ultra"],
                "size_notes": {
                    "standard": "1 MP (e.g. 1024x1024, 1344x768). Default. ~84s (12 steps) / ~57s (draft=true, 8 steps) on M4 Max 64 GB; fits 16 GB Macs.",
                    "high": "2 MP (e.g. 1536x1536, 1920x1088). ~3m 33s (12 steps) / ~2m 22s (draft=true) on M4 Max 64 GB; fits 16 GB Macs.",
                    "ultra": "4K (3840x2160 ~21 min on M4 Max 64 GB; 16 MP 4096x4096 open with estimated time). Needs 24 GB+ Mac.",
                },
                "aspects": ["match", "1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "21:9", "2:1", "1:2", "4:1", "1:4", "6:1", "1:6"],
                "default_steps": int(P.IDEOGRAM46_STEPS),
                "draft_steps": int(P.IDEOGRAM46_DRAFT_STEPS),
                "max_refs": int(P.IDEOGRAM46_MAX_REFS),
                "magic_prompt": "Local Qwen3-VL prompt expansion (returns rewritten prompt in response). Default true for plain prompts when Magic Prompt weights are installed.",
                "snapback": "Keeps unedited pixels exact across multi-turn edit chains, masked inpaints, and outpaints. Default true when refs/mask/outpaint are passed.",
                "licence_key": P.IDEOGRAM46_LICENCE_KEY,
                "install_route": "POST /image/ideogram46/install",
            },
            "z_image_turbo": {
                "doc": "Z-Image-Turbo 4-bit (Apache-2.0, fast 9-step local MLX text-to-image, ~5.9 GB). Supports optional style LoRAs.",
                "engine_override": "z_image_turbo_inline",
                "aspects": ["16:9", "1:1", "9:16", "4:3", "3:4", "21:9"],
                "steps": 9,
                "loras": True,
            },
        },
        "spec_schema": {
            "engine": {
                "type": "string", "required": False, "default": "ideogram4",
                "enum": ["ideogram4", "ideogram46", "ideogram46_high", "ideogram46_ultra", "z_image_turbo"],
                "doc": "Which image engine to run. Use 'ideogram46' for Ideogram 4.6 Dev or 'z_image_turbo' for Z-Image-Turbo 4-bit.",
            },
            "prompt": {
                "type": "string", "required": False,
                "doc": "Plain-language prompt or edit instruction (Ideogram 4.6 Dev or Z-Image-Turbo). "
                       "For Ideogram 4.6 Dev, use EITHER 'prompt' OR 'scene'+'boxes'.",
            },
            "size": {
                "type": "string", "required": False, "default": "standard",
                "enum": ["standard", "high", "ultra", "4k"],
                "doc": "Ideogram 4.6 Dev only: output resolution tier (alias: 'tier'). Never defaults to 4K.",
            },
            "refs": {
                "type": "array", "required": False, "default": [],
                "doc": "Ideogram 4.6 Dev only: 0-4 local image paths (alias: 'reference_images'). "
                       "For edit chains, pass the previous render's returned path as refs[0].",
            },
            "mask_path": {
                "type": "string", "required": False,
                "doc": "Image Studio 2.0: optional grayscale mask PNG path (white=edit, black=keep) for brush/auto-select inpainting with Universal Snapback.",
            },
            "pins": {
                "type": "array", "required": False, "default": [],
                "doc": "Image Studio 2.0: optional Click-to-Pin localized edit markers [{x, y, text}] (x/y in 0-100% or 0-1 fraction).",
            },
            "outpaint": {
                "type": "object", "required": False,
                "doc": "Image Studio 2.0: optional pixel margins {left, top, right, bottom} to expand refs[0] outward before generating.",
            },
            "magic_prompt": {
                "type": "boolean", "required": False,
                "doc": "Ideogram 4.6 Dev only: expand plain prompts locally via Qwen3-VL and return the rewritten prompt. "
                       "Defaults to true for plain-language prompts (false for scene+boxes layouts) when Magic Prompt weights are present.",
            },
            "magic_prompt_text": {
                "type": "string", "required": False,
                "doc": "Ideogram 4.6 Dev only: optional pre-edited Magic Prompt text to render directly.",
            },
            "snapback": {
                "type": "boolean", "required": False, "default": True,
                "doc": "Universal Snapback: keep untouched pixels exact across multi-turn edits, masked inpaints, and outpaints (default true).",
            },
            "color_calibrate": {
                "type": "boolean", "required": False, "default": True,
                "doc": "Image Studio 2.0: apply CIE-Lab border-ring colour calibration alongside Snapback (default true).",
            },
            "mask_feather": {
                "type": "number", "required": False, "default": 24.0,
                "doc": "Image Studio 2.0: soft feather radius in pixels around mask boundaries (0..120, default 24).",
            },
            "loras": {
                "type": "array", "required": False, "default": [],
                "doc": "Image Studio 2.0: optional style LoRAs [{path, scale}] for mflux engines (e.g. z_image_turbo).",
            },
            "draft": {
                "type": "boolean", "required": False, "default": False,
                "doc": "Ideogram 4.6 Dev only: Quick draft (8 steps instead of 12, about a third faster).",
            },
            "steps": {
                "type": "integer", "required": False, "default": 12,
                "doc": "Ideogram 4.6 Dev only: explicit step count (overrides draft; default 12, Quick draft 8).",
            },
            "scene": {
                "type": "string", "required": "for ideogram4 or layout mode",
                "doc": "Overall background / setting / mood of the whole image. "
                       "This becomes the caption background — describe the world, "
                       "not the text. e.g. 'A moody vintage travel poster of a "
                       "mountain lake at golden hour, warm muted palette'.",
            },
            "boxes": {
                "type": "array", "required": "for ideogram4 or layout mode",
                "doc": "List of placed elements (text and/or objects). May be "
                       "empty for a pure-scene render. Each item is a box object "
                       "(see box_schema). Max 6 TEXT boxes; object boxes are "
                       "uncapped but keep layouts legible.",
                "item": "box",
            },
            "render": {
                "type": "string", "required": False, "default": "design",
                "enum": list(P.ideogram_caption.VALID_RENDER),
                "doc": "'design' = graphic/poster/vector look (strong typography). "
                       "'photo' = photographic look. Affects the high-level "
                       "description the model receives.",
            },
            "aspect": {
                "type": "string", "required": False, "default": "16:9",
                "enum": list(P.ideogram_caption.VALID_ASPECT),
                "doc": "Frame aspect ratio. 16:9=1280x720, 1:1=1024x1024, "
                       "9:16=720x1280, 4:3=1024x768, 3:4=768x1024, 21:9=1280x544.",
            },
            "quality": {
                "type": "string", "required": False, "default": "turbo",
                "enum": list(P.ideogram_caption.VALID_QUALITY),
                "doc": "Sampler effort. 'turbo' (12 steps, fastest), "
                       "'default' (20 steps), 'quality' (48 steps, slowest/best).",
            },
            "n": {
                "type": "integer", "required": False, "default": 1,
                "min": 1, "max": 4,
                "doc": "How many candidate images to render (1-4).",
            },
            "seed": {
                "type": "integer", "required": False, "default": -1,
                "doc": "Fixed seed for reproducibility; -1 (or omit) = random. "
                       "For n>1 the server uses seed, seed+1, ... per candidate.",
            },
            "validate_only": {
                "type": "boolean", "required": False, "default": False,
                "doc": "If true, do NOT render — return the built caption + any "
                       "warnings so you can inspect/iterate cheaply.",
            },
            "wait": {
                "type": "boolean", "required": False, "default": True,
                "doc": "If true (default), block until the render finishes and "
                       "return image paths/urls. If false, enqueue and return "
                       "immediately with queued:true.",
            },
            "box_schema": {
                "type": {
                    "type": "string", "required": True,
                    "enum": list(P.ideogram_caption.VALID_TYPES),
                    "doc": "'text' renders literal words; 'object' renders a "
                           "described thing in that region.",
                },
                "x": {"type": "number", "required": True, "min": 0, "max": 1,
                      "doc": "Left edge as a fraction of frame width (0=left)."},
                "y": {"type": "number", "required": True, "min": 0, "max": 1,
                      "doc": "Top edge as a fraction of frame height (0=top)."},
                "w": {"type": "number", "required": True, "min": 0, "max": 1,
                      "doc": "Width as a fraction of frame width. x+w must be <= 1."},
                "h": {"type": "number", "required": True, "min": 0, "max": 1,
                      "doc": "Height as a fraction of frame height. y+h must be <= 1."},
                "text": {"type": "string", "required": "for type=text",
                         "doc": "The literal words to render. Required for text "
                                "boxes; empty text boxes are dropped."},
                "desc": {"type": "string", "required": "for type=object",
                         "doc": "What to render. REQUIRED for object boxes. "
                                "Optional for text boxes — when given it overrides "
                                "the auto-generated style/align/color description."},
                "style": {"type": "string", "required": False, "default": "headline",
                          "enum": list(P.ideogram_caption.VALID_STYLES),
                          "doc": "Text-only. Typographic feel: headline/subhead/"
                                 "body/caps/script/serif."},
                "align": {"type": "string", "required": False, "default": "center",
                          "enum": list(P.ideogram_caption.VALID_ALIGN),
                          "doc": "Text-only. left/center/right."},
                "color": {"type": "string", "required": False, "default": "#FFFFFF",
                          "doc": "Text-only. Hex #RRGGBB (any case; normalized to "
                                 "uppercase). Bad values fall back to #FFFFFF."},
            },
        },
        "caption_rules_summary": [
            "Coordinates are fractions in [0,1] with a top-left origin; "
            "internally each box becomes a bbox [y_min,x_min,y_max,x_max] of "
            "row-first integers in 0..1000 (you never write this yourself).",
            "At most 6 text boxes. Object boxes carry a required desc.",
            "Each text box gets one color (#RRGGBB, uppercased). Boxes that "
            "extend past the frame edge (x+w>1 or y+h>1) are clamped — a warning "
            "is returned.",
            "Heavily overlapping boxes (>40% of the smaller box) get a warning "
            "but still render.",
            "Empty text boxes are silently dropped from the final caption.",
        ],
        "examples": [
            {
                "name": "16:9 poster — 2 text + 1 object",
                "request": {
                    "scene": "A moody vintage travel poster of a mountain lake at "
                             "golden hour, warm muted palette",
                    "render": "design",
                    "aspect": "16:9",
                    "quality": "turbo",
                    "n": 1,
                    "boxes": [
                        {"type": "text", "x": 0.08, "y": 0.08, "w": 0.84, "h": 0.18,
                         "text": "LAKE DISTRICT", "style": "headline",
                         "align": "center", "color": "#F5C518"},
                        {"type": "text", "x": 0.30, "y": 0.80, "w": 0.40, "h": 0.10,
                         "text": "Est. 1951", "style": "serif",
                         "align": "center", "color": "#FFFFFF"},
                        {"type": "object", "x": 0.55, "y": 0.32, "w": 0.35, "h": 0.42,
                         "desc": "A small wooden canoe drifting on the still lake"},
                    ],
                },
                "built_caption": P.ideogram_caption.build_caption({
                    "scene": "A moody vintage travel poster of a mountain lake at "
                             "golden hour, warm muted palette",
                    "render": "design",
                    "boxes": [
                        {"type": "text", "x": 0.08, "y": 0.08, "w": 0.84, "h": 0.18,
                         "text": "LAKE DISTRICT", "style": "headline",
                         "align": "center", "color": "#F5C518"},
                        {"type": "text", "x": 0.30, "y": 0.80, "w": 0.40, "h": 0.10,
                         "text": "Est. 1951", "style": "serif",
                         "align": "center", "color": "#FFFFFF"},
                        {"type": "object", "x": 0.55, "y": 0.32, "w": 0.35, "h": 0.42,
                         "desc": "A small wooden canoe drifting on the still lake"},
                    ],
                }),
            },
            {
                "name": "9:16 label — single headline on a clean background",
                "request": {
                    "scene": "A minimalist product label, soft off-white paper "
                             "texture, centered composition",
                    "render": "design",
                    "aspect": "9:16",
                    "quality": "default",
                    "n": 1,
                    "boxes": [
                        {"type": "text", "x": 0.10, "y": 0.42, "w": 0.80, "h": 0.16,
                         "text": "COLD BREW", "style": "caps",
                         "align": "center", "color": "#0A0A0A"},
                    ],
                },
                "built_caption": P.ideogram_caption.build_caption({
                    "scene": "A minimalist product label, soft off-white paper "
                             "texture, centered composition",
                    "render": "design",
                    "boxes": [
                        {"type": "text", "x": 0.10, "y": 0.42, "w": 0.80, "h": 0.16,
                         "text": "COLD BREW", "style": "caps",
                         "align": "center", "color": "#0A0A0A"},
                    ],
                }),
            },
            {
                "name": "Ideogram 4.6 Dev — plain-language poster with Magic Prompt",
                "request": {
                    "engine": "ideogram46",
                    "prompt": 'A bold Swiss modernist poster reading "PHOSPHENE" in white grotesque lettering over deep cobalt blue with a terracotta circle.',
                    "size": "standard",
                    "aspect": "3:4",
                    "magic_prompt": True,
                    "draft": False,
                    "seed": 42,
                    "wait": True,
                },
            },
            {
                "name": "Ideogram 4.6 Dev — edit chain turn (previous result as refs[0] with Snapback)",
                "request": {
                    "engine": "ideogram46",
                    "prompt": 'In image 1, change the terracotta circle to brushed gold and add a small bottom line reading "OPEN SOURCE". Keep the cobalt background and headline unchanged.',
                    "refs": ["/path/to/previous/output.png"],
                    "aspect": "match",
                    "snapback": True,
                    "magic_prompt": False,
                    "seed": 42,
                    "wait": True,
                },
            },
            {
                "name": "Image Studio 2.0 — localized pin + mask edit with Universal Snapback",
                "request": {
                    "engine": "ideogram46",
                    "prompt": "Evening train dining car",
                    "refs": ["/path/to/frame.png"],
                    "mask_path": "/path/to/segment_mask.png",
                    "pins": [{"x": 48, "y": 70, "text": "change coat to deep burgundy velvet"}],
                    "snapback": True,
                    "color_calibrate": True,
                    "wait": True,
                },
            },
            {
                "name": "Z-Image-Turbo — fast 9-step local T2I with optional style LoRA",
                "request": {
                    "engine": "z_image_turbo",
                    "prompt": "Sunlit ceramic studio with terracotta vessels on rough oak shelves, 35mm film grain",
                    "aspect": "16:9",
                    "loras": [{"path": "/path/to/style.safetensors", "scale": 0.8}],
                    "wait": True,
                },
            },
        ],
        "usage_notes": {
            "validate_only": "POST with validate_only:true to get {ok, caption, "
                             "issues} back without rendering — use it to iterate on "
                             "a layout for free. issues is a list of human-readable "
                             "warnings; an empty list means the spec is clean.",
            "wait_true": "Default. The request blocks until the render completes "
                         "(or fails/times out) and returns {ok, caption, images:"
                         "[{path,url}], seconds}. Open each url on this same host to "
                         "view the PNG.",
            "wait_false": "Returns 202 {ok, queued:true, caption, where_results_land} "
                          "immediately; the job runs on the panel's queue and the "
                          "results appear in the panel's Recent tab / library.",
            "busy": "If the GPU is busy with another render or training job, a "
                    "wait:true request waits in the queue. Renders are serialized; "
                    "expect to wait behind any in-flight job.",
            "render_times_per_image": {
                "turbo": "~12-step sampler; fastest. Seconds-to-low-minutes per "
                         "image after a one-time model load (first call also pays "
                         "the cold model load).",
                "default": "~20-step sampler; moderate.",
                "quality": "~48-step sampler; slowest, highest fidelity.",
                "note": "Wall time = one-time model cold-load + n × per-image "
                        "sampler time. The first Ideogram render after panel start "
                        "is slower because the weights load once.",
            },
            "timeout": "A wait:true render gives up after 25 minutes and returns an "
                       "error; the job may still complete on the queue.",
        },
    })


@get("/image/engine_status")
def get_image_engine_status(h, parsed) -> None:
    # Per-engine cache + wall-time data for the Image Studio's status
    # pill + Generate button label. The Studio polls this on entry +
    # whenever the user picks a different engine so the user can see
    # at a glance whether the chosen engine's weights are local or
    # need a fresh download. Bundled-mflux engines (flux2-klein-4b,
    # flux2-klein-base-4b) ship inside the panel venv — flagged
    # "ready" without a cache check.
    #
    # Per-image seconds are best-effort defaults pulled from the
    # engine option labels in the Studio dropdown so the wall-time
    # estimate matches the user-facing copy.
    try:
        # (engine_override, repo_id_or_none, est_dl_gb, sec_per_image,
        #  cold_start_sec). sec_per_image is the steady-state denoise
        # PER candidate. cold_start_sec is the one-time subprocess
        # model-load that's paid ONCE per batch, regardless of n.
        # The JS estimator does: total = cold_start + n × sec_per_image.
        #
        # All numbers anchored to measured wall-time on M4 Max @ 1024
        # for mflux engines, 2560×1440 for HiDream. mflux subprocess
        # cold loads are not negligible: Qwen-Edit Q6 = ~50s,
        # Qwen-Edit Q8 = ~60s, Flux2 family ~30s, Z-Image-Turbo ~12s.
        # The previous table folded loads into sec_per_image, which
        # made N=1 understate and N=4+ overstate the wall-time. The
        # studio now estimates correctly across all batch sizes.
        ENGINES = [
            # Qwen-Image-Edit-2511 — three-tier ladder. ~24 GB
            # download (one-time) shared across all three tiers.
            # ALL tiers use FBCache via the mflux patch — at 8+
            # steps we measured 1.39x speedup (243s -> 175s);
            # at 4-step Lightning the threshold usually keeps
            # caching off, so the number is conservative.
            ("qwen_edit_lightning_inline", "Qwen/Qwen-Image-Edit-2511", 24.0,  35.0,  50.0),
            ("qwen_edit_inline",           "Qwen/Qwen-Image-Edit-2511", 24.0,  75.0,  50.0),
            ("qwen_edit_high_inline",      "Qwen/Qwen-Image-Edit-2511", 24.0, 170.0,  60.0),
            # Ideogram 4 fp8 — ~28 GB gated download. sec_per_image is
            # the default V4_DEFAULT_20 (20-step) baseline; the canvas
            # Quality dropdown can switch to V4_TURBO_12 (faster) or
            # V4_QUALITY_48 (slower) but the static estimate stays on
            # the default tier until observed timings h-correct it.
            ("ideogram4_inline",           P.IDEOGRAM_REPO_UNGATED,        28.0, 150.0,  60.0),
            ("flux2_klein_inline",         P.KLEIN_4B_Q4_MODEL,           0.0,  0.0,   0.0),
            ("z_image_turbo_inline",       P.Z_IMAGE_Q4_MODEL,              5.9,  15.0,  12.0),
            # HiDream lab subprocess: ~45s cold load (BF16 weights →
            # MLX) per batch. Denoise times measured from the May 2026
            # step+FBCache bench at HD 2560×1440.
            ("hidream_fast_inline",        None,                         0.0,  45.0,  45.0),
            ("hidream_inline",             None,                         0.0,  80.0,  45.0),
            ("hidream_quality_inline",     None,                         0.0, 120.0,  45.0),
            ("mock_inline",                None,                         0.0,   0.5,   0.0),
        ]
        # Map engine_override → mflux family (for install-gate
        # check). HiDream lives outside mflux; we surface its
        # install status via the lab-model existence check below.
        ENGINE_FAMILY = {
            "qwen_edit_lightning_inline": "qwen_edit",
            "qwen_edit_inline":           "qwen_edit",
            "qwen_edit_high_inline":      "qwen_edit",
            "ideogram4_inline":           "ideogram",
            "flux2_klein_inline":         "flux2",
            "z_image_turbo_inline":       "z_image_turbo",
        }
        out = []
        for engine, repo, dl_gb, sec, cold in ENGINES:
            family_installed = True
            partial = None
            if engine in ("hidream_inline", "hidream_fast_inline", "hidream_quality_inline"):
                # HiDream lives outside the HF cache (lab venv path).
                # All three modes share the same Dev-BF16 model dir.
                cached = (P.agent_image_engine.HIDREAM_DEFAULT_MODEL / "model.safetensors").exists() and \
                         (P.agent_image_engine.HIDREAM_DEFAULT_MODEL / "extras" / "custom_heads.safetensors").exists()
            elif repo is None:
                cached = True
            else:
                _snap = P._repo_hf_cache_dir(repo)
                cached = _snap is not None
                # An interrupted download is NOT cached (#73): a snapshot
                # with `.incomplete` blobs beside it looked ready here,
                # and the render died in mflux's loader. The pill says
                # "resume" and the render's pre-flight resumes it.
                partial = P.agent_image_engine.hf_repo_partial_download(repo)
                if partial:
                    cached = False
                # Ideogram: count EITHER the un-gated mirror OR an existing
                # official download, and require a real weight file (a
                # gated stub snapshot has only README/LICENSE).
                if engine == "ideogram4_inline":
                    cached = P._ideogram_any_cached()
                # mflux engines additionally need their per-family
                # binary on disk (e.g. mflux-generate-qwen-edit).
                # Issue #12 (sureshkpiitk): the Image Studio let
                # users submit jobs that couldn't possibly run
                # because the Qwen-Image-Edit add-on hadn't been
                # installed via Pinokio. Surfacing the gate here so
                # the pill + Generate button can refuse upfront.
                fam = ENGINE_FAMILY.get(engine)
                if fam:
                    probe = P.agent_image_engine.ImageEngineConfig(
                        kind="mflux", mflux_family=fam,
                    )
                    family_installed = bool(
                        P.agent_image_engine._resolve_mflux_bin(probe)
                    )
            # Adaptive override: if we've observed actual gens on
            # this engine, replace the static baseline with the
            # mean of recent (elapsed - cold) / n. After ≥2 samples
            # the estimate h-corrects for whatever rig the user
            # is actually on. The baseline tuple values stay as
            # the cold-start fallback for the very first gen.
            observed = P._IMG_ENGINE_TIMING.get(engine) or []
            samples = "static"
            if len(observed) >= 2:
                per_image = [
                    max(1.0, (el - cold) / max(1, batch_n))
                    for (batch_n, el) in observed
                ]
                sec = sum(per_image) / len(per_image)
                samples = f"observed-{len(observed)}"
            # Memory verdict (review 2026-09-02): the Studio offered 8 GB
            # and 24 GB Macs engines that hold ~24 GB of weights, and the
            # render's pre-flight refused every time. Say it up front.
            try:
                _need = P._preflight_estimate_ram_gb(
                    P._build_image_engine_config(engine))
            except Exception:                              # noqa: BLE001
                _need = 8.0
            _fits, _mac_gb = P._image_engine_fit(_need)
            if engine == "z_image_turbo_inline":
                floor = P.ram_limit("image.z_image_turbo_floor")
                _mac_gb = max(int(_mac_gb or 0), int(floor))
                if 0 < float(P.SYSTEM_RAM_GB or 0) < floor:
                    _fits = False
            # The one download-size table (IMAGE_REPO_DOWNLOAD) wins over the
            # row's literal: Reference Edit read "24 GB" for a 57.7 GB fetch.
            dl_gb = P.image_repo_download_gb(repo, dl_gb)
            out.append({
                "engine": engine,
                "max_refs": P.image_max_refs(engine),
                "repo_id": repo or "",
                "cached": cached,
                "ram_need_gb": round(float(_need), 1),
                "mac_gb_needed": int(_mac_gb),
                "fits_mac": bool(_fits),
                "partial": bool(partial),
                "partial_gb": (partial["on_disk_gb"] if partial else 0),
                "family_installed": family_installed,
                "download_gb": dl_gb,
                "sec_per_image": round(sec, 1),
                "cold_start_sec": cold,
                "samples_source": samples,
                # Ideogram 4 now pulls an un-gated mirror — no token, no
                # license click. gated stays False; the UI just shows a
                # one-time-download heads-up until the weights land.
                "gated": False,
                "license_url": ("https://huggingface.co/" + repo)
                               if (repo and engine == "ideogram4_inline") else None,
            })
        import flux3_engine
        out.extend({**flux3_engine.status(key, float(P.SYSTEM_RAM_GB or 0)),
                    "max_refs": P.image_max_refs(key)}
                   for key in flux3_engine.PRESETS)
        out.extend(P.ph3image_engine_rows())
        out.extend(P.h3image_engine_rows())
        out.extend(P.h3restyle_engine_rows())
        out.extend(P.ming_engine_rows())
        out.extend(P.ideogram46_engine_rows())
        from ram_limits import measured, ram_limit
        gates = {"h3image_ultra_inline": "h3image.ultra", "ideogram46_inline": "ideogram.standard",
                 "ideogram46_high_inline": "ideogram.high", "ideogram46_ultra_inline": "ideogram.ultra"}
        for item in out:
            gate = gates.get(item["engine"])
            if item["engine"] in flux3_engine.PRESETS:
                gate = {4: "flux3.q4", 8: "flux3.q8"}.get(flux3_engine.PRESETS[item["engine"]]["quantize"], "flux3.q6")
            if measured(gate, item.get("mac_gb_needed")):
                item["ram_measured"] = True
        h._json({"engines": out,
                 "magic_refs_gb": ram_limit("ideogram.magic_refs"),
                 "flux_large_gb": ram_limit("flux3.large"),
                 "flux_multi_ref_gb": ram_limit("flux3.multi_ref"),
                 "host_ram_gb": int(round(float(P.SYSTEM_RAM_GB or 0))),
                 "eight_gb": bool(P.ram_limits.eight_gb_enabled())})
    except Exception as exc:                                # noqa: BLE001
        h._json({"error": f"engine_status failed: {exc}"}, 500)


@get("/agent/image/config")
def get_agent_image_config(h, parsed) -> None:
    cfg = P._load_agent_image_config()
    ok, msg = P.agent_image_engine.health_check(cfg)
    # Per-family install status — exposes which mflux-generate-*
    # binaries are present so the browser can show install hints
    # next to options the user hasn't installed yet (e.g.
    # Qwen-Image-Edit-2511). Probing all families on every config
    # fetch is cheap (a few stat() calls).
    family_status = {}
    for fam in P.agent_image_engine.MFLUX_FAMILY_BIN.keys():
        probe_cfg = P.agent_image_engine.ImageEngineConfig(
            kind="mflux", mflux_family=fam,
        )
        family_status[fam] = bool(P.agent_image_engine._resolve_mflux_bin(probe_cfg))
    h._json({
        "image_engine": cfg.to_public_dict(),
        "ok": ok,
        "message": msg,
        "family_status": family_status,
    })


# ====== Hailuo H3 Turbo — install the managed Turbo adapter on demand
# (digest-pinned, from its author's repo; _h3_install_turbo must never fetch
# a raw LightX2V file as a substitute).
@post("/h3/turbo/install")
def post_h3_turbo_install(h, path, qs, ctype) -> None:
    P.h3_status_invalidate()   # the 3 s /status memo must not outlive an install action
    # The Turbo adapters are MiniMax H3 Model Derivatives: same licence screen.
    _lic = P.licence_refusal_for("h3")
    if _lic:
        h._json(_lic, 451); return
    result = P._h3_install_turbo(P.push)
    if not result.get("ok"):
        h._json(result, 409 if "active" in result.get("error", "") else 400)
        return
    h._json(result, 202)


# ====== Hailuo H3 Draft · fast 3-step — fetch TaoMate's 3-step adapter
# (Kijai's 182 MB conversion, pinned revision + sha256, resumable).
@post("/h3/tristep/install")
def post_h3_tristep_install(h, path, qs, ctype) -> None:
    P.h3_status_invalidate()
    _lic = P.licence_refusal_for("h3")
    if _lic:
        h._json(_lic, 451); return
    result = P._h3_install_tristep(P.push)
    if not result.get("ok"):
        h._json(result, 409 if "active" in result.get("error", "") else 400)
        return
    h._json(result, 202)


# ====== Hailuo H3 · lightx2v v1.3 (Best at High) — fetch LightX2V's original
# file (pinned revision + sha256) and build the runner layout locally.
@post("/h3/v13/install")
def post_h3_v13_install(h, path, qs, ctype) -> None:
    P.h3_status_invalidate()
    # An H3 Model Derivative: the same licence screen as H3 itself.
    _lic = P.licence_refusal_for("h3")
    if _lic:
        h._json(_lic, 451); return
    result = P._h3_install_v13(P.push)
    if not result.get("ok"):
        h._json(result, 409 if "active" in result.get("error", "") else 400)
        return
    h._json(result, 202)



# ====== Hailuo H3 · Pika H3 Flex (a Speed choice) — fetch Pika's original FL2VA
# adapter + LICENSE + NOTICE (pinned revision + sha256) and build the runner
# layout locally. Pika H3 Flex running natively on Apple Silicon (MLX).
@post("/h3/flex/install")
def post_h3_flex_install(h, path, qs, ctype) -> None:
    P.h3_status_invalidate()
    # An H3 Model Derivative: the same licence screen as H3 itself.
    _lic = P.licence_refusal_for("h3")
    if _lic:
        h._json(_lic, 451); return
    result = P._h3_install_flex(P.push)
    if not result.get("ok"):
        h._json(result, 409 if "active" in result.get("error", "") else 400)
        return
    h._json(result, 202)

# ====== Hailuo H3 · H3 Flex Turbo (preview) — download its published file
# at the pinned revision + sha256 (never re-hosted).
@post("/h3/flex-turbo/install")
def post_h3_flex_turbo_install(h, path, qs, ctype) -> None:
    P.h3_status_invalidate()
    _lic = P.licence_refusal_for("h3")
    if _lic:
        h._json(_lic, 451); return
    result = P._h3_install_flex_turbo(P.push)
    if not result.get("ok"):
        h._json(result, 409 if "active" in result.get("error", "") else 400)
        return
    h._json(result, 202)

# ====== Hailuo H3 · Pro profile hp1 (behind off switch) — install optional Pro component.
# Unknown route (404) when off.
@post("/h3/fast-hd/install")
def post_h3_fast_hd_install(h, path, qs, ctype) -> None:
    if not P.h3_fast_hd_switch_on():
        h.send_error(404)
        return
    P.h3_status_invalidate()
    _lic = P.licence_refusal_for("h3")
    if _lic:
        h._json(_lic, 451); return
    result = P._h3_install_fast_hd(P.push)
    if not result.get("ok"):
        h._json(result, 402 if result.get("pro_required") else
                503 if result.get("pro_setup") else
                409 if "active" in result.get("error", "") else 400)
        return
    h._json(result, 202)

# ====== Hailuo H3 · Fast draft and Ultra-fast draft (included in Free, 5.1+) - download the add-on
# at the pinned revision + sha256 in h3_drafts.PINNED_SPEC (never re-hosted).
@post("/h3/drafts/install")
def post_h3_drafts_install(h, path, qs, ctype) -> None:
    P.h3_status_invalidate()
    _lic = P.licence_refusal_for("h3")
    if _lic:
        h._json(_lic, 451); return
    result = P._h3_install_drafts(P.push)
    if not result.get("ok"):
        h._json(result, 409 if "active" in result.get("error", "") else 400)
        return
    h._json(result, 202)

# ====== Hailuo H3 · References (Pro) - fetch MiniMax H3's reference model and its speed adapter
# at the pinned revisions the Pro add-on names (never re-hosted), build the 8-bit pack locally.
@post("/h3/references/install")
def post_h3_references_install(h, path, qs, ctype) -> None:
    P.h3_status_invalidate()
    # The H3 weights themselves: the same licence screen as H3.
    _lic = P.licence_refusal_for("h3")
    if _lic:
        h._json(_lic, 451); return
    result = P.h3_refs_install(P.push)
    if not result.get("ok"):
        h._json(result, 402 if result.get("pro_required") else
                409 if result.get("already_running") else 400)
        return
    h._json(result, 202 if result.get("started") else 200)

# ====== Images lane · P-H3-Image (Pruna, on MiniMax H3) - fetch Pruna's adapter, text encoder and
# image decoder at pinned revisions (never re-hosted) and build the decoder layout locally.
@post("/image/ph3image/install")
def post_image_ph3image_install(h, path, qs, ctype) -> None:
    P.h3_status_invalidate()
    # A MiniMax H3 Model Derivative: the same licence screen as H3 itself.
    _lic = P.licence_refusal_for("h3")
    if _lic:
        h._json(_lic, 451); return
    result = P._ph3image_install(P.push)
    if not result.get("ok"):
        h._json(result, 409 if "active" in result.get("error", "") else 400)
        return
    h._json(result, 202)


# ====== Images lane · MiniMax-H3-Image - fetch MiniMaxAI's 12 original shards at the pinned
# revision (never re-hosted) and convert them shard by shard on this Mac (engine fetch_h3_image.py).
# Its own licence (MiniMax-H3-Image Community License): 451 until accepted on this Mac.
@post("/image/h3image/install")
def post_image_h3image_install(h, path, qs, ctype) -> None:
    P.h3_status_invalidate()
    _lic = P.licence_refusal_for(P.H3IMAGE_LICENCE_KEY)
    if _lic:
        h._json(_lic, 451); return
    # A picture-only install also fetches the shared H3 text encoder (a MiniMax H3 Model
    # Derivative): the H3 licence screen first, like P-H3-Image and Restyle.
    if P.h3_text_paths()["missing"]:
        _lic = P.licence_refusal_for("h3")
        if _lic:
            h._json(_lic, 451); return
    result = P._h3image_install(P.push)
    if not result.get("ok"):
        h._json(result, 409 if "active" in result.get("error", "") else 400)
        return
    h._json(result, 202)


# ====== Images lane · Restyle a picture on Hailuo H3 (R&D L55) - fetch the author's 298 MB adapter at
# a pinned revision and digest (never re-hosted). The adapter is Apache-2.0; it runs on MiniMax H3, so
# the H3 licence screen applies (451 until accepted on this Mac), like P-H3-Image.
@post("/image/h3restyle/install")
def post_image_h3restyle_install(h, path, qs, ctype) -> None:
    P.h3_status_invalidate()
    _lic = P.licence_refusal_for("h3")
    if _lic:
        h._json(_lic, 451); return
    result = P._h3restyle_install(P.push)
    if not result.get("ok"):
        h._json(result, 409 if "active" in result.get("error", "") else 400)
        return
    h._json(result, 202)


# ====== Images lane · Ming-Image-0.2-Design (inclusionAI, MIT) - fetch the 18 pinned MLX weight
# files directly from Hugging Face (with China mirror fallback, verified by exact size + SHA-256).
@post("/image/ming/install")
def post_image_ming_install(h, path, qs, ctype) -> None:
    result = P._ming_install(P.push)
    if not result.get("ok"):
        h._json(result, 409 if "active" in result.get("error", "") else 400)
        return
    h._json(result, 202 if result.get("started") else 200)


# ====== Images lane · Ideogram 4.6 Dev (Ideogram, Inc., Non-Commercial / <$1M commercial)
# Licence-gated (HTTP 451 until accepted on this Mac); fetches pinned weights directly from HF.
@post("/image/ideogram46/install")
def post_image_ideogram46_install(h, path, qs, ctype) -> None:
    _lic = P.licence_refusal_for(P.IDEOGRAM46_LICENCE_KEY)
    if _lic:
        h._json(_lic, 451); return
    source_key = None
    if isinstance(qs, dict) and qs.get("source"):
        source_key = (qs["source"][0] if isinstance(qs["source"], list) else str(qs["source"])).strip()
    result = P._ideogram46_install(P.push, source_key=source_key)
    if not result.get("ok"):
        h._json(result, 409 if "active" in result.get("error", "") else 400)
        return
    h._json(result, 202 if result.get("started") else 200)


@post("/image/ideogram46/install/stop")
def post_image_ideogram46_install_stop(h, path, qs, ctype) -> None:
    result = P._ideogram46_install_stop()
    h._json(result, 200)


@post("/image/ideogram46/magic_prompt")
def post_image_ideogram46_magic_prompt(h, path, qs, ctype) -> None:
    _lic = P.licence_refusal_for(P.IDEOGRAM46_LICENCE_KEY)
    if _lic:
        h._json(_lic, 451); return
    _rb = h._read_form_body()
    if _rb is None:
        return
    raw_body, form = _rb
    try:
        body = (P.json.loads(raw_body or "{}")
                if (ctype or "").startswith("application/json")
                else {k: v[0] if v else "" for k, v in form.items()})
    except P.json.JSONDecodeError as exc:
        h._json({"ok": False, "error": f"bad JSON: {exc}"}, 400); return
    prompt = str(body.get("prompt") or "").strip()
    if not prompt:
        h._json({"ok": False, "error": "Type a prompt first before expanding with Magic Prompt."}, 400); return
    aspect = str(body.get("aspect") or "1:1").strip()
    tier = str(body.get("tier") or "standard").strip().lower()
    if tier not in ("standard", "high", "ultra"):
        tier = "standard"
    try:
        seed = int(body.get("seed", 42))
    except (TypeError, ValueError):
        seed = 42
    if seed < 0:
        seed = 42
    refs_raw = body.get("refs") or []
    if isinstance(refs_raw, str):
        refs_raw = [r for r in refs_raw.split(",") if r.strip()]
    refs_resolved: list[str] = []
    for rp in (refs_raw or [])[:P.IDEOGRAM46_MAX_REFS]:
        try:
            _, resolved = P._resolve_image_ref_path(str(rp))
            if resolved and resolved.is_file():
                refs_resolved.append(str(resolved))
        except Exception:
            pass
    wait_raw = body.get("wait", True)
    wait = bool(wait_raw) if isinstance(wait_raw, bool) else str(wait_raw).strip().lower() not in ("0", "false", "no", "off")
    if getattr(P, "_WORKER_LOOP_ALIVE", False):
        enq = P.ideogram46_enqueue_magic_prompt(
            prompt,
            aspect=aspect,
            tier=tier,
            refs=refs_resolved or None,
            seed=seed,
        )
        jid = enq["job_id"]
        was_waiting = bool(enq.get("waiting_for_render"))
        if not wait:
            h._json({
                "ok": True,
                "queued": True,
                "job_id": jid,
                "status": enq["status"],
                "waiting_for_render": was_waiting,
            }, 202)
            return
        with P._IDEO46_MAGIC_LOCK:
            ev = P._IDEO46_MAGIC_EVENTS.get(jid)
        wait_limit = max(3600.0, P.agent_image_engine.ideogram46_timeout_seconds(
            tier, aspect=aspect, refs_count=len(refs_resolved),
            ram_gb=float(P.SYSTEM_RAM_GB or 0) or None, magic_prompt=True,
            ref_sizes=P.agent_image_engine.ideogram46_ref_sizes(refs_resolved),
            speed_factor=P.ideogram46_speed_factor(),
        ))
        if ev is not None and not ev.wait(timeout=wait_limit):
            h._json({"ok": False, "error": "Magic Prompt timed out waiting for the GPU queue.", "job_id": jid}, 504)
            return
        st = P.ideogram46_magic_prompt_status(jid) or {}
        if st.get("status") == "done" and isinstance(st.get("result"), dict):
            h._json({
                "ok": True,
                "job_id": jid,
                "queued_behind_render": was_waiting,
                **st["result"],
            }, 200)
            return
        h._json({"ok": False, "job_id": jid, "error": str(st.get("error") or "Magic Prompt failed.")}, 400)
        return

    # Direct fallback (unit tests without worker_loop): still serialize on _GPU_LOCK so
    # Magic Prompt can never run concurrently with a render.
    cfg = P.ideogram46_engine_config(tier, magic_prompt=True)
    P._GPU_LOCK.acquire()
    P.gpu_gate_mark("ideogram46_magic_prompt")
    try:
        out = P.agent_image_engine.expand_ideogram46_magic_prompt(
            prompt,
            aspect=aspect,
            config=cfg,
            refs=refs_resolved or None,
            seed=seed,
        )
        h._json({"ok": True, **out}, 200)
    except Exception as exc:                                    # noqa: BLE001
        h._json({"ok": False, "error": str(exc)}, 400)
    finally:
        _img_prog_finish()
        P.gpu_gate_unmark()
        P._GPU_LOCK.release()


@get("/image/ideogram46/magic_prompt/status")
def get_image_ideogram46_magic_prompt_status(h, parsed) -> None:
    qs = parse_qs(parsed.query or "")
    jid = (qs.get("job_id") or [""])[0].strip()
    if not jid:
        h._json({"ok": False, "error": "job_id is required"}, 400); return
    st = P.ideogram46_magic_prompt_status(jid)
    if st is None:
        h._json({"ok": False, "error": "unknown magic prompt job_id"}, 404); return
    if st.get("status") == "done" and isinstance(st.get("result"), dict):
        h._json({
            "ok": True,
            "job_id": jid,
            "status": "done",
            "waiting_for_render": False,
            **st["result"],
        }, 200)
        return
    if st.get("status") in ("failed", "cancelled", "stopped"):
        h._json({
            "ok": False,
            "job_id": jid,
            "status": st.get("status"),
            "waiting_for_render": False,
            "error": str(st.get("error") or "Magic Prompt failed."),
        }, 200)
        return
    h._json({
        "ok": True,
        "job_id": jid,
        "status": st.get("status") or "queued",
        "waiting_for_render": bool(st.get("waiting_for_render")),
    }, 200)


# Image-engine config (pluggable: mock | bfl).
@post("/agent/image/config")
def post_agent_image_config(h, path, qs, ctype) -> None:
    _rb = h._read_form_body()
    if _rb is None:
        return
    body, form = _rb
    try:
        payload = (P.json.loads(body or "{}")
                   if ctype.startswith("application/json")
                   else {k: v[0] if v else "" for k, v in form.items()})
    except P.json.JSONDecodeError as e:
        h._json({"error": f"bad JSON: {e}"}, 400); return
    try:
        cfg = P._save_agent_image_config(payload)
    except ValueError as e:
        h._json({"error": str(e)}, 400); return
    P.push(f"agent: image engine updated to {cfg.kind}"
         + (f" ({cfg.bfl_model})" if cfg.kind == "bfl" else ""))
    ok, msg = P.agent_image_engine.health_check(cfg)
    h._json({"ok": True, "image_engine": cfg.to_public_dict(),
                "health_ok": ok, "health_message": msg})


# ===== Agent-facing Ideogram 4 layout endpoint =====================
# POST /image/agent — an LLM agent describes a composition in plain
# terms (scene + fractional text/object boxes) and we translate it
# into Ideogram 4's strict internal caption, then render it through
# the SAME queue path the browser UI uses (engine_override=
# ideogram4_inline, prompt = the JSON caption). GET /image/agent/schema
# is the self-serve contract an agent reads first. Lives before the
# urlencoded parsing because the body is JSON. NEVER echoes secrets.
@post("/image/agent")
def post_image_agent(h, path, qs, ctype) -> None:
    # The chain arm carried this condition; its failure fell
    # through to the chain end, which answers 404.
    if not (ctype.startswith("application/json")):
        h.send_error(404)
        return
    try:
        length = int(h.headers.get("Content-Length") or "0")
    except ValueError:
        h._json({"ok": False, "error": "invalid Content-Length"}, 400); return
    if length <= 0:
        h._json({"ok": False, "error": "Content-Length required for JSON body"}, 411); return
    MAX_AGENT_JSON = 1 * 1024 * 1024
    if length > MAX_AGENT_JSON:
        h._json({"ok": False, "error": f"body too large (max {MAX_AGENT_JSON} bytes)"}, 413); return
    try:
        spec = P.json.loads(h.rfile.read(length).decode() or "{}")
    except (P.json.JSONDecodeError, UnicodeDecodeError):
        h._json({"ok": False, "error": "invalid JSON body"}, 400); return
    if not isinstance(spec, dict):
        h._json({"ok": False, "error": "body must be a JSON object (the spec)"}, 400); return

    # ---- engine dispatch: ideogram4 (default) vs ideogram46 vs z_image_turbo ----
    engine_req = str(spec.get("engine") or "ideogram4").strip().lower()
    is_i46 = engine_req.startswith("ideogram46")
    is_zimg = engine_req in ("z_image_turbo", "z_image_turbo_inline")
    wait = spec.get("wait", True)
    validate_only = bool(spec.get("validate_only", False))
    try:
        n = int(spec.get("n", 1))
    except (TypeError, ValueError):
        n = -1
    try:
        seed = int(spec.get("seed", -1))
    except (TypeError, ValueError):
        seed = -1

    def _parse_agent_loras(raw_loras) -> tuple[list[dict], list[str]]:
        if raw_loras is None:
            return [], []
        if not isinstance(raw_loras, list):
            return [], ["loras must be a list of {path, scale} objects"]
        out_loras: list[dict] = []
        errs: list[str] = []
        if len(raw_loras) > 4:
            return [], ["Choose up to four LoRAs."]
        for item in raw_loras:
            if not isinstance(item, dict) or not str(item.get("path") or "").strip():
                errs.append("each lora entry must be an object with a non-empty 'path'")
                continue
            try:
                sc = max(-2.0, min(2.0, float(item.get("scale", item.get("strength", 1.0)))))
            except (TypeError, ValueError):
                sc = 1.0
            lp = str(item["path"]).strip()
            try:
                lp = _adapter_path(lp)
            except (ValueError, RuntimeError, OSError) as exc:
                errs.append(str(exc))
                continue
            out_loras.append({"path": lp, "strength": sc})
        return out_loras, errs

    if is_zimg:
        shape_errors_z: list[str] = []
        if not isinstance(n, int) or n < 1 or n > 4:
            shape_errors_z.append("n must be an integer in 1..4")
        prompt_z = str(spec.get("prompt") or "").strip()
        pins_z = spec.get("pins")
        if pins_z is not None and not isinstance(pins_z, list):
            shape_errors_z.append("pins must be a list of {x, y, text} objects")
            pins_z = []
        if pins_z:
            from scripts import image_polish as _ipolish  # noqa: PLC0415
            prompt_z = _ipolish.compose_pin_prompt(prompt_z, pins_z)
        if not prompt_z:
            shape_errors_z.append("prompt is required for z_image_turbo")
        aspect_z = str(spec.get("aspect") or "16:9").strip() or "16:9"
        loras_z, lora_errs_z = _parse_agent_loras(spec.get("loras"))
        shape_errors_z.extend(lora_errs_z)
        if shape_errors_z:
            h._json({"ok": False, "engine": "z_image_turbo", "issues": shape_errors_z}, 400)
            return
        if validate_only:
            h._json({
                "ok": True,
                "engine": "z_image_turbo",
                "engine_override": "z_image_turbo_inline",
                "aspect": aspect_z,
                "n": n,
                "prompt": prompt_z,
                "loras_count": len(loras_z),
                "pins_count": len(pins_z or []),
                "issues": [],
            })
            return
        _refusal_z = P.image_floor_refusal(P._build_image_engine_config("z_image_turbo_inline")) or P.image_model_refusal({
            "mode": "image",
            "engine_override": "z_image_turbo_inline",
            "download_ok": bool(spec.get("download_ok")),
        })
        if _refusal_z:
            h._json({"ok": False, **_refusal_z}, 400)
            return
        form_z = {
            "mode": "image",
            "prompt": prompt_z,
            "engine_override": "z_image_turbo_inline",
            "aspect": aspect_z,
            "n": str(n),
            "seed": str(seed),
            "refs": "[]",
            "session_tag": "agent",
            **({"loras": P.json.dumps(loras_z)} if loras_z else {}),
            **({"download_ok": "1"} if spec.get("download_ok") else {}),
        }
        try:
            job = P.make_job(form_z)
        except Exception as exc:  # noqa: BLE001
            h._json({"ok": False, "error": f"could not build job: {exc}"}, 400)
            return
        with P.QUEUE_COND:
            P.STATE["queue"].append(job)
            P.QUEUE_COND.notify_all()
        P.persist_queue()
        job_id = job["id"]
        if not wait:
            h._json({
                "ok": True,
                "queued": True,
                "job_id": job_id,
                "engine": "z_image_turbo",
                "where_results_land": "The render runs on the panel queue; poll GET /status for this job_id.",
            }, 202)
            return
        def _find_job_z(jid: str):
            with P.LOCK:
                cur = P.STATE.get("current")
                if cur and cur.get("id") == jid:
                    return cur
                for j in P.STATE.get("queue", []):
                    if j.get("id") == jid:
                        return j
                for j in P.STATE.get("history", []):
                    if j.get("id") == jid:
                        return j
            return None
        deadline_z = P.time.time() + 15 * 60
        poll_t0 = P.time.time()
        while True:
            rec = _find_job_z(job_id)
            if rec is not None and rec.get("status") in ("done", "failed", "cancelled"):
                break
            if P.time.time() > deadline_z:
                h._json({"ok": False, "error": "render timed out", "job_id": job_id, "engine": "z_image_turbo"}, 504)
                return
            P.time.sleep(0.5)
        rec = _find_job_z(job_id) or {}
        if rec.get("status") != "done":
            err = (rec.get("error") or "render failed").strip()
            code = 409 if rec.get("status") == "cancelled" else 500
            h._json({"ok": False, "error": err, "job_id": job_id, "engine": "z_image_turbo"}, code)
            return
        params = rec.get("params", {}) or {}
        paths = list(params.get("candidate_paths") or [])
        if not paths and rec.get("output_path"):
            paths = [rec["output_path"]]
        images = [{"path": p_item, "url": "/file?path=" + P.quote(p_item)} for p_item in paths]
        seconds = rec.get("elapsed_sec")
        if seconds is None:
            seconds = round(P.time.time() - poll_t0, 2)
        h._json({
            "ok": True,
            "job_id": job_id,
            "engine": "z_image_turbo",
            "model": params.get("model"),
            "images": images,
            "seconds": seconds,
        })
        return

    if is_i46:
        # Ideogram 4.6 Dev agent surface: accepts plain-language `prompt` OR
        # `scene` + `boxes` layout, optional `refs` (0-4 paths for edit chains),
        # `pins`, `mask_path`, `outpaint`, `color_calibrate`, `mask_feather`, `loras`,
        # `size`/`tier`, `magic_prompt`, `magic_prompt_text`, `snapback`, `draft`, `steps`.
        shape_errors_46: list[str] = []
        if not isinstance(n, int) or n < 1 or n > 4:
            shape_errors_46.append("n must be an integer in 1..4")
        size_raw = str(spec.get("size") or spec.get("tier") or "").strip().lower()
        if engine_req in ("ideogram46_ultra", "ideogram46_ultra_inline", "ideogram46_4k"):
            tier = "ultra"
        elif engine_req in ("ideogram46_high", "ideogram46_high_inline"):
            tier = "high"
        elif size_raw in ("", "standard", "1mp"):
            tier = "standard"
        elif size_raw in ("high", "2mp"):
            tier = "high"
        elif size_raw in ("ultra", "4k", "16mp"):
            tier = "ultra"
        else:
            tier = "standard"
            shape_errors_46.append("size/tier must be one of ['standard', 'high', 'ultra', '4k']")
        engine_override_46 = (
            "ideogram46_ultra_inline" if tier == "ultra"
            else "ideogram46_high_inline" if tier == "high"
            else "ideogram46_inline"
        )

        refs_in = spec.get("refs")
        if refs_in is None:
            refs_in = spec.get("reference_images") or []
        if not isinstance(refs_in, list):
            shape_errors_46.append("refs must be a list of paths")
            refs_in = []
        _too_many_46 = P.image_refs_refusal(engine_override_46, refs_in)
        if _too_many_46:
            shape_errors_46.append(_too_many_46)

        pins_in_46 = spec.get("pins")
        if pins_in_46 is not None and not isinstance(pins_in_46, list):
            shape_errors_46.append("pins must be a list of {x, y, text} objects")
            pins_in_46 = []
        mask_raw_46 = spec.get("mask_path")
        if mask_raw_46 is not None and not isinstance(mask_raw_46, str):
            shape_errors_46.append("mask_path must be a string path")
            mask_raw_46 = ""
        mask_raw_46 = str(mask_raw_46 or "").strip()
        outpaint_in_46 = spec.get("outpaint")
        if outpaint_in_46 is not None and not isinstance(outpaint_in_46, dict):
            shape_errors_46.append("outpaint must be an object with integer margins {left, top, right, bottom}")
            outpaint_in_46 = None
        color_cal_46 = bool(spec.get("color_calibrate", True))
        try:
            mask_feather_46 = max(0.0, min(120.0, float(spec.get("mask_feather", 24.0))))
        except (TypeError, ValueError):
            mask_feather_46 = 24.0
        loras_46, lora_errs_46 = _parse_agent_loras(spec.get("loras"))
        shape_errors_46.extend(lora_errs_46)

        plain_prompt = str(spec.get("prompt") or "").strip()
        if pins_in_46 and not bool(str(spec.get("scene") or "").strip()):
            from scripts import image_polish as _ipolish  # noqa: PLC0415
            plain_prompt = _ipolish.compose_pin_prompt(plain_prompt, pins_in_46)
        has_scene = bool(str(spec.get("scene") or "").strip())
        has_boxes = "boxes" in spec
        caption = None
        issues: list[str] = []
        if plain_prompt and not has_scene:
            prompt_text = plain_prompt
        elif has_scene or has_boxes:
            render = spec.get("render", "design")
            if render not in P.ideogram_caption.VALID_RENDER:
                shape_errors_46.append(f"render must be one of {list(P.ideogram_caption.VALID_RENDER)}")
            if not isinstance(spec.get("boxes", []), list):
                shape_errors_46.append("boxes must be a list")
            issues = P.ideogram_caption.validate_spec(spec)
            def _is_warn_46(msg: str) -> bool:
                return (
                    "extends past the" in msg
                    or "overlap" in msg
                    or "default to #FFFFFF" in msg
                    or "it will be dropped from the caption" in msg
                )
            fatal_46 = [m for m in issues if not _is_warn_46(m)]
            try:
                caption = P.ideogram_caption.build_caption(spec)
            except Exception as exc:  # noqa: BLE001
                h._json({"ok": False, "issues": [f"could not build caption: {exc}"] + issues}, 400)
                return
            elements = caption.get("compositional_deconstruction", {}).get("elements", [])
            boxes_in = spec.get("boxes", []) if isinstance(spec.get("boxes", []), list) else []
            if boxes_in and not elements:
                fatal_46.append("no renderable elements — every box was empty or invalid")
            shape_errors_46.extend(fatal_46)
            prompt_text = P.json.dumps(caption, ensure_ascii=False)
        else:
            shape_errors_46.append("provide either 'prompt' (plain language) or 'scene' + 'boxes' (layout)")
            prompt_text = ""

        aspect_default = "match" if refs_in else ("16:9" if caption is not None else "1:1")
        aspect = str(spec.get("aspect") or aspect_default).strip()
        draft = str(spec.get("draft", "")).strip().lower() in ("1", "true", "yes", "on") if not isinstance(spec.get("draft"), bool) else bool(spec.get("draft"))
        steps_val = spec.get("steps")
        steps_int = None
        if steps_val is not None and str(steps_val).strip() != "":
            try:
                steps_int = int(steps_val)
                if steps_int < 1 or steps_int > 50:
                    shape_errors_46.append("steps must be an integer in 1..50")
            except (TypeError, ValueError):
                shape_errors_46.append("steps must be an integer in 1..50")
        eff_steps = steps_int if steps_int is not None else (int(P.IDEOGRAM46_DRAFT_STEPS) if draft else int(P.IDEOGRAM46_STEPS))

        st46 = P.ideogram46_status()
        if "magic_prompt" in spec and spec.get("magic_prompt") is not None:
            mp_raw = spec.get("magic_prompt")
            magic_prompt = bool(mp_raw) if isinstance(mp_raw, bool) else str(mp_raw).strip().lower() in ("1", "true", "yes", "on")
        else:
            # Plain language defaults to Magic Prompt ON when its weights are present; JSON layout defaults OFF.
            magic_prompt = bool(caption is None and st46.get("magic_prompt_available"))
        magic_prompt_text = str(spec.get("magic_prompt_text") or "").strip()

        if "snapback" in spec and spec.get("snapback") is not None:
            sb_raw = spec.get("snapback")
            snapback = bool(sb_raw) if isinstance(sb_raw, bool) else str(sb_raw).strip().lower() not in ("0", "false", "no", "off")
        else:
            snapback = True

        if shape_errors_46:
            h._json({"ok": False, "engine": "ideogram46", "issues": shape_errors_46}, 400)
            return

        if validate_only:
            resp = {
                "ok": True,
                "engine": "ideogram46",
                "tier": tier,
                "aspect": aspect,
                "steps": eff_steps,
                "draft": (eff_steps == int(P.IDEOGRAM46_DRAFT_STEPS)),
                "magic_prompt": magic_prompt,
                "snapback": snapback,
                "color_calibrate": color_cal_46,
                "mask_feather": mask_feather_46,
                "refs_count": len(refs_in),
                "pins_count": len(pins_in_46 or []),
                "has_mask": bool(mask_raw_46),
                "has_outpaint": bool(outpaint_in_46),
                "loras_count": len(loras_46),
                "prompt": prompt_text,
                "issues": issues,
            }
            if caption is not None:
                resp["caption"] = caption
            h._json(resp)
            return

        # Licence gate (HTTP 451) BEFORE resolving refs or checking weights
        _lic46 = P.licence_refusal_for(P.IDEOGRAM46_LICENCE_KEY)
        if _lic46:
            h._json(_lic46, 451)
            return

        # Missing weights / memory floor gate (clear 400 with install route)
        _refusal46 = P.image_model_refusal({
            "mode": "image",
            "engine_override": engine_override_46,
            "size": tier,
        })
        if _refusal46:
            h._json({"ok": False, **_refusal46}, 400)
            return

        # Resolve reference images (supports passing previous output paths for edit chains)
        refs_resolved_46: list[str] = []
        for r in refs_in:
            if not isinstance(r, str) or not r.strip():
                h._json({"ok": False, "error": "each ref must be a non-empty path"}, 400)
                return
            try:
                r_norm, rp = P._resolve_image_ref_path(r)
            except OSError:
                h._json({"ok": False, "error": f"ref image not found: {r}"}, 404)
                return
            if not rp.is_file():
                h._json({"ok": False, "error": f"ref image not found: {r}"}, 404)
                return
            try:
                refs_resolved_46.append(P.copy_attached_reference(str(rp)))
            except ValueError as exc:
                h._json({"ok": False, "error": str(exc)}, 400)
                return

        mask_resolved_46: str | None = None
        if mask_raw_46:
            try:
                _, mp = P._resolve_image_ref_path(mask_raw_46)
            except OSError:
                h._json({"ok": False, "error": f"mask image not found: {mask_raw_46}"}, 404)
                return
            if not mp.is_file():
                h._json({"ok": False, "error": f"mask image not found: {mask_raw_46}"}, 404)
                return
            try:
                mask_resolved_46 = P.copy_attached_reference(str(mp))
            except ValueError as exc:
                h._json({"ok": False, "error": str(exc)}, 400)
                return

        outpaint_base_46: str | None = None
        if outpaint_in_46 and refs_resolved_46:
            from PIL import Image as _PILImage  # noqa: PLC0415
            from scripts import image_polish as _ipolish  # noqa: PLC0415
            try:
                with _PILImage.open(refs_resolved_46[0]) as _src_im:
                    exp_im, exp_mask = _ipolish.prepare_outpaint_canvas(
                        _src_im,
                        left=int(outpaint_in_46.get("left", 0) or 0),
                        top=int(outpaint_in_46.get("top", 0) or 0),
                        right=int(outpaint_in_46.get("right", 0) or 0),
                        bottom=int(outpaint_in_46.get("bottom", 0) or 0),
                    )
                _prep_dir = P._make_image_output_dir()
                _exp_path = _prep_dir / "outpaint_base.png"
                _msk_path = _prep_dir / "outpaint_mask.png"
                exp_im.save(_exp_path, format="PNG")
                exp_mask.save(_msk_path, format="PNG")
                outpaint_base_46 = str(_exp_path)
                refs_resolved_46[0] = outpaint_base_46
                mask_resolved_46 = str(_msk_path)
            except Exception as exc:
                h._json({"ok": False, "error": f"outpaint preparation failed: {exc}"}, 400)
                return

        form46 = {
            "mode": "image",
            "prompt": prompt_text,
            "engine_override": engine_override_46,
            "size": tier,
            "aspect": aspect,
            "n": str(n),
            "seed": str(seed),
            "refs": P.json.dumps(refs_resolved_46),
            "ideo46_magic_prompt": "1" if magic_prompt else "0",
            "ideo46_magic_prompt_text": magic_prompt_text,
            "ideo46_snapback": "1" if snapback else "0",
            "ideo46_draft": "1" if draft else "0",
            "ideo46_steps": str(eff_steps),
            "session_tag": "agent",
            **({"loras": P.json.dumps(loras_46)} if loras_46 else {}),
        }
        try:
            job = P.make_job(form46)
        except Exception as exc:  # noqa: BLE001
            h._json({"ok": False, "error": f"could not build job: {exc}"}, 400)
            return
        with P.QUEUE_COND:
            P.STATE["queue"].append(job)
            P.QUEUE_COND.notify_all()
        P.persist_queue()
        job_id = job["id"]

        if not wait:
            resp = {
                "ok": True,
                "queued": True,
                "job_id": job_id,
                "engine": "ideogram46",
                "tier": tier,
                "steps": eff_steps,
                "draft": (eff_steps == int(P.IDEOGRAM46_DRAFT_STEPS)),
                "magic_prompt": magic_prompt,
                "snapback": snapback,
                "where_results_land": (
                    "The render runs on the panel queue; poll GET /status for this job_id, "
                    "or re-submit with wait:true to block for the images."
                ),
            }
            if caption is not None:
                resp["caption"] = caption
            h._json(resp, 202)
            return

        def _find_job_46(jid: str):
            with P.LOCK:
                cur = P.STATE.get("current")
                if cur and cur.get("id") == jid:
                    return cur
                for j in P.STATE.get("queue", []):
                    if j.get("id") == jid:
                        return j
                for j in P.STATE.get("history", []):
                    if j.get("id") == jid:
                        return j
            return None

        _wait_to_46 = P.agent_image_engine.ideogram46_timeout_seconds(
            tier,
            aspect=aspect,
            n=n,
            refs_count=len(refs_resolved_46),
            steps=eff_steps,
            ram_gb=float(P.SYSTEM_RAM_GB or 0) or None,
            magic_prompt=magic_prompt,
            ref_sizes=P.agent_image_engine.ideogram46_ref_sizes(refs_resolved_46),
            speed_factor=P.ideogram46_speed_factor(),
        ) * (6.0 if P.gpu_steps_m1m2() else 3.0) + 900.0
        # The render may run to 3x its estimate deadline while it still makes progress, + cold start. On
        # M1/M2 a GPU-watchdog stop is retried once with its own 3x budget, so wait for both attempts.
        deadline_46 = P.time.time() + _wait_to_46
        poll_t0 = P.time.time()
        while True:
            rec = _find_job_46(job_id)
            if rec is not None and rec.get("status") in ("done", "failed", "cancelled"):
                break
            if P.time.time() > deadline_46:
                h._json({
                    "ok": False,
                    "error": "render timed out (the job may still finish on the queue)",
                    "job_id": job_id,
                    "engine": "ideogram46",
                }, 504)
                return
            P.time.sleep(1.0)

        rec = _find_job_46(job_id) or {}
        if rec.get("status") != "done":
            err = (rec.get("error") or "render failed").strip()
            low = err.lower()
            code = (503 if ("in progress" in low or "gpu is busy" in low or "contend" in low)
                    else 409 if rec.get("status") == "cancelled"
                    else 500)
            h._json({"ok": False, "error": err, "job_id": job_id, "engine": "ideogram46"}, code)
            return

        params = rec.get("params", {}) or {}
        paths = list(params.get("candidate_paths") or [])
        if not paths and rec.get("output_path"):
            paths = [rec["output_path"]]
        # Apply strict-mask / outpaint Universal Snapback if requested via /image/agent
        snap_ref_46 = outpaint_base_46 or (refs_resolved_46[0] if refs_resolved_46 else None)
        if snapback and mask_resolved_46 and snap_ref_46 and P.Path(snap_ref_46).is_file() and P.Path(mask_resolved_46).is_file():
            try:
                from PIL import Image as _PILImage  # noqa: PLC0415
                from scripts import image_polish as _ipolish  # noqa: PLC0415
                with _PILImage.open(snap_ref_46) as _ref_im, _PILImage.open(mask_resolved_46) as _msk_im:
                    _msk_l = _msk_im.convert("L")
                    for p_item in paths:
                        if P.Path(p_item).is_file():
                            with _PILImage.open(p_item) as _out_im:
                                _pol = _ipolish.apply_universal_snapback(
                                    _out_im, _ref_im, mask=_msk_l,
                                    feather=mask_feather_46,
                                    color_calibrate=color_cal_46,
                                    strict_mask=True,
                                )
                                _pol.save(p_item, format="PNG")
            except Exception:
                pass
        meta_by_path = {m.get("path"): m for m in (params.get("candidates_meta") or []) if isinstance(m, dict)}
        images = []
        for p_item in paths:
            entry = {"path": p_item, "url": "/file?path=" + P.quote(p_item)}
            cm = meta_by_path.get(p_item) or {}
            for k in ("seed", "width", "height", "steps", "magic_prompt_used", "magic_prompt_text", "snapback"):
                if k in cm:
                    entry[k] = cm[k]
            images.append(entry)
        seconds = rec.get("elapsed_sec")
        if seconds is None:
            seconds = round(P.time.time() - poll_t0, 2)
        mp_text = str(params.get("magic_prompt_text") or "")
        resp = {
            "ok": True,
            "job_id": job_id,
            "engine": "ideogram46",
            "model": params.get("model"),
            "tier": params.get("tier") or tier,
            "steps": int(params.get("steps") or eff_steps),
            "draft": bool(params.get("draft", eff_steps == int(P.IDEOGRAM46_DRAFT_STEPS))),
            "snapback": bool(params.get("snapback", snapback)),
            "magic_prompt_used": bool(params.get("magic_prompt_used", False)),
            "magic_prompt_text": mp_text,
            "rewritten_prompt": mp_text,
            "images": images,
            "seconds": seconds,
        }
        if caption is not None:
            resp["caption"] = caption
        h._json(resp)
        return

    # ---- Legacy Ideogram 4 layout path (default when engine omitted / 'ideogram4') ----
    render = spec.get("render", "design")
    aspect = spec.get("aspect", "16:9")
    quality = spec.get("quality", "turbo")

    # Fatal, request-shape errors (400) — these block before we even
    # build a caption. Distinct from spec WARNINGS (returned in issues).
    shape_errors: list[str] = []
    if render not in P.ideogram_caption.VALID_RENDER:
        shape_errors.append(f"render must be one of {list(P.ideogram_caption.VALID_RENDER)}")
    if aspect not in P.ideogram_caption.VALID_ASPECT:
        shape_errors.append(f"aspect must be one of {list(P.ideogram_caption.VALID_ASPECT)}")
    if quality not in P.ideogram_caption.VALID_QUALITY:
        shape_errors.append(f"quality must be one of {list(P.ideogram_caption.VALID_QUALITY)}")
    if not isinstance(n, int) or n < 1 or n > 4:
        shape_errors.append("n must be an integer in 1..4")
    if not isinstance(spec.get("boxes", []), list):
        shape_errors.append("boxes must be a list")

    # Content validation — warnings + harder problems, human-readable.
    issues = P.ideogram_caption.validate_spec(spec)

    # Which issues are FATAL (the model could not produce a usable
    # render)? Off-frame clamps, overlaps and bad-color fallbacks are
    # tolerable warnings; the rest (no scene, object w/o desc, bad
    # type, out-of-range/missing coords, >6 text boxes) are fatal.
    def _is_warning(msg: str) -> bool:
        return (
            "extends past the" in msg
            or "overlap" in msg
            or "default to #FFFFFF" in msg
            or "it will be dropped from the caption" in msg
        )
    fatal_issues = [m for m in issues if not _is_warning(m)]

    # Build the caption regardless (so validate_only can show it even
    # when warnings exist); guarded so a malformed box can't 500.
    try:
        caption = P.ideogram_caption.build_caption(spec)
    except Exception as exc:  # noqa: BLE001
        h._json({"ok": False, "issues": [f"could not build caption: {exc}"] + issues}, 400)
        return

    # A render needs at least one element that survives into the
    # caption (empty boxes => pure-scene is allowed, but an all-empty-
    # text spec with no objects renders nothing meaningful).
    elements = caption.get("compositional_deconstruction", {}).get("elements", [])
    boxes_in = spec.get("boxes", []) if isinstance(spec.get("boxes", []), list) else []
    if boxes_in and not elements:
        fatal_issues.append("no renderable elements — every box was empty or invalid")

    if shape_errors or fatal_issues:
        h._json({"ok": False, "issues": shape_errors + fatal_issues}, 400)
        return

    if validate_only:
        # No render — hand back the caption + any remaining warnings.
        h._json({"ok": True, "caption": caption, "issues": issues})
        return

    # ---- submit through the SAME queue path the UI uses ----
    # Build the exact form make_job()'s mode=image branch consumes,
    # then enqueue like /queue/add. The worker serializes GPU work
    # (holds _GPU_LOCK for the whole job) and routes mode=image to
    # run_image_job_inner — identical to a browser submit, so the
    # render also shows up in the panel's Now/Queue/Recent surfaces.
    prompt_json = P.json.dumps(caption, ensure_ascii=False)
    form = {
        "mode": "image",
        "prompt": prompt_json,
        "engine_override": "ideogram4_inline",
        "ideo_preset": P.ideogram_caption.QUALITY_PRESET[quality],
        "aspect": aspect,
        "n": str(n),
        "seed": str(seed),
        "refs": "[]",
        "session_tag": "agent",
    }
    try:
        job = P.make_job(form)
    except Exception as exc:  # noqa: BLE001
        h._json({"ok": False, "error": f"could not build job: {exc}"}, 400)
        return
    # 4.19.8: a model whose licence asks for an "I accept" (model_licences.py).
    _lic = P.job_licence_refusal(job.get("params") or {})
    if _lic:
        h._json(_lic, 451); return
    with P.QUEUE_COND:
        P.STATE["queue"].append(job)
        P.QUEUE_COND.notify_all()
    P.persist_queue()
    job_id = job["id"]

    if not wait:
        # Fire-and-forget — tell the agent where to look.
        h._json({
            "ok": True,
            "queued": True,
            "job_id": job_id,
            "caption": caption,
            "where_results_land": (
                "The render runs on the panel queue; results appear in the "
                "panel's Recent tab and under panel_uploads/library/manual/"
                "<date>/. Poll GET /state for this job_id, or re-submit with "
                "wait:true to block for the images."
            ),
        }, 202)
        return

    # ---- wait: poll the job to completion (server-side) ----------
    # A job lives in STATE['queue'] (waiting), STATE['current']
    # (running) or STATE['history'] (finished) — find it by id across
    # all three under LOCK. We poll the JOB RECORD (not a global
    # guess): success => status done + output_path/candidate_paths
    # populated; failure => status failed/cancelled + error.
    def _find_job(jid: str):
        with P.LOCK:
            cur = P.STATE.get("current")
            if cur and cur.get("id") == jid:
                return cur
            for j in P.STATE.get("queue", []):
                if j.get("id") == jid:
                    return j
            for j in P.STATE.get("history", []):
                if j.get("id") == jid:
                    return j
        return None

    deadline = P.time.time() + 25 * 60  # 25 min timeout
    poll_t0 = P.time.time()
    while True:
        rec = _find_job(job_id)
        if rec is not None:
            status = rec.get("status")
            if status in ("done", "failed", "cancelled"):
                break
        if P.time.time() > deadline:
            h._json({
                "ok": False,
                "error": "render timed out after 25 minutes (the job may still "
                         "finish on the queue)",
                "job_id": job_id,
                "caption": caption,
            }, 504)
            return
        P.time.sleep(1.0)

    rec = _find_job(job_id) or {}
    status = rec.get("status")
    if status != "done":
        err = (rec.get("error") or "render failed").strip()
        low = err.lower()
        # GPU/lock contention or video-in-flight → 503 (transient), not a
        # generic 500: tell the agent it can retry once the GPU frees up.
        if ("in progress" in low or "gpu is busy" in low
                or "already in progress" in low or "contend" in low):
            code = 503
        elif status == "cancelled":
            code = 409
        else:
            code = 500
        h._json({"ok": False, "error": err, "job_id": job_id, "caption": caption}, code)
        return

    # Success — collect the candidate PNG paths the worker recorded.
    params = rec.get("params", {}) or {}
    paths = list(params.get("candidate_paths") or [])
    if not paths and rec.get("output_path"):
        paths = [rec["output_path"]]
    images = [{"path": p, "url": "/file?path=" + P.quote(p)} for p in paths]
    seconds = rec.get("elapsed_sec")
    if seconds is None:
        seconds = round(P.time.time() - poll_t0, 2)
    h._json({
        "ok": True,
        "job_id": job_id,
        "caption": caption,
        "images": images,
        "seconds": seconds,
    })


def _library_errors(fn):
    @wraps(fn)
    def checked(h, *args):
        try:
            return fn(h, *args)
        except LibraryError as exc:
            h._json({"error": str(exc), "code": "image_library"}, 503)
    return checked


_INLINE_RENDER = None


def _now_drawing(render_id: str) -> None:
    """What this thread draws from here on, so that Stop finds it (/image/stop). The gate forgets it when it is done."""
    global _INLINE_RENDER
    with P.LOCK:
        _INLINE_RENDER = P._JOB_CTX.job = {"id": render_id}


def _patience(h) -> float:
    """How long this caller stands in line for the graphics chip, in seconds. Nobody at a button does: they are told at
    once. An agent working on a picture while clips are rendered sends X-Phosphene-Wait and gets the chip between two clips."""
    try:
        return max(0.0, min(25.0, float(h.headers.get("X-Phosphene-Wait") or 0)))
    except (AttributeError, TypeError, ValueError):
        return 0.0


#: Pictures somebody pressed Generate for that wait for a guest on the chip to step aside: {render id: stopped meanwhile?}
_ON_HOLD: dict[str, bool] = {}


def _image_gpu(fn):
    """One gate for preparation, inference and postprocessing, shared with video."""
    @wraps(fn)
    @_library_errors
    def guarded(h, path, qs, ctype):
        global _INLINE_RENDER
        stopped = False
        if not P._GPU_LOCK.acquire(timeout=_patience(h)):
            # Work nobody waits for steps aside for a button the person pressed
            # (panel/image_resources.py). Everything else is busy.
            asked = str((getattr(h, "headers", None) or {}).get("X-Render-Id") or "")[:80]
            if asked:
                with P.LOCK:
                    _ON_HOLD[asked] = False
            try:
                got = image_resources.guest_wait(given_up=lambda: _ON_HOLD.get(asked, False))
            finally:
                with P.LOCK:
                    stopped = _ON_HOLD.pop(asked, False)
            if stopped and not got:
                h._json({"error": "Stopped", "code": "cancelled"}, 409)
                return
            if not got:
                h._json({"error": "A render or training job is running. Try again when it finishes."}, 429)
                return
        previous = P._thread_job()
        try:
            P.gpu_gate_mark("image")
            if stopped:                                         # pressed in the moment the guest was done
                h._json({"error": "Stopped", "code": "cancelled"}, 409)
                return None
            return fn(h, path, qs, ctype)
        finally:
            with P.LOCK:
                if _INLINE_RENDER is not None:
                    _INLINE_RENDER = None
                    _img_prog_finish()
                P._JOB_CTX.job = previous
            P.gpu_gate_unmark()
            P._GPU_LOCK.release()
    return guarded


#: From this much memory on, a small tool runs next to a picture that is being drawn in the background instead of
#: after it. Measured on 26 Dec 2026: the video helper peaks at 14.6 GiB, the app with the tool's models in it at 4.5 GB.
BESIDE_GUEST_GB = 32
#: Cutting somebody out of a photo does not touch the GPU line at all: Apple's own tool and some arithmetic. Measured on
#: 28 Dec 2026: 0.5 GiB for a photo of 1280 points, 2.8 GiB for one of 4096. With this much free it runs next to any render.
CUT_OUT_GB = 5.0


def _whole_subject(qs) -> bool:
    """/image/segment?what=subject: everybody in the photo, never a point somebody pressed (that one takes a model on the GPU)."""
    return isinstance(qs, dict) and qs.get("what") == ["subject"]


def _small_tool(fn):
    """Cutting out, selecting, erasing: seconds of work with small models. Nobody waits a minute for that."""
    gated, beside = _image_gpu(fn), _library_errors(fn)

    @wraps(fn)
    def tool(h, path, qs, ctype):
        problem = image_resources.tools_problem()
        if problem:
            h._json({"error": problem[1], "code": problem[0]}, 503)
            return None
        free = P._GPU_LOCK.locked() and (float(P.SYSTEM_RAM_GB or 0) >= BESIDE_GUEST_GB and image_resources.guest_running()
                                         or _whole_subject(qs) and image_resources.memory_free(CUT_OUT_GB))
        return (beside if free else gated)(h, path, qs, ctype)
    return tool


@post("/image/stop")
def post_image_stop(h, path, qs, ctype):
    payload = _read_json_payload(h)
    if payload is None:
        return
    with P.LOCK:
        job = _INLINE_RENDER
        matched = job is not None and job["id"] == payload.get("render_id")
        if matched:
            job["cancel_requested"] = True
            procs = P.agent_image_engine.snapshot_active_image_procs()
        waiting = not matched and str(payload.get("render_id") or "") in _ON_HOLD
        if waiting:
            _ON_HOLD[str(payload["render_id"])] = True
    if waiting:
        h._json({"ok": True, "stopped": True}); return
    if matched:
        P.agent_image_engine.kill_active_image_procs(procs)
        # A busy native kernel may ignore TERM. Never signal a successor.
        def reap():
            with P.LOCK:
                if _INLINE_RENDER is job:
                    for proc in procs:
                        if proc.poll() is None:
                            try:
                                proc.kill()
                            except OSError:
                                pass
        if procs:
            timer = _threading.Timer(3, reap)
            timer.daemon = True
            timer.start()
    h._json({"ok": matched, "stopped": matched}, 200 if matched else 409)


def _adapter_path(value):
    path = P.Path(value)
    resolved = path.resolve()
    if (not path.is_absolute() or ".." in path.parts
            or not resolved.is_relative_to(P.LORAS_DIR.resolve())
            or path.suffix.lower() != ".safetensors" or resolved.suffix.lower() != ".safetensors"
            or not resolved.is_file()):
        raise ValueError("Choose an installed .safetensors file from your LoRAs folder.")
    return str(resolved)


# JSON-body endpoint for the manual Image Studio. Lives BEFORE
# the urlencoded body parsing because the body is JSON, not form
# data. Drives `/image/generate` — the panel-side counterpart to
# the agent's `generate_shot_images` tool, but with explicit
# engine override so the user can pick a backend in the UI
# without first going through Settings.
@post("/image/generate")
@_image_gpu
def post_image_generate(h, path, qs, ctype) -> None:
    # The chain arm carried this condition; its failure fell
    # through to the chain end, which answers 404.
    if not (ctype.startswith("application/json")):
        h.send_error(404)
        return
    # Content-Length validation — reject unbounded bodies (a misbehaving
    # client could otherwise spool gigabytes into memory). The request
    # is just text + paths so 1 MB is more than enough.
    try:
        length = int(h.headers.get("Content-Length") or "0")
    except ValueError:
        h._json({"error": "invalid Content-Length"}, 400); return
    if length <= 0:
        h._json({"error": "Content-Length required for JSON body"}, 411); return
    MAX_IMAGE_GEN_JSON = 1 * 1024 * 1024
    if length > MAX_IMAGE_GEN_JSON:
        h._json({"error": f"body too large (max {MAX_IMAGE_GEN_JSON} bytes)"}, 413); return
    try:
        payload = P.json.loads(h.rfile.read(length).decode() or "{}")
    except (P.json.JSONDecodeError, UnicodeDecodeError):
        h._json({"error": "invalid JSON body"}, 400); return

    if not isinstance(payload, dict):
        h._json({"error": "JSON object required"}, 400); return
    render_id = str(payload.get("render_id") or uuid4().hex)
    _now_drawing(render_id)

    raw_user_prompt = (payload.get("prompt") or "").strip()
    pins_in = [dict(p) for p in payload.get("pins") if isinstance(p, dict)] if isinstance(payload.get("pins"), list) else []
    has_pin_content = any(
        str(p.get("text") or "").strip()
        or str(p.get("ref_path") or "").strip()
        or (isinstance(p.get("ref_paths"), list) and any(str(x or "").strip() for x in p.get("ref_paths")))
        for p in pins_in
    )
    if not raw_user_prompt and not has_pin_content and isinstance(payload.get("outpaint"), dict) and any(payload["outpaint"].values()):
        raw_user_prompt = "Continue the picture naturally on every side"      # new edges say what is wanted
    if not raw_user_prompt and not has_pin_content:
        h._json({"error": "prompt is required"}, 400); return

    try:
        n = max(1, min(8, int(payload.get("n", 4))))
    except (TypeError, ValueError):
        n = 4
    aspect = (payload.get("aspect") or "16:9").strip()
    try:
        seed = int(payload.get("seed", -1))
    except (TypeError, ValueError):
        seed = -1
    base_seed = seed if seed >= 0 else None

    # Engine override: "auto" (use saved Settings config), or
    # one of the inline shorthands the modal exposes. Accept both
    # `engine_override` and `engine` (e.g. "ideogram46").
    engine_override = str(payload.get("engine_override") or payload.get("engine") or "auto").strip().lower()

    _img_prog_start(engine_override)
    # Refs: 0-N absolute paths (accept both `refs` and `reference_images`).
    refs_in = payload.get("refs")
    if refs_in is None:
        refs_in = payload.get("reference_images") or []
    if not isinstance(refs_in, list):
        h._json({"error": "refs must be a list of paths"}, 400); return
    import flux3_engine
    _too_many = P.image_refs_refusal(engine_override, refs_in)
    if _too_many:
        h._json({"error": _too_many, "code": "image_refs"}, 400); return
    refs_resolved: list[str] = []
    for r in refs_in:
        if not isinstance(r, str) or not r.strip():
            h._json({"error": "each ref must be a non-empty path"}, 400); return
        try:
            r, rp = P._resolve_image_ref_path(r)
        except OSError:
            h._json({"error": f"ref image not found: {r}"}, 404); return
        # A picture outside uploads/outputs (Desktop, Downloads, an old
        # library) used to be refused here with "ref path not under
        # uploads/outputs" (H15: 6 failed renders on 4 Macs). Like every
        # other render since 5.0.30, it is copied into UPLOADS below;
        # copy_attached_reference resolves symlinks and refuses anything
        # that is not an image, audio or video file, so the JSON body still
        # cannot read /etc/... through this route.
        if not rp.is_file():
            h._json({"error": f"ref image not found: {r}"}, 404); return
        try:
            refs_resolved.append(P.copy_attached_reference(str(rp)))
        except ValueError as exc:
            h._json({"error": str(exc)}, 400); return

    # Resolve optional per-pin reference images (single photo OR up to 3 angles from a
    # Saved Character created with 3 pictures + voice!). Auto-isolate each photo onto a
    # clean neutral studio gray backdrop (~0.24s via Apple Vision ANE) so the reference
    # photo's original background NEVER bleeds into picture 1, and cap smoothly to the
    # active model's max reference slots.
    any_pin_ref = False
    _max_model_refs = P.image_max_refs(engine_override)
    for _pin in pins_in:
        _raw_list: list[str] = []
        if isinstance(_pin.get("ref_paths"), list):
            for _item in _pin.get("ref_paths"):
                _s = str(_item or "").strip()
                if _s and _s not in _raw_list:
                    _raw_list.append(_s)
        _single_raw = str(_pin.get("ref_path") or "").strip()
        if _single_raw and _single_raw not in _raw_list:
            _raw_list.insert(0, _single_raw)
        if not _raw_list:
            continue
        _pin_indices: list[int] = []
        _pin_clean_paths: list[str] = []
        for _ri, _pr_raw in enumerate(_raw_list[:3]):
            # If we already have at least 1 reference for this pin and hit the model's cap, stop adding extra angles
            if _pin_indices and len(refs_resolved) >= _max_model_refs:
                break
            try:
                _, _prp = P._resolve_image_ref_path(_pr_raw)
            except OSError:
                h._json({"error": f"pin ref image not found: {_pr_raw}"}, 404); return
            if not _prp.is_file():
                h._json({"error": f"pin ref image not found: {_pr_raw}"}, 404); return
            try:
                _pr_copied = P.copy_attached_reference(str(_prp))
            except ValueError as exc:
                h._json({"error": str(exc)}, 400); return
            _pr_clean = _pr_copied
            try:
                from PIL import Image as _PILImage  # noqa: PLC0415
                from scripts import image_segment as _iseg_ref  # noqa: PLC0415
                with _PILImage.open(_pr_copied) as _ref_im:
                    _seg_r = _iseg_ref.segment_image(_ref_im, mode="subject", feather=1.5, decontaminate=True)
                if _seg_r is not None and 4.0 <= float(_seg_r.coverage_pct or 0.0) <= 84.0:
                    _cut = _seg_r.cutout_rgba.convert("RGBA")
                    _bbox = _cut.getbbox()
                    if _bbox:
                        _pad = max(16, int(round(max(_bbox[2] - _bbox[0], _bbox[3] - _bbox[1]) * 0.08)))
                        _x0 = max(0, _bbox[0] - _pad)
                        _y0 = max(0, _bbox[1] - _pad)
                        _x1 = min(_cut.width, _bbox[2] + _pad)
                        _y1 = min(_cut.height, _bbox[3] + _pad)
                        _cut = _cut.crop((_x0, _y0, _x1, _y1))
                    _studio_bg = _PILImage.new("RGBA", _cut.size, (128, 128, 128, 255))
                    _studio_bg.alpha_composite(_cut)
                    _sc_dir = P.Path(P.UPLOADS) / "is2_scratch"
                    _sc_dir.mkdir(parents=True, exist_ok=True)
                    _clean_p = _sc_dir / f"pin_ref_clean_{int(P.time.time() * 1000)}_{_ri}.png"
                    _studio_bg.convert("RGB").save(_clean_p, format="PNG")
                    _pr_clean = str(_clean_p)
            except Exception:
                _pr_clean = _pr_copied
            if _pr_clean in refs_resolved:
                _pin_ref_idx = refs_resolved.index(_pr_clean) + 1
            else:
                _too_many_pin = P.image_refs_refusal(engine_override, refs_resolved + [_pr_clean])
                if _too_many_pin:
                    if _pin_indices:
                        break
                    h._json({"error": _too_many_pin, "code": "image_refs"}, 400); return
                refs_resolved.append(_pr_clean)
                _pin_ref_idx = len(refs_resolved)
            _pin_clean_paths.append(_pr_clean)
            if _pin_ref_idx not in _pin_indices:
                _pin_indices.append(_pin_ref_idx)
        if _pin_indices:
            _pin["ref_path"] = _pin_clean_paths[0]
            _pin["ref_paths"] = _pin_clean_paths
            _pin["ref_index"] = _pin_indices[0]
            _pin["ref_indices"] = _pin_indices
            any_pin_ref = True

    # Translate human-friendly "@ref 1" / "ref 1" mentions into exact "picture N" indices
    # (including multi-picture Saved Character groups) and compose Pin Quick Edit instructions.
    from scripts import image_polish as _ipolish  # noqa: PLC0415
    _has_canvas_ref = bool(payload.get("has_canvas")) if "has_canvas" in payload else bool(
        pins_in or payload.get("mask_path") or payload.get("outpaint")
    )
    _num_attached_refs = max(0, len(refs_resolved) - (1 if _has_canvas_ref and refs_resolved else 0))
    _ref_groups = payload.get("ref_groups") if isinstance(payload.get("ref_groups"), list) else None
    if _num_attached_refs > 0 or _ref_groups:
        if raw_user_prompt:
            raw_user_prompt = _ipolish.translate_ref_mentions(
                raw_user_prompt, has_canvas=_has_canvas_ref, num_refs=_num_attached_refs, ref_groups=_ref_groups
            )
        for _pin in pins_in:
            if str(_pin.get("text") or "").strip():
                _pin["text"] = _ipolish.translate_ref_mentions(
                    str(_pin["text"]), has_canvas=_has_canvas_ref, num_refs=_num_attached_refs, ref_groups=_ref_groups
                )
    prompt = _ipolish.compose_pin_prompt(raw_user_prompt, pins_in) if pins_in else raw_user_prompt
    if not prompt:
        h._json({"error": "prompt is required"}, 400); return

    # Optional Image Studio 2.0 universal canvas inputs: brush/auto-select mask,
    # drag-edge outpaint margins, and universal Snapback + Lab colour calibration.
    mask_resolved: str | None = None
    mask_raw = str(payload.get("mask_path") or "").strip()
    if mask_raw:
        try:
            _, mp = P._resolve_image_ref_path(mask_raw)
        except OSError:
            h._json({"error": f"mask image not found: {mask_raw}"}, 404); return
        if not mp.is_file():
            h._json({"error": f"mask image not found: {mask_raw}"}, 404); return
        try:
            mask_resolved = P.copy_attached_reference(str(mp))
        except ValueError as exc:
            h._json({"error": str(exc)}, 400); return

    outpaint_in = payload.get("outpaint") if isinstance(payload.get("outpaint"), dict) else None
    want_snapback = payload.get("snapback")
    if want_snapback is None:
        want_snapback = bool(refs_resolved or mask_resolved)
    else:
        want_snapback = bool(want_snapback)
    want_color_cal = bool(payload.get("color_calibrate", True))
    try:
        mask_feather = max(0.0, min(120.0, float(payload.get("mask_feather", 24.0))))
    except (TypeError, ValueError):
        mask_feather = 24.0

    # Catalogue is centralised in `_build_image_engine_config` so the
    # ``mode == "image"`` queue worker shares the same shorthands.
    is_community = (engine_override == "community_mflux")
    if is_community:
        if payload.get("community_ack") is not True:
            h._json({"error": "Please acknowledge the Third-Party Community Model notice before running an unofficial model.", "code": "community_ack_required"}, 400); return
        from scripts import community_models as _cmod  # noqa: PLC0415
        try:
            comm_repo = _cmod.validate_community_repo_id(str(payload.get("community_repo") or ""))
        except ValueError as e:
            h._json({"error": str(e)}, 400); return
        comm_fam = str(payload.get("community_family") or "").strip().lower() or _cmod.infer_mlx_family(comm_repo)
        if comm_fam != "auto" and comm_fam not in P.agent_image_engine.MFLUX_FAMILY_BIN:
            h._json({"error": "Choose a supported community model family."}, 400); return
        cfg = P.agent_image_engine.ImageEngineConfig(
            kind="mflux",
            mflux_model=comm_repo,
            mflux_family=comm_fam,
            mflux_quantize=None,
            mflux_steps=0,
            mflux_lora_paths=[],
            mflux_lora_scales=[],
        )
    else:
        try:
            cfg = P._build_image_engine_config(engine_override, form=payload)
        except ValueError as e:
            h._json({"error": str(e)}, 400); return

    outpaint_base_path: str | None = None
    outpaint_crop: tuple[int, int, int, int] | None = None
    gen_hold: dict | None = None
    held_photo = ""
    if outpaint_in and refs_resolved:
        from PIL import Image as _PILImage  # noqa: PLC0415
        from scripts import image_polish as _ipolish  # noqa: PLC0415
        try:
            with _PILImage.open(refs_resolved[0]) as _src_im:
                # The edges are counted on the canvas. A picture kept in another size gets as much room, in its own pixels.
                _of = outpaint_in.get("of") if isinstance(outpaint_in.get("of"), list) and len(outpaint_in["of"]) == 2 else _src_im.size
                _by = [_src_im.size[_i] / max(1.0, float(_of[_i] or 0)) if _of[_i] else 1.0 for _i in (0, 1)]
                _more = {_k: round(float(outpaint_in.get(_k, 0) or 0) * _by[_i]) for _k, _i in (("left", 0), ("top", 1), ("right", 0), ("bottom", 1))}
                _plan = _ipolish.outpaint_plan(*_src_im.size, **_more)
                aspect = _plan["aspect"]
                if any(_v > 0 for _v in _more.values()) and P.agent_image_engine.can_hold(cfg, refs_resolved):
                    # FLUX.2 draws around the photo itself, which stays in its place. The blurred edges of a canvas it let stand.
                    _plan = _ipolish.hold_plan(*_src_im.size, **_more)
                    gen_hold, held_photo = {_k: _plan[_k] for _k in ("draw", "seen", "at")}, refs_resolved[0]
                exp_im, exp_mask = _ipolish.prepare_outpaint_canvas(_src_im, **_plan["margins"])
            outpaint_crop = _plan["crop"]
            _prep_dir = P._make_image_output_dir()
            _exp_path = _prep_dir / "outpaint_base.png"
            _msk_path = _prep_dir / "outpaint_mask.png"
            exp_im.save(_exp_path, format="PNG")
            exp_mask.save(_msk_path, format="PNG")
            outpaint_base_path = str(_exp_path)
            refs_resolved[0] = outpaint_base_path
            mask_resolved = str(_msk_path)
        except Exception as exc:
            h._json({"error": f"outpaint preparation failed: {exc}"}, 400); return

    # Optional Style LoRAs (FLUX / Qwen / Z-Image) from Image Studio 2.0 LoRA popover
    loras_in = payload.get("loras")
    if loras_in is not None and (not isinstance(loras_in, list) or len(loras_in) > 4):
        h._json({"error": "Choose up to four LoRAs."}, 400); return
    if loras_in and cfg.kind == "mflux":
        extra_paths: list[str] = list(getattr(cfg, "mflux_lora_paths", None) or [])
        extra_scales: list[float] = list(getattr(cfg, "mflux_lora_scales", None) or [])
        for item in loras_in:
            try:
                lp = _adapter_path(str(item.get("path") or "").strip() if isinstance(item, dict) else "")
            except (ValueError, RuntimeError, OSError) as exc:
                h._json({"error": str(exc)}, 400); return
            try:
                sc = max(0.0, min(2.0, float(item.get("scale", 1.0))))
            except (TypeError, ValueError):
                sc = 1.0
            if lp not in extra_paths:
                extra_paths.append(lp)
                extra_scales.append(sc)
        cfg.mflux_lora_paths = extra_paths
        cfg.mflux_lora_scales = extra_scales
    floor = P.image_floor_refusal(cfg)
    if floor:
        h._json(floor, 400); return
    _min_ref = P.image_min_refs_refusal(cfg, refs_resolved)
    if _min_ref:
        h._json({"error": _min_ref, "code": "image_refs"}, 400); return
    # 4.19.8: a non-commercial image model (Ideogram 4, FLUX.1 Krea [dev],
    # Bria FIBO) runs only after its licence screen was accepted on this Mac.
    _lic = P.licence_refusal_for(P.model_licences.licence_for_image_cfg(cfg))
    if _lic:
        h._json(_lic, 451); return
    # The same rule as the queue: a picture model that is not on this Mac is an
    # offer with its size, never a silent download inside this request. The
    # caller says yes with "download_ok": true and sends it again.
    if not is_community:
        _missing = P.image_model_refusal({**payload, "mode": "image", "engine_override": engine_override,
                                          "download_ok": bool(payload.get("download_ok"))})
        if _missing:
            h._json(_missing, 402 if _missing.get("pro_required") else 503 if _missing.get("pro_setup") else 400); return

    if cfg.kind == "flux3":
        try:
            width, height = P.agent_image_engine.ASPECT_DIMS.get(aspect, (1280, 720))
            flux3_engine.validate(cfg, width, height, refs_resolved, P.SYSTEM_RAM_GB)
        except ValueError as e:
            h._json({"error": str(e)}, 400); return

    # Output dir: panel_uploads/library/manual/<YYYYMMDD>/<unix_ms>/
    # — date-bucketed for directory hygiene PLUS a per-request
    # millisecond subdir so two generations in the same day don't
    # collide on `cand_NN_<family>.png` filenames (the engine
    # picks deterministic names; without the per-request subdir
    # a 10am n=4 batch would be overwritten by an 11am n=2 batch
    # on indices 0-1). The library reader walks recursively so
    # the extra depth is invisible to consumers.
    try:
        out_dir = P._make_image_output_dir()
    except RuntimeError as e:
        h._json({"error": str(e)}, 500); return

    # Pin-to-Layer Turbo: for localized Pin Edits on large canvases, crop a generous
    # contextual ROI patch (~640x640, 2.5x-4x fewer pixels -> 3x-5x faster attention),
    # default Ideogram 4.6 Standard to 8-step Fast Pin, and composite/map lifted RGBA
    # layers pixel-exactly back onto the untouched full-resolution canvas!
    want_pin_layer = bool(payload.get("pin_to_layer", True))
    pin_roi = None
    pin_roi_full_orig_path: str | None = None
    gen_refs = list(refs_resolved)
    if gen_hold:
        gen_refs[0] = held_photo
    gen_aspect = aspect
    gen_prompt = prompt
    pin_quality = (
        "draft" if bool(payload.get("draft"))
        else ("high" if (str(getattr(cfg, "ideogram46_tier", "")).lower() == "max" or str(payload.get("quality") or "").lower() in ("high", "4k"))
              else "standard")
    )
    if (
        want_pin_layer
        and pins_in
        and refs_resolved
        and not any_pin_ref
        and not mask_resolved
        and not outpaint_base_path
        and payload.get("pin_roi", True) is not False
    ):
        try:
            from PIL import Image as _PILImage  # noqa: PLC0415
            from scripts import image_polish as _ipolish  # noqa: PLC0415
            with _PILImage.open(refs_resolved[0]) as _pin_src:
                pin_roi = _ipolish.prepare_pin_roi_crop(_pin_src, pins_in, quality=pin_quality)
            if pin_roi is not None:
                roi_ref_path = out_dir / "pin_roi_ref.png"
                pin_roi.render_image.save(roi_ref_path, format="PNG")
                pin_roi_full_orig_path = refs_resolved[0]
                gen_refs[0] = str(roi_ref_path)
                gen_prompt = _ipolish.compose_pin_prompt(raw_user_prompt, pin_roi.crop_pins)
                if cfg.kind == "ideogram46":
                    gen_aspect = "match"
                else:
                    gen_aspect = "1:1" if abs(pin_roi.render_w - pin_roi.render_h) <= 64 else aspect
        except Exception:
            pin_roi = None

    if any_pin_ref and cfg.kind == "ideogram46":
        gen_aspect = "match"

    # Smart Pin step budget:
    # - Draft: 6 steps (fast layout iteration)
    # - Standard + faces/people/animals/text (high_detail) or Pin+Ref: full 12 steps (sharp likeness!)
    # - Standard simple props: 9 steps
    # - High: full steps (uncapped)
    if (
        want_pin_layer
        and pins_in
        and cfg.kind == "ideogram46"
        and str(getattr(cfg, "ideogram46_tier", "standard")).lower() == "standard"
        and payload.get("fast_pin", True) is not False
        and payload.get("steps") is None
    ):
        if pin_quality == "draft":
            pin_step_cap = 6
        elif any_pin_ref or (pin_roi is not None and pin_roi.high_detail):
            pin_step_cap = int(P.IDEOGRAM46_STEPS)
        elif pin_roi is not None:
            pin_step_cap = 9
        else:
            pin_step_cap = int(P.IDEOGRAM46_DRAFT_STEPS)
        cfg.ideogram46_steps = min(int(cfg.ideogram46_steps or P.IDEOGRAM46_STEPS), pin_step_cap)

    # Masked Inpaint Smart Prep (Brush / Auto-Select -> Inpaint):
    # 1. For subject replacements ("A humanoid monkey"), pre-clear the masked old subject
    #    with LaMa (~0.8s) so old clothing/hair/hands NEVER bleed through onto the new subject.
    # 2. Wrap short prompts with exact spatial & lighting context ("Edit picture 1: ...").
    # 3. Match reference aspect ratio on Ideogram 4.6 so nothing stretches or shifts.
    snap_change_ref_path: str | None = None
    if mask_resolved and refs_resolved and not outpaint_base_path and not pins_in:
        try:
            from PIL import Image as _PILImage  # noqa: PLC0415
            import numpy as _np  # noqa: PLC0415
            from scripts import image_polish as _ipolish  # noqa: PLC0415
            with _PILImage.open(refs_resolved[0]) as _orig_im, _PILImage.open(mask_resolved) as _mk_im:
                _mk_l = _mk_im.convert("L")
                _cov = float((_np.asarray(_mk_l) > 64).mean())
                _precleared = False
                if _ipolish.is_replacement_inpaint_prompt(raw_user_prompt, change=payload.get("mark") == "change") and 0.008 <= _cov <= 0.75:
                    try:
                        from scripts import image_inpaint as _iinp  # noqa: PLC0415
                        _res_pc = _iinp.inpaint_background(_orig_im, _mk_l, dilate_px=19, max_side=1024, root=P.ROOT)
                        _sc_dir = P.Path(P.UPLOADS) / "is2_scratch"
                        _sc_dir.mkdir(parents=True, exist_ok=True)
                        _pc_path = _sc_dir / f"inpaint_preclear_{int(P.time.time() * 1000)}.png"
                        _res_pc.image.save(_pc_path, format="PNG")
                        gen_refs[0] = str(_pc_path)
                        snap_change_ref_path = str(_pc_path)
                        _precleared = True
                    except Exception:
                        _precleared = False
                gen_prompt = _ipolish.compose_mask_inpaint_prompt(raw_user_prompt, _mk_l, precleared=_precleared)
                if cfg.kind == "ideogram46":
                    gen_aspect = "match"
        except Exception:
            pass

    # FLUX.2 draws in any shape: what is changed on the canvas keeps its own. An upright photo came back as 16:9, everybody in it
    # twice as wide. Somebody who picked another shape for it gets that one.
    gen_size: tuple[int, int] | None = None
    if _has_canvas_ref and gen_refs and not gen_hold and P.agent_image_engine.can_hold(cfg, gen_refs):
        try:
            from PIL import Image as _PILImage  # noqa: PLC0415
            from scripts import image_polish as _ipolish  # noqa: PLC0415
            with _PILImage.open(gen_refs[0]) as _own_im:
                _own = _own_im.size
            if mask_resolved or pins_in or aspect.rstrip("s") == _ipolish.nearest_shape(*_own):
                _dims = P.agent_image_engine.ASPECT_DIMS
                _w, _h = _dims.get(gen_aspect, _dims["16:9"])
                gen_size = _ipolish.hold_plan(*_own, area=_w * _h)["draw"]
        except (OSError, ValueError):
            pass

    # Release idle PyTorch MPS cache from SAM 2.1 / LaMa before diffusion so
    # Ideogram 4.6's warm worker stays hot across consecutive edits.
    try:
        from scripts import image_segment as _iseg_flush  # noqa: PLC0415
        _iseg_flush.release_mps_cache(evict_models=True)
    except Exception:
        pass

    t0 = P.time.time()
    try:
        if P._image_job_cancelled():
            raise P.agent_image_engine.ImageJobCancelled("Stopped")
        if (cfg.kind in ("flux3", "h3image", "h3restyle") or cfg.kind == "mflux"
                or (cfg.kind == "ph3image" and cfg.ph3image_warm_service)):
            width, height = gen_hold["draw"] if gen_hold else gen_size or P.agent_image_engine.ASPECT_DIMS.get(gen_aspect, (None, None))
            P._preflight_image_job(cfg, engine_override=engine_override, refs=len(gen_refs),
                                   width=width, height=height)
        if P._image_job_cancelled():
            raise P.agent_image_engine.ImageJobCancelled("Stopped")

        def _on_img_log(line: str) -> None:
            _img_prog_log(line)
            P.push(f"[image] {line}")

        candidates = P.agent_image_engine.generate(
            prompt=gen_prompt, n=n, aspect=gen_aspect,
            output_dir=out_dir,
            base_seed=base_seed,
            refs=gen_refs or None,
            config=cfg,
            on_log=_on_img_log,
            **({"install_env": P._music_install_env()} if cfg.kind == "flux3" else {}),
            **({"hold": gen_hold} if gen_hold else {"size": gen_size} if gen_size else {}),
        )
        if P._image_job_cancelled():
            raise P.agent_image_engine.ImageJobCancelled("Stopped")
    except P.agent_image_engine.ImageJobCancelled:
        h._json({"error": "Stopped", "code": "cancelled"}, 409); return
    except P.RenderRefused as e:
        _code = 402 if e.reason == "pro_required" else 503 if e.reason == "pro_setup" else 400
        h._json({"error": str(e), "code": e.reason}, _code); return
    except PermissionError as e:
        _pro_on = bool(P.pro_is_active())
        h._json({"error": str(e), "code": "pro_setup" if _pro_on else "pro_required"},
                503 if _pro_on else 402); return
    except FileNotFoundError as e:
        h._json({"error": str(e)}, 404); return
    except RuntimeError as e:
        if P._image_job_cancelled():
            h._json({"error": "Stopped", "code": "cancelled"}, 409); return
        # Engine-side failures (missing binary, etc.) → 500 with
        # the engine's own message so the UI surfaces the install
        # hint or whatever else the engine knows about.
        h._json({"error": str(e)}, 500); return
    except ValueError as e:
        h._json({"error": str(e)}, 400); return
    elapsed = round(P.time.time() - t0, 2)

    # Sidecar JSON + universal Snapback/Lab polish + PNG metadata embed so
    # every model gets zero-drift edits and drag-in PNG metadata recall.
    generated_at = P.time.time()
    from PIL import Image as _PILImage  # noqa: PLC0415
    from scripts import image_polish as _ipolish  # noqa: PLC0415
    import image_history as _ihistory  # noqa: PLC0415

    # Pin-to-Layer extraction BEFORE ROI full-frame compositing so SAM 2.1 runs on
    # the fast, tight ~640x640 crop patch (~0.6s) and maps coordinates cleanly to full canvas!
    pin_layers_resp: list[dict] = []
    lifted_tuples: list[tuple] = []
    try:
        if want_pin_layer and pins_in and refs_resolved and candidates and not outpaint_base_path:
            try:
                from scripts import image_segment as _iseg  # noqa: PLC0415
                with _IMG_PROG_LOCK:
                    if _IMG_PROG["active"]:
                        _img_at("lift", 90, 2)
                ed_p = P.Path(str(candidates[0].get("png_path") or ""))
                if ed_p.is_file():
                    if pin_roi is not None:
                        with _PILImage.open(ed_p) as _ei:
                            ed_patch = _ei.convert("RGB")
                            if ed_patch.size != (pin_roi.render_w, pin_roi.render_h):
                                ed_patch = ed_patch.resize((pin_roi.render_w, pin_roi.render_h), _PILImage.Resampling.LANCZOS)
                            lifted, lift_method = _iseg.extract_pin_edit_layers(
                                pin_roi.render_image,
                                ed_patch,
                                pin_roi.crop_pins,
                                decontaminate=True,
                                max_coverage_pct=82.0,
                            )
                        for li_idx, item in enumerate(lifted):
                            lp = out_dir / f"pin_layer_{li_idx:02d}.png"
                            item.image.save(lp, format="PNG")
                            full_x = round((pin_roi.x0 + item.x * pin_roi.crop_w) / max(1, pin_roi.full_w), 4)
                            full_y = round((pin_roi.y0 + item.y * pin_roi.crop_h) / max(1, pin_roi.full_h), 4)
                            full_w = round((item.w * pin_roi.crop_w) / max(1, pin_roi.full_w), 4)
                            full_h = round((item.h * pin_roi.crop_h) / max(1, pin_roi.full_h), 4)
                            lifted_tuples.append((item.image, full_x, full_y, full_w, full_h))
                            pin_layers_resp.append({
                                "name": item.name,
                                "kind": item.kind,
                                "path": str(lp),
                                "url": "/image?path=" + _quote(str(lp), safe=""),
                                "x": full_x,
                                "y": full_y,
                                "w": full_w,
                                "h": full_h,
                                "width": item.image.width,
                                "height": item.image.height,
                                "rgba": True,
                                "method": f"roi_turbo+{lift_method}",
                            })
                    else:
                        orig_p = P.Path(refs_resolved[0])
                        if orig_p.is_file():
                            with _PILImage.open(orig_p) as _oi, _PILImage.open(ed_p) as _ei:
                                lifted, lift_method = _iseg.extract_pin_edit_layers(
                                    _oi.convert("RGB"),
                                    _ei.convert("RGB"),
                                    pins_in,
                                    decontaminate=True,
                                )
                            for li_idx, item in enumerate(lifted):
                                lp = out_dir / f"pin_layer_{li_idx:02d}.png"
                                item.image.save(lp, format="PNG")
                                pin_layers_resp.append({
                                    "name": item.name,
                                    "kind": item.kind,
                                    "path": str(lp),
                                    "url": "/image?path=" + _quote(str(lp), safe=""),
                                    "x": item.x,
                                    "y": item.y,
                                    "w": item.w,
                                    "h": item.h,
                                    "width": item.image.width,
                                    "height": item.image.height,
                                    "rgba": True,
                                    "method": lift_method,
                                })
                _iseg.release_mps_cache(evict_models=False)
            except Exception:
                pin_layers_resp = []

        snap_ref_path = outpaint_base_path or (refs_resolved[0] if refs_resolved else None)
        strict_mask = bool(mask_resolved)
        for c in candidates:
            if P._image_job_cancelled():
                h._json({"error": "Stopped", "code": "cancelled"}, 409); return
            png = c.get("png_path")
            if not png:
                continue
            feather = mask_feather
            if outpaint_crop and P.Path(png).is_file():
                # The model draws in its own size. Laid over the wider picture in full size, what was there stays as sharp as it was.
                with _PILImage.open(png) as _out_im, _PILImage.open(outpaint_base_path) as _ref_im:
                    if _out_im.size != _ref_im.size:
                        feather *= max(1.0, _ref_im.width / max(1, _out_im.width))
                        _out_im.convert("RGB").resize(_ref_im.size, _PILImage.Resampling.LANCZOS).save(png, format="PNG")
            if pin_roi is not None and pin_roi_full_orig_path and P.Path(png).is_file() and P.Path(pin_roi_full_orig_path).is_file():
                try:
                    with _IMG_PROG_LOCK:
                        if _IMG_PROG["active"]:
                            _img_at("set", 95, 1)
                    with _PILImage.open(pin_roi_full_orig_path) as _full_im, _PILImage.open(png) as _crop_out:
                        merged = _ipolish.composite_pin_roi_result(
                            _full_im,
                            _crop_out,
                            pin_roi,
                            feather=max(16.0, mask_feather),
                            color_calibrate=want_color_cal,
                            lifted_layers=lifted_tuples or None,
                        )
                        merged.save(png, format="PNG")
                        c["width"] = pin_roi.full_w
                        c["height"] = pin_roi.full_h
                        c["snapback"] = True
                        c["color_calibrated"] = bool(want_color_cal)
                        c["pin_turbo"] = True
                except Exception:
                    pass
            else:
                # Apply universal Snapback + Lab colour calibration across ALL edit models
                should_polish = (
                    want_snapback
                    and snap_ref_path
                    and P.Path(png).is_file()
                    and P.Path(snap_ref_path).is_file()
                    and (strict_mask or cfg.kind != "ideogram46" or want_color_cal)
                )
                if should_polish:
                    try:
                        with _PILImage.open(png) as _out_im, _PILImage.open(snap_ref_path) as _ref_im:
                            _mask_im = None
                            if mask_resolved and P.Path(mask_resolved).is_file():
                                _mask_im = _PILImage.open(mask_resolved).convert("L")
                            _cref_im = None
                            if snap_change_ref_path and P.Path(snap_change_ref_path).is_file():
                                _cref_im = _PILImage.open(snap_change_ref_path).convert("RGB")
                            if strict_mask and _ref_im.width * _ref_im.height > _out_im.width * _out_im.height:
                                # The model draws in its own size. What was not marked keeps its size and stays as sharp as it was.
                                feather *= max(1.0, _ref_im.width / max(1, _out_im.width))
                                _out_im = _out_im.convert("RGB").resize(_ref_im.size, _PILImage.Resampling.LANCZOS)
                            polished = _ipolish.apply_universal_snapback(
                                _out_im,
                                _ref_im,
                                mask=_mask_im,
                                feather=feather,
                                color_calibrate=want_color_cal,
                                strict_mask=strict_mask,
                                allow_subject_overflow=bool(strict_mask and not outpaint_base_path),
                                change_reference=_cref_im,
                            )
                            polished.save(png, format="PNG")
                            c["width"], c["height"] = polished.size
                            c["snapback"] = True
                            c["color_calibrated"] = bool(want_color_cal)
                    except Exception:
                        pass
            if outpaint_crop and P.Path(png).is_file():
                with _PILImage.open(png) as _out_im:
                    _cut_im = _out_im.crop(outpaint_crop)
                _cut_im.save(png, format="PNG")
                c["width"], c["height"] = _cut_im.size

            if snap_ref_path and not outpaint_crop and not pin_layers_resp and _ipolish.came_back(png, snap_ref_path):
                c["unchanged"] = True

            # Embed PNG metadata chunk for 1-click drag-in recall
            try:
                _ihistory.embed_png_metadata(png, {
                    "prompt": prompt,
                    "engine": engine_override or c.get("engine"),
                    "family": c.get("family"),
                    "model": c.get("model"),
                    "seed": c.get("seed"),
                    "width": c.get("width"),
                    "height": c.get("height"),
                    "aspect": aspect,
                    "snapback": bool(c.get("snapback", False)),
                    "color_calibrated": bool(c.get("color_calibrated", False)),
                    "generated_at": generated_at,
                })
            except Exception:
                pass

            sidecar_path = P.Path(png).with_suffix(P.Path(png).suffix + ".json")
            sidecar = {
                "schema": "phosphene/library/image@1",
                "png_path": png,
                "prompt": prompt,
                "refs": list(refs_resolved),
                "engine": c.get("engine"),
                "family": c.get("family"),
                "model": c.get("model"),
                "seed": c.get("seed"),
                "width": c.get("width"),
                "height": c.get("height"),
                "aspect": aspect,
                "session_id": None,
                "shot_label": None,
                "take_index": None,
                "generated_at": generated_at,
                "refs_ignored": c.get("refs_ignored", False),
                "snapback": bool(c.get("snapback", False)),
                "color_calibrated": bool(c.get("color_calibrated", False)),
                "source": "panel.image_studio",
                **({"natural_skin": True} if c.get("natural_skin") else {}),
                **({"flux3": c} if cfg.kind == "flux3" else {}),
                **(P._ideogram46_sidecar_credit(c) if cfg.kind == "ideogram46" else {}),
            }
            try:
                sidecar_path.write_text(P.json.dumps(sidecar, indent=2), encoding="utf-8")
            except OSError:
                pass  # best-effort

    finally:
        _img_prog_finish()

    # Optional non-destructive Edit Tree recording
    tree_resp: dict = {}
    if candidates and (payload.get("tree_id") or payload.get("record_tree")):
        try:
            c0 = candidates[0]
            op_kind = "outpaint" if outpaint_base_path else ("inpaint" if mask_resolved else ("pin_edit" if pins_in else ("edit" if refs_resolved else "generate")))
            op_label = str(payload.get("op_label") or "").strip() or (
                "Expand frame" if op_kind == "outpaint"
                else "Brush inpaint" if op_kind == "inpaint"
                else f"Pin (1): {str(pins_in[0].get('text') or '')[:32]}" if op_kind == "pin_edit"
                else "Edit" if op_kind == "edit"
                else "Original"
            )
            store = _ihistory.EditTreeStore(P.STATE_DIR)
            rec = store.add_version(
                image_path=str(c0.get("png_path") or ""),
                label=op_label,
                op=op_kind,
                tree_id=str(payload.get("tree_id") or "").strip() or None,
                parent_id=str(payload.get("parent_id") or "").strip() or None,
                prompt=prompt,
                engine=engine_override,
                seed=c0.get("seed"),
                width=c0.get("width"),
                height=c0.get("height"),
                aspect=aspect,
                snapback=bool(c0.get("snapback", False)),
            )
            tree_resp = {"tree": rec["tree"], "node": rec["node"]}
        except LibraryError:
            raise
        except Exception as exc:
            raise LibraryError("Could not save this image to your project.") from exc

    extra_resp = {}
    if cfg.kind == "ideogram46" and candidates:
        c0 = candidates[0]
        mp_txt = str(c0.get("magic_prompt_text") or "")
        steps_used = int(c0.get("steps") or cfg.ideogram46_steps or P.IDEOGRAM46_STEPS)
        extra_resp = {
            "tier": str(c0.get("tier") or cfg.ideogram46_tier or "standard"),
            "steps": steps_used,
            "draft": (steps_used == int(P.IDEOGRAM46_DRAFT_STEPS)),
            "snapback": bool(c0.get("snapback", cfg.ideogram46_snapback)),
            "magic_prompt_used": bool(c0.get("magic_prompt_used", False)),
            "magic_prompt_text": mp_txt,
            "rewritten_prompt": mp_txt,
        }

    h._json({
        "ok": True,
        "candidates": candidates,
        "elapsed_seconds": elapsed,
        "engine": cfg.kind + (f"/{cfg.mflux_family}" if cfg.kind == "mflux" else ""),
        "model": (f"{P.PH3IMAGE_REPO}@{P.PH3IMAGE_REVISION[:7]}" if cfg.kind == "ph3image"
                  else f"{P.H3IMAGE_REPO}@{P.H3IMAGE_REVISION[:7]}" if cfg.kind == "h3image"
                  else f"{P.H3RESTYLE_REPO}@{P.H3RESTYLE_REVISION[:7]}" if cfg.kind == "h3restyle"
                  else f"{P.ideogram46_status()['repo']}@{P.ideogram46_status()['revision'][:7]}" if cfg.kind == "ideogram46"
                  else getattr(cfg, "mflux_model", None) or cfg.kind),
        "output_dir": str(out_dir),
        **({"pin_layers": pin_layers_resp} if pin_layers_resp else {}),
        **({"pin_turbo": True} if pin_roi is not None else {}),
        **extra_resp,
        **tree_resp,
    })


def _read_json_payload(h, max_bytes: int = 1 * 1024 * 1024) -> dict | None:
    try:
        length = int(h.headers.get("Content-Length") or "0")
    except ValueError:
        h._json({"error": "invalid Content-Length"}, 400); return None
    if length <= 0:
        h._json({"error": "Content-Length required for JSON body"}, 411); return None
    if length > max_bytes:
        h._json({"error": f"body too large (max {max_bytes} bytes)"}, 413); return None
    try:
        data = P.json.loads(h.rfile.read(length).decode("utf-8") or "{}")
    except (P.json.JSONDecodeError, UnicodeDecodeError):
        h._json({"error": "invalid JSON body"}, 400); return None
    if not isinstance(data, dict):
        h._json({"error": "JSON object required"}, 400); return None
    return data


@post("/image/segment")
@_small_tool
def post_image_segment(h, path, qs, ctype) -> None:
    """1-click local Auto-Select Subject / Background / Point & RGBA PNG cutout."""
    payload = _read_json_payload(h)
    if payload is None:
        return
    src_raw = str(payload.get("path") or "").strip()
    if not src_raw:
        h._json({"error": "path is required"}, 400); return
    try:
        _, rp = P._resolve_image_ref_path(src_raw)
    except OSError:
        h._json({"error": f"image not found: {src_raw}"}, 404); return
    if not rp.is_file():
        h._json({"error": f"image not found: {src_raw}"}, 404); return
    try:
        safe_src = P.copy_attached_reference(str(rp))
    except ValueError as exc:
        h._json({"error": str(exc)}, 400); return

    mode = "subject" if _whole_subject(qs) else str(payload.get("mode") or "subject").strip().lower()
    point = None
    if isinstance(payload.get("point"), (list, tuple)) and len(payload["point"]) >= 2:
        try:
            point = (float(payload["point"][0]), float(payload["point"][1]))
        except (TypeError, ValueError):
            point = None
    points = payload.get("points") if isinstance(payload.get("points"), list) else None
    decontaminate = bool(payload.get("decontaminate", True))
    try:
        feather_px = max(0.0, min(20.0, float(payload.get("feather", 2.0))))
    except (TypeError, ValueError):
        feather_px = 2.0

    from pathlib import Path as _Path  # noqa: PLC0415
    import uuid as _uuid  # noqa: PLC0415
    from urllib.parse import quote as _quote  # noqa: PLC0415
    from PIL import Image as _PILImage  # noqa: PLC0415
    from scripts import image_segment as _iseg  # noqa: PLC0415
    import image_history as _ihistory  # noqa: PLC0415

    t0 = P.time.time()
    try:
        out_dir = P._make_image_output_dir()
        with _PILImage.open(safe_src) as im:
            res = _iseg.segment_image(
                im, mode=mode, point=point, points=points,
                feather_px=feather_px, decontaminate=decontaminate,
            )
        mask_path = out_dir / "segment_mask.png"
        cutout_path = out_dir / "cutout_rgba.png"
        res.mask.save(mask_path, format="PNG")
        res.cutout_rgba.save(cutout_path, format="PNG")
        _ihistory.embed_png_metadata(cutout_path, {
            "op": "remove_bg" if mode == "subject" else f"segment_{mode}",
            "source_path": safe_src,
            "width": res.cutout_rgba.width,
            "height": res.cutout_rgba.height,
            "rgba": True,
            "method": res.method,
        })
    except _iseg.NothingToCut as exc:
        h._json({"error": str(exc), "code": "nobody"}, 422); return
    except Exception as exc:
        h._json({"error": f"segmentation failed: {exc}"}, 500); return

    tree_resp = {}
    if payload.get("record_tree"):
        try:
            store = _ihistory.EditTreeStore(P.STATE_DIR)
            rec = store.add_version(
                image_path=str(cutout_path),
                label=str(payload.get("label") or ("Cutout RGBA" if mode == "subject" else "Background Cutout")),
                op="remove_bg",
                tree_id=str(payload.get("tree_id") or "").strip() or None,
                parent_id=str(payload.get("parent_id") or "").strip() or None,
                width=res.cutout_rgba.width,
                height=res.cutout_rgba.height,
                rgba=True,
            )
            tree_resp = {"tree": rec["tree"], "node": rec["node"]}
        except LibraryError:
            raise
        except Exception as exc:
            raise LibraryError("Could not save this image to your project.") from exc

    h._json({
        "ok": True,
        "mode": mode,
        "method": res.method,
        "coverage_pct": res.coverage_pct,
        "instances": getattr(res, "instances", 1),
        "hint": getattr(res, "hint", ""),
        "width": res.cutout_rgba.width,
        "height": res.cutout_rgba.height,
        "mask_path": str(mask_path),
        "mask_url": "/image?path=" + _quote(str(mask_path), safe=""),
        "cutout_path": str(cutout_path),
        "cutout_url": "/image?path=" + _quote(str(cutout_path), safe=""),
        "elapsed_seconds": round(P.time.time() - t0, 3),
        **tree_resp,
    })


@post("/image/split_layers")
@_small_tool
def post_image_split_layers(h, path, qs, ctype) -> None:
    """1-click Layer Split: extract every foreground instance + cleanly inpainted background."""
    payload = _read_json_payload(h)
    if payload is None:
        return
    src_raw = str(payload.get("path") or "").strip()
    if not src_raw:
        h._json({"error": "path is required"}, 400); return
    try:
        _, rp = P._resolve_image_ref_path(src_raw)
    except OSError:
        h._json({"error": f"image not found: {src_raw}"}, 404); return
    if not rp.is_file():
        h._json({"error": f"image not found: {src_raw}"}, 404); return
    try:
        safe_src = P.copy_attached_reference(str(rp))
    except ValueError as exc:
        h._json({"error": str(exc)}, 400); return

    from PIL import Image as _PILImage, ImageFilter as _PILFilter  # noqa: PLC0415
    from scripts import image_segment as _iseg  # noqa: PLC0415
    import image_history as _ihistory  # noqa: PLC0415
    import numpy as _np  # noqa: PLC0415

    t0 = P.time.time()
    fg_mask_path: str = ""
    try:
        out_dir = P._make_image_output_dir()
        with _PILImage.open(safe_src) as im:
            src_w, src_h = im.size
            items, method = _iseg.split_into_layers(im, decontaminate=bool(payload.get("decontaminate", True)), people=bool(payload.get("people")))
        if not items:
            h._json({"ok": False, "nobody": True, "far": method == "far", "error": "Nobody to cut out was found."}); return
        layers_out = []
        union_mask = _np.zeros((src_h, src_w), dtype=_np.uint8)
        for idx, it in enumerate(items):
            fname = f"layer_{idx:02d}_{it.kind}.png"
            lp = out_dir / fname
            cut = it.rgba and it.kind != "background"
            # A cut-out knows its photo and its place in it.
            it.image.save(lp, format="PNG", pnginfo=_ihistory.png_info({"op": "cut_out", "source_path": safe_src, "at": [it.x, it.y, it.w, it.h]}) if cut else None)
            if cut:
                alpha_ch = _np.asarray(it.image.convert("RGBA"), dtype=_np.uint8)[:, :, 3]
                px0 = max(0, min(src_w, int(round(it.x * src_w))))
                py0 = max(0, min(src_h, int(round(it.y * src_h))))
                pw = min(alpha_ch.shape[1], src_w - px0)
                ph = min(alpha_ch.shape[0], src_h - py0)
                if pw > 0 and ph > 0:
                    union_mask[py0:py0 + ph, px0:px0 + pw] = _np.maximum(
                        union_mask[py0:py0 + ph, px0:px0 + pw],
                        (alpha_ch[:ph, :pw] > 20).astype(_np.uint8) * 255,
                    )
            layers_out.append({
                "name": it.name,
                "kind": it.kind,
                "path": str(lp),
                "url": "/image?path=" + _quote(str(lp), safe=""),
                "x": it.x,
                "y": it.y,
                "w": it.w,
                "h": it.h,
                "width": it.image.width,
                "height": it.image.height,
                "rgba": it.rgba,
                "person": it.person,
                "face": it.face,
                **({"gloss": it.gloss} if it.gloss else {}),
                **_home_out(it, out_dir, f"layer_{idx:02d}_home"),
            })
            if it.hole is not None:
                union_mask = _np.maximum(union_mask, _np.asarray(it.hole, dtype=_np.uint8))
        if union_mask.any():
            m_im = _PILImage.fromarray(union_mask, mode="L").filter(_PILFilter.MaxFilter(21))
            mp = out_dir / "split_fg_mask.png"
            m_im.save(mp, format="PNG")
            fg_mask_path = str(mp)
        _iseg.release_mps_cache(evict_models=False)
    except Exception as exc:
        h._json({"error": f"split_layers failed: {exc}"}, 500); return

    h._json({
        "ok": True,
        "method": method,
        "layers": layers_out,
        "source_path": safe_src,
        "fg_mask_path": fg_mask_path,
        "elapsed_seconds": round(P.time.time() - t0, 3),
    })


def _home_out(item, out_dir, name: str) -> dict:
    """The untouched photo around a cut-out, for as long as it stands where it was cut."""
    if item.home is None or not item.home_at:
        return {}
    p = out_dir / f"{name}.png"
    item.home.save(p, format="PNG")
    x, y, w, h = item.home_at
    return {"home": {"path": str(p), "x": x, "y": y, "w": w, "h": h}}


@post("/image/home/cut")
def post_image_home_cut(h, path, qs, ctype) -> None:
    """The room behind somebody was changed in one spot (`mask`, white, over the whole picture). The untouched
    photo around them ({path, x, y, w, h}, see _home_out) lets that spot through and stays as it was elsewhere."""
    payload = _read_json_payload(h)
    if payload is None:
        return
    import cv2  # noqa: PLC0415
    import numpy as np  # noqa: PLC0415
    from PIL import Image as _PILImage  # noqa: PLC0415
    out = []
    try:
        with _PILImage.open(_own_picture(payload.get("mask"))) as im:
            mask = np.asarray(im.convert("L"))
        out_dir = P._make_image_output_dir()
        for i, hm in enumerate((payload.get("homes") or [])[:24]):
            with _PILImage.open(_own_picture(hm.get("path"))) as im:
                patch = np.asarray(im.convert("RGBA")).copy()
            ph, pw = patch.shape[:2]
            x, y, w, hh = (float(hm[k]) for k in ("x", "y", "w", "h"))
            # Where the patch lies in the mask, read at the patch's own size.
            mh, mw = mask.shape[:2]
            to = np.float32([[w * mw / pw, 0, x * mw], [0, hh * mh / ph, y * mh]])
            spot = cv2.warpAffine(mask, to, (pw, ph), flags=cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP)
            r = max(3, round(ph / max(hh, 1e-3) * 0.016))
            spot = cv2.dilate((spot > 60).astype(np.uint8) * 255, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1, 2 * r + 1)))
            spot = cv2.GaussianBlur(spot, (0, 0), r / 3).astype(np.float32) / 255
            patch[..., 3] = np.clip(patch[..., 3] * (1 - spot), 0, 255).astype(np.uint8)
            p = out_dir / f"home_{i:02d}.png"
            _PILImage.fromarray(patch).save(p, format="PNG")
            out.append(str(p))
    except (OSError, ValueError, KeyError, TypeError) as exc:
        h._json({"error": f"the photo around them could not be kept: {exc}"}, 400); return
    h._json({"ok": True, "homes": out})


@post("/image/extract_layer")
@_small_tool
def post_image_extract_layer(h, path, qs, ctype) -> None:
    """Pop any selected/masked object (lamp, lighthouse, prop) into its own RGBA layer + LaMa background."""
    payload = _read_json_payload(h)
    if payload is None:
        return
    src_raw = str(payload.get("path") or "").strip()
    mask_raw = str(payload.get("mask_path") or "").strip()
    if not src_raw or not mask_raw:
        h._json({"error": "path and mask_path are required"}, 400); return
    try:
        _, rp = P._resolve_image_ref_path(src_raw)
        _, mp = P._resolve_image_ref_path(mask_raw)
    except OSError:
        h._json({"error": "image or mask not found"}, 404); return
    if not rp.is_file() or not mp.is_file():
        h._json({"error": "image or mask not found"}, 404); return
    try:
        safe_src = P.copy_attached_reference(str(rp))
        safe_mask = P.copy_attached_reference(str(mp))
    except ValueError as exc:
        h._json({"error": str(exc)}, 400); return

    from pathlib import Path as _Path  # noqa: PLC0415
    import uuid as _uuid  # noqa: PLC0415
    from urllib.parse import quote as _quote  # noqa: PLC0415
    from PIL import Image as _PILImage  # noqa: PLC0415
    from scripts import image_segment as _iseg  # noqa: PLC0415

    t0 = P.time.time()
    try:
        out_dir = P._make_image_output_dir()
        label = str(payload.get("name") or "Extracted Layer").strip()[:40] or "Extracted Layer"
        with _PILImage.open(safe_src) as im, _PILImage.open(safe_mask) as mk:
            bg_it, obj_it, method = _iseg.extract_masked_layer(
                im,
                mk,
                name=label,
                decontaminate=bool(payload.get("decontaminate", True)),
                snap_to_object=bool(payload.get("snap_to_object", True)),
            )
        bg_path = out_dir / "extracted_bg.png"
        obj_path = out_dir / "extracted_object_rgba.png"
        bg_it.image.save(bg_path, format="PNG")
        obj_it.image.save(obj_path, format="PNG")
    except ValueError as exc:
        h._json({"error": str(exc)}, 400); return
    except Exception as exc:
        h._json({"error": f"extract_layer failed: {exc}"}, 500); return

    h._json({
        "ok": True,
        "method": method,
        "background": {
            "name": bg_it.name,
            "path": str(bg_path),
            "url": "/image?path=" + _quote(str(bg_path), safe=""),
            "width": bg_it.image.width,
            "height": bg_it.image.height,
        },
        "object": {
            "name": obj_it.name,
            "path": str(obj_path),
            "url": "/image?path=" + _quote(str(obj_path), safe=""),
            "x": obj_it.x,
            "y": obj_it.y,
            "w": obj_it.w,
            "h": obj_it.h,
            "width": obj_it.image.width,
            "height": obj_it.image.height,
            "rgba": True,
            **_home_out(obj_it, out_dir, "extracted_home"),
        },
        "elapsed_seconds": round(P.time.time() - t0, 3),
    })


@post("/image/upscale")
@_image_gpu
def post_image_upscale(h, path, qs, ctype) -> None:
    """Fast local 2x image upscaler."""
    payload = _read_json_payload(h)
    if payload is None:
        return
    engine_mode = str(payload.get("mode") or "fast").strip().lower()
    is_4k = engine_mode == "seedvr2_4k"

    src_raw = str(payload.get("path") or "").strip()
    if not src_raw:
        h._json({"error": "path is required"}, 400); return
    try:
        _, rp = P._resolve_image_ref_path(src_raw)
    except OSError:
        h._json({"error": f"image not found: {src_raw}"}, 404); return
    if not rp.is_file():
        h._json({"error": f"image not found: {src_raw}"}, 404); return
    try:
        safe_src = P.copy_attached_reference(str(rp))
    except ValueError as exc:
        h._json({"error": str(exc)}, 400); return

    if not is_4k and payload.get("scale", 2) not in (2, "2"):
        h._json({"error": "Only 2x upscaling is available."}, 400); return

    from pathlib import Path as _Path  # noqa: PLC0415
    import uuid as _uuid  # noqa: PLC0415
    from urllib.parse import quote as _quote  # noqa: PLC0415
    from PIL import Image as _PILImage  # noqa: PLC0415
    from scripts import image_upscale as _iup  # noqa: PLC0415
    import image_history as _ihistory  # noqa: PLC0415

    t0 = P.time.time()
    try:
        out_dir = P._make_image_output_dir()
        prev_meta = _ihistory.read_png_metadata(safe_src, roots=_metadata_roots())
        with _PILImage.open(safe_src) as im:
            res = _iup.upscale_seedvr2_4k(im, root=P.ROOT) if is_4k else _iup.upscale_image(im, root=P.ROOT)
        shot = P.re.sub(r"^\d+_", "", _Path(safe_src).stem)                   # a shot keeps its name when it is made larger
        out_path = out_dir / (f"{shot}_{'4k' if is_4k else f'{res.scale}x'}.png" if "_Shot_" in shot else "upscale_4k_seedvr2.png" if is_4k else f"upscale_{res.scale}x.png")
        res.image.save(out_path, format="PNG")
        _ihistory.embed_png_metadata(out_path, {
            **(prev_meta if prev_meta.get("found") else {}),
            "op": f"upscale_{res.scale}x",
            "source_path": safe_src,
            "width": res.width,
            "height": res.height,
            "upscale_method": res.method,
        })
    except ValueError as exc:
        h._json({"error": str(exc)}, 400); return
    except Exception as exc:
        h._json({"error": f"upscale failed: {exc}"}, 500); return

    tree_resp = {}
    if payload.get("record_tree"):
        try:
            store = _ihistory.EditTreeStore(P.STATE_DIR)
            rec = store.add_version(
                image_path=str(out_path),
                label=f"Upscale {res.scale}× ({res.width}×{res.height})",
                op=f"upscale_{res.scale}x",
                tree_id=str(payload.get("tree_id") or "").strip() or None,
                parent_id=str(payload.get("parent_id") or "").strip() or None,
                prompt=str(prev_meta.get("prompt") or ""),
                engine=str(prev_meta.get("engine") or ""),
                seed=prev_meta.get("seed"),
                width=res.width,
                height=res.height,
                rgba=(res.image.mode == "RGBA"),
            )
            tree_resp = {"tree": rec["tree"], "node": rec["node"]}
        except LibraryError:
            raise
        except Exception as exc:
            raise LibraryError("Could not save this image to your project.") from exc

    h._json({
        "ok": True,
        "scale": res.scale,
        "method": res.method,
        "width": res.width,
        "height": res.height,
        "png_path": str(out_path),
        "url": "/image?path=" + _quote(str(out_path), safe=""),
        "elapsed_seconds": round(P.time.time() - t0, 3),
        **tree_resp,
    })


def _metadata_roots():
    from panel.routes_files import _output_roots
    return [*_output_roots(), P.UPLOADS, P.STATE_DIR, P._CHARACTERS_CACHE_PATH]


def _own_picture(raw) -> P.Path:
    """A picture the Studio keeps itself, wherever a link leads. Anything else is refused as if it were not there."""
    _, rp = P._resolve_image_ref_path(str(raw or ""))
    rp = rp.resolve()
    if not rp.is_file() or not any(rp.is_relative_to(P.Path(r).resolve()) for r in _metadata_roots()):
        raise FileNotFoundError(f"image not found: {raw}")
    return rp


@post("/image/metadata")
def post_image_metadata(h, path, qs, ctype) -> None:
    """Read embedded Phosphene PNG chunk or sidecar metadata for drag-in recall."""
    payload = _read_json_payload(h)
    if payload is None:
        return
    src_raw = str(payload.get("path") or "").strip()
    if not src_raw:
        h._json({"error": "path is required"}, 400); return
    from panel.routes_files import IMAGE_ROUTE_EXTS
    import image_history as _ihistory
    try:
        _, rp = P._resolve_image_ref_path(src_raw)
        rp = rp.resolve()
        if rp.suffix.lower() not in IMAGE_ROUTE_EXTS:
            raise PermissionError()
        meta = _ihistory.read_png_metadata(rp, roots=_metadata_roots())
    except (PermissionError, RuntimeError, ValueError):
        h._json({"error": "Choose a picture from the image library."}, 403); return
    except OSError:
        h._json({"error": "Image not found."}, 404); return
    if not rp.is_file():
        h._json({"error": "Image not found."}, 404); return
    h._json({"ok": True, "metadata": meta})


@get("/image/tree")
@_library_errors
def get_image_tree(h, parsed) -> None:
    """List recent non-destructive image edit trees or fetch one by ?id=..."""
    import image_history as _ihistory  # noqa: PLC0415
    qs = parse_qs(parsed.query)
    tid = (qs.get("id") or [""])[0].strip()
    store = _ihistory.EditTreeStore(P.STATE_DIR)
    if tid:
        tree = store.get_tree(tid)
        if not tree:
            h._json({"error": "tree not found"}, 404); return
        h._json({"ok": True, "tree": tree, **feature_extensions.tree_notes(tid)}); return
    try:
        offset = max(0, int(qs.get("offset", ["0"])[0]))
        limit = min(500, max(1, int(qs.get("limit", ["100"])[0])))
    except ValueError:
        h._json({"error": "Use whole numbers for offset and limit."}, 400); return
    trees, total = store.page(offset=offset, limit=limit)
    h._json({"ok": True, "trees": trees, "total": total, "offset": offset, "limit": limit})


#: What a layer of the Images tab is. Everything else a layer carries belongs to a feature: feature_extensions keeps it.
_LAYER_FIELDS = frozenset({"type", "name", "isBase", "path", "x", "y", "w", "h", "visible", "rgba",
                           "opacity", "blend", "text", "font", "size", "color", "rot", "flipX", "flipY",
                           "locked", "adj"})


def _document_layers(payload):
    layers = payload.get("layers")
    if layers is None:
        return None
    if not isinstance(layers, list) or not all(isinstance(item, dict) for item in layers):
        raise ValueError("Could not read the layers. Your project has not been changed.")
    if len(layers) > 256:
        raise ValueError("Too many layers. Reduce this project to 256 layers or fewer before saving.")
    kept = [feature_extensions.kept_layer(item, _LAYER_FIELDS) for item in layers]
    try:
        _json.dumps(kept, allow_nan=False)      # no page can read a list of projects with a NaN in it, and then none of them opens
    except ValueError:
        raise ValueError("Could not read the layers. Your project has not been changed.") from None
    return kept


@post("/image/tree")
@_library_errors
def post_image_tree(h, path, qs, ctype) -> None:
    """Record or update a non-destructive version/layered document node in the Edit Tree."""
    payload = _read_json_payload(h)
    if payload is None:
        return
    try:
        layers_clean = _document_layers(payload)
    except ValueError as exc:
        h._json({"error": str(exc)}, 400); return
    import image_history as _ihistory  # noqa: PLC0415
    store = _ihistory.EditTreeStore(P.STATE_DIR)

    upd_nid = str(payload.get("update_node_id") or "").strip()
    upd_tid = str(payload.get("tree_id") or "").strip()
    img_raw = str(payload.get("path") or "").strip()
    rp_str = ""
    if img_raw:
        try:
            _, rp = P._resolve_image_ref_path(img_raw)
        except OSError:
            h._json({"error": f"image not found: {img_raw}"}, 404); return
        if not rp.is_file():
            h._json({"error": f"image not found: {img_raw}"}, 404); return
        rp_str = str(rp)

    if upd_nid and upd_tid and layers_clean is not None:
        rec = store.update_node_layers(
            tree_id=upd_tid,
            node_id=upd_nid,
            layers=layers_clean,
            image_path=rp_str or None, width=payload.get("width"), height=payload.get("height"),
            project_name=str(payload.get("project_name") or "").strip() or None,
            window=str(payload.get("window") or "")[:20],
            seen=payload["seen"] if isinstance(payload.get("seen"), int) else None,
        )
        if rec and rec.get("elsewhere"):
            # Another window has saved into this version since: nobody's work is written over, and this becomes one of its own.
            was = rec["elsewhere"]
            rec = store.add_version(
                image_path=rp_str or str(was.get("path") or ""), label=str(payload.get("label") or "Version"), op="layers",
                tree_id=upd_tid, parent_id=upd_nid, width=payload.get("width"), height=payload.get("height"),
                aspect=str(payload.get("aspect") or ""), layers=layers_clean,
            )
            h._json({"ok": True, "elsewhere": True, "tree": rec["tree"], "node": rec["node"]}); return
        if rec:
            _drop_spare_picture(rec.get("spare") or "")
            h._json({"ok": True, "tree": rec["tree"], "node": rec["node"]}); return
        h._json({"error": "This version no longer exists. Save a new version."}, 409); return

    if not rp_str:
        h._json({"error": "path is required"}, 400); return
    rec = store.add_version(
        image_path=rp_str,
        label=str(payload.get("label") or "Version"),
        op=str(payload.get("op") or "snapshot"),
        tree_id=upd_tid or None,
        parent_id=str(payload.get("parent_id") or "").strip() or None,
        prompt=str(payload.get("prompt") or ""),
        engine=str(payload.get("engine") or ""),
        seed=payload.get("seed"),
        width=payload.get("width"),
        height=payload.get("height"),
        aspect=str(payload.get("aspect") or ""),
        rgba=bool(payload.get("rgba", False)),
        snapback=bool(payload.get("snapback", False)),
        layers=layers_clean,
        project_name=str(payload.get("project_name") or "").strip() or None,
    )
    h._json({"ok": True, "tree": rec["tree"], "node": rec["node"]})


@post("/image/project/rename")
@_library_errors
def post_image_project_rename(h, path, qs, ctype) -> None:
    """Rename an Image Studio layered project."""
    payload = _read_json_payload(h)
    if payload is None:
        return
    tid = str(payload.get("tree_id") or "").strip()
    name = str(payload.get("name") or "").strip()
    if not tid or not name:
        h._json({"error": "tree_id and name are required"}, 400); return
    import image_history as _ihistory  # noqa: PLC0415
    store = _ihistory.EditTreeStore(P.STATE_DIR)
    tree = store.rename_tree(tree_id=tid, name=name)
    if not tree:
        h._json({"error": "project not found"}, 404); return
    h._json({"ok": True, "tree": tree})


@post("/image/project/star")
@_library_errors
def post_image_project_star(h, path, qs, ctype) -> None:
    """Star or unstar an Image Studio project so favorites stay pinned at the top."""
    payload = _read_json_payload(h)
    if payload is None:
        return
    tid = str(payload.get("tree_id") or "").strip()
    if not tid:
        h._json({"error": "tree_id is required"}, 400); return
    import image_history as _ihistory  # noqa: PLC0415
    store = _ihistory.EditTreeStore(P.STATE_DIR)
    tree = store.star_tree(tree_id=tid, starred=bool(payload.get("starred", True)))
    if not tree:
        h._json({"error": "project not found"}, 404); return
    h._json({"ok": True, "tree": tree})


@post("/image/project/fork")
@_library_errors
def post_image_project_fork(h, path, qs, ctype) -> None:
    """Fork an existing Image Studio project (or live canvas layers) into a brand-new standalone project."""
    payload = _read_json_payload(h)
    if payload is None:
        return
    try:
        layers_clean = _document_layers(payload)
    except ValueError as exc:
        h._json({"error": str(exc)}, 400); return
    img_raw = str(payload.get("path") or "").strip()
    rp_str = None
    if img_raw:
        try:
            _, rp = P._resolve_image_ref_path(img_raw)
            if rp.is_file():
                rp_str = str(rp)
        except OSError:
            pass
    import image_history as _ihistory  # noqa: PLC0415
    store = _ihistory.EditTreeStore(P.STATE_DIR)
    rec = store.fork_tree(
        source_tree_id=str(payload.get("tree_id") or "").strip() or None,
        source_node_id=str(payload.get("node_id") or "").strip() or None,
        name=str(payload.get("name") or "").strip() or None,
        image_path=rp_str,
        layers=layers_clean,
        width=payload.get("width"),
        height=payload.get("height"),
    )
    if not rec:
        h._json({"error": "cannot fork empty project"}, 400); return
    h._json({"ok": True, "tree": rec["tree"], "node": rec["node"]})


@post("/image/project/delete")
@_library_errors
def post_image_project_delete(h, path, qs, ctype) -> None:
    """Delete an Image Studio project entry from history (keeps original PNGs on disk)."""
    payload = _read_json_payload(h)
    if payload is None:
        return
    tid = str(payload.get("tree_id") or "").strip()
    if not tid:
        h._json({"error": "tree_id is required"}, 400); return
    import image_history as _ihistory  # noqa: PLC0415
    store = _ihistory.EditTreeStore(P.STATE_DIR)
    ok = store.bring_back_tree(tree_id=tid) if payload.get("back") is True else store.delete_tree(tree_id=tid)
    if not ok:
        h._json({"error": "project not found"}, 404); return
    h._json({"ok": True})


@get("/image/progress")
def get_image_progress(h, parsed) -> None:
    """Return live step/phase progress for the Image Studio 2.0 Developing Preview HUD."""
    with P.LOCK, _IMG_PROG_LOCK:
        snap = dict(_IMG_PROG)
        if _INLINE_RENDER:
            snap["render_id"] = _INLINE_RENDER["id"]
    if snap.get("active") and snap.get("started_at"):
        snap["elapsed_sec"] = round(max(0.0, P.time.time() - float(snap["started_at"])), 1)
    h._json({"ok": True, "progress": snap})


@post("/image/inpaint_fast")
@_small_tool
def post_image_inpaint_fast(h, path, qs, ctype) -> None:
    """1-click local neural Erase Object (LaMa Apache-2.0 on Apple MPS)."""
    payload = _read_json_payload(h)
    if payload is None:
        return
    src_raw = str(payload.get("path") or "").strip()
    mask_raw = str(payload.get("mask_path") or "").strip()
    if not src_raw or not mask_raw:
        h._json({"error": "path and mask_path are required"}, 400); return
    try:
        _, rp = P._resolve_image_ref_path(src_raw)
        _, mp = P._resolve_image_ref_path(mask_raw)
    except OSError:
        h._json({"error": "image or mask not found"}, 404); return
    if not rp.is_file() or not mp.is_file():
        h._json({"error": "image or mask not found"}, 404); return
    try:
        safe_src = P.copy_attached_reference(str(rp))
        safe_mask = P.copy_attached_reference(str(mp))
    except ValueError as exc:
        h._json({"error": str(exc)}, 400); return

    from pathlib import Path as _Path  # noqa: PLC0415
    import uuid as _uuid  # noqa: PLC0415
    from urllib.parse import quote as _quote  # noqa: PLC0415
    from PIL import Image as _PILImage  # noqa: PLC0415
    from scripts import image_inpaint as _iinp  # noqa: PLC0415
    import image_history as _ihistory  # noqa: PLC0415

    t0 = P.time.time()
    try:
        out_dir = P._make_image_output_dir()
        with _PILImage.open(safe_src) as im, _PILImage.open(safe_mask) as mk:
            had_alpha = im.mode == "RGBA" and (im.getextrema()[3][0] < 250)
            erase = _iinp.erase_from_cut_out if had_alpha else _iinp.inpaint_background
            res = erase(im, mk, dilate_px=21, max_side=1024, root=P.ROOT)
        out_img = res.image
        out_path = out_dir / "erased_object.png"
        out_img.save(out_path, format="PNG")
        _ihistory.embed_png_metadata(out_path, {
            "op": "erase_object",
            "source_path": safe_src,
            "width": res.image.width,
            "height": res.image.height,
            "method": res.method,
        })
    except Exception as exc:
        h._json({"error": f"erase failed: {exc}"}, 500); return

    tree_resp = {}
    if payload.get("record_tree"):
        try:
            store = _ihistory.EditTreeStore(P.STATE_DIR)
            rec = store.add_version(
                image_path=str(out_path),
                label=str(payload.get("label") or "Erase Object"),
                op="erase_object",
                tree_id=str(payload.get("tree_id") or "").strip() or None,
                parent_id=str(payload.get("parent_id") or "").strip() or None,
                width=res.image.width,
                height=res.image.height,
            )
            tree_resp = {"tree": rec["tree"], "node": rec["node"]}
        except LibraryError:
            raise
        except Exception as exc:
            raise LibraryError("Could not save this image to your project.") from exc

    h._json({
        "ok": True,
        "method": res.method,
        "width": res.image.width,
        "height": res.image.height,
        "png_path": str(out_path),
        "url": "/image?path=" + _quote(str(out_path), safe=""),
        "elapsed_seconds": round(P.time.time() - t0, 3),
        **tree_resp,
    })


@get("/image/tools/status")
def get_image_tools_status(h, parsed) -> None:
    """Report Apple Silicon MPS, Vision ANE, SAM 2.1, LaMa, Real-ESRGAN, and warm image workers."""
    from scripts import image_upscale as _iup, image_segment as _iseg, image_inpaint as _iinp  # noqa: PLC0415
    up_st = _iup.weights_status(P.ROOT)
    seg_st = _iseg.segment_tools_status()
    inp_st = _iinp.lama_status(P.ROOT)
    warm = {"ideogram46": False, "h3image": False, "ph3image": False}
    try:
        warm["ideogram46"] = bool(P.agent_image_engine.ideogram46_warm_ready())
    except Exception:
        pass
    try:
        warm["h3image"] = bool(P.agent_image_engine.h3image_warm_ready())
    except Exception:
        pass
    try:
        warm["ph3image"] = bool(P.agent_image_engine.ph3image_warm_ready())
    except Exception:
        pass
    h._json({
        "ok": True,
        "upscale": up_st,
        "segment": seg_st,
        "inpaint": inp_st,
        "warm_workers": warm,
    })


@post("/image/tools/download")
def post_image_tools_download(h, path, qs, ctype) -> None:
    """User-initiated download of verified permissive local image tools (LaMa / SAM 2.1 / Real-ESRGAN)."""
    payload = _read_json_payload(h)
    if payload is None:
        return
    tool = str(payload.get("tool") or "").strip().lower()
    try:
        if tool == "lama":
            from scripts import image_inpaint as _iinp  # noqa: PLC0415
            st = _iinp.download_lama(P.ROOT)
            if not st.get("ready"):
                h._json({"ok": False, "tool": "lama", "status": st,
                         "error": "LaMa weights downloaded but failed verification. Try again."}, 500); return
            h._json({"ok": True, "tool": "lama", "license": "Apache-2.0", "status": st}); return
        if tool == "sam2":
            from scripts import image_segment as _iseg  # noqa: PLC0415
            st = _iseg.download_sam2()
            if not st.get("sam2_ready"):
                detail = str(st.get("sam2_error") or "").strip()
                if st.get("sam2_weights_ready") and not st.get("sam2_supported"):
                    err = (
                        "SAM 2.1 weights downloaded, but this Python environment does not support "
                        "Sam2Model yet" + (f" ({detail})" if detail else "")
                        + ". Run Repair engine or Update Phosphene to refresh transformers."
                    )
                else:
                    err = "SAM 2.1 download did not complete" + (f": {detail}" if detail else ".")
                h._json({"ok": False, "tool": "sam2", "license": "Apache-2.0", "status": st, "error": err}, 500); return
            h._json({"ok": True, "tool": "sam2", "license": "Apache-2.0", "status": st}); return
        if tool == "realesrgan_x2":
            from scripts import image_upscale as _iup  # noqa: PLC0415
            st = _iup.download_realesrgan(root=P.ROOT)
            if not st.get("ready_neural"):
                h._json({"ok": False, "tool": tool, "status": st,
                         "error": "Real-ESRGAN weights downloaded but failed verification. Try again."}, 500); return
            h._json({"ok": True, "tool": tool, "license": "BSD-3-Clause", "status": st}); return
        h._json({"error": f"Unknown tool: {tool}"}, 400); return
    except Exception as exc:
        h._json({"error": f"Download failed: {exc}"}, 500); return


@post("/image/export_psd")
def post_image_export_psd(h, path, qs, ctype) -> None:
    """Export the active multi-layer Image Studio project as a true layered Adobe Photoshop (.psd)."""
    payload = _read_json_payload(h)
    if payload is None:
        return
    try:
        W = max(64, min(8192, int(payload.get("width") or 1344)))
        H = max(64, min(8192, int(payload.get("height") or 768)))
    except (TypeError, ValueError):
        h._json({"error": "invalid canvas dimensions"}, 400); return
    raw_layers = payload.get("layers")
    if not isinstance(raw_layers, list) or not raw_layers:
        h._json({"error": "layers array is required"}, 400); return

    from pathlib import Path as _Path  # noqa: PLC0415
    import uuid as _uuid  # noqa: PLC0415
    from urllib.parse import quote as _quote  # noqa: PLC0415
    from PIL import Image as _PILImage, ImageDraw as _ImageDraw, ImageFont as _ImageFont, ImageOps as _ImageOps  # noqa: PLC0415
    from scripts import psd_export as _psd  # noqa: PLC0415

    def _f(spec_d: dict, key: str, default: float) -> float:
        v = spec_d.get(key)
        if v is None:
            return default
        try:
            return float(v)
        except (TypeError, ValueError):
            return default

    t0 = P.time.time()
    prepared: list[dict] = []
    for idx, spec in enumerate(raw_layers):
        if not isinstance(spec, dict):
            continue
        ltype = str(spec.get("type") or "img").lower()
        name = str(spec.get("name") or f"Layer {idx + 1}")[:64]
        opacity = max(0.0, min(1.0, _f(spec, "opacity", 1.0)))
        visible = bool(spec.get("visible", True) if spec.get("visible") is not None else True)
        blend = str(spec.get("blend") or "source-over")
        x_f = _f(spec, "x", 0.0)
        y_f = _f(spec, "y", 0.0)
        w_f = max(0.01, _f(spec, "w", 1.0))
        h_f = max(0.01, _f(spec, "h", 1.0))
        rot = _f(spec, "rot", 0.0)

        if ltype == "img":
            p_raw = str(spec.get("path") or "").strip()
            if not p_raw:
                continue
            try:
                _, rp = P._resolve_image_ref_path(p_raw)
                if not rp.is_file():
                    continue
                with _PILImage.open(rp) as im0:
                    im = im0.convert("RGBA")
            except Exception:
                continue
            dw = max(2, int(round(w_f * W)))
            dh = max(2, int(round(h_f * H)))
            im = im.resize((dw, dh), _PILImage.Resampling.LANCZOS)
            if spec.get("flipX"):
                im = _ImageOps.mirror(im)
            if spec.get("flipY"):
                im = _ImageOps.flip(im)
            cx = (x_f + w_f / 2.0) * W
            cy = (y_f + h_f / 2.0) * H
            if abs(rot) >= 0.25:
                im = im.rotate(-rot, resample=_PILImage.Resampling.BICUBIC, expand=True)
            lx = int(round(cx - im.width / 2.0))
            ly = int(round(cy - im.height / 2.0))
            prepared.append({
                "image": im, "name": name, "left": lx, "top": ly,
                "opacity": opacity, "visible": visible, "blend": blend,
            })
        elif ltype == "text":
            txt = str(spec.get("text") or "").strip()
            if not txt:
                continue
            px = max(12, int(round(_f(spec, "size", 0.08) * H)))
            layer_im = _PILImage.new("RGBA", (W, H), (0, 0, 0, 0))
            draw = _ImageDraw.Draw(layer_im)
            font_obj = None
            for fpath in ("/System/Library/Fonts/SFNS.ttf", "/System/Library/Fonts/Helvetica.ttc"):
                if P.Path(fpath).is_file():
                    try:
                        font_obj = _ImageFont.truetype(fpath, px)
                        break
                    except Exception:
                        pass
            if font_obj is None:
                font_obj = _ImageFont.load_default()
            color = str(spec.get("color") or "#F4F4F5")
            draw.text((int(round(x_f * W)), int(round(y_f * H))), txt, fill=color, font=font_obj)
            bbox = layer_im.getbbox()
            if bbox:
                crop = layer_im.crop(bbox)
                if abs(rot) >= 0.25:
                    crop = crop.rotate(-rot, resample=_PILImage.Resampling.BICUBIC, expand=True)
                prepared.append({
                    "image": crop, "name": name or txt[:24],
                    "left": bbox[0], "top": bbox[1],
                    "opacity": opacity, "visible": visible, "blend": blend,
                })

    if not prepared:
        h._json({"error": "no valid layers could be exported"}, 400); return

    out_dir = P._make_image_output_dir()
    safe_title = "".join(c for c in str(payload.get("name") or "phosphene_layers") if c.isalnum() or c in "-_ ")[:48].strip().replace(" ", "_") or "phosphene_layers"
    out_path = out_dir / f"{safe_title}.psd"
    try:
        _psd.write_layered_psd(out_path, W, H, prepared)
    except Exception as exc:
        h._json({"error": f"PSD export failed: {exc}"}, 500); return

    h._json({
        "ok": True,
        "psd_path": str(out_path),
        "filename": out_path.name,
        "url": "/image/psd?path=" + _quote(str(out_path), safe=""),
        "layers": len(prepared),
        "bytes": out_path.stat().st_size,
        "elapsed_seconds": round(P.time.time() - t0, 3),
    })


@get("/image/psd")
def get_image_psd(h, parsed) -> None:
    """Serve a freshly exported layered .psd file strictly from allowed output roots."""
    from urllib.parse import parse_qs as _parse_qs  # noqa: PLC0415
    from panel.routes_files import _output_roots  # noqa: PLC0415

    qdict = _parse_qs(parsed.query or "")
    raw = (qdict.get("path") or [""])[0].strip()
    if not raw:
        h.send_error(400); return
    try:
        p = P.Path(raw).resolve()
    except Exception:
        h.send_error(400); return
    roots = [r.resolve() for r in (*_output_roots(), P.UPLOADS, P.STATE_DIR)]
    if p.suffix.lower() != ".psd" or not any(p.is_relative_to(r) for r in roots) or not p.is_file():
        h.send_error(404); return
    data = p.read_bytes()
    h.send_response(200)
    h.send_header("Content-Type", "image/vnd.adobe.photoshop")
    h.send_header("Content-Disposition", f'attachment; filename="{p.name}"')
    h.send_header("Content-Length", str(len(data)))
    h.end_headers()
    h.wfile.write(data)


def _drop_spare_picture(path: str) -> None:
    """The picture of a version as it was one change ago. An evening of moving layers left hundreds of them, two megabytes each."""
    import re as _re  # noqa: PLC0415
    from pathlib import Path as _Path  # noqa: PLC0415
    try:
        p = _Path(path)
        if path and _re.fullmatch(r"\d+_is2_composite\.png", p.name) and p.resolve().parent == P.UPLOADS.resolve() and not P.delete_in_use_refusal([p], "picture"):
            p.unlink(missing_ok=True)
    except (OSError, AttributeError):
        pass


@get("/image/community_models")
def get_image_community_models(h, parsed) -> None:
    """Search third-party MLX models on Hugging Face Hub (no hosting or endorsement by Phosphene)."""
    from urllib.parse import parse_qs as _parse_qs  # noqa: PLC0415
    from scripts import community_models as _cmod  # noqa: PLC0415

    qdict = _parse_qs(parsed.query or "")
    q = (qdict.get("q") or [""])[0]
    fam = (qdict.get("family") or ["all"])[0]
    try:
        lim = int((qdict.get("limit") or ["20"])[0])
    except (TypeError, ValueError):
        lim = 20
    res = _cmod.search_community_mlx_models(query=q, family=fam, limit=lim)
    h._json(res, 200 if res.get("ok") else 502)
