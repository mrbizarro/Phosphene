"""Explicit model choice, shared by Mac app and Pinokio. No downloads on GET.

The catalog resolves sizes, destinations and hardware fit from the running
Studio. A saved choice is consent only for its closed list of actions.

The same window also says WHERE the models go (the drives this Mac has, free
space, a recommendation) and shows the downloads it started: per model, bytes,
speed, time left, the drive it saves to, per-model Pause/Resume/Retry, one
plain Repair path, and it carries on after a restart (resume(boot=True) from
the panel's startup).

Moving the models is never done here. In the Mac app the page asks the app
(window.webkit "modelsDrive"), which runs the same checks and link switch as
Settings > Move to another drive (ModelStore.swift). Pinokio keeps every app's
models inside Pinokio's own folder, so there the drive is shown, not chosen.
"""
from __future__ import annotations

from collections import deque
import ctypes
import fcntl
import json
import os
from pathlib import Path
import shutil
import threading
import time

import model_fit

# ltx_q8 is a VERSION of Video with sound: the 8-bit pack (registry key q8_25)
# on top of the 4-bit one, offered from 48 GB (TIER_MIN_RAM_GB "standard").
IDS = ("ltx", "flux2", "h3", "pictures", "music", "voice", "ltx_q8")
Q8_KEY = "q8_25"
FILE = "model_choices.json"
PENDING = "model_choice_pending.json"
RESERVE = 15 * 10**9
# Room on top of the need before a drive is called roomy: models grow (a Q8
# pack, LoRAs) and renders land next to them.
HEADROOM = 30 * 10**9
LOCK = threading.RLock()
# Bound once: the statfs helper threads are not the download thread (tests
# replace threading.Thread to prove no download starts).
_HelperThread = threading.Thread
RUNNING = threading.Lock()
PAUSE = threading.Event()
_WAKE = threading.Event()
_ACTIVE_MODEL: str | None = None
_PAUSE_MODELS: set[str] = set()
# action -> deque[(monotonic seconds, bytes done)] for speed and time left.
SAMPLES: dict = {}
_MOUNTS = {"ts": -1e9, "rows": []}
_SPEED: dict = {}          # mount path -> last speed check result (this run only)
NETWORK_FS = ("smbfs", "afpfs", "nfs", "webdav", "cifs", "ftp")

# FLUX.2 [klein] 4B background downloader state (uses scripts/hf_source.py:
# verified SHA-256, HTTP Range resume, automatic China mirror fallback).
_FLUX2_LOCK = threading.Lock()
_FLUX2_STOP = threading.Event()
_FLUX2_STATE: dict = {"active": False, "state": "idle", "error": ""}


def read(p):
    try:
        d = json.loads((p.STATE_DIR / FILE).read_text())
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def save(p, value):
    p.STATE_DIR.mkdir(parents=True, exist_ok=True)
    p.atomic_write_text(p.STATE_DIR / FILE, json.dumps(value))


def _flux2_repo_id(p) -> str:
    return str(getattr(p, "KLEIN_4B_Q4_MODEL", "Runpod/FLUX.2-klein-4B-mflux-4bit"))


def _flux2_hub_root(p) -> Path:
    fn = getattr(p, "hf_hub_cache_dir", None)
    if callable(fn):
        try:
            return Path(fn()).expanduser()
        except Exception:                                          # noqa: BLE001
            pass
    explicit = os.environ.get("HF_HUB_CACHE") or os.environ.get("HUGGINGFACE_HUB_CACHE")
    if explicit:
        return Path(explicit).expanduser()
    home = os.environ.get("HF_HOME")
    if home:
        return Path(home).expanduser() / "hub"
    return Path.home() / ".cache" / "huggingface" / "hub"


def _flux2_left(p) -> int:
    try:
        from scripts import hf_source                              # noqa: PLC0415
        repo = _flux2_repo_id(p)
        if hf_source.catalog_repo(repo):
            return int(hf_source.hub_remaining_bytes(repo, _flux2_hub_root(p)))
    except Exception:                                              # noqa: BLE001
        pass
    return 4_621_000_000


def _flux2_installed(p) -> bool:
    """True only when FLUX.2 [klein] 4B has a complete, linked snapshot (refs/main
    + snapshots/<rev>/...), never for unverified partials or unlinked blobs."""
    try:
        from scripts import hf_source                              # noqa: PLC0415
        repo = _flux2_repo_id(p)
        if hf_source.catalog_repo(repo):
            return bool(hf_source.hub_installed(repo, _flux2_hub_root(p)))
    except Exception:                                              # noqa: BLE001
        pass
    return False


def _flux2_fit(p) -> tuple[bool, int]:
    """Ask the Studio's own image render check whether FLUX.2 [klein] 4B fits
    this Mac. Never enable or recommend Quick pictures when preflight rejects it."""
    need = 8.0
    fn_est = getattr(p, "_preflight_estimate_ram_gb", None)
    img_eng = getattr(p, "agent_image_engine", None)
    if callable(fn_est) and img_eng is not None and hasattr(img_eng, "ImageEngineConfig"):
        try:
            cfg = img_eng.ImageEngineConfig(
                kind="mflux", mflux_model=_flux2_repo_id(p),
                mflux_family="flux2", mflux_quantize=4,
            )
            need = float(fn_est(cfg))
        except Exception:                                          # noqa: BLE001
            need = float(getattr(p, "_PREFLIGHT_BASE_GB", {}).get(("flux2", 4), 8.0))
    else:
        need = float(getattr(p, "_PREFLIGHT_BASE_GB", {}).get(("flux2", 4), 8.0))
    try:
        fits_ok, mac_gb = p._image_engine_fit(need)
        return bool(fits_ok), int(mac_gb or 16)
    except Exception:                                              # noqa: BLE001
        return _ram_gb(p) >= need + 4.0, 16


def _h3_usable(p) -> bool:
    """True only when Hailuo H3 can actually render on this Mac: runner, venv,
    weights AND (on Macs needing the compact Q8 engine) the Q8 build finished."""
    try:
        if not p.h3_available():
            return False
    except Exception:                                              # noqa: BLE001
        return False
    verdict_fn = getattr(p, "h3_ram_verdict", None)
    if callable(verdict_fn):
        try:
            if (verdict_fn() or {}).get("needs_q8_dit"):
                return False
        except Exception:                                          # noqa: BLE001
            pass
    return True


def _action_usable(p, action: str) -> bool:
    """True only when `action` is actually installed and usable on this Mac —
    checked separately from remaining download bytes."""
    try:
        if action == "ltx":
            repos = p.video_set_repos()
            if not repos:
                return False
            if any(p.install_plan.remaining_bytes(p.ROOT, p._plan_repo(r), p._MIN_FILE_BYTES) != 0 for r in repos):
                return False
            missing_fn = getattr(p, "_deferred_missing", None)
            if callable(missing_fn) and any(missing_fn(r) for r in repos):
                return False
            return True
        if action == "flux2":
            return _flux2_installed(p)
        if action == "ltx_q8":
            repo = _q8_repo(p)
            return bool(repo) and not p._deferred_missing(repo)
        if action == "h3":
            return _h3_usable(p)
        if action == "pictures":
            return bool(_pictures_done(p))
        if action == "music":
            return not p.music_paths()["missing"]
        if action == "voice":
            return bool(p.speech_status().get("available"))
    except Exception:                                              # noqa: BLE001
        return False
    return False


def _flux2_start(p):
    return hub_start(p, _flux2_repo_id(p))


def _q8_repo(p):
    """The registry row of the 8-bit video pack, or None on a Studio without it."""
    try:
        return p._deferred_repo(Q8_KEY)
    except Exception:                                              # noqa: BLE001
        return None


def _video_repos(p, model: str) -> list:
    """The registry rows a video action writes: the 4-bit set, or the 8-bit pack."""
    if model == "ltx_q8":
        repo = _q8_repo(p)
        return [repo] if repo else []
    return p.video_set_repos()


def _q8_left(p) -> int:
    repo = _q8_repo(p)
    if not repo:
        return 0
    try:
        return int(p.install_plan.remaining_bytes(p.ROOT, p._plan_repo(repo), p._MIN_FILE_BYTES))
    except Exception:                                              # noqa: BLE001
        return int(float(repo.get("size_gb") or 0) * 1e9)


def _q8_fits(p) -> bool:
    floor = float((getattr(p, "TIER_MIN_RAM_GB", {}) or {}).get("standard", 48))
    return _ram_gb(p) + 0.5 >= floor


def _q8_start(p):
    """Queue the 8-bit pack on the Studio's own background fetcher, the same
    path request_video_models() uses for the 4-bit set (checks, licence, room)."""
    repo = _q8_repo(p)
    if not repo:
        return 400, {"error_code": "selection"}
    if not p._deferred_missing(repo):
        return 200, {"ok": True}
    for write in (False, True):
        if p.model_path_problem(repo, write=write):
            return 409, {"error_code": "drive"}
    if p.app_models_owns(repo):
        return 409, {"error_code": "busy"}
    if p.model_download_room([repo]):
        return 507, {"error_code": "disk"}
    p.install_plan.request_packs(p.STATE_DIR, [Q8_KEY])
    # An explicit press is a fresh try: forget this pack's spent retries, the way
    # request_video_models() clears them for the 4-bit set (else Retry is a no-op).
    try:
        with p.DEFERRED_LOCK:
            for key in ("failures", "retry_at"):
                bucket = p.DEFERRED.get(key)
                if hasattr(bucket, "pop"):
                    bucket.pop(Q8_KEY, None)
            p.DEFERRED["last_error"] = ""
    except Exception:                                              # noqa: BLE001
        pass
    p.DEFERRED_WAKE.set()
    threading.Thread(target=p.deferred_fetch_loop, args=(False,), daemon=True).start()
    return 202, {"ok": True}


