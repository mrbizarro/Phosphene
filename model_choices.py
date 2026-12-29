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

from ram_limits import eight_gb_enabled, measured, ram_limit
from collections import deque
import ctypes
import fcntl
import json
import os
from pathlib import Path
import shutil
import stat
import threading
import time

import model_fit

# ltx_q8 is a VERSION of Video with sound: the 8-bit pack (registry key q8_25)
# on top of the 4-bit one, offered from the smallest Mac LTX High runs on
# (_q8_floor: the streamed High floor, ram_limits "ltx.high_streamed", below the
# 48 GB TIER_MIN_RAM_GB "standard" where Q8 runs resident).
IDS = ("ltx", "flux2", "flux3", "ideogram46", "z_image", "h3", "pictures", "music", "ace_music", "voice", "ltx_q8")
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
    need = ram_limit("image.flux2_q4")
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
            need = float(getattr(p, "_PREFLIGHT_BASE_GB", {}).get(("flux2", 4), ram_limit("image.flux2_q4")))
    else:
        need = float(getattr(p, "_PREFLIGHT_BASE_GB", {}).get(("flux2", 4), ram_limit("image.flux2_q4")))
    try:
        fits_ok, mac_gb = p._image_engine_fit(need)
        return bool(fits_ok), int(mac_gb or 16)
    except Exception:                                              # noqa: BLE001
        return _ram_gb(p) >= need + ram_limit("image.reserve"), 16


# FLUX.3 [klein] on the first download page (owner, 30 Nov 2026: "FLUX.2 should not be there;
# instead H3 Image and/or FLUX.3"). One download per Mac, the Standard (16-step) version at the
# bits its memory runs: flux3_engine.validate refuses Q4 under flux3.q4 (18 GB) and Q6 / Q8 under 32 GB.
# 32 to 47 GB take Q6 (20.6 GB in use, flux3_engine.status) for room beside other apps; 48 GB and
# up take Q8. The Models page keeps every version (its hub:* rows); this card is one of them.
FLUX3_FLOOR_GB = ram_limit("flux3.q4")
FLUX3_Q8_FROM_GB = ram_limit("flux3.prefer_q8")


def _flux3_variant(ram: float) -> str:
    if ram + 0.5 >= FLUX3_Q8_FROM_GB:
        return "distilled-q8"
    if ram + 0.5 >= ram_limit("flux3.q6"):
        return "distilled-q6"
    return "distilled-q4"


def _flux3_packs(p) -> dict:
    try:
        return json.loads((Path(__file__).resolve().parent / "data" / "flux3_models.json").read_text())
    except Exception:                                              # noqa: BLE001
        return {}


def _flux3_installed_variant(p) -> str | None:
    """A FLUX.3 [klein] version already complete here (any of them counts: a Mac that has Q6
    is not asked to fetch Q8 on the first page)."""
    try:
        from scripts import hf_source                              # noqa: PLC0415
        root = _flux2_hub_root(p)
        for variant, model in _flux3_packs(p).items():
            if hf_source.catalog_repo(model["repo"]) and hf_source.hub_installed(model["repo"], root):
                return variant
    except Exception:                                              # noqa: BLE001
        pass
    return None


def _flux3_pick(p) -> str:
    return _flux3_installed_variant(p) or _flux3_variant(_ram_gb(p))


def _flux3_repo(p) -> str:
    return str((_flux3_packs(p).get(_flux3_pick(p)) or {}).get("repo") or "")


def _flux3_left(p) -> int:
    variant = _flux3_pick(p)
    model = _flux3_packs(p).get(variant) or {}
    try:
        from scripts import hf_source                              # noqa: PLC0415
        if model and hf_source.catalog_repo(model["repo"]):
            return int(hf_source.hub_remaining_bytes(model["repo"], _flux2_hub_root(p)))
    except Exception:                                              # noqa: BLE001
        pass
    return int(model.get("bytes") or 0)


def _flux3_installed(p) -> bool:
    return _flux3_installed_variant(p) is not None


def _flux3_worker_disk(p) -> int:
    """The worker environment FLUX.3 sets up on its first picture (flux3_engine.INSTALL_BUDGET)."""
    try:
        import flux3_engine                                        # noqa: PLC0415
        return 0 if flux3_engine.worker_ready() else int(flux3_engine.INSTALL_BUDGET)
    except Exception:                                              # noqa: BLE001
        return 3 * 1024**3


def _flux3_engine_name(variant: str) -> str:
    bits = variant.rsplit("-q", 1)[-1]
    return f"FLUX.3 [klein] {bits}-bit"


def _flux3_start(p):
    return hub_start(p, _flux3_repo(p), pinned=True, label="flux3")


def _z_image_repo_id(p) -> str:
    return str(getattr(p, "Z_IMAGE_Q4_MODEL", "filipstrand/Z-Image-Turbo-mflux-4bit"))


def _z_image_left(p) -> int:
    try:
        from scripts import hf_source                              # noqa: PLC0415
        repo = _z_image_repo_id(p)
        if hf_source.catalog_repo(repo):
            return int(hf_source.hub_remaining_bytes(repo, _flux2_hub_root(p)))
    except Exception:                                              # noqa: BLE001
        pass
    return 5_907_440_828


def _z_image_installed(p) -> bool:
    try:
        from scripts import hf_source                              # noqa: PLC0415
        repo = _z_image_repo_id(p)
        if hf_source.catalog_repo(repo):
            return bool(hf_source.hub_installed(repo, _flux2_hub_root(p)))
    except Exception:                                              # noqa: BLE001
        pass
    return False


def _ideogram46_left(p) -> int:
    try:
        st = p.ideogram46_status()
        if st.get("downloaded"):
            return 0
        total = int(st.get("total_bytes") or getattr(p, "IDEOGRAM46_TOTAL_BYTES", 0) or 0)
        done = int(st.get("done_bytes") or 0)
        return max(0, total - done)
    except Exception:                                              # noqa: BLE001
        return int(getattr(p, "IDEOGRAM46_TOTAL_BYTES", 15_000_000_000) or 15_000_000_000)


def _ideogram46_installed(p) -> bool:
    try:
        st = p.ideogram46_status()
        return bool(st.get("available"))
    except Exception:                                              # noqa: BLE001
        return False


def _ideogram46_fit(p) -> tuple[bool, int]:
    """Ideogram 4.6 Dev Standard (1024x1024, Free non-commercial): 2.22 GiB tree peak at 8 GB
    (m8-47, full low-memory path). Fits 8 GB+ when eight_gb_enabled(), else 16 GB+."""
    ram = _ram_gb(p)
    floor = int(ram_limit("ideogram.standard")) if eight_gb_enabled() else int(ram_limit("ltx.start"))
    return bool(ram + 0.5 >= floor), floor


def _ideogram46_start(p):
    res = p._ideogram46_install(p.push)
    return (202 if res.get("ok") else 400), res


def _z_image_fit(p) -> tuple[bool, int]:
    """Z-Image-Turbo Q4 (~4.0 GB estimated peak). Dormant under 12 GB in 5.2.13 (8 GB uses
    Ideogram 4.6 at 1024x1024 per m8-47)."""
    need = ram_limit("image.z_image_turbo_q4")
    ram = _ram_gb(p)
    floor = int(ram_limit("ltx.start"))
    try:
        fits_ok, mac_gb = p._image_engine_fit(need)
        mac_gb = max(int(mac_gb or 16), floor)
        return bool(fits_ok and ram + 0.5 >= floor), mac_gb
    except Exception:                                              # noqa: BLE001
        return ram + 0.5 >= floor, floor


