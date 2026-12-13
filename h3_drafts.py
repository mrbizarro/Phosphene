"""Hailuo H3 fast drafts: Fast draft (640x384, about 2 minutes) and Ultra-fast draft (512x288,
about 1 minute) for a 5-second clip. Included in Free (5.1+).

Both run a published two-step add-on on the same H3 model and decode the picture with the add-on's
own small decoder (scripts/h3_drafts_run.py runs the installed, unchanged engine with it). One add-on
file serves both drafts; they differ only in size. A draft is a look: the take you keep is made again
at Standard or High from the same prompt and seed.

The pinned file revisions, checksums, and step count live here in `PINNED_SPEC`. Nothing is hosted
by Phosphene: the add-on is fetched from its publisher at a pinned revision and checked, and the one
small table it needs from the base model (32,800 bytes) is read by byte range from the base model's
own published file. On disk, the add-on keeps its existing folder and filename (`models/h3-drafts/`)
so existing installs download nothing again.

Measured (28 Nov 2026, M4 Max 64 GB, one render each): see staging/h3-two-drafts/RESULT.md in the
project notes; the times the Studio prints are in H3_DRAFT_MEASURED below in mlx_ltx_panel.py.
"""
from __future__ import annotations

from ram_limits import ram_limit
import copy
import hashlib
import io
import json
import os
import struct
import threading
import urllib.request
from pathlib import Path

FAST = "fast_draft"
ULTRA = "ultra_draft"
QUALITIES = (ULTRA, FAST)
LABELS = {FAST: "Fast draft", ULTRA: "Ultra-fast draft"}
SIZES = {FAST: (640, 384), ULTRA: (512, 288)}
DIRNAME = "h3-drafts"
TABLE_NAME = "pih3_time_table.npz"
TABLE_KEY = "time_embedder.table"
TABLE_SHAPE = (1025, 8)
# RAM rig, 12 Dec 2026: five-second Q8 I2V on an M4 Max 64 GB squeezed to an
# 18 GB Mac (12 GiB budget, locked hold not paged out). Frames and sound matched
# the unsqueezed render. Rig, not a real 18 GB Mac.
FAST_MIN_RAM_GB = ram_limit("h3.fast_draft")   # Fast: 110.8 s, 7.77 GiB process peak
ULTRA_MIN_RAM_GB = ram_limit("h3.ultra_draft")  # Ultra-fast: 67.2 s, 7.57 GiB process peak
# The shared download is usable as soon as either quality is available.
STREAM_MAC_CLASS_GB = min(FAST_MIN_RAM_GB, ULTRA_MIN_RAM_GB)
MIN_RAM_GB = STREAM_MAC_CLASS_GB - 1.0  # reported RAM tolerance, as for H3 Native
RESIDENT_MIN_RAM_GB = ram_limit("h3.draft_resident")  # five-second resident controls peaked at 27.73/27.58 GiB
# lab-h3drafts/RESULT_RIG.md: 3s uses fewer frames. Longer windows, chains, Keyframes and
# Lip-sync have no streamed measurement; admission prices their actual inputs.
STREAM_LENGTHS = ("3s", "5s", "10s", "15s", "10s_dense")
STREAM_MODES = ("t2v", "i2v", "keyframe", "a2v")
DOWNLOAD_GB_DEFAULT = 3.8
DISK_NEED_GB = 5.0
SPEC_KEYS = ("adapter", "time_table", "steps")