def _q8_state(p):
    repo = _q8_repo(p)
    if repo and not p._deferred_missing(repo):
        return "done"
    try:
        if Q8_KEY in p.deferred_pending_keys():
            s = p.deferred_status()
            return "failed" if s.get("state") in ("failed", "waiting_disk", "waiting_path") else "running"
    except Exception:                                              # noqa: BLE001
        pass
    return "failed"


def hub_start(p, repo, *, pinned=False):
    """The chooser's existing verified Hub fetcher, also used by catalog rows."""
    from scripts import hf_source
    if not hf_source.catalog_repo(repo):
        return 400, {"error_code": "selection"}
    # Usable = complete snapshot AND refs/main pointing at it. A quit after the
    # last link but before refs/main was written left hub_complete() true while
    # nothing could load it, and this early return made every Resume a no-op.
    # Such a cache goes through seed_hub_cache, which re-checks the files and
    # writes the reference (no bytes fetched again).
    if hf_source.hub_installed(repo, _flux2_hub_root(p)):
        return 200, {"ok": True}
    with _FLUX2_LOCK:
        if _FLUX2_STATE.get("active"):
            return (202, {"ok": True}) if _FLUX2_STATE.get("repo") == repo else (409, {"error_code": "busy"})
        _FLUX2_STOP.clear()
        _FLUX2_STATE.update(active=True, state="downloading", error="", repo=repo)

    # download_step (29 Nov 2026): started / finished / failed / gave up for this lane too.
    # No 25/50/75: the Hub fetcher reports no running byte count to read.
    steps = getattr(p, "DL_STEPS", None)

    def _step(call, *args):
        if steps is not None:
            try:
                getattr(steps, call)(*args)
            except Exception:                                      # noqa: BLE001
                pass

    def worker():
        try:
            left = _flux2_left(p)
        except Exception:                                          # noqa: BLE001
            left = 0
        _step("start", "flux2", "flux2", left)
        try:
            from scripts import hf_source                          # noqa: PLC0415
            hub = _flux2_hub_root(p)
            ok = hf_source.seed_hub_cache(repo, hub, log=getattr(p, "push", None),
                                          stop_event=_FLUX2_STOP, pinned=pinned)
            with _FLUX2_LOCK:
                _FLUX2_STATE.update(active=False, state="done" if ok else "failed",
                                    error="" if ok else "download")
            _step("finish", "flux2", "ok" if ok else "failed")
        except InterruptedError:
            with _FLUX2_LOCK:
                _FLUX2_STATE.update(active=False, state="paused", error="")
            _step("finish", "flux2", "cancelled")
        except Exception as exc:                                   # noqa: BLE001
            with _FLUX2_LOCK:
                _FLUX2_STATE.update(active=False, state="paused" if _FLUX2_STOP.is_set() else "failed",
                                    error=str(exc)[:160])
            _step("finish", "flux2", "cancelled" if _FLUX2_STOP.is_set() else "failed")

    threading.Thread(target=worker, daemon=True, name="flux2-chooser-fetch").start()
    return 202, {"ok": True}


def _flux2_stop():
    _FLUX2_STOP.set()
    return True


def hub_forget(repo):
    """Removal must not leave the last worker's paused badge on an empty cache."""
    with _FLUX2_LOCK:
        if not _FLUX2_STATE.get("active") and _FLUX2_STATE.get("repo") == repo:
            _FLUX2_STATE.update(state="idle", repo=None, error="")


def _flux2_status():
    with _FLUX2_LOCK:
        return dict(_FLUX2_STATE)


def any_model_installed(p) -> bool:
    """True when this Mac already has at least one complete model pack on disk.
    Prevents existing installs and updates from ever being re-prompted."""
    try:
        repos = p.video_set_repos()
        if repos and all(p.install_plan.remaining_bytes(p.ROOT, p._plan_repo(r), p._MIN_FILE_BYTES) == 0 for r in repos):
            return True
    except Exception:                                              # noqa: BLE001
        pass
    if callable(getattr(p, "hf_hub_cache_dir", None)) or os.environ.get("HF_HUB_CACHE"):
        try:
            if _flux2_installed(p):
                return True
        except Exception:                                          # noqa: BLE001
            pass
    try:
        if _h3_usable(p):
            return True
    except Exception:                                              # noqa: BLE001
        pass
    try:
        if not p.music_paths()["missing"]:
            return True
    except Exception:                                              # noqa: BLE001
        pass
    try:
        if p.speech_status().get("available"):
            return True
    except Exception:                                              # noqa: BLE001
        pass
    try:
        if _pictures_done(p):
            return True
    except Exception:                                              # noqa: BLE001
        pass
    return False


def user_removed(p, key: str) -> bool:
    """True when the person removed this model in Manage models and has not
    asked for it again. Nothing automatic may download it meanwhile."""
    try:
        return key in (read(p).get("removed") or [])
    except Exception:                                              # noqa: BLE001
        return False


def asked_again(p, *keys) -> None:
    """The person asked for a model again: it is no longer 'removed'.
    Never in the way of the download it is called from."""
    try:
        with LOCK:
            state = read(p)
            kept = [x for x in (state.get("removed") or []) if x not in keys]
            if kept != (state.get("removed") or []):
                state["removed"] = kept
                save(p, state)
    except Exception:                                              # noqa: BLE001
        pass


def due(p):
    # Only a new installer opts in. Upgrades, reset and existing libraries
    # with any model already on disk do not get prompted again.
    if not (p.STATE_DIR / PENDING).is_file() or read(p).get("decided"):
        return False
    if any_model_installed(p):
        return False
    # Imports can contain a model outside the starter cards (FLUX 3, an
    # older LTX pack, a trained voice). Never cover an existing library with
    # onboarding just because that model is not one of our six defaults.
    roots = [getattr(p, name, None) for name in
             ("MODELS_DIR", "H3_MODELS", "MUSIC_MODELS", "SPEECH_MODELS")]
    roots.append(_flux2_hub_root(p))
    for root in roots:
        if root and Path(root).is_dir():
            try:
                if any(f.stat().st_size > 0 for f in Path(root).rglob("*.safetensors") if f.is_file()):
                    return False
            except OSError:
                pass
    return True


def validate(ids):
    if not isinstance(ids, list) or any(not isinstance(i, str) or i not in IDS for i in ids):
        raise ValueError("selection")
    # Preserve the caller's order (deduplicated) so smaller models like FLUX.2
    # can finish first and let the user start creating while larger models finish.
    return list(dict.fromkeys(ids))


def _is_mac_app(p):
    dist = getattr(p, "_dist", None)
    try:
        return bool(dist and dist.is_mac_app())
    except Exception:                                              # noqa: BLE001
        return False


def volume(path):
    path = Path(path).expanduser().resolve()
    if path.parts[:2] == ("/", "Volumes") and len(path.parts) > 2 and not Path(*path.parts[:3]).exists():
        raise OSError("models drive is disconnected")
    parent = path
    while not parent.exists() and parent != parent.parent:
        parent = parent.parent
    device = parent.stat().st_dev
    mount = parent
    while mount.parent != mount and mount.parent.stat().st_dev == device:
        mount = mount.parent
    internal_devices = {Path("/").stat().st_dev}
    data_volume = Path("/System/Volumes/Data")
    if data_volume.exists():
        internal_devices.add(data_volume.stat().st_dev)
    # Empty name means the startup disk; the UI translates "this Mac".
    name = "" if device in internal_devices else mount.name
    return str(device), name, shutil.disk_usage(parent).free


# ---------------------------------------------------------------- drives

class _StatFS(ctypes.Structure):
    # struct statfs, 64-bit inode layout (the only one on Apple Silicon).
    _fields_ = [("f_bsize", ctypes.c_uint32), ("f_iosize", ctypes.c_int32),
                ("f_blocks", ctypes.c_uint64), ("f_bfree", ctypes.c_uint64), ("f_bavail", ctypes.c_uint64),
                ("f_files", ctypes.c_uint64), ("f_ffree", ctypes.c_uint64), ("f_fsid", ctypes.c_int32 * 2),
                ("f_owner", ctypes.c_uint32), ("f_type", ctypes.c_uint32), ("f_flags", ctypes.c_uint32),
                ("f_fssubtype", ctypes.c_uint32), ("f_fstypename", ctypes.c_char * 16),
                ("f_mntonname", ctypes.c_char * 1024), ("f_mntfromname", ctypes.c_char * 1024),
                ("f_flags_ext", ctypes.c_uint32), ("f_reserved", ctypes.c_uint32 * 7)]


MNT_RDONLY, MNT_LOCAL, MNT_DONTBROWSE, MNT_NOWAIT = 0x1, 0x1000, 0x100000, 2


