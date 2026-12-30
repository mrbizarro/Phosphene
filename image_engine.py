"""Image generation engines for the Agentic Flows planner.

The director-collaboration loop:

  1. Agent plans a multi-shot piece in plain text.
  2. Agent calls `generate_shot_images(shot_label, prompt, n=4)` per shot.
     Each call returns a list of candidate PNGs saved on disk.
  3. UI renders the candidates as a thumbnail grid in the tool-result
     card. User clicks the best one — that POSTs to
     `/agent/sessions/<id>/anchors/select` which records the choice in
     `session.tool_state["selected_anchors"]`.
  4. User types "render". Agent reads the selected anchors and submits
     i2v shots with each anchor as `ref_image_path`. The video model
     fills the motion between known frames; the look is locked.

This module is the dispatch layer. Four backends ship today:

  - **mock** — flat-colored PNGs drawn with PIL. Zero deps beyond what
    LTX already needs. Used for testing the UX without spending API
    credits and as a fallback when no API key is set.
  - **bfl**  — Black Forest Labs (api.bfl.ml). Async submit + poll.
    Requires `bfl_api_key`. Models: flux-dev (cheap, 25 steps),
    flux-pro (better, slower), flux-schnell (4 steps, fastest).
  - **mflux** — fully-local Mac generation via filipstrand/mflux. Now
    multi-family: mflux 0.17.x ships per-family CLI commands
    (`mflux-generate-flux2`, `mflux-generate-z-image-turbo`,
    `mflux-generate-fibo`, `mflux-generate-qwen`, `mflux-generate-kontext`)
    in addition to the legacy `mflux-generate` (flux1-only). We auto-detect
    the family from the model id and call the right binary, with
    per-family step / guidance defaults so users who just pick a model
    don't have to know it needs 4 steps vs 25.
  - **hidream** — fully-local HiDream-O1-Image-Dev (8B Qwen3-VL-based unified
    pixel-patch transformer, MIT). Lives in its own venv outside Phosphene
    at ``$HIDREAM_LAB_DIR`` (defaults to ``~/HIDREAM-O1-MLX-LAB-active``).
    Subprocess pattern, mirrors
    mflux. Default **BF16** (~16 GB working set, 1024×1024 in ~67s) —
    matches upstream's master-weight precision and is the only precision
    that doesn't show patch-grid artifacts in flat regions. Q8/Q6 work
    at square 2048×2048 but exhibit visible 32-px grid artifacts at
    non-square trained dims. Q4 ships dark (brightness collapse).
    **Supports HiDream's native edit + multi-ref**: K=1 instruction edits
    ("change the white jacket to red") preserve scene+pose+identity;
    K=2-3 subject-driven personalization composes multiple references
    into a new scene. Edit requires BF16 (quant breaks ref attention).

  Recommended defaults (May 2026):
    - **Comfortable+ (32 GB+)**  → `Runpod/FLUX.2-klein-4B-mflux-4bit`
      via `mflux-generate-flux2`, 4 steps, guidance 1.0. Apache 2.0,
      ~4.3 GB on disk, 4 candidates per shot in 50-75 s.
    - **Compact (16-32 GB)**     → `filipstrand/Z-Image-Turbo-mflux-4bit`
      via `mflux-generate-z-image-turbo`, 9 steps, guidance 0.0.
      Apache 2.0, ~5.9 GB on disk.

See `docs/IMAGE_GEN_RESEARCH_2026-05.md` for the full landscape and
tier-aware default table.
"""

from __future__ import annotations

from ram_limits import ram_limit
import errno
import json
import math
import os
import random
import re
import subprocess
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import asdict, dataclass, field
from pathlib import Path

import image_diagnostics

_DIAGNOSTIC_BEGIN = None
_MFLUX_STALL_SECONDS = 1800.0
_MFLUX_WATCHDOG_POLL = 15.0

import distribution as _dist   # Pinokio vs the Mac app wording


# Active-subprocess registry — every image engine that spawns a Popen
# registers it here so the panel's /stop endpoint can terminate the
# whole tree. Without this the Stop button only killed the LTX video
# HELPER and image generations ran to completion. Engines must:
#   1. Spawn with `start_new_session=True` so kill cascades to the
#      child's process group (mflux + Metal spawn helpers).
#   2. Call `_register_active_proc(proc)` immediately after Popen.
#   3. Wrap the wait in try/finally and `_unregister_active_proc(proc)`
#      in the finally — so a normal exit doesn't leave a stale entry.
_ACTIVE_PROC_LOCK = threading.Lock()
_ACTIVE_PROCS: set = set()  # set[subprocess.Popen]
_STOPPED_PIDS: set[int] = set()


def _clean_subprocess_env() -> dict:
    """os.environ.copy() with macOS Malloc* debug vars stripped.

    Pinokio's launcher (and some macOS dev tools) export Malloc* env
    vars — most commonly an empty/zero MallocStackLogging or
    MallocStackLoggingNoCompact. Subprocesses inherit those, and each
    child prints "MallocStackLogging: can't turn off malloc stack
    logging because it was not enabled" to stderr on exit. With the
    HiDream / mflux lab spawning 50+ Python subprocesses per request
    (HF download workers + the generation process + helpers), that
    flooded the terminal. Stripping the Malloc* vars makes the
    warning go away cleanly — those vars are only useful if you're
    actively profiling with Instruments, and we never are.
    """
    import os as _os
    env = _os.environ.copy()
    for key in list(env.keys()):
        if key.startswith("Malloc"):
            del env[key]
    # Small Macs (<= image.no_cache_max_ram_gb): MLX buffer cache off in every image worker
    # we spawn, including scripts we do not own (H3 engine, Pro pack, HiDream lab, mflux).
    try:
        import image_cache_policy
        image_cache_policy.child_env(env)
    except Exception:  # noqa: BLE001 - the policy never blocks a render
        pass
    return env


def _hf_hub_root(env: "dict | None" = None) -> Path:
    """The Hub cache root the mflux subprocess will resolve, from ITS env —
    HF_HUB_CACHE, else HF_HOME/hub, else ~/.cache/huggingface/hub, the
    order huggingface_hub itself uses."""
    import os as _os
    src = env if env is not None else _os.environ
    explicit = src.get("HF_HUB_CACHE") or src.get("HUGGINGFACE_HUB_CACHE")
    if explicit:
        return Path(explicit).expanduser()
    home = src.get("HF_HOME")
    if home:
        return Path(home).expanduser() / "hub"
    return Path.home() / ".cache" / "huggingface" / "hub"


def _is_hf_repo_id(value) -> bool:
    # mflux's own test for "this is a Hub id, not a path": exactly one slash
    # and no path prefix.
    s = str(value or "")
    return ("/" in s and s.count("/") == 1
            and not s.startswith(("./", "../", "~/", "/")))


def hf_repo_partial_download(repo_id: str, env: "dict | None" = None) -> "dict | None":
    """Report an interrupted download of `repo_id` in the Hub cache, or None.

    huggingface_hub streams each file to `blobs/<sha>.incomplete` and renames
    it on completion, so a leftover `.incomplete` is the one unambiguous sign
    that a download stopped partway. #73: 38 of 54 GB had landed, 14 files
    were still `.incomplete`, the panel reported the engine ready and every
    image generation died in mflux's weight loader.
    """
    repo_dir = _hf_hub_root(env) / ("models--" + repo_id.replace("/", "--"))
    blobs = repo_dir / "blobs"
    if not blobs.is_dir():
        return None
    try:
        entries = list(blobs.iterdir())
    except OSError:
        return None
    partial = [p for p in entries if p.name.endswith(".incomplete")]
    # An `.incomplete` whose finished blob is ALREADY here is litter: the file
    # was fetched again and completed under its real name, and huggingface_hub
    # never goes back for the leftover. Counting it kept a COMPLETE download
    # "partial" forever — the repair found nothing to fetch, the size never
    # moved, and the panel said "stuck at 4.6 GB" about a 4.6 GB model (fleet,
    # FLUX.2 klein, 14 renders on 3 installs).
    names = {p.name for p in entries}
    live = []
    for p in partial:
        if p.name[: -len(".incomplete")] in names:
            try:
                p.unlink()
                continue
            except OSError:
                pass
        live.append(p)
    partial = live
    if not partial:
        return None
    total = 0
    for p in entries:
        try:
            if p.is_file():
                total += p.stat().st_size
        except OSError:
            pass
    return {"incomplete": len(partial), "on_disk_gb": round(total / 1e9, 1),
            "repo_dir": repo_dir}


def clear_download_litter(repo_id: str, env: "dict | None", before: float) -> int:
    """Delete `.incomplete` blobs untouched since `before`; returns how many.

    Call ONLY after an engine run on this repo exited 0: the model loaded, so
    every file this revision needs is complete, and a leftover the run never
    touched belongs to no file it wants (an older revision, a renamed file).
    Left alone, it keeps hf_repo_partial_download() reporting the model as
    unfinished forever (fleet: "stuck at 4.6 GB" about a 4.6 GB model). The
    mtime guard keeps a download another process is running right now."""
    blobs = _hf_hub_root(env) / ("models--" + str(repo_id).replace("/", "--")) / "blobs"
    n = 0
    try:
        entries = list(blobs.iterdir())
    except OSError:
        return 0
    for p in entries:
        if not p.name.endswith(".incomplete"):
            continue
        try:
            if p.stat().st_mtime < before:
                p.unlink()
                n += 1
        except OSError:
            pass
    if n:
        _REPAIR_MEMO.pop(str(repo_id), None)
    return n


def download_progress_step(prev_gb: float, now_gb: float) -> "tuple[bool, str | None]":
    """One 15-second sample of a model download folder: (moved, log line).

    `moved` is any change of more than 1 MB either way - a download that
    restarts an unfinished file is alive. huggingface_hub's Xet downloader
    (hf_xet, which every repo uploaded since 2025 uses) cannot resume: it
    truncates the file's `.incomplete` to 0 and fetches it again, so the
    folder SHRINKS when a retry starts. -1 means the folder does not exist."""
    if now_gb < 0.0:
        return False, None
    if prev_gb < 0.0:
        return now_gb > 0.001, None             # the folder appeared: alive, nothing to compare
    if now_gb > prev_gb + 0.001:
        return True, f"[download] model weights: {now_gb:.1f} GB"
    if now_gb < prev_gb - 0.001:
        return True, (f"[download] an unfinished file is being fetched again from "
                      f"its start (the Hugging Face downloader cannot resume it), "
                      f"so the model folder dropped to {now_gb:.1f} GB")
    return False, None


def _download_stopped_note(repo_id, env, cause: str = "") -> "str | None":
    """The first line of an engine failure whose model download is unfinished,
    or None. Names the model, how far it got and the engine's own last line,
    and says the next Generate continues it (it does - the repair is never
    refused, see repair_partial_hf_download)."""
    if not _is_hf_repo_id(repo_id):
        return None
    try:
        info = hf_repo_partial_download(str(repo_id), env)
    except Exception:  # noqa: BLE001
        info = None
    if not info:
        return None
    why = f" The engine's last line: {cause[:220]}." if cause else ""
    return (f"The model download for {repo_id} stopped at "
            f"{float(info.get('on_disk_gb') or 0.0):.1f} GB before it finished "
            f"({info.get('incomplete')} file(s) unfinished).{why} Generate again to "
            f"continue it; if it stops again, check the network and free disk space.")


def _hub_unreachable_note(repo_id, cause: str = "") -> "str | None":
    """The first line of an engine failure whose model could not be fetched
    from Hugging Face because the network failed, or None.

    Fleet, hotfix H10 (16 Nov 2026): Macs in mainland China failed every image
    as "mflux-generate-flux2 failed (exit 1) on batch of 1 seeds; last line:
    huggingface_hub...LocalEntryNotFoundError" - nothing on disk yet, so the
    unfinished-download note never fired, and the user was told nothing."""
    c = str(cause or "")
    low = c.lower()
    if "huggingface" not in low and "hf_hub" not in low:
        return None
    if not ("localentrynotfound" in low or "connect" in low or "timed out" in low
            or "timeout" in low or "nodename nor servname" in low
            or "network is unreachable" in low or "internet connection" in low):
        return None
    model = f" {repo_id}" if _is_hf_repo_id(repo_id) else " this model"
    return (f"Phosphene could not download{model} from Hugging Face: this Mac could "
            f"not reach huggingface.co. The model is needed once and kept afterwards. "
            f"Check that this Mac is online and can open huggingface.co (in some "
            f"countries it is blocked and needs a VPN), then Generate again. "
            f"The engine's last line: {c[:220]}.")


def _hf_source_mod():
    """scripts/hf_source.py (the China mirror rule), or None when it is missing."""
    import importlib
    try:
        return importlib.import_module("scripts.hf_source")
    except ImportError:
        pass
    import sys as _sys
    here = Path(__file__).resolve().parent / "scripts"
    if here.is_dir() and str(here) not in _sys.path:
        _sys.path.insert(0, str(here))
    try:
        return importlib.import_module("hf_source")
    except ImportError:
        return None


def mirror_seed_hub(repo_id, env: dict, on_log=None) -> bool:
    """China (5.0.76, owner-approved 20 Nov 2026). Fleet H10: Macs in mainland China failed
    every picture because the engine could not reach huggingface.co. When this session
    cannot reach it and the model is on the checked list (scripts/hf_mirror_catalog.json:
    every file's size and SHA-256 taken from Hugging Face at a pinned commit), fetch the
    model from the China mirror into the Hugging Face cache first, verify every file, and
    run the engine offline (HF_HUB_OFFLINE=1 in its env). Returns True when the engine runs
    offline on the mirror's verified copy. A model that is not on the list is left to the
    engine (it fails with the "could not reach huggingface.co" note, as before)."""
    hs = _hf_source_mod()
    if hs is None or not _is_hf_repo_id(repo_id) or not hs.mirror_base() or hs.mode() == "hf":
        return False
    if not hs.use_mirror():
        return False
    hub = _hf_hub_root(env)

    def say(msg):
        if on_log is not None:
            try:
                on_log(f"[download] {msg}")
            except Exception:  # noqa: BLE001
                pass

    if not hs.catalog_repo(repo_id):
        say(hs.not_there_line(repo_id))
        return False
    # Always through the seed: it checks every blob's bytes once (also blobs already in the
    # cache) and downloads only what is missing or wrong.
    last = {"pct": -10}

    def prog(done, total):
        pct = int(done * 100 / max(1, total))
        if pct >= last["pct"] + 10:
            last["pct"] = pct
            say(f"{repo_id}: {done / 1e9:.1f} of {total / 1e9:.1f} GB from {hs.source_name()}")
    try:
        hs.seed_hub_cache(repo_id, hub, log=say, progress=prog)
    except Exception as e:  # noqa: BLE001
        raise RuntimeError(
            f"Phosphene could not download {repo_id} from {hs.source_name()}: "
            f"{str(e)[:200]}. What is downloaded is kept; Generate again to continue.") from e
    say(f"{repo_id}: every file checked against Hugging Face's checksums.")
    env["HF_HUB_OFFLINE"] = "1"
    return True


_REPAIR_MEMO: dict = {}   # repo_id -> on_disk_gb at the last repair attempt


def repair_partial_hf_download(repo_id: str, env: "dict | None" = None) -> "dict | None":
    """Make an interrupted download resume instead of crash.

    mflux resolves a Hub id cached-first, and its completeness test only
    asks whether every file pattern has SOME match — a snapshot missing 14
    of its transformer shards passes, mflux loads the shards it finds and
    dies in WeightLoader, and snapshot_download (the only thing that would
    resume the `.incomplete` blobs) is never called. Removing `snapshots/`
    — a tree of symlinks; every finished blob stays where it is — makes the
    cached rule fail, so mflux's own download rule runs: it re-links each
    blob that is already complete and resumes the rest. Returns the partial
    report when a repair was made, None when nothing was needed.
    """
    import shutil as _shutil
    info = hf_repo_partial_download(repo_id, env)
    if not info:
        _REPAIR_MEMO.pop(str(repo_id), None)
        return None
    # 4.19.18 (fleet, incident fw-20261102-1838): this used to REFUSE the
    # render when the size had not moved since the previous repair ("The
    # download for X is stuck at N GB - it did not grow on the last try") and
    # it never forgot that verdict, so every later Generate in the same panel
    # session failed in under a second without trying the download at all,
    # while the message told the user to "Generate again to resume it". One
    # M2 Max hit it 16 times on Ideogram 4 (16.7 -> 23.3 -> 30.1 GB): the
    # download only moved after a panel restart cleared the memo. Two facts
    # made the verdict wrong in the first place:
    #   - a pass that was Stopped (or killed) before the downloader wrote a
    #     byte is not a stalled download; cancelled jobs are not even reported;
    #   - the Hub's Xet downloader (hf_xet, every repo uploaded since 2025)
    #     cannot resume: it truncates an unfinished `.incomplete` to 0 and
    #     fetches that file again, so the folder's size is not a progress
    #     meter (measured on cocktailpeanut/ideogram-4-fp8: 58.7 MB -> 0 ->
    #     the whole file).
    # So a repair is never refused before it runs. The run itself says what
    # went wrong: a network or disk error from the engine, and, when it
    # exits with the download unfinished, `_download_stopped_note` names the
    # download on the error's first line.
    # Leftover `.incomplete` files that belong to no file this revision
    # needs used to be deleted here when the previous pass had re-linked
    # `snapshots/`. That proves only that the pass reached the Hub and
    # finished ONE file: a Stop after the first small file, or a blocked Xet
    # server, deleted partials the model still needed, the cache then read
    # complete, and mflux crashed in its weight loader on every render (#73).
    # Only a render that SUCCEEDED proves the download is whole; the litter
    # is cleared there (clear_download_litter, called by _generate_mflux).
    on_disk = round(float(info.get("on_disk_gb") or 0.0), 2)
    import time as _time
    _REPAIR_MEMO[str(repo_id)] = (on_disk, _time.time())
    snaps = info["repo_dir"] / "snapshots"
    if snaps.is_dir():
        _shutil.rmtree(snaps, ignore_errors=True)
    return info


class ImageJobCancelled(RuntimeError):
    """Raised when an image-generation subprocess is killed by /stop.

    Distinguishable from a real engine failure so the queue worker can
    mark the job 'cancelled' instead of 'failed'.
    """


# Set by the panel: "has Stop been pressed for the queue job this thread is
# running?" None outside the panel (tests, scripts) = never cancelled.
_CANCEL_CHECK = None
# Set by the panel. CLOSING: the app is quitting, so no new picture process may outlive it. _PROC_WATCH(procs) is told
# every time a picture process starts or ends, so the panel can leave the note its next start cleans up from.
CLOSING = False
_PROC_WATCH = None


def _tell_proc_watch() -> None:
    watch = _PROC_WATCH
    if watch is None:
        return
    try:
        watch(snapshot_active_image_procs())
    except Exception:        # noqa: BLE001 - bookkeeping never breaks a render
        pass


def _register_active_proc(proc) -> None:
    """Publish a fresh Popen where /stop looks, then honour a Stop that came
    first.

    THE ORDER IS THE FIX (same shape as the panel's _register_job_pgid). Stop
    sets the job's cancel flag and then reads this registry; this adds to the
    registry and then reads the flag. Whichever runs first, the other sees it:
    Stop finds the process and kills it, or this finds the flag and kills the
    process itself. Before, a Stop during the image job's preflight found no
    process to kill, and the engine started anyway and published its image."""
    with _ACTIVE_PROC_LOCK:
        _ACTIVE_PROCS.add(proc)
    _tell_proc_watch()
    check = _CANCEL_CHECK
    try:
        cancelled = bool(check and check())
    except Exception:        # noqa: BLE001
        cancelled = False
    # 23 Dec: a picture that started in the second Phosphene was closing was missed by the exit hook, kept 29 GB with
    # nobody waiting for it, and swap filled the disk. Registered first, read second: one of the two always sees it.
    cancelled = cancelled or CLOSING
    if cancelled:
        import os
        import signal
        try:
            os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
        except (ProcessLookupError, PermissionError, OSError):
            try:
                proc.kill()
            except Exception:        # noqa: BLE001
                pass
        try:
            proc.wait(timeout=5)
        except Exception:        # noqa: BLE001
            pass
        _unregister_active_proc(proc)
        raise ImageJobCancelled("image engine stopped before it started (Stop)")


def _unregister_active_proc(proc) -> None:
    with _ACTIVE_PROC_LOCK:
        _ACTIVE_PROCS.discard(proc)
    _tell_proc_watch()


def _consume_stopped_pid(pid: int | None) -> bool:
    if pid is None:
        return False
    with _ACTIVE_PROC_LOCK:
        if pid in _STOPPED_PIDS:
            _STOPPED_PIDS.discard(pid)
            return True
    return False


def snapshot_active_image_procs() -> list:
    """Return a snapshot of currently registered image subprocesses."""
    with _ACTIVE_PROC_LOCK:
        return list(_ACTIVE_PROCS)


def kill_active_image_procs(procs: list | None = None) -> int:
    """Terminate in-flight image subprocesses.

    Returns the number of processes signaled. Called from the panel's
    `stop_current_job` so /stop covers both video (HELPER) and image
    (these) generation paths uniformly. When `procs` is supplied (snapshotted
    under LOCK alongside cancel_requested), only those processes are signaled
    so a successor job cannot be hit by a stale /stop (H70).

    Sends SIGTERM to each proc's whole process group (which is why the
    Popens use `start_new_session=True`). Caller is responsible for
    handling the resulting RC/cancellation in the engine wrapper.
    """
    import os
    import signal
    if procs is None:
        with _ACTIVE_PROC_LOCK:
            procs = list(_ACTIVE_PROCS)
    else:
        procs = list(procs)
    killed = 0
    for p in procs:
        pid = getattr(p, "pid", None)
        if pid is not None and p.poll() is None:
            with _ACTIVE_PROC_LOCK:
                if len(_STOPPED_PIDS) > 64:
                    _STOPPED_PIDS.clear()
                _STOPPED_PIDS.add(pid)
        try:
            pgid = os.getpgid(p.pid)
            os.killpg(pgid, signal.SIGTERM)
            killed += 1
        except (ProcessLookupError, PermissionError, OSError):
            # Already gone or permission denied — try a direct kill as
            # a fallback before giving up.
            try:
                p.terminate()
                killed += 1
            except Exception:        # noqa: BLE001
                pass
    return killed


