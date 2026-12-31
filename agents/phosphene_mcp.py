#!/usr/bin/env python3
"""Phosphene as an MCP server (stdio): Claude Code, Codex or any MCP client makes clips on this Mac.

    claude mcp add phosphene -- <python3> <studio>/agents/phosphene_mcp.py
    codex  mcp add phosphene -- <python3> <studio>/agents/phosphene_mcp.py

`phosphene mcp-config` (or GET /agents/info on the running studio) prints the exact line
for this install. Standard library only: newline-delimited JSON-RPC 2.0 on stdin/stdout,
protocol 2025-06-18 (older clients get the version they ask for). Logs go to stderr.

The tools are the same actions as the `phosphene` CLI, over the same client, so they find
the studio the same way (Pinokio or the Mac app) and the studio checks every request as it
checks its own page: model licences, what this Mac can run, what Free and Pro include.
There is deliberately no tool that accepts a model licence on the person's behalf.
"""
from __future__ import annotations

import json
import sys
import threading
import traceback
from pathlib import Path

# Never write __pycache__ beside these files: in the Mac app they sit inside a verified code
# folder, and a file that is not in its manifest fails the next launch's tree check.
sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))

from phosphene_client import NotRunning, Phosphene, PhospheneError, WaitCancelled, find_servers, row_outputs  # noqa: E402

SERVER_NAME = "phosphene"
SERVER_VERSION = "1.0.0"
PROTOCOLS = ("2025-06-18", "2025-03-26", "2024-11-05")

_WAIT = {"type": "boolean", "description": "Wait until it is finished and return the file paths "
         "(a video can take 2-20 minutes). Default false: return the job id at once and use phosphene_wait."}
_SEED = {"type": "integer", "description": "Fixed seed for a repeatable result; omit for random."}