def _mounts():
    """Every mounted volume as (mount point, filesystem, flags, free, total),
    from getfsstat(MNT_NOWAIT): the kernel's last figures, without asking the
    drives. A drive that stopped answering (a sleeping USB disk, a hung SSD)
    would block statfs/df in the kernel, and the chooser must not freeze with
    it. Cached 3 s: the page polls while it is open."""
    now = time.monotonic()
    if now - _MOUNTS["ts"] < 3.0:
        return _MOUNTS["rows"]
    rows = []
    try:
        libc = ctypes.CDLL(None, use_errno=True)
        n = libc.getfsstat(None, 0, MNT_NOWAIT)
        buf = (_StatFS * max(n + 4, 1))()
        n = libc.getfsstat(buf, ctypes.sizeof(buf), MNT_NOWAIT)
        for st in buf[:max(n, 0)]:
            rows.append((st.f_mntonname.decode("utf-8", "replace"), st.f_fstypename.decode("ascii", "replace"),
                         st.f_flags, st.f_bavail * st.f_bsize, st.f_blocks * st.f_bsize))
    except (OSError, AttributeError, ValueError):
        rows = []
    _MOUNTS.update(ts=now, rows=rows)
    return rows


def _drive_facts(where, fs, flags, free, total):
    problem = None
    if fs in NETWORK_FS or not flags & MNT_LOCAL:
        problem = "network"
    elif flags & MNT_RDONLY:
        problem = "readonly"
    elif fs == "msdos":
        problem = "fat32"
    return dict(path=where, name=Path(where).name, fs=fs, free=free, total=total,
                problem=problem, note="exfat" if fs == "exfat" and not problem else None)


def _timed(fn, timeout=1.5):
    """fn() on a helper thread; TimeoutError when it does not answer in time
    (the models' folder on a drive that stopped answering)."""
    box = {}

    def go():
        try:
            box["v"] = fn()
        except BaseException as exc:                               # noqa: BLE001
            box["e"] = exc
    t = _HelperThread(target=go, daemon=True, name="model-choices-statfs")
    t.start()
    t.join(timeout)
    if t.is_alive():
        raise TimeoutError("drive did not answer")
    if "e" in box:
        raise box["e"]
    return box["v"]


def drives(p, need):
    """The drives the models could live on: this Mac first, then every external
    volume (USB/Thunderbolt SSDs, card readers, disk images), with free space
    and what stops or slows each. `need` is the models' share of the choice
    plus the 15 GB working reserve."""
    try:
        cur_dev = _timed(lambda: volume(p.MODELS_DIR)[0], 3)
        cur_ok = True
    except (OSError, TimeoutError):
        cur_dev, cur_ok = None, False
    rows = _mounts()
    data = next((r for r in rows if r[0] == "/System/Volumes/Data"), None) or next((r for r in rows if r[0] == "/"), None)
    out = []
    if data:
        mac = dict(id="", path="", name="", fs=data[1], free=data[3], total=data[4], problem=None, note=None,
                   internal=True, current=False)
        try:
            mac["current"] = cur_dev in (str(os.stat("/").st_dev), str(os.stat("/System/Volumes/Data").st_dev))
        except OSError:
            pass
        out.append(mac)
    for where, fs, flags, free, total in rows:
        if not where.startswith("/Volumes/") or flags & MNT_DONTBROWSE or where.count("/") != 2:
            continue
        facts = _drive_facts(where, fs, flags, free, total)
        # The models' own drive is matched by path, never by asking the drive.
        try:
            facts["current"] = cur_ok and Path(str(p.MODELS_DIR)).resolve().is_relative_to(where)
        except (OSError, ValueError):
            facts["current"] = False
        facts.update(id=where, internal=False)
        out.append(facts)
    for d in out:
        d["fits"] = d["free"] is not None and d["free"] >= need
        d["roomy"] = d["fits"] and d["free"] >= need + HEADROOM
        if d["path"] in _SPEED:
            d["speed"] = _SPEED[d["path"]]
    if not cur_ok:
        # The models' drive is unplugged: say so instead of offering a move.
        gone = Path(str(p.MODELS_DIR)).resolve().parts
        out.insert(0, dict(id="missing", name=gone[2] if len(gone) > 2 and gone[1] == "Volumes" else "",
                           free=None, total=None, problem="missing", current=True, fits=False, roomy=False,
                           internal=False, fs="", path="", note=None))
    return out


def recommend(drives_list, need, host):
    """Where the models should go, in one sentence's worth of data.
      roomy  - the current place has room with headroom: keep it (fastest, always there)
      move   - this Mac is short, an external drive has room: put them there
      tight  - nowhere roomy, but the current place fits
      none   - nothing fits"""
    cur = next((d for d in drives_list if d.get("current")), None)
    if cur and cur.get("problem") == "missing":
        return dict(kind="missing", id=None)
    if cur and cur["roomy"]:
        return dict(kind="roomy", id=cur["id"])
    if host == "mac":
        ok = [d for d in drives_list if not d.get("current") and not d.get("problem") and d["roomy"]]
        # A Mac-formatted drive first (links, permissions, speed), then the most room.
        ok.sort(key=lambda d: (d.get("fs") not in ("apfs", "hfs"), -d["free"]))
        if ok:
            return dict(kind="move", id=ok[0]["id"])
    if cur and cur["fits"]:
        return dict(kind="tight", id=cur["id"])
    return dict(kind="none", id=None)


def speed_check(path, size=128 * 2**20, budget=8.0):
    """Write then read `size` bytes on the drive at `path`, past the page cache
    (F_NOCACHE), and report MB/s. Stops early on a slow drive (`budget` seconds
    per direction). The file is removed afterwards."""
    root = Path(path)
    if not str(root).startswith("/Volumes/") or not root.is_dir():
        raise ValueError("drive")
    test = root / f".phosphene-speed-check-{os.getpid()}"
    chunk = os.urandom(8 * 2**20)
    written = 0
    fd = os.open(test, os.O_CREAT | os.O_WRONLY | os.O_TRUNC, 0o600)
    try:
        fcntl.fcntl(fd, getattr(fcntl, "F_NOCACHE", 48), 1)
        t0 = time.monotonic()
        while written < size and time.monotonic() - t0 < budget:
            written += os.write(fd, chunk)
        os.fsync(fd)
        write_s = max(time.monotonic() - t0, 1e-3)
    finally:
        os.close(fd)
    read_bytes = 0
    fd = os.open(test, os.O_RDONLY)
    try:
        fcntl.fcntl(fd, getattr(fcntl, "F_NOCACHE", 48), 1)
        t0 = time.monotonic()
        while time.monotonic() - t0 < budget:
            b = os.read(fd, len(chunk))
            if not b:
                break
            read_bytes += len(b)
        read_s = max(time.monotonic() - t0, 1e-3)
    finally:
        os.close(fd)
        try:
            test.unlink()
        except OSError:
            pass
    result = dict(read=round(read_bytes / read_s / 1e6), write=round(written / write_s / 1e6))
    # Model loading is reads: under 200 MB/s (a USB hard drive, an old stick)
    # every render start waits noticeably longer.
    result["grade"] = "fast" if result["read"] >= 800 else "good" if result["read"] >= 200 else "slow"
    _SPEED[str(root)] = result
    return result


# ---------------------------------------------------------------- catalog

def _ram_gb(p) -> float:
    try:
        val = float(getattr(p, "SYSTEM_RAM_GB", 0) or 0)
        return val if val > 0 else 16.0
    except (TypeError, ValueError):
        return 16.0


def _best_free_bytes(drive_list, host):
    """Free space available on the best usable drive (external SSD on Mac app
    if attached and larger, else the current drive)."""
    if not drive_list:
        return None
    cur = next((d for d in drive_list if d.get("current") and not d.get("problem")), None)
    best = cur["free"] if cur and cur.get("free") is not None else None
    if host == "mac":
        for d in drive_list:
            if not d.get("problem") and d.get("free") is not None:
                best = d["free"] if best is None else max(best, d["free"])
    return best


# The one starter the chooser preselects: the smallest download that makes
# something on this Mac. More is one click away; nothing large is the default.
STARTER_ORDER = ("flux2", "voice", "music", "ltx", "h3", "pictures")


def recommend_cards(cards, parts, ram_gb: float, free_bytes: int | None) -> list[str]:
    """Preselect ONE small starter that this Mac can run and has room for
    (owner, 25 Nov 2026: never a large download by default). Empty when
    nothing fits; the person can still pick any card that fits."""
    by_id = {c["id"]: c for c in cards}
    runtime = int(parts.get("runtime", {}).get("disk", 0))
    usable = [by_id[x] for x in STARTER_ORDER
              if x in by_id and by_id[x].get("enabled", True) and not by_id[x].get("installed")]
    for card in usable:
        need = RESERVE + runtime + sum(int(parts[x]["disk"]) for x in card["parts"])
        if free_bytes is None or need <= free_bytes:
            return [card["id"]]
    # Short on space everywhere: still preselect the smallest, so the space
    # line says how much is missing instead of the window opening blank.
    usable.sort(key=lambda c: sum(int(parts[x]["disk"]) for x in c["parts"]))
    return [usable[0]["id"]] if usable else []


TIGHT_BELOW_GB = {"ltx": 24, "h3": 24, "pictures": 24}