def _z_image_start(p):
    return hub_start(p, _z_image_repo_id(p), pinned=True, label="z_image")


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
        if action == "flux3":
            return _flux3_installed(p)
        if action == "ideogram46":
            return _ideogram46_installed(p)
        if action == "z_image":
            return _z_image_installed(p)
        if action == "ltx_q8":
            repo = _q8_repo(p)
            return bool(repo) and not p._deferred_missing(repo)
        if action == "h3":
            return _h3_usable(p)
        if action == "pictures":
            return bool(_pictures_done(p))
        if action == "ace_music":
            return p.ace_status()["installed"]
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


def _q8_floor(p) -> int:
    """Smallest Mac the 8-bit pack is offered on: where High (its main use) runs."""
    resident = int((getattr(p, "TIER_MIN_RAM_GB", {}) or {}).get("standard", ram_limit("ltx.standard")))
    high = getattr(p, "ltx_high_min_ram_gb", None)
    try:
        return int(min(resident, high() if callable(high) else ram_limit("ltx.high_streamed")))
    except Exception:                                              # noqa: BLE001
        return resident


def _q8_fits(p) -> bool:
    return _ram_gb(p) + 0.5 >= float(_q8_floor(p))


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


def hub_start(p, repo, *, pinned=False, label="flux2"):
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
            left = (_flux3_left(p) if label == "flux3"
                    else _z_image_left(p) if label == "z_image"
                    else _flux2_left(p))
        except Exception:                                          # noqa: BLE001
            left = 0
        _step("start", label, label, left)
        try:
            from scripts import hf_source                          # noqa: PLC0415
            hub = _flux2_hub_root(p)
            ok = hf_source.seed_hub_cache(repo, hub, log=getattr(p, "push", None),
                                          stop_event=_FLUX2_STOP, pinned=pinned)
            with _FLUX2_LOCK:
                _FLUX2_STATE.update(active=False, state="done" if ok else "failed",
                                    error="" if ok else "download")
            _step("finish", label, "ok" if ok else "failed")
        except InterruptedError:
            with _FLUX2_LOCK:
                _FLUX2_STATE.update(active=False, state="paused", error="")
            _step("finish", label, "cancelled")
        except Exception as exc:                                   # noqa: BLE001
            with _FLUX2_LOCK:
                _FLUX2_STATE.update(active=False, state="paused" if _FLUX2_STOP.is_set() else "failed",
                                    error=str(exc)[:160])
            _step("finish", label, "cancelled" if _FLUX2_STOP.is_set() else "failed")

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
            if _flux2_installed(p) or _flux3_installed(p) or _ideogram46_installed(p) or _z_image_installed(p):
                return True
        except Exception:                                          # noqa: BLE001
            pass
    try:
        if _h3_usable(p):
            return True
    except Exception:                                              # noqa: BLE001
        pass
    try:
        if not p.music_paths()["missing"] or _action_usable(p, "ace_music"):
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