TOOLS = [
    {"name": "phosphene_status",
     "description": "Is Phosphene running on this Mac, where, Free or Pro, which engines are installed and "
                    "what each can do (qualities, lengths), and what is rendering now. Call this first.",
     "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False}},
    {"name": "phosphene_make_video",
     "description": "Queue a video clip (with its own sound) on this Mac's GPU. Engines: 'ltx' (default; faces, "
                    "voices, dialogue) or 'h3' (Hailuo H3; motion, landscapes, if installed). A prompt works best "
                    "as one paragraph: who, where, light, the action, the camera, and the sound. Optional start "
                    "frame: a picture path on this Mac.",
     "inputSchema": {"type": "object", "required": ["prompt"], "additionalProperties": False, "properties": {
         "prompt": {"type": "string"},
         "engine": {"type": "string", "enum": ["ltx", "h3"], "default": "ltx"},
         "image": {"type": "string", "description": "Absolute path of a start-frame picture (makes it image-to-video)."},
         "quality": {"type": "string", "description": "LTX: quick | balanced (default) | standard | high | high_720p. "
                                                      "H3: draft (default) | fast_hd | standard | high (see phosphene_status)."},
         "seconds": {"type": "number", "description": "Length. LTX: about 2-10 s (default 5). "
                                                      "H3: 3, 5 (default), 10 or 15; another length is refused."},
         "aspect": {"type": "string", "enum": ["16:9", "9:16", "1:1", "4:5"],
                    "description": "Shape (default 16:9; 9:16 for reels and shorts). H3 makes 16:9 and 9:16. "
                                   "LTX quick has one fixed shape, so use balanced or standard for the others."},
         "seed": _SEED, "label": {"type": "string"}, "wait": _WAIT}}},
    {"name": "phosphene_open_cut",
     "description": "Hand a finished cut to a person: turn your edit (clips with in-points and film positions, the "
                    "soundtrack, overlays, levels) into a film in Phosphene's Editor, saved and ready to edit by hand. "
                    "Each clip plays from its `at` to the next clip's `at`; a slot slightly longer than the take is "
                    "filled by slowing the clip (reported in notes). Files anywhere on this Mac are brought into the "
                    "film's folder; the originals are not touched. Returns the film id and editor_url.",
     "inputSchema": {"type": "object", "required": ["clips"], "additionalProperties": False, "properties": {
         "title": {"type": "string"},
         "fps": {"type": "number", "description": "Frame rate the cuts snap to (default 24)."},
         "clips": {"type": "array", "items": {"type": "object", "required": ["path"], "properties": {
             "path": {"type": "string", "description": "Absolute path of the clip."},
             "in": {"type": "number", "description": "Source second the clip starts at (default 0)."},
             "out": {"type": "number", "description": "Optional source second it may not play past."},
             "at": {"type": "number", "description": "Film second it starts at (omit on every clip to lay them back to back)."},
             "length": {"type": "number", "description": "Film seconds (the last clip, or clips without at)."},
             "speed": {"type": "number"}, "gain": {"type": "number", "description": "Clip sound level 0-1."},
             "mute": {"type": "boolean", "description": "Drop this clip's own sound (e.g. a lip-sync shot whose voice is in the score)."},
             "fade_in": {"type": "number"}, "fade_out": {"type": "number"},
             "title": {"type": "string"}}}},
         "clip_gain": {"type": "number", "description": "Default clip sound level 0-1 (e.g. 0.9 under a score)."},
         "clip_fades": {"type": "array", "items": {"type": "number"}, "minItems": 2, "maxItems": 2,
                        "description": "Sound fade in/out seconds on every clip edge, e.g. [0.04, 0.06]."},
         "soundtrack": {"type": "object", "properties": {"path": {"type": "string"}, "at": {"type": "number"},
                        "in": {"type": "number"}, "out": {"type": "number"}, "gain": {"type": "number"}}},
         "overlays": {"type": "array", "items": {"type": "object", "properties": {
             "path": {"type": "string"}, "text": {"type": "string"}, "at": {"type": "number"},
             "end": {"type": "number"}, "in": {"type": "number"}}}},
         "sounds": {"type": "array", "items": {"type": "object", "properties": {
             "path": {"type": "string"}, "at": {"type": "number"}, "in": {"type": "number"},
             "out": {"type": "number"}, "gain": {"type": "number"}, "title": {"type": "string"}}}}}}},
    {"name": "phosphene_make_image",
     "description": "Generate or edit still images locally on this Mac (Image Studio 2.0). Defaults to the image "
                    "engine chosen in Phosphene's settings, or pass engine='ideogram46' (Ideogram 4.6 Dev: plain or "
                    "JSON prompts, 1-4 refs for edit chains with Snapback, local Magic Prompt, Standard/High/4K, "
                    "draft=true for 8-step Quick draft), engine='z_image_turbo' (fast 9-step 4-bit MLX T2I), or "
                    "engine='community_mflux' (third-party HF MLX repo with community_repo + community_ack=true). "
                    "Supports Image Studio 2.0 universal canvas edits: mask_path (brush/auto-select inpaint), "
                    "pins (Click-to-Pin localized edits), outpaint (drag-edge margins), snapback + color_calibrate, "
                    "style loras, and non-destructive Edit Tree recording (tree_id/parent_id).",
     "inputSchema": {"type": "object", "required": ["prompt"], "additionalProperties": False, "properties": {
         "prompt": {"type": "string"},
         "engine": {"type": "string", "default": "auto",
                    "description": "Image engine id: 'auto' (Settings default), 'ideogram46' (Ideogram 4.6 Dev Standard), "
                                   "'ideogram46_high', 'ideogram46_ultra', 'z_image_turbo' (Z-Image-Turbo 4-bit), "
                                   "'ideogram4_inline', 'community_mflux' (with community_repo + community_ack=true), etc."},
         "size": {"type": "string", "enum": ["standard", "high", "ultra"],
                  "description": "Size tier for Ideogram 4.6 Dev: standard (1 MP, default, ~84s), high (2 MP, ~3.5m), ultra (4K, ~21m, 24 GB+)."},
         "n": {"type": "integer", "minimum": 1, "maximum": 8, "default": 1},
         "aspect": {"type": "string", "default": "16:9",
                    "description": "Aspect ratio: 16:9, 1:1, 9:16, 4:3, 3:4, 21:9, or Ideogram 4.6 ratios (match, 3:2, 2:3, 2:1, 1:2, 4:1, 1:4, 6:1, 1:6)."},
         "refs": {"type": "array", "items": {"type": "string"}, "maxItems": 4,
                  "description": "Optional 1-4 local image paths for editing. For multi-turn edit chains, pass the previous result path as refs[0]."},
         "mask_path": {"type": "string",
                       "description": "Optional local grayscale mask PNG path (white=edit, black=keep) for brush/auto-select inpainting with Universal Snapback."},
         "pins": {"type": "array",
                  "description": "Optional Click-to-Pin localized edit markers: [{x, y, text}] (x/y in 0-100 percent or 0-1 fraction).",
                  "items": {"type": "object", "required": ["x", "y", "text"], "properties": {
                      "x": {"type": "number"}, "y": {"type": "number"}, "text": {"type": "string"}}}},
         "outpaint": {"type": "object",
                      "description": "Optional pixel margins {left, top, right, bottom} to expand refs[0] outward.",
                      "properties": {
                          "left": {"type": "integer", "minimum": 0},
                          "top": {"type": "integer", "minimum": 0},
                          "right": {"type": "integer", "minimum": 0},
                          "bottom": {"type": "integer", "minimum": 0}}},
         "magic_prompt": {"type": "boolean", "description": "Ideogram 4.6 Dev: expand prompt locally via Qwen3-VL."},
         "snapback": {"type": "boolean", "default": True,
                      "description": "Universal Snapback: keep untouched pixels exact during edits/inpainting/outpainting (default true)."},
         "color_calibrate": {"type": "boolean",
                             "description": "Apply CIE-Lab border-ring colour calibration alongside Snapback (default true on canvas edits)."},
         "mask_feather": {"type": "number", "minimum": 0, "maximum": 120,
                          "description": "Soft mask feather radius in pixels for inpaint/outpaint blending (default 24)."},
         "loras": {"type": "array", "maxItems": 4,
                   "description": "Optional style LoRAs for mflux engines (FLUX / Qwen / Z-Image): [{path, scale}].",
                   "items": {"type": "object", "required": ["path"], "properties": {
                       "path": {"type": "string"}, "scale": {"type": "number", "default": 1.0}}}},
         "tree_id": {"type": "string", "description": "Optional Edit Tree id to record this version under."},
         "parent_id": {"type": "string", "description": "Optional Edit Tree parent node id to branch from."},
         "community_repo": {"type": "string",
                            "description": "Third-party Hugging Face repo id (owner/name) for engine='community_mflux'. Not hosted or endorsed by Phosphene."},
         "community_family": {"type": "string",
                              "description": "Optional mflux family override for community_repo (flux2, flux1, z_image_turbo, qwen, fibo)."},
         "community_ack": {"type": "boolean", "default": False,
                           "description": "Must be true to confirm user acknowledgement of third-party community model terms."},
         "draft": {"type": "boolean", "default": False, "description": "Ideogram 4.6 Dev: Quick draft (8 steps, ~1/3 faster)."},
         "steps": {"type": "integer", "minimum": 1, "maximum": 50, "description": "Ideogram 4.6 Dev: explicit step count (default 12, Quick draft 8)."},
         "seed": _SEED, "wait": _WAIT}}},
    {"name": "phosphene_segment_image",
     "description": "1-click local Auto-Select Subject / Background (Apple Vision ANE) or multi-point +/- click-anything "
                    "(SAM 2.1 Apache-2.0) segmentation producing a grayscale mask and halo-free RGBA PNG cutout.",
     "inputSchema": {"type": "object", "required": ["path"], "additionalProperties": False, "properties": {
         "path": {"type": "string", "description": "Absolute path to the source image."},
         "mode": {"type": "string", "enum": ["subject", "background", "point"], "default": "subject",
                  "description": "'subject' (foreground cutout), 'background' (inverted), or 'point' (click coordinates)."},
         "point": {"type": "array", "items": {"type": "number"}, "minItems": 2, "maxItems": 2,
                   "description": "Optional single [x, y] normalized point in [0, 1] for mode='point'."},
         "points": {"type": "array",
                    "description": "Optional multi-point +/- prompts for SAM 2.1 click-anything: [{x, y, positive}].",
                    "items": {"type": "object", "required": ["x", "y"], "properties": {
                        "x": {"type": "number"}, "y": {"type": "number"},
                        "positive": {"type": "boolean", "default": True}}}},
         "feather": {"type": "number", "minimum": 0, "maximum": 20, "default": 2.0,
                     "description": "Edge feather radius in pixels (default 2.0)."},
         "decontaminate": {"type": "boolean", "default": True,
                           "description": "Remove colour halo spill along cutout edges (default true)."},
         "record_tree": {"type": "boolean", "default": False,
                         "description": "Record the resulting cutout in the Image Studio Edit Tree."},
         "tree_id": {"type": "string"}, "parent_id": {"type": "string"}, "label": {"type": "string"}}}},
    {"name": "phosphene_split_layers",
     "description": "1-click local Layer Split: extract every foreground subject into its own halo-free RGBA layer "
                    "(Apple Vision) plus a cleanly inpainted background layer (LaMa MPS).",
     "inputSchema": {"type": "object", "required": ["path"], "additionalProperties": False, "properties": {
         "path": {"type": "string", "description": "Absolute path to the source image."},
         "decontaminate": {"type": "boolean", "default": True,
                           "description": "Remove colour halo spill along foreground layer edges (default true)."}}}},
    {"name": "phosphene_extract_layer",
     "description": "Pop any masked or clicked object (e.g. a lamp, prop, or sign) into its own cropped RGBA PNG layer "
                    "while seamlessly filling the hole behind it with LaMa MPS.",
     "inputSchema": {"type": "object", "required": ["path", "mask_path"], "additionalProperties": False, "properties": {
         "path": {"type": "string", "description": "Absolute path to the source image."},
         "mask_path": {"type": "string", "description": "Absolute path to the grayscale mask PNG (white=object to extract)."},
         "name": {"type": "string", "default": "Extracted Layer", "description": "Display name for the extracted layer."},
         "decontaminate": {"type": "boolean", "default": True,
                           "description": "Remove edge colour halo on the extracted RGBA layer (default true)."}}}},
    {"name": "phosphene_erase_object",
     "description": "1-click local neural Erase Object (LaMa Apache-2.0 on Apple MPS): removes masked objects cleanly "
                    "without re-rendering the whole frame.",
     "inputSchema": {"type": "object", "required": ["path", "mask_path"], "additionalProperties": False, "properties": {
         "path": {"type": "string", "description": "Absolute path to the source image."},
         "mask_path": {"type": "string", "description": "Absolute path to the grayscale mask PNG (white=region to erase)."},
         "record_tree": {"type": "boolean", "default": False},
         "tree_id": {"type": "string"}, "parent_id": {"type": "string"},
         "label": {"type": "string", "default": "Erase Object"}}}},
    {"name": "phosphene_upscale_image",
     "description": "Fast local 2x image upscaler (Real-ESRGAN on Apple MPS when installed, with crisp Lanczos fallback). "
                    "Preserves RGBA alpha channels and PNG metadata.",
     "inputSchema": {"type": "object", "required": ["path"], "additionalProperties": False, "properties": {
         "path": {"type": "string", "description": "Absolute path to the source image."},
         "scale": {"type": "integer", "enum": [2], "default": 2, "description": "Upscale factor: 2."},
         "mode": {"type": "string", "default": "fast", "description": "Upscale mode: 'fast' (default, Free local 2x)."},
         "record_tree": {"type": "boolean", "default": False},
         "tree_id": {"type": "string"}, "parent_id": {"type": "string"}}}},
    {"name": "phosphene_image_tree",
     "description": "Inspect or update Phosphene's non-destructive branching Image Edit Tree: list recent trees, "
                    "fetch one tree by tree_id, or add a new version/branch node.",
     "inputSchema": {"type": "object", "additionalProperties": False, "properties": {
         "action": {"type": "string", "enum": ["list", "get", "add"], "default": "list",
                    "description": "'list' (recent trees), 'get' (single tree by tree_id), or 'add' (record version node)."},
         "tree_id": {"type": "string", "description": "Tree id for 'get', or target tree for 'add' (omit to start a new tree)."},
         "path": {"type": "string", "description": "Absolute PNG path (required when action='add')."},
         "parent_id": {"type": "string", "description": "Optional parent node id when branching (action='add')."},
         "label": {"type": "string", "default": "Version", "description": "Node label (action='add')."},
         "op": {"type": "string", "default": "snapshot", "description": "Operation tag such as snapshot, edit, remove_bg, upscale_2x."},
         "rgba": {"type": "boolean", "default": False, "description": "Mark node as RGBA cutout (action='add')."}}}},
    {"name": "phosphene_image_metadata",
     "description": "Read embedded Phosphene PNG chunk or sidecar metadata (prompt, engine, seed, aspect, snapback) for recall.",
     "inputSchema": {"type": "object", "required": ["path"], "additionalProperties": False, "properties": {
         "path": {"type": "string", "description": "Absolute path to a local PNG image."}}}},
    {"name": "phosphene_image_tools",
     "description": "Check local Image Studio 2.0 tool readiness (Apple Vision ANE, MPS, LaMa, SAM 2.1, Real-ESRGAN, "
                    "warm workers) or trigger a user-approved download of a verified permissive open-source local tool "
                    "('lama' Apache-2.0, 'sam2' Apache-2.0, 'realesrgan_x2' BSD-3-Clause). Only call "
                    "action='download' after the user approves downloading the tool weights.",
     "inputSchema": {"type": "object", "additionalProperties": False, "properties": {
         "action": {"type": "string", "enum": ["status", "download"], "default": "status",
                    "description": "'status' (read-only probe, default) or 'download' (user-approved tool install)."},
         "tool": {"type": "string", "enum": ["lama", "sam2", "realesrgan_x2"],
                  "description": "Required when action='download': which permissive local tool to install."}}}},
    {"name": "phosphene_community_models",
     "description": "Search independent third-party MLX / mflux image models on Hugging Face Hub. Phosphene does NOT "
                    "host, mirror, verify, endorse, or grant rights to third-party weights — review each repository's "
                    "upstream license and terms before loading.",
     "inputSchema": {"type": "object", "additionalProperties": False, "properties": {
         "query": {"type": "string", "default": "", "description": "Search query or exact owner/repo-id."},
         "family": {"type": "string", "enum": ["all", "flux2", "flux1", "z_image_turbo", "qwen", "fibo"], "default": "all"},
         "limit": {"type": "integer", "minimum": 4, "maximum": 40, "default": 20}}}},
    {"name": "phosphene_stage",
     "description": "The 3D Cinema Stage (part of Phosphene Pro, in beta). Without `what` it lists the tools the stage offers on this Mac, "
                    "each with what it is for and its arguments; with `what` it uses one of them. Ask it before you direct a dialogue with several shots.",
     "inputSchema": {"type": "object", "additionalProperties": False, "properties": {
         "what": {"type": "string", "description": "A name from the list."},
         "args": {"type": "object", "description": "The arguments of that tool."}}}},
    {"name": "phosphene_make_speech",
     "description": "Text to speech (if the Speech pack is installed). Returns a WAV.",
     "inputSchema": {"type": "object", "required": ["text"], "additionalProperties": False, "properties": {
         "text": {"type": "string"},
         "voice": {"type": "string", "description": "A preset voice name (default ryan)."},
         "speed": {"type": "number"}, "seed": _SEED, "wait": _WAIT}}},
    {"name": "phosphene_make_music",
     "description": "Queue a song (style + lyrics) or an instrumental (style only), if the music pack is installed.",
     "inputSchema": {"type": "object", "required": ["style"], "additionalProperties": False, "properties": {
         "style": {"type": "string", "description": "Genre, instruments, mood, voice."},
         "lyrics": {"type": "string", "description": "Omit for an instrumental."},
         "seconds": {"type": "integer"}, "title": {"type": "string"}, "seed": _SEED, "wait": _WAIT}}},
    {"name": "phosphene_list_jobs",
     "description": "Running, queued and recent jobs, with status, progress and output paths.",
     "inputSchema": {"type": "object", "additionalProperties": False, "properties": {
         "limit": {"type": "integer", "default": 10}}}},
    {"name": "phosphene_wait",
     "description": "Wait for a job to finish (up to timeout_sec, default 1500) and return its status and file "
                    "paths. If it is still running at the timeout, call again.",
     "inputSchema": {"type": "object", "required": ["job_id"], "additionalProperties": False, "properties": {
         "job_id": {"type": "string"}, "timeout_sec": {"type": "number", "default": 1500}}}},
    {"name": "phosphene_fetch",
     "description": "Copy a finished job's files into a folder (for example the project you are working in).",
     "inputSchema": {"type": "object", "required": ["job_id", "dest"], "additionalProperties": False, "properties": {
         "job_id": {"type": "string"}, "dest": {"type": "string", "description": "Absolute folder path."}}}},
    {"name": "phosphene_stop",
     "description": "Stop the job that is rendering now (optionally only if it is job_id).",
     "inputSchema": {"type": "object", "additionalProperties": False, "properties": {"job_id": {"type": "string"}}}},
]


# Directory listings (Claude, Codex) need a title and a read-only / destructive hint on every tool.
# Nothing here deletes a person's files. Two tools are marked destructive: stop cancels the render in
# progress, and fetch replaces a same-named file in the destination folder. The others read or queue a render.
_ANNOTATIONS = {
    "phosphene_status": ("Check Phosphene status", {"readOnlyHint": True}),
    "phosphene_make_video": ("Make a video clip", {"readOnlyHint": False, "destructiveHint": False}),
    "phosphene_open_cut": ("Open a cut in the Editor", {"readOnlyHint": False, "destructiveHint": False}),
    "phosphene_make_image": ("Make or edit images", {"readOnlyHint": False, "destructiveHint": False}),
    "phosphene_segment_image": ("Segment image / remove background", {"readOnlyHint": False, "destructiveHint": False}),
    "phosphene_split_layers": ("Split image into RGBA layers", {"readOnlyHint": False, "destructiveHint": False}),
    "phosphene_extract_layer": ("Extract masked object to RGBA layer", {"readOnlyHint": False, "destructiveHint": False}),
    "phosphene_erase_object": ("Erase object from image", {"readOnlyHint": False, "destructiveHint": False}),
    "phosphene_upscale_image": ("Upscale image 2x", {"readOnlyHint": False, "destructiveHint": False}),
    "phosphene_image_tree": ("Inspect or record Image Edit Tree", {"readOnlyHint": False, "destructiveHint": False}),
    "phosphene_image_metadata": ("Read embedded image metadata", {"readOnlyHint": True}),
    "phosphene_image_tools": ("Check or install local image tools", {"readOnlyHint": False, "destructiveHint": False}),
    "phosphene_community_models": ("Search third-party HF MLX models", {"readOnlyHint": True, "openWorldHint": True}),
    "phosphene_stage": ("3D Cinema Stage tools", {"readOnlyHint": False, "destructiveHint": False}),
    "phosphene_make_speech": ("Make speech", {"readOnlyHint": False, "destructiveHint": False}),
    "phosphene_make_music": ("Make music", {"readOnlyHint": False, "destructiveHint": False}),
    "phosphene_list_jobs": ("List render jobs", {"readOnlyHint": True}),
    "phosphene_wait": ("Wait for a render", {"readOnlyHint": True}),
    "phosphene_fetch": ("Copy finished files to a folder", {"readOnlyHint": False, "destructiveHint": True}),
    "phosphene_stop": ("Stop the current render", {"readOnlyHint": False, "destructiveHint": True}),
}
for _t in TOOLS:
    _title, _hints = _ANNOTATIONS[_t["name"]]
    _t["title"] = _title
    _t["annotations"] = {"title": _title, "openWorldHint": False, **_hints}


def _slim(row: dict) -> dict:
    p = row.get("params") or {}
    out = {"id": row.get("id"), "status": row.get("status"), "mode": p.get("mode"), "engine": p.get("engine", "ltx"),
           "prompt": str(p.get("prompt") or "")[:200], "rewritten_prompt": p.get("magic_prompt_text") or None,
           "steps": p.get("steps"), "elapsed_sec": row.get("elapsed_sec"),
           "error": row.get("error"), "warning": row.get("warning")}
    prog = row.get("progress") or {}
    if prog:
        out["progress"] = {k: prog.get(k) for k in ("pct", "phase_label", "remaining_sec") if k in prog}
    files = row_outputs(row)
    if files:
        out["files"] = files
    return {k: v for k, v in out.items() if v not in (None, "", [])}


_CALL = threading.local()   # per tools/call thread: .cancelled (its threading.Event), .ph (the studio it is bound to)


class Tools:
    def __init__(self, url: str | None = None):
        self._url = url
        self._ph = None
        self._lock = threading.Lock()   # calls run on their own threads: one studio is found, once

    def ph(self) -> Phosphene:
        # Found while it is not yet running, so starting Phosphene after the client fixes it. A call
        # keeps the studio it first got (a make with wait polls the studio it queued on), however
        # discovery changes meanwhile.
        bound = getattr(_CALL, "ph", None)
        if bound is not None:
            return bound
        with self._lock:
            if self._ph is None:
                self._ph = Phosphene(self._url)
            _CALL.ph = self._ph
            return self._ph

    def invalidate(self) -> None:
        """This call's studio stopped answering: forget it, unless another call already found a new one."""
        failed = getattr(_CALL, "ph", None)
        with self._lock:
            if failed is None or self._ph is failed:
                self._ph = None

    def _queued(self, job_id: str, wait: bool, timeout: float = 1500) -> dict:
        if not wait:
            return {"ok": True, "job_id": job_id, "status": "queued",
                    "next": "call phosphene_wait with this job_id (renders take minutes)"}
        return self.phosphene_wait(job_id, timeout)

    def phosphene_status(self) -> dict:
        ph = self.ph()
        info = ph.info()
        j = ph.jobs()
        info["now"] = {"running": [_slim(r) for r in j["running"]], "queued": len(j["queued"]), "paused": j["paused"]}
        others = [s["url"] for s in find_servers(scan=False) if s["url"] != ph.url]
        if others:
            info["other_studios"] = others
        return info

    def phosphene_make_video(self, prompt, engine="ltx", image=None, quality=None, seconds=None, seed=None,
                             label=None, wait=False, aspect=None) -> dict:
        doc = self.ph().video(prompt, engine=engine, image=image, quality=quality, seconds=seconds, seed=seed,
                              label=label, aspect=aspect)
        return self._queued(doc["id"], wait)

    def phosphene_make_image(self, prompt, n=1, aspect="16:9", engine="auto", size=None, refs=None,
                             magic_prompt=None, snapback=None, draft=False, steps=None,
                             seed=None, wait=False, mask_path=None, pins=None, outpaint=None,
                             color_calibrate=None, mask_feather=None, loras=None,
                             tree_id=None, parent_id=None, community_repo=None,
                             community_family=None, community_ack=False) -> dict:
        doc = self.ph().image(
            prompt, n=n, aspect=aspect, engine=engine, size=size, refs=refs,
            magic_prompt=magic_prompt, snapback=snapback, draft=draft, steps=steps, seed=seed,
            mask_path=mask_path, pins=pins, outpaint=outpaint, color_calibrate=color_calibrate,
            mask_feather=mask_feather, loras=loras, tree_id=tree_id, parent_id=parent_id,
            community_repo=community_repo, community_family=community_family,
            community_ack=community_ack,
        )
        if isinstance(doc, dict) and doc.get("id"):
            return self._queued(doc["id"], wait)
        files = [c.get("png_path") for c in (doc.get("candidates") or []) if isinstance(c, dict) and c.get("png_path")]
        return {"ok": bool(doc.get("ok", True)), "finished": True, "files": files, **doc}

    def phosphene_segment_image(self, path, mode="subject", point=None, points=None, feather=2.0,
                                decontaminate=True, record_tree=False, tree_id="", parent_id="",
                                label="") -> dict:
        return self.ph().segment_image(
            path, mode=mode, point=point, points=points, feather=feather,
            decontaminate=decontaminate, record_tree=record_tree,
            tree_id=tree_id, parent_id=parent_id, label=label,
        )

    def phosphene_split_layers(self, path, decontaminate=True) -> dict:
        return self.ph().split_layers(path, decontaminate=decontaminate)

    def phosphene_extract_layer(self, path, mask_path, name="Extracted Layer", decontaminate=True) -> dict:
        return self.ph().extract_layer(path, mask_path, name=name, decontaminate=decontaminate)

    def phosphene_erase_object(self, path, mask_path, record_tree=False, tree_id="", parent_id="",
                               label="Erase Object") -> dict:
        return self.ph().erase_object(
            path, mask_path, record_tree=record_tree,
            tree_id=tree_id, parent_id=parent_id, label=label,
        )

    def phosphene_upscale_image(self, path, scale=2, mode="fast", record_tree=False,
                                tree_id="", parent_id="") -> dict:
        return self.ph().upscale_image(
            path, scale=scale, mode=mode, record_tree=record_tree,
            tree_id=tree_id, parent_id=parent_id,
        )

    def phosphene_image_tree(self, action="list", tree_id=None, path=None, parent_id="",
                             label="Version", op="snapshot", rgba=False) -> dict:
        act = str(action or "list").strip().lower()
        if act == "add":
            if not path:
                raise PhospheneError("path is required when action='add'.", 400)
            return self.ph().image_tree_add(
                path, label=label, op=op, tree_id=tree_id or "",
                parent_id=parent_id or "", rgba=bool(rgba),
            )
        if act == "get":
            if not tree_id:
                raise PhospheneError("tree_id is required when action='get'.", 400)
            return self.ph().image_tree(tree_id=tree_id)
        return self.ph().image_tree(tree_id=tree_id or None)

    def phosphene_image_metadata(self, path) -> dict:
        return self.ph().image_metadata(path)

    def phosphene_image_tools(self, action="status", tool=None) -> dict:
        act = str(action or "status").strip().lower()
        if act == "download":
            if not tool:
                raise PhospheneError("tool is required when action='download' (lama, sam2, realesrgan_x2).", 400)
            return self.ph().download_image_tool(tool)
        return self.ph().image_tools_status()

    def phosphene_community_models(self, query="", family="all", limit=20) -> dict:
        return self.ph().search_community_models(query=query, family=family, limit=limit)

    def phosphene_stage(self, what=None, args=None) -> dict:
        return self.ph().stage_do(what, args) if what else self.ph().stage_tools()

    def phosphene_make_speech(self, text, voice=None, speed=None, seed=None, wait=False) -> dict:
        doc = self.ph().speech(text, voice=voice, speed=speed, seed=seed)
        return self._queued(doc.get("job_id") or doc.get("id"), wait)

    def phosphene_make_music(self, style, lyrics="", seconds=None, title=None, seed=None, wait=False) -> dict:
        doc = self.ph().music(style, lyrics=lyrics or "", seconds=seconds, title=title, seed=seed)
        return self._queued(doc["id"], wait)

    def phosphene_list_jobs(self, limit=10) -> dict:
        j = self.ph().jobs()
        return {"running": [_slim(r) for r in j["running"]], "queued": [_slim(r) for r in j["queued"]],
                "recent": [_slim(r) for r in j["history"][: max(0, int(limit))]], "paused": j["paused"]}

    def phosphene_wait(self, job_id, timeout_sec=1500) -> dict:
        ph = self.ph()
        try:
            row = ph.wait(job_id, timeout=float(timeout_sec), every=5, cancelled=getattr(_CALL, "cancelled", None))
        except WaitCancelled:
            raise
        except PhospheneError as e:
            if "still" in str(e):
                cur = ph.job(job_id) or {}
                return {"ok": True, "job_id": job_id, "finished": False, **_slim(cur),
                        "next": "still rendering; call phosphene_wait again"}
            raise
        out = {"ok": row.get("status") == "done", "job_id": job_id, "finished": True, **_slim(row)}
        out["files"] = ph.outputs_of(row)
        return out

    def phosphene_fetch(self, job_id, dest) -> dict:
        return {"ok": True, "files": self.ph().fetch(job_id, dest)}

    def phosphene_open_cut(self, clips, title=None, fps=None, clip_gain=None, clip_fades=None, soundtrack=None,
                           overlays=None, sounds=None) -> dict:
        spec = {"phosphene_cut": 1, "clips": clips}
        for k, v in (("title", title), ("fps", fps), ("clip_gain", clip_gain), ("clip_fades", clip_fades),
                     ("soundtrack", soundtrack),
                     ("overlays", overlays), ("sounds", sounds)):
            if v is not None:
                spec[k] = v
        return self.ph().open_cut(spec, wait=True)

    def phosphene_stop(self, job_id=None) -> dict:
        return {"ok": True, "result": self.ph().stop(job_id)}


def tools_here(tools: Tools) -> list:
    """The list for tools/list. The 3D Cinema Stage is named once it is out (pro_doors.json) or when this Studio has it."""
    try:
        out = json.loads((Path(__file__).resolve().parent.parent / "pro_doors.json").read_text(encoding="utf-8")).get("cinema") == "released"
        out = out or tools.ph().get("/cinema/state").get("available") is True
    except Exception:  # noqa: BLE001 - no switch, no Studio or no such address: not named
        out = False
    return [t for t in TOOLS if out or t["name"] != "phosphene_stage"]


def call_tool(tools: Tools, name: str, arguments: dict) -> dict:
    """MCP tools/call result. Failures are tool results with isError (the model reads the sentence), not protocol errors."""
    _CALL.ph = None
    fn = getattr(tools, name, None) if name.startswith("phosphene_") else None
    if fn is None or name not in {t["name"] for t in TOOLS}:
        return {"content": [{"type": "text", "text": f"Unknown tool {name}."}], "isError": True}
    try:
        result = fn(**(arguments or {}))
        return {"content": [{"type": "text", "text": json.dumps(result, indent=2, default=str)}],
                "structuredContent": result, "isError": False}
    except NotRunning as e:
        tools.invalidate()
        return {"content": [{"type": "text", "text": str(e)}], "isError": True}
    except PhospheneError as e:
        detail = {"error": str(e), "status": e.status}
        if e.body.get("code"):
            detail["code"] = e.body["code"]
        return {"content": [{"type": "text", "text": json.dumps(detail)}], "isError": True}
    except TypeError as e:
        return {"content": [{"type": "text", "text": f"Bad arguments for {name}: {e}"}], "isError": True}


def handle(tools: Tools, msg: dict) -> dict | None:
    mid = msg.get("id")
    method = msg.get("method")
    params = msg.get("params") or {}
    if mid is None:   # a notification (initialized, cancelled): nothing to answer
        return None
    def ok(result):
        return {"jsonrpc": "2.0", "id": mid, "result": result}
    if method == "initialize":
        asked = params.get("protocolVersion")
        return ok({"protocolVersion": asked if asked in PROTOCOLS else PROTOCOLS[0],
                   "capabilities": {"tools": {"listChanged": False}},
                   "serverInfo": {"name": SERVER_NAME, "version": SERVER_VERSION},
                   "instructions": "Phosphene renders video, images, speech and music locally on this Mac, plus Image Studio 2.0 "
                                   "editing (segment, layers, erase, upscale, edit tree, metadata). Call phosphene_status first. "
                                   "Renders take minutes: queue, then phosphene_wait."})
    if method == "ping":
        return ok({})
    if method == "tools/list":
        return ok({"tools": tools_here(tools)})
    if method == "tools/call":
        return ok(call_tool(tools, str(params.get("name") or ""), params.get("arguments") or {}))
    if method in ("resources/list", "prompts/list"):
        return ok({method.split("/")[0]: []})
    return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32601, "message": f"Method not found: {method}"}}