# Pinned draft add-on recipe (moved from the Pro pack into public Studio in 5.1).
# Keeps the legacy 1.0 top-level block alongside the v15 upgrade block so existing 1.0 installs
# stay usable until v15 finishes verification, and existing v15 installs keep `ph-5c01ab04dd17.safetensors`
# in `models/h3-drafts/` with zero re-download.
PINNED_SPEC: dict = {
    "adapter": {
        "repo": "Lakonik/pi-H3",
        "revision": "4a864589b0fac3d14768f932c930c4dcf1a17b56",
        "file": "pi_h3_2step_dwd_adapter.safetensors",
        "sha256": "6e973818fefcda60cf4c5950960d5182e09dfd5add4e81a361c46eaa7dff58b2",
        "bytes": 3806541560,
    },
    "time_table": {
        "repo": "multimodalart/MiniMax-H3-Pruned",
        "revision": "1a0ef5e65b639e84af81d883817968532180e9c7",
        "file": "transformer/diffusion_pytorch_model-00001-of-00014.safetensors",
        "key": "time_embedder.table",
        "sha256": "ac8727cdec52137c73878d004de5bd2a0e19227e8311e29ab3b68f328310e34e",
        "bytes": 32800,
    },
    "steps": 2,
    "min_ram_gb": MIN_RAM_GB,
    "license": "MiniMax H3 Community License",
    "credit": "pi-H3 two-step adapter by Lakonik (piFlow); powered by MiniMax H3",
    "record": {
        "adapter": "Lakonik/pi-H3 pi_h3_2step_dwd_adapter @ 4a86458",
        "sampler": "pi-flow euler",
        "forwards": 2,
        "decode": "dwd",
        "qualities": {"fast_draft": [640, 384], "ultra_draft": [512, 288]},
    },
    "v15": {
        "adapter": {
            "repo": "Lakonik/pi-H3",
            "revision": "dc5e89e06d898f014f705e6b1108fa5b25f3b396",
            "file": "pi_h3_1_5_2step_dwd_adapter/diffusion_pytorch_model.safetensors",
            "local_file": "ph-5c01ab04dd17.safetensors",
            "sha256": "5c01ab04dd17721394bd621d6b73ba247e16760800bc7b50ec8f046af5d9d9ad",
            "bytes": 3806541560,
        },
        "steps": 2,
        "max_raw_t": 1.0,
        "final_step_size_scale": 0.5,
        "supersedes": ["pi_h3_2step_dwd_adapter.safetensors"],
        "credit": "pi-H3 1.5 two-step adapter by Lakonik (piFlow); powered by MiniMax H3",
        "record": {
            "adapter": "Lakonik/pi-H3 pi_h3_1_5_2step_dwd_adapter @ dc5e89e",
            "sampler": "pi-flow euler (1.5)",
            "forwards": 2,
            "decode": "dwd",
            "max_raw_t": 1.0,
            "final_step_size_scale": 0.5,
            "qualities": {"fast_draft": [640, 384], "ultra_draft": [512, 288]},
        },
    },
}


def pinned_spec() -> dict:
    """Return a fresh copy of the pinned H3 drafts spec."""
    return copy.deepcopy(PINNED_SPEC)

_lock = threading.Lock()
_state: dict = {"status": "idle", "mb": 0, "total_mb": 0, "error": None}


def is_draft_quality(key) -> bool:
    return str(key or "") in QUALITIES


def _safe_filename(name) -> str | None:
    s = str(name or "").strip()
    if not s or "/" in s or "\\" in s or ".." in s or not s.endswith(".safetensors"):
        return None
    return s


def adapter_filename(adapter: dict) -> str:
    """Local filename inside models/h3-drafts/ for an adapter entry.

    Diffusers-layout entries (``<folder>/diffusion_pytorch_model.safetensors``) would collide on the
    generic basename, so they get a neutral name derived from the checksum (or an explicit
    ``local_file``). The on-disk name never repeats the upstream folder or model name, so a user
    cannot read from their disk which adapter we run. Single-file 1.0 names stay unchanged.
    """
    explicit = _safe_filename(adapter.get("local_file"))
    if explicit:
        return explicit
    parts = [p for p in str(adapter.get("file") or "").split("/") if p]
    if len(parts) >= 2 and parts[-1] == "diffusion_pytorch_model.safetensors":
        sha = str(adapter.get("sha256") or "")[:12] or hashlib.sha256("/".join(parts).encode()).hexdigest()[:12]
        derived = _safe_filename(f"ph-{sha}.safetensors") if sha else None
        if derived:
            return derived
    return parts[-1] if parts else "draft_adapter.safetensors"


def _unit_float_ok(val) -> bool:
    if isinstance(val, bool):
        return False
    try:
        x = float(val)
        return 0.0 < x <= 1.0
    except (TypeError, ValueError):
        return False


def _part_ok(part, *, allow_local_file: bool = False) -> bool:
    if not isinstance(part, dict) or not all(part.get(k) for k in ("repo", "revision", "file", "sha256", "bytes")):
        return False
    if allow_local_file and part.get("local_file") is not None and _safe_filename(part.get("local_file")) is None:
        return False
    if isinstance(part.get("bytes"), bool):
        return False
    try:
        return int(part["bytes"]) > 0
    except (TypeError, ValueError):
        return False


def spec_ok(spec) -> bool:
    if not isinstance(spec, dict) or not all(spec.get(k) for k in SPEC_KEYS):
        return False
    if not _part_ok(spec.get("adapter"), allow_local_file=True):
        return False
    if not _part_ok(spec.get("time_table")):
        return False
    if spec.get("max_raw_t") is not None and not _unit_float_ok(spec.get("max_raw_t")):
        return False
    if spec.get("final_step_size_scale") is not None and not _unit_float_ok(spec.get("final_step_size_scale")):
        return False
    if isinstance(spec.get("steps"), bool):
        return False
    try:
        return int(spec["steps"]) in (2, 4)
    except (TypeError, ValueError):
        return False