@dataclass
class ImageEngineConfig:
    """How the agent generates anchor stills.

    Persisted in `state/agent_image_config.json`. The HTTP `/agent/image/config`
    GET masks `bfl_api_key` (returns `has_bfl_api_key` bool only).
    """

    # `mock` was the historical default but it produces flat colored
    # rectangles — every fresh install hit this and got confused output
    # before realizing they had to pick a real engine in Settings. New
    # default is `mflux` with FLUX.2 [klein] (Apache 2.0, ~4.3 GB,
    # 4-step generation). Existing configs with kind=mock get auto-
    # promoted at panel load time IF mflux is installed (see
    # _load_agent_image_config in mlx_ltx_panel.py).
    kind: str = "mflux"                             # "mock" | "mflux" | "bfl" | "hidream"

    # FLUX 3 always runs in its own worker environment.
    flux3_variant: str = "distilled"

    # BFL (cloud)
    bfl_api_key: str = ""
    bfl_model: str = "flux-dev"                     # flux-dev | flux-pro | flux-pro-1.1 | flux-schnell
    bfl_base_url: str = "https://api.bfl.ml/v1"

    # mflux (local, MLX-native — `pip install mflux`).
    # Default updated 2026-05 to FLUX.2 [klein] 4B 4-bit — Apache 2.0,
    # 4-step inference, ~4.3 GB on disk, ~12-18 s/image on Comfortable
    # (M-series 32 GB+). Picks superseded the previous `krea-dev`
    # default which is non-commercial and 12 GB.
    #
    # `mflux_model` accepts either a named shorthand the CLI understands
    # ("krea-dev", "dev", "schnell", "dev-fill", "flux2-klein-4b") OR an
    # HF repo id / local path (e.g. "Runpod/FLUX.2-klein-4B-mflux-4bit").
    # `mflux_family` is "auto" by default — `_infer_mflux_family` reads
    # the model string and dispatches to the right CLI:
    #   flux1            → mflux-generate           (krea-dev, dev, schnell)
    #   flux2            → mflux-generate-flux2     (klein-4B/9B, dev)
    #   z_image_turbo    → mflux-generate-z-image-turbo
    #   z_image          → mflux-generate-z-image
    #   fibo             → mflux-generate-fibo
    #   qwen             → mflux-generate-qwen
    #   kontext          → mflux-generate-kontext
    # Override only when the inference fails for a custom model name.
    mflux_model: str = "Runpod/FLUX.2-klein-4B-mflux-4bit"
    mflux_family: str = "auto"                      # "auto" or one of the family ids above
    mflux_base_model: str = ""                      # only needed when mflux_model is a path/HF id and family inference can't tell the architecture
    mflux_steps: int = 4                            # Lightning 4-step default (was 0 = family default). The default Lightning LoRA below is distilled for 4 steps; the auto-promote in mlx_ltx_panel.py picks this up when promoting mock/legacy configs onto qwen_edit. Non-Lightning families ignore this and use the family default in MFLUX_FAMILY_DEFAULTS via the `eff_steps = config.mflux_steps if config.mflux_steps > 0 else ...` path in _generate_mflux — set this back to 0 to force the family default.
    mflux_quantize: int | None = 6                         # 3 | 4 | 5 | 6 | 8 — Q6 is the Apple-Silicon community sweet spot (~4-6% quality loss vs full precision; Q4 is 8-12%). Draw Things uses Q6/Q5 by default. Q4 only matters on ≤16 GB Macs; on 64 GB M4 Max the speed gap is negligible and the quality jump is visible.
    mflux_guidance: float | None = None             # None = use family default (1.0 / 0.0 / 4.5 / 5.0 per family)
    # Ideogram 4 sampler preset. Only consumed by the `ideogram` family
    # (passed straight to `--preset`); ignored by every other mflux CLI.
    # None → the ideogram argv branch falls back to "V4_DEFAULT_20" (20
    # steps). Valid values: "V4_TURBO_12" | "V4_DEFAULT_20" | "V4_QUALITY_48".
    mflux_preset: str | None = None
    # Ideogram 4 "reference bridge". Ideogram is TEXT-TO-IMAGE only (no
    # --image-paths), so when this is on AND refs are present we vision-
    # caption the first ref(s) with local Gemma 3 and splice the caption
    # into the Ideogram prompt — a re-interpretation of the look, not a
    # pixel copy. Ignored by every non-ideogram family (they consume refs
    # directly via --image-paths). See the bridge block in _generate_mflux.
    ideogram_reference_bridge: bool = False
    mflux_python_path: str = ""                     # optional override for the mflux CLI location
    # Optional Lightning / acceleration LoRAs. With qwen_edit + a 4-step
    # Lightning LoRA, generation drops from ~5 min to ~10-15 sec per
    # image. Passed straight through to mflux's `--lora-paths` and
    # `--lora-scales` flags (lengths must match if both set; mflux
    # rejects the mismatch). Each path is a HuggingFace repo id, a
    # collection-format string (`repo:filename.safetensors`), or a
    # local file path.
    #
    # DEFAULT shipped 2026-05-26 (E2): bake the Lightning 4-step LoRA in
    # so a fresh ImageEngineConfig() — and any v2.x upgrade promoted by
    # _auto_promote_image_engine_kind — lands on the ~1:20-per-image tier
    # out of the box instead of the legacy ~2:35 8-step path. Lightning
    # was distilled for scale 1.0 — don't change it. Only applies when
    # the resolved family is qwen_edit; other families silently skip the
    # LoRA flags because mflux's non-qwen CLIs reject Lightning entries
    # on unrelated architectures. (No-op for the FLUX.2 / Z-Image / FIBO
    # paths because _resolve_mflux_family returns flux2/etc. and the
    # auto-promote rewrites the whole config — model + family + steps +
    # loras — when a real engine binary is detected on PATH.)
    mflux_lora_paths: list[str] = field(default_factory=lambda: [
        "lightx2v/Qwen-Image-Edit-2511-Lightning:Qwen-Image-Edit-2511-Lightning-4steps-V1.0-bf16.safetensors"
    ])
    mflux_lora_scales: list[float] = field(default_factory=lambda: [1.0])

    # HiDream-O1-Image-Dev (BF16 MLX) — runs out of a separate lab venv outside
    # Phosphene's tree. Subprocess pattern; we never import mlx-vlm into
    # Phosphene's interpreter. Defaults below point at the canonical lab
    # location; override when the lab moves.
    hidream_python_path: str = ""                   # default = HIDREAM_LAB_DIR/.venv/bin/python
    hidream_model_path: str = ""                    # default = HIDREAM_LAB_DIR/mlx_models/hidream-o1-dev-bf16
    hidream_steps: int = 6                          # 6 + FBCache (threshold 0.15) at HD is ~80s denoise with quality matching the 20-step baseline. Lower step counts (3-4) drop detail; 6+FBCache is the empirical sweet spot before quality goes "creamy". Full overrides to 50.
    hidream_noise_scale: float = 7.5                # FlashFlowMatch tuned default; lowering collapses the image
    hidream_noise_clip_std: float = 2.5
    # New for the Full / undistilled variant: pick the lab script's recipe
    # via --model-type. "dev" = 28-step distilled (existing behaviour);
    # "full" = 50-step undistilled with CFG + FlowEulerScheduler. The lab
    # script auto-overrides steps + guidance + shift when model-type=full.
    hidream_recipe: str = "dev"                     # "dev" | "full"
    hidream_guidance_scale: float = 0.0             # 0 = no CFG (Dev). 5.0 typical for Full.
    # Dev-edit scheduler. Upstream switched from "flash" -> "flow_match" on
    # 2026-05-12 — flow_match (FlowMatchEulerDiscreteScheduler from diffusers
    # via torch CPU bridge) cures the milky/over-textured Dev-edit output we
    # saw in the morning gallery. Ignored for Full or T2I.
    hidream_editing_scheduler: str = "flow_match"   # "flow_match" | "flash"
    # First-Block Cache. At 6 steps the conservative 0.15 threshold gives
    # ~1 cache hit per edit, knocking ~30s off the wall-time without the
    # "creamy" detail loss that happens at higher thresholds. keep_last=8
    # always runs the final 8 of 36 layers so fine texture work survives.
    hidream_fb_cache: bool = True
    hidream_fb_threshold: float = 0.15
    hidream_fb_keep_last: int = 8

    # P-H3-Image (Pruna, on MiniMax H3), run by the H3 engine's own runner as a subprocess.
    # The panel fills the paths (it owns the H3 install); `ph3image_mp` is the quality tier:
    # Fast 1.5 / Draft 2 / Standard 4 / High 8 megapixels.
    ph3image_python_path: str = ""
    ph3image_script_path: str = ""
    ph3image_root: str = ""          # folder made by fetch_ph3_image.py
    ph3image_dit: str = ""           # MiniMax-H3 FL2VA transformer (our Q8 pack)
    ph3image_mp: float = 1.5
    ph3image_warm_service: bool = False  # Studio enables on qualified 64 GB hosts
    ph3image_pro_profile: bool = False  # private runner, admitted by the shared Pro gate
    ph3image_warm_batch: bool = False  # experimental until real-weight speed/parity validation

    # MiniMax-H3-Image, run by the H3 engine's scripts/generate_h3_image.py as a subprocess
    # (staged). The panel fills the paths; `h3image_mp` is the quality tier in megapixels:
    # Draft 4 / Standard 8 / High 16.
    h3image_python_path: str = ""
    h3image_script_path: str = ""
    h3image_root: str = ""           # folder made by fetch_h3_image.py (dit/, vae/, pdd_*)
    h3image_text_dir: str = ""       # the H3 video lane's text-encoder folder (ddalcu-q8)
    h3image_text_config: str = ""    # upstream-meta/FL2VA/text_encoder/config.json
    h3image_mp: float = 8.0
    h3image_draft_mp: int = 0  # optional canvas only. Keep all Draft memory checks at 4 MP.
    # Low-memory mode (engine runner with --memory/--budget-gb; empty = the runner's default, the
    # resident path). The panel sets "auto" and the memory this picture may use right now; the
    # runner then picks the fastest setting that fits (streamed text encoder / DiT on small Macs).
    h3image_memory: str = ""
    h3image_budget_gb: float = 0.0
    # What the runner chose, from its "memory setting: <name>" line (analytics mem_mode).
    h3image_memory_setting: str = ""
    # Several pictures of one job are ONE engine process: the Studio's own scripts/h3_image_batch.py
    # (the engine's staged flow with each model loaded once per job, same peak as one picture) run in
    # the H3 pack's interpreter against the installed engine checkout. Empty = one process per picture.
    h3image_batch_script: str = ""
    h3image_engine_root: str = ""
    # A resident worker that keeps weights loaded between pictures. The panel fills these only when the
    # signed Pro pack answers with a worker: its launcher, what it keeps (an opaque word the pack chose
    # for this Mac, passed through) and the free memory a FRESH worker needs for its first picture.
    h3image_warm_service: bool = False
    h3image_warm_script: str = ""
    h3image_retain: str = ""
    h3image_warm_cold_gb: float = 0.0
    # Hailuo H3 small pack: the launcher and its options (ending in "--") that go between the H3
    # interpreter and every MiniMax-H3-Image runner above, so the small pack's text encoder reads
    # the prompt instead of the 28.2 GB one. Empty = the runners as they always ran.
    h3image_small_prefix: tuple = ()
    # Ultra (24 MP, Pro): runs ONLY through the Pro pack's sealed picture worker (pro_h3_ultra).
    h3image_pro_profile: bool = False
    h3image_pro_script_path: str = ""
    # Natural skin (user setting, off by default): applies to Draft (4 MP) and Standard (8 MP) text-to-picture.
    h3image_natural_skin: bool = False

    # Restyle a picture on Hailuo H3 (R&D L55): the Studio's own scripts/h3_restyle.py in the H3 pack's
    # interpreter against the installed engine checkout. One content picture in, the same scene back in
    # the style the prompt names. The panel fills the paths; the recipe values are the measured ones.
    h3restyle_python_path: str = ""
    h3restyle_script_path: str = ""   # <studio>/scripts/h3_restyle.py
    h3restyle_engine_root: str = ""   # the installed H3 engine checkout (H3_ROOT)
    h3restyle_dit: str = ""           # the H3 FL2VA Q8 DiT folder
    h3restyle_text_dir: str = ""      # the H3 Q8 components folder (text encoder + video VAE)
    h3restyle_text_config: str = ""   # upstream-meta/FL2VA/text_encoder/config.json
    h3restyle_decoder: str = ""       # the P-H3-Image vae folder (single-frame decoder)
    h3restyle_lora: str = ""          # the restyle adapter file
    h3restyle_lora_bytes: int = 0     # its exact size when known (a partial file is "not downloaded")
    h3restyle_scale: float = 1.3      # adapter strength, measured 1.0-1.3
    h3restyle_steps: int = 16         # sigma points (15 forwards)
    h3restyle_mp: float = 1.0         # output megapixels at the content's shape
    h3restyle_launcher: tuple = ()    # small-pack launcher args (ending in "--") on Compact/Smallest
    h3restyle_low_memory: str = "off" # "on": text encoder and DiT stream (same picture, lower peak)
    h3restyle_dit_resident_gb: float = 0.0  # low memory: GiB of DiT blocks kept loaded

    # Ming-Image-0.2-Design (inclusionAI, MIT, R&D L92): pure-MLX runner in Phosphene's own
    # scripts/ming_image/ package. Standard (~1 MP) or High (~4 MP), 12 steps, native RGBA PNG.
    ming_python_path: str = ""
    ming_root_dir: str = ""           # Studio root (PYTHONPATH for -m scripts.ming_image.run)
    ming_model_dir: str = ""          # folder holding the 18 pinned MLX weight files
    ming_tier: str = "standard"       # "standard" (~1 MP) | "high" (~4 MP)
    ming_steps: int = 12
    ming_low_memory: str = "auto"     # "auto" | "off" | "llm" | "full"
    ming_memory_gb: float = 0.0
    ming_wired_gb: float = 0.0
    ming_transparent: bool = False
    ming_max_refs: int = 1
    ming_memory_setting: str = ""
    ming_pro_profile: bool = False     # private runner, admitted by the shared Pro gate
    ming_pro_script_path: str = ""
    ming_pro_keep_llm: bool = False
    # Ideogram 4.6 Dev (Ideogram, Inc., Non-Commercial / <$1M Commercial): pure-MLX runner in
    # scripts/ideogram46/. Native T2I + multi-turn editing with snapback, JSON + natural language,
    # optional local Magic Prompt, Standard (~1 MP) / High (~2 MP) / Ultra (up to 16 MP).
    ideogram46_python_path: str = ""
    ideogram46_root_dir: str = ""
    ideogram46_model_dir: str = ""
    ideogram46_source: str = "mlx4"
    ideogram46_tier: str = "standard"
    ideogram46_steps: int = 12
    ideogram46_magic_prompt: bool = False
    ideogram46_magic_refs_ok: bool = True   # False below IDEOGRAM46_MAGIC_REFS_MIN_RAM_GB (panel)
    ideogram46_magic_prompt_text: str = ""
    ideogram46_snapback: bool = True
    ideogram46_low_memory: str = "auto"
    ideogram46_memory_gb: float = 0.0
    ideogram46_wired_gb: float = 0.0
    ideogram46_quantize_bits: int = 0
    ideogram46_max_refs: int = 4
    ideogram46_memory_setting: str = ""
    ideogram46_warm_service: bool = False
    ideogram46_cache_dir: str = ""
    ideogram46_fast_kernels: bool = True
    ideogram46_compile_blocks: bool = False
    ideogram46_vae_tiling: str = "auto"
    ideogram46_ram_gb: float = 0.0
    # How many times slower than the M4 Max the time tables were measured on this Mac's chip renders
    # (mlx_ltx_panel.ideogram46_speed_factor); 1.0 = price as an M4 Max (the old behaviour).
    ideogram46_speed_factor: float = 1.0
    # Metal command-buffer size for the runner: "m1m2" (10/10 on M1/M2 GPUs), "short" (1/1) or "".
    ideogram46_gpu_steps: str = ""
    measured_peak_gib: float = 0.0

    def to_public_dict(self) -> dict:
        d = asdict(self)
        if d.get("bfl_api_key"):
            d["bfl_api_key"] = ""
            d["has_bfl_api_key"] = True
        else:
            d["has_bfl_api_key"] = False
        return d


# Aspect ratios → (width, height). Picks favor larger dimensions because
# Qwen-Image-Edit-2509 is documented to be best at 1024² and 1280×720;
# the previous 1024×576 default for 16:9 was a Flux-era artifact and
# visibly degrades qwen_edit output. Flux2 / Z-Image fine here too — they
# scale gracefully past 1024.
ASPECT_DIMS = {
    "16:9":  (1280, 720),
    "4:3":   (1024, 768),
    "1:1":   (1024, 1024),
    "9:16":  (720, 1280),
    "3:4":   (768, 1024),
    "21:9":  (1280, 544),
    "3:2":   (1248, 832),
    "2:3":   (832, 1248),
    "4:5":   (896, 1120),      # offered on the stage; without it here a 4:5 came out as 16:9
    # Small variants (value suffixed "s") — ~1/3–1/4 the pixels so weaker
    # Apple GPUs render fast and stay under the Metal watchdog. The client
    # CSS ratio uses parseFloat, which reads "9s" as 9, so the stage still
    # shows the right shape. Requested by cocktailpeanut.
    "16:9s": (768, 432),
    "1:1s":  (512, 512),
    "9:16s": (432, 768),
}


def _first_broken_symlink(target: Path) -> Path | None:
    """Return the first symlink on or above `target` whose target cannot be reached."""
    for p in (target, *target.parents):
        try:
            if p.is_symlink() and not p.exists():
                return p
        except OSError:
            return p
    return None


def _first_non_dir_on_path(target: Path) -> Path | None:
    """Return the deepest existing component on or above `target` that is not a directory."""
    for p in (target, *target.parents):
        try:
            if (p.exists() or p.is_symlink()) and not p.is_dir():
                return p
        except OSError:
            return p
    return None


def _raise_dir_oserror(target: Path, exc: OSError, label: str = "Image output folder") -> None:
    """Translate an OSError from creating `target` into a plain, actionable RuntimeError."""
    broken = _first_broken_symlink(target)
    if broken is not None:
        try:
            where = os.readlink(broken)
        except OSError:
            where = "a place that is gone"
        raise RuntimeError(
            f"{label} ({broken}) is a link to {where}, which can't be reached. "
            "If you moved it to an external drive, plug in that drive or fix the link, then try again."
        ) from exc
    code = getattr(exc, "errno", None)
    blocker = _first_non_dir_on_path(target)
    if blocker is not None or code == errno.ENOTDIR or isinstance(exc, FileExistsError):
        where = blocker if blocker is not None else target
        raise RuntimeError(
            f"{label} ({target}) can't be created because a file is in the way at {where}. "
            "Move or rename that file, then try again."
        ) from exc
    if code in (errno.EACCES, errno.EPERM):
        raise RuntimeError(
            f"{label} ({target}) isn't writable. Check the folder's permissions, then try again."
        ) from exc
    if code == errno.EROFS:
        raise RuntimeError(f"{label} ({target}) is on a read-only disk.") from exc
    if code == errno.ENOSPC:
        raise RuntimeError(
            f"{label} ({target}) is on a full disk. Free up space, then try again."
        ) from exc
    raise RuntimeError(f"Could not create {label.lower()} ({target}): {exc.strerror or exc}") from exc


def _ensure_dir_ready(target: Path, label: str = "Image output folder") -> Path:
    """Create `target` (and parents), turning raw [Errno 17]/[Errno 20] into an actionable error.

    Path.mkdir(parents=True, exist_ok=True) raises FileExistsError ([Errno 17]) when
    `target` or any parent is a dangling symlink (e.g. an unplugged external drive) or
    when `target` itself is a regular file, and NotADirectoryError ([Errno 20]) when
    an ancestor is a regular file. Surface the exact blocker instead of raw errno 17.
    """
    target = Path(target)
    try:
        target.mkdir(parents=True, exist_ok=True)
    except OSError as exc:
        _raise_dir_oserror(target, exc, label)
    if not target.is_dir():
        raise RuntimeError(
            f"{label} ({target}) can't be created because a file is in the way at {target}. "
            "Move or rename that file, then try again."
        )
    return target


def _as_seen(path: str, output_dir: Path, number: int) -> str:
    """A picture to go by without what was cut out of it: see `h3_refs.without_the_cut_away`. One with nothing cut out is handed over as it is."""
    try:
        from PIL import Image, ImageOps
        from h3_refs import without_the_cut_away
        with Image.open(path) as im:
            if getattr(im, "n_frames", 1) > 1 or not ("A" in im.getbands() or "transparency" in im.info):
                return path
            seen = without_the_cut_away(ImageOps.exif_transpose(im))
        if seen.mode != "RGB":
            return path
        plain = Path(output_dir) / f"_given_{number}.png"
        seen.save(plain)
        return str(plain)
    except (ImportError, OSError, ValueError, SyntaxError):      # what cannot be read is refused by the model itself, in its own words
        return path


def generate(*, prompt: str, n: int, output_dir: Path,
             aspect: str = "16:9",
             base_seed: int | None = None,
             refs: list[str] | None = None,
             config: ImageEngineConfig,
             on_log: "callable | None" = None,
             diagnostic=None, install_env: dict | None = None, hold: dict | None = None, size: tuple[int, int] | None = None,
             read: list[int] | None = None) -> list[dict]:
    """Generate `n` candidate images for one shot. Saves under `output_dir`.

    Args:
        prompt: text prompt
        n: number of candidates
        output_dir: where PNGs land
        aspect: aspect-ratio key from ASPECT_DIMS
        base_seed: when given, candidate i uses base_seed + i (reproducible)
        refs: optional list of reference image paths (1-3 supported by
              Qwen-Image-Edit-2509 via mflux-generate-qwen-edit). Refs are
              the way to lock character + place / character + product
              composition without training a LoRA. The agent's path:
              user uploads or library-picks 1-3 reference images, the
              engine composes them per the prompt, the resulting still
              becomes an LTX keyframe. Backends without multi-ref support
              (mock, plain qwen, flux1/2, z_image, fibo, BFL) currently
              ignore refs — they fall back to text-only generation. The
              caller is responsible for picking a config.kind/family
              that respects refs (today: qwen_edit). If refs are passed
              to a non-supporting family, a warning shows in the result
              dict but the call still succeeds with text-only output.
        config: backend selection + per-backend params
        on_log: optional callback `(line: str) -> None` invoked once per
            stdout/stderr line emitted by the underlying engine. Lets the
            panel surface live mflux progress (e.g., tqdm `[12/30]` step
            lines) instead of waiting silently. None = discard log lines.
        hold: the first ref stays where it is and the rest is drawn around it (only where `can_hold`; with "keep": False the drawing only
              begins with it and all of it is drawn anew, everybody where they were):
            {"draw": (w, h), "seen": (w, h), "at": (x, y)} from image_polish.hold_plan, instead of `aspect`. Without "draw" it is `size`.
        size: the drawing's own (w, h) instead of the one of `aspect`, for a model that draws in any (`can_hold`).
        read: how large each ref is looked at, its longest side in pixels, instead of as large as the drawing: a large drawing then
              takes less than half as long, in the engine's low-memory way (only where `can_hold`).

    Returns a list of `{png_path, seed, engine, width, height, ...}`
    dicts in submission order.
    """
    import ph3_image_service
    ph3_image_service.evict(keep=config.kind)
    output_dir = _ensure_dir_ready(Path(output_dir), "Image output folder")
    width, height = (hold or {}).get("draw") or size or ASPECT_DIMS.get(aspect, ASPECT_DIMS["16:9"])

    refs = list(refs or [])
    # Validate ref paths up-front so we fail fast — Qwen-Edit-2509 supports
    # 1-3 input images; more than 3 is unsupported by the model.
    if refs:
        if config.kind == "flux3":
            _max_refs = 10
        elif config.kind == "h3image":
            _max_refs = H3IMAGE_MAX_REFERENCES
        elif config.kind == "h3restyle":
            _max_refs = 1
        elif config.kind == "ideogram46":
            _max_refs = max(1, int(getattr(config, "ideogram46_max_refs", 4)))
        else:
            _max_refs = 3
        if len(refs) > _max_refs:
            if config.kind == "ideogram46":
                raise ValueError(
                    f"refs: Ideogram 4.6 Dev supports 1-{_max_refs} reference images, got {len(refs)}"
                )
            raise ValueError(
                f"refs: Qwen-Image-Edit-2509 supports 1-3 input images, got {len(refs)}"
            )
        for r in refs:
            if not Path(r).is_file():
                raise FileNotFoundError(f"ref image not found: {r}")
        refs = [_as_seen(str(r), output_dir, i + 1) for i, r in enumerate(refs)]

    if config.kind == "flux3":
        import flux3_engine
        return flux3_engine.generate(prompt, n, width, height, output_dir, base_seed,
                                     config, refs, on_log, install_env)
    if config.kind == "mock":
        return _generate_mock(prompt, n, width, height, output_dir, base_seed, refs=refs)
    if config.kind == "mflux":
        if diagnostic is None and _DIAGNOSTIC_BEGIN is not None:
            try:
                diagnostic = _DIAGNOSTIC_BEGIN()
            except Exception:
                pass
        image_diagnostics.attempt(diagnostic, "prepare", prompt, refs, width, height)
        try:
            return _generate_mflux(prompt, n, width, height, output_dir, base_seed, config, refs=refs, on_log=on_log, diagnostic=diagnostic,
                                   **({"hold": hold} if hold else {}), **({"read": read} if read else {}))
        except ImageJobCancelled:
            image_diagnostics.attempt(diagnostic, "finish", "cancelled")
            raise
        except Exception:
            image_diagnostics.attempt(diagnostic, "finish", "failed")
            raise
    if config.kind == "bfl":
        return _generate_bfl(prompt, n, width, height, output_dir, base_seed, config)
    if config.kind == "hidream":
        return _generate_hidream(prompt, n, width, height, output_dir, base_seed, config, refs=refs, on_log=on_log)
    if config.kind == "ph3image":
        return _generate_ph3image(prompt, n, aspect, output_dir, base_seed, config, refs=refs, on_log=on_log)
    if config.kind == "h3image":
        return _generate_h3image(prompt, n, aspect, output_dir, base_seed, config, refs=refs, on_log=on_log)
    if config.kind == "h3restyle":
        return _generate_h3restyle(prompt, n, output_dir, base_seed, config, refs=refs, on_log=on_log)
    if config.kind == "ming":
        return _generate_ming(prompt, n, aspect, output_dir, base_seed, config, refs=refs, on_log=on_log)
    if config.kind == "ideogram46":
        return _generate_ideogram46(prompt, n, aspect, output_dir, base_seed, config, refs=refs, on_log=on_log)
    raise ValueError(f"unknown image engine kind: {config.kind!r}")


def health_check(config: ImageEngineConfig) -> tuple[bool, str]:
    """Light readiness probe for the configured backend."""
    if config.kind == "flux3":
        import flux3_engine
        return True, ("FLUX 3 ready" if flux3_engine.worker_ready()
                      else "FLUX 3 installs on first use")
    if config.kind == "mock":
        try:
            from PIL import Image  # noqa: F401
            return True, "mock engine ready (PIL available)"
        except ImportError:
            return False, "PIL not installed — pip install Pillow"
    if config.kind == "mflux":
        bin_path = _resolve_mflux_bin(config)
        if not bin_path:
            fam = _resolve_mflux_family(config)
            return False, mflux_missing_message(
                MFLUX_FAMILY_BIN.get(fam, "mflux-generate"), fam)
        return True, f"mflux ready at {bin_path}; model={config.mflux_model}"
    if config.kind == "bfl":
        if not config.bfl_api_key:
            return False, "BFL API key not configured"
        return True, f"BFL configured for {config.bfl_model}"
    if config.kind == "hidream":
        py = _resolve_hidream_python(config)
        model = _resolve_hidream_model(config)
        if not py:
            return False, ("HiDream lab venv not found. Install at "
                           f"{HIDREAM_DEFAULT_PY} or override hidream_python_path")
        if not model:
            return False, (f"HiDream model not found at {config.hidream_model_path or HIDREAM_DEFAULT_MODEL}. "
                           "Run the lab's converter or override hidream_model_path.")
        return True, f"HiDream ready: model={Path(model).name}, steps={config.hidream_steps}"
    if config.kind == "ph3image":
        missing = ph3image_missing(config)
        if missing:
            return False, "P-H3-Image is not installed: " + "; ".join(missing)
        if config.ph3image_pro_profile:
            return True, f"P-H3-Image ready ({config.ph3image_mp:g} MP, Pro)"
        return True, f"P-H3-Image ready ({config.ph3image_mp:g} MP, 8 steps)"
    if config.kind == "h3image":
        missing = h3image_missing(config)
        if missing:
            return False, "MiniMax-H3-Image is not installed: " + "; ".join(missing)
        if config.h3image_pro_profile:
            return True, f"MiniMax-H3-Image ready ({config.h3image_mp:g} MP, Pro)"
        return True, f"MiniMax-H3-Image ready ({config.h3image_mp:g} MP, 6 steps)"
    if config.kind == "h3restyle":
        missing = h3restyle_missing(config)
        if missing:
            return False, "Restyle on Hailuo H3 is not installed: " + "; ".join(missing)
        return True, f"Restyle on Hailuo H3 ready ({config.h3restyle_mp:g} MP, {max(1, config.h3restyle_steps - 1)} steps)"
    if config.kind == "ming":
        missing = ming_missing(config)
        if missing:
            return False, "Ming-Image 0.2 Design is not installed: " + "; ".join(missing)
        return True, f"Ming-Image 0.2 Design ready ({config.ming_tier}, {config.ming_steps} steps)"
    if config.kind == "ideogram46":
        missing = ideogram46_missing(config)
        if missing:
            return False, "Ideogram 4.6 Dev is not installed: " + "; ".join(missing)
        return True, f"Ideogram 4.6 Dev ready ({config.ideogram46_tier}, {config.ideogram46_steps} steps)"
    return False, f"unknown engine kind: {config.kind!r}"


# Per-family CLI command. mflux 0.17.x splits FLUX.1, FLUX.2, Z-Image,
# FIBO, Qwen, and Kontext into separate `mflux-generate-*` binaries —
# each one knows its architecture, expected step count, guidance scale,
# etc. We dispatch by family. The legacy `mflux-generate` remains for
# FLUX.1 (krea-dev / dev / schnell / kontext) backward-compat.
MFLUX_FAMILY_BIN = {
    "flux1":          "mflux-generate",
    "flux2":          "mflux-generate-flux2",
    # FLUX.2 Klein Edit — image-conditioned variant of FLUX.2. Like qwen_edit
    # it takes --image-paths (REQUIRED) and composes the prompt onto the
    # reference image(s). Distilled at 4 steps for the klein-4b/9b base
    # models (guidance MUST be 1.0); the klein-base-4b/9b non-distilled
    # variants run at 25+ steps with real guidance (4.0 typical) and
    # produce photorealistic output instead of the distilled illustrative
    # look. See engine_override "flux2_edit" (distilled) vs
    # "flux2_edit_high" (base, photoreal) in agent/tools.py.
    "flux2_edit":     "mflux-generate-flux2-edit",
    "z_image":        "mflux-generate-z-image",
    "z_image_turbo":  "mflux-generate-z-image-turbo",
    "fibo":           "mflux-generate-fibo",
    "qwen":           "mflux-generate-qwen",
    # Qwen-Image-Edit-2509 (multi-reference, 1-3 input images via --image-paths).
    # Apache 2.0. Default model: Qwen/Qwen-Image-Edit-2509.
    # Trained for "person + person", "person + product", "person + scene"
    # combinations — exactly the place + character composition the agent
    # needs for keyframe stills. mflux 0.11.1+.
    "qwen_edit":      "mflux-generate-qwen-edit",
    "kontext":        "mflux-generate-kontext",
    # Ideogram 4 (text-to-image, Qwen3 text encoder + Flux2 VAE). Presets
    # define step count + guidance schedule + noise schedule — the CLI
    # IGNORES --steps / --guidance and reads the caption via --prompt-file
    # (the prompt is a JSON document, so it can't go on the shell as
    # --prompt). fp8 weights at ideogram-ai/ideogram-4-fp8. mflux 0.18+.
    "ideogram":       "mflux-generate-ideogram4",
}

# Sensible per-family defaults so a user who picks a model from the
# dropdown gets the right step count + guidance without having to
# read the model card. `steps` and `guidance` apply to `_generate_mflux`
# when `config.mflux_steps == 0` or `mflux_guidance` is unset (the
# server only overrides when the user explicitly picks a custom value).
MFLUX_FAMILY_DEFAULTS = {
    "flux1":         {"steps": 25, "guidance": 4.5,  "base_model": "dev"},
    "flux2":         {"steps": 4,  "guidance": 1.0,  "base_model": "flux2-klein-4b"},
    # flux2_edit default: 4 steps + guidance 1.0 (the distilled klein-4b
    # path, fastest). Switch to klein-base-4b/9b + steps 25 + guidance 4.0
    # via engine_override="flux2_edit_high" for photorealistic output —
    # see agent/tools.py engine_override branches. The distilled path
    # FORCES guidance == 1.0 (mflux's flux2_edit_generate.py rejects any
    # other value); the base path REQUIRES guidance > 1.0 to do real CFG.
    "flux2_edit":    {"steps": 4,  "guidance": 1.0,  "base_model": "flux2-klein-4b"},
    "z_image":       {"steps": 25, "guidance": 5.0,  "base_model": ""},
    "z_image_turbo": {"steps": 9,  "guidance": 0.0,  "base_model": ""},
    "fibo":          {"steps": 30, "guidance": 5.0,  "base_model": ""},
    "qwen":          {"steps": 30, "guidance": 5.0,  "base_model": ""},
    # qwen_edit default: 8 steps. The Qwen card recommends 30-40 for
    # final-quality, but the agent + Image Studio are iteration tools —
    # ~1 min/image at Q4-8steps, then bump to 30 steps once the user
    # picks a composition they like. Pair with a Lightning 4-step LoRA
    # (mflux_lora_paths) to drop further to ~10-15 s. Guidance 4.0 from
    # the model card.
    "qwen_edit":     {"steps": 8,  "guidance": 4.0,  "base_model": ""},
    "kontext":       {"steps": 30, "guidance": 4.5,  "base_model": ""},
    # Ideogram 4: steps + guidance are INERT — the preset (V4_TURBO_12 /
    # V4_DEFAULT_20 / V4_QUALITY_48) defines the step count and guidance
    # schedule, and the CLI warns-and-ignores --steps / --guidance. The
    # values below are placeholders only (the ideogram argv branch in
    # _generate_mflux never reads them). base_model points the loader at
    # the fp8 weights when --model is an HF id / path.
    # base_model feeds the mflux `--base-model` ARCHITECTURE enum (dev/…/ideogram4),
    # NOT the HF repo path (that's config.mflux_model → `--model`). Must be the enum
    # or argparse exits 2. steps/guidance are inert (Ideogram presets define them).
    "ideogram":      {"steps": 20, "guidance": 0.0,  "base_model": "ideogram4"},
}