def _is_macos_metadata_file(path: Path) -> bool:
    """True only for positively identified AppleDouble (._*) or .DS_Store small regular files."""
    p = Path(path)
    name = p.name
    is_ad = name.startswith("._") and len(name) > 2
    is_ds = name == ".DS_Store"
    if not (is_ad or is_ds):
        return False
    try:
        st = os.lstat(p)
    except OSError:
        return False
    if not stat.S_ISREG(st.st_mode):
        return False
    min_size = 4 if is_ad else 8
    if st.st_size < min_size or st.st_size > 1024 * 1024:
        return False
    try:
        fd = os.open(p, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    except OSError:
        return False
    try:
        head = os.read(fd, 8)
    except OSError:
        return False
    finally:
        os.close(fd)
    if is_ad:
        return len(head) >= 4 and head[:4] == b"\x00\x05\x16\x07"
    return head == b"\x00\x00\x00\x01Bud1"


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
                if any(
                    f.stat().st_size > 0
                    for f in Path(root).rglob("*.safetensors")
                    if f.is_file() and not _is_macos_metadata_file(f)
                ):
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


# The one starter the older chooser path preselects (the fit table's sets decide on
# this Studio; this is their fallback). Owner, 29 Nov 2026: Hailuo H3 first on every Mac
# that runs it and has room for it, then the smallest download that makes something.
STARTER_ORDER = ("h3", "flux3", "voice", "music", "ltx", "pictures")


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


# FLUX.3 [klein] from 18 GB: 4-bit and Q8, small sizes and one reference only (flux3_engine.validate).
TIGHT_BELOW_GB = {"ltx": ram_limit("advice.ltx"), "h3": ram_limit("advice.h3"), "pictures": ram_limit("advice.pictures"), "flux3": ram_limit("advice.flux3")}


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


def catalog(p, free_bytes: int | None = None, h3_option: str | None = None, selected: list | None = None):
    ram = _ram_gb(p)
    repos = p.video_set_repos()
    ltx_left = sum(p.install_plan.remaining_bytes(p.ROOT, p._plan_repo(r), p._MIN_FILE_BYTES) for r in repos)
    flux2_left = _flux2_left(p)
    flux3_variant = _flux3_pick(p)
    flux3_left = _flux3_left(p)
    ideogram46_left = _ideogram46_left(p)
    z_image_left = _z_image_left(p)
    h3 = _h3_compact_plan(p)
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
    # LTX's normal/Quick cells require at least 16 GB (or 8 GB compact profile behind PHOS_8GB=1).
    ltx_floor = 8 if eight_gb_enabled() else ram_limit("ltx.start")
    ltx_tier_ok = any(t.get("available", True) and t.get("pipeline") != "hq" for t in p.LTX_TIERS.values())
    ltx_fits = ltx_tier_ok and ram >= ltx_floor - 0.5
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
        # FLUX.3 [klein]: the pinned pack's own bytes (data/flux3_models.json, what is cached
        # subtracted) plus the worker environment its first picture sets up.
        "flux3": dict(bytes=flux3_left, disk=(flux3_left + _flux3_worker_disk(p)) if flux3_left else 0,
                      path=_flux2_hub_root(p)),
        "ideogram46": dict(bytes=ideogram46_left, disk=ideogram46_left + (1 * 10**9 if ideogram46_left else 0),
                           path=p._ideogram46_dir() if hasattr(p, "_ideogram46_dir") else p.MODELS_DIR),
        "z_image": dict(bytes=z_image_left, disk=z_image_left + (1 * 10**9 if z_image_left else 0),
                        path=_flux2_hub_root(p)),
        "h3": dict(bytes=int(h3.get("remaining_bytes", 0)), disk=int(h3.get("need_bytes", 0)), path=p.H3_MODELS),
        "pictures": dict(bytes=0 if picture["files_ok"] else int(p.H3IMAGE_DOWNLOAD_GB * 1e9),
                         disk=0 if picture["files_ok"] else int(p.H3IMAGE_DISK_NEED_GB * 1e9), path=picture["dir"]),
        # Sizes come from the packs' own manifests (music_fetch.PACK_BYTES), not
        # numbers typed here, so a smaller or split pack shows its real size.
        "music": dict(bytes=music_left, disk=music_left + (2 * 10**9 if music_left else 0), path=p.MUSIC_MODELS),
        "voice": dict(bytes=0 if voice["available"] else int(voice["install_gb"] * 1e9),
                      disk=0 if voice["available"] else int((voice["install_gb"] + 2) * 1e9), path=p.SPEECH_MODELS),
    }
    ace = p.ace_status() if hasattr(p, "ace_status") else {}
    if ace.get("listed"):
        runtime_disk = ace["runtime_disk"]
        parts["ace_music"] = dict(bytes=ace["download_bytes"], disk=ace["disk_bytes"], path=Path(ace["folder"]),
            allocations=[dict(bytes=ace["runtime_bytes"], disk=runtime_disk, path=p.ROOT),
                         dict(bytes=ace["download_bytes"] - ace["runtime_bytes"],
                              disk=ace["disk_bytes"] - runtime_disk, path=Path(ace["folder"]))])
    q8_left = _q8_left(p)
    q8_repo = _q8_repo(p)
    parts["ltx_q8"] = dict(bytes=q8_left, disk=q8_left + (int(p.install_plan.peak_overhead(q8_repo)) if q8_left and q8_repo else 0),
                           path=p.repo_dir(q8_repo) if q8_repo else p.MODELS_DIR)
    # Runtime packages live on the app drive, even with external model storage.
    parts["runtime"] = dict(bytes=0, disk=3 * 10**9, path=p.ROOT)
    enabled_h3 = p.h3_app_install_supported() and not h3.get("error")
    fits_flux2, flux2_mac_gb = _flux2_fit(p)
    fits_ideogram46, ideogram46_mac_gb = _ideogram46_fit(p)
    fits_z_image, z_image_mac_gb = _z_image_fit(p)
    fits = {
        "ltx": ltx_fits,
        "flux2": fits_flux2,
        "flux3": ram + 0.5 >= FLUX3_FLOOR_GB,
        "ideogram46": fits_ideogram46,
        "z_image": fits_z_image,
        "h3": p.h3_app_install_ram_ok(),
        "pictures": fits_picture and p.h3_app_install_ram_ok(),
        "music": p.music_capable(),
        "ace_music": True,
        "voice": p.speech_capable(),
        "ltx_q8": ltx_fits and _q8_fits(p),
    }
    min_ram = {
        "ltx": ltx_floor,
        "flux2": int(flux2_mac_gb or 16),
        "flux3": FLUX3_FLOOR_GB,
        "ideogram46": int(ideogram46_mac_gb or 8),
        "z_image": int(z_image_mac_gb or 16),
        "h3": int(ram_limit("h3.stream")),
        "pictures": int(pic_mac_gb or 36),
        "ace_music": 0,
        "music": int(getattr(p, "MUSIC_MIN_RAM_GB", ram_limit("music.start"))),
        "voice": int(getattr(p, "SPEECH_MIN_RAM_GB", ram_limit("speech.start"))),
        "ltx_q8": _q8_floor(p),
    }
    enabled_of = {
        "h3": enabled_h3,
        "pictures": enabled_h3,
        "ltx_q8": q8_repo is not None,
        "ideogram46": bool(getattr(p, "ideogram46_supported", lambda: True)()),
    }
    # The 8-bit pack is loaded beside the 4-bit one's shared parts: choosing it
    # alone fetches Video with sound first, like Pictures fetches the shared encoder.
    graph = {"pictures": ["h3", "pictures"], "ltx_q8": ["ltx", "ltx_q8"]}
    if split is not None:
        text = int(split.get("text_bytes") or 0)
        text_margin = 3 * 10**9 if text else 0
        parts["h3_text"] = dict(bytes=text, disk=text + text_margin, path=p.H3_MODELS)
        # h3["need_bytes"] already includes h3_app_fetch's 3 GB margin; move it onto h3_text
        # rather than counting it on both parts (+3 GB phantom free space on Full quality).
        parts["h3"] = dict(bytes=max(0, parts["h3"]["bytes"] - text),
                           disk=max(0, parts["h3"]["disk"] - text - text_margin),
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
    # The Hailuo H3 small pack (16 to 48 GB Macs, when it is hosted): the H3 card is sized by
    # it, so the fit, the pre-tick, the space bar and the submit check all use the download
    # the person will really get. Picking Compact (h3_option, or the h3_pack setting) puts
    # today's numbers back. Compact's own numbers ride on the card for the option list.
    # The ready-made packs (30 Nov 2026): Compact ("q4", Q6 video + the H3 text encoder at 4-bit)
    # and Smallest ("small", Q6 video + the Gemma adapter), each sized from its own components.
    packs = {} if _action_usable(p, "h3") else h3_pack_sizes(p, ram)
    small = packs.get("small")
    over0 = RESERVE + int(parts.get("runtime", {}).get("disk", 0))
    today_need = over0 + sum(int(parts[x]["disk"]) for x in graph.get("h3", ["h3"]))
    # The pre-selection follows the drive Hailuo H3 really downloads to (its models folder), not
    # the roomiest drive the page could offer: an external SSD with space does not make Compact
    # fit on an internal disk that is nearly full.
    h3_free = _h3_drive_free(p, free_bytes) if packs else free_bytes
    # Quick-first Macs (under 48 GB, owner 6 Dec 2026): LTX-2.5 downloads first in the same go,
    # so the Hailuo H3 download pre-selected is the one that fits BESIDE it (Compact with room to
    # spare, else Smallest, which shares LTX-2.5's text reader). Only while LTX-2.5 is not here.
    # `selected` None or empty = the page's first quote, before any tick: the quick-first set is what it will tick.
    # Once ticks exist, only a selection that has LTX-2.5 counts it (unticked: Hailuo H3's own best pack again).
    beside = int(parts["ltx"]["disk"]) if _sized_beside_ltx(_fast_first_rule(p), bool(packs), ltx_fits, selected,
                                                            _action_usable(p, "ltx"), ram=ram) else 0
    h3_needs = _h3_needs(packs, over0, today_need, beside=beside, free=h3_free)
    pick = _h3_pick(p, h3_option, packs=packs, ram=ram, free=h3_free, over=over0, today_need=today_need,
                    needs=h3_needs)
    compact_h3 = None
    if pick in packs:
        sel = packs[pick]
        compact_h3 = dict(bytes=sum(int(parts[x]["bytes"]) for x in graph.get("h3", ["h3"])),
                          disk=sum(int(parts[x]["disk"]) for x in graph.get("h3", ["h3"])),
                          kept=int(kept.get("h3") or 0))
        parts["h3"] = dict(bytes=sel["download_bytes"], disk=sel["peak_disk_bytes"], path=p.H3_MODELS,
                           small=pick == "small", pack=pick, shared_bytes=sel["shared_bytes"])
        graph = {**graph, "h3": ["h3"]}
        kept["h3"] = sel["kept_bytes"]
        if pick == "small" and split is not None:
            # MiniMax-H3-Image reads a text-only picture's words with Smallest's own text reader
            # (h3image_small_text, measured 29 Nov: same pictures), so beside Smallest it fetches
            # only its picture pack, not the 28.2 GB H3 text encoder: it rides on Hailuo H3, like
            # Sharper video rides on Video with sound. An edit with reference pictures still
            # fetches the encoder once (h3_small_pack.json image_pictures "full-encoder").
            graph = {**graph, "pictures": ["h3", "pictures"]}
    # What H3 Image adds beside the Hailuo H3 download picked here, and whether it shares files
    # with it (Full quality: the 28.2 GB text encoder; Smallest: its text reader). Compact's
    # 4-bit encoder is not read by the picture runner, so beside Compact it shares nothing.
    pic_graph, h3_graph = graph.get("pictures", ["pictures"]), graph.get("h3", ["h3"])
    if not packs and _action_usable(p, "h3"):
        # Hailuo H3 is already here: whatever the picture install still needs is all extra, and it
        # shares files when the text side is already on this Mac (nothing left to fetch for it).
        pic_extra = sum(int(parts[x]["bytes"]) for x in pic_graph if x != "h3")
        pic_shares = split is not None and not int(split.get("text_bytes") or 0)
    else:
        pic_extra = sum(int(parts[x]["bytes"]) for x in pic_graph if x not in h3_graph)
        pic_shares = any(x in h3_graph or x == "h3" for x in pic_graph)
    cards = []
    for key in IDS:
        if key == "ace_music" and not ace.get("listed"):
            continue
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
        gate = {"ltx": "ltx.start",
                "ltx_q8": ("ltx.high_streamed" if min_ram["ltx_q8"] < ram_limit("ltx.standard") else "ltx.standard"),
                "h3": "h3.stream",
                "music": "music.start", "voice": "speech.start", "flux3": "flux3.q4"}.get(key)
        if measured(gate, min_ram[key]):
            card["ram_measured"] = True
        if key == "ltx_q8":
            _mv = getattr(p, "model_version", None)
            card["high_needs_addon"] = bool((_mv() if callable(_mv) else {}).get("hq_addon_repo_key"))
            card["high_only_mac"] = bool(ram < ram_limit("ltx.standard"))
        # What the download takes at the speed every estimate quotes (the real speed shows once it runs).
        card["download_s"] = int(card["bytes"] * 8 / (QUOTE_MBPS * 1e6)) if card["bytes"] else 0
        # What stays on disk once setup is done, when it is well under the
        # download: H3 video builds its compact engine and frees the 41 GB
        # source; the picture pack is converted shard by shard (manifest).
        if not installed and kept.get(key):
            card["kept_bytes"] = kept[key]
        if key == "ace_music":
            card.update(engine="ACE Music V1 Flash", setup_disk=ace["disk_bytes"])
        if key == "h3" and compact_h3:
            card.update(h3_pack=pick, compact=compact_h3)
        if key == "flux3":
            card.update(engine=_flux3_engine_name(flux3_variant), variant=flux3_variant)
        if key == "pictures":
            # What stays beside Hailuo H3: only the converted picture pack when the text side is shared.
            kept_beside = None
            if pic_shares and not installed:
                try:
                    import install_components as ic                # noqa: PLC0415
                    kept_beside = int(ic.component("h3image_pack")["disk_bytes"])
                except Exception:                                  # noqa: BLE001
                    kept_beside = None
            if kept_beside:
                card["kept_extra_bytes"] = kept_beside
            card.update(extra_bytes=int(pic_extra), shares_h3=bool(pic_shares),
                        h3_pack=pick, edit_text_bytes=int(parts.get("h3_text", {}).get("bytes", 0))
                        if pick == "small" else 0)
        if key == "h3" and packs:
            card["pack_opts"] = {k: dict(download_bytes=v["download_bytes"], kept_bytes=v["kept_bytes"],
                                         disk_bytes=v["peak_disk_bytes"],
                                         text_reader=(dict(bytes=v["reader_bytes"], here=v["shared_here"])
                                                      if k == "small" else None))
                                 for k, v in packs.items()}
            card["h3_default"] = h3_default_pack(ram, h3_free, h3_needs)
            if "small" in card["pack_opts"]:
                card["small_opt"] = card["pack_opts"]["small"]
        cards.append(card)
    rec_ids = recommend_cards(cards, parts, ram, free_bytes)
    for card in cards:
        card["recommended"] = card["id"] in rec_ids
        verdict = card_fit(card, parts, ram, free_bytes)
        card.update(fit=verdict["fit"], fit_why=verdict["why"], need_disk=verdict["need_disk"],
                    tight=verdict["fit"] == "tight")
        if verdict.get("short"):
            card["short_bytes"] = verdict["short"]
        if card["id"] == "h3":
            card["part_disk"] = sum(int(parts[x]["disk"]) for x in card["parts"])
        over = RESERVE + int(parts.get("runtime", {}).get("disk", 0))
        if card.get("compact"):
            # What Compact would need free, the same way card_fit counts it.
            card["compact"]["need_disk"] = over + card["compact"]["disk"]
        for pk, so in (card.get("pack_opts") or {}).items():
            so["need_free_bytes"] = over + so["disk_bytes"]
            so["download_s"] = int(so["download_bytes"] * 8 / (QUOTE_MBPS * 1e6))
            sh = (packs.get(pk) or {}).get("shared")
            if sh:
                so["shared"] = dict(download_bytes=sh["download_bytes"],
                                            download_s=int(sh["download_bytes"] * 8 / (QUOTE_MBPS * 1e6)),
                                            need_free_bytes=over + sh["peak_disk_bytes"],
                                            kept_bytes=sh["kept_bytes"], disk_bytes=sh["peak_disk_bytes"],
                                            text_reader_bytes=small["shared_bytes"])
    return cards, parts


def _h3_compact_plan(p) -> dict:
    """Today's (Compact) Hailuo H3 download plan, whatever option the fetcher is set to. The
    Studio's h3_app_install_plan follows the option the Mac will download (the small pack once it
    is picked or offered), but the H3 card's base numbers and the Compact option are always
    Compact's: reading them from the small pack's plan showed "Compact 29.7 GB" and "29.7 GB
    instead of 29.7 GB" (5.0.98 candidate check, 30 Nov 2026), and from the Compact pack's plan
    "Full quality 38.6 GB" (round 2, the same day)."""
    try:
        if p.h3_app_install_option() in getattr(p, "H3_READY_OPTIONS", ("small",)):
            return p._h3_app_fetch_mod().plan(p.H3_MODELS, stream=p.h3_app_stream_wanted())
    except Exception:                                              # noqa: BLE001
        pass
    return p.h3_app_install_plan(force=True)


#: Free space Compact must leave beyond its own need to be pre-selected over Smallest on a 24-48
#: GB Mac (owner, 30 Nov 2026: "the default should be based on what computer they have and how
#: much space they have"). The panel's fallback uses the same number (H3_PACK_HEADROOM_BYTES).
H3_PACK_HEADROOM = 10 * 10**9
#: From this much memory today's big download (Full quality) is the pre-selection when it fits.
H3_FULL_FIRST_GB = ram_limit("h3.bf16") - 0.5


def h3_default_pack(ram: float, free: int | None, needs: dict) -> str:
    """The Hailuo H3 download pre-selected for this Mac, from its memory AND its free space.
    `needs` = {option id: free space it needs} for the options offered here ("q4" Compact,
    "small" Smallest, "compact" today's big download = Full quality).
      60 GB and up   Full quality when it fits, else Compact, else Smallest
      16 to 48 GB    Compact when it fits with H3_PACK_HEADROOM to spare, else Smallest when it
                     fits, else Compact when it fits without the headroom
      nothing fits   the smallest need (the space message then asks for the least)
    Every offered option stays selectable; this is only the pre-selection."""
    have = {k: int(v) for k, v in (needs or {}).items() if v is not None}
    if not have:
        return "compact"
    if ram >= H3_FULL_FIRST_GB:
        steps = [("compact", 0), ("q4", 0), ("small", 0)]
    else:
        steps = [("q4", H3_PACK_HEADROOM), ("small", 0), ("q4", 0), ("compact", 0)]
    steps = [(k, h) for k, h in steps if k in have]
    if free is None:
        return steps[0][0] if steps else "compact"
    for k, head in steps:
        if free >= have[k] + head:
            return k
    return min(have, key=have.get)


def _h3_drive_free(p, fallback=None):
    """Free bytes on the drive of Hailuo H3's models folder (fallback when it cannot be read)."""
    try:
        return int(_timed(lambda: volume(p.H3_MODELS), 2)[2])
    except Exception:                                              # noqa: BLE001
        return fallback


def _sized_beside_ltx(rule, has_packs, ltx_fits, selected, ltx_installed, ram: float = 16.0) -> bool:
    """Is Hailuo H3's pack picked to fit beside LTX-2.5 (quick first)? Only on a quick-first Mac with ready-made
    packs, LTX-2.5 runnable and not yet here, and LTX-2.5 in the selection; no selection yet (the page's first
    quote, before its ticks) counts on 24-47 GB Macs where both LTX and H3 are pre-ticked together."""
    if not (rule and rule.get("first") == "ltx" and has_packs and ltx_fits and not ltx_installed):
        return False
    if selected:
        return "ltx" in selected
    return 23.5 <= float(ram or 0) < 47.5


def _h3_needs(packs, over, today_need, beside=0, free=None) -> dict:
    """Free space each Hailuo H3 download needs ({option id: bytes}). With `beside` (LTX-2.5's own
    disk, when the quick-first rule downloads it in the same go) each need includes it, and
    Smallest counts its text reader once (it shares LTX-2.5's). When no option fits beside it,
    the needs alone are returned, so a Mac with room only for Hailuo H3 still gets its best pack."""
    alone = {k: over + int(v["peak_disk_bytes"]) for k, v in (packs or {}).items()}
    alone["compact"] = today_need or None
    if not beside:
        return alone
    both = {k: over + beside + int(((v.get("shared") or {}).get("peak_disk_bytes")) or v["peak_disk_bytes"])
            for k, v in (packs or {}).items()}
    both["compact"] = (today_need + beside) if today_need else None
    if free is not None and not any(n is not None and free >= n for n in both.values()):
        return alone
    return both


def _h3_pick(p, h3_option=None, packs=None, ram=None, free=None, over=0, today_need=0, needs=None) -> str:
    """Which Hailuo H3 download the sizes follow: the option posted with this request, else the
    h3_pack setting ("full" = today's download), else the pre-selection for this Mac
    (h3_default_pack: memory and free space). Returns "q4", "small" or "compact"."""
    packs = packs or {}
    opt = str(h3_option or "").strip().lower()
    if opt:
        return opt if opt in ("small", "q4") else "compact"
    try:
        pref = str((p.get_settings() or {}).get("h3_pack") or "auto").strip().lower()
    except Exception:                                              # noqa: BLE001
        pref = "auto"
    if pref == "full":
        return "compact"
    if pref in ("small", "q4") and pref in packs:
        return pref
    if not packs:
        return "compact"
    ram = _ram_gb(p) if ram is None else ram
    if needs is None:
        needs = _h3_needs(packs, over, today_need)
    return h3_default_pack(ram, free, needs)


def _h3_small_have(p) -> set:
    """install_components ids the small pack needs that are already on this Mac (files only)."""
    have = set()
    try:
        have = set(p.h3_installed_components())
    except Exception:                                              # noqa: BLE001
        pass
    if "h3_text" in have:
        have.add("h3_text_tok")
    try:
        roots = list(p._h3_model_roots())
    except Exception:                                              # noqa: BLE001
        roots = [Path(p.H3_MODELS)]
    for root in roots:
        root = Path(root)
        if (root / "h3-dit-q6" / ".small_pack_ok").is_file():
            have.add("h3_small_q6")
        if (root / "h3-small-pack" / "text-adapter" / "h3_text_adapter_gemma4_ltx25.safetensors").is_file():
            have.add("h3_small_text")
        if (root / "h3-small-pack" / "text-encoder-q4" / "text_encoder.safetensors").is_file():
            have.add("h3_compact_text")
        if all((root / "ddalcu-q8" / f).is_file() for f in ("tokenizer.json", "config.json")):
            have.add("h3_text_tok")
    try:
        if not p._deferred_missing(p._deferred_repo("gemma4_25")):
            have.add("gemma4_25")
    except Exception:                                              # noqa: BLE001
        pass
    return have


def h3_pack_sizes(p, ram: float) -> dict:
    """{"small": ..., "q4": ...}: the ready-made packs offered on this Mac, each with
    h3_small_sizes' fields (download / kept / peak disk with what is here subtracted). Compact
    shares nothing with LTX-2.5 (shared None, shared_bytes 0)."""
    out = {}
    q4 = h3_q4_sizes(p, ram)
    if q4:
        out["q4"] = q4
    small = h3_small_sizes(p, ram)
    if small:
        out["small"] = small
    return out


def h3_q4_sizes(p, ram: float) -> dict | None:
    """Compact's numbers for this Mac (install_components.json option "q4"), or None when it is
    not offered here (not hosted, or below its memory floor)."""
    try:
        import install_components as ic
        spec = next((o for o in (ic.load().get("options") or {}).get("h3_video", ()) if o.get("id") == "q4"), None)
        if not spec or not ic.option_hosted(spec):
            return None
        top = spec.get("max_ram_gb")
        if ram + 0.5 < float(spec.get("min_ram_gb") or 0) or (top is not None and ram - 0.5 > float(top)):
            return None
        t = ic.totals(spec["install"], have=_h3_small_have(p))
        out = {k: int(t[k]) for k in ("download_bytes", "kept_bytes", "peak_disk_bytes")}
        out.update(shared_bytes=0, shared_here=False, reader_bytes=0, shared=None)
        return out
    except Exception:                                              # noqa: BLE001
        return None


def h3_small_sizes(p, ram: float) -> dict | None:
    """The small pack's numbers for this Mac, from install_components.json with what is here
    subtracted; None when it is not offered here (not hosted, or the Mac is outside its memory
    range: 64 GB and up keep today's download).
      download_bytes / kept_bytes / peak_disk_bytes   on their own
      shared  the same with LTX-2.5's text reader already counted (it is ticked too), or None
              when that text reader is already on this Mac (then download_bytes has it out)
      shared_bytes  the text reader's own download (0 when it is here)"""
    try:
        import install_components as ic
        spec = next((o for o in (ic.load().get("options") or {}).get("h3_video", ()) if o.get("id") == "small"), None)
        if not spec or not ic.option_hosted(spec):
            return None
        if ram + 0.5 < float(spec.get("min_ram_gb") or 0) or ram - 0.5 > float(spec.get("max_ram_gb") or 1e9):
            return None
        have = _h3_small_have(p)
        kind = spec["install"]
        t = ic.totals(kind, have=have)
        out = {k: int(t[k]) for k in ("download_bytes", "kept_bytes", "peak_disk_bytes")}
        here = "gemma4_25" in have
        out["shared_bytes"] = 0 if here else int(ic.component("gemma4_25")["download_bytes"])
        out["shared_here"] = here
        out["reader_bytes"] = int(ic.component("gemma4_25")["download_bytes"])
        out["shared"] = None
        if not here:
            ts = ic.totals(kind, have=have | {"gemma4_25"})
            out["shared"] = {k: int(ts[k]) for k in ("download_bytes", "kept_bytes", "peak_disk_bytes")}
        return out
    except Exception:                                              # noqa: BLE001
        return None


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
    """The picture pack AND (picture-only installs) a usable text encoder (full Q8 encoder or
    Smallest's shared text adapter, via h3image_text). files_ok alone is true when the text side
    is missing, and checking h3_text_paths() alone would falsely fail a completed Smallest +
    MiniMax-H3-Image install."""
    if not p.h3image_paths()["files_ok"]:
        return False
    if _picture_plan(p) is None:
        return True
    try:
        fn = getattr(p, "h3image_text", None)
        return not (fn() if callable(fn) else p.h3_text_paths())["missing"]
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
        if action == "flux3":
            return _flux3_left(p)
        if action == "ideogram46":
            return _ideogram46_left(p)
        if action == "z_image":
            return _z_image_left(p)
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
        if action == "ace_music":
            ace = p.ace_status()
            return max(0, ace["download_bytes"] - ace["setup"].get("bytes_done", 0))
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
    Pictures, H3 video fetches the shared text encoder (except Compact "q4",
    which uses its own 4-bit encoder), so the encoder is not counted again
    under Pictures (otherwise video + pictures reads 172 GB while the button said 144 GB)."""
    left = remaining(p, action)
    if left is None or action != "pictures" or "h3" not in actions[:actions.index(action)]:
        return left
    try:
        opt_fn = getattr(p, "h3_app_install_option", None)
        if callable(opt_fn) and opt_fn() == "q4":
            return left
    except Exception:                                              # noqa: BLE001
        pass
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
        if action == "ace_music" and not p.ace_status()["listed"]:
            continue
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
        if action == "pictures" and status == "failed":
            items[-1]["error"] = getattr(p, "_h3image_dl_state", {}).get("error")
    return items


def _fast_first_rule(p):
    """The fit table's quick-first order for this Mac (model_fit.fast_first), or None."""
    try:
        return model_fit.fast_first(model_fit.table(getattr(p, "STATE_DIR", None)), _ram_gb(p))
    except Exception:                                              # noqa: BLE001
        return None


def fast_first_order(ids, rule):
    """Order downloads so a small picture model finishes first (z_image / flux3),
    then LTX-2.5, then Hailuo H3, while preserving any other choices' order."""
    ids = list(ids)
    if not rule:
        return ids
    order = rule.get("order")
    if isinstance(order, list) and order:
        rank = {k: i for i, k in enumerate(order)}
        ranked = [i for i in ids if i in rank]
        if len(ranked) > 1:
            ranked_sorted = sorted(ranked, key=lambda k: rank[k])
            it = iter(ranked_sorted)
            return [next(it) if i in rank else i for i in ids]
        return ids
    if rule.get("first") not in ids or rule.get("then") not in ids:
        return ids
    if ids.index(rule["first"]) < ids.index(rule["then"]):
        return ids
    ids.remove(rule["first"])
    ids.insert(ids.index(rule["then"]), rule["first"])
    return ids


def quote(p, ids, h3_option=None):
    ids = validate(ids)
    rule = _fast_first_rule(p)
    ids = fast_first_order(ids, rule)
    host = "mac" if _is_mac_app(p) else "pinokio"
    try:
        probe_drives = drives(p, RESERVE)
    except Exception:                                              # noqa: BLE001
        probe_drives = []
    free_for_rec = _best_free_bytes(probe_drives, host)
    cards, parts = catalog(p, free_bytes=free_for_rec, h3_option=h3_option, selected=ids)
    by_id = {c["id"]: c for c in cards}
    actions = list(dict.fromkeys(x for cid in ids if cid in by_id for x in by_id[cid]["parts"]))
    # The small pack shares LTX-2.5's text reader: ticked together it downloads once (with LTX).
    if parts.get("h3", {}).get("small") and "ltx" in actions and "h3" in actions:
        sh = int(parts["h3"].get("shared_bytes") or 0)
        parts["h3"] = dict(parts["h3"], bytes=max(0, parts["h3"]["bytes"] - sh),
                           disk=max(0, parts["h3"]["disk"] - sh), shared_applied=True)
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
                h3_upgrade_gb=ram_limit("h3.remake_high"), first_clip_gb=ram_limit("ltx.first_clip"),
                machine=fit["machine"], recommendation=fit["recommendation"], presets=fit["presets"],
                fit_version=fit["version"], makes=fit.get("makes", []),
                h3_offer=fit.get("h3_offer") or dict(first=False, recommended=False),
                # Under 48 GB with both video models chosen: the quick one downloads first.
                fast_first=rule,
                # A Hailuo H3 install that can move to Compact or Smallest: the Models page offers it.
                h3_switch=_safe_switch_plan(p),
                # What each download takes on the disk, so the screen can say which picks
                # still fit together as the person ticks (the server checks again on submit).
                part_disk={k: int(v.get("disk", 0)) for k, v in parts.items() if k != "destination"},
                reserve=RESERVE, runtime_shared=_runtime_shared(p),
                host=host, models_need=models_need, drives=drive_list,
                recommend=recommend(drive_list, models_need, host) if drive_list else dict(kind="none", id=None),
                items=progress_items(p, state, parts) if state.get("actions") else [])