def card_fit(card, parts, ram_gb: float, free_bytes: int | None) -> dict:
    """One plain verdict per card from this Mac's real memory and free space:
    ok | tight | too_big, and whether memory or disk decides it."""
    need_ram = float(card.get("min_ram_gb") or 0)
    runtime = int(parts.get("runtime", {}).get("disk", 0))
    need_disk = RESERVE + runtime + sum(int(parts[x]["disk"]) for x in card["parts"])
    out = dict(fit="ok", why="", need_disk=need_disk)
    if not card.get("fits"):
        return dict(out, fit="too_big", why="memory")
    if card.get("installed"):
        return out
    if free_bytes is not None and need_disk > free_bytes:
        return dict(out, fit="too_big", why="disk", short=need_disk - free_bytes)
    # The big video and picture models run on the smallest supported Mac with
    # little left for other apps; the small ones (quick pictures, voice,
    # music) have room there and are not called tight.
    if card.get("id") in TIGHT_BELOW_GB and ram_gb < TIGHT_BELOW_GB[card["id"]] - 0.5:
        return dict(out, fit="tight", why="memory")
    if free_bytes is not None and need_disk + 10 * 10**9 > free_bytes:
        return dict(out, fit="tight", why="disk")
    return out


def catalog(p, free_bytes: int | None = None):
    ram = _ram_gb(p)
    repos = p.video_set_repos()
    ltx_left = sum(p.install_plan.remaining_bytes(p.ROOT, p._plan_repo(r), p._MIN_FILE_BYTES) for r in repos)
    flux2_left = _flux2_left(p)
    h3 = p.h3_app_install_plan(force=True)
    voice = p.speech_status()
    picture = p.h3image_paths()
    # A fresh install gets the pinned streamed runner. An existing older
    # runner retains its own measured requirement until it is updated.
    picture_need = p.H3IMAGE_PEAK_GB
    if callable(getattr(p, "h3image_need_gb", None)):
        picture_need = p.h3image_need_gb("standard")
        if p.h3image_lowmem_supported() or (not p._h3_engine_present() and p.h3_app_install_supported()):
            picture_need = p.H3IMAGE_LOWMEM_PEAK_GB["standard"]
    fits_picture, pic_mac_gb = p._image_engine_fit(picture_need)
    # LTX's normal/Quick cells require at least 16 GB (15.5 GiB reported).
    ltx_tier_ok = any(t.get("available", True) and t.get("pipeline") != "hq" for t in p.LTX_TIERS.values())
    ltx_fits = ltx_tier_ok and ram >= 15.5
    allocations = [dict(bytes=p.install_plan.remaining_bytes(p.ROOT, p._plan_repo(r), p._MIN_FILE_BYTES),
                        disk=p.install_plan.remaining_bytes(p.ROOT, p._plan_repo(r), p._MIN_FILE_BYTES)
                             + p.install_plan.peak_overhead(r), path=p.repo_dir(r)) for r in repos]
    music_left = _music_left(p)
    # The size manifest (install_components.json, smaller-installs branch):
    # when the Studio has h3image_install_plan, pictures no longer need the
    # H3 video install, only the shared text encoder, and every size is the
    # manifest's with what is on disk subtracted. Without it, today's graph.
    split = _picture_plan(p)
    parts = {
        "ltx": dict(bytes=ltx_left, disk=sum(a["disk"] for a in allocations), path=p.MODELS_DIR, allocations=allocations),
        "flux2": dict(bytes=flux2_left, disk=flux2_left + (1 * 10**9 if flux2_left else 0), path=_flux2_hub_root(p)),
        "h3": dict(bytes=int(h3.get("remaining_bytes", 0)), disk=int(h3.get("need_bytes", 0)), path=p.H3_MODELS),
        "pictures": dict(bytes=0 if picture["files_ok"] else int(p.H3IMAGE_DOWNLOAD_GB * 1e9),
                         disk=0 if picture["files_ok"] else int(p.H3IMAGE_DISK_NEED_GB * 1e9), path=picture["dir"]),
        # Sizes come from the packs' own manifests (music_fetch.PACK_BYTES), not
        # numbers typed here, so a smaller or split pack shows its real size.
        "music": dict(bytes=music_left, disk=music_left + (2 * 10**9 if music_left else 0), path=p.MUSIC_MODELS),
        "voice": dict(bytes=0 if voice["available"] else int(voice["install_gb"] * 1e9),
                      disk=0 if voice["available"] else int((voice["install_gb"] + 2) * 1e9), path=p.SPEECH_MODELS),
    }
    q8_left = _q8_left(p)
    q8_repo = _q8_repo(p)
    parts["ltx_q8"] = dict(bytes=q8_left, disk=q8_left + (int(p.install_plan.peak_overhead(q8_repo)) if q8_left and q8_repo else 0),
                           path=p.repo_dir(q8_repo) if q8_repo else p.MODELS_DIR)
    # Runtime packages live on the app drive, even with external model storage.
    parts["runtime"] = dict(bytes=0, disk=3 * 10**9, path=p.ROOT)
    enabled_h3 = p.h3_app_install_supported() and not h3.get("error")
    fits_flux2, flux2_mac_gb = _flux2_fit(p)
    fits = {
        "ltx": ltx_fits,
        "flux2": fits_flux2,
        "h3": p.h3_app_install_ram_ok(),
        "pictures": fits_picture and p.h3_app_install_ram_ok(),
        "music": p.music_capable(),
        "voice": p.speech_capable(),
        "ltx_q8": ltx_fits and _q8_fits(p),
    }
    min_ram = {
        "ltx": 16,
        "flux2": int(flux2_mac_gb or 16),
        "h3": 16,
        "pictures": int(pic_mac_gb or 36),
        "music": int(getattr(p, "MUSIC_MIN_RAM_GB", 16)),
        "voice": int(getattr(p, "SPEECH_MIN_RAM_GB", 16)),
        "ltx_q8": int((getattr(p, "TIER_MIN_RAM_GB", {}) or {}).get("standard", 48)),
    }
    enabled_of = {"h3": enabled_h3, "pictures": enabled_h3, "ltx_q8": q8_repo is not None}
    # The 8-bit pack is loaded beside the 4-bit one's shared parts: choosing it
    # alone fetches Video with sound first, like Pictures fetches the shared encoder.
    graph = {"pictures": ["h3", "pictures"], "ltx_q8": ["ltx", "ltx_q8"]}
    if split is not None:
        text = int(split.get("text_bytes") or 0)
        parts["h3_text"] = dict(bytes=text, disk=text + (3 * 10**9 if text else 0), path=p.H3_MODELS)
        parts["h3"] = dict(bytes=max(0, parts["h3"]["bytes"] - text), disk=max(0, parts["h3"]["disk"] - text),
                           path=p.H3_MODELS)
        parts["pictures"] = dict(bytes=int(split.get("pack_bytes") or 0),
                                 disk=max(0, int(split.get("need_bytes") or 0) - text), path=picture["dir"])
        graph = {"h3": ["h3_text", "h3"], "pictures": ["h3_text", "pictures"], "ltx_q8": ["ltx", "ltx_q8"]}
        fits["pictures"] = fits_picture
        try:
            enabled_of["pictures"] = bool(p.h3image_status().get("install_available", enabled_h3))
        except Exception:                                          # noqa: BLE001
            pass
    kept = _kept_bytes(p) if split is not None else {}
    cards = []
    for key in IDS:
        dependencies = graph.get(key, [key])
        enabled = fits[key] and enabled_of.get(key, True)
        # Check actual usability separately from bytes remaining so an unfinished
        # H3 compact build or unverified flux2 partial never counts as installed.
        installed = _action_usable(p, key)
        card = dict(id=key, parts=dependencies, fits=fits[key], enabled=enabled,
                    recommended=False, installed=installed,
                    min_ram_gb=min_ram[key], tight=False,
                    bytes=sum(parts[x]["bytes"] for x in dependencies),
                    own_bytes=int(parts[key]["bytes"]))
        # What stays on disk once setup is done, when it is well under the
        # download: H3 video builds its compact engine and frees the 41 GB
        # source; the picture pack is converted shard by shard (manifest).
        if not installed and kept.get(key):
            card["kept_bytes"] = kept[key]
        cards.append(card)
    rec_ids = recommend_cards(cards, parts, ram, free_bytes)
    for card in cards:
        card["recommended"] = card["id"] in rec_ids
        verdict = card_fit(card, parts, ram, free_bytes)
        card.update(fit=verdict["fit"], fit_why=verdict["why"], need_disk=verdict["need_disk"],
                    tight=verdict["fit"] == "tight")
        if verdict.get("short"):
            card["short_bytes"] = verdict["short"]
    return cards, parts


def _kept_bytes(p):
    """{"h3": bytes, "pictures": bytes} kept on disk after install, from
    p.h3_install_sizes() (install_components.json minus what is here)."""
    fn = getattr(p, "h3_install_sizes", None)
    if not callable(fn):
        return {}
    try:
        sizes = fn()
    except Exception:                                              # noqa: BLE001
        return {}
    out = {}
    for card, key in (("h3", "video"), ("pictures", "pictures")):
        row = sizes.get(key) or {}
        if row.get("kept_bytes") and row.get("download_bytes") and row["kept_bytes"] < row["download_bytes"]:
            out[card] = int(row["kept_bytes"])
    return out


def _pictures_done(p):
    """The picture pack AND (picture-only installs) the shared text encoder.
    files_ok alone is true for a pack whose text encoder is missing, and then
    the queue would skip the very step that fetches it."""
    if not p.h3image_paths()["files_ok"]:
        return False
    if _picture_plan(p) is None:
        return True
    try:
        return not p.h3_text_paths()["missing"]
    except Exception:                                              # noqa: BLE001
        return True


