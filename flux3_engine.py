"""FLUX 3's isolated worker contract. No MLX or mflux imports in the studio."""
from __future__ import annotations

from ram_limits import ram_limit
import json
import hashlib
import os
from pathlib import Path
import platform
import queue
import re
import secrets
import shutil
import subprocess
import sys
import threading
import time

ROOT = Path(__file__).resolve().parent
CREDIT = "FLUX 3 Klein by Black Forest Labs"
LICENCE_URL = "https://huggingface.co/black-forest-labs/flux-3-image-klein/blob/main/LICENSE.md"
# Free space FLUX 3 leaves untouched while it GROWS the disk (worker install,
# weight downloads). Rendering with everything installed writes one small PNG,
# so it only needs output headroom: a full reserve there refused every image
# on a Mac that had installed FLUX 3 and then had under the reserve free.
RESERVE = 5 * 1024**3
OUTPUT_HEADROOM = 64 * 1024**2
INSTALL_BUDGET = 3 * 1024**3
PACKS = json.loads((ROOT / "data/flux3_models.json").read_text())
PRESETS = {
    f"flux3_{variant}_q{q}": {"variant": variant, "quantize": q,
        "steps": 50 if variant == "base" else 16,
        "guidance": 3.5 if variant == "base" else None,
        "label": f"{CREDIT} / {'Base Quality' if variant == 'base' else 'Standard'} / Q{q}"}
    for variant in ("distilled", "base") for q in (8, 6, 4)
}


def worker_root():
    return Path(os.environ.get("PHOSPHENE_FLUX3_ROOT") or ROOT / "flux3-worker").expanduser().resolve()


def worker_python():
    return worker_root() / "env/bin/python"


def requirements_digest():
    return hashlib.sha256((ROOT / "scripts/pinokio/flux3_requirements.txt").read_bytes()).hexdigest()


def worker_ready():
    try:
        return worker_python().is_file() and (worker_root() / ".ready").read_text().strip() == requirements_digest()
    except OSError:
        return False


def clean_env(base=None):
    source = os.environ if base is None else base
    stripped = {"VIRTUAL_ENV", "PYTHONPATH", "PYTHONHOME", "PYTHONSTARTUP",
                "__PYVENV_LAUNCHER__", "PYTORCH_ENABLE_MPS_FALLBACK",
                "PYTORCH_MPS_FAST_MATH", "TORCH_FORCE_NO_WEIGHTS_ONLY_LOAD"}
    env = {k: v for k, v in source.items() if k not in stripped
           and not k.startswith(("Malloc", "MFLUX_"))}
    env.update(PYTHONUNBUFFERED="1", HF_HUB_DISABLE_TELEMETRY="1",
               HF_HUB_DISABLE_PROGRESS_BARS="0", MLX_ENABLE_TF32="0")
    # H38 (fleet, 18 Nov): the macOS Metal watchdog stopped FLUX 3 ("Command
    # buffer execution failed: Impacting Interactivity", M1 Max). Smaller
    # command buffers keep each one under it, same kernels, same picture;
    # the size Qwen-Edit (image_engine.py) and the LTX helper use on M1/M2.
    env.setdefault("MLX_MAX_OPS_PER_BUFFER", "10")
    env.setdefault("MLX_MAX_MB_PER_BUFFER", "10")
    return env


def cache_root(env=None):
    env = os.environ if env is None else env
    return Path(env.get("HF_HUB_CACHE") or
                Path(env.get("HF_HOME") or Path.home() / ".cache/huggingface") / "hub").expanduser()


def pack_for(config):
    key = f"{config.flux3_variant}-q{config.mflux_quantize}"
    if key not in PACKS:
        raise ValueError("FLUX 3 needs Standard or Base Quality and Q8, Q6 or Q4.")
    return PACKS[key]


def snapshot_path(pack, env=None):
    return cache_root(env) / ("models--" + pack["repo"].replace("/", "--")) / "snapshots" / pack["revision"]


def cached_bytes(pack, env=None):
    snap = snapshot_path(pack, env)
    total = 0
    for item in pack["files"]:
        try:
            if (snap / item["path"]).stat().st_size == item["size"]:
                total += item["size"]
        except OSError:
            pass
    return total