SHOWN_FILE = "model_choices_shown.json"


def h3_offer_event(plan) -> dict:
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
            # Short of space nothing is pre-ticked (16 Dec 2026), so the closest set is not "recommended".
            "h3_recommended": "h3" in ((plan or {}).get("recommended_ids") or [])
                              and ((plan or {}).get("recommendation") or {}).get("kind") != "no_space",
            "h3_installed": bool(card.get("installed"))}


def shown_event(p, plan) -> bool:
    """`model_choices_shown` (29 Nov 2026): the first-run chooser opened, and how it
    offered Hailuo H3. Once per install for each distinct offer (a Mac that frees disk
    later and sees H3 become offerable sends a second one), never per tick. Returns
    True when an event was handed to analytics."""
    offer = h3_offer_event(plan)
    # 16 Dec 2026: no video model fits the free space on the drive the models are on now (the
    # chooser shows how much to free instead; a Mac app user may still pick another drive), so
    # the fleet shows how often that happens and whether people come back after freeing space
    # (a second event with False).
    rec = (plan or {}).get("recommendation") or {}
    offer["video_no_space"] = rec.get("kind") == "no_space" and bool(
        {"ltx", "h3", "ltx_q8"} & set(rec.get("ids") or []))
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
    if row_id == "ace_music":
        out.update(group="music", order=61, engine="ACE Music V1 Flash", estimated=True)
        if ram < ram_limit("ace.tight") and out["status"] == "fits":
            out["status"] = "tight"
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
        if card.get("engine"):
            # One card that stands for several versions (FLUX.3 [klein] 4 / 6 / 8-bit): the version
            # this Mac gets, not the table's generic name.
            card["fit_row"]["engine"] = card["engine"]
    rec = model_fit.recommend(t, cards, parts, ram, free, reserve=RESERVE, chip=_chip(p))
    rec_ids = [i for i in rec["ids"] if not next((c for c in cards if c["id"] == i), {}).get("installed")] \
        if rec["kind"] in ("set", "no_space") else []
    for card in cards:
        card["recommended"] = card["id"] in rec["ids"]
    return dict(machine=machine, recommendation=rec, recommended_ids=rec_ids, version=t.get("version"),
                makes=model_fit.makes(t, cards, ram), h3_offer=h3_offer(t, cards, ram, _chip(p), rec, parts),
                presets=model_fit.presets(t, cards, parts, ram, free, reserve=RESERVE,
                                          recommended=rec_ids if rec["kind"] == "set" else []))