def _picture_plan(p):
    """p.h3image_install_plan() when this Studio has the picture-only install
    (sizes from install_components.json), else None."""
    fn = getattr(p, "h3image_install_plan", None)
    if not callable(fn):
        return None
    try:
        plan = fn()
        return plan if isinstance(plan, dict) and "pack_bytes" in plan else None
    except Exception:                                              # noqa: BLE001
        return None


def _music_left(p):
    if not p.music_paths()["missing"]:
        return 0
    try:
        import install_components                                  # noqa: PLC0415
        PACK_BYTES = install_components.totals("music")["download_bytes"]
    except Exception:                                              # noqa: BLE001
        try:
            from scripts.pinokio.music_fetch import PACK_BYTES
        except Exception:                                          # noqa: BLE001
            PACK_BYTES = 11 * 10**9
    try:
        have = p._music_install_bytes()
    except Exception:                                              # noqa: BLE001
        have = 0
    return max(0, int(PACK_BYTES) - int(have))


def remaining(p, action):
    """Bytes still to download for one queued action, from the same sources
    the catalog uses. None when it cannot be told (then nothing is skipped)."""
    try:
        if action == "ltx":
            return sum(p.install_plan.remaining_bytes(p.ROOT, p._plan_repo(r), p._MIN_FILE_BYTES)
                       for r in p.video_set_repos())
        if action == "flux2":
            return _flux2_left(p)
        if action == "ltx_q8":
            return _q8_left(p)
        if action == "h3":
            if _h3_usable(p):
                return 0
            return int(p.h3_app_install_plan().get("remaining_bytes", 0))
        if action == "pictures":
            if _pictures_done(p):
                return 0
            split = _picture_plan(p)
            # Picture-only installs fetch the shared text encoder first.
            text = int(split.get("text_bytes") or 0) if split else 0
            if text:
                return text + int(split.get("pack_bytes") or 0)
            total = int(split["pack_bytes"]) if split else int(p.H3IMAGE_DOWNLOAD_GB * 1e9)
            st = p._h3image_dl_state
            # The fetcher converts and deletes each shard, so the folder size
            # does not grow steadily: count finished shards instead.
            if st.get("shards"):
                return int(total * (1 - min(int(st.get("shard") or 0), int(st["shards"])) / int(st["shards"])))
            return total
        if action == "music":
            return _music_left(p)
        if action == "voice":
            v = p.speech_status()
            if v["available"]:
                return 0
            return max(0, int(v["install_gb"] * 1e9) - int(p._speech_install_bytes()))
    except Exception:                                              # noqa: BLE001
        return None
    return None


def _queued_left(p, actions, action):
    """remaining() as the download view counts it. With H3 video queued before
    Pictures, H3 video fetches the shared text encoder, so the encoder is not
    counted again under Pictures (otherwise video + pictures reads 172 GB in
    the download view while the button said 144 GB)."""
    left = remaining(p, action)
    if left is None or action != "pictures" or "h3" not in actions[:actions.index(action)]:
        return left
    split = _picture_plan(p)
    text = int(split.get("text_bytes") or 0) if split else 0
    return max(0, left - text)


def _speed(action, done):
    now = time.monotonic()
    q = SAMPLES.setdefault(action, deque(maxlen=40))
    if not q or done != q[-1][1] or now - q[-1][0] > 5:
        q.append((now, done))
    while len(q) > 2 and now - q[0][0] > 30:
        q.popleft()
    if len(q) < 2 or q[-1][0] - q[0][0] < 2:
        return None
    rate = (q[-1][1] - q[0][1]) / (q[-1][0] - q[0][0])
    return rate if rate > 0 else None


def progress_items(p, state, parts):
    """Per queued action: state, bytes done of total, speed, seconds left, drive."""
    actions = state.get("actions") or []
    if not actions:
        return []
    totals = state.get("totals") or {}
    item_states = state.get("item_states") or {}
    current = state.get("current")
    st = state.get("state")
    cur_i = actions.index(current) if current in actions else (len(actions) if st == "done" else 0)
    items = []
    for i, action in enumerate(actions):
        left = _queued_left(p, actions, action)
        total = int(totals.get(action) or 0)
        if left is not None:
            total = max(total, left)
        done = max(0, total - left) if left is not None else 0
        explicit = item_states.get(action)
        usable = _action_usable(p, action)
        if usable or explicit == "done":
            status = "done"
        elif action == current and st == "downloading" and RUNNING.locked() and explicit != "paused":
            status = "downloading"
        elif explicit in ("paused", "failed"):
            status = explicit
        elif i < cur_i and not explicit:
            status = "done"
        elif i == cur_i and st == "paused":
            status = "paused"
        elif i == cur_i and st == "failed":
            status = "failed"
        else:
            status = "waiting"
        speed = _speed(action, done) if status == "downloading" else None
        try:
            drive = volume(parts.get(action, {}).get("path") or p.MODELS_DIR)[1]
        except Exception:                                          # noqa: BLE001
            drive = None
        items.append(dict(id=action, state=status, done=done if status != "done" else total,
                          total=total, speed=int(speed) if speed else None,
                          eta=int((total - done) / speed) if speed and status == "downloading" else None,
                          drive=drive))
    return items


def quote(p, ids):
    ids = validate(ids)
    host = "mac" if _is_mac_app(p) else "pinokio"
    try:
        probe_drives = drives(p, RESERVE)
    except Exception:                                              # noqa: BLE001
        probe_drives = []
    free_for_rec = _best_free_bytes(probe_drives, host)
    cards, parts = catalog(p, free_bytes=free_for_rec)
    by_id = {c["id"]: c for c in cards}
    actions = list(dict.fromkeys(x for cid in ids if cid in by_id for x in by_id[cid]["parts"]))
    volumes = {}
    # Show the models destination even with nothing selected.
    names = list(actions)
    if not names:
        parts["destination"] = dict(bytes=0, disk=0, path=p.MODELS_DIR)
        names = ["destination"]
    if any(parts[x]["bytes"] for x in actions):
        names += ["runtime"]
    allocations = [a for key in names for a in parts[key].get("allocations", [parts[key]])]
    for part in allocations:
        try:
            device, drive, free = _timed(lambda: volume(part["path"]), 3)
        except (OSError, TimeoutError):
            device, drive, free = str(part["path"]), str(part["path"]), None
        v = volumes.setdefault(device, dict(drive=drive, paths=[], free=free, need=RESERVE))
        v["paths"].append(str(Path(part["path"]).resolve()))
        v["need"] += part["disk"]
    disks = list(volumes.values())
    enough = not actions or all(v["free"] is not None and v["free"] >= v["need"] for v in disks)
    models_need = RESERVE + sum(parts[x]["disk"] for x in actions)
    # The current drive's advice must include runtime space when it shares
    # the model volume, just like the authoritative submit check above.
    try:
        model_device = volume(p.MODELS_DIR)[0]
        if model_device in volumes:
            models_need = max(models_need, volumes[model_device]["need"])
    except OSError:
        pass
    try:
        drive_list = drives(p, models_need)
    except Exception:                                              # noqa: BLE001
        drive_list = []
    state = read(p)
    # The space bar: each download once; the shared text encoder (sizing only,
    # fetched by whichever of h3/pictures runs first) joins the first of them.
    bar = {}
    for x in actions:
        key = next((y for y in actions if y in ("h3", "pictures")), x) if x == "h3_text" else x
        bar[key] = bar.get(key, 0) + int(parts[x]["bytes"])
    visible_actions = [x for x in actions if x != "h3_text"]
    # When both Hailuo H3 video and H3 pictures are chosen, run H3 video first
    # so the shared text encoder is fetched once under H3 and reused by Pictures.
    if "h3" in visible_actions and "pictures" in visible_actions:
        hi, pi = visible_actions.index("h3"), visible_actions.index("pictures")
        if hi > pi:
            visible_actions.pop(hi)
            visible_actions.insert(pi, "h3")
    fit = fit_view(p, cards, parts, free_for_rec, probe_drives)
    rec_ids = fit["recommended_ids"]
    return dict(cards=cards, selected=ids, actions=visible_actions, bar_bytes=bar,
                total_bytes=sum(parts[x]["bytes"] for x in actions),
                disks=disks, enough=enough, due=due(p), progress=state,
                running=RUNNING.locked(), tier=p.SYSTEM_CAPS["label"],
                ram_gb=round(_ram_gb(p)), recommended_ids=rec_ids,
                machine=fit["machine"], recommendation=fit["recommendation"], presets=fit["presets"],
                fit_version=fit["version"], makes=fit.get("makes", []),
                # What each download takes on the disk, so the screen can say which picks
                # still fit together as the person ticks (the server checks again on submit).
                part_disk={k: int(v.get("disk", 0)) for k, v in parts.items() if k != "destination"},
                reserve=RESERVE, runtime_shared=_runtime_shared(p),
                host=host, models_need=models_need, drives=drive_list,
                recommend=recommend(drive_list, models_need, host) if drive_list else dict(kind="none", id=None),
                items=progress_items(p, state, parts) if state.get("actions") else [])


SHOWN_FILE = "model_choices_shown.json"