def downloaded_bytes(pack, env=None):
    """Completed files plus resumable Hub blobs; never count a partial as ready."""
    snap = snapshot_path(pack, env)
    blobs = snap.parent.parent / "blobs"
    total = cached_bytes(pack, env)
    for item in pack["files"]:
        try:
            if (snap / item["path"]).stat().st_size == item["size"]:
                continue
        except OSError:
            pass
        digest = item.get("sha256")
        if digest:
            total += min(item["size"], partial_blob_bytes(blobs, digest))
    return total


def partial_blob_bytes(blobs, digest):
    """Largest in-flight blob for this file. huggingface_hub 1.x writes
    `<etag>.<uuid8>.incomplete` (older hubs `<etag>.incomplete`); counting
    only the old name showed 0.00 GB for the whole download."""
    best = 0
    try:
        for part in Path(blobs).glob(digest + "*.incomplete"):
            try:
                best = max(best, part.stat().st_size)
            except OSError:
                pass
    except OSError:
        pass
    return best


def require_space(path, extra=0, reserve=RESERVE):
    path = Path(path)
    while not path.exists():
        path = path.parent
    free = shutil.disk_usage(path).free
    if free < reserve + extra:
        why = (f", keeping {reserve / 1024**3:.0f} GB free for your Mac" if reserve >= 1024**3 else "")
        raise RuntimeError(f"FLUX 3 needs {(reserve + extra) / 1024**3:.1f} GB free here "
                           f"({free / 1024**3:.1f} GB available){why}. "
                           "Free space or choose another model location, then retry.")


def quant_floor(quantize):
    """Smallest Mac for a FLUX 3 version. Q8 runs from 18 GB while the image cache rule is
    active (ramc-fit-cbc3efb3cad5), from 24 GB when it is switched off (ramc-fit-157d95327d1f)."""
    if quantize == 4:
        return ram_limit("flux3.q4")
    if quantize == 8:
        try:
            import image_cache_policy
            kept = image_cache_policy.kept()
        except Exception:  # noqa: BLE001
            kept = False
        return ram_limit("flux3.q8_cache_kept" if kept else "flux3.q8")
    return ram_limit("flux3.q6")