# What a 100 Mbps line takes, the speed every download estimate in the app quotes
# (install_plan.QUOTED_MBPS); the real speed and time left show once it runs.
QUOTE_MBPS = 100


def h3_offer(t, cards, ram, chip, rec, parts=None):
    """Everything the first-run screen and the Models page say about Hailuo H3 on this Mac,
    from one place, so both screens show the same order and the same numbers.
      first        shown first and highlighted (it runs here; free space does not matter)
      recommended  the fit table's set for this Mac starts with it (pre-ticked when it fits)
      bytes        what still downloads, need_free_bytes the free space setup needs, and
                   kept_bytes what stays once set up. All come from
                   the card, i.e. the fetcher's own file list (scripts/pinokio/h3_app_fetch.py,
                   held equal to install_components.json): a smaller H3 pack changes them
                   there and every screen follows.
      download_s   seconds at QUOTE_MBPS
      time         a 5-second Draft clip on this Mac or the nearest weaker measured one
                   (few=True: from fewer than 5 Macs), None when no such Mac exists
      slow_chip    16 GB with an M1-M4 base chip: say clips take a while here"""
    card = next((c for c in cards if c["id"] == "h3"), None)
    first = model_fit.h3_runs(t, cards, ram)
    if not card or not first:
        return dict(first=False, recommended=False)
    left = int(card.get("bytes") or 0)
    # Free space it needs: the same need_disk the chooser enforces before it lets this download
    # start (card_fit: the fetcher's download + compact-build room, the app's runtime and the
    # RESERVE kept free for macOS), so the number shown is the number that gates. kept_bytes is
    # what stays once the build copy is cleared (install_components.json "after").
    need = int(card.get("need_disk") or 0)
    return dict(first=True, need_free_bytes=need or None, recommended=rec.get("kind") in ("set", "installed") and "h3" in (rec.get("ids") or []),
                installed=bool(card.get("installed")), bytes=left,
                kept_bytes=int(card.get("kept_bytes") or 0) or None,
                download_s=int(left * 8 / (QUOTE_MBPS * 1e6)) if left else 0, mbps=QUOTE_MBPS,
                time=model_fit.time_for(t, "h3", chip, ram),
                slow_chip=ram < ram_limit("h3.slow_chip") and model_fit.older_base_chip(chip),
                **h3_options(card, ram))


