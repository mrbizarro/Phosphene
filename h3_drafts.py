"""Hailuo H3 Pro drafts: Fast draft (640x384, about 2 minutes) and Ultra-fast draft (512x288,
about 1 minute) for a 5-second clip.

Both run a published two-step add-on on the same H3 model and decode the picture with the add-on's
own small decoder (scripts/h3_drafts_run.py runs the installed, unchanged engine with it). One add-on
file serves both drafts; they differ only in size. A draft is a look: the take you keep is made again
at Standard or High from the same prompt and seed.

Which files, at which revision and checksum, and the step count come from the Pro add-on by name
(`extra("h3_fast_drafts")`); Free has no add-on, so on Free the two drafts are shown with the Pro
note and never render. Nothing is hosted by Phosphene: the add-on is fetched from its publisher at a
pinned revision and checked, and the one small table it needs from the base model (32,800 bytes) is
read by byte range from the base model's own published file.

Measured (28 Nov 2026, M4 Max 64 GB, one render each): see staging/h3-two-drafts/RESULT.md in the
project notes; the times the Studio prints are in H3_DRAFT_MEASURED below in mlx_ltx_panel.py.
"""
from __future__ import annotations

import hashlib
import io
import json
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
# The add-on keeps whole layers of the model's last blocks in memory, so the drafts need the model
# held in memory (not the low-memory streamed mode). Peak measured 27.5-28 GB on a 64 GB Mac; the
# add-on may name its own floor once a smaller Mac is measured, never lower than this default.
MIN_RAM_GB = 36.0
DOWNLOAD_GB_DEFAULT = 3.8
DISK_NEED_GB = 5.0
SPEC_KEYS = ("adapter", "time_table", "steps")

_lock = threading.Lock()
_state: dict = {"status": "idle", "mb": 0, "total_mb": 0, "error": None}


def is_draft_quality(key) -> bool:
    return str(key or "") in QUALITIES


def spec_ok(spec) -> bool:
    if not isinstance(spec, dict) or not all(spec.get(k) for k in SPEC_KEYS):
        return False
    a, t = spec.get("adapter"), spec.get("time_table")
    if not isinstance(a, dict) or not all(a.get(k) for k in ("repo", "revision", "file", "sha256", "bytes")):
        return False
    if not isinstance(t, dict) or not all(t.get(k) for k in ("repo", "revision", "file", "sha256", "bytes")):
        return False
    try:
        return int(spec["steps"]) in (2, 4)
    except (TypeError, ValueError):
        return False


def min_ram_gb(spec) -> float:
    try:
        return max(MIN_RAM_GB, float((spec or {}).get("min_ram_gb") or MIN_RAM_GB))
    except (TypeError, ValueError):
        return MIN_RAM_GB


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
        out["missing"].append("the drafts are part of Phosphene Pro")
        return out
    a = d / str(spec["adapter"]["file"]).split("/")[-1]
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


def runner_argv(python, studio_root, engine_root, resolved: dict, spec) -> list[str]:
    """The command head: the Studio's draft wrapper around the installed runner. The caller appends
    the usual runner arguments (model paths, size, frames, seed, prompt, output)."""
    if not resolved.get("files_ok"):
        raise RuntimeError("the draft add-on is not downloaded yet")
    return [str(python), str(Path(studio_root) / "scripts" / "h3_drafts_run.py"), str(engine_root),
            "--draft-adapter", str(resolved["adapter"]),
            "--draft-time-table", str(resolved["time_table"]),
            "--draft-steps", str(int(spec["steps"]))]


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


def fetch_bg(models_root, spec, push_log, urlopen) -> None:
    """Download the add-on (resumable .part, size + sha256 checked) and the time curve."""
    d = Path(models_root) / DIRNAME
    a = spec["adapter"]
    want = int(a["bytes"])
    total_mb = want >> 20
    dest = d / str(a["file"]).split("/")[-1]
    part = dest.with_name(dest.name + ".part")
    try:
        d.mkdir(parents=True, exist_ok=True)
        if not (d / TABLE_NAME).is_file():
            fetch_time_table(spec["time_table"], d / TABLE_NAME, urlopen)
        if not (dest.is_file() and dest.stat().st_size == want):
            push_log(f"[h3:drafts] fetching the draft add-on from {a['repo']} @ {str(a['revision'])[:7]} "
                     f"(~{total_mb} MB, MiniMax H3 Community License)")
            have = part.stat().st_size if part.exists() else 0
            if have > want:
                part.unlink()
                have = 0
            if have < want:
                req = urllib.request.Request(_url(a), headers={"User-Agent": "Phosphene"})
                if have:
                    req.add_header("Range", f"bytes={have}-")
                with urlopen(req, timeout=60) as r:
                    resumed = bool(have) and getattr(r, "status", 200) == 206
                    if not resumed:
                        have = 0
                    with open(part, "ab" if resumed else "wb") as fh:
                        while True:
                            b = r.read(1 << 20)
                            if not b:
                                break
                            fh.write(b)
                            have += len(b)
                            _set(status="downloading", mb=have >> 20, total_mb=total_mb)
            if part.stat().st_size != want:
                raise RuntimeError(f"download stopped at {part.stat().st_size} of {want} bytes")
            h = hashlib.sha256()
            with open(part, "rb") as fh:
                for b in iter(lambda: fh.read(1 << 22), b""):
                    h.update(b)
            if h.hexdigest() != str(a["sha256"]):
                part.unlink()
                raise RuntimeError("the downloaded file does not match its checksum - try again")
            part.replace(dest)
        push_log(f"[h3:drafts] ready -> {d}")
        _set(status="done", mb=total_mb, total_mb=total_mb)
    except Exception as e:  # noqa: BLE001 - one plain line for the Studio
        _set(status="error", total_mb=total_mb, error=str(e)[:200])
        push_log(f"[h3:drafts] FAILED: {e}")


def start_download(models_root, spec, push_log, urlopen, *, free_gb=None) -> dict:
    if not spec_ok(spec):
        return {"ok": False, "pro_required": True, "error": "The H3 drafts are part of Phosphene Pro."}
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