def _infer_mflux_family(model: str) -> str:
    """Map a model id / shorthand to its mflux family.

    Examples:
      "Runpod/FLUX.2-klein-4B-mflux-4bit"             → "flux2"
      "filipstrand/Z-Image-Turbo-mflux-4bit"          → "z_image_turbo"
      "Tongyi-MAI/Z-Image"                            → "z_image"
      "filipstrand/FLUX.1-Krea-dev-mflux-4bit"        → "flux1"
      "krea-dev" / "dev" / "schnell"                  → "flux1"
      "flux2-klein-4b" / "flux2-klein-9b"             → "flux2"
      "briaai/FIBO" / "fibo"                          → "fibo"
      "filipstrand/Qwen-Image-mflux-6bit" / "qwen-*"  → "qwen"
      "*kontext*"                                     → "kontext"

    Falls back to "flux1" so legacy configs keep working.
    """
    s = (model or "").lower()
    if "z-image-turbo" in s or "z_image_turbo" in s or "zimage-turbo" in s:
        return "z_image_turbo"
    if "z-image" in s or "z_image" in s or "tongyi-mai/z-image" in s:
        return "z_image"
    if "flux2" in s or "flux.2" in s or "flux-2" in s:
        return "flux2"
    if "kontext" in s:
        return "kontext"
    if "fibo" in s or "briaai/fibo" in s:
        return "fibo"
    # qwen_edit must be matched BEFORE plain qwen — "qwen-image-edit-2509"
    # contains "qwen" + "image" so the plain qwen branch would steal it.
    if "qwen" in s and ("image-edit" in s or "image_edit" in s or "qwen-edit" in s):
        return "qwen_edit"
    if "qwen" in s and "image" in s:
        return "qwen"
    if "ideogram" in s:
        return "ideogram"
    # Default: flux1 (krea-dev / dev / schnell, plus filipstrand/FLUX.1-*)
    return "flux1"


def _distilled_klein(config: ImageEngineConfig, family: str) -> bool:
    if family not in ("flux2", "flux2_edit"):
        return False
    # Custom weight directories can identify the architecture via --base-model.
    names = (config.mflux_base_model or "", config.mflux_model or "")
    for name in names:
        model = name.lower().replace("_", "-")
        if "klein" in model:
            return "base" not in model.split("klein", 1)[1]
    return False


def _resolve_mflux_family(config: ImageEngineConfig) -> str:
    """Resolve config.mflux_family, falling back to inference."""
    fam = (config.mflux_family or "auto").strip().lower()
    if fam == "auto" or fam not in MFLUX_FAMILY_BIN:
        return _infer_mflux_family(config.mflux_model)
    return fam


def mflux_for_refs(config: ImageEngineConfig, refs) -> ImageEngineConfig:
    """The config a request with pictures really runs on.

    FLUX.2 [klein] draws from words and edits pictures with the same files, but mflux has a program for each, and the one
    for words has no place for a picture. It was dropped without a word (only "refs_ignored" in the sidecar): "the same man
    in a red coat" came back as somebody else, although the manual promises edits from photos. A request with a picture
    takes the editing program (27 Dec 2026); where that one is not installed, as before."""
    if config.kind != "mflux" or not refs or _resolve_mflux_family(config) != "flux2":
        return config
    edit = ImageEngineConfig(**{**config.__dict__, "mflux_family": "flux2_edit", "mflux_python_path": ""})
    return edit if _resolve_mflux_bin(edit) else config


def can_hold(config: ImageEngineConfig, refs) -> bool:
    """Whether this model can draw around a photo that stays in its place (`hold` of `generate`, scripts/flux2_hold.py).

    FLUX.2 [klein] can, with its editing program; so can one that is only put on this Mac with its first picture."""
    if config.kind != "mflux" or not refs or _resolve_mflux_family(config) not in ("flux2", "flux2_edit"):
        return False
    return _resolve_mflux_family(mflux_for_refs(config, refs)) == "flux2_edit" or (MFLUX_AUTOINSTALL is not None and not _resolve_mflux_bin(config))


#: The Mac app only (set by the studio's __main__, never on import, so a test
#: or a gate never pip-installs into a real venv). Called as
#: ``MFLUX_AUTOINSTALL(on_log)`` when an image job finds no mflux CLI; returns
#: None once the engine is in place, else a short reason it is not.
#: Fleet 8 Nov (fw-20261107-1904): the app's setup never installed mflux (only
#: Pinokio's install.js did), so every FLUX.2 / Qwen-Edit / Ideogram image on a
#: Mac-app install that had not copied a Pinokio engine failed, and the message
#: said "quit and reopen so setup can put it back", which did nothing.
MFLUX_AUTOINSTALL = None


def mflux_missing_message(bin_name: str, fam: str, install_problem: str | None = None) -> str:
    """What an image job says when the mflux CLI is not there.

    The image-engine pack (scripts/pinokio/mflux_pack.sh) is optional at
    install, so a failed or skipped pack leaves no mflux CLI. This used to say
    "<bin> not found ... `pip install -U mflux>=0.17` (see
    docs/AGENTIC_FLOWS.md)": a terminal command, an eager upgrade this repo
    forbids (it re-resolves transformers and breaks video), and a deleted doc
    (fleet fw-20261107-0907: 11 failures on 7 Macs). It names the one-click
    way back; on the Mac app, when the studio tried to add the engine itself,
    it says that and why it did not work. The CLI name stays at the end for
    logs and the fleet's grouping."""
    if install_problem:
        head = ("The image engine is not installed and Phosphene could not add it "
                f"({install_problem.rstrip('.')}). ")
        way = _dist.say(
            "In Pinokio, click \"Install/repair image engines (Ideogram 4 + "
            "Qwen-Edit)\" in Phosphene's menu; it keeps every model. ",
            ("Free a few GB of disk space. " if "disk is full" in install_problem else
             "Check that this Mac is online. If a VPN or firewall blocks downloads, "
             "allow Phosphene to connect. ")
            + "Wait 10 minutes, then press Retry on the image. "
            + "If it still fails, report it with " + _dist.MAC_REPORT_MENU + " ")
    else:
        head = "The image engine is not installed, so images cannot start. "
        way = _dist.say(
            "In Pinokio, click \"Install/repair image engines (Ideogram 4 + "
            "Qwen-Edit)\" in Phosphene's menu; it keeps every model. ",
            "Quit Phosphene and open it again so setup can put it back; if "
            "it keeps happening, report it with "
            f"{_dist.MAC_REPORT_MENU} ")
    return head + way + f"Video renders are not affected. ({bin_name} missing, family {fam})"


def _resolve_mflux_bin(config: ImageEngineConfig) -> str | None:
    """Find the `mflux-generate-*` executable for the configured family.

    Order:
      1. config.mflux_python_path (explicit override — useful when mflux
         is installed in a venv outside the panel's standard location).
         The override is taken as-is; user is responsible for pointing
         at the right per-family binary.
      2. The Phosphene panel's bundled venv (ltx-2-mlx/env/bin/<bin>).
      3. The sibling image-gen venv (image-gen/env/bin/<bin>) — reserved
         for a future split where mflux's transformers/mlx pins differ
         from LTX's. Doesn't exist today; safe to probe.
      4. shutil.which(<bin>) — system PATH fallback.

    Returns the absolute path to the binary, or None if not installed.
    """
    import os
    import shutil

    fam = _resolve_mflux_family(config)
    bin_name = MFLUX_FAMILY_BIN.get(fam, "mflux-generate")

    if config.mflux_python_path:
        # Defensive re-validation at exec time. Save-time
        # (_validate_mflux_python_path in mlx_ltx_panel.py) already
        # gates this field, but the file may have been deleted between
        # save and use, or an older config may pre-date the gate. The
        # exec call site below treats this as the mflux CLI binary
        # (not a Python interpreter), so we only accept mflux-generate*
        # names. Anything else (including legacy python3 entries from
        # before the validator was tightened): fall back silently to
        # the panel's bundled venv.
        cand = Path(config.mflux_python_path)
        if (cand.is_absolute()
                and cand.is_file()
                and os.access(cand, os.X_OK)
                and cand.name.startswith("mflux-generate")):
            return str(cand)

    # image_engine.py lives AT the repo root (panel.git/image_engine.py).
    # Regression in d7a7caa: a `.parent.parent` accidentally walked one
    # directory too high to Pinokio's api/ dir, where neither the
    # ltx-2-mlx env nor the image-gen env exist — every probe fell
    # through to shutil.which() which (with no global mflux on PATH)
    # returned None, so health_check() reported "mflux not installed"
    # and image generations never wrote anything to disk. Fixed
    # 2026-05-18: walk just one level so the bundled venv resolves.
    repo_root = Path(__file__).resolve().parent
    candidates = [
        repo_root / "ltx-2-mlx" / "env" / "bin" / bin_name,
        repo_root / "image-gen" / "env" / "bin" / bin_name,
    ]
    for cand in candidates:
        if cand.is_file() and os.access(cand, os.X_OK):
            return str(cand)

    return shutil.which(bin_name)


# ---- The engine venv's Pillow (4.19.6 fleet fix) ----------------------------
# Pillow 13.0.0 shipped on 2026-10-16. Its PIL/_typing.py now imports
# `from numbers import _IntegralLike` at module level and relies on Python
# 3.15's lazy imports (`__lazy_modules__`) to never execute it. The engine venv
# is Python 3.11, where the import runs and fails. mflux 0.18.0 imports
# `from PIL._typing import StrOrBytesPath` (mflux/utils/image_util.py), so every
# FLUX.2 / Qwen-Edit render on a venv that resolved Pillow 13 died with
#     ImportError: cannot import name '_IntegralLike' from 'numbers'
# Fleet 2026-10-17..19: 9 fresh 4.19.5 installs, every one installed after
# Pillow 13 was released; video was unaffected (nothing else imports _typing).
# mflux itself only asks for pillow>=12.1.1, so no resolver could know.
# scripts/pinokio/engine_constraints.txt now caps Pillow below 13 for every
# install into the engine venv and post_update.sh moves an existing 13 back.
# This check is the in-panel half: an image job on a venv outside that range
# stops before the subprocess, naming the cause and the way out.
MFLUX_JUDGED_PACKAGES = ("pillow",)
_REPO_ROOT = Path(__file__).resolve().parent     # tests point this at a fake tree


def _engine_constraint_specs(names=MFLUX_JUDGED_PACKAGES) -> dict:
    """{name: specifier string} for `names` from engine_constraints.txt."""
    out: dict = {}
    path = _REPO_ROOT / "scripts" / "pinokio" / "engine_constraints.txt"
    try:
        lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return out
    for raw in lines:
        line = raw.split("#", 1)[0].strip()
        m = re.match(r"^([A-Za-z0-9][A-Za-z0-9._-]*)\s*(.*)$", line)
        if not m:
            continue
        name = re.sub(r"[-_.]+", "-", m.group(1)).lower()
        if name in names and m.group(2):
            out[name] = m.group(2).strip()
    return out


def mflux_env_fault(bin_path) -> str:
    """"" when the venv that holds `bin_path` can import mflux's image code,
    else the reason and the way out. Judges only the panel's own venvs (the
    bundled ltx-2-mlx/env and image-gen/env); a custom mflux binary somewhere
    else is not ours to judge. Fails open: anything unreadable is ""."""
    try:
        repo_root = _REPO_ROOT
        venv = Path(bin_path).parent.parent
        if venv.resolve().parent.name not in ("ltx-2-mlx", "image-gen"):
            return ""
        if venv.resolve().parent.parent != repo_root.resolve():
            return ""
        if not (venv / "pyvenv.cfg").is_file():
            return ""
        specs = _engine_constraint_specs()
        if not specs:
            return ""
        from packaging.specifiers import SpecifierSet
        from packaging.version import Version
        have: dict = {}
        for site in venv.glob("lib/python*/site-packages"):
            for d in site.iterdir():
                if not d.name.endswith(".dist-info"):
                    continue
                name, _, ver = d.name[:-len(".dist-info")].rpartition("-")
                key = re.sub(r"[-_.]+", "-", name).lower()
                if key in specs and ver:
                    have[key] = ver
        for key, spec in specs.items():
            ver = have.get(key)
            if ver and not SpecifierSet(spec).contains(Version(ver), prereleases=True):
                return (f"The image engine cannot start: its venv has {key.capitalize()} "
                        f"{ver}, and mflux works only with {key.capitalize()} {spec} "
                        f"(it stops with \"cannot import name '_IntegralLike'\"). "
                        + _dist.say(
                            "Press Update in Pinokio, then restart - Update puts it back "
                            "in about a minute and keeps every model. Video renders are "
                            "not affected.",
                            "Report it with Help \u2192 Report a Bug\u2026 Video renders "
                            "are not affected."))
    except Exception:                                          # noqa: BLE001
        return ""
    return ""


# ---- LoRAs: what reaches mflux, and what must stop before it ----------------
def mflux_lora_stack(config: ImageEngineConfig, fam: str | None = None,
                     on_log=None) -> tuple[list[str], list[float]]:
    """The LoRA paths + scales the mflux CLI will really be handed.

    One function for the command builder AND the pre-launch check, so the
    two can never disagree about which adapters ride along.

    2026-05-31 review fix (C2): the default config ships the Qwen-Edit
    Lightning LoRA (qwen_edit is the UI default). If the engine is switched
    to a FLUX family (e.g. via engine_override="auto") while that LoRA is
    still in the config, mflux would load a Qwen-architecture LoRA onto a
    FLUX transformer — a ~50s model load followed by a no-op or crash. A
    Qwen LoRA cannot apply to a non-Qwen model, so drop cross-family LoRAs
    (and their paired scales, kept index-aligned) up front and log it."""
    fam = fam or _resolve_mflux_family(config)
    paths = list(config.mflux_lora_paths or [])
    scales = list(config.mflux_lora_scales or [])

    def _log(msg: str) -> None:
        if on_log is not None:
            try: on_log(msg)
            except Exception:  # noqa: BLE001
                pass

    if fam == "ideogram" and paths:
        # Ideogram 4 CANNOT consume external LoRAs: its transformer key
        # names share zero overlap with Qwen/FLUX LoRA keys, so mflux's
        # loader matches 0/2304 keys yet prints "applied successfully" — a
        # silent no-LoRA render that makes users blame Ideogram for ignoring
        # their character. Drop ALL user LoRAs (not just Qwen ones) and log
        # honestly. This one chokepoint covers every entry path: the picker,
        # a selection carried over from an engine switch, and /image/agent.
        for lp in paths:
            _log(f"[lora] Ideogram cannot use external LoRAs — ignoring: {lp}")
        return [], []
    if fam != "qwen_edit" and paths:
        kept_p: list = []
        kept_s: list = []
        for i, lp in enumerate(paths):
            if "qwen" in str(lp).lower():
                _log(f"[lora] skipping Qwen LoRA on {fam} family (incompatible): {lp}")
                continue
            kept_p.append(lp)
            if i < len(scales):
                kept_s.append(scales[i])
        paths, scales = kept_p, kept_s
    return paths, scales


def _mflux_lora_resolvable(path: str) -> bool:
    """Would mflux's own LoRA resolver find `path`? Mirrors the rule table of
    mflux 0.18 (models/common/resolution/lora_resolution.py) minus the
    in-process registry, which no Phosphene caller fills: a file on disk; a
    `repo:file` / `hf:` collection; an `org/repo` id. Anything else — above
    all an absolute path whose file has gone — is
    `error: LoRA file not found`, raised by the CLI's argparse (exit 2)."""
    s = str(path or "").strip()
    if not s:
        return False
    try:
        if Path(s).expanduser().exists():
            return True
    except (OSError, ValueError):
        return False
    if s.startswith(("/", "~", "./", "../")):
        return False                    # a filesystem path, and it is not there
    if s.startswith("hf:"):
        rest = s[3:]
        return (":" in rest and "/" in rest) or rest.count("/") == 2
    if ":" in s and "/" in s:
        return True                     # repo:filename collection
    return s.count("/") == 1            # org/repo


#: How wide the FLUX.2 transformers are (attention heads x 128), from mflux
#: 0.18 model_config.py `transformer_overrides`: [klein] 4B 24 heads, [klein]
#: 9B 32 heads; FLUX.2 [dev] 48 heads.
FLUX2_WIDTH_NAMES = {3072: "FLUX.2 [klein] 4B", 4096: "FLUX.2 [klein] 9B",
                     6144: "FLUX.2 [dev]"}


def flux2_transformer_width(config: ImageEngineConfig) -> int | None:
    """The width of the FLUX.2 transformer this config runs, or None when it
    is not a FLUX.2 config or the variant cannot be told from its names."""
    fam = _resolve_mflux_family(config)
    if fam not in ("flux2", "flux2_edit"):
        return None
    base = (config.mflux_base_model
            or MFLUX_FAMILY_DEFAULTS.get(fam, {}).get("base_model") or "")
    for name in (str(config.mflux_model or ""), str(base)):
        s = name.lower()
        if "9b" in s:
            return 4096
        if "4b" in s or "klein" in s:
            return 3072
        if "flux.2-dev" in s or "flux2-dev" in s:
            return 6144
    return None


def flux2_guidance_is_fixed(config: ImageEngineConfig, fam: str | None = None) -> bool:
    """True when this config runs a distilled FLUX.2, which only takes guidance 1.0.

    Same rule as mflux 0.18's `mflux-generate-flux2` (and our TeaCache wrapper):
    a model whose name has no "base" in it is distilled. That CLI looks at
    --model alone. The edit CLI takes any value, so there a base architecture
    named in mflux_base_model counts as well."""
    fam = fam or _resolve_mflux_family(config)
    if fam not in ("flux2", "flux2_edit"):
        return False
    names = [str(config.mflux_model or "")]
    if fam == "flux2_edit":
        names.append(str(config.mflux_base_model or ""))
    return not any("base" in n.lower() for n in names)


def lora_input_width(path) -> int | None:
    """The width a LoRA was trained on: the most common input size of its
    down/A matrices (attention q/k/v/out and the MLP input all read the
    model's hidden width, so it dominates any full or attention-only
    adapter). Reads the safetensors header only. None when the file has no
    plain lora_A/lora_down pairs (LoKr, LoHa) or no width clearly leads."""
    import lora_compat
    header = lora_compat.read_tensor_header(path)
    counts: dict[int, int] = {}
    for key, meta in header.items():
        if not key.endswith((".lora_A.weight", ".lora_down.weight")):
            continue
        shape = meta.get("shape") if isinstance(meta, dict) else None
        if isinstance(shape, list) and len(shape) == 2:
            try:
                w = int(shape[1])
            except (TypeError, ValueError):
                continue
            counts[w] = counts.get(w, 0) + 1
    if not counts:
        return None
    width, hits = max(counts.items(), key=lambda kv: kv[1])
    return width if hits * 5 >= sum(counts.values()) * 2 else None   # >= 40 %


def lora_is_flux1_shaped(path, width: int) -> bool:
    """True when a LoRA as wide as the FLUX.2 model was made for FLUX.1.

    FLUX.1 is 3072 wide, the same as FLUX.2 [klein] 4B, so the width check
    passes it; its feed-forward writes 4 x width (12288; the BFL single-block
    linear1 7 x width), while FLUX.2 writes 6 x width (18432) and never 4 or
    7 x. mflux attaches it by key name and the first denoise step dies with
    "[broadcast_shapes] Shapes (1,1024,18432)" - hotfix H19 (5.0.19-5.0.28,
    7 renders on 2 Macs, "The render stopped on a layer-size mismatch")."""
    import lora_compat
    for key, meta in lora_compat.read_tensor_header(path).items():
        if not key.endswith((".lora_B.weight", ".lora_up.weight")):
            continue
        shape = meta.get("shape") if isinstance(meta, dict) else None
        if isinstance(shape, list) and len(shape) == 2 and shape[0] in (4 * width, 7 * width):
            return True
    return False


_SHAPE_ERROR_MARKS = ("[broadcast_shapes]", "[matmul]", "[addmm]", "Shapes (")


def _lora_shape_note(config: ImageEngineConfig, lora_paths, cause: str) -> "str | None":
    """The first line of an engine failure that a picked LoRA caused, or None.

    mflux attaches LoRAs by key name and never compares shapes, so a LoRA made
    for another model dies mid-denoise with an MLX shape error. The pre-launch
    check (mflux_lora_problem) reads the width of plain lora_A/lora_down
    adapters; LoKr/LoHa and full-delta files have none and pass it. Fleet
    4.19.16: "ValueError: [broadcast_shapes] Shapes (1,1024,18432) ..." five
    times on one Mac, every time with a style LoRA picked on Auto (18432 is
    [klein] 4B's feed-forward width, 3072 x 3 x 2). The card said only
    "mflux-generate-flux2 failed (exit 1)"; it now names the LoRA."""
    # The engine presets' own step-distillation adapters (Lightning) are made
    # for their model and are never the user's pick: they are not blamed.
    picked = [lp for lp in (lora_paths or [])
              if not any(k in str(lp).lower() for k in ("lightning", "lightx2v"))]
    if not picked or not cause or not any(m in cause for m in _SHAPE_ERROR_MARKS):
        return None
    names = [Path(str(lp)).name or str(lp) for lp in picked]
    want = flux2_transformer_width(config)
    model = FLUX2_WIDTH_NAMES.get(want) if want else None
    model = model or str(getattr(config, "mflux_model", "") or "this model")
    which = (f"the LoRA {names[0]}" if len(names) == 1 else
             "one of the LoRAs you picked (" + ", ".join(names) + ")")
    return (f"The render stopped on a layer-size mismatch, most likely because {which} "
            f"does not fit {model} (the engine said: {cause[:160]}). Un-pick it"
            f"{'' if len(names) == 1 else ', one at a time to find which'}, or pick a "
            f"LoRA made for {model}.")


def mflux_lora_problem(config: ImageEngineConfig) -> tuple[str, str] | None:
    """Why the LoRAs on this config would make mflux fail, or None.

    Returns (kind, message); kind is "missing", "damaged" or "mismatch".
    Checked BEFORE the engine starts, because each of these failed after it
    had (fleet 4.19.16):

    - "missing": an absolute LoRA path whose file has gone (a chip restored
      from a draft or Load Params after the LoRA was deleted or renamed).
      mflux-generate-qwen-edit / run_mflux_with_teacache.py exited 2 with
      "error: LoRA file not found" — 13 renders on one Mac in two days.
    - "damaged": a download cut short (the header says more bytes follow).
    - "mismatch": a FLUX.2 LoRA trained on a different FLUX.2 size. mflux
      attaches it by key name without comparing shapes, then the first
      denoise step dies with "ValueError: [matmul] Last dimension of first
      input ..." (a [klein] 9B or [dev] adapter, 4096/6144 wide, on the
      3072-wide [klein] 4B that Auto and Klein-Edit run).
    """
    if config.kind != "mflux":
        return None
    paths, _ = mflux_lora_stack(config)
    want = flux2_transformer_width(config)
    for lp in paths:
        s = str(lp or "").strip()
        name = Path(s).name or s
        if not _mflux_lora_resolvable(s):
            return ("missing",
                    f"The LoRA {name} is no longer on disk ({s}). It was moved, "
                    "renamed or deleted after it was picked - un-pick it in the "
                    "LoRA list (or pick it again), then generate again.")
        p = Path(s).expanduser()
        if not (p.is_file() and p.suffix.lower() == ".safetensors"):
            continue
        try:
            have = lora_input_width(p)
        except Exception as exc:                               # noqa: BLE001
            if type(exc).__name__ == "LoraCompatibilityError":
                return ("damaged", str(exc))
            continue
        if want and have == want and lora_is_flux1_shaped(p, want):
            runs = FLUX2_WIDTH_NAMES[want]
            return ("mismatch",
                    f"The LoRA {name} was made for FLUX.1 and cannot load on "
                    f"{runs}, the model this image engine runs. Un-pick it in "
                    f"the LoRA list, or pick a LoRA made for {runs}.")
        if want and have and have != want:
            made_for = FLUX2_WIDTH_NAMES.get(have)
            runs = FLUX2_WIDTH_NAMES[want]
            made = (f"was made for {made_for}" if made_for else
                    f"was made for a different model (its layers are {have} "
                    f"wide, {runs}'s are {want})")
            return ("mismatch",
                    f"The LoRA {name} {made} and cannot load on {runs}, the "
                    f"model this image engine runs. Un-pick it in the LoRA "
                    f"list, or pick a LoRA made for {runs}.")
    return None