def h3_options(card, ram):
    """The Hailuo H3 download choices for this Mac (install_components.json "options"), each
    with its honest numbers: the card's live ones (what is left on THIS Mac, the free space the
    chooser enforces) moved by the manifest's difference from today's download, so nothing is
    typed and a hosted pack shows its own sizes the day it is added. Not-hosted options never
    appear.
      options  [{id, download_bytes, download_s, need_free_bytes, kept_bytes, disk_bytes, runs,
                 min_ram_gb, setting, same_speed, shared}]
      best     the one pre-selected and marked "Best for this Mac": h3_default_pack, from this
               Mac's memory AND free space (the card's h3_default)
    The ready-made packs (Compact "q4", Smallest "small") are sized from their own components
    (h3_pack_sizes, via the card's pack_opts); Smallest's `shared` = its numbers when LTX-2.5 is
    ticked in the same download (they share the text reader), None when that reader is already
    here. same_speed: the measured per-chip clip times hold for it (today's download; both packs
    run the same Q6 video model, which denoises at the same speed: fit pass, 30 Nov 2026).
    Owner, 29-30 Nov 2026: best one pre-selected, the others selectable, only what this Mac
    truly cannot run is disabled (with its reason)."""
    try:
        import install_components
        opts = install_components.options("h3_video")
    except Exception:                                              # noqa: BLE001
        return dict(options=[], best="compact")
    base = next((o for o in opts if o["id"] == "compact"), None)
    if not base:
        return dict(options=[], best="compact")
    ready_made = card.get("h3_pack") in ("small", "q4")
    cmp_ = card.get("compact") or {}
    left = int((cmp_.get("bytes") if ready_made else card.get("bytes")) or 0)
    need = int((cmp_.get("need_disk") if ready_made else card.get("need_disk")) or 0)
    kept = int((cmp_.get("kept") if ready_made else card.get("kept_bytes")) or 0) or left
    disk = int((cmp_.get("disk") if ready_made else card.get("part_disk")) or 0)
    secs = lambda b: int(b * 8 / (QUOTE_MBPS * 1e6)) if b else 0   # noqa: E731
    pack_opts = card.get("pack_opts") or ({"small": card["small_opt"]} if card.get("small_opt") else {})
    out = []
    for o in opts:
        floor = o.get("min_ram_gb") or 0
        top = o.get("max_ram_gb")
        runs = ram + 0.5 >= floor and (top is None or ram - 0.5 <= top)
        if o["id"] in ("small", "q4"):
            so = pack_opts.get(o["id"])
            if not so:
                continue            # not offered on this Mac (memory range, or H3 already here)
            out.append(dict(id=o["id"], label=o["label"], runs=runs, min_ram_gb=floor or None,
                            download_bytes=so["download_bytes"], download_s=so.get("download_s", 0),
                            need_free_bytes=so.get("need_free_bytes") or None,
                            kept_bytes=so["kept_bytes"] or None, disk_bytes=so["disk_bytes"],
                            setting=o.get("setting") or {}, same_speed=True,
                            shared=so.get("shared"), text_reader=so.get("text_reader")))
            continue
        dl = max(0, left + o["download_bytes"] - base["download_bytes"])
        nf = max(0, need + o["peak_disk_bytes"] - base["peak_disk_bytes"]) or None
        out.append(dict(id=o["id"], label=o["label"], runs=runs, min_ram_gb=floor or None,
                        download_bytes=dl, download_s=secs(dl), need_free_bytes=nf,
                        kept_bytes=max(0, kept + o["kept_bytes"] - base["kept_bytes"]) or None,
                        disk_bytes=max(0, disk + o["peak_disk_bytes"] - base["peak_disk_bytes"]),
                        setting=o.get("setting") or {}, same_speed=o["id"] == "compact", shared=None))
    ids = {o["id"] for o in out if o["runs"]}
    best = card.get("h3_default") if card.get("h3_default") in ids else "compact"
    return dict(options=out, best=best)