def serve(stdin=sys.stdin, stdout=sys.stdout, url: str | None = None) -> None:
    """Newline JSON-RPC over stdio. A tools/call runs on its own thread, so while phosphene_wait blocks
    for minutes the loop keeps reading: a ping or a phosphene_stop is answered at once, and
    notifications/cancelled ends that wait (the render keeps going) with no reply, as MCP asks."""
    tools = Tools(url)
    lock = threading.Lock()
    inflight: dict = {}   # request id -> threading.Event, for tools/call still running
    calls: list = []      # the tools/call threads this session started

    def send(obj) -> None:
        with lock:
            stdout.write(json.dumps(obj) + "\n")
            stdout.flush()

    def run_call(m: dict, ev: threading.Event) -> None:
        _CALL.cancelled = ev
        try:
            r = handle(tools, m)
        except Exception as e:  # noqa: BLE001
            traceback.print_exc(file=sys.stderr)
            r = {"jsonrpc": "2.0", "id": m.get("id"), "error": {"code": -32603, "message": str(e)}}
        finally:
            inflight.pop(m.get("id"), None)
        if r is not None and not ev.is_set():
            send(r)

    for line in stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except ValueError:
            send({"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Parse error"}})
            continue
        if isinstance(msg, dict) and msg.get("method") == "notifications/cancelled":
            ev = inflight.get((msg.get("params") or {}).get("requestId"))
            if ev is not None:
                ev.set()
            continue
        if isinstance(msg, dict) and msg.get("method") == "tools/call" and msg.get("id") is not None:
            ev = threading.Event()
            inflight[msg["id"]] = ev
            t = threading.Thread(target=run_call, args=(msg, ev), daemon=True)
            calls.append(t)
            t.start()
            continue
        batch = msg if isinstance(msg, list) else [msg]
        replies = []
        for m in batch:
            try:
                r = handle(tools, m) if isinstance(m, dict) else None
            except Exception as e:  # noqa: BLE001 - one bad request must not end the session
                traceback.print_exc(file=sys.stderr)
                r = {"jsonrpc": "2.0", "id": m.get("id") if isinstance(m, dict) else None,
                     "error": {"code": -32603, "message": str(e)}}
            if r is not None:
                replies.append(r)
        if replies:
            send(replies if isinstance(msg, list) else replies[0])
    # stdin closed: give calls already running a moment to answer (a piped one-shot call still gets its
    # reply); a long wait is abandoned with the process, and the render keeps going in Phosphene.
    for t in calls:
        t.join(timeout=10)


if __name__ == "__main__":
    serve()