def _v15_block_ok(v15) -> bool:
    """Validate a nested ``v15`` upgrade block as a complete unit (adapter + schedule + steps)."""
    if not isinstance(v15, dict):
        return False
    if not _part_ok(v15.get("adapter"), allow_local_file=True):
        return False
    if not _unit_float_ok(v15.get("max_raw_t")):
        return False
    if not _unit_float_ok(v15.get("final_step_size_scale")):
        return False
    if isinstance(v15.get("steps"), bool):
        return False
    try:
        return int(v15.get("steps")) in (2, 4)
    except (TypeError, ValueError):
        return False


def legacy_spec(doc) -> dict | None:
    """Return the top-level legacy (1.0) spec without any nested upgrade block."""
    if not isinstance(doc, dict):
        return None
    base = {k: v for k, v in doc.items() if k != "v15"}
    return base if spec_ok(base) else None


def resolve_spec(doc) -> dict | None:
    """Resolve the offered download spec from the Pro add-on answer.

    If the Pro add-on includes a complete nested ``v15`` upgrade block alongside the legacy 1.0
    top-level fields (so older Studios without 1.5 schedule support stay on 1.0), prefer ``v15``
    here while inheriting shared fields (time_table, min_ram_gb, license, credit). An incomplete
    or invalid ``v15`` block is rejected as a unit and falls back to the legacy top-level spec.
    """
    if not isinstance(doc, dict):
        return None
    v15 = doc.get("v15")
    if _v15_block_ok(v15):
        merged = {k: v for k, v in doc.items() if k != "v15"}
        merged.update(v15)
        if spec_ok(merged):
            return merged
    return legacy_spec(doc)


def download_spec(doc) -> dict | None:
    """The offered download spec from the Pro add-on (prefers complete v15, else legacy 1.0)."""
    return resolve_spec(doc)


def resolve_active(models_root, doc) -> tuple[dict | None, dict]:
    """Return ``(active_spec, paths)`` for status and rendering on this Mac.

    Uses the offered spec (e.g. 1.5) once its verified adapter and time table are on disk.
    Until that upgrade completes (not started, downloading, connection drop, checksum failure,
    or too little disk), keeps an already-installed complete legacy (1.0) spec active — both
    adapter and schedule together — so both Pro drafts remain usable.
    """
    offered = resolve_spec(doc)
    if offered is None:
        return None, paths(models_root, None)
    offered_paths = paths(models_root, offered)
    if offered_paths["files_ok"]:
        return offered, offered_paths
    legacy = legacy_spec(doc)
    if legacy is not None and adapter_filename(legacy["adapter"]) != adapter_filename(offered["adapter"]):
        legacy_paths = paths(models_root, legacy)
        if legacy_paths["files_ok"]:
            return legacy, legacy_paths
    return offered, offered_paths


def active_spec(models_root, doc) -> dict | None:
    """The spec currently active for rendering on this Mac (see ``resolve_active``)."""
    spec, _ = resolve_active(models_root, doc)
    return spec


def mac_class_gb(quality=None) -> int:
    if quality == FAST:
        return FAST_MIN_RAM_GB
    if quality == ULTRA:
        return ULTRA_MIN_RAM_GB
    return min(FAST_MIN_RAM_GB, ULTRA_MIN_RAM_GB)


def min_ram_gb(spec, quality=None) -> float:
    floor = mac_class_gb(quality) - 1.0
    try:
        return max(floor, float((spec or {}).get("min_ram_gb") or floor))
    except (TypeError, ValueError):
        return floor


def stream_shape(length, mode) -> bool:
    return length in STREAM_LENGTHS and mode in STREAM_MODES


def meets_ram_floor(ram_gb, floor) -> bool:
    # Preserve the original half-GiB tolerance for the resident class only.
    tolerance = 0.5 if floor >= RESIDENT_MIN_RAM_GB else 0.0
    return ram_gb <= 0 or ram_gb + tolerance >= floor


def use_stream(ram_gb, length, mode, quality=None) -> bool:
    if not stream_shape(length, mode) or not meets_ram_floor(ram_gb, min_ram_gb(None, quality)):
        return False
    override = os.environ.get("H3_DRAFTS_STREAM")
    if override in ("0", "1"):
        return override == "1"
    return not meets_ram_floor(ram_gb, RESIDENT_MIN_RAM_GB)