def h3_small_switch_plan(p, target: str = "small") -> dict | None:
    """A Mac with one Hailuo H3 install moving to a ready-made pack (target "small" = Smallest,
    "q4" = Compact), for the Models page: the panel's own answer (h3_small_switch_status, the same
    as GET /h3/small-switch?target=...), or None when that move is not offered here.

    Before the target pack is downloaded every old file is held ("small_not_ready"), so the
    panel's frees_bytes is 0. frees_after_bytes is what the removal will give back once it is
    ready: the items that have no other reason to stay, each measured by the panel (clone and
    hard-link aware). After the download, frees_bytes is the number."""
    fn = getattr(p, "h3_small_switch_status", None)
    if not callable(fn):
        return None
    try:
        st = fn(target=target)
    except TypeError:                                              # an older panel: small only
        if target != "small":
            return None
        st = fn()
    if not isinstance(st, dict) or not st.get("offered"):
        return None
    st = dict(st, target=target)
    items = list(st.get("items") or [])
    if st.get("small_ready"):
        after = int(st.get("frees_bytes") or 0)
    else:
        why = getattr(p, "_h3_switch_keep_reason", None)
        after = 0
        for it in items:
            code = it.get("keep_code")
            if code == "small_not_ready" and callable(why):
                try:
                    code = why(it.get("id"), True, target)[0]
                except TypeError:
                    code = why(it.get("id"), True)[0]
                except Exception:                                  # noqa: BLE001
                    code = "unknown"
            if code in (None, ""):
                after += int(it.get("frees_bytes") or 0)
    st["frees_after_bytes"] = after
    # What the disk ends up with once both steps are done: the old files out, the new pack in.
    left = int(((st.get("download") or {}).get("remaining_bytes")) or 0)
    st["net_frees_bytes"] = max(0, after - left)
    return st