# ---- Backends ---------------------------------------------------------------
def _generate_mock(prompt: str, n: int, width: int, height: int,
                   output_dir: Path, base_seed: int | None,
                   refs: list[str] | None = None) -> list[dict]:
    """Draw `n` distinguishable colored PNGs locally. Each carries a label
    with the candidate index + first ~60 chars of the prompt so the user
    can verify the UX flow without confusing identical images.
    """
    try:
        from PIL import Image, ImageDraw, ImageFont
    except ImportError as e:
        raise RuntimeError(
            "PIL not available — install Pillow to use the mock engine, "
            "or configure a real backend in Settings → Image generation."
        ) from e

    palette = [
        (220, 100, 80),  (80, 150, 220),  (220, 200, 80),  (130, 220, 130),
        (180, 100, 200), (240, 160, 100), (100, 200, 200), (180, 180, 180),
    ]
    font = None
    for path in [
        "/System/Library/Fonts/Supplemental/Arial.ttf",
        "/System/Library/Fonts/Helvetica.ttc",
    ]:
        try:
            font = ImageFont.truetype(path, max(18, height // 28))
            break
        except OSError:
            continue
    if font is None:
        font = ImageFont.load_default()

    results = []
    for i in range(n):
        color = palette[i % len(palette)]
        img = Image.new("RGB", (width, height), color)
        draw = ImageDraw.Draw(img)

        # Subtle gradient stripe on top so candidates aren't perfectly flat
        for y in range(0, height // 4):
            tint = 1 - (y / (height // 4)) * 0.4
            stripe = tuple(min(255, int(c * tint + 20)) for c in color)
            draw.line([(0, y), (width, y)], fill=stripe)

        title = f"Mock candidate {i + 1}"
        body = (prompt or "")[:120]
        draw.text((24, 24), title, fill=(255, 255, 255), font=font)
        # Word-wrap the body
        words = body.split()
        line = ""
        y = 24 + (font.size if hasattr(font, "size") else 18) + 12
        for w in words:
            test = (line + " " + w).strip()
            if len(test) > 36:
                draw.text((24, y), line, fill=(255, 255, 255), font=font)
                y += (font.size if hasattr(font, "size") else 18) + 6
                line = w
            else:
                line = test
        if line:
            draw.text((24, y), line, fill=(255, 255, 255), font=font)

        seed = (base_seed if base_seed is not None else 1000) + i
        out_path = output_dir / f"cand_{i:02d}_mock.png"
        img.save(out_path, "PNG")
        results.append({
            "png_path": str(out_path), "seed": seed, "engine": "mock",
            "width": width, "height": height,
            # Mock doesn't compose refs into the output. Surface this
            # explicitly so callers (panel /image/generate, agent
            # generate_shot_images) can warn the user that picking a
            # ref didn't influence the result.
            "refs_ignored": bool(refs),
        })
    return results


_EXC_LINE_RX = re.compile(r"^[A-Za-z_][\w.]*(?:Error|Exception|Interrupt|Exit)\s*:\s*\S")
_NOISE_PREFIXES = ("Traceback", 'File "', "During handling", "The above exception",
                   "^^^", "~~~", "[", "step")


def _subprocess_cause_line(lines) -> str:
    """The line in a dead engine subprocess's tail that names the cause: the
    last `SomethingError: ...` line, else the last line that is not traceback
    scaffolding or a progress bar, else "". Same rule as the panel's
    failure_line() (mlx_ltx_panel.py), kept here because this module is
    imported by the panel, not the other way round."""
    clean = [str(t).strip() for t in (lines or ()) if str(t or "").strip()]
    for t in reversed(clean):
        if _EXC_LINE_RX.match(t):
            return t
    for t in reversed(clean):
        if (not t.startswith(_NOISE_PREFIXES) and not t[0].isdigit()
                and "%|" not in t and "it/s]" not in t and "s/it]" not in t):
            return t
    return ""


def _generate_mflux(prompt: str, n: int, width: int, height: int,
                    output_dir: Path, base_seed: int | None,
                    config: ImageEngineConfig,
                    refs: list[str] | None = None,
                    on_log: "callable | None" = None, diagnostic=None, hold: dict | None = None, read: list[int] | None = None) -> list[dict]:
    """Subprocess the right `mflux-generate-*` binary ONCE for all `n` seeds.

    Pre-2026-05-08 this spawned one subprocess per candidate, paying the
    ~30-60 s model-load cost N times. mflux's per-family CLIs already
    loop internally over `args.seed`, loading the model exactly once
    and looping over `for seed in args.seed: image = qwen.generate_image(...)`.
    By passing every seed in a single invocation and using mflux's
    `{seed}` template in `--output`, we drop wall-time on n=4 batches
    from "4 × (load + gen)" to "1 × load + 4 × gen", which is a
    3-4× speedup on Lightning configs and a 1.3-1.6× speedup on
    raw 8-step Q4. Bigger when generation itself is fast (load dominates).

    Family is inferred from `config.mflux_model` (or taken from
    `config.mflux_family` when set). FLUX.1 / FLUX.2 / Z-Image /
    Z-Image-Turbo / FIBO / Qwen / Qwen-Edit / Kontext each have their
    dedicated CLI from mflux 0.17.x.

    `config.mflux_lora_paths` + `config.mflux_lora_scales` plumb through
    to `--lora-paths` and `--lora-scales`. The intended use is a
    Lightning LoRA on qwen_edit:
      mflux_lora_paths = ["lightx2v/Qwen-Image-Edit-2511-Lightning"]
      mflux_lora_scales = [1.0]
      mflux_steps = 4
    which lands at ~10-15 s/image vs ~5 min for raw 30-step gen.

    Recommended defaults (May 2026):
      - **Qwen-Image-Edit-2509** — Apache 2.0, multi-ref. Iteration:
        Q4 + 8 steps, ~1 min/image. Final: Q8 + 30 steps, ~5 min.
      - **FLUX.2 [klein] 4B 4-bit** — Apache 2.0, 4 steps, ~4.3 GB.
      - **Z-Image-Turbo 4-bit** — Apache 2.0, 9 steps, ~5.9 GB.

    First run downloads weights (4-34 GB depending on family) to
    ~/.cache/huggingface. Subsequent calls use the cached copy.
    """
    import os
    import random
    import subprocess
    import sys  # sys.executable used by the TeaCache wrap fallback below

    config = mflux_for_refs(config, refs)
    bin_path = _resolve_mflux_bin(config)
    fam = _resolve_mflux_family(config)
    bin_name = MFLUX_FAMILY_BIN.get(fam, "mflux-generate")
    fam_defaults = MFLUX_FAMILY_DEFAULTS.get(fam, MFLUX_FAMILY_DEFAULTS["flux1"])

    install_problem = None
    if not bin_path and MFLUX_AUTOINSTALL is not None:
        # The Mac app's studio adds the missing engine itself, once, inside
        # this job (fw-20261107-1904), then carries on with the image.
        try:
            install_problem = MFLUX_AUTOINSTALL(on_log)
        except Exception as exc:                                  # noqa: BLE001
            install_problem = f"the install could not run: {exc}"
        # The program for pictures came with it: the first picture somebody ever gave was dropped like all of them had been.
        config = mflux_for_refs(config, refs)
        bin_path = _resolve_mflux_bin(config)
        fam = _resolve_mflux_family(config)
        bin_name = MFLUX_FAMILY_BIN.get(fam, "mflux-generate")
        fam_defaults = MFLUX_FAMILY_DEFAULTS.get(fam, MFLUX_FAMILY_DEFAULTS["flux1"])

    if not bin_path or (hold and fam != "flux2_edit"):
        raise RuntimeError(mflux_missing_message(MFLUX_FAMILY_BIN["flux2_edit"] if hold else bin_name, "flux2_edit" if hold else fam, install_problem))

    # 4.19.6: a Pillow the engine cannot import stops HERE, in a second, with
    # the way out - not 30 s later as an ImportError from inside mflux.
    _env_fault = mflux_env_fault(bin_path)
    if _env_fault:
        raise RuntimeError(_env_fault)

    # qwen_edit and flux2_edit BOTH refuse to start without --image-paths
    # (mflux argparse marks it required on both edit-flavored CLIs).
    # Catch here with a clear validation error instead of letting the
    # user wait minutes for a confusing argparse failure.
    if fam in ("qwen_edit", "flux2_edit") and not refs:
        raise ValueError(
            f"{fam} needs at least 1 reference image — drop "
            "a photo into one of the 3 reference slots above, or switch "
            "the Engine dropdown to FLUX.2 [klein] / Z-Image-Turbo for "
            "text-only generation."
        )

    # Effective steps + guidance: prefer user-set values if non-zero,
    # otherwise fall back to the family default.
    eff_steps = config.mflux_steps if config.mflux_steps > 0 else fam_defaults["steps"]
    eff_guidance = (config.mflux_guidance
                    if config.mflux_guidance is not None
                    else fam_defaults["guidance"])
    # A LIGHTNING ADAPTER RUNS AT GUIDANCE 1.0, whatever the family default.
    # Lightning is a step distillation trained without CFG; the qwen_edit
    # family default (4.0) is the 40-step Quality recipe's true-CFG. Reference
    # Edit Fast, the dataclass default and the auto-promotion all carry the
    # Lightning LoRA with guidance unset, so they sent `--guidance 4.0`
    # (Codex UI-03, 2026-09-24). An explicit mflux_guidance still wins.
    if (config.mflux_guidance is None
            and any("lightning" in str(lp).lower() for lp in (config.mflux_lora_paths or []))):
        eff_guidance = 1.0
    # A DISTILLED FLUX.2 RUNS AT GUIDANCE 1.0, whatever was saved (fleet
    # 5.2.19, 26 Dec 2026). Changing the picture engine merges into the saved
    # config, so a guidance set for another model (Qwen Quality's 4.0) stayed
    # behind and mflux exited 2: "--guidance is only supported for FLUX.2 base
    # models. Use --guidance 1.0." Base models keep the saved value.
    if eff_guidance != 1.0 and flux2_guidance_is_fixed(config, fam):
        if on_log is not None:
            try: on_log(f"guidance {eff_guidance:g} ignored: this FLUX.2 model only runs at 1.0")
            except Exception:  # noqa: BLE001
                pass
        eff_guidance = 1.0

    # Build the seed list. mflux's CLI loops `for seed in args.seed`
    # AFTER loading the model exactly once, so passing all seeds at
    # once amortizes the cold-start cost across N images.
    if base_seed is not None:
        seeds = [base_seed + i for i in range(n)]
    else:
        # Equivalent to mflux's --auto-seeds N but explicit — gives us
        # the seed values up-front so we can map them to output paths.
        seeds = [random.randint(0, 2**31 - 1) for _ in range(n)]

    # Output path uses mflux's `{seed}` template — `--output cand_{seed}_mflux.png`
    # writes one file per seed value (see qwen_image_edit_generate.py:61
    # `Path(args.output.format(seed=seed))`). Including the seed in the
    # filename also guarantees no collisions if the user resubmits the
    # same shot label without `append: true`.
    output_template = str(output_dir / "cand_{seed}_mflux.png")

    # Ideogram 4 takes a DIFFERENT argv shape than every other mflux CLI:
    #   - the prompt is a JSON document (braces break shell --prompt
    #     quoting), so mflux reads it via --prompt-file <path>. We write
    #     the prompt string VERBATIM to a temp .json and pass that path.
    #   - --steps / --guidance are warned-and-ignored (the preset defines
    #     them) so we omit them; the preset goes on --preset.
    #   - --image-paths is unsupported (text-to-image).
    #   - -q defaults to 6 (the config builder passes mflux_quantize=6 for
    #     normal Ideogram, 4 for fast mode). Quantizing the fp8 weights on
    #     load gives smaller/faster GPU kernels — the only thing that helps
    #     slower Apple GPUs (M1/M2) clear the macOS Metal command-buffer
    #     watchdog (ml-explore/mlx#3267, wontfix). Raw fp8 (no -q) renders
    #     but is far slower and trips the watchdog on M1; q6 is the M1-safe
    #     default cocktailpeanut validated, q4 halves RAM again for ≤16 GB.
    # The temp file is deleted in the `finally` after the subprocess ends
    # (it must outlive the child, which reads it during model setup).
    ideogram_prompt_file: str | None = None
    if fam == "ideogram":
        import tempfile
        # Reference bridge: Ideogram has no image input, so when the user
        # enabled it AND dropped reference image(s), vision-caption the
        # first ref(s) with local Gemma 3 in a SEPARATE subprocess and
        # splice the caption into the prompt. The subprocess (not an
        # in-process load) matters here: Gemma's ~6 GB RSS is reclaimed by
        # the OS the moment it exits — BEFORE we launch the ~24 GB Ideogram
        # render below — so the two never coexist. The whole block is
        # best-effort: any failure/timeout falls back to plain text-to-
        # image with a warning and NEVER breaks the render.
        eff_prompt = prompt
        if config.ideogram_reference_bridge and refs and prompt.lstrip().startswith("{"):
            # Layout-mode prompts are a serialized Ideogram JSON caption (the
            # on-canvas editor). Appending a plain-text reference description
            # would corrupt the JSON and mflux would silently drop the whole
            # structured layout. Skip the bridge — the UI also hides the toggle
            # in Layout mode, so this is a belt-and-suspenders guard.
            if on_log is not None:
                try: on_log("reference bridge skipped — Layout caption uses the canvas, not a reference")
                except Exception:  # noqa: BLE001
                    pass
        elif config.ideogram_reference_bridge and refs:
            try:
                # Same interpreter that runs mflux (the venv python sits
                # next to bin_path), mirroring the TeaCache wrap fallback.
                bin_dir = Path(bin_path).parent
                cap_py = bin_dir / "python3"
                if not cap_py.is_file():
                    cap_py = bin_dir / "python"
                if not cap_py.is_file():
                    cap_py = Path(sys.executable)
                cap_helper = (Path(__file__).resolve().parent
                              / "caption_reference_vision.py")
                cap_cmd = [str(cap_py), str(cap_helper)]
                for r in refs[:3]:                       # first 3 refs only
                    cap_cmd += ["--image", str(Path(r).resolve())]
                if on_log is not None:
                    try: on_log("captioning reference with Gemma 3 vision…")
                    except Exception:  # noqa: BLE001
                        pass
                cap_res = subprocess.run(
                    cap_cmd, capture_output=True, text=True, errors="replace",
                    env=_clean_subprocess_env(), timeout=180,
                )
                if cap_res.returncode != 0:
                    raise RuntimeError(
                        (cap_res.stderr or "captioner exited non-zero").strip())
                # Prefer the CAPTION_JSON marker line; fall back to the
                # last non-empty stdout line.
                caption = ""
                for ln in cap_res.stdout.splitlines():
                    if ln.startswith("CAPTION_JSON:"):
                        try:
                            caption = json.loads(
                                ln.split("CAPTION_JSON:", 1)[1].strip()
                            ).get("caption", "")
                        except Exception:  # noqa: BLE001
                            caption = ""
                if not caption:
                    tail = [ln for ln in cap_res.stdout.splitlines() if ln.strip()]
                    caption = tail[-1].strip() if tail else ""
                if not caption:
                    raise RuntimeError("captioner returned no caption")
                eff_prompt = (
                    f"{prompt}\n\nVisual reference to echo (subject, "
                    f"composition, palette, lighting, style): {caption}")
                if on_log is not None:
                    try: on_log(f"reference caption: {caption[:120]}…")
                    except Exception:  # noqa: BLE001
                        pass
            except Exception as e:        # noqa: BLE001 — never break the render
                if on_log is not None:
                    try: on_log(f"reference caption failed ({e}); rendering text-only")
                    except Exception:  # noqa: BLE001
                        pass
                eff_prompt = prompt
        _fd, ideogram_prompt_file = tempfile.mkstemp(
            suffix=".json", prefix="ideogram_prompt_",
        )
        with os.fdopen(_fd, "w", encoding="utf-8") as _pf:
            _pf.write(eff_prompt)
        cmd = [
            bin_path,
            "--model", config.mflux_model,
            "--prompt-file", ideogram_prompt_file,
            "--output", output_template,
            "--width", str(width),
            "--height", str(height),
            "--preset", (config.mflux_preset or "V4_DEFAULT_20"),
        ]
        if config.mflux_quantize:                       # None/0 → raw fp8; 4 → fast mode
            cmd += ["-q", str(config.mflux_quantize)]
        cmd += ["--seed", *[str(s) for s in seeds]]
    else:
        cmd = [
            bin_path,
            "--model", config.mflux_model,
            "--prompt", prompt,
            "--output", output_template,
            "--steps", str(eff_steps),
            "--width", str(width),
            "--height", str(height),
            *(["-q", str(config.mflux_quantize)] if config.mflux_quantize else []),
            "--guidance", str(eff_guidance),
            "--seed", *[str(s) for s in seeds],
        ]
        # RAM-rig verified (ramc-is2-zimage-1024-lowram-16gb-abc / 64gb-ctrl):
        # `--low-ram` cuts Z-Image-Turbo 4-bit peak footprint from 12.02 GiB MLX
        # (27.18 GiB cached on 64 GB) down to 6.37 GiB with bit-identical pixels
        # (md5 7118c3ae303e) and zero speed penalty (54.3s vs 54.35s), unlocking 16 GB Macs.
        if fam in ("z_image_turbo", "z_image"):
            cmd.append("--low-ram")
    # Reference image input — three different argument shapes across
    # mflux's edit-flavored CLIs:
    #   qwen_edit  / flux2_edit  : --image-paths (plural, 1+ images)
    #   kontext                  : --image-path  (singular, 1 image only)
    # Other families silently drop refs and tag refs_ignored=True.
    # mflux v0.17+. Adding more edit families? Update this dispatch.
    refs_used: list[str] = []
    if refs and fam in ("qwen_edit", "flux2_edit"):
        refs_used = [str(Path(r).resolve()) for r in refs]
        cmd.extend(["--image-paths", *refs_used])
    elif refs and fam == "kontext":
        # kontext only consumes a single image. Use the first ref;
        # the agent's tools.py refs validation already caps at 3 so
        # we silently take refs[0] without warning here.
        refs_used = [str(Path(refs[0]).resolve())]
        cmd.extend(["--image-path", refs_used[0]])
    # Optional Lightning / acceleration LoRAs.
    # Translate any `repo_id:filename.safetensors` entries to real local
    # paths via hf_hub_download — the mflux CLI's --lora-paths accepts
    # ABSOLUTE files only; its repo-shorthand was removed and now errors
    # with "Could not find LoRA file ... in downloaded files". Paths that
    # look like real files or that don't contain a colon are passed
    # through untouched.
    # Which adapters ride along (cross-family drops) is mflux_lora_stack's
    # call, shared with the pre-launch check below so the two cannot drift.
    _lora_paths_in, _lora_scales_in = mflux_lora_stack(config, fam, on_log)
    # 4.19.17 (fleet 4.19.16): a LoRA that cannot load stops HERE, before the
    # engine spends a model load on it - see mflux_lora_problem. The panel's
    # queue worker asks the same question first and answers as a refusal; this
    # is the backstop for every other caller (/image/generate, agents).
    _lora_problem = mflux_lora_problem(config)
    if _lora_problem:
        raise ValueError(_lora_problem[1])
    if _lora_paths_in:
        resolved_paths: list[str] = []
        for lp in _lora_paths_in:
            lp_str = str(lp)
            # Path with a colon → repo:filename collection syntax. Skip
            # if the file already exists locally (e.g. a Civitai LoRA
            # under panel_uploads or an absolute /Users/... path).
            if ":" in lp_str and not Path(lp_str).exists():
                try:
                    repo_id, filename = lp_str.split(":", 1)
                except ValueError:
                    resolved_paths.append(lp_str)
                    continue
                try:
                    from huggingface_hub import hf_hub_download
                    cached = hf_hub_download(repo_id=repo_id, filename=filename)
                    if on_log is not None:
                        try: on_log(f"[lora] resolved {lp_str} -> {cached}")
                        except Exception:  # noqa: BLE001
                            pass
                    resolved_paths.append(cached)
                except Exception as e:        # noqa: BLE001
                    if on_log is not None:
                        try: on_log(f"[lora] WARN: could not resolve {lp_str}: {e}")
                        except Exception:  # noqa: BLE001
                            pass
                    resolved_paths.append(lp_str)
            else:
                resolved_paths.append(lp_str)
        cmd.append("--lora-paths")
        cmd.extend(resolved_paths)
        if _lora_scales_in:
            # 2026-05-31 review fix (C3): catch a scales/paths length mismatch
            # HERE rather than letting mflux discover it after a ~50s model
            # load and crash with an opaque error.
            if len(_lora_scales_in) != len(resolved_paths):
                raise ValueError(
                    f"LoRA scales/paths length mismatch: {len(_lora_scales_in)} "
                    f"scale(s) vs {len(resolved_paths)} path(s) — check "
                    f"mflux_lora_scales / mflux_lora_paths in the engine config")
            cmd.append("--lora-scales")
            cmd.extend(str(s) for s in _lora_scales_in)
    # When `--model` is a HuggingFace id or local path (contains a
    # slash or starts with `~`), mflux needs `--base-model` to know
    # which architecture to instantiate. Fall through to the per-family
    # default if the user hasn't set one.
    looks_like_path = ("/" in config.mflux_model
                       or config.mflux_model.startswith("~"))
    if looks_like_path:
        base = (config.mflux_base_model
                or fam_defaults.get("base_model") or "")
        if base:
            cmd.extend(["--base-model", base])

    # Inherit env so HF_HOME / HF_TOKEN are honored for the one-time
    # weight download. Family-aware total timeout — first run can pull
    # 22-34 GB for qwen_edit which makes the cold-start much longer
    # than steady-state. Per-family steady-state per-image is roughly:
    #   flux2 / z_image_turbo: ~15 s @ 4-9 steps Q4
    #   qwen_edit:             ~30 s @ 8 steps Q4 / ~5 min @ 30 steps Q8
    # Plus the one-time load, plus first-run download.
    env = _clean_subprocess_env()
    # Ideogram (raw fp8 DiT) overruns the macOS Metal command-buffer
    # watchdog on slower Apple GPUs — the subprocess aborts with
    # kIOGPUCommandBufferCallbackErrorImpactingInteractivity / SIGABRT
    # (exit -6). Disabling MLX's kernel compile and forcing fast Metal
    # sync make MLX submit shorter command buffers that stay under the
    # watchdog. Found by cocktailpeanut getting Ideogram to run on an
    # M1 Max 64 GB (ml-explore/mlx#3267, upstream wontfix). Ideogram-only
    # so the other mflux families keep mx.compile.
    if fam == "ideogram":
        env.setdefault("MLX_DISABLE_COMPILE", "1")
        env.setdefault("MLX_METAL_FAST_SYNCH", "1")
    # H17 (fleet, 11-17 Nov): Qwen-Edit was stopped by the macOS Metal
    # watchdog (SIGABRT, error_class metal_watchdog) on M1 Max, M2 Max and
    # M4 Max 36 GB - 9 failures, 3 Macs, most within 2 minutes. The watchdog
    # times ONE command buffer; smaller buffers keep each one under it and
    # change no kernel, so the picture is bit-identical. Same buffer size
    # the LTX helper uses on M1/M2 (GPU_STEPS_M1M2 in mlx_ltx_panel.py).
    if fam == "qwen_edit":
        env.setdefault("MLX_MAX_OPS_PER_BUFFER", "10")
        env.setdefault("MLX_MAX_MB_PER_BUFFER", "10")
    # FBCache toggle for the Qwen-Edit transformer (skips middle blocks
    # when the layer-0 residual is stable step-to-step). The patch is
    # injected by patch_mflux_fbcache.py at install/update time and is
    # a no-op unless MFLUX_FB_CACHE=1 is set in the subprocess env.
    # Enabled for the SHORT Qwen tiers only. At 4-step Lightning the
    # per-step residual deltas are usually large enough that no cache
    # hits land (no gain, no harm); at 8 steps we measured ~28% speedup
    # with identical visual output. At 40 steps it was NEVER measured,
    # and there the inter-step deltas shrink enough that the skip path
    # (a direct replay of a stale pre-last-layer state, no consecutive-
    # skip cap) can serve dozens of middle steps from one cache — the
    # second contributor to the 2026-08-30 Quality-tier noise. Long
    # schedules run honest until a long-schedule measurement exists.
    if fam == "qwen_edit" and int(config.mflux_steps or 0) <= 12:
        env["MFLUX_FB_CACHE"] = "1"
        env.setdefault("MFLUX_FB_THRESHOLD", "0.15")
        env.setdefault("MFLUX_FB_KEEP_LAST", "8")
    # TeaCache wrap for FLUX.2 (mlx-teacache 0.4.1, github.com/IonDen/
    # mlx-teacache, MIT). Skip-decodes ~3/25 timesteps on the base
    # 25-step Klein at SSIM>0.99 and ~1.25x on the distilled 4-step path
    # (mostly mx.compile avoid). Default on — set MFLUX_TC_FLUX=0 to
    # bypass. We export the env var unconditionally so the wrapper
    # subprocess sees the threshold; the wrapper itself decides whether
    # to wrap based on MFLUX_TC_FLUX. The bin_path swap below is what
    # actually launches the wrapper instead of bare mflux-generate-flux2.
    if fam == "flux2" and os.environ.get("MFLUX_TC_FLUX", "1").strip().lower() not in ("0", "false", "no"):
        env["MFLUX_TC_FLUX"] = "1"
        env.setdefault("MFLUX_TC_FLUX_THRESH", "0.20")
    per_image_budget = 60 if fam in ("flux2", "z_image_turbo") else 360
    cold_start_budget = 240 if fam in ("flux2", "z_image_turbo") else 1800
    timeout_s = cold_start_budget + per_image_budget * n

    # TeaCache bin-path swap: when wrapping is on, the subprocess command
    # becomes `<venv-python> run_mflux_with_teacache.py <args...>` instead
    # of the bare CLI. The wrapper imports mlx_teacache + monkey-patches
    # Flux2Klein.generate_image to enter apply_teacache, then defers to
    # mflux's own flux2_generate.main() with sys.argv intact — so the
    # argv contract (--model / --prompt / --output / --steps / --lora-
    # paths / ...) is exactly what bare mflux expects. If the import or
    # patch fails the wrapper itself shells back out to the bare CLI, so
    # there's no scenario where this swap loses a render — only the
    # speedup.
    if fam == "flux2" and env.get("MFLUX_TC_FLUX") == "1":
        # bin_path is .../ltx-2-mlx/env/bin/mflux-generate-flux2; the
        # corresponding python is the sibling python3 in the same bin/.
        # Use sys.executable as a sanity fallback if the inferred path
        # doesn't exist (e.g. the user has a non-standard mflux install
        # via mflux_python_path that lives outside our venv layout).
        bin_dir = Path(bin_path).parent
        venv_py = bin_dir / "python3"
        if not venv_py.is_file():
            venv_py = bin_dir / "python"
        if not venv_py.is_file():
            venv_py = Path(sys.executable)
        wrapper = Path(__file__).resolve().parent / "run_mflux_with_teacache.py"
        if wrapper.is_file():
            cmd[:1] = [str(venv_py), str(wrapper)]
            if on_log is not None:
                try: on_log(f"[mflux-teacache] wrap on (thresh={env.get('MFLUX_TC_FLUX_THRESH')})")
                except Exception:  # noqa: BLE001
                    pass

    # mflux's own program, started by ours: it looks at every picture in its own shape, and a photo that is made larger stays
    # in its place while the rest is drawn (Expand).
    if fam == "flux2_edit":
        homes = (Path(bin_path).parent, Path(bin_path).resolve().parent)
        venv_py = next((p for home in homes for p in (home / "python3", home / "python") if p.is_file()), None)
        if venv_py or hold:
            cmd[:1] = [str(venv_py or sys.executable), str(Path(__file__).resolve().parent / "scripts" / "flux2_hold.py")]
        env.pop("PHOS_FLUX2_HOLD", None)
        env.pop("PHOS_FLUX2_READ", None)
        if read:
            env["PHOS_FLUX2_READ"] = json.dumps([int(v) for v in read])
            cmd.append("--low-ram")
    if hold:
        cmd[cmd.index("--steps") + 1] = str(eff_steps + 1)      # it begins with the second one
        env["PHOS_FLUX2_HOLD"] = json.dumps({"seen": list(hold["seen"]), "at": list(hold["at"]), **({"keep": False} if hold.get("keep") is False else {})})

    # Switched to Popen + line-streaming so the panel can surface mflux's
    # tqdm progress bars (`[12/30]`-style step lines) and weight-download
    # status to the user while the subprocess runs. Capturing both
    # stdout and stderr to one stream so the line ordering matches what
    # mflux actually printed; tail of the stream is kept for inclusion
    # in any error message.
    #
    # Use select() with a poll interval so the deadline check fires even
    # when the child goes silent (e.g. model-load hang, Metal driver
    # deadlock, stuck weight download). Previous design used blocking
    # `for raw in iter(readline, "")` which could block forever if mflux
    # stopped flushing — the deadline check after each line never tripped
    # and the queue worker hung indefinitely.
    # China (5.0.76): huggingface.co unreachable -> the model comes from the checked mirror
    # first, verified, and the engine then loads it offline (no 30 s waits on a blocked host).
    _seeded = False
    if _is_hf_repo_id(getattr(config, "mflux_model", None)):
        _seeded = mirror_seed_hub(config.mflux_model, env, on_log)
    # A download that stopped partway must resume, not crash (#73). Not after a mirror seed:
    # the engine runs offline on the checked copy, and a stray partial file must not make
    # the repair remove the snapshot just laid out.
    if not _seeded and _is_hf_repo_id(getattr(config, "mflux_model", None)):
        _partial = repair_partial_hf_download(config.mflux_model, env)
        if _partial and on_log is not None:
            try:
                on_log(f"[download] {config.mflux_model} was interrupted at "
                       f"{_partial['on_disk_gb']} GB ({_partial['incomplete']} files "
                       f"unfinished) — continuing it before this render. "
                       f"Finished files are kept; an unfinished one may start "
                       f"again from its beginning.")
            except Exception:  # noqa: BLE001
                pass

    import collections
    import select
    last_lines: collections.deque[str] = collections.deque(maxlen=64)
    stderr_tail = ""
    timed_out = False
    cancelled = False
    stopped_by_panel = False
    image_diagnostics.attempt(diagnostic, "spawn", cmd)
    _spawned_at = time.time()
    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        env=env,
        text=True, errors="replace",
        bufsize=1,
        # Own process group so the Popen.terminate/kill below escalates
        # to the entire mflux+MLX subtree (mflux can spawn helper procs
        # for download / Metal init that survive a parent kill).
        start_new_session=True,
    )
    # Register before the wait loop so /stop can find this proc.
    try:
        _register_active_proc(proc)
        # Activity-based (stall) timeout, NOT a fixed total deadline: the model
        # download runs INSIDE this subprocess, and on a slow connection a
        # 20-34 GB first-run pull can exceed any fixed render budget. The old
        # fixed deadline killed a slow-but-progressing download mid-fetch — so a
        # brand-new user's first generation just "failed" with a partial model.
        # Reset the deadline on every output line (download "Fetching i/N" lines
        # stream per file; render emits step lines every few seconds), so we
        # only abort on a genuine STALL — no output for `stall_budget`. A
        # generous absolute cap is the runaway backstop.
        stall_budget = _MFLUX_STALL_SECONDS                  # 30 min of silence = stuck
        hard_cap = time.time() + max(timeout_s, 14400.0)   # 4 h absolute backstop
        # The download writes to disk for many minutes while its stdout is
        # silent OR floods \r-progress that readline() blocks on — either way
        # the read loop below can't tick a stall clock during the pull. So
        # liveness is owned by a DAEMON THREAD (a separate thread can't be
        # starved by readline blocking — the GIL releases during blocking I/O):
        # it polls the model's cache dir (growth = download alive) while the
        # read loop stamps `_alive` on each render line (render alive). It kills
        # the subprocess only on a GENUINE stall — neither disk nor stdout for
        # stall_budget — and emits a GB readout. (HiDream uses the same idea.)
        # Same hub root as the repair (HF_HUB_CACHE, then HF_HOME, then the
        # default): it used to read HF_HOME only.
        dl_dir = ((_hf_hub_root(env)
                   / ("models--" + config.mflux_model.replace("/", "--")))
                  if getattr(config, "mflux_model", None) else None)
        def _dl_gb() -> float:
            try:
                if not dl_dir or not dl_dir.exists():
                    return -1.0
                total = 0
                for _root, _dirs, _files in os.walk(dl_dir):
                    for _f in _files:
                        _fp = os.path.join(_root, _f)
                        try:
                            if not os.path.islink(_fp):   # skip snapshot symlinks → no double count
                                total += os.path.getsize(_fp)
                        except OSError:
                            pass
                return total / 1e9
            except Exception:  # noqa: BLE001
                return -1.0
        _alive = [time.time()]
        _wd_stop = threading.Event()
        _wd_killed = [False]
        def _watchdog() -> None:
            _last = _dl_gb()
            while not _wd_stop.wait(_MFLUX_WATCHDOG_POLL):
                _sz = _dl_gb()
                # Compared with the LAST SAMPLE, not the largest one seen
                # (4.19.18): the Xet downloader restarts an unfinished file
                # from 0, the folder shrinks by gigabytes, and a max-so-far
                # test showed no progress (and stamped no liveness) until
                # the file had grown back past its old size.
                _moved, _line = download_progress_step(_last, _sz)
                if _moved:
                    _alive[0] = time.time()
                    if _line and on_log is not None:
                        try: on_log(_line)
                        except Exception:  # noqa: BLE001
                            pass
                _last = _sz
                if (time.time() - _alive[0] > stall_budget) or (time.time() > hard_cap):
                    _wd_killed[0] = True
                    try: os.killpg(os.getpgid(proc.pid), 15)   # SIGTERM tree → readline EOFs
                    except (OSError, ProcessLookupError):
                        pass
                    return
        threading.Thread(target=_watchdog, name="mflux-dl-watchdog", daemon=True).start()
        poll_interval = 0.5
        if proc.stdout is not None:
            while True:
                # Wait up to poll_interval for a readable line; fall
                # through to the deadline + exit-status check otherwise.
                ready, _, _ = select.select(
                    [proc.stdout], [], [], poll_interval,
                )
                if ready:
                    try:
                        raw = proc.stdout.readline()
                    except (OSError, ValueError):
                        # Pipe closed — child likely exited; let the
                        # poll() / wait() branch below handle it.
                        raw = ""
                    if raw == "":
                        # EOF — readline returns "" only at end-of-stream
                        # for text-mode pipes. Drop into the post-loop
                        # cleanup (waits for rc).
                        break
                    line = raw.rstrip("\n")
                    if line:
                        _alive[0] = time.time()                 # render/output activity → alive
                        image_diagnostics.attempt(diagnostic, "line", line)
                        last_lines.append(line)
                        if on_log is not None:
                            try:
                                on_log(line)
                            except Exception:        # noqa: BLE001
                                # A buggy logger callback must not break the gen.
                                pass
                # Stall timeout is owned by the watchdog thread (it sees disk
                # growth even while readline() above is blocked on \r-output).
                # Child exited but we haven't seen EOF yet — flush any
                # remaining buffered output on the next select cycle.
                # Don't break here: select+readline above will drain
                # the pipe to "" and end the loop cleanly.
                if proc.poll() is not None and not ready:
                    # No data in this slice + child gone → drain done.
                    break
        if _wd_killed[0]:                  # watchdog SIGTERM'd a genuine stall
            timed_out = True
        _wd_stop.set()                     # stop the watchdog promptly
        if timed_out:
            # SIGTERM the whole process group, give it 2s to clean up,
            # then SIGKILL if still alive. The except subprocess.TimeoutExpired
            # branch below would also fire but only after proc.wait() blocks
            # for the remaining timeout window — we skip that by killing now.
            try:
                os.killpg(os.getpgid(proc.pid), 15)        # SIGTERM
            except (OSError, ProcessLookupError):
                pass
            try:
                proc.wait(timeout=2)
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(os.getpgid(proc.pid), 9)     # SIGKILL
                except (OSError, ProcessLookupError):
                    pass
                try:
                    proc.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    pass
            raise RuntimeError(
                f"Picture stalled; last line: {image_diagnostics.safe_last_line(last_lines)}. "
                f"{bin_name} stalled: no output for {int(stall_budget)}s."

            )
        rc = proc.wait(timeout=30)
    except subprocess.TimeoutExpired as e:
        timed_out = True
        try:
            proc.kill()
        except OSError:
            pass
        raise RuntimeError(
            f"{bin_name} did not exit after its output ended "
            f"(possible zombie / stuck cleanup)."
        ) from e
    finally:
        try: _wd_stop.set()                # belt: stop watchdog even on early error
        except NameError: pass
        if proc.stdout is not None:
            try:
                proc.stdout.close()
            except OSError:
                pass
        try:
            cancelled = bool(_CANCEL_CHECK and _CANCEL_CHECK())
        except Exception:
            cancelled = False
        stopped_by_panel = _consume_stopped_pid(getattr(proc, "pid", None))
        image_diagnostics.attempt(diagnostic, "finish",
            "cancelled" if (cancelled or stopped_by_panel) else "timeout" if timed_out else
            "completed" if getattr(proc, "returncode", None) == 0 else "failed",
            getattr(proc, "returncode", None))
        _unregister_active_proc(proc)
        # Ideogram's temp --prompt-file outlives the child (read during
        # model setup); remove it now that the subprocess has exited.
        if ideogram_prompt_file is not None:
            try:
                os.unlink(ideogram_prompt_file)
            except OSError:
                pass

    stderr_tail = "\n".join(last_lines)
    # 4.19.4: the line that NAMES the cause goes on the error's FIRST line.
    # The fleet keeps only that first line (scrubbed), and it used to read
    # "mflux-generate-flux2 failed (exit 1) on batch of 1 seeds. Tail of
    # stdout/stderr:" - two Macs, 21 FLUX.2 failures since 4.16, and not one
    # word of why. The tail still follows in full for the user and the Logs.
    cause = _subprocess_cause_line(last_lines)
    cause_note = f"; last line: {cause[:220]}" if cause else ""
    # SIGTERM/SIGKILL: only classify as /stop when this job was cancelled or
    # signaled by kill_active_image_procs() (or outside the panel where
    # _CANCEL_CHECK is unset). Otherwise an external SIGTERM or macOS memory
    # kill (SIGKILL) must not be mislabeled "cancelled by /stop" (H70).
    if rc in (-15, 143, -9, 137):
        if cancelled or stopped_by_panel or _CANCEL_CHECK is None:
            raise ImageJobCancelled(f"{bin_name} cancelled by /stop (rc={rc})")
        if rc in (-9, 137):
            raise RuntimeError(
                f"{bin_name} was stopped by macOS memory pressure or an external "
                f"SIGKILL (rc={rc}){cause_note}. Close other apps or pick a "
                f"smaller picture engine and press Retry."
            )
        raise RuntimeError(
            f"{bin_name} was stopped from outside Phosphene (SIGTERM, rc={rc})"
            f"{cause_note}. Nothing is wrong with your settings — press Retry."
        )
    if rc != 0:
        # Detect MLX/Metal `abort()` from the GPU completion thread (issue #2:
        # @Akossimon's three crashes in 2 minutes were all this exact
        # signature). When MLX submits a Metal command buffer and the GPU
        # returns an error, mlx::core::gpu::check_error throws a C++
        # exception on the Metal completion queue — Python never gets a
        # clean traceback, the whole process gets SIGABRT and dumps
        # ~/Library/Logs/DiagnosticReports/python3.11-*.ips. From the
        # subprocess parent's view, `rc` is -6 (POSIX signal -SIGABRT)
        # or 134 (shell-style 128+6). Without this branch the user sees
        # `mflux failed (exit -6)` which tells them nothing.
        # rc == -6 is Popen's "killed by SIGABRT" convention (signal-numbered
        # negative). rc == 134 is the shell convention (128 + signal 6).
        # Cover both because `subprocess` is inconsistent across versions.
        looks_like_abort = (
            rc in (-6, 134)
            or "abort()" in stderr_tail
            or "MTLCommandBuffer" in stderr_tail
            or ("Metal" in stderr_tail and "error" in stderr_tail.lower())
        )
        # Distinguish OOM from other Metal errors when we can — mflux's
        # tqdm + MLX print specific markers for each. OOM is the common
        # one for first-time users with too-big a model.
        looks_like_oom = (
            "out of memory" in stderr_tail.lower()
            or "MetalAlloc" in stderr_tail
            or "insufficient memory" in stderr_tail.lower()
            or "kIOReturnNoSpace" in stderr_tail
        )
        if looks_like_abort or looks_like_oom:
            hint = (
                "The engine reported that it ran out of memory."
                if looks_like_oom
                else "The image engine aborted in native code. Memory pressure "
                "or a Metal error may be involved, but this log does not confirm the cause."
            )
            signal_note = "SIGABRT; " if rc in (-6, 134) else ""
            raise RuntimeError(
                f"{bin_name} aborted on batch of {n} seeds ({signal_note}exit {rc}){cause_note}. {hint}\n\n"
                f"Try one of:\n"
                f"  - Smaller engine (FLUX.2 [klein] 4B / Z-Image-Turbo) "
                f"if you picked a 9B/edit model.\n"
                f"  - Choose a small canvas: 768×432 for wide images or 512×512 for square images.\n"
                f"  - Lower quantization (Q4 instead of Q6/Q8) for tight RAM.\n"
                f"  - Quit other big apps (browsers + IDEs eat 8-15 GB).\n"
                f"If it happens again, check ~/Library/Logs/DiagnosticReports/"
                f"for a Python .ips crash report and attach it to your bug report.\n\n"
                f"Tail of stdout/stderr:\n{stderr_tail[-800:]}"
            )
        # The engine exited with its model download unfinished (4.19.18):
        # say THAT on the first line - the line the user reads and the
        # fleet keeps - not only whatever mflux printed last.
        _dl_note = _download_stopped_note(getattr(config, "mflux_model", None),
                                          env, cause)
        if _dl_note:
            raise RuntimeError(
                f"{_dl_note}\n\nTail of stdout/stderr:\n{stderr_tail[-1200:]}")
        _hub_note = _hub_unreachable_note(getattr(config, "mflux_model", None), cause)
        if _hub_note:
            raise RuntimeError(
                f"{_hub_note}\n\nTail of stdout/stderr:\n{stderr_tail[-1200:]}")
        _shape_note = _lora_shape_note(config, _lora_paths_in, cause)
        if _shape_note:
            raise RuntimeError(
                f"{_shape_note}\n\nTail of stdout/stderr:\n{stderr_tail[-1200:]}")
        # Generic non-zero exit — pass through the tail so the user sees
        # whatever mflux printed last. Keep the END of the tail: a Python
        # traceback puts the exception on its last line, and the head-slice
        # this used to take cut it off right before the message (#73).
        raise RuntimeError(
            f"{bin_name} failed (exit {rc}) on batch of {n} seeds{cause_note}. "
            f"Tail of stdout/stderr:\n{stderr_tail[-1200:]}"
        )

    # The run loaded the model, so its download is whole: clear leftovers.
    if _is_hf_repo_id(getattr(config, "mflux_model", None)):
        try:
            clear_download_litter(config.mflux_model, env, _spawned_at)
        except Exception:  # noqa: BLE001
            pass

    # Build results from whatever files actually landed. If the
    # subprocess errored partway through (e.g. one seed's generation
    # raised), some seeds may not have produced an output — return the
    # ones that did rather than failing the whole batch. Order by seed
    # so candidate numbering is deterministic.
    #
    # IMPORTANT (2026-05-31 review H7 — do NOT delete this as "future compat"):
    # mflux is pinned ==0.17.5 (<0.18). The PINNED 0.17.5 appends _seed_<seed>
    # to the filename whenever n>1 seeds are passed (the default agent batch is
    # n=4) — even when the template already substitutes {seed}. So our
    # `cand_{seed}_mflux.png` template lands on disk as
    # `cand_<seed>_mflux_seed_<seed>.png`. This fallback is LOAD-BEARING on the
    # current pin, not dead >=0.18 compensation. Without it every multi-seed
    # image-gen run returned an empty candidates list,
    # which meant: no sidecar JSON written (the for-loop ran zero times),
    # users saw thumbnails in the gallery via the library scan but had
    # no per-image metadata to show / reproduce / debug. The candidates
    # below are still ordered by `seeds` so n=4 batches map to consistent
    # indices in the UI.
    def _is_safety_placeholder(png: Path) -> bool:
        # Ideogram's safety head returns a flat gray "Image blocked by safety
        # filter" placeholder on some benign prompts (no mflux signal — it's
        # baked into the model weights). A real render has high colour variance;
        # the placeholder is uniform mid-gray. Detect it so the job fails
        # honestly instead of reporting a gray box as a successful render.
        try:
            from PIL import Image, ImageStat
            st = ImageStat.Stat(Image.open(png).convert("RGB"))
            mean_std = sum(st.stddev) / 3.0
            spread = max(st.mean) - min(st.mean)   # gray = channels ~equal
            return mean_std < 15.0 and spread < 25.0
        except Exception:  # noqa: BLE001 — detection must never break a render
            return False

    results: list[dict] = []
    for i, seed in enumerate(seeds):
        # Try the templated path first (old mflux behavior + the n=1 case).
        path = Path(output_template.format(seed=seed))
        if not path.is_file():
            # Fall back to scanning the output dir for the EXACT filename
            # pinned mflux 0.17.5 writes on n>1 (template + auto-`_seed_<seed>`).
            # Substring matching by `seed_str in p.name` was wrong: seed
            # 123 would also match `cand_9123_mflux.png` from a previous
            # run in the same agent shot folder, returning the wrong PNG.
            # Pin to the two known templates and mtime-sort defensively
            # in case both happen to coexist. (Code-review P2-2.)
            exact_patterns = (
                f"cand_{seed}_mflux.png",                  # old mflux
                f"cand_{seed}_mflux_seed_{seed}.png",      # mflux >=0.18
            )
            candidates = sorted(
                (p for p in output_dir.iterdir()
                 if p.is_file() and p.name in exact_patterns),
                key=lambda p: p.stat().st_mtime,
                reverse=True,
            )
            if not candidates:
                # No file → mflux really didn't produce one for this seed.
                # Partial success: return whatever we got from other seeds.
                continue
            path = candidates[0]
        results.append({
            "png_path": str(path),
            "seed": seed,
            "engine": "mflux",
            "family": fam,
            "model": config.mflux_model,
            "width": width, "height": height,
            "refs": refs_used,
            # refs_ignored derives from refs_used so kontext (which DOES
            # consume refs[0]) no longer reports refs_ignored=True. Was
            # checking `fam not in ("qwen_edit", "flux2_edit")`, which
            # excluded kontext incorrectly — the panel's "this engine
            # ignored your refs" warning lit up on every kontext sidecar.
            # (Code-review P3, 2026-05-09.)
            "refs_ignored": (bool(refs) and not refs_used),
            "lora_paths": list(config.mflux_lora_paths or []),
            "safety_blocked": (fam == "ideogram" and _is_safety_placeholder(path)),
        })

    if fam == "ideogram" and results and all(r.get("safety_blocked") for r in results):
        raise RuntimeError(
            "Ideogram's safety filter blocked this prompt — it returned a gray "
            "placeholder instead of a render. This is a known false-positive in "
            "the Ideogram model itself (baked into the weights, not Phosphene) on "
            "some perfectly benign prompts. Try rephrasing the prompt, or switch "
            "to a Reference Edit engine."
        )

    if not results:
        raise RuntimeError(
            f"{bin_name} exited 0 but produced no files for any of {n} seeds "
            f"({seeds!r}). Check the panel log for mflux warnings."
        )
    return results


def _generate_bfl(prompt: str, n: int, width: int, height: int,
                  output_dir: Path, base_seed: int | None,
                  config: ImageEngineConfig) -> list[dict]:
    """Submit + poll Black Forest Labs API for each candidate.

    BFL's API is async-poll. POST `/{model}` returns `{id}`; GET
    `/get_result?id=...` returns `{status, result}` where status flips
    to "Ready" with `result.sample` (a download URL).
    """
    if not config.bfl_api_key:
        raise RuntimeError(
            "BFL API key not configured. Add one under Settings → Image "
            "generation, or pick the mock engine to test the workflow."
        )
    headers = {"Content-Type": "application/json", "X-Key": config.bfl_api_key}
    poll_headers = {"X-Key": config.bfl_api_key}
    submit_url = f"{config.bfl_base_url.rstrip('/')}/{config.bfl_model}"
    poll_url_base = f"{config.bfl_base_url.rstrip('/')}/get_result"

    results = []
    for i in range(n):
        body = {
            "prompt": prompt,
            "width": width, "height": height,
            "prompt_upsampling": False,
            "safety_tolerance": 2,
        }
        if base_seed is not None:
            body["seed"] = base_seed + i

        # Submit
        req = urllib.request.Request(
            submit_url,
            data=json.dumps(body).encode("utf-8"),
            headers=headers, method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                resp = json.loads(r.read())
        except urllib.error.HTTPError as e:
            detail = ""
            try:
                detail = e.read().decode("utf-8", errors="replace")
            except Exception:                       # noqa: BLE001
                pass
            raise RuntimeError(
                f"BFL submit failed (HTTP {e.code} {e.reason}): {detail[:400]}"
            ) from e
        except urllib.error.URLError as e:
            raise RuntimeError(f"BFL unreachable: {e.reason}") from e

        task_id = resp.get("id") or resp.get("task_id")
        if not task_id:
            raise RuntimeError(f"BFL submit returned no task id: {resp!r}")

        # Poll
        deadline = time.time() + 180
        sample_url = None
        seed_used = base_seed + i if base_seed is not None else 0
        while time.time() < deadline:
            time.sleep(1.5)
            poll_url = f"{poll_url_base}?id={task_id}"
            try:
                with urllib.request.urlopen(
                    urllib.request.Request(poll_url, headers=poll_headers),
                    timeout=20,
                ) as r:
                    rs = json.loads(r.read())
            except urllib.error.URLError:
                continue
            status = rs.get("status", "")
            if status == "Ready":
                inner = rs.get("result") or {}
                sample_url = inner.get("sample")
                if "seed" in inner:
                    seed_used = inner["seed"]
                break
            if status in ("Error", "Failed", "Content Moderated"):
                raise RuntimeError(f"BFL task {task_id} {status}: {rs!r}")
        if sample_url is None:
            raise RuntimeError(f"BFL task {task_id} timed out after 180s")

        # Download. Validate the URL before fetching: BFL hands us back a
        # sample URL from a JSON response, and a compromised/MITM'd response
        # could substitute file:///... (local file read) or an attacker host
        # (exfil of poll_headers via Referer / credential reuse). Pin to
        # https on bfl.ai / bfl.ml only.
        parsed = urllib.parse.urlparse(sample_url)
        host = (parsed.hostname or "").lower()
        allowed = ("bfl.ai", "bfl.ml")
        host_ok = any(host == d or host.endswith("." + d) for d in allowed)
        if parsed.scheme != "https" or not host_ok:
            raise RuntimeError(
                f"BFL returned unexpected URL: {parsed.scheme}://{parsed.hostname}"
            )
        try:
            with urllib.request.urlopen(sample_url, timeout=60) as r:
                data = r.read()
        except urllib.error.URLError as e:
            raise RuntimeError(f"BFL sample download failed: {e.reason}") from e

        out_path = output_dir / f"cand_{i:02d}_bfl.png"
        out_path.write_bytes(data)
        results.append({
            "png_path": str(out_path), "seed": seed_used, "engine": "bfl",
            "width": width, "height": height,
        })
    return results


# ---------------------------------------------------------------------------
# HiDream-O1-Image-Dev (BF16 MLX)
#
# Lives in its own venv outside Phosphene so that mlx-vlm + Phosphene's
# ltx-2-mlx env stay decoupled (different MLX-related dep trees historically
# fight each other on install). Subprocess pattern, mirrors mflux.
#
# Lab layout (resolved via $HIDREAM_LAB_DIR; default ~/HIDREAM-O1-MLX-LAB-active):
#   <HIDREAM_LAB_DIR>/
#     .venv/bin/python            <- the interpreter we shell out to
#     mlx_models/hidream-o1-dev-bf16/
#       model.safetensors         <- 17 GB BF16 backbone (mlx-vlm-loadable)
#       extras/custom_heads.safetensors
#       config.json (with quantization field)
#       tokenizer.json, processor configs
#     scripts/hidream_o1/generate_hidream_o1_mlx.py
#
# That whole tree is intentionally outside ~/pinokio/ so Pinokio cleanup
# never touches it; see the lab's README.md.
#
# Health check is honest about both the venv and the model dir, so the
# settings UI can surface a precise error if either is missing.
# ---------------------------------------------------------------------------

# HiDream-O1 MLX lab — the standalone repo that ships the BF16 generator
# script + custom_heads.safetensors. Public installs that want to enable
# the HiDream engine point this at their checkout via
# ``HIDREAM_LAB_DIR`` (env). Default lives just outside the home dir so
# Pinokio cleanup never touches it; if the env var isn't set, falls back
# to ``~/HIDREAM-O1-MLX-LAB-active`` and ``~/AI/HIDREAM-O1-MLX-LAB-active``
# in that order. The health check below reports clearly when neither
# exists so users know to clone the lab.
def _resolve_hidream_lab_dir() -> Path:
    env_p = os.environ.get("HIDREAM_LAB_DIR")
    if env_p:
        return Path(env_p).expanduser()
    home = Path.home()
    for cand in (home / "HIDREAM-O1-MLX-LAB-active",
                 home / "AI" / "HIDREAM-O1-MLX-LAB-active",
                 home / "AI" / "projects" / "HIDREAM-O1-MLX-LAB-active"):
        if cand.exists():
            return cand
    # Return the most conventional location even if it doesn't exist —
    # the health check surfaces a clean error from here.
    return home / "HIDREAM-O1-MLX-LAB-active"

HIDREAM_LAB_DIR = _resolve_hidream_lab_dir()
HIDREAM_DEFAULT_PY = HIDREAM_LAB_DIR / ".venv" / "bin" / "python"
# BF16 (no quantization) is the only precision that doesn't accumulate visible
# patch-grid artifacts. Upstream loads weights in fp32 + autocasts to bf16;
# any per-group quantization (Q4/Q6/Q8) introduces dequant rounding that
# compounds across 36 layers and shows as a 32-pixel grid in flat regions
# (skies, walls, water), especially at non-square trained dimensions.
# BF16 is 17.55 GB on disk + ~16 GB peak RAM at 1440×2560 (Comfortable+ tier).
# Q4 corrupts brightness (ships dark) — never use.
# Q6/Q8 work at square 2048×2048 but show grid at non-square trained dims.
HIDREAM_DEFAULT_MODEL = HIDREAM_LAB_DIR / "mlx_models" / "hidream-o1-dev-bf16"
HIDREAM_GENERATE_SCRIPT = HIDREAM_LAB_DIR / "scripts" / "hidream_o1" / "generate_hidream_o1_mlx.py"
HIDREAM_PATCH_SIZE = 32   # HiDream operates on patch-aligned multiples; we round if asked for non-aligned

# HiDream-O1 was trained on a fixed list of resolutions. Generating at off-spec
# dimensions produces visible 32-pixel patch grid artifacts because the model
# never saw mrope position codes outside this distribution. Snap to the closest
# trained ratio before generation. List is from upstream pipeline.py utils.py.
HIDREAM_TRAINED_RESOLUTIONS = [
    (2048, 2048),
    (2304, 1728), (1728, 2304),
    (2560, 1440), (1440, 2560),
    (2496, 1664), (1664, 2496),
    (3104, 1312), (1312, 3104),
    (2304, 1792), (1792, 2304),
]


def _snap_to_trained_resolution(width: int, height: int) -> tuple[int, int]:
    """Snap (w, h) to the closest aspect ratio HiDream was trained on."""
    img_ratio = width / height
    best, min_diff = (2048, 2048), float("inf")
    for w, h in HIDREAM_TRAINED_RESOLUTIONS:
        diff = abs(w / h - img_ratio)
        if diff < min_diff:
            min_diff, best = diff, (w, h)
    return best


def _resolve_hidream_python(config: ImageEngineConfig) -> str | None:
    """Return the absolute path of the HiDream venv python, or None."""
    import os
    p = Path(config.hidream_python_path) if config.hidream_python_path else HIDREAM_DEFAULT_PY
    return str(p) if p.is_file() and os.access(p, os.X_OK) else None


def _resolve_hidream_model(config: ImageEngineConfig) -> str | None:
    """Return the absolute path of the converted HiDream model dir, or None."""
    p = Path(config.hidream_model_path) if config.hidream_model_path else HIDREAM_DEFAULT_MODEL
    return str(p) if (p / "model.safetensors").exists() and (p / "extras" / "custom_heads.safetensors").exists() else None


def _patch_align(value: int, patch: int = HIDREAM_PATCH_SIZE) -> int:
    """HiDream requires width/height to be a multiple of PATCH_SIZE=32.

    Aspect-ratio entries like 1280×720 don't satisfy that (720 % 32 != 0).
    We round DOWN to the nearest multiple. Rounding up risks blowing
    memory at the upper resolutions.
    """
    return max(patch, (value // patch) * patch)


def _generate_hidream(prompt: str, n: int, width: int, height: int,
                      output_dir: Path, base_seed: int | None,
                      config: ImageEngineConfig,
                      refs: list[str] | None = None,
                      on_log: "callable | None" = None) -> list[dict]:
    """Subprocess pattern: one call per candidate.

    HiDream's generator script writes a single PNG and exits. We invoke n
    times with seed = base_seed + i (or random if base_seed is None) so
    candidate order is reproducible.

    Edit / multi-ref support is enabled — when `refs` is non-empty the
    generator runs HiDream's native edit/multi-reference path at BF16
    precision. K=1 → instruction-based edit ("change the white jacket
    to red"); K=2-3 → subject-driven personalization (compose multiple
    subjects in a new scene). Q6/Q8 quantization breaks edit because
    per-group dequant noise compounds in the attention against ref
    features, so edit ALWAYS uses BF16 even if the user picked a smaller
    quant for text-to-image.
    """
    import os
    import random
    import subprocess

    py = _resolve_hidream_python(config)
    if not py:
        raise FileNotFoundError(
            f"HiDream venv python not found at {config.hidream_python_path or HIDREAM_DEFAULT_PY}"
        )
    model = _resolve_hidream_model(config)
    if not model:
        raise FileNotFoundError(
            f"HiDream model not found at {config.hidream_model_path or HIDREAM_DEFAULT_MODEL}"
        )
    script = str(HIDREAM_GENERATE_SCRIPT)
    if not Path(script).is_file():
        raise FileNotFoundError(f"HiDream generator script missing at {script}")

    # Snap to trained-aspect-ratio resolution first, then patch-align.
    # Generating off-spec produces visible 32-pixel patch grid artifacts
    # because the model never saw those mrope position codes during training.
    snap_w, snap_h = _snap_to_trained_resolution(width, height)
    if (snap_w, snap_h) != (width, height) and on_log:
        on_log(f"[hidream] snapping {width}x{height} -> {snap_w}x{snap_h} (trained dim)")
    aligned_w = _patch_align(snap_w)
    aligned_h = _patch_align(snap_h)

    # Single subprocess invocation for all n candidates so the BF16 model
    # (~17 GB into RAM, ~45s cold load) is loaded ONCE per batch instead of n
    # times. The lab's generator accepts multiple --seed and --output values.
    seeds: list[int] = []
    pngs: list[Path] = []
    ts = int(time.time() * 1000)
    for i in range(n):
        seed = (base_seed + i) if base_seed is not None else random.randint(0, 2**31 - 1)
        seeds.append(seed)
        pngs.append(output_dir / f"cand_{i:02d}_hidream_{ts}.png")

    cmd = [
        py, script,
        "--model-path", model,
        "--model-type", config.hidream_recipe,
        "--prompt", prompt,
        "--width", str(aligned_w),
        "--height", str(aligned_h),
        "--output", *map(str, pngs),
        "--seed", *map(str, seeds),
        "--num-inference-steps", str(config.hidream_steps),
        "--noise-scale-start", str(config.hidream_noise_scale),
        "--noise-scale-end", str(config.hidream_noise_scale),
        "--noise-clip-std", str(config.hidream_noise_clip_std),
    ]
    # CFG only fires when guidance > 0 AND no refs (Full edit not supported yet).
    if config.hidream_guidance_scale and config.hidream_guidance_scale > 0:
        cmd.extend(["--guidance-scale", str(config.hidream_guidance_scale)])
    if refs:
        cmd.extend(["--ref-images", *map(str, refs)])
        # Dev-edit scheduler choice — upstream's 2026-05-12 flow_match is the
        # default and the recipe we ship. Only meaningful when model_type=dev
        # AND refs are present; ignored otherwise by the generator.
        cmd.extend(["--editing-scheduler", config.hidream_editing_scheduler])
        # First-Block Cache for the Dev-edit path. Only worth enabling when
        # there are refs (the edit path is where the per-step cost matters).
        if config.hidream_fb_cache and config.hidream_recipe == "dev":
            cmd.extend([
                "--fb-cache",
                "--fb-threshold", str(config.hidream_fb_threshold),
                "--fb-keep-last", str(config.hidream_fb_keep_last),
            ])
    if on_log:
        on_log(f"[hidream] launching {n} candidate(s) in one process, seeds={seeds}"
               + (f" with {len(refs)} ref(s)" if refs else ""))

    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True, errors="replace",
        env=_clean_subprocess_env(),
        # Own process group so /stop's killpg cascades to any
        # child procs MLX/Metal might spawn under this generation.
        start_new_session=True,
    )
    _register_active_proc(proc)
    # 2026-05-31 review fix (C1): the read loop below blocks on proc.stdout
    # with no deadline. A hung HiDream render (stalled MLX/Metal, no output,
    # never exits) would pin the queue worker forever — only a manual /stop
    # recovered. A watchdog timer SIGKILLs the process group after a generous
    # deadline so a hang self-heals. mflux already has a select()-based
    # deadline (≈:866); HiDream is dropdown-hidden (#15) so this lighter
    # watchdog is sufficient until the two streamers are unified.
    _hd_timed_out = {"v": False}
    _hd_deadline = float(os.environ.get("PHOSPHENE_HIDREAM_TIMEOUT_S", "1500"))

    def _hd_kill_on_timeout():
        _hd_timed_out["v"] = True
        try:
            os.killpg(os.getpgid(proc.pid), 9)   # SIGKILL the whole group
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass

    _hd_wd = threading.Timer(_hd_deadline, _hd_kill_on_timeout)
    _hd_wd.daemon = True
    _hd_wd.start()
    try:
        if proc.stdout is not None:
            for line in proc.stdout:
                line = line.rstrip()
                if not line:
                    continue
                if on_log:
                    on_log(f"[hidream] {line}")
        rc = proc.wait()
    finally:
        _hd_wd.cancel()
        _unregister_active_proc(proc)
    if _hd_timed_out["v"]:
        raise RuntimeError(
            f"HiDream gen exceeded its {_hd_deadline:.0f}s deadline and was "
            f"killed (likely a hung render). Raise PHOSPHENE_HIDREAM_TIMEOUT_S "
            f"if your machine legitimately needs longer.")
    if rc != 0:
        # SIGTERM → rc = -15 on POSIX (or 143 if the shell wrapped it).
        # Treat that as cancellation, not failure, so the worker can mark
        # the job 'cancelled' and the queue advances cleanly.
        if rc in (-15, 143, -9, 137):
            raise ImageJobCancelled(f"HiDream gen cancelled by /stop (rc={rc})")
        raise RuntimeError(f"HiDream gen failed with rc={rc}")

    results: list[dict] = []
    for seed, png in zip(seeds, pngs):
        if not png.exists():
            raise RuntimeError(f"HiDream gen finished but no PNG at {png}")
        results.append({
            "png_path": str(png),
            "seed": seed,
            "engine": "hidream-o1-dev-bf16",
            "width": aligned_w,
            "height": aligned_h,
        })

    return results


# ---------------------------------------------------------------------------------------------
# P-H3-Image (Pruna), on MiniMax H3. One subprocess per image: the H3 engine's generate_image.py
# runs staged (text encoder, then the DiT with the adapter, then the decoder) so a 64 GB Mac
# never holds all three. Text-to-image only for now; refs fall back to a warning, like the other
# backends without multi-ref support.
# ---------------------------------------------------------------------------------------------

# Aspect keys of the Image Studio -> the seven ratios the model was trained at.
PH3IMAGE_RATIOS = {"1:1": "1:1", "4:3": "4:3", "3:4": "3:4", "4:5": "3:4", "3:2": "3:2", "2:3": "2:3",
                   "16:9": "16:9", "9:16": "9:16"}
PH3IMAGE_ADAPTER = "loras/p-h3-image_lora_bf16.safetensors"
# Megapixel tiers: Draft (2), Standard (4), High (8). Below 8 the author warns of more artifacts.
PH3IMAGE_TIERS = (2.0, 4.0, 8.0)


def ph3image_missing(config: ImageEngineConfig) -> list[str]:
    """What is not on disk yet, in plain words ([] = ready)."""
    out: list[str] = []
    py, script = config.ph3image_python_path, config.ph3image_script_path
    if not py or not Path(py).exists():
        out.append("the H3 engine is not installed")
    if not script or not Path(script).is_file():
        out.append("this H3 engine build has no image runner")
    root = Path(config.ph3image_root) if config.ph3image_root else None
    if root is None or not (root / PH3IMAGE_ADAPTER).is_file():
        out.append("the P-H3-Image adapter is not downloaded")
    if root is None or not (root / "vae" / "decoder.safetensors").is_file():
        out.append("the image decoder is not downloaded")
    if root is None or not (root / "text_encoder").is_dir():
        out.append("the text encoder is not downloaded")
    if not config.ph3image_dit or not Path(config.ph3image_dit).exists():
        out.append("the H3 video engine weights are missing")
    return out


def _ph3image_aspect(aspect: str) -> str:
    return PH3IMAGE_RATIOS.get(aspect, "16:9")


# Studio installs its existing signed-token authority. Standalone callers fail closed.
_ph3image_pro_status = lambda: {"active": False}


def ph3image_resident_headroom_gb(config):
    # Weights are already resident: reserve additional working space by canvas size.
    work = float(config.ph3image_mp) * ram_limit("ph3.reuse_per_mp")
    return max(ram_limit("ph3.reuse_min"), min(ram_limit("ph3.reuse_max"), work))


# A private profile's metrics file keeps only what the Studio shows; the profile name stays
# (it is how a render proves which path ran).
_PH3IMAGE_PRIVATE_METRIC_KEYS = ("sigmas", "forwards", "steps", "schedule", "timesteps")


def _record_measured_peak(config: ImageEngineConfig, info: dict) -> float | None:
    """Record already-measured MLX allocator peak (GiB) from a runner's metrics dict. Never throws."""
    try:
        import m5_receipts
        peak = m5_receipts.peak_gib_from_metrics(info)
        if peak is not None:
            prev = m5_receipts.finite_gib(getattr(config, "measured_peak_gib", 0.0), allow_zero=True) or 0.0
            if peak > prev:
                config.measured_peak_gib = peak
        return peak
    except Exception:
        return None


def _ph3image_scrub_private_metrics(path) -> None:
    try:
        p = Path(path)
        data = json.loads(p.read_text())
        if isinstance(data, dict) and any(k in data for k in _PH3IMAGE_PRIVATE_METRIC_KEYS):
            for k in _PH3IMAGE_PRIVATE_METRIC_KEYS:
                data.pop(k, None)
            p.write_text(json.dumps(data, indent=2))
    except (OSError, ValueError):
        pass


def ph3image_pro_active():
    try:
        return bool(_ph3image_pro_status().get("active"))
    except Exception:
        return False


_ming_pro_status = lambda: {"active": False}
# Starts the sealed Ming-Image Pro worker (pro_ming, compiled, from the Pro pack) with the Ming Python:
# argv = [python, "-c", _MING_PRO_BOOT, <folder holding pro_ming>, <worker options...>].
_MING_PRO_BOOT = ("import sys; sys.path.insert(0, sys.argv.pop(1)); import pro_ming; "
                  "raise SystemExit(pro_ming.main(sys.argv[1:]))")


def ming_pro_active():
    try:
        return bool(_ming_pro_status().get("active"))
    except Exception:
        return False


_h3image_pro_status = lambda: {"active": False}
# Exit code returned by the Ultra bootstrap when pro_h3_ultra fails to import or is invalid.
_H3IMAGE_ULTRA_REFUSED_RC = 78
# Starts the sealed MiniMax-H3-Image Ultra Pro worker (pro_h3_ultra, compiled, from the Pro pack)
# with the H3 Python: argv = [python, "-c", _H3IMAGE_ULTRA_BOOT, <folder holding pro_h3_ultra>, <args...>].
_H3IMAGE_ULTRA_BOOT = (
    "import sys; sys.path.insert(0, sys.argv.pop(1));\n"
    "try:\n"
    "    import pro_h3_ultra\n"
    "except Exception as exc:\n"
    "    print(f'PRO_ULTRA_REFUSED: {exc}', file=sys.stderr, flush=True)\n"
    "    raise SystemExit(78)\n"
    "main_fn = getattr(pro_h3_ultra, 'main', None)\n"
    "if not callable(main_fn):\n"
    "    print('PRO_ULTRA_REFUSED: invalid Ultra worker module', file=sys.stderr, flush=True)\n"
    "    raise SystemExit(78)\n"
    "raise SystemExit(main_fn(sys.argv[1:]))"
)


def h3image_pro_active():
    try:
        return bool(_h3image_pro_status().get("active"))
    except Exception:
        return False


def _generate_ph3image(prompt: str, n: int, aspect: str, output_dir: Path, base_seed: int | None,
                       config: ImageEngineConfig, refs: list[str] | None = None,
                       on_log: "callable | None" = None) -> list[dict]:
    import json as _json
    import os
    import random
    import subprocess

    missing = ph3image_missing(config)
    if missing:
        raise FileNotFoundError("P-H3-Image is not ready: " + "; ".join(missing))
    if refs and on_log:
        on_log("[p-h3-image] reference images are not used yet (text-to-image only); rendering from the prompt")
    if (config.ph3image_pro_profile or Path(config.ph3image_script_path).name == "generate_image_pro.py") and not ph3image_pro_active():
        import ph3_image_service
        ph3_image_service.evict()
        raise RuntimeError("Pro is no longer active. Select Fast again to use the Free profile.")
    mp = float(config.ph3image_mp or 1.5)
    ratio = _ph3image_aspect(aspect)
    results: list[dict] = []
    ts = int(time.time() * 1000)
    requests = []
    for i in range(n):
        seed = (base_seed + i) if base_seed is not None else random.randint(0, 2**31 - 1)
        png = output_dir / f"cand_{i:02d}_ph3image_{ts}.png"
        metrics = output_dir / f"cand_{i:02d}_ph3image_{ts}.json"
        requests.append(dict(prompt=prompt, output=str(png), metrics=str(metrics), seed=seed,
                             aspect=ratio, mp=mp))
    service_script = Path(config.ph3image_script_path).with_name("serve_image_pro.py" if config.ph3image_pro_profile else "serve_image.py")
    if config.ph3image_warm_service and service_script.is_file():
        import ph3_image_service
        import hostinfo
        command = [config.ph3image_python_path, str(service_script),
                   "--root", config.ph3image_root, "--dit", config.ph3image_dit]
        def memory_preflight(reusing):
            # Selection and admission share the worker mutex, so idle eviction
            # cannot turn a warm budget check into an unchecked cold load.
            if hostinfo.total_ram_bytes() < ram_limit("ph3.warm") * 1024**3:
                raise ph3_image_service.ResidencyUnavailable(f"Warm image retention needs {ram_limit('ph3.warm')} GB")
            required = (ph3image_resident_headroom_gb(config) if reusing else ram_limit("ph3.cold")) * 1024**3
            if hostinfo.available_bytes() < required:
                raise ph3_image_service.ResidencyUnavailable("Not enough free memory for image retention")
        for index, request in enumerate(requests):
            try:
                info = ph3_image_service.WORKER.request(command, request, _clean_subprocess_env(),
                    timeout=float(os.environ.get("PHOSPHENE_PH3IMAGE_TIMEOUT_S", "3600")),
                    on_log=on_log, register=_register_active_proc, unregister=_unregister_active_proc,
                    preflight=memory_preflight)
            except ph3_image_service.ResidencyUnavailable:
                # request() reaps the resident process before propagating admission
                # failure. A staged image is still allowed if its smaller budget fits.
                if hostinfo.available_bytes() < ram_limit("ph3.batch") * 1024**3:
                    raise RuntimeError("P-H3-Image needs more free memory. Close other apps and retry.")
                if on_log:
                    on_log("[p-h3-image] releasing warm models; rendering with staged memory")
                requests = requests[index:]
                break
            if config.ph3image_pro_profile:
                _ph3image_scrub_private_metrics(request["metrics"])
            # Warm P-H3 worker does not reset MLX peak memory between requests; omit peak here.
            results.append({"png_path": request["output"], "seed": request["seed"], "engine": "p-h3-image",
                            "width": int(info.get("width") or 0), "height": int(info.get("height") or 0),
                            "seconds": float(info.get("request_seconds") or 0.0),
                            "refs_ignored": bool(refs)})
        else:
            return results
    # A staged request must evict a worker left by an earlier warm request,
    # including when the service was disabled or the installed script changed.
    import ph3_image_service
    ph3_image_service.evict()
    # One subprocess per batch also bounds residency to this caller's GPU-lock lifetime.
    warm = config.ph3image_warm_batch and len(requests) > 1
    groups = [requests[i:i + 16] for i in range(0, len(requests), 16)] if warm else [[r] for r in requests]
    for i, group in enumerate(groups):
        request = group[0]
        seed = request["seed"]
        png, metrics = Path(request["output"]), Path(request["metrics"])
        cmd = [config.ph3image_python_path, config.ph3image_script_path]
        batch_file = None
        if warm:
            batch_file = output_dir / f"ph3image_batch_{ts}.json"
            batch_file.write_text(_json.dumps(group))
            cmd += ["--batch-json", str(batch_file)]
        else:
            cmd += [prompt, "-o", str(png), "--aspect", ratio, "--mp", f"{mp:g}",
                    "--seed", str(seed), "--metrics", str(metrics)]
        cmd += ["--root", config.ph3image_root, "--dit", config.ph3image_dit]
        if on_log:
            on_log(f"[p-h3-image] image {i + 1}/{n}: {ratio} at {mp:g} MP, seed {seed}")
        try:
            proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                                    errors="replace", env=_clean_subprocess_env(), start_new_session=True)
        except OSError:
            if batch_file is not None:
                batch_file.unlink(missing_ok=True)
            raise
        _register_active_proc(proc)
        deadline = float(os.environ.get("PHOSPHENE_PH3IMAGE_TIMEOUT_S", "3600")) * len(group)
        timed_out = {"v": False}

        def _kill():
            timed_out["v"] = True
            # The image CLI creates no children; stop only the process we started.
            try:
                proc.kill()
            except ProcessLookupError:
                pass

        wd = threading.Timer(deadline, _kill)
        wd.daemon = True
        wd.start()
        try:
            if proc.stdout is not None:
                for line in proc.stdout:
                    line = line.rstrip()
                    if line and on_log:
                        on_log(f"[p-h3-image] {line}")
            rc = proc.wait()
        except BaseException:
            proc.kill()
            proc.wait()
            raise
        finally:
            wd.cancel()
            _unregister_active_proc(proc)
            if batch_file is not None:
                batch_file.unlink(missing_ok=True)
            if proc.stdout is not None:
                proc.stdout.close()
        if timed_out["v"]:
            raise RuntimeError(f"P-H3-Image exceeded its {deadline:.0f}s deadline and was stopped")
        if rc in (-15, 143, -9, 137):
            raise ImageJobCancelled(f"P-H3-Image cancelled by /stop (rc={rc})")
        if rc != 0:
            raise RuntimeError(f"P-H3-Image failed with rc={rc}")
        for request in group:
            png, metrics = Path(request["output"]), Path(request["metrics"])
            if not png.exists():
                raise RuntimeError(f"P-H3-Image finished but no PNG at {png}")
            info: dict = {}
            try:
                info = _json.loads(metrics.read_text())
            except Exception:
                pass
            if config.ph3image_pro_profile:
                _ph3image_scrub_private_metrics(metrics)
            _record_measured_peak(config, info)
            results.append({"png_path": str(png), "seed": request["seed"], "engine": "p-h3-image",
                            "width": int(info.get("width") or 0), "height": int(info.get("height") or 0),
                            "seconds": float(info.get("total_seconds") or 0.0),
                            "refs_ignored": bool(refs)})
    return results


# ---------------------------------------------------------------------------------------------
# MiniMax-H3-Image, the H3 family's own image model. One subprocess per image: the H3 engine's
# generate_h3_image.py runs staged (text encoder, then the DiT, then the decoder) so a 64 GB Mac
# never holds all three. Text to image, or an edit: reference pictures go to the runner as
# --reference (Picture 1 first), and the "match" aspect asks for the shape of Picture 1. No warm worker.
# ---------------------------------------------------------------------------------------------

# Aspect keys of the Image Studio -> the ratios the runner takes. The "s" (small) variants are
# the same shape: the megapixel tier, not the aspect key, sets the size.
H3IMAGE_RATIOS = {"1:1": "1:1", "4:3": "4:3", "3:4": "3:4", "4:5": "3:4", "3:2": "3:2", "2:3": "2:3",
                  "16:9": "16:9", "9:16": "9:16", "21:9": "21:9",
                  "16:9s": "16:9", "1:1s": "1:1", "9:16s": "9:16"}
# Megapixel tiers: Draft (4, the model's floor), Standard (8), High (16).
H3IMAGE_TIERS = (4.0, 8.0, 16.0)
# Studio Free tier ceiling (L30): Studio Free tiers are 4 / 8 / 16 MP; Ultra (24 MP) runs only via pro_h3_ultra.
H3IMAGE_FREE_MAX_MP = 16.0
# Edit: the engine takes 16 reference pictures (the release's limit); Picture 1 is the one edited.
H3IMAGE_MAX_REFERENCES = 16
# The Studio aspect key for "the shape of Picture 1" (edit only; the runner's --match-reference).
H3IMAGE_MATCH_ASPECT = "match"
# Opt-in text-to-image step-0 pass ceiling (Draft 4 MP and Standard 8 MP only; High 16 MP and Ultra 24 MP stay off).
H3IMAGE_SKIN_FIX_MAX_MP = 8.0


def h3image_skin_fix_supported(config: ImageEngineConfig) -> bool:
    """Whether the installed H3 image runner supports the opt-in --init-pass flag."""
    script = config.h3image_script_path
    if not script:
        return False
    try:
        return "--init-pass" in Path(script).read_text(encoding="utf-8", errors="replace")
    except OSError:
        return False


def h3image_skin_fix_active(config: ImageEngineConfig, mp: float, refs: list | None) -> bool:
    """True only when Natural skin is enabled for text-to-picture at Draft (4 MP) or Standard (8 MP)."""
    if not getattr(config, "h3image_natural_skin", False):
        return False
    if config.h3image_pro_profile or refs:
        return False
    if float(mp) > H3IMAGE_SKIN_FIX_MAX_MP + 1e-6:
        return False
    return h3image_skin_fix_supported(config)


def h3image_missing(config: ImageEngineConfig) -> list[str]:
    """What is not on disk yet, in plain words ([] = ready)."""
    out: list[str] = []
    py, script = config.h3image_python_path, config.h3image_script_path
    if not py or not Path(py).exists():
        out.append("the H3 engine is not installed")
    if not script or not Path(script).is_file():
        out.append("this H3 engine build has no MiniMax-H3-Image runner")
    root = Path(config.h3image_root) if config.h3image_root else None
    if root is None or not (root / "dit" / "adaln_cache.safetensors").is_file():
        out.append("the MiniMax-H3-Image model is not downloaded")
    if root is None or not (root / "vae" / "diffusion_pytorch_model.safetensors").is_file():
        out.append("the image decoder is not downloaded")
    if root is None or not (root / "pdd_fused_heads.safetensors").is_file():
        out.append("the output heads are not downloaded")
    if not config.h3image_text_dir or not Path(config.h3image_text_dir).is_dir():
        out.append("the H3 text encoder is missing")
    if not config.h3image_text_config or not Path(config.h3image_text_config).is_file():
        out.append("the H3 text encoder config is missing")
    if config.h3image_pro_profile:
        pro_script = Path(config.h3image_pro_script_path) if config.h3image_pro_script_path else None
        if pro_script is None or pro_script.is_symlink() or not pro_script.is_file():
            out.append("the Phosphene Pro Ultra picture worker is not installed")
        if not config.h3image_engine_root or not Path(config.h3image_engine_root).is_dir():
            out.append("the H3 engine folder is missing")
    return out


def _h3image_aspect(aspect: str) -> str:
    return H3IMAGE_RATIOS.get(aspect, "16:9")


H3IMAGE_ENGINE_TOO_OLD_RC = 4   # scripts/h3_image_batch.py: the engine checkout lacks what it stages


def h3image_batch_supported(config: ImageEngineConfig) -> bool:
    """The Studio's one-process-per-job runner is here and knows the engine checkout."""
    return bool(config.h3image_batch_script) and Path(config.h3image_batch_script).is_file() \
        and bool(config.h3image_engine_root)


def h3image_warm_ready(config: ImageEngineConfig) -> bool:
    """The resident worker was offered for this Mac and its launcher is really here."""
    return bool(config.h3image_warm_service and config.h3image_warm_script
                and Path(config.h3image_warm_script).is_file() and h3image_batch_supported(config)
                and config.h3image_retain and config.h3image_warm_cold_gb > 0)


def h3image_resident_headroom_gb(config: ImageEngineConfig) -> float:
    """Weights already resident: working space for one picture's forwards and decode, by canvas."""
    work = float(config.h3image_mp or 8.0) * ram_limit("h3image.reuse_per_mp")
    work += ram_limit("h3image.reuse_base")
    return max(ram_limit("h3image.reuse_min"), min(ram_limit("h3image.reuse_max"), work))


# A DRAFT picture's references: the short edge of each reference's picture copy and of its copy inside the
# text, in px. The engine's own are 1024 and 1024. Measured 18 Dec 2026 (M4 Max 64 GB, 1376x768, three
# references, same request and seed): 274 s at the engine's sizes, 138 s at these, the people and the saved
# object holding by eye; two references 124 s, one 103 s. Only where the draft canvas applies (h3_draft_mp),
# so a Standard or High picture reads its references whole. PHOSPHENE_H3IMAGE_DRAFT_REFS=0 turns it off.
H3IMAGE_DRAFT_REF_EDGES = (768, 512)


def h3image_draft_ref_edges(config, refs, draft_canvas: bool):
    """(picture copy edge, reader copy edge) for this picture, or None for the engine's own sizes."""
    import os
    if not refs or not draft_canvas:
        return None
    if os.environ.get("PHOSPHENE_H3IMAGE_DRAFT_REFS", "1").strip().lower() in ("0", "off", "false", "no"):
        return None
    return H3IMAGE_DRAFT_REF_EDGES


def h3image_cmd(config: ImageEngineConfig, script: str, *args) -> list:
    """[H3 interpreter, (small pack launcher...), script, args...]: the one way a MiniMax-H3-Image
    runner is started (per picture, batch, or the resident worker)."""
    return [config.h3image_python_path, *config.h3image_small_prefix, script, *args]


def _run_h3image_cli(cmd: list, on_log, allow_rc=(), config=None) -> int:
    """One engine process, its log streamed, killed at the deadline; raises on any failure except
    an exit code in ``allow_rc``, which is returned."""
    import os
    import subprocess

    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                            errors="replace", env=_clean_subprocess_env(), start_new_session=True)
    _register_active_proc(proc)
    deadline = float(os.environ.get("PHOSPHENE_H3IMAGE_TIMEOUT_S", "3600"))
    timed_out = {"v": False}

    def _kill():
        timed_out["v"] = True
        # The image CLI creates no children; stop only the process we started.
        try:
            proc.kill()
        except ProcessLookupError:
            pass

    wd = threading.Timer(deadline, _kill)
    wd.daemon = True
    wd.start()
    try:
        if proc.stdout is not None:
            for line in proc.stdout:
                line = line.rstrip()
                if config is not None and line.startswith("memory setting: "):
                    config.h3image_memory_setting = line[len("memory setting: "):].strip()[:40]
                if line and on_log:
                    on_log(f"[h3-image] {line}")
        rc = proc.wait()
    except BaseException:
        proc.kill()
        proc.wait()
        raise
    finally:
        wd.cancel()
        _unregister_active_proc(proc)
        if proc.stdout is not None:
            proc.stdout.close()
    if timed_out["v"]:
        raise RuntimeError(f"MiniMax-H3-Image exceeded its {deadline:.0f}s deadline and was stopped")
    if rc in (-15, 143, -9, 137):
        raise ImageJobCancelled(f"MiniMax-H3-Image cancelled by /stop (rc={rc})")
    if rc != 0 and rc not in allow_rc:
        raise RuntimeError(f"MiniMax-H3-Image failed with rc={rc}")
    return rc


# A picture made from SEVERAL reference pictures (a scene: the place and the people) takes each one at this
# short edge. The engine reads a reference at 1024 to 2048 px on its short edge (h3_image.VAE_SHORT_EDGE) and
# every 32x32 px of it is one more row in every step, so three 4 MP portraits were 12,210 of a scene's 20,688
# rows: 118 s a step, 12 minutes a picture, measured 11 Dec 2026 on the M4 Max 64 GB. 1024 is the engine's own
# floor, so nothing below what the model was built for. A single reference (an edit of Picture 1) stays whole.
# PHOSPHENE_H3IMAGE_FULL_REFS=1 turns it off (for a side by side).
H3IMAGE_MULTI_REF_SHORT_EDGE = 1024


def _h3image_light_refs(refs: list, short_edge: int, folder: Path, on_log=None) -> list:
    """Copies of `refs` at `short_edge` px on the short side (a picture already that small is passed as is)."""
    from PIL import Image, ImageOps

    out = []
    for i, ref in enumerate(refs):
        try:
            with Image.open(ref) as src:
                im = ImageOps.exif_transpose(src).convert("RGB")
            w, h = im.size
            if min(w, h) <= short_edge:
                out.append(ref)
                continue
            k = short_edge / float(min(w, h))
            size = (max(32, int(round(w * k / 16)) * 16), max(32, int(round(h * k / 16)) * 16))
            small = folder / f"ref_{i + 1}.png"
            im.resize(size, Image.LANCZOS).save(small)
            out.append(str(small))
        except Exception as e:            # a reference that cannot be read small goes in as it is
            if on_log:
                on_log(f"[h3-image] reference {i + 1} kept at full size ({type(e).__name__})")
            out.append(ref)
    if on_log and out != list(refs):
        on_log(f"[h3-image] {len(refs)} reference pictures read at {short_edge} px on the short side (several "
               "references: a scene)")
    return out


def _generate_h3image(prompt: str, n: int, aspect: str, output_dir: Path, base_seed: int | None,
                      config: ImageEngineConfig, refs: list[str] | None = None,
                      on_log: "callable | None" = None) -> list[dict]:
    import os
    import shutil
    import tempfile

    refs = list(refs or [])
    if len(refs) < 2 or os.environ.get("PHOSPHENE_H3IMAGE_FULL_REFS") == "1":
        return _generate_h3image_run(prompt, n, aspect, output_dir, base_seed, config, refs, on_log)
    folder = Path(tempfile.mkdtemp(prefix="phos-h3image-refs-"))
    try:
        light = _h3image_light_refs(refs, H3IMAGE_MULTI_REF_SHORT_EDGE, folder, on_log)
        return _generate_h3image_run(prompt, n, aspect, output_dir, base_seed, config, light, on_log)
    finally:
        shutil.rmtree(folder, ignore_errors=True)


def _generate_h3image_run(prompt: str, n: int, aspect: str, output_dir: Path, base_seed: int | None,
                          config: ImageEngineConfig, refs: list[str] | None = None,
                          on_log: "callable | None" = None) -> list[dict]:
    import json as _json
    import os
    import random

    if config.h3image_pro_profile:
        if not h3image_pro_active():
            raise PermissionError(
                "MiniMax-H3-Image Ultra (24 MP) is part of Phosphene Pro. Turn on Pro to render Ultra pictures."
            )
    missing = h3image_missing(config)
    if missing:
        raise FileNotFoundError("MiniMax-H3-Image is not ready: " + "; ".join(missing))
    refs = list(refs or [])
    match = bool(refs) and aspect == H3IMAGE_MATCH_ASPECT
    mp = float(config.h3image_mp or 8.0)
    if not config.h3image_pro_profile:
        # Free path ceiling (L30): never ask the open runner for > 16 MP.
        mp = min(mp, H3IMAGE_FREE_MAX_MP)
    ratio = _h3image_aspect(aspect)
    canvas_args, canvas = [], {}
    if mp == 4 and config.h3image_draft_mp in (1, 2):
        mp = config.h3image_draft_mp
        canvas_args = ["--no-canvas"]
        canvas = {"no_canvas": True}
        if ratio == "16:9" and not match:
            w, h = (1376, 768) if mp == 1 else (1920, 1088)
            canvas.update(width=w, height=h)
            canvas_args += ["--width", str(w), "--height", str(h)]
    draft_refs = h3image_draft_ref_edges(config, refs, bool(canvas_args))
    skin_pass = h3image_skin_fix_active(config, mp, refs)
    if refs and on_log:
        on_log(f"[h3-image] editing with {len(refs)} reference picture{'s' if len(refs) != 1 else ''}"
               + (", in the shape of Picture 1" if match else f", output {ratio}"))
    ts = int(time.time() * 1000)
    jobs = []
    for i in range(n):
        seed = (base_seed + i) if base_seed is not None else random.randint(0, 2**31 - 1)
        jobs.append({"i": i, "seed": seed, "png": output_dir / f"cand_{i:02d}_h3image_{ts}.png",
                     "metrics": output_dir / f"cand_{i:02d}_h3image_{ts}.json"})
    shape = "Picture 1 shape" if match else ratio
    results: list[dict] = []

    def _row(job, info):
        _record_measured_peak(config, info)
        return {"png_path": str(job["png"]), "seed": job["seed"], "engine": "h3-image",
                "references": len(refs), "refs_ignored": False,
                "width": int(info.get("width") or 0), "height": int(info.get("height") or 0),
                "seconds": float(info.get("request_seconds") or info.get("total_seconds") or 0.0),
                **({"natural_skin": True} if skin_pass else {})}

    if config.h3image_pro_profile:
        pro_script = Path(config.h3image_pro_script_path)
        for job in jobs:
            if not h3image_pro_active():
                raise PermissionError(
                    "MiniMax-H3-Image Ultra (24 MP) is part of Phosphene Pro. Turn on Pro to render Ultra pictures."
                )
            worker_args = [
                prompt, "-o", str(job["png"]),
                "--engine-root", config.h3image_engine_root,
                "--root", config.h3image_root,
                "--text-dir", config.h3image_text_dir,
                "--text-config", config.h3image_text_config,
                "--aspect", ratio,
                "--seed", str(job["seed"]),
                "--metrics", str(job["metrics"]),
            ]
            for ref in refs:
                worker_args += ["--ref", str(ref)]
            if match:
                worker_args.append("--match-ref")
            worker_args += ["--memory", config.h3image_memory or "auto"]
            if config.h3image_budget_gb > 0:
                worker_args += ["--budget-gb", f"{config.h3image_budget_gb:.1f}"]
            if config.h3image_small_prefix:
                cmd = [config.h3image_python_path, *config.h3image_small_prefix,
                       "--boot-module", str(pro_script.parent), "pro_h3_ultra", *worker_args]
            else:
                cmd = [config.h3image_python_path, "-c", _H3IMAGE_ULTRA_BOOT,
                       str(pro_script.parent), *worker_args]
            if on_log:
                on_log(f"[h3-image] image {job['i'] + 1}/{n}: {shape} at {mp:g} MP (Pro Ultra), seed {job['seed']}")
            rc = _run_h3image_cli(cmd, on_log, config=config, allow_rc={_H3IMAGE_ULTRA_REFUSED_RC})
            if rc == _H3IMAGE_ULTRA_REFUSED_RC:
                raise PermissionError(
                    "MiniMax-H3-Image Ultra (24 MP) could not start its Pro worker. Update Pro to turn on Ultra."
                )
            if not job["png"].exists():
                raise RuntimeError(f"MiniMax-H3-Image Ultra finished but no PNG at {job['png']}")
            info = {}
            try:
                info = _json.loads(job["metrics"].read_text())
            except Exception:
                pass
            results.append(_row(job, info))
        return results

    # The batch runner loads whole stages and does not implement the engine's
    # streamed memory policy. Preserve that policy via the engine's own CLI.
    batch = h3image_batch_supported(config) and not config.h3image_memory
    if h3image_warm_ready(config):
        import hostinfo
        import ph3_image_service

        command = h3image_cmd(config, config.h3image_warm_script,
                              "--engine-root", config.h3image_engine_root,
                              "--root", config.h3image_root, "--text-dir", config.h3image_text_dir,
                              "--text-config", config.h3image_text_config, "--retain", config.h3image_retain)

        def memory_preflight(reusing):
            # Chosen under the worker's lock, so an idle eviction cannot turn a warm check into an
            # unchecked cold load.
            need = h3image_resident_headroom_gb(config) if reusing else float(config.h3image_warm_cold_gb)
            if hostinfo.available_bytes() < need * 1024**3:
                raise ph3_image_service.ResidencyUnavailable("Not enough free memory to keep MiniMax-H3-Image loaded")

        for index, job in enumerate(jobs):
            if on_log:
                on_log(f"[h3-image] image {job['i'] + 1}/{n}: {shape} at {mp:g} MP, seed {job['seed']} (models kept loaded)")
            request = {"prompt": prompt, "output": str(job["png"]), "metrics": str(job["metrics"]),
                       "seed": job["seed"], "aspect": ratio, "mp": mp,
                       "references": [str(r) for r in refs], "match_reference": match, **canvas}
            if skin_pass:
                request["init_pass"] = True
            try:
                info = ph3_image_service.H3I_WORKER.request(
                    command, request, _clean_subprocess_env(),
                    timeout=float(os.environ.get("PHOSPHENE_H3IMAGE_TIMEOUT_S", "3600")),
                    on_log=(lambda line: on_log(f"[h3-image] {line}")) if on_log else None,
                    register=_register_active_proc, unregister=_unregister_active_proc,
                    preflight=memory_preflight)
            except ph3_image_service.ResidencyUnavailable:
                # request() has already closed the worker. The staged path has the smaller budget.
                if on_log:
                    on_log("[h3-image] not enough free memory to keep the model loaded; rendering staged")
                jobs = jobs[index:]
                break
            results.append(_row(job, info))
        else:
            return results
        ph3_image_service.evict()

    if batch and len(jobs) > 1:
        # One engine process for every picture (the Studio's own runner against the installed engine):
        # the prompt is read once, the DiT and the decoder load once, and the peak stays that of one
        # picture. An engine checkout the runner cannot stage falls back to one process per picture.
        stem = output_dir / f"batch_h3image_{ts}.png"
        metrics = output_dir / f"batch_h3image_{ts}.json"
        seeds = [j["seed"] for j in jobs]
        if on_log:
            on_log(f"[h3-image] {len(jobs)} images in one run: {shape} at {mp:g} MP, seeds {', '.join(map(str, seeds))}")
        cmd = h3image_cmd(config, config.h3image_batch_script, prompt, "-o", str(stem),
                          "--engine-root", config.h3image_engine_root,
                          "--root", config.h3image_root, "--text-dir", config.h3image_text_dir,
                          "--text-config", config.h3image_text_config,
                          "--aspect", ratio, "--mp", f"{mp:g}", "--seeds", ",".join(map(str, seeds)),
                          "--metrics", str(metrics))
        cmd += canvas_args
        for ref in refs:
            cmd += ["--reference", str(ref)]
        if match:
            cmd.append("--match-reference")
        if skin_pass:
            cmd.append("--init-pass")
        rc = _run_h3image_cli(cmd, on_log, allow_rc=(H3IMAGE_ENGINE_TOO_OLD_RC,))
        batch = rc == 0
        if not batch and on_log:
            on_log("[h3-image] the installed engine cannot draw several pictures in one process; one process per picture")
    if batch and len(jobs) > 1:
        info: dict = {}
        try:
            info = _json.loads(metrics.read_text())
        except Exception:
            pass
        pics = {int(p.get("seed")): p for p in info.get("pictures") or [] if p.get("seed") is not None}
        prev = 0.0
        for job in jobs:
            made = stem.with_name(f"{stem.stem}_s{job['seed']}.png")
            if not made.exists():
                raise RuntimeError(f"MiniMax-H3-Image finished but no PNG for seed {job['seed']}")
            made.replace(job["png"])
            pic = pics.get(job["seed"], {})
            at = float(pic.get("saved_at_seconds") or 0.0)
            row = _row(job, info)
            row["seconds"] = max(0.0, at - prev) if at else row["seconds"] / len(jobs)
            prev = at or prev
            results.append(row)
        return results

    for job in jobs:
        cmd = h3image_cmd(config, config.h3image_script_path, prompt, "-o", str(job["png"]),
                          "--root", config.h3image_root, "--text-dir", config.h3image_text_dir,
                          "--text-config", config.h3image_text_config,
                          "--aspect", ratio, "--mp", f"{mp:g}", "--seed", str(job["seed"]),
                          "--metrics", str(job["metrics"]))
        cmd += canvas_args
        for ref in refs:
            cmd += ["--reference", str(ref)]
        if match:
            cmd.append("--match-reference")
        if on_log:
            on_log(f"[h3-image] image {job['i'] + 1}/{n}: {shape} at {mp:g} MP, seed {job['seed']}")
        if config.h3image_memory:
            cmd += ["--memory", config.h3image_memory]
            if config.h3image_budget_gb > 0:
                cmd += ["--budget-gb", f"{config.h3image_budget_gb:.1f}"]
        if skin_pass:
            cmd.append("--init-pass")
        if draft_refs:
            # A draft's references are read smaller (scripts/h3_image_draft_run.py has the measured table);
            # the engine's own runner still makes the picture.
            at = cmd.index(config.h3image_script_path)
            cmd[at:at + 1] = [str(Path(__file__).resolve().parent / "scripts" / "h3_image_draft_run.py"),
                              config.h3image_script_path, str(draft_refs[0]), str(draft_refs[1])]
        _run_h3image_cli(cmd, on_log, config=config)
        if not job["png"].exists():
            raise RuntimeError(f"MiniMax-H3-Image finished but no PNG at {job['png']}")
        info = {}
        try:
            info = _json.loads(job["metrics"].read_text())
        except Exception:
            pass
        results.append(_row(job, info))
    return results


# ---- Restyle a picture on Hailuo H3 (R&D L55) ------------------------------------------------------
H3RESTYLE_MAX_REFERENCES = 1      # the content picture; a second anchor makes the model copy one of them


def h3restyle_missing(config: ImageEngineConfig) -> list[str]:
    """What is not on disk yet, in plain words ([] = ready)."""
    out: list[str] = []
    py = config.h3restyle_python_path
    if not py or not Path(py).exists():
        out.append("the H3 engine is not installed")
    if not config.h3restyle_script_path or not Path(config.h3restyle_script_path).is_file():
        out.append("this Studio has no restyle runner")
    root = Path(config.h3restyle_engine_root) if config.h3restyle_engine_root else None
    # Every module the runner stages (the same five h3restyle_supported() probes), not just the decoder:
    # an old or half-updated engine would otherwise fail at import after the expensive part began.
    if root is None or not all((root / "minimax_h3_mlx" / f).is_file()
                               for f in ("ph3_image_vae.py", "pipeline.py", "lora.py", "adaln.py", "packing.py")):
        out.append("this H3 engine build has no single-frame image decoder (update the Hailuo H3 runner)")
    if not config.h3restyle_dit or not Path(config.h3restyle_dit).is_dir():
        out.append("the H3 video model is missing")
    if not config.h3restyle_text_dir or not (Path(config.h3restyle_text_dir) / "video_vae.safetensors").is_file():
        out.append("the H3 text encoder is missing")
    if not config.h3restyle_text_config or not Path(config.h3restyle_text_config).is_file():
        out.append("the H3 text encoder config is missing")
    dec = Path(config.h3restyle_decoder) if config.h3restyle_decoder else None
    # Both decoder files: the runner reads config.json after denoising, so a lost config would cost the whole run.
    if dec is None or not (dec / "decoder.safetensors").is_file() or not (dec / "config.json").is_file():
        out.append("the P-H3-Image picture decoder is not downloaded")
    lora = Path(config.h3restyle_lora) if config.h3restyle_lora else None
    try:
        lora_ok = bool(lora and lora.is_file() and lora.stat().st_size > 0
                       and (not config.h3restyle_lora_bytes or lora.stat().st_size == int(config.h3restyle_lora_bytes)))
    except OSError:
        lora_ok = False
    if not lora_ok:
        out.append("the restyle adapter is not downloaded")
    return out


def _generate_h3restyle(prompt: str, n: int, output_dir: Path, base_seed: int | None,
                        config: ImageEngineConfig, refs: list[str] | None = None,
                        on_log: "callable | None" = None) -> list[dict]:
    """One picture per subprocess (the runner stages text encoder, DiT and decoder itself). The
    output takes the content picture's shape; the Studio's aspect choice does not apply."""
    import json as _json
    import os
    import random
    import subprocess

    missing = h3restyle_missing(config)
    if missing:
        raise FileNotFoundError("Restyle on Hailuo H3 is not ready: " + "; ".join(missing))
    refs = list(refs or [])
    if len(refs) != 1:
        raise ValueError("Restyle takes exactly one picture: the one to restyle (Picture 1).")
    content = refs[0]
    forwards = max(1, int(config.h3restyle_steps) - 1)
    if on_log:
        on_log(f"[restyle] {Path(content).name} -> the style in the prompt, {forwards} steps, strength {config.h3restyle_scale:g}")
    results: list[dict] = []
    ts = int(time.time() * 1000)
    for i in range(n):
        seed = (base_seed + i) if base_seed is not None else random.randint(0, 2**31 - 1)
        png = output_dir / f"cand_{i:02d}_h3restyle_{ts}.png"
        metrics = output_dir / f"cand_{i:02d}_h3restyle_{ts}.json"
        # Options first, then "--" and the prompt as data: a prompt that starts with "-" ("--watercolour")
        # must reach the runner as the prompt, not as an option (5.0.27 review).
        low = ["--low-memory", "on", "--dit-resident-gb", f"{float(config.h3restyle_dit_resident_gb):g}"] \
            if config.h3restyle_low_memory == "on" else []
        cmd = [config.h3restyle_python_path, *config.h3restyle_launcher, config.h3restyle_script_path, *low, "-o", str(png),
               "--content", str(content), "--engine-root", config.h3restyle_engine_root,
               "--dit", config.h3restyle_dit, "--text-dir", config.h3restyle_text_dir,
               "--text-config", config.h3restyle_text_config, "--decoder", config.h3restyle_decoder,
               "--lora", config.h3restyle_lora, "--lora-scale", f"{float(config.h3restyle_scale):g}",
               "--steps", str(int(config.h3restyle_steps)), "--mp", f"{float(config.h3restyle_mp):g}",
               "--seed", str(seed), "--metrics", str(metrics), "--", prompt]
        if on_log:
            on_log(f"[restyle] image {i + 1}/{n}: {config.h3restyle_mp:g} MP at the picture's shape, seed {seed}")
        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                                errors="replace", env=_clean_subprocess_env(), start_new_session=True)
        _register_active_proc(proc)
        deadline = float(os.environ.get("PHOSPHENE_H3RESTYLE_TIMEOUT_S", "3600"))
        timed_out = {"v": False}

        def _kill():
            timed_out["v"] = True
            try:
                proc.kill()          # the runner creates no children
            except ProcessLookupError:
                pass

        wd = threading.Timer(deadline, _kill)
        wd.daemon = True
        wd.start()
        try:
            if proc.stdout is not None:
                for line in proc.stdout:
                    line = line.rstrip()
                    if line and on_log:
                        on_log(f"[restyle] {line}")
            rc = proc.wait()
        except BaseException:
            proc.kill()
            proc.wait()
            raise
        finally:
            wd.cancel()
            _unregister_active_proc(proc)
            if proc.stdout is not None:
                proc.stdout.close()
        if timed_out["v"]:
            raise RuntimeError(f"Restyle exceeded its {deadline:.0f}s deadline and was stopped")
        if rc in (-15, 143, -9, 137):
            raise ImageJobCancelled(f"Restyle cancelled by /stop (rc={rc})")
        if rc != 0:
            raise RuntimeError(f"Restyle failed with rc={rc}")
        if not png.exists():
            raise RuntimeError(f"Restyle finished but no PNG at {png}")
        info: dict = {}
        try:
            info = _json.loads(metrics.read_text())
        except Exception:
            pass
        _record_measured_peak(config, info)
        results.append({"png_path": str(png), "seed": seed, "engine": "h3-restyle",
                        "references": 1, "refs_ignored": False,
                        "width": int(info.get("width") or 0), "height": int(info.get("height") or 0),
                        "seconds": float(info.get("request_seconds") or info.get("total_seconds") or 0.0)})
    return results


# ---- Ming-Image-0.2-Design (inclusionAI, MIT, R&D L92) --------------------------------------------
def ming_missing(config: ImageEngineConfig) -> list[str]:
    """What is not on disk yet for Ming-Image 0.2 Design ([] = ready)."""
    out: list[str] = []
    py = config.ming_python_path
    if not py or not Path(py).exists():
        out.append("the MLX runtime is not installed")
    root = Path(config.ming_root_dir) if config.ming_root_dir else Path(__file__).resolve().parent
    if not (root / "scripts" / "ming_image" / "run.py").is_file():
        out.append("this Studio build has no Ming-Image runner")
    model_dir = Path(config.ming_model_dir) if config.ming_model_dir else None
    if model_dir is None or not (model_dir / "config.json").is_file() or not (model_dir / "index.json").is_file():
        out.append("the Ming-Image 0.2 Design model is not downloaded")
    else:
        try:
            from scripts.ming_image import fetch as _ming_fetch
            bad = _ming_fetch.verify_directory(model_dir, check_sha=False)
            if bad:
                out.append(f"the Ming-Image 0.2 Design download is incomplete ({len(bad)} file(s) missing)")
        except Exception:
            pass
    return out


def _generate_ming(prompt: str, n: int, aspect: str, output_dir: Path, base_seed: int | None,
                   config: ImageEngineConfig, refs: list[str] | None = None,
                   on_log: "callable | None" = None) -> list[dict]:
    import json as _json
    import os
    import random
    import subprocess

    missing = ming_missing(config)
    if missing:
        raise FileNotFoundError("Ming-Image 0.2 Design is not ready: " + "; ".join(missing))
    refs = [str(r) for r in (refs or []) if r]
    # Enforce the model's supported reference cap (updated after Wave 2 testing).
    max_refs = max(0, int(getattr(config, "ming_max_refs", 1)))
    used_refs = refs[:max_refs] if max_refs > 0 else []
    refs_ignored = len(refs) > len(used_refs)
    if refs_ignored and on_log:
        if max_refs == 0:
            on_log("[ming-image] reference pictures ignored.")
        else:
            on_log(f"[ming-image] using the first {max_refs} reference picture(s); extra slots ignored.")
    tier = str(config.ming_tier or "standard").lower()
    if tier not in ("standard", "high"):
        tier = "standard"
    if used_refs:
        # Upstream image-edit runs on the 1024 bucket (Standard).
        tier = "standard"
    root = Path(config.ming_root_dir) if config.ming_root_dir else Path(__file__).resolve().parent
    env = _clean_subprocess_env()
    prev_pp = env.get("PYTHONPATH", "")
    env["PYTHONPATH"] = f"{root}:{prev_pp}" if prev_pp else str(root)

    if config.ming_pro_profile and not ming_pro_active():
        import ming_image_service
        ming_image_service.evict()
        raise RuntimeError("Pro is no longer active. Turn off Faster to render at normal speed.")

    results: list[dict] = []
    ts = int(time.time() * 1000)

    # Sealed Pro speed-up path: text-to-image at Standard (1 MP) and High (4 MP); Edit stays on Free.
    pro_script = Path(config.ming_pro_script_path) if config.ming_pro_script_path else None
    if (config.ming_pro_profile and tier in ("standard", "high") and not used_refs
            and pro_script is not None and pro_script.is_file()):
        import hostinfo
        import ming_image_service
        # High (4 MP) does not keep the 16 GiB text model loaded: its last stage needs ~11 GiB more,
        # and both together are over the memory cap. Switching size restarts the worker once.
        keep_llm = (bool(config.ming_pro_keep_llm) and tier == "standard"
                    and hostinfo.total_ram_bytes() >= ram_limit("ming.keep_text") * 1024**3)
        pro_cmd = [
            config.ming_python_path, "-c", _MING_PRO_BOOT, str(pro_script.parent),
            "--model", str(config.ming_model_dir),
        ]
        if keep_llm:
            pro_cmd += ["--hold", "2"]
        if config.ming_memory_gb > 0:
            pro_cmd += ["--memory-gb", f"{float(config.ming_memory_gb):.1f}"]
        if config.ming_wired_gb > 0:
            pro_cmd += ["--wired-gb", f"{float(config.ming_wired_gb):.1f}"]

        def _ming_preflight(reusing: bool) -> None:
            if hostinfo.total_ram_bytes() < ram_limit("ming.pro") * 1024**3:
                raise ming_image_service.ResidencyUnavailable(f"Faster Ming-Image needs a {ram_limit('ming.pro'):g} GB Mac or more")
            need_gb = (ram_limit("ming.warm") if reusing else
                       ram_limit("ming.cold_with_text") if keep_llm else ram_limit("ming.cold"))
            if tier == "high":
                need_gb += ram_limit("ming.high_extra")
            if hostinfo.available_bytes() < need_gb * 1024**3:
                raise ming_image_service.ResidencyUnavailable("Not enough free memory for Faster Ming-Image")

        for i in range(n):
            seed = (base_seed + i) if base_seed is not None else random.randint(0, 2**31 - 1)
            png = output_dir / f"cand_{i:02d}_ming_{ts}.png"
            metrics = output_dir / f"cand_{i:02d}_ming_{ts}.json"
            if on_log:
                on_log(f"[ming-image] image {i + 1}/{n}: {tier} (Pro, {aspect}), seed {seed}")
            try:
                info = ming_image_service.WORKER.request(
                    pro_cmd,
                    dict(
                        prompt=prompt,
                        tier=tier,
                        aspect=str(aspect or "1:1"),
                        seed=seed,
                        transparent=bool(config.ming_transparent),
                        output=str(png),
                        metrics=str(metrics),
                    ),
                    env,
                    timeout=float(os.environ.get("PHOSPHENE_MING_TIMEOUT_S", "1800")),
                    on_log=on_log,
                    register=_register_active_proc,
                    unregister=_unregister_active_proc,
                    preflight=_ming_preflight,
                )
            except ming_image_service.ResidencyUnavailable:
                if on_log:
                    on_log("[ming-image] low free memory; falling back to normal speed")
                results_offset = i
                break
            except RuntimeError as exc:
                # The worker never started (e.g. the Pro pass lapsed, or a pack for another version):
                # finish the job at normal speed instead of failing it. A render error the worker
                # reports, or a stop after the first picture, still fails the job.
                if i or not str(exc).startswith("Ming-Image Pro worker stopped before"):
                    raise
                if on_log:
                    on_log("[ming-image] Faster could not start; rendering at normal speed")
                results_offset = i
                break
            if tier == "high" and int(info.get("width") or 0) * int(info.get("height") or 0) < 3_000_000:
                # A worker from before High was added renders its own Standard canvas: keep the job's size.
                if on_log:
                    on_log("[ming-image] Faster does not cover High in this install; rendering at normal speed")
                try:
                    png.unlink()
                except OSError:
                    pass
                results_offset = i
                break
            _record_measured_peak(config, info)
            # Same shape as the normal-speed result below: the queue reads png_path (5.0.93 review H1).
            results.append({
                "png_path": str(png), "seed": seed, "engine": "ming-image",
                "references": 0, "refs_ignored": False,
                "width": int(info.get("width") or 0), "height": int(info.get("height") or 0),
                "seconds": float(info.get("total_seconds") or 0.0),
                "pro_profile": "Ming Faster",
            })
        else:
            return results
        start_i = results_offset
    else:
        start_i = 0

    for i in range(start_i, n):
        seed = (base_seed + i) if base_seed is not None else random.randint(0, 2**31 - 1)
        png = output_dir / f"cand_{i:02d}_ming_{ts}.png"
        metrics = output_dir / f"cand_{i:02d}_ming_{ts}.json"
        cmd = [
            config.ming_python_path, "-m", "scripts.ming_image.run",
            "--model", str(config.ming_model_dir),
            f"--prompt={prompt}",
            "--tier", tier,
            "--aspect", str(aspect or ("match" if used_refs else "1:1")),
            "--steps", str(int(config.ming_steps or 12)),
            "--seed", str(seed),
            "--low-memory", str(config.ming_low_memory or "auto"),
            "--out", str(png),
            "--metrics", str(metrics),
        ]
        for ref_path in used_refs:
            cmd += ["--input-image", ref_path]
        if config.ming_memory_gb > 0:
            cmd += ["--memory-gb", f"{float(config.ming_memory_gb):.1f}"]
        if config.ming_wired_gb > 0:
            cmd += ["--wired-gb", f"{float(config.ming_wired_gb):.1f}"]
        if config.ming_transparent:
            cmd += ["--transparent"]
        if on_log:
            mode_tag = f"edit, {len(used_refs)} ref(s)" if used_refs else tier
            on_log(f"[ming-image] image {i + 1}/{n}: {mode_tag} ({aspect}), seed {seed}")
        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                                errors="replace", env=env, start_new_session=True)
        _register_active_proc(proc)
        deadline = float(os.environ.get("PHOSPHENE_MING_TIMEOUT_S", "1800"))
        timed_out = {"v": False}

        def _kill():
            timed_out["v"] = True
            try:
                proc.kill()
            except ProcessLookupError:
                pass

        wd = threading.Timer(deadline, _kill)
        wd.daemon = True
        wd.start()
        try:
            if proc.stdout is not None:
                for line in proc.stdout:
                    line = line.rstrip()
                    if "low_memory=" in line:
                        for tok in line.split():
                            t_clean = tok.strip("(),")
                            if t_clean.startswith("low_memory="):
                                config.ming_memory_setting = t_clean.split("=", 1)[1][:24]
                    if line and on_log:
                        on_log(line if line.startswith("[ming-image]") else f"[ming-image] {line}")
            rc = proc.wait()
        except BaseException:
            proc.kill()
            proc.wait()
            raise
        finally:
            wd.cancel()
            _unregister_active_proc(proc)
            if proc.stdout is not None:
                proc.stdout.close()
        if timed_out["v"]:
            raise RuntimeError(f"Ming-Image 0.2 Design exceeded its {deadline:.0f}s deadline and was stopped")
        if rc in (-15, 143, -9, 137, -2, 130):
            raise ImageJobCancelled(f"Ming-Image 0.2 Design cancelled by /stop (rc={rc})")
        if rc != 0:
            raise RuntimeError(f"Ming-Image 0.2 Design failed with rc={rc}")
        if not png.exists():
            raise RuntimeError(f"Ming-Image 0.2 Design finished but no PNG at {png}")
        info: dict = {}
        try:
            info = _json.loads(metrics.read_text())
        except Exception:
            pass
        _record_measured_peak(config, info)
        results.append({
            "png_path": str(png), "seed": seed, "engine": "ming-image",
            "references": len(used_refs), "refs_ignored": bool(refs_ignored),
            "width": int(info.get("width") or 0), "height": int(info.get("height") or 0),
            "seconds": float(info.get("total_seconds") or 0.0),
        })
    return results


IDEOGRAM46_EST_ETA_64GB = {"standard": 84.0, "high": 213.0, "ultra": 1290.0}
IDEOGRAM46_EST_ETA_24GB = {"standard": 95.0, "high": 235.0, "ultra": 1650.0}
IDEOGRAM46_EST_ETA_16GB = {"standard": 99.0, "high": 235.0, "ultra": 1650.0}
IDEOGRAM46_16MP_EST_ETA = {"resident": 3200.0, "lowmem": 4100.0}


def _ideogram46_host_ram_gb(ram_gb: float | None = None) -> float:
    if ram_gb is not None and float(ram_gb) > 0:
        return float(ram_gb)
    env_ram = (os.environ.get("IDEOGRAM46_SIMULATE_RAM_GB") or os.environ.get("PHOSPHENE_TEST_RAM_GB") or "").strip()
    if env_ram:
        try:
            v = float(env_ram)
            if v > 0:
                return v
        except ValueError:
            pass
    try:
        pages = os.sysconf("SC_PHYS_PAGES")
        psize = os.sysconf("SC_PAGE_SIZE")
        if pages > 0 and psize > 0:
            return float(pages * psize) / float(1024 ** 3)
    except Exception:
        pass
    try:
        import hostinfo
        total = hostinfo.total_ram_bytes()
        if total > 0:
            return total / float(1024 ** 3)
    except Exception:
        pass
    return 32.0


def ideogram46_estimate_seconds(
    tier: str = "standard",
    *,
    aspect: str = "16:9",
    n: int = 1,
    refs_count: int = 0,
    steps: int = 12,
    ram_gb: float | None = None,
    magic_prompt: bool = False,
    ref_sizes: list[tuple[int, int]] | None = None,
    speed_factor: float | None = None,
) -> float:
    """Measured/advertised wall-time estimate (seconds) for an Ideogram 4.6 Dev render.

    ``speed_factor`` is how many times slower than the M4 Max the tables were measured on this Mac's
    chip renders (None/1.0 = M4 Max).

    ``ref_sizes`` (pixel sizes of the reference pictures) prices the references by the tokens they add
    to every step; without it each reference adds a flat 44 %."""
    t = str(tier or "standard").strip().lower()
    if t not in ("standard", "high", "ultra"):
        t = "standard"
    ram = _ideogram46_host_ram_gb(ram_gb)
    if ram <= ram_limit("ideogram.full"):
        base = IDEOGRAM46_EST_ETA_16GB[t]
        ultra_16mp = IDEOGRAM46_16MP_EST_ETA["lowmem"]
    elif ram <= ram_limit("ideogram.text"):
        base = IDEOGRAM46_EST_ETA_24GB[t]
        ultra_16mp = IDEOGRAM46_16MP_EST_ETA["lowmem"]
    else:
        base = IDEOGRAM46_EST_ETA_64GB[t]
        ultra_16mp = IDEOGRAM46_16MP_EST_ETA["resident"]

    a = str(aspect or "16:9").strip().lower()
    if t == "ultra":
        if a in ("1:1", "16mp"):
            base = ultra_16mp
        else:
            try:
                from scripts.ideogram46 import pins as _i46_pins
                w, h = _i46_pins.resolve_canvas("ultra", a if a not in ("match", "auto", "") else "16:9")
                px = float(w * h)
                uhd_px = float(3840 * 2160)
                if px >= 15_000_000:
                    base = ultra_16mp
                elif px > uhd_px:
                    base = min(ultra_16mp, base * ((px / uhd_px) ** 1.35))
            except Exception:
                pass

    step_scale = max(1, int(steps or 12)) / 12.0
    ref_scale = 1.0 + 0.44 * max(0, int(refs_count or 0))
    if ref_sizes:
        ref_scale = max(ref_scale, _ideogram46_ref_cost_scale(t, a, ref_sizes))
    per_image = base * step_scale * ref_scale * _ideogram46_speed(speed_factor)
    total = per_image * max(1, int(n or 1)) + (60.0 if magic_prompt else 0.0)
    return round(total, 1)


def _ideogram46_speed(speed_factor: float | None) -> float:
    try:
        f = float(speed_factor) if speed_factor is not None else 1.0
    except (TypeError, ValueError):
        return 1.0
    return f if f > 0 else 1.0


# Per-step cost of a sequence of L tokens, c(L) = L + L^2 / K. Reference pictures join the same sequence
# at 32 px per token (pins.REF_GRID_PX), so a 12 MP phone photo adds ~11.8k tokens to a 4k-token Standard
# canvas. Measured 12 Dec 2026 on M4 Max 64 GB, Standard 16:9, 5.2.6 + L357 runner (notes/fw-20261211-1843):
#   no reference 6.49 s/step; 1 ref 1344x768 8.48 (x1.31, model x1.29);
#   1 ref 4800x2700 = 12600 tokens 38.9 (x6.0, model x5.9); 2 refs 4800x2700 = 20480 tokens 62.0 (x9.6, model x10.4).
# K = 25000 also matches the no-reference table above (Ultra 16:9 / Standard 15.4x measured, 15.9x model).
# Fleet 11-12 Dec 2026 (fw-20261211-1843): the flat +44 % per reference kept such renders on a 600 s
# deadline they cannot meet on most Macs ("warm worker timed out", also on 5.2.6).
IDEOGRAM46_TOKEN_COST_K = 25_000.0


def _ideogram46_token_cost(tokens: float) -> float:
    return float(tokens) + float(tokens) ** 2 / IDEOGRAM46_TOKEN_COST_K


def _ideogram46_ref_cost_scale(tier: str, aspect: str, ref_sizes: list[tuple[int, int]]) -> float:
    """How much longer each step gets once the reference tokens join the output tokens (>= 1)."""
    try:
        from scripts.ideogram46 import pins as _i46_pins
        a = aspect if aspect not in ("match", "auto", "") else "1:1"
        w, h = _i46_pins.resolve_canvas(tier, a)
        out_tok = (w // _i46_pins.OUTPUT_GRID_PX) * (h // _i46_pins.OUTPUT_GRID_PX)
        try:
            snapped = _i46_pins.check_reference_sizes([(int(rw), int(rh)) for rw, rh in ref_sizes])
        except ValueError:
            snapped = [_i46_pins.snap_reference_size(int(rw), int(rh)) for rw, rh in ref_sizes]
        ref_tok = sum((rw // _i46_pins.REF_GRID_PX) * (rh // _i46_pins.REF_GRID_PX) for rw, rh in snapped)
        ref_tok = min(ref_tok, _i46_pins.MAX_REF_TOKENS)
        return max(1.0, _ideogram46_token_cost(out_tok + ref_tok) / _ideogram46_token_cost(out_tok))
    except Exception:
        return 1.0


def ideogram46_ref_sizes(paths) -> list[tuple[int, int]]:
    """Pixel sizes of reference pictures (header read only); unreadable files are skipped."""
    sizes: list[tuple[int, int]] = []
    for p in paths or []:
        try:
            from PIL import Image as _PILImage
            with _PILImage.open(str(p)) as im:
                sizes.append((int(im.size[0]), int(im.size[1])))
        except Exception:
            continue
    return sizes


def ideogram46_stall_seconds(deadline: float) -> float:
    """How long a render past its estimate may stay silent before it counts as stuck."""
    return round(max(300.0, float(deadline) / 4.0), 1)


def ideogram46_timeout_seconds(
    tier: str = "standard",
    *,
    aspect: str = "16:9",
    n: int = 1,
    refs_count: int = 0,
    steps: int = 12,
    ram_gb: float | None = None,
    magic_prompt: bool = False,
    ref_sizes: list[tuple[int, int]] | None = None,
    speed_factor: float | None = None,
) -> float:
    """Render timeout scaled to the measured estimate for this size and Mac: >= estimate * 2 + 5 min.

    The tables are M4 Max times. Fleet 17-19 Dec 2026 (fw-20261219-0948): with no chip factor a base
    M4 16 GB (fleet median 420 s against the 99 s Standard row) and an M1 16 GB (900 s) were stopped
    at the 3x cap while still stepping ("still not finished after 2252 s", 9 failures on 3 Macs, 5.2.14).
    A chip faster than the M4 Max never shortens the limit (factor floored at 1.0)."""
    est = ideogram46_estimate_seconds(
        tier,
        aspect=aspect,
        n=n,
        refs_count=refs_count,
        steps=steps,
        ram_gb=ram_gb,
        magic_prompt=magic_prompt,
        ref_sizes=ref_sizes,
        speed_factor=max(1.0, _ideogram46_speed(speed_factor)),
    )
    return round(max(est * 2.0 + 300.0, 600.0), 1)


def ideogram46_missing(config: ImageEngineConfig) -> list[str]:
    missing: list[str] = []
    py = config.ideogram46_python_path
    if not py or not Path(py).is_file():
        missing.append("MLX Python runtime")
    root = Path(config.ideogram46_root_dir) if config.ideogram46_root_dir else Path(__file__).resolve().parent
    if not (root / "scripts" / "ideogram46" / "run.py").is_file():
        missing.append("Ideogram 4.6 runner")
    model_dir = Path(config.ideogram46_model_dir) if config.ideogram46_model_dir else None
    if model_dir is None or not model_dir.is_dir():
        missing.append("Ideogram 4.6 Dev weights")
    else:
        try:
            from scripts.ideogram46 import fetch as _i46_fetch
            src = str(config.ideogram46_source or "mlx4")
            bad = _i46_fetch.verify_directory(model_dir, src, check_sha=False)
            if bad:
                missing.append(f"Ideogram 4.6 Dev weights ({len(bad)} missing)")
        except Exception:
            if not ((model_dir / "transformer").is_dir() or (model_dir / "image-model" / "transformer").is_dir()):
                missing.append("Ideogram 4.6 Dev weights")
    return missing


# Last native lines of a runner that died from a signal (SIGABRT = code -6). MLX throws its Metal
# command-buffer errors on the completion queue, so Python never prints a traceback: the only trace is a
# "libc++abi: terminating ... [METAL] Command buffer execution failed: ..." line on stderr. Fleet
# 17-19 Dec 2026 (fw-20261219-0948): 13 "stopped unexpectedly (code -6)" failures on four 8 GB M1/M2
# Macs, the reason dropped because only "[ideogram46] error" lines were kept.
_IDEOGRAM46_WATCHDOG_MARKS = (
    "kiogpucommandbuffercallbackerrortimeout", "caused gpu timeout error",
    "impactinginteractivity", "impacting interactivity",
)
_IDEOGRAM46_OOM_MARKS = (
    "out of memory", "kiogpucommandbuffercallbackerroroutofmemory", "insufficient memory",
    "allocation failed", "metalalloc", "kioreturnnospace",
)
_IDEOGRAM46_ABORT_MARKS = ("libc++abi", "terminating due to uncaught exception", "[metal]", "abort()")
_IDEOGRAM46_TOKENS_RE = re.compile(r"prompt has (\d+) tokens, exceeding limit (\d+)", re.I)


def _ideogram46_abort_kind(text: str) -> str:
    """'watchdog', 'oom', 'abort' (another native abort) or '' for a runner's output tail."""
    low = (text or "").lower()
    if any(k in low for k in _IDEOGRAM46_WATCHDOG_MARKS):
        return "watchdog"
    if any(k in low for k in _IDEOGRAM46_OOM_MARKS):
        return "oom"
    if any(k in low for k in _IDEOGRAM46_ABORT_MARKS):
        return "abort"
    return ""


def _ideogram46_plain_error(raw: str, rc: int | None = None, *, tier: str = "") -> str:
    msg = (raw or "").strip()
    low = msg.lower()
    if rc is None:
        m_rc = re.search(r"\(code (-?\d+)\)", msg)
        rc = int(m_rc.group(1)) if m_rc else None
    smaller = "use fewer or smaller reference pictures"
    if str(tier or "").lower() in ("high", "ultra"):
        smaller = "pick Standard (1 MP), " + smaller
    m = _IDEOGRAM46_TOKENS_RE.search(msg)
    if m:
        have, limit = int(m.group(1)), int(m.group(2))
        cut_words = max(10, int(math.ceil((have - limit) * 0.75 / 10.0)) * 10)
        return (
            f"This prompt is too long for Ideogram 4.6 Dev ({have} tokens; it reads at most {limit}, "
            f"about {int(limit * 0.75)} words). Shorten it by about {cut_words} words"
            " (or turn Magic Prompt off if it wrote the long version) and try again."
        )
    kind = _ideogram46_abort_kind(msg)
    if kind == "watchdog":
        return (
            "macOS stopped Ideogram 4.6 Dev because one GPU step took too long (its GPU watchdog; "
            "this happens on M1 and M2 Macs and when memory is tight). Close other apps, "
            + smaller + ", and try again."
        )
    # Only a real memory signature reads as memory: a Metal hang or internal error carries "[METAL]" too
    # and used to be reported as out of memory (release review, 19 Dec 2026).
    if kind == "oom" or re.search(r"\boom\b", low):
        return (
            "Ideogram 4.6 Dev ran out of memory on this Mac. Close other apps, "
            + smaller + ", and try again."
        )
    if kind == "abort":
        native = next((ln.strip() for ln in reversed(msg.splitlines()) if _ideogram46_abort_kind(ln)), "")
        native = native.split("execution failed:", 1)[-1].strip() if "execution failed:" in native else native
        if native and native.lower() not in ("abort()",):
            return (
                "Ideogram 4.6 Dev crashed inside the GPU engine (macOS ended it: " + native[-160:] + "). "
                "Close other apps, " + smaller + ", and try again."
            )
    if "reference picture" in low or "reference image" in low or "outside ideogram 4.6 limits" in low:
        return msg
    if "timed out" in low or "took too long" in low:
        why = msg.split(":", 1)[1].strip().rstrip(".") if ":" in msg else ""
        return (
            "Ideogram 4.6 Dev took too long and was stopped"
            + (f" ({why})" if why else "")
            + ". Try Standard size, fewer or smaller reference pictures, or close other apps."
        )
    if "licence" in low or "license" in low:
        return "Accept the Ideogram 4.6 Dev licence first, then try again."
    if "not installed" in low or "no safetensors" in low or "missing" in low:
        return "Ideogram 4.6 Dev weights are missing or incomplete. Click Download or Resume next to Version."
    if rc in (-6, 134) and (kind == "abort" or not msg or "stopped (code" in low):
        return (
            "Ideogram 4.6 Dev crashed inside the GPU engine (macOS ended it, code -6) without saying why. "
            "Close other apps, "
            + smaller + ", and try again."
        )
    if msg and kind != "abort":
        return msg
    return f"Ideogram 4.6 Dev stopped unexpectedly (code {rc}). Try again or pick Standard (1 MP)."


def _ideogram46_env(config: ImageEngineConfig) -> dict[str, str]:
    root = Path(config.ideogram46_root_dir) if config.ideogram46_root_dir else Path(__file__).resolve().parent
    env = {k: v for k, v in os.environ.items() if not k.startswith("Malloc")}
    prev_pp = env.get("PYTHONPATH", "")
    env["PYTHONPATH"] = f"{root}:{prev_pp}" if prev_pp else str(root)
    env["PYTHONUNBUFFERED"] = "1"
    # Smaller Metal command buffers keep each one under macOS's GPU watchdog on M1/M2 GPUs; buffer
    # boundaries change no kernel, so the picture is bit-identical (same 10/10 as the LTX helper,
    # FLUX 3 and Qwen-Edit; GPU_STEPS_M1M2 in mlx_ltx_panel.py). A value the user set wins.
    steps = IDEOGRAM46_GPU_STEPS.get(str(getattr(config, "ideogram46_gpu_steps", "") or ""))
    for k, v in (steps or {}).items():
        env.setdefault(k, v)
    return env


IDEOGRAM46_GPU_STEPS = {
    "m1m2": {"MLX_MAX_OPS_PER_BUFFER": "10", "MLX_MAX_MB_PER_BUFFER": "10"},
    "short": {"MLX_MAX_OPS_PER_BUFFER": "1", "MLX_MAX_MB_PER_BUFFER": "1"},
}


def _ideogram46_run_once(cmd, env, deadline, stall_s, emit_line):
    """Run the one-shot Ideogram runner once. Returns (rc, timed_out, last_error_line, output_tail)."""
    import collections
    import ideogram46_service as _i46svc

    proc = subprocess.Popen(
        cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
        errors="replace", env=env, start_new_session=True,
    )
    _register_active_proc(proc)
    timed_out = {"v": False, "why": ""}
    last_err_line = ""
    tail: collections.deque[str] = collections.deque(maxlen=12)
    _t0 = time.monotonic()
    _last = {"t": _t0}
    _wd_stop = threading.Event()

    def _watchdog():
        # Same rule as the warm worker: past the estimate, only a silent or runaway render is stopped.
        while not _wd_stop.wait(1.0):
            now = time.monotonic()
            why = _i46svc.deadline_verdict(
                now - _t0, now - _last["t"], deadline,
                stall_seconds=stall_s, hard_timeout=deadline * 3.0,
            )
            if why:
                timed_out["v"], timed_out["why"] = True, why
                try:
                    proc.kill()
                except ProcessLookupError:
                    pass
                return

    wd = threading.Thread(target=_watchdog, daemon=True)
    wd.start()
    try:
        if proc.stdout is not None:
            for line in proc.stdout:
                _last["t"] = time.monotonic()
                line = line.rstrip()
                if line:
                    tail.append(line)
                if "[ideogram46] error " in line:
                    last_err_line = line.split("[ideogram46] error ", 1)[1].strip()
                emit_line(line)
        rc = proc.wait()
    except BaseException:
        proc.kill()
        proc.wait()
        raise
    finally:
        _wd_stop.set()
        _unregister_active_proc(proc)
        if proc.stdout is not None:
            proc.stdout.close()
    return rc, timed_out, last_err_line, "\n".join(tail)


def _ideogram46_serve_cmd(config: ImageEngineConfig) -> list[str]:
    cmd = [
        config.ideogram46_python_path, "-m", "scripts.ideogram46.serve",
        "--model", str(config.ideogram46_model_dir),
        "--low-memory", str(config.ideogram46_low_memory or "auto"),
        "--vae-tiling", str(config.ideogram46_vae_tiling or "auto"),
    ]
    if config.ideogram46_fast_kernels:
        cmd.append("--fast-kernels")
    else:
        cmd.append("--no-fast-kernels")
    if config.ideogram46_compile_blocks:
        cmd.append("--compile-blocks")
    else:
        cmd.append("--no-compile-blocks")
    if int(config.ideogram46_quantize_bits or 0) in (4, 8):
        cmd += ["--quantize-bits", str(int(config.ideogram46_quantize_bits))]
    if config.ideogram46_cache_dir:
        cmd += ["--cache-dir", str(config.ideogram46_cache_dir)]
    if config.ideogram46_memory_gb > 0:
        cmd += ["--memory-gb", f"{float(config.ideogram46_memory_gb):.1f}"]
    if config.ideogram46_wired_gb > 0:
        cmd += ["--wired-gb", f"{float(config.ideogram46_wired_gb):.1f}"]
    return cmd


def expand_ideogram46_magic_prompt(
    prompt: str,
    *,
    aspect: str,
    config: ImageEngineConfig,
    refs: list[str] | None = None,
    seed: int = 42,
) -> dict:
    """Run local Magic Prompt expansion for Ideogram 4.6 Dev so the UI can preview & edit it."""
    import json as _json
    import tempfile as _tempfile

    missing = ideogram46_missing(config)
    if missing:
        raise RuntimeError(
            "Ideogram 4.6 Dev is not downloaded yet (" + "; ".join(missing)
            + "). Download it first before running Magic Prompt."
        )
    valid_refs = [str(r) for r in (refs or []) if r and Path(str(r)).is_file()]
    max_refs = max(0, int(getattr(config, "ideogram46_max_refs", 4)))
    used_refs = valid_refs[:max_refs]
    if used_refs and not getattr(config, "ideogram46_magic_refs_ok", True):
        used_refs = []   # below ideogram.magic_refs (16 GB) the picture reader does not fit (IDEOGRAM46_MAGIC_REFS_MIN_RAM_GB); expand from text
    tier = str(config.ideogram46_tier or "standard").lower()
    if tier not in ("standard", "high", "ultra"):
        tier = "standard"
    env = _ideogram46_env(config)

    # Use warm worker when already alive to avoid an extra cold Python start.
    try:
        import ideogram46_service
        if config.ideogram46_warm_service and ideogram46_service.WORKER.alive():
            cmd = _ideogram46_serve_cmd(config)
            req = {
                "cmd": "magic_prompt",
                "prompt": prompt,
                "tier": tier,
                "aspect": str(aspect or ("match" if used_refs else "1:1")),
                "refs": used_refs,
                "seed": int(seed),
            }
            return ideogram46_service.WORKER.request(
                cmd, req, env, timeout=float(os.environ.get("PHOSPHENE_IDEOGRAM46_MAGIC_TIMEOUT_S", "240")),
                register=_register_active_proc, unregister=_unregister_active_proc,
            )
    except Exception:
        pass

    prompt_tmp = None
    try:
        with _tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", suffix=".txt", prefix="ideo46_mp_", delete=False) as pf:
            pf.write(prompt or "")
            prompt_tmp = Path(pf.name)
        cmd = [
            config.ideogram46_python_path, "-m", "scripts.ideogram46.run",
            "--model", str(config.ideogram46_model_dir),
            "--prompt-file", str(prompt_tmp),
            "--tier", tier,
            "--aspect", str(aspect or ("match" if used_refs else "1:1")),
            "--seed", str(int(seed)),
            "--magic-prompt-only",
        ]
        for r in used_refs:
            cmd += ["--input-image", r]
        if config.ideogram46_memory_gb > 0:
            cmd += ["--memory-gb", f"{float(config.ideogram46_memory_gb):.1f}"]
        proc = subprocess.Popen(
            cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
            errors="replace", env=env, start_new_session=True,
        )
        _register_active_proc(proc)
        payload = None
        last_err = ""
        try:
            if proc.stdout is not None:
                for line in proc.stdout:
                    ln = line.rstrip()
                    if ln.startswith("IDEO46_MAGIC "):
                        payload = _json.loads(ln[len("IDEO46_MAGIC "):])
                    elif "[ideogram46] error " in ln:
                        last_err = ln.split("[ideogram46] error ", 1)[1].strip()
            rc = proc.wait(timeout=float(os.environ.get("PHOSPHENE_IDEOGRAM46_MAGIC_TIMEOUT_S", "240")))
        finally:
            _unregister_active_proc(proc)
            if proc.stdout is not None:
                proc.stdout.close()
        if rc != 0 or not isinstance(payload, dict):
            raise RuntimeError(_ideogram46_plain_error(last_err, rc))
        return payload
    finally:
        if prompt_tmp is not None:
            try:
                prompt_tmp.unlink(missing_ok=True)
            except OSError:
                pass


def _generate_ideogram46(
    prompt: str,
    n: int,
    aspect: str,
    output_dir: Path,
    base_seed: int | None,
    config: ImageEngineConfig,
    *,
    refs: list[str] | None = None,
    on_log=None,
) -> list[dict]:
    import json as _json
    import tempfile as _tempfile

    missing = ideogram46_missing(config)
    if missing:
        raise RuntimeError(
            "Ideogram 4.6 Dev is not installed on this Mac (" + "; ".join(missing)
            + "). Click Download next to Version, then try again."
        )
    valid_refs = [str(r) for r in (refs or []) if r and Path(str(r)).is_file()]
    if refs and len(valid_refs) < len(refs):
        missing_refs = [str(r) for r in refs if r and not Path(str(r)).is_file()]
        if missing_refs:
            raise RuntimeError(
                f"Reference picture could not be found: {Path(missing_refs[0]).name}. "
                "Drop the picture in again and retry."
            )
    max_refs = max(0, int(getattr(config, "ideogram46_max_refs", 4)))
    used_refs = valid_refs[:max_refs]
    refs_ignored = len(valid_refs) > len(used_refs)
    if refs_ignored and on_log:
        on_log(f"[ideogram46] using the first {max_refs} reference picture(s); extra slots ignored.")

    tier = str(config.ideogram46_tier or "standard").lower()
    if tier not in ("standard", "high", "ultra"):
        tier = "standard"
    output_dir.mkdir(parents=True, exist_ok=True)
    ts = int(time.time())
    env = _ideogram46_env(config)
    root = Path(config.ideogram46_root_dir) if config.ideogram46_root_dir else Path(__file__).resolve().parent

    # If the user already previewed & edited Magic Prompt text in the UI, use it directly
    # without re-running Magic Prompt (and still record it in the sidecar).
    edited_mp = (getattr(config, "ideogram46_magic_prompt_text", "") or "").strip()
    effective_input_prompt = edited_mp if edited_mp else (prompt or "")
    run_magic_prompt = bool(config.ideogram46_magic_prompt) and not bool(edited_mp)
    if run_magic_prompt and used_refs and not getattr(config, "ideogram46_magic_refs_ok", True):
        run_magic_prompt = False
        if on_log:
            on_log(f"[ideogram46] Magic Prompt with pictures needs a {ram_limit('ideogram.magic_refs'):g} GB Mac; running without it on this Mac.")

    seeds = [
        (base_seed + i) if base_seed is not None else random.randint(0, 2**31 - 1)
        for i in range(n)
    ]
    pngs = [output_dir / f"cand_{i:02d}_ideogram46_{ts}.png" for i in range(n)]
    metrics = output_dir / f"batch_ideogram46_{ts}.json"
    _env_to = (os.environ.get("PHOSPHENE_IDEOGRAM46_TIMEOUT_S") or "").strip()
    if _env_to:
        deadline = float(_env_to)
    else:
        deadline = ideogram46_timeout_seconds(
            tier,
            aspect=str(aspect or ("match" if used_refs else "1:1")),
            n=len(seeds),
            refs_count=len(used_refs),
            steps=int(config.ideogram46_steps or 12),
            ram_gb=(float(config.ideogram46_ram_gb) if getattr(config, "ideogram46_ram_gb", 0) > 0 else None),
            magic_prompt=run_magic_prompt,
            ref_sizes=ideogram46_ref_sizes(used_refs),
            speed_factor=float(getattr(config, "ideogram46_speed_factor", 1.0) or 1.0),
        )
    stall_s = ideogram46_stall_seconds(deadline)

    def _emit_line(line: str) -> None:
        if "low_memory=" in line:
            for tok in line.split():
                t_clean = tok.strip("(),")
                if t_clean.startswith("low_memory="):
                    config.ideogram46_memory_setting = t_clean.split("=", 1)[1][:24]
        if line and on_log:
            on_log(line if line.startswith("[ideogram46]") else f"[ideogram46] {line}")

    def _build_results(info: dict) -> list[dict]:
        _record_measured_peak(config, info)
        mp_text = str(info.get("magic_prompt_text") or "") or (edited_mp if edited_mp else "")
        mp_used = bool(info.get("magic_prompt_used")) or bool(edited_mp)
        per_sec = float(info.get("total_seconds") or 0.0) / max(1, len(seeds))
        out_items = info.get("outputs") or []
        out_rows: list[dict] = []
        for idx, (png, seed_v) in enumerate(zip(pngs, seeds)):
            item = out_items[idx] if idx < len(out_items) and isinstance(out_items[idx], dict) else {}
            out_rows.append({
                "png_path": str(png),
                "seed": int(seed_v),
                "engine": "ideogram-4.6",
                "steps": int(info.get("steps") or config.ideogram46_steps or 12),
                "tier": tier,
                "references": len(used_refs),
                "refs_ignored": bool(refs_ignored),
                "width": int(item.get("width") or info.get("width") or 0),
                "height": int(item.get("height") or info.get("height") or 0),
                "seconds": round(per_sec, 3),
                "magic_prompt_requested": bool(config.ideogram46_magic_prompt or edited_mp),
                "magic_prompt_used": bool(mp_used),
                "magic_prompt_text": mp_text,
                "original_prompt": prompt,
                "snapback": bool(info.get("snapback")),
                "warm_worker": bool(info.get("warm_worker", False)),
            })
        return out_rows

    # Warm worker path (Free for everyone on Macs that fit): keeps DiT + VAE + prompt/ref
    # caches resident with automatic idle unload, and shares ONE text encoding across all N seeds.
    if config.ideogram46_warm_service and (root / "scripts" / "ideogram46" / "serve.py").is_file():
        import ideogram46_service
        import hostinfo

        cmd = _ideogram46_serve_cmd(config)
        req = {
            "cmd": "generate",
            "prompt": effective_input_prompt,
            "tier": tier,
            "aspect": str(aspect or ("match" if used_refs else "1:1")),
            "steps": int(config.ideogram46_steps or 12),
            "seeds": seeds,
            "outputs": [str(p) for p in pngs],
            "refs": used_refs,
            "magic_prompt": run_magic_prompt,
            "snapback": bool(config.ideogram46_snapback),
            "low_memory": str(config.ideogram46_low_memory or "auto"),
            "metrics": str(metrics),
        }

        def _warm_preflight(reusing: bool) -> None:
            min_avail_gb = ram_limit("ideogram.reuse") if reusing else ram_limit("ideogram.cold")
            if hostinfo.available_bytes() < int(min_avail_gb * (1024 ** 3)):
                raise ideogram46_service.ResidencyUnavailable("Not enough free memory for warm Ideogram 4.6 worker")

        if on_log:
            mode_tag = f"edit, {len(used_refs)} ref(s)" if used_refs else tier
            on_log(f"[ideogram46] {n} image(s) (warm): {mode_tag} ({aspect}), seeds {seeds}")
        try:
            # Add 10 min to the deadline on cold start: the warm worker subprocess must load
            # the full Ideogram 4.6 transformer before it can render, and that load time is not
            # included in ideogram46_timeout_seconds() (which estimates render time only).
            # On warm restarts (worker already alive) the extra budget is not needed.
            _cold_budget = 0.0 if ideogram46_service.WORKER.alive() else 600.0
            info = ideogram46_service.WORKER.request(
                cmd, req, env, timeout=deadline + _cold_budget,
                stall_seconds=stall_s,
                hard_timeout=deadline * 3.0 + _cold_budget,
                on_log=_emit_line,
                register=_register_active_proc,
                unregister=_unregister_active_proc,
                preflight=_warm_preflight,
            )
            return _build_results(info)
        except ideogram46_service.ResidencyUnavailable:
            if on_log:
                on_log("[ideogram46] releasing warm worker; rendering in staged one-shot mode")
        except BaseException as exc:
            # Propagate cancellation directly; otherwise fall through only on ResidencyUnavailable.
            if isinstance(exc, ImageJobCancelled) or "cancelled" in str(exc).lower():
                raise ImageJobCancelled(str(exc)) from exc
            raise RuntimeError(_ideogram46_plain_error(str(exc), tier=tier)) from exc
    else:
        try:
            import ideogram46_service
            ideogram46_service.evict()
        except Exception:
            pass

    # One-shot batch path: runs all N seeds in ONE subprocess sharing ONE text encoding.
    prompt_tmp = None
    last_err_line = ""
    try:
        with _tempfile.NamedTemporaryFile(
            mode="w", encoding="utf-8", suffix=".txt", prefix="ideo46_prompt_", dir=str(output_dir), delete=False
        ) as pf:
            pf.write(effective_input_prompt)
            prompt_tmp = Path(pf.name)

        cmd = [
            config.ideogram46_python_path, "-m", "scripts.ideogram46.run",
            "--model", str(config.ideogram46_model_dir),
            "--prompt-file", str(prompt_tmp),
            "--tier", tier,
            "--aspect", str(aspect or ("match" if used_refs else "1:1")),
            "--steps", str(int(config.ideogram46_steps or 12)),
            "--seeds", ",".join(str(s) for s in seeds),
            "--outs", ",".join(str(p) for p in pngs),
            "--low-memory", str(config.ideogram46_low_memory or "auto"),
            "--vae-tiling", str(config.ideogram46_vae_tiling or "auto"),
            "--metrics", str(metrics),
        ]
        cmd.append("--magic-prompt" if run_magic_prompt else "--no-magic-prompt")
        cmd.append("--snapback" if config.ideogram46_snapback else "--no-snapback")
        cmd.append("--fast-kernels" if config.ideogram46_fast_kernels else "--no-fast-kernels")
        cmd.append("--compile-blocks" if config.ideogram46_compile_blocks else "--no-compile-blocks")
        if config.ideogram46_cache_dir:
            cmd += ["--cache-dir", str(config.ideogram46_cache_dir)]
        if int(config.ideogram46_quantize_bits or 0) in (4, 8):
            cmd += ["--quantize-bits", str(int(config.ideogram46_quantize_bits))]
        for ref_path in used_refs:
            cmd += ["--input-image", ref_path]
        if config.ideogram46_memory_gb > 0:
            cmd += ["--memory-gb", f"{float(config.ideogram46_memory_gb):.1f}"]
        if config.ideogram46_wired_gb > 0:
            cmd += ["--wired-gb", f"{float(config.ideogram46_wired_gb):.1f}"]
        if on_log:
            mode_tag = f"edit, {len(used_refs)} ref(s)" if used_refs else tier
            on_log(f"[ideogram46] {n} image(s): {mode_tag} ({aspect}), seeds {seeds}")

        run_env = env
        for attempt in (0, 1):
            rc, timed_out, last_err_line, tail = _ideogram46_run_once(
                cmd, run_env, deadline, stall_s, _emit_line,
            )
            if timed_out["v"]:
                raise RuntimeError(f"Ideogram 4.6 Dev took too long and was stopped: {timed_out['why']}.")
            if rc in (-15, 143, -9, 137, -2, 130):
                raise ImageJobCancelled(f"Ideogram 4.6 Dev cancelled by /stop (rc={rc})")
            if rc == 0:
                break
            why = last_err_line or (tail if _ideogram46_abort_kind(tail) else "")
            # A GPU-watchdog stop delivered nothing yet: run THAT job once more with one Metal op per
            # command buffer (bit-identical picture), unless it already ran that way or the user set it.
            # A value the user set for either knob is kept on the retry too (release review, 19 Dec 2026).
            short = {k: v for k, v in IDEOGRAM46_GPU_STEPS["short"].items()
                     if not os.environ.get(k) and (run_env.get(k) or "") != v}
            if attempt == 0 and _ideogram46_abort_kind(tail) == "watchdog" and short:
                if on_log:
                    on_log("[ideogram46] macOS's GPU watchdog stopped the render; retrying once with shorter GPU steps")
                run_env = dict(run_env, **short)
                continue
            raise RuntimeError(_ideogram46_plain_error(why, rc, tier=tier))
        for png in pngs:
            if not png.exists():
                raise RuntimeError(f"Ideogram 4.6 Dev finished without writing {png.name}.")
        info: dict = {}
        try:
            info = _json.loads(metrics.read_text(encoding="utf-8"))
        except Exception:
            pass
        return _build_results(info)
    finally:
        if prompt_tmp is not None:
            try:
                prompt_tmp.unlink(missing_ok=True)
            except OSError:
                pass