def download_gb(spec) -> float:
    try:
        return round(int(((spec or {}).get("adapter") or {}).get("bytes")) / 1e9, 1)
    except (TypeError, ValueError):
        return DOWNLOAD_GB_DEFAULT


def _url(part: dict) -> str:
    return f"https://huggingface.co/{part['repo']}/resolve/{part['revision']}/{part['file']}"


def paths(models_root, spec) -> dict:
    """Where the two files live and whether both are complete (the add-on at its exact size)."""
    d = Path(models_root) / DIRNAME
    out = {"dir": d, "adapter": None, "time_table": None, "files_ok": False, "missing": []}
    if not spec_ok(spec):
        out["missing"].append("the draft add-on is not configured")
        return out
    a = d / adapter_filename(spec["adapter"])
    t = d / TABLE_NAME
    try:
        a_ok = a.is_file() and a.stat().st_size == int(spec["adapter"]["bytes"])
    except OSError:
        a_ok = False
    t_ok = t.is_file()
    if a_ok:
        out["adapter"] = a
    else:
        out["missing"].append(f"draft add-on (about {download_gb(spec):g} GB)")
    if t_ok:
        out["time_table"] = t
    else:
        out["missing"].append("draft time curve (32 KB)")
    out["files_ok"] = a_ok and t_ok
    return out


def runner_argv(python, studio_root, engine_root, resolved: dict, spec, *,
                ram_gb=0, length=None, mode=None, quality=None) -> list[str]:
    """The command head: the Studio's draft wrapper around the installed runner. The caller appends
    the usual runner arguments (model paths, size, frames, seed, prompt, output)."""
    if not resolved.get("files_ok"):
        raise RuntimeError("the draft add-on is not downloaded yet")
    argv = [str(python), str(Path(studio_root) / "scripts" / "h3_drafts_run.py"), str(engine_root),
            "--draft-adapter", str(resolved["adapter"]),
            "--draft-time-table", str(resolved["time_table"]),
            "--draft-steps", str(int(spec["steps"]))]
    if spec.get("max_raw_t") is not None:
        argv += ["--draft-max-raw-t", str(float(spec["max_raw_t"]))]
    if spec.get("final_step_size_scale") is not None:
        argv += ["--draft-final-scale", str(float(spec["final_step_size_scale"]))]
    if use_stream(ram_gb, length, mode, quality):
        argv += ["--stream-dit", "--low-memory", "on"]
    return argv


# ---- download -----------------------------------------------------------------------------------

def state() -> dict:
    with _lock:
        return dict(_state)


def _set(**kw) -> None:
    with _lock:
        _state.clear()
        _state.update({"status": "idle", "mb": 0, "total_mb": 0, "error": None, **kw})


def fetch_time_table(part: dict, out: Path, urlopen) -> Path:
    """Read the one tensor by byte range from the base model's published shard, check it, write it."""
    import numpy as np

    url = _url(part)

    def rng(lo, hi):
        req = urllib.request.Request(url, headers={"Range": f"bytes={lo}-{hi}", "User-Agent": "Phosphene"})
        with urlopen(req, timeout=60) as r:
            data = r.read()
        if len(data) != hi - lo + 1:
            raise RuntimeError(f"asked for {hi - lo + 1} bytes, got {len(data)}")
        return data

    (n,) = struct.unpack("<Q", rng(0, 7))
    meta = json.loads(rng(8, 8 + n - 1))[str(part.get("key") or TABLE_KEY)]
    lo, hi = meta["data_offsets"]
    if meta.get("dtype") != "F32" or tuple(meta.get("shape") or ()) != TABLE_SHAPE or hi - lo != int(part["bytes"]):
        raise RuntimeError("the base model's time curve is not the expected shape")
    raw = rng(8 + n + lo, 8 + n + hi - 1)
    if hashlib.sha256(raw).hexdigest() != str(part["sha256"]):
        raise RuntimeError("the time curve does not match its checksum")
    table = np.frombuffer(raw, dtype="<f4").reshape(TABLE_SHAPE).copy()
    buf = io.BytesIO()
    np.savez(buf, **{TABLE_KEY: table})
    tmp = out.with_name(out.name + ".part")
    tmp.write_bytes(buf.getvalue())
    tmp.replace(out)
    return out