def h3_offer(plan) -> dict:
    """How the chooser presented Hailuo H3 on this Mac, in closed values:
    offered (a card the person could tick now), fit (ok | tight | too_big),
    why (memory | disk | ""), recommended (pre-ticked), installed."""
    card = next((c for c in (plan or {}).get("cards") or [] if c.get("id") == "h3"), None)
    if card is None:
        return {"h3_offered": False, "h3_fit": "absent", "h3_why": "", "h3_recommended": False,
                "h3_installed": False}
    fit = str(card.get("fit") or "ok")
    return {"h3_offered": bool(card.get("enabled")) and fit != "too_big" and not card.get("installed"),
            "h3_fit": fit if fit in ("ok", "tight", "too_big") else "ok",
            "h3_why": str(card.get("fit_why") or "") if card.get("fit_why") in ("memory", "disk") else "",
            "h3_recommended": "h3" in ((plan or {}).get("recommended_ids") or []),
            "h3_installed": bool(card.get("installed"))}


def shown_event(p, plan) -> bool:
    """`model_choices_shown` (29 Nov 2026): the first-run chooser opened, and how it
    offered Hailuo H3. Once per install for each distinct offer (a Mac that frees disk
    later and sees H3 become offerable sends a second one), never per tick. Returns
    True when an event was handed to analytics."""
    offer = h3_offer(plan)
    sig = json.dumps(offer, sort_keys=True)
    path = Path(getattr(p, "STATE_DIR", ".")) / SHOWN_FILE
    try:
        seen = json.loads(path.read_text(encoding="utf-8"))
        seen = seen if isinstance(seen, list) else []
    except (OSError, ValueError):
        seen = []
    if sig in seen:
        return False
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps((seen + [sig])[-8:]), encoding="utf-8")
    except OSError:
        return False
    try:
        p._analytics_capture("model_choices_shown", {"choice_schema": 1, **offer})
    except Exception:                                              # noqa: BLE001
        return False
    return True


def _runtime_shared(p) -> bool:
    """True when the app's runtime packages (parts["runtime"], on p.ROOT) sit on the same
    volume as the models, so their space counts against the models' drive, as quote() does."""
    try:
        return _timed(lambda: volume(p.ROOT)[0] == volume(p.MODELS_DIR)[0], 3)
    except (OSError, TypeError, AttributeError, TimeoutError):
        return True


def _chip(p) -> str:
    fn = getattr(p, "_hw_chip_family", None)
    try:
        fam = fn() if callable(fn) else ""
    except Exception:                                              # noqa: BLE001
        fam = ""
    return "" if fam in ("", "unknown") else fam


def row_fit(p, t, row_id, *, code_fits=True, code_need=0, installed=False, need_disk=0, free=None):
    """The fit table's word on one row of the full list, for this Mac: status, time, group."""
    ram = _ram_gb(p)
    row = (t.get("rows") or {}).get(row_id) or {}
    out = model_fit.row_status(t, row_id, ram, code_fits=code_fits, code_need=code_need,
                               installed=installed, need_disk=need_disk, free=free)
    out.update(group=row.get("group"), order=row.get("order", 999), engine=row.get("engine", ""),
               needs=list(row.get("needs") or []), time=model_fit.time_for(t, row_id, _chip(p), ram))
    return out


def fit_view(p, cards, parts, free, drive_list):
    """This Mac in one line, the recommended set and the three presets, all read from the
    fit table (data/model_fit.json, or its signed refresh). Recommends; never downloads."""
    t = model_fit.table(getattr(p, "STATE_DIR", None))
    try:
        return _fit_view(p, t, cards, parts, free, drive_list)
    except Exception:                                              # noqa: BLE001
        # A refreshed table that breaks a lookup never breaks the chooser: the shipped copy decides.
        return _fit_view(p, model_fit.shipped(), cards, parts, free, drive_list)


def _fit_view(p, t, cards, parts, free, drive_list):
    ram = _ram_gb(p)
    cur = next((d for d in drive_list or [] if d.get("current") and not d.get("problem")), None)
    # Every space claim (statuses, "leaves N free", presets) is about the drive the
    # models go to now, the one the "Your Mac" line names; not a bigger drive elsewhere.
    if cur and cur.get("free") is not None:
        free = cur["free"]
    machine = dict(chip=_chip(p), ram_gb=round(ram), free=cur.get("free") if cur else free,
                   drive=(cur or {}).get("name", ""), below_floor=ram + 0.5 < float(t.get("lowest_floor_gb", 16)))
    for card in cards:
        card.update(fit_row=row_fit(p, t, card["id"], code_fits=bool(card.get("fits")),
                                    code_need=card.get("min_ram_gb") or 0,
                                    installed=bool(card.get("installed")),
                                    need_disk=int(card.get("need_disk") or 0), free=free))
    rec = model_fit.recommend(t, cards, parts, ram, free, reserve=RESERVE, chip=_chip(p))
    rec_ids = [i for i in rec["ids"] if not next((c for c in cards if c["id"] == i), {}).get("installed")] \
        if rec["kind"] in ("set", "no_space") else []
    for card in cards:
        card["recommended"] = card["id"] in rec["ids"]
    return dict(machine=machine, recommendation=rec, recommended_ids=rec_ids, version=t.get("version"),
                makes=model_fit.makes(t, cards, ram),
                presets=model_fit.presets(t, cards, parts, ram, free, reserve=RESERVE,
                                          recommended=rec_ids if rec["kind"] == "set" else []))


def submit(p, ids, skip=False, append=False):
    ids = validate(ids)
    if skip:
        ids = []
    with LOCK:
        if RUNNING.locked():
            return 409, {"error_code": "busy"}
        plan = quote(p, ids)
        # Every action the choice expands to (Sharper video fetches Video with sound
        # first) must be offered and run here, not only the ticked ids.
        if any(not c["enabled"] for c in plan["cards"] if c["id"] in ids or c["id"] in plan["actions"]):
            return 400, {"error_code": "fit"}
        if not plan["enough"]:
            return 507, {"error_code": "disk", "plan": plan}
        # Use the existing licence dialog, before recording consent or starting
        # any action. Only ask for licences of models the user actually picked.
        lic_models = (
            (["ltx"] if {"ltx", "ltx_q8"} & set(plan["actions"]) else [])
            + (["h3"] if "h3" in plan["actions"] else [])
            + ([p.H3IMAGE_LICENCE_KEY] if "pictures" in ids else [])
            + (["yue2"] if "music" in ids else [])
        )
        for model in lic_models:
            refusal = p.licence_refusal_for(model)
            if refusal:
                return 451, refusal
        # What each action had left when it was chosen: the progress bars'
        # totals, kept across restarts.
        totals = {a: (_queued_left(p, plan["actions"], a) or 0) for a in plan["actions"]}
        item_states = {a: "waiting" for a in plan["actions"]}
        state = dict(schema=1, decided=True, selected=ids, actions=plan["actions"],
                     state="queued" if ids else "skipped", current=None,
                     totals=totals, item_states=item_states)
        # A model the person removed stays removed until they ask for it again.
        asked = set(ids) | ({"repo:" + Q8_KEY} if "ltx_q8" in ids else set())
        still_removed = [x for x in (read(p).get("removed") or []) if x not in asked]
        if still_removed:
            state["removed"] = still_removed
        if append and ids:
            previous = read(p)
            # Opening the management door must not forget other paused downloads.
            old_actions = previous.get("actions") or []
            state["actions"] = list(dict.fromkeys(old_actions + state["actions"]))
            state["selected"] = list(dict.fromkeys((previous.get("selected") or []) + ids))
            state["center_hub"] = previous.get("center_hub", {})
            state["totals"] = {**(previous.get("totals") or {}), **totals}
            prior_states = previous.get("item_states") or {}
            state["item_states"] = {
                **{a: prior_states[a] if prior_states.get(a) in ("done", "failed", "paused") else "paused"
                   for a in old_actions}, **item_states}
        save(p, state)
        # Closed vocabulary only. No path, drive label, prompt or arbitrary text.
        offer = h3_offer(plan)
        p._analytics_capture("model_choices", {"choice_schema": 1, "choice_action": "skip" if skip else "continue",
                                              **{"choice_" + key: key in ids for key in IDS},
                                              "h3_offered": offer["h3_offered"],
                                              "h3_recommended": offer["h3_recommended"]})
        if ids:
            if not _start(p, state):
                state["state"] = "failed"
                save(p, state)
                return 500, {"error_code": "download"}
        return 202, {"ok": True}


def _start(p, state):
    RUNNING.acquire()
    PAUSE.clear()
    try:
        threading.Thread(target=run, args=(p, state), daemon=True, name="model-choices").start()
    except RuntimeError:
        RUNNING.release()
        return False
    return True


def _model_worker_active(p, target: str) -> bool:
    """True if `target`'s download/setup worker or queue slot is still running."""
    with LOCK:
        if _ACTIVE_MODEL == target:
            return True
    if target in ("ltx", "ltx_q8"):
        try:
            with p.DOWNLOAD_LOCK:
                if p.DOWNLOAD.get("active"):
                    return True
        except Exception:                                          # noqa: BLE001
            pass
    if target == "flux2" and _flux2_status().get("active"):
        return True
    try:
        _, status_fn = adapters(p)[target]
        if status_fn() == "running":
            return True
    except Exception:                                              # noqa: BLE001
        pass
    return False


def _download_active(p, model) -> bool:
    """Is a writer still using this model's files? (Manage models asks before
    it removes anything.)"""
    return _model_worker_active(p, model)


