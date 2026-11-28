"""The community shelf in Manage models: adapters other people made for engines we ship.

Rules (owner, 26 Nov 2026): weights only, never code from the author. Every entry in the
curated list (data/community_models.json) pins a commit and every file's size and SHA-256;
only .safetensors files are accepted (no pickle formats, nothing that needs remote code).
A file is fetched with scripts/hf_source.fetch_verified (resume, China mirror, size and
checksum before it is used) into a staging folder, prepared (Hailuo H3) and only then
published, under a file lock every Studio process honours, to where the Studio's own LoRA lists already look:
LTX and FLUX.2 [klein] LoRAs in mlx_models/loras/ (with the same sidecar a Hugging Face
install writes), Hailuo H3 LoRAs in the H3 loras folder (then _h3_lora_prepare), YuE2 pairs
in the music LoRA user folder. Nothing here renders, and nothing downloads without a press.
"""
from __future__ import annotations

import json
import re
import threading
from pathlib import Path

ROOT = Path(__file__).resolve().parent
LIST = ROOT / "data" / "community_models.json"
LANES = ("ltx", "h3", "flux2", "music")
_SHA = re.compile(r"[0-9a-f]{64}")
_REV = re.compile(r"[0-9a-f]{40}")
_REPO = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,95}/[A-Za-z0-9][A-Za-z0-9._-]{0,95}")
_FILE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,150}\.safetensors")

_lock_mem = threading.Lock()
_jobs: dict = {}        # id -> {"state", "done", "total", "error", "stop": Event}


def valid_entry(e) -> bool:
    """Weights only: safetensors files at a pinned commit with pinned checksums, a licence,
    an author and a Hugging Face source link. Anything else is refused at load."""
    try:
        if not isinstance(e, dict) or not re.fullmatch(r"[a-z0-9-]{3,48}", str(e.get("id"))):
            return False
        if e.get("lane") not in LANES or not _REPO.fullmatch(str(e.get("repo"))) or not _REV.fullmatch(str(e.get("revision"))):
            return False
        if e.get("source") != "https://huggingface.co/" + e["repo"]:
            return False
        for key in ("name", "author", "licence", "what"):
            if not isinstance(e.get(key), str) or not 1 <= len(e[key]) <= 200:
                return False
        files = e.get("files")
        if not isinstance(files, list) or not 1 <= len(files) <= 4:
            return False
        for f in files:
            # A bare file name only: no folders, no traversal, and never a pickle (.bin/.pt/.ckpt).
            if not (isinstance(f, dict) and _FILE.fullmatch(str(f.get("path"))) and _SHA.fullmatch(str(f.get("sha256")))
                    and isinstance(f.get("size"), int) and 0 < f["size"] < 20 * 10**9):
                return False
        return 0 < float(e.get("strength", 1.0)) <= 2.0
    except Exception:                                              # noqa: BLE001
        return False