def fetch_bg(
    models_root,
    spec,
    push_log,
    urlopen,
    *,
    chunk_step=None,
    check_disk=None,
    on_progress=None,
) -> bool:
    """Download the add-on (resumable .part, size + sha256 checked) and the time curve.

    Optional hooks let the unified Pro installer enforce pause-during-render at every chunk
    and hash/pack boundary, mid-transfer disk reserve checks, and live progress tracking.
    Returns True when files are verified and ready on disk.
    """
    import contextlib

    d = Path(models_root) / DIRNAME
    a = spec["adapter"]
    want = int(a["bytes"])
    total_mb = want >> 20
    dest = d / adapter_filename(a)
    part = dest.with_name(dest.name + ".part")
    step_ctx = chunk_step if callable(chunk_step) else contextlib.nullcontext
    try:
        if callable(check_disk):
            check_disk()
        d.mkdir(parents=True, exist_ok=True)
        if not (d / TABLE_NAME).is_file():
            with step_ctx():
                if callable(check_disk):
                    check_disk()
                fetch_time_table(spec["time_table"], d / TABLE_NAME, urlopen)
        if not (dest.is_file() and dest.stat().st_size == want):
            push_log(f"[h3:drafts] fetching the draft add-on from {a['repo']} @ {str(a['revision'])[:7]} "
                     f"(~{total_mb} MB, MiniMax H3 Community License)")
            have = part.stat().st_size if part.exists() else 0
            if have > want:
                part.unlink()
                have = 0
            if callable(on_progress):
                on_progress(have, want, packing=False)
            if have < want:
                with step_ctx():
                    if callable(check_disk):
                        check_disk()
                    req = urllib.request.Request(_url(a), headers={"User-Agent": "Phosphene"})
                    if have:
                        req.add_header("Range", f"bytes={have}-")
                    r = urlopen(req, timeout=60)
                with r:
                    resumed = bool(have) and getattr(r, "status", 200) == 206
                    if not resumed:
                        have = 0
                    with open(part, "ab" if resumed else "wb") as fh:
                        while True:
                            with step_ctx():
                                if callable(check_disk):
                                    check_disk()
                                b = r.read(1 << 20)
                                if not b:
                                    break
                                fh.write(b)
                                have += len(b)
                            _set(status="downloading", mb=have >> 20, total_mb=total_mb)
                            if callable(on_progress):
                                on_progress(have, want, packing=False)
            if part.stat().st_size != want:
                raise RuntimeError(f"download stopped at {part.stat().st_size} of {want} bytes")
            h = hashlib.sha256()
            hashed = 0
            if callable(on_progress):
                on_progress(want, want, packing=True, pack_bytes=0)
            with open(part, "rb") as fh:
                while True:
                    with step_ctx():
                        if callable(check_disk):
                            check_disk()
                        b = fh.read(1 << 22)
                        if not b:
                            break
                        h.update(b)
                        hashed += len(b)
                    if callable(on_progress):
                        on_progress(want, want, packing=True, pack_bytes=hashed)
            if h.hexdigest() != str(a["sha256"]):
                part.unlink()
                raise RuntimeError("the downloaded file does not match its checksum - try again")
            part.replace(dest)
            for old_raw in (spec.get("supersedes") or ()):
                old_name = _safe_filename(old_raw)
                if old_name and old_name != dest.name:
                    old_path = d / old_name
                    try:
                        if old_path.is_file():
                            old_path.unlink()
                            push_log(f"[h3:drafts] removed superseded {old_name}")
                    except OSError:
                        pass
        push_log(f"[h3:drafts] ready -> {d}")
        _set(status="done", mb=total_mb, total_mb=total_mb)
        return True
    except Exception as e:  # noqa: BLE001 - one plain line for the Studio
        _set(status="error", total_mb=total_mb, error=str(e)[:200])
        push_log(f"[h3:drafts] FAILED: {e}")
        if type(e).__name__ in ("DiskSpaceError", "TransferPausedStop"):
            raise
        return False


def start_download(models_root, spec, push_log, urlopen, *, free_gb=None) -> dict:
    if not spec_ok(spec):
        return {"ok": False, "error": "The H3 draft add-on is not configured."}
    resolved = paths(models_root, spec)
    if resolved["files_ok"]:
        return {"ok": True, "started": False, "already_installed": True}
    if free_gb is not None and free_gb < DISK_NEED_GB:
        return {"ok": False, "error": f"The drafts need about {DISK_NEED_GB:g} GB free "
                                      f"(a {download_gb(spec):g} GB download). This disk has {free_gb:.1f} GB free."}
    with _lock:
        if _state.get("status") == "downloading":
            return {"ok": False, "error": "a download is already active"}
        _state.update(status="downloading", mb=0, total_mb=int(spec["adapter"]["bytes"]) >> 20, error=None)
    threading.Thread(target=fetch_bg, args=(models_root, spec, push_log, urlopen),
                     daemon=True, name="h3-drafts-dl").start()
    return {"ok": True, "started": True}