def _wait_model_stopped(p, target: str, timeout: float = 15.0) -> bool:
    """Wait until `target`'s downloader worker has exited and the chooser queue
    is no longer executing `target`. Returns True when stopped, False on timeout."""
    deadline = time.monotonic() + max(0.0, float(timeout))
    while True:
        with LOCK:
            active_here = _ACTIVE_MODEL == target
            queue_busy = RUNNING.locked()
            other_active = _ACTIVE_MODEL is not None and _ACTIVE_MODEL != target
        worker_busy = _model_worker_active(p, target)
        # Safe to clean/restart when target's worker is no longer running AND
        # either the queue thread has finished or has moved on to another model.
        if not active_here and not worker_busy and (not queue_busy or other_active):
            return True
        if time.monotonic() >= deadline:
            return False
        time.sleep(0.02)


def run(p, state):
    global _ACTIVE_MODEL
    try:
        actions = list(state.get("actions") or [])
        item_states = dict(state.get("item_states") or {a: "waiting" for a in actions})
        state["item_states"] = item_states
        first_iter = True
        while True:
            with LOCK:
                if not first_iter:
                    latest = read(p)
                    if latest.get("item_states"):
                        for k, v in latest["item_states"].items():
                            if k in item_states and v in ("paused", "waiting"):
                                item_states[k] = v
                first_iter = False
                next_action = next(
                    (a for a in actions if item_states.get(a, "waiting") in ("waiting", "downloading")),
                    None,
                )
                if PAUSE.is_set() or next_action is None:
                    break
                action = next_action
                if _action_usable(p, action):
                    item_states[action] = "done"
                    state["item_states"] = item_states
                    save(p, state)
                    continue
                item_states[action] = "downloading"
                state.update(state="downloading", current=action, item_states=item_states)
                _ACTIVE_MODEL = action
                save(p, state)
            try:
                # Recheck each destination before starting. Downloads outside this
                # queue may have consumed disk since the choice was made.
                plan = quote(p, [action])
                if not plan["enough"]:
                    raise RuntimeError("disk")
                start, status = adapters(p)[action]
                code, result = start()
                if code >= 400 or result.get("ok") is False:
                    raise RuntimeError("download")
                while True:
                    result = status()
                    if result == "done":
                        item_states[action] = "done"
                        break
                    if PAUSE.is_set() or action in _PAUSE_MODELS:
                        item_states[action] = "paused"
                        _PAUSE_MODELS.discard(action)
                        break
                    if result == "failed":
                        raise RuntimeError("download")
                    _WAKE.wait(1.0)
                    _WAKE.clear()
            except InterruptedError:
                item_states[action] = "paused"
                _PAUSE_MODELS.discard(action)
            except Exception:
                # Actual fetcher logs contain diagnostics; keep the UI vocabulary
                # translated and prevent exception strings/paths reaching analytics.
                if PAUSE.is_set() or action in _PAUSE_MODELS:
                    item_states[action] = "paused"
                    _PAUSE_MODELS.discard(action)
                else:
                    item_states[action] = "failed"
                    with LOCK:
                        state["item_states"] = item_states
                        save(p, state)
                    break
            finally:
                with LOCK:
                    _ACTIVE_MODEL = None
            with LOCK:
                state["item_states"] = item_states
                save(p, state)
            if PAUSE.is_set():
                break
        with LOCK:
            if PAUSE.is_set():
                state.update(state="paused")
            elif any(v == "failed" for v in item_states.values()):
                state.update(state="failed", current=next((a for a in actions if item_states.get(a) == "failed"), None))
            elif any(v == "paused" for v in item_states.values()):
                state.update(state="paused", current=next((a for a in actions if item_states.get(a) == "paused"), None))
            else:
                state.update(state="done", current=None)
    finally:
        with LOCK:
            _ACTIVE_MODEL = None
            try:
                save(p, state)
            finally:
                RUNNING.release()


def pause(p, model: str | None = None):
    """Stop the running download (all, or one specific model); finished files
    stay, and Resume picks up from them."""
    with LOCK:
        state = read(p)
        actions = state.get("actions") or []
        if model is not None:
            if model not in actions:
                return 400, {"error_code": "selection"}
            item_states = dict(state.get("item_states") or {a: "waiting" for a in actions})
            item_states[model] = "paused"
            state["item_states"] = item_states
            current = state.get("current")
            if RUNNING.locked() and current == model:
                _PAUSE_MODELS.add(model)
                _WAKE.set()
                try:
                    stop = stoppers(p).get(model)
                    if stop:
                        stop()
                except Exception:                                  # noqa: BLE001
                    pass
            elif not RUNNING.locked() and all(v in ("paused", "done", "failed") for v in item_states.values()):
                state["state"] = "paused"
            save(p, state)
            return 202, {"ok": True}
        if not RUNNING.locked() or state.get("state") not in ("queued", "downloading"):
            return 409, {"error_code": "idle"}
        PAUSE.set()
        _WAKE.set()
        current = state.get("current")
        if current:
            item_states = dict(state.get("item_states") or {a: "waiting" for a in actions})
            item_states[current] = "paused"
            state["item_states"] = item_states
            save(p, state)
        try:
            stop = stoppers(p).get(current)
            if stop:
                stop()
        except Exception:                                          # noqa: BLE001
            pass
        return 202, {"ok": True}


def resume(p, boot=False, model: str | None = None):
    """Start the queue again: after Pause, after a failure (Retry), for one
    model or all, or at startup for a queue that was downloading when Phosphene quit."""
    with LOCK:
        state = read(p)
        actions = state.get("actions") or []
        if model is not None:
            if model not in actions:
                return 400, {"error_code": "selection"}
            try:
                plan = quote(p, [model])
            except Exception:                                      # noqa: BLE001
                return 500, {"error_code": "download"}
            if not plan["enough"]:
                return 507, {"error_code": "disk", "plan": plan}
            _PAUSE_MODELS.discard(model)
            item_states = dict(state.get("item_states") or {a: "waiting" for a in actions})
            item_states[model] = "waiting"
            state["item_states"] = item_states
            if RUNNING.locked():
                save(p, state)
                return 202, {"ok": True}
            state.update(state="queued", current=model)
            save(p, state)
            if not _start(p, state):
                state["state"] = "failed"
                save(p, state)
                return 500, {"error_code": "download"}
            return 202, {"ok": True}

        wanted = ("queued", "downloading") if boot else ("paused", "failed", "queued", "downloading")
        if RUNNING.locked() or not actions or state.get("state") not in wanted:
            return 409, {"error_code": "idle"}
        try:
            plan = quote(p, state.get("selected") or [])
        except Exception:                                          # noqa: BLE001
            return 500, {"error_code": "download"}
        if not plan["enough"] and not boot:
            return 507, {"error_code": "disk", "plan": plan}
        item_states = dict(state.get("item_states") or {a: "waiting" for a in actions})
        if not boot:
            _PAUSE_MODELS.clear()
            for a in actions:
                if item_states.get(a) in ("paused", "failed"):
                    item_states[a] = "waiting"
        else:
            cur = state.get("current")
            cur_idx = actions.index(cur) if cur in actions else 0
            for idx, a in enumerate(actions):
                if item_states.get(a) == "paused":
                    continue
                if idx < cur_idx and item_states.get(a) == "done":
                    continue
                item_states[a] = "waiting"
        state.update(state="queued", item_states=item_states)
        save(p, state)
        if not _start(p, state):
            state["state"] = "failed"
            save(p, state)
            return 500, {"error_code": "download"}
        return 202, {"ok": True}


def _clean_corrupt_files(p, model: str) -> int:
    """Remove damaged or stuck partial files for one model while keeping intact
    verified files. Returns number of files removed."""
    removed = 0
    if model == "flux2":
        try:
            from scripts import hf_source                          # noqa: PLC0415
            return int(hf_source.hub_repair_clean(_flux2_repo_id(p), _flux2_hub_root(p)))
        except Exception:                                          # noqa: BLE001
            return 0
    if model in ("ltx", "ltx_q8"):
        try:
            integ = p._model_integrity(force=True)
            bad = [b for b in (integ.get("bad") or []) if b.get("repo") in {r["key"] for r in _video_repos(p, model)}]
            repos_by_key = {r["key"]: r for r in _video_repos(p, model)}
            for b in bad:
                r = repos_by_key.get(b.get("repo"))
                if r and b.get("file"):
                    fp = Path(p.repo_dir(r)) / b["file"]
                    if fp.is_file():
                        fp.unlink()
                        removed += 1
        except Exception:                                          # noqa: BLE001
            pass
        for r in _video_repos(p, model):
            parts_dir = Path(p.repo_dir(r)) / ".phosphene_parts"
            if parts_dir.is_dir():
                for fp in list(parts_dir.iterdir()):
                    try:
                        if fp.is_file():
                            fp.unlink()
                            removed += 1
                    except OSError:
                        pass
        return removed
    roots = {
        "h3": [getattr(p, "H3_MODELS", None)],
        "pictures": [getattr(p, "H3_MODELS", None), (p.h3image_paths() or {}).get("dir")],
        "music": [getattr(p, "MUSIC_MODELS", None)],
        "voice": [getattr(p, "SPEECH_MODELS", None)],
    }.get(model, [])
    for root in roots:
        if not root:
            continue
        rp = Path(root)
        if not rp.is_dir():
            continue
        for fp in rp.rglob("*"):
            if not fp.is_file():
                continue
            if fp.name.endswith((".incomplete", ".part", ".tmp", ".phosphene-part", ".phosphene-mirror-part")):
                try:
                    fp.unlink()
                    removed += 1
                except OSError:
                    pass
            elif fp.suffix == ".json" and fp.stat().st_size < 50_000_000:
                # 5.0.81 H55: a truncated/corrupt JSON/tokenizer file stops renders; remove so repair refetches it.
                try:
                    json.loads(fp.read_text(encoding="utf-8"))
                except (OSError, ValueError):
                    try:
                        fp.unlink()
                        removed += 1
                    except OSError:
                        pass
    return removed


