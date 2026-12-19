"""/image family routes — moved out of the chain (slice 4).

Bodies are verbatim from mlx_ltx_panel.py's do_GET/do_POST chains except
the two mechanical renames the move forces: `self` -> `h`, and panel
globals -> `P.<name>`. See panel/routes_stats.py for the pattern and
panel/__init__.py for why P is assigned rather than imported.
"""
from __future__ import annotations

from urllib.parse import parse_qs

from panel.routes import get, post

P = None  # the running mlx_ltx_panel module; assigned at wiring time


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
        "version": "1.1",
        "description": (
            "Compose an Ideogram 4 or Ideogram 4.6 Dev image — plain-language prompt, "
            "or scene + on-image text/object boxes, plus multi-turn reference editing "
            "with Snapback (Ideogram 4.6 Dev). POST your spec to /image/agent. "
            "Set engine='ideogram46' for Ideogram 4.6 Dev (Free, 16 GB+ Mac, supports "
            "plain prompt OR scene+boxes, refs for edit chains, Magic Prompt, Snapback, "
            "draft=true for 8-step Quick draft, Standard/High/4K). Omit engine or set "
            "engine='ideogram4' for legacy Ideogram 4 layout mode."
        ),
        "endpoint": {
            "method": "POST",
            "path": "/image/agent",
            "content_type": "application/json",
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
                    "the previous render's path as refs[0])."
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
                "snapback": "Keeps unedited pixels exact across multi-turn edit chains. Default true when refs are passed.",
                "licence_key": P.IDEOGRAM46_LICENCE_KEY,
                "install_route": "POST /image/ideogram46/install",
            },
        },
        "spec_schema": {
            "engine": {
                "type": "string", "required": False, "default": "ideogram4",
                "enum": ["ideogram4", "ideogram46", "ideogram46_high", "ideogram46_ultra"],
                "doc": "Which Ideogram engine to run. Use 'ideogram46' for Ideogram 4.6 Dev.",
            },
            "prompt": {
                "type": "string", "required": False,
                "doc": "Ideogram 4.6 Dev only: plain-language prompt or edit instruction "
                       "(e.g. 'A Swiss poster reading PHOSPHENE' or 'In image 1, change the jacket to emerald velvet'). "
                       "Use EITHER 'prompt' OR 'scene'+'boxes'.",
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
                "doc": "Ideogram 4.6 Dev only: keep untouched pixels exact across multi-turn edits (default true).",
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
            if (engine == "z_image_turbo_inline"
                    and 0 < float(P.SYSTEM_RAM_GB or 0) < 12.0):
                _fits = False
                _mac_gb = max(int(_mac_gb or 16), int(P.ram_limit("ltx.start")))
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

    # ---- engine dispatch: ideogram4 (default) vs ideogram46 ----
    engine_req = str(spec.get("engine") or "ideogram4").strip().lower()
    is_i46 = engine_req.startswith("ideogram46")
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

    if is_i46:
        # Ideogram 4.6 Dev agent surface: accepts plain-language `prompt` OR
        # `scene` + `boxes` layout, optional `refs` (0-4 paths for edit chains),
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

        plain_prompt = str(spec.get("prompt") or "").strip()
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
                "refs_count": len(refs_in),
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


# JSON-body endpoint for the manual Image Studio. Lives BEFORE
# the urlencoded body parsing because the body is JSON, not form
# data. Drives `/image/generate` — the panel-side counterpart to
# the agent's `generate_shot_images` tool, but with explicit
# engine override so the user can pick a backend in the UI
# without first going through Settings.
@post("/image/generate")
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

    prompt = (payload.get("prompt") or "").strip()
    if not prompt:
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

    # Refs: 0-4 absolute paths (accept both `refs` and `reference_images`).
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

    # Catalogue is centralised in `_build_image_engine_config` so the
    # ``mode == "image"`` queue worker shares the same shorthands.
    try:
        cfg = P._build_image_engine_config(engine_override, form=payload)
    except ValueError as e:
        h._json({"error": str(e)}, 400); return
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

    # Acquire the process-wide GPU gate — fail fast (429) if ANY GPU
    # job is running: a video/image/training render on the worker
    # (which holds _GPU_LOCK for its whole duration) OR another inline
    # image. This is the v3.0.7 P1 fix — it covers BOTH directions, so
    # a second concurrent GPU consumer can never start and OOM the Mac.
    # Released in the finally below.
    if not P._GPU_LOCK.acquire(blocking=False):
        h._json({
            "error": "the GPU is busy with a render or training job — "
                     "image generation is paused until it finishes (they'd "
                     "contend for GPU memory). Try again once it completes.",
        }, 429); return
    P.gpu_gate_mark("image")
    t0 = P.time.time()
    try:
        try:
            # Stream mflux stdout into the panel log card so users
            # see step-by-step progress while the gen runs.
            # tqdm progress bars come through line-buffered.
            if cfg.kind in ("flux3", "h3image", "h3restyle") or (cfg.kind == "ph3image" and cfg.ph3image_warm_service):
                P._preflight_image_job(cfg, engine_override=engine_override)
            candidates = P.agent_image_engine.generate(
                prompt=prompt, n=n, aspect=aspect,
                output_dir=out_dir,
                base_seed=base_seed,
                refs=refs_resolved or None,
                config=cfg,
                on_log=lambda line: P.push(f"[image] {line}"),
                **({"install_env": P._music_install_env()} if cfg.kind == "flux3" else {}),
            )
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
            # Engine-side failures (missing binary, etc.) → 500 with
            # the engine's own message so the UI surfaces the install
            # hint or whatever else the engine knows about.
            h._json({"error": str(e)}, 500); return
        except ValueError as e:
            h._json({"error": str(e)}, 400); return
    finally:
        P.gpu_gate_unmark()
        P._GPU_LOCK.release()
    elapsed = round(P.time.time() - t0, 2)

    # Sidecar JSON next to each candidate so list_library_images
    # surfaces full metadata. Same schema as
    # agent.tools._generate_shot_images writes — keeps the library
    # reader consistent regardless of the source.
    generated_at = P.time.time()
    for c in candidates:
        png = c.get("png_path")
        if not png:
            continue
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
            "source": "panel.image_studio",
            **({"natural_skin": True} if c.get("natural_skin") else {}),
            **({"flux3": c} if cfg.kind == "flux3" else {}),
            **(P._ideogram46_sidecar_credit(c) if cfg.kind == "ideogram46" else {}),
        }
        try:
            sidecar_path.write_text(P.json.dumps(sidecar, indent=2), encoding="utf-8")
        except OSError:
            pass  # best-effort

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
        **extra_resp,
    })