def entries() -> list:
    try:
        data = json.loads(LIST.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    if not isinstance(data, dict) or data.get("schema") != 1:
        return []
    return [e for e in data.get("entries") or [] if valid_entry(e)]


def entry(cid: str):
    return next((e for e in entries() if e["id"] == cid), None)


def _dest_dir(p, e) -> Path:
    if e["lane"] == "h3":
        return Path(p._safe_h3_loras_dir())
    if e["lane"] == "music":
        return Path(p.MUSIC_LORAS) / "user"
    return Path(p._safe_loras_dir())


def _stage(p, e) -> Path:
    """Where a download grows, out of sight of every LoRA list and render: published into
    the real folder only after the size, the pinned SHA-256 and (Hailuo H3) the layout
    preparation all passed."""
    return Path(p.STATE_DIR) / "community_stage" / e["id"]


def _marker(p, e) -> Path:
    return _dest_dir(p, e) / ".phosphene-community" / (e["id"] + ".json")


def targets(p, cid: str) -> list:
    """Every file this entry puts on disk: weights, the sidecar the LoRA lists read, its
    verified marker, and a paused download's partial files (Remove takes them all)."""
    e = entry(cid)
    if e is None:
        raise ValueError("unknown model")
    d = _dest_dir(p, e)
    out = [d / f["path"] for f in e["files"]]
    if e["lane"] != "music":
        out.append((d / e["files"][0]["path"]).with_suffix(".json"))
    out.append(_marker(p, e))
    stage = _stage(p, e)
    if stage.is_dir():
        out += [x for x in stage.iterdir() if x.is_file() and not x.name.endswith(".lock")]
    return [x for x in out if x.exists()] or out[:1]


def _record(p, e):
    try:
        m = json.loads(_marker(p, e).read_text(encoding="utf-8"))
        return m if m.get("revision") == e["revision"] else None
    except (OSError, ValueError):
        return None


def installed(p, e) -> bool:
    """Installed = published by this shelf after verification (the marker records each
    published file's size and SHA-256, after the Hailuo H3 layout step) and every file still
    has that size. A same-name file that never passed the pinned checks is not installed."""
    m = _record(p, e)
    if not m:
        return False
    d = _dest_dir(p, e)
    for f in e["files"]:
        rec = (m.get("files") or {}).get(f["path"]) or {}
        x = d / f["path"]
        if not x.is_file() or x.stat().st_size != rec.get("size"):
            return False
    return True


def damaged(p, e) -> bool:
    """Repair's check: every published file still hashes to what the marker recorded."""
    from scripts import hf_source                                  # noqa: PLC0415
    m = _record(p, e)
    if not m:
        return False
    d = _dest_dir(p, e)
    return any(hf_source.file_digest(d / f["path"]) != ((m.get("files") or {}).get(f["path"]) or {}).get("sha256")
               for f in e["files"] if (d / f["path"]).is_file())


def _sidecar_data(p, e, layout) -> dict:
    base = {"h3": "MiniMax H3", "flux2": "FLUX.2 klein 4B"}.get(e["lane"], "LTXV 2.3")
    return {
        "name": e["name"], "description": e["what"], "trigger_words": [e["trigger"]] if e.get("trigger") else [],
        "recommended_strength": float(e.get("strength") or 1.0), "preview_url": None, "preview_type": None,
        "base_model": base, "source": "community", "hf_repo": e["repo"], "hf_revision": e["revision"],
        "hf_url": e["source"], "author": e["author"], "licence": e["licence"], "downloaded_at": p.iso_now(),
        "lora_layout": layout.get("layout"),
        "lora_converted_prefix": (layout.get("prefix") or None) if layout.get("converted") else None,
        "community": True,
    }


def _lock(path: Path):
    """An exclusive, non-blocking file lock shared by every Studio process on this Mac;
    None when another writer holds it."""
    import fcntl                                                   # noqa: PLC0415
    import os                                                      # noqa: PLC0415
    path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(path, os.O_CREAT | os.O_RDWR, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        os.close(fd)
        return None
    return fd


def _unlock(fd) -> None:
    import os                                                      # noqa: PLC0415
    if fd is not None:
        try:
            os.close(fd)
        except OSError:
            pass


def writer_busy(p, cid: str) -> bool:
    """True while some process (this Studio or another) is fetching this entry."""
    e = entry(cid)
    if e is None:
        return False
    fd = _lock(_stage(p, e) / ".writer.lock")
    if fd is None:
        return True
    _unlock(fd)
    return False


def status(cid: str) -> dict:
    with _lock_mem:
        j = _jobs.get(cid)
        return {k: v for k, v in (j or {}).items() if k != "stop"}


def start(p, cid: str, free: int | None, reserve: int, *, repair: bool = False) -> tuple[int, dict]:
    """Fetch one entry: stage, verify, (H3) prepare, then publish, write the sidecar and the
    verified marker last. One community download at a time, so two never spend the same
    free space; the space check counts the H3 rewrite's second copy."""
    from scripts import hf_source                                  # noqa: PLC0415
    import os                                                      # noqa: PLC0415
    import shutil                                                  # noqa: PLC0415
    e = entry(cid)
    if e is None:
        return 400, {"error_code": "selection"}
    if installed(p, e) and not repair:
        return 200, {"ok": True}
    total = sum(f["size"] for f in e["files"])
    need = total * (2 if e["lane"] == "h3" else 1) + reserve
    if free is not None and need > free:
        return 507, {"error_code": "disk"}
    with _lock_mem:
        if any(j.get("state") == "downloading" for j in _jobs.values()):
            return (202, {"ok": True}) if (_jobs.get(cid) or {}).get("state") == "downloading" else (409, {"error_code": "busy"})
        fd = _lock(_stage(p, e) / ".writer.lock")
        if fd is None:
            return 409, {"error_code": "busy"}
        stop = threading.Event()
        _jobs[cid] = dict(state="downloading", done=0, total=total, error="", stop=stop)

    def worker():
        done_before = 0
        stage = _stage(p, e)
        try:
            d = _dest_dir(p, e)
            d.mkdir(parents=True, exist_ok=True)
            if repair:
                for x in [d / f["path"] for f in e["files"]] + [_marker(p, e)]:
                    x.unlink(missing_ok=True)
            for f in e["files"]:
                staged = stage / f["path"]
                url = f"https://huggingface.co/{e['repo']}/resolve/{e['revision']}/{f['path']}"

                def prog(have, _size, base=done_before):
                    with _lock_mem:
                        _jobs[cid]["done"] = base + have
                # fetch_verified keeps the staged file only when size AND pinned SHA-256 match.
                if not (staged.is_file() and staged.stat().st_size == f["size"]
                        and hf_source.file_digest(staged) == f["sha256"]):
                    staged.unlink(missing_ok=True)
                    hf_source.fetch_verified(url, staged, f["size"], f["sha256"], log=p.push, progress=prog,
                                             stop_event=stop, part=stage / (f["path"] + ".phosphene-part"))
                done_before += f["size"]
            layout = {"layout": None, "converted": False, "prefix": ""}
            if e["lane"] == "h3":
                # The ComfyUI prefix is stripped on the staged copy; a refusal stops the install.
                layout = p._h3_lora_prepare(stage / e["files"][0]["path"]) or layout
            record = {"revision": e["revision"], "files": {}}
            for f in e["files"]:
                staged = stage / f["path"]
                record["files"][f["path"]] = {"size": staged.stat().st_size, "sha256": hf_source.file_digest(staged)}
            for f in e["files"]:
                os.replace(stage / f["path"], d / f["path"]) if os.stat(stage).st_dev == os.stat(d).st_dev \
                    else shutil.move(str(stage / f["path"]), str(d / f["path"]))
            if e["lane"] != "music":
                p.atomic_write_text((d / e["files"][0]["path"]).with_suffix(".json"),
                                    json.dumps(_sidecar_data(p, e, layout), indent=2))
            _marker(p, e).parent.mkdir(parents=True, exist_ok=True)
            p.atomic_write_text(_marker(p, e), json.dumps(record))
            p.push(f"[community] installed {e['name']} by {e['author']} ({e['licence']})")
            with _lock_mem:
                _jobs[cid].update(state="installed", done=done_before)
        except InterruptedError:
            with _lock_mem:
                _jobs[cid].update(state="paused")
        except Exception as exc:                                   # noqa: BLE001
            p.push(f"[community] {e['name']}: {str(exc)[:160]}")
            with _lock_mem:
                _jobs[cid].update(state="failed", error="download")
        finally:
            _unlock(fd)

    threading.Thread(target=worker, daemon=True, name="community-fetch").start()
    return 202, {"ok": True}


def pause(cid: str) -> tuple[int, dict]:
    with _lock_mem:
        j = _jobs.get(cid)
        if j and j.get("stop"):
            j["stop"].set()
    return 200, {"ok": True}


def busy(p=None) -> bool:
    with _lock_mem:
        if any(j.get("state") == "downloading" for j in _jobs.values()):
            return True
    return bool(p) and any(writer_busy(p, e["id"]) for e in entries())


def forget(cid: str) -> None:
    with _lock_mem:
        _jobs.pop(cid, None)


ACK = "community_ack.json"


def acknowledged(p) -> bool:
    """The one-time acknowledgement lives in its own file: queue saves never drop it."""
    return (Path(p.STATE_DIR) / ACK).is_file()


def acknowledge(p) -> None:
    p.atomic_write_text(Path(p.STATE_DIR) / ACK, json.dumps({"acknowledged": True, "at": p.iso_now()}))