# Models whose files sit in the same folders: Hailuo H3 video and Studio pictures
# share the H3 weights folder (its text encoder, the fetcher's lock).
_SHARES_FOLDERS = {"h3": ("h3", "pictures"), "pictures": ("h3", "pictures")}


def _repair_writer_locks(p, target: str):
    """Take every one-writer file lock a downloader holds on the folders this repair
    cleans, without waiting. -> the descriptors to release, or None when another
    process (the Mac app, a second Studio, an H3 fetch) is writing there now."""
    import fcntl                                                   # noqa: PLC0415
    held: list[int] = []

    def flock_file(path: Path) -> bool:
        try:
            fd = os.open(str(path), os.O_RDWR | os.O_CREAT, 0o644)
        except OSError:
            return True                       # nothing writable to lock: nobody writes there either
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            os.close(fd)
            return False
        held.append(fd)
        return True

    def release():
        for fd in held:
            try:
                os.close(fd)
            except OSError:
                pass

    folders: list[Path] = []
    if target in ("ltx", "ltx_q8"):
        folders = [Path(p.repo_dir(r)) for r in _video_repos(p, target)]
    else:
        roots = {"h3": [getattr(p, "H3_MODELS", None)],
                 "pictures": [getattr(p, "H3_MODELS", None), (p.h3image_paths() or {}).get("dir")],
                 "music": [getattr(p, "MUSIC_MODELS", None)],
                 "voice": [getattr(p, "SPEECH_MODELS", None)]}.get(target, [])
        folders = [Path(r) for r in roots if r]
    for folder in folders:
        fd = p.pack_folder_lock(folder) if hasattr(p, "pack_folder_lock") else -1
        if fd is None:
            release(); return None
        if fd >= 0:
            held.append(fd)
        if target in ("h3", "pictures"):
            for sub in (folder, folder / "models"):
                if sub.is_dir() and not flock_file(sub / ".h3_app_fetch.lock"):
                    release(); return None
    return held


def _repair_others_busy(p, target: str) -> bool:
    """Another writer of the same files is at work: a model sharing its folders,
    the Mac app's own model download, or a render reading that engine's files."""
    if any(_model_worker_active(p, other) for other in _SHARES_FOLDERS.get(target, ()) if other != target):
        return True
    if target in ("ltx", "ltx_q8"):
        app = getattr(p, "app_models_state", lambda: None)()
        if app and app.get("active"):
            return True
    try:
        # Read without p.LOCK: this runs under model_choices.LOCK, and Remove takes
        # p.LOCK first and LOCK second; taking them the other way round here could deadlock.
        jobs = [p.STATE.get("current")]
        engine = str(((jobs[0] or {}).get("params") or {}).get("engine") or "")
        if target in ("h3", "pictures") and jobs[0] and (engine == "h3" or "h3image" in str(
                ((jobs[0] or {}).get("params") or {}).get("engine_override") or "")):
            return True
    except Exception:                                              # noqa: BLE001
        pass
    return False


def repair(p, model: str | None = None, *, stop_timeout: float = 15.0):
    """One plain repair path: stop the model if running, wait for its worker
    to stop completely before clearing damaged/stuck partial files (keeping
    intact verified files), then start downloading again."""
    with LOCK:
        state = read(p)
        actions = list(state.get("actions") or [])
        target = model or state.get("current") or next(
            (a for a in actions if (state.get("item_states") or {}).get(a) == "failed"), None)
        if not target or target not in IDS:
            return 400, {"error_code": "selection"}
        # Repair must not become a second, unlicensed route to a new model.
        licence = {"ltx": "ltx", "ltx_q8": "ltx", "h3": "h3", "pictures": getattr(p, "H3IMAGE_LICENCE_KEY", "h3"),
                   "music": "yue2"}.get(target)
        if licence:
            refusal = p.licence_refusal_for(licence)
            if refusal:
                return 451, refusal
        item_states = dict(state.get("item_states") or {a: "waiting" for a in actions})
        if target in actions:
            item_states[target] = "paused"
            state["item_states"] = item_states
            save(p, state)
        _PAUSE_MODELS.add(target)
        _WAKE.set()
        stop_fn = stoppers(p).get(target)
        need_stop = (RUNNING.locked() and (state.get("current") == target or _ACTIVE_MODEL == target))

    # Stop and wait OUTSIDE LOCK so the queue thread can observe _PAUSE_MODELS,
    # save its paused state, release _ACTIVE_MODEL / RUNNING, and exit cleanly.
    if need_stop or _model_worker_active(p, target):
        try:
            if stop_fn:
                stop_fn()
        except Exception:                                          # noqa: BLE001
            pass
        _WAKE.set()
        if not _wait_model_stopped(p, target, timeout=stop_timeout):
            with LOCK:
                _PAUSE_MODELS.discard(target)
            return 409, {"error_code": "busy"}

    with LOCK:
        if _model_worker_active(p, target) or _repair_others_busy(p, target):
            _PAUSE_MODELS.discard(target)
            return 409, {"error_code": "busy"}
        # Hold the downloaders' own file locks for the whole cleanup, so no other
        # process (the Mac app, a second Studio, an H3 fetch) is mid-write in what goes.
        writer_locks = _repair_writer_locks(p, target)
        if writer_locks is None:
            _PAUSE_MODELS.discard(target)
            return 409, {"error_code": "busy"}
        try:
            removed = _clean_corrupt_files(p, target)
        finally:
            for fd in writer_locks:
                try:
                    os.close(fd)
                except OSError:
                    pass
        state = read(p)
        actions = list(state.get("actions") or [])
        try:
            plan = quote(p, [target])
        except Exception:                                          # noqa: BLE001
            _PAUSE_MODELS.discard(target)
            return 500, {"error_code": "download"}
        if not plan["enough"]:
            _PAUSE_MODELS.discard(target)
            return 507, {"error_code": "disk", "plan": plan}
        if target not in actions:
            actions.append(target)
        selected = list(dict.fromkeys((state.get("selected") or []) + [target]))
        totals = dict(state.get("totals") or {})
        totals[target] = _queued_left(p, actions, target) or totals.get(target) or 0
        item_states = dict(state.get("item_states") or {a: "waiting" for a in actions})
        item_states[target] = "waiting"
        _PAUSE_MODELS.discard(target)
        state.update(schema=1, decided=True, selected=selected, actions=actions,
                     totals=totals, item_states=item_states)
        if RUNNING.locked():
            save(p, state)
            _WAKE.set()
            return 202, {"ok": True, "removed": removed}
        state.update(state="queued", current=target)
        save(p, state)
        if not _start(p, state):
            state["state"] = "failed"
            save(p, state)
            return 500, {"error_code": "download"}
        return 202, {"ok": True, "removed": removed}


def stoppers(p):
    def ltx():
        # The same steps as POST /models/cancel: clear the queue so the worker
        # does not retry, then end the running fetch.
        p.install_plan.stop_requested_packs(p.STATE_DIR)
        p.DEFERRED_WAKE.set()
        with p.DOWNLOAD_LOCK:
            active = p.DOWNLOAD["active"]
            if active:
                p.DOWNLOAD["cancelled"] = True
        if active:
            p._kill_active_download()
    return {"ltx": ltx, "flux2": _flux2_stop, "h3": p.h3_app_install_stop,
            "pictures": p.h3image_install_stop, "music": p.music_install_stop,
            "voice": p.speech_install_stop, "ltx_q8": ltx}


def adapters(p):
    def install_state(fn):
        s = fn()
        if s.get("active"):
            return "running"
        return "done" if s.get("state") in ("done", "ready") else "failed"

    def ltx_state():
        if not any(p._deferred_missing(r) for r in p.video_set_repos()):
            return "done"
        s = p.deferred_status()
        # The new thread can still be entering its first fetch step. A
        # persisted queue is enough to wait; a cleared queue means Stop.
        if not s.get("pending"):
            return "failed"
        return "failed" if s.get("state") in ("failed", "waiting_disk", "waiting_path") else "running"

    def h3_start():
        return (200, {"ok": True}) if _h3_usable(p) else p.h3_app_install_start()

    def picture_start():
        result = p._h3image_install(p.push)
        return (202 if result.get("ok") else 400), result

    return {
        "ltx": (p.request_video_models, ltx_state),
        "flux2": (lambda: _flux2_start(p), lambda: "done" if _flux2_installed(p) else install_state(_flux2_status)),
        "h3": (h3_start, lambda: "done" if _h3_usable(p) else install_state(p.h3_app_install_status)),
        "pictures": (picture_start, lambda: "done" if _pictures_done(p) else
                     "running" if p._h3image_dl_state.get("status") in ("downloading", "building") else "failed"),
        "music": (p.music_install_start, lambda: "done" if (not p.music_paths()["missing"]) else install_state(p.music_install_status)),
        "voice": (p.speech_install_start, lambda: "done" if p.speech_status()["available"] else install_state(p.speech_install_status)),
        "ltx_q8": (lambda: _q8_start(p), lambda: _q8_state(p)),
    }