def h3_switch_plans(p) -> dict | None:
    """Every pack move offered on this Mac: {"targets": {"q4": plan, "small": plan}} (only the
    offered ones), None when there is none. The pack already rendering is never a target."""
    try:
        current = p.h3_pack_choice()
    except Exception:                                              # noqa: BLE001
        current = None
    out = {}
    for t in ("q4", "small"):
        if t == current:
            continue
        try:
            plan = h3_small_switch_plan(p, t)
        except Exception:                                          # noqa: BLE001
            plan = None
        if plan:
            out[t] = plan
    return {"targets": out, "current": current} if out else None


def _safe_switch_plan(p):
    try:
        return h3_switch_plans(p)
    except Exception:                                              # noqa: BLE001
        return None


def h3_option_setting(option: str, ram: float) -> dict:
    """The settings a chosen Hailuo H3 option asks for (Full quality: render with the kept
    full-precision master), {} when it is Compact, unknown or beyond this Mac's memory."""
    try:
        import install_components
        for o in install_components.options("h3_video"):
            top = o.get("max_ram_gb")
            if o["id"] == option and ram + 0.5 >= (o.get("min_ram_gb") or 0) and (top is None or ram - 0.5 <= top):
                return dict(o.get("setting") or {})
    except Exception:                                              # noqa: BLE001
        pass
    return {}


def ace_refusal(p):
    refusal = p.licence_refusal_for("ace_music")
    if refusal:
        return 451, refusal
    if not p.ace_status()["listed"]:
        return 403, {"error_code": "selection"}


def submit(p, ids, skip=False, append=False, h3_option=None):
    ids = validate(ids)
    if skip:
        ids = []
    if "ace_music" in ids:
        refusal = ace_refusal(p)
        if refusal:
            return refusal
    with LOCK:
        if RUNNING.locked():
            return 409, {"error_code": "busy"}
        plan = quote(p, ids, h3_option=h3_option)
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
            + ([p.IDEOGRAM46_LICENCE_KEY] if "ideogram46" in ids and hasattr(p, "IDEOGRAM46_LICENCE_KEY") else [])
            + (["flux3"] if "flux3" in ids else [])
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
        offer = h3_offer_event(plan)
        p._analytics_capture("model_choices", {"choice_schema": 1, "choice_action": "skip" if skip else "continue",
                                              **{"choice_" + key: key in ids for key in IDS},
                                              "h3_offered": offer["h3_offered"],
                                              "h3_recommended": offer["h3_recommended"],
                                              "choice_fast_first": bool(plan.get("fast_first")) and len(plan["actions"]) > 1
                                              and "ltx" in plan["actions"] and "h3" in plan["actions"]
                                              and plan["actions"].index("ltx") < plan["actions"].index("h3")})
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
    if target in ("flux2", "flux3", "z_image") and _flux2_status().get("active"):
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


def _skip_withdrawn_ace(p, state):
    """Remove only the withdrawn download from the plan, leaving its files alone."""
    actions = state.get("actions") or []
    if "ace_music" not in actions or p.ace_status()["listed"]:
        return False
    index = actions.index("ace_music")
    state["selected"] = [a for a in (state.get("selected") or []) if a != "ace_music"]
    actions.remove("ace_music")
    for key in ("item_states", "totals"):
        (state.get(key) or {}).pop("ace_music", None)
    if state.get("current") == "ace_music":
        state["current"] = actions[index] if index < len(actions) else None
    return True


def run(p, state):
    global _ACTIVE_MODEL
    try:
        actions = state["actions"] = list(state.get("actions") or [])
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
                if action == "ace_music" and _skip_withdrawn_ace(p, state):
                    save(p, state)
                    continue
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
                # The installer can learn of a withdrawal after the queue has started.
                if action == "ace_music" and _skip_withdrawn_ace(p, state):
                    _PAUSE_MODELS.discard(action)
                elif PAUSE.is_set() or action in _PAUSE_MODELS:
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
        if model == "ace_music":
            refusal = p.licence_refusal_for("ace_music")
            if refusal:
                return 451, refusal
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
        if model == "ace_music":
            refusal = ace_refusal(p)
            if refusal:
                return refusal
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
        if _skip_withdrawn_ace(p, state):
            if not actions:
                state.update(state="done", current=None)
                save(p, state)
                return 202, {"ok": True}
        elif "ace_music" in actions and (state.get("item_states") or {}).get("ace_music") != "done":
            refusal = p.licence_refusal_for("ace_music")
            if refusal:
                return 451, refusal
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
    if model in ("flux2", "flux3", "z_image"):
        try:
            from scripts import hf_source                          # noqa: PLC0415
            repo = (_flux2_repo_id(p) if model == "flux2"
                    else _z_image_repo_id(p) if model == "z_image"
                    else _flux3_repo(p))
            return int(hf_source.hub_repair_clean(repo, _flux2_hub_root(p)))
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
        if target == "ace_music":
            refusal = ace_refusal(p)
            if refusal:
                return refusal
        # Repair must not become a second, unlicensed route to a new model.
        licence = {"ltx": "ltx", "ltx_q8": "ltx", "h3": "h3", "pictures": getattr(p, "H3IMAGE_LICENCE_KEY", "h3"),
                   "flux3": "flux3", "music": "yue2"}.get(target)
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
    return {"ltx": ltx, "flux2": _flux2_stop, "flux3": _flux2_stop,
            "ideogram46": getattr(p, "_ideogram46_install_stop", lambda: None),
            "z_image": _flux2_stop,
            "h3": p.h3_app_install_stop,
            "pictures": p.h3image_install_stop, "music": p.music_install_stop,
            "ace_music": lambda: p.ace_install_stop(),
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
        "flux3": (lambda: _flux3_start(p), lambda: "done" if _flux3_installed(p) else install_state(_flux2_status)),
        "ideogram46": (lambda: _ideogram46_start(p), lambda: "done" if _ideogram46_installed(p) else
                       "running" if getattr(p, "_i46_dl_state", {}).get("status") == "downloading" else "failed"),
        "z_image": (lambda: _z_image_start(p), lambda: "done" if _z_image_installed(p) else install_state(_flux2_status)),
        "h3": (h3_start, lambda: "done" if _h3_usable(p) else install_state(p.h3_app_install_status)),
        "pictures": (picture_start, lambda: "done" if _pictures_done(p) else
                     "running" if p._h3image_dl_state.get("status") in ("downloading", "building") else "failed"),
        "ace_music": (lambda: p.ace_install_start(), lambda: install_state(lambda: p.ace_status()["setup"])),
        "music": (p.music_install_start, lambda: "done" if (not p.music_paths()["missing"]) else install_state(p.music_install_status)),
        "voice": (p.speech_install_start, lambda: "done" if p.speech_status()["available"] else install_state(p.speech_install_status)),
        "ltx_q8": (lambda: _q8_start(p), lambda: _q8_state(p)),
    }