def fit_size(width, height, total_gb):
    """The picture size FLUX 3 makes on this Mac. Below flux3.large a request over 768x768 pixels
    keeps its shape and shrinks to the 768x768 pixel budget the 16 and 18 GB RAM-rig receipts
    measured (ramc-fit-5a5c4abbc8df, ramc-fit-cbc3efb3cad5), in multiples of 16: 1280x720 makes
    1024x576, 1024x1024 makes 768x768. QA 13 Dec 2026: the page used to block Generate on every
    preset but the three "small" ones (768x432 at most), smaller than what the receipts allow."""
    width, height = int(width), int(height)
    if total_gb is None or float(total_gb) >= ram_limit("flux3.large") or width * height <= 768 ** 2:
        return width, height
    scale = (768 ** 2 / (width * height)) ** 0.5
    return max(16, int(width * scale) // 16 * 16), max(16, int(height * scale) // 16 * 16)


def ram_need(config, width=None, height=None, refs=0, total_gb=None):
    """Working memory (GiB) the admission check compares against the Mac, from the 13 Dec 2026
    RAM-rig receipts. Q8 at 768x768 or smaller: 7.6 with the image cache rule (ramc-fit-cbc3efb3cad5),
    9.0 without it (ramc-fit-157d95327d1f, ramc-fit-e33283620519); above 768: 11.5 (ramc-fit-40b48f1f789f);
    each reference beyond the first (beyond the second without the rule, above 768 beyond the first)
    adds flux3.ref_extra. Q4 is the Q8 value minus 2.0 GiB (Q4 weights are half of Q8's) and never
    above it. A call with no size takes the 768 value below flux3.large (a Mac that cannot run 1024)."""
    pack_for(config)
    return need_for(config.mflux_quantize, total_gb, width, height, refs)


def need_for(q, total_gb=None, width=None, height=None, refs=0):
    if q == 6:
        return ram_limit("flux3.q6_peak")
    total = float(total_gb) if total_gb else _host_gb()
    large = (width * height > 768 ** 2) if width and height else (total >= ram_limit("flux3.large"))
    refs = max(0, int(refs or 0))
    if large:
        base, free_refs = ram_limit("flux3.q8_peak_large"), 1
    else:
        try:
            import image_cache_policy
            rule = image_cache_policy.active(total)
        except Exception:  # noqa: BLE001
            rule = False
        base, free_refs = (ram_limit("flux3.q8_peak"), 1) if rule else (ram_limit("flux3.q8_peak_nocache"), 2)
    q8 = base + ram_limit("flux3.ref_extra") * max(0, refs - free_refs)
    return round(q8 if q == 8 else q8 - (ram_limit("flux3.q8_peak") - ram_limit("flux3.q4_peak")), 2)


def _host_gb():
    try:
        import mlx_ltx_panel as _p
        return float(_p.SYSTEM_RAM_GB or 0)
    except Exception:  # noqa: BLE001
        return 0.0


class ReferenceLimitError(ValueError):
    """The selected Mac cannot fit this many reference pictures."""


def validate(config, width, height, refs, total_gb=None):
    pack_for(config)
    if total_gb is None:
        if platform.system() != "Darwin" or platform.machine() != "arm64":
            raise RuntimeError("FLUX 3 requires an Apple Silicon Mac.")
        total_gb = int(subprocess.check_output(["/usr/sbin/sysctl", "-n", "hw.memsize"])) / 1024**3
    floor = quant_floor(config.mflux_quantize)
    if total_gb < floor:
        raise ValueError(f"FLUX 3 Q{config.mflux_quantize} needs a {floor:g} GB Mac. "
                         f"Q4 is available on {ram_limit('flux3.q4'):g} GB Macs"
                         + (f"; Q8 from {ram_limit('flux3.q8'):g} GB." if config.mflux_quantize != 8 and ram_limit('flux3.q8') < floor else "."))
    if width % 16 or height % 16 or width * height > 1024**2:
        raise ValueError("FLUX 3 supports up to 1024 x 1024 pixels, in multiples of 16.")
    if len(refs) > 10:
        raise ValueError("FLUX 3 supports up to ten reference images.")
    if total_gb < ram_limit("flux3.large") and width * height > 768**2:
        raise ValueError(f"Below {ram_limit('flux3.large'):g} GB, FLUX 3 images are at most 768 x 768.")
    if total_gb < ram_limit("flux3.multi_ref") and len(refs) > 1:
        raise ReferenceLimitError(f"Below {ram_limit('flux3.multi_ref'):g} GB, FLUX 3 takes at most one reference picture.")


def status(engine, total_gb):
    recipe = PRESETS[engine]
    pack = PACKS[f"{recipe['variant']}-q{recipe['quantize']}"]
    complete = cached_bytes(pack)
    done = downloaded_bytes(pack)
    floor = quant_floor(recipe["quantize"])
    return dict(engine=engine, repo_id=pack["repo"], cached=complete == pack["bytes"],
                partial=done > 0 and complete < pack["bytes"], partial_gb=done / 1e9,
                family_installed=True, worker_installed=worker_ready(),
                lazy_install=True, download_gb=pack["bytes"] / 1e9,
                ram_need_gb=need_for(recipe["quantize"], total_gb),
                mac_gb_needed=floor, fits_mac=total_gb >= floor,
                sec_per_image=0, cold_start_sec=0, samples_source="unmeasured",
                gated=False, license_url=LICENCE_URL)


def _redact(line):
    return re.sub(r"hf_[A-Za-z0-9]+", "[redacted]", line)


_PROGRESS = re.compile(r"^(\[download\]|FLUX 3 download:|FLUX 3: (verifying|rendering seed|checking)\b)|%\||[0-9.]+s/it|it/s\]")


def _failure_reason(tail, rc):
    """The worker's own reason, not its last progress line (hotfix H7).

    The message used to join the last 15 log lines oldest first, so users and
    the fleet saw "model weights: 9.92 GB of 9.92 GB" or "verifying vae/..."
    and the worker's real error was cut off at the bottom."""
    lines = [l.strip() for l in tail if l.strip()]
    for line in reversed(lines):
        if not _PROGRESS.search(line):
            return line[len("FLUX 3: "):] if line.startswith("FLUX 3: ") else line
    return (f"the image worker stopped (exit code {rc}) without saying why. "
            "Retry; if it stops again, restart Phosphene and free some memory.")


def _failure_message(tail, context):
    """Keep the last diagnostic in the fleet's first 80 characters."""
    lines = [_redact(str(line)).strip() for line in tail if str(line).strip()]
    # Some CLIs print memory statistics in finally after swallowing an error.
    # Keep that error ahead of trailing statistics/progress, if it is present.
    diagnostics = [line for line in lines if re.search(
        r"error|failed|out of memory|stopping image|battery below|no space|cannot|unable",
        line, re.IGNORECASE)]
    reason = (diagnostics or lines or ["The renderer stopped without finishing an image."])[-1]
    reason = reason.removeprefix("FLUX 3: ")
    return "FLUX 3: " + reason + " " + context + (
        " Last lines:\n" + "\n".join(lines[-6:]) if lines else "")


def _run(cmd, env, on_log, request=None, timeout=7200, guard=(), tail_out=None):
    """Stream progress and share the studio's cancellation registry, including install."""
    import image_engine
    events = queue.Queue()
    proc = subprocess.Popen(cmd, cwd=ROOT, env=env, stdin=subprocess.PIPE,
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                            text=True, errors="replace", start_new_session=True)
    try:
        image_engine._register_active_proc(proc)
    except BaseException:
        proc.stdin.close()
        proc.stdout.close()
        raise
    tail, receipts = [], []
    def read():
        try:
            for line in proc.stdout:
                events.put(line.rstrip())
        finally:
            events.put(None)
    threading.Thread(target=read, daemon=True).start()
    started = time.monotonic()
    try:
        if request is not None:
            proc.stdin.write(json.dumps(request) + "\n")
        proc.stdin.close()
        while True:
            check = image_engine._CANCEL_CHECK
            if check and check():
                raise image_engine.ImageJobCancelled("FLUX 3 stopped.")
            if time.monotonic() - started > timeout:
                raise RuntimeError("FLUX 3 timed out. Retry with a smaller image or fewer references.")
            for path, reserve in guard:
                require_space(path, reserve=reserve)
            try:
                line = events.get(timeout=0.25)
            except queue.Empty:
                continue
            if line is None:
                break
            # Anywhere in the line, not only at its start: a progress bar
            # left on the same line (stderr shares this pipe) must not hide a
            # finished image's receipt (fleet #206).
            mark = line.find("FLUX3_RESULT ")
            if mark >= 0:
                try:
                    receipts.append(json.loads(line[mark + len("FLUX3_RESULT "):]))
                except ValueError:
                    tail = (tail + [_redact(line[:200])])[-15:]
            else:
                line = _redact(line)
                tail = (tail + [line])[-15:]
                if on_log:
                    on_log(line)
        rc = proc.wait(timeout=10)
        if tail_out is not None:
            tail_out[:] = tail
        if rc in (-15, -9):
            raise image_engine.ImageJobCancelled("FLUX 3 stopped.")
        # A failed batch can still have verified images: recover its receipts
        # below and publish those instead of losing the entire batch.
        if rc and request is None:
            raise RuntimeError("FLUX 3 did not finish: " + _failure_reason(tail, rc))
        return receipts
    finally:
        if proc.poll() is None:
            import signal
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            proc.wait(timeout=10)
        image_engine._unregister_active_proc(proc)
        proc.stdout.close()


def _mirror_seed(pack, env, on_log):
    """China (5.0.76): when this Mac cannot reach huggingface.co, fetch the pack from the
    China mirror into the Hugging Face cache first (every file checked against the sizes
    and SHA-256 in scripts/hf_mirror_catalog.json, taken from Hugging Face at this pack's
    pinned commit), then let the worker load it offline (HF_HUB_OFFLINE=1)."""
    try:
        import importlib
        hs = importlib.import_module("scripts.hf_source")
    except ImportError:
        return
    if not hs.mirror_base() or hs.mode() == "hf" or not hs.use_mirror():
        return
    say = (lambda m: on_log(f"[download] {m}")) if on_log else (lambda m: None)
    hub = cache_root(env)
    entry = hs.catalog_repo(pack["repo"])
    if not entry or entry.get("revision") != pack["revision"]:
        say(f"Hugging Face cannot be reached and {pack['repo']} cannot come from the China "
            f"mirror ({hs.hf_only_reason(pack['repo'])}).")
        return
    try:
        hs.seed_hub_cache(pack["repo"], hub, log=say, pinned=True)   # the worker loads this exact revision
    except Exception as exc:  # noqa: BLE001
        raise RuntimeError(f"FLUX 3 could not download from the China mirror (hf-mirror.com): "
                           f"{str(exc)[:200]}. What is downloaded is kept; retry to continue.") from exc
    env["HF_HUB_OFFLINE"] = "1"


def generate(prompt, n, width, height, output_dir, base_seed, config, refs, on_log, install_env=None):
    import hostinfo
    width, height = fit_size(width, height, hostinfo.total_ram_bytes() / 1024 ** 3 or None)
    validate(config, width, height, refs)
    env = clean_env(install_env)
    pack = pack_for(config)
    # The reserve guards GROWTH only: nothing to fetch or install, no reserve.
    missing = pack["bytes"] - downloaded_bytes(pack, env)
    if missing > 0:
        require_space(cache_root(env), missing)
    require_space(output_dir, OUTPUT_HEADROOM, reserve=0)
    _mirror_seed(pack, env, on_log)
    installing = not worker_ready()
    if installing and not worker_python().is_file():
        require_space(worker_root(), INSTALL_BUDGET)
    # The bootstrap checks exact package versions without importing MLX.
    _run([sys.executable, "-S", str(ROOT / "scripts/pinokio/flux3_env.py"), str(worker_root())], env, on_log,
         guard=[(worker_root(), RESERVE)] if installing else [])
    first_seed = base_seed if base_seed is not None else secrets.randbelow(2**31)
    request = dict(prompt=prompt, seeds=[first_seed + i for i in range(n)],
                   width=width, height=height, output_dir=str(output_dir), refs=refs,
                   variant=config.flux3_variant, quantize=config.mflux_quantize)
    tail = []
    result = _run([str(worker_python()), str(ROOT / "scripts/flux3_worker.py")], env, on_log, request,
                  timeout=1800 + 3600 * n,
                  # The worker guards its own downloads with RESERVE; here only
                  # the output volume matters, so a full disk still stops it.
                  guard=[(output_dir, OUTPUT_HEADROOM)], tail_out=tail)
    return _complete_receipts(result, request, output_dir, tail)


def _complete_receipts(result, request, output_dir, tail=()):
    """The finished images, one per requested seed, or a precise error.

    Fleet #206 (4.19.15, one M5 Max, 3 of 9): "FLUX 3 returned no complete
    image" after full-length renders with the worker exiting cleanly. The
    worker writes `<png>.flux3.json` (the same receipt) BEFORE it prints the
    FLUX3_RESULT line, so a receipt the pipe lost is recovered from disk for
    every requested seed whose verified image is there. Anything still missing
    names how many images came back and the worker's last lines, so the next
    report says why instead of "check the log"."""
    seeds = list(request.get("seeds") or [])
    got = {int(r.get("seed", -1)): r for r in result
           if isinstance(r, dict) and Path(str(r.get("png_path") or "")).is_file()}
    for seed in seeds:
        if seed in got:
            continue
        for meta in sorted(Path(output_dir).glob(f"flux3_*_{seed}.flux3.json")):
            try:
                rec = json.loads(meta.read_text())
            except (OSError, ValueError):
                continue
            if int(rec.get("seed", -1)) == seed and Path(str(rec.get("png_path") or "")).is_file():
                got[seed] = rec
                break
    if seeds and all(s in got for s in seeds):
        return [got[s] for s in seeds]
    done = sum(1 for s in seeds if s in got)
    if done:
        import image_diagnostics
        diagnostic = image_diagnostics.safe_last_line(tail)
        return [dict(got[s], partial=True, requested=len(seeds),
                     finished=done, last_line=diagnostic) for s in seeds if s in got]
    raise RuntimeError(_failure_message(
        tail, f"{done} of {len(seeds)} finished. Please retry the missing images."))
