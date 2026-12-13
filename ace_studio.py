"""Studio side of ACE Music. Inference only runs in the child process."""
from __future__ import annotations

from ram_limits import ram_limit
import json
from pathlib import Path
import re
import subprocess
import sys
import threading

import hostinfo
import install_components
import model_licences
from scripts.music_ace import install as installer


def default_folder(panel):
    return (panel.MODELS_DIR / "ace_music").resolve()


def transferred(directory):
    total = 0
    for name, spec in installer.FILES.items():
        for suffix in ("", ".part"):
            path = directory / (name + suffix)
            try:
                size = path.stat().st_size
            except OSError:
                continue
            if size <= spec["bytes"]:
                total += size
                break
    return total


def status(panel):
    folder, weights = installer.pack(panel.STATE_DIR, default_folder(panel))
    runtime = installer.environment_ready()
    have = (["ace_music"] if weights else []) + (["ace_venv"] if runtime else [])
    size = install_components.totals("ace_music", have=have)
    setup = dict(_setup)
    if setup.get("active") and not setup.get("connecting"):
        setup["bytes_done"] = transferred(default_folder(panel))
    return dict(listed=installer.listed(panel.STATE_DIR), installed=weights and runtime,
                ram_reason=ram_refusal(),
                weights=weights, runtime=runtime, folder=str(folder), setup=setup,
                accepted=model_licences.is_accepted(panel.STATE_DIR, "ace_music"),
                download_bytes=size["download_bytes"], disk_bytes=size["peak_disk_bytes"],
                runtime_bytes=install_components.totals("ace_music", have=["ace_music"])["download_bytes"] if not runtime else 0,
                runtime_disk=install_components.totals("ace_music", have=["ace_music"])["peak_disk_bytes"] if not runtime else 0)


_setup = {"state": "idle", "active": False}
_mutex = threading.Lock()


def setup_active():
    with _mutex:
        return _setup["active"]


def start(panel, folder=None):
    refusal = panel.licence_refusal_for("ace_music")
    if refusal:
        return 451, refusal
    if ram_refusal():
        return 403, {"error": ram_refusal()}
    if folder is None and not installer.listed(panel.STATE_DIR):
        return 403, {"error": "Choose a folder containing the complete model."}
    cmd = [sys.executable, "scripts/music_ace/install.py"]
    if folder is not None:
        path = Path(panel.normalize_pasted_path(folder)).expanduser()
        if not path.is_absolute() or not path.is_dir():
            return 400, {"error": "Choose a model folder on this Mac."}
        cmd.extend(["--folder", str(path.resolve())])
    with _mutex:
        if _setup["active"] or ((panel.STATE.get("current") or {}).get("params") or {}).get("music_engine") == "ace_music":
            return 409, {"error": "ACE Music is busy. Wait for it to finish and try again."}
        env = panel._music_install_env()
        env.update(LTX_STATE_DIR=str(panel.STATE_DIR.resolve()), LTX_MODELS_DIR=str(panel.MODELS_DIR.resolve()))
        try:
            proc = subprocess.Popen(cmd, cwd=panel.ROOT, env=env, stdout=subprocess.PIPE,
                                    stderr=subprocess.STDOUT, text=True, errors="replace", start_new_session=True)
        except OSError:
            return 500, {"error": "Could not start setup. Run Update and try again."}
        _setup.clear()
        _setup.update(state="running", active=True, connecting=folder is not None, pid=proc.pid)
        panel._proc_guard_write("ace_install", proc.pid, proc.pid)
        threading.Thread(target=_watch, args=(panel, proc), daemon=True).start()
    return 202, {"ok": True}


def _watch(panel, proc):
    with proc:
        for line in proc.stdout:
            if line.startswith("FATAL error: "):
                _setup["error"] = line.split(": ", 1)[1].strip()
            elif line.startswith("Downloading "):
                _setup["file"] = line.split(" ", 1)[1].strip()
        code = proc.wait()
    with _mutex:
        panel._proc_guard_clear("ace_install")
        state = "stopped" if _setup["state"] == "stopping" else "failed" if code else "done"
        _setup.update(state=state, active=False, pid=None)


def stop(panel):
    with _mutex:
        if not _setup["active"]:
            return False
        _setup["state"] = "stopping"
        panel._music_install_kill(_setup["pid"])
        return True


def params(value):
    caption = value("music_style")
    lyrics = "" if value("music_instrumental").lower() in ("on", "true", "1", "yes") else value("music_lyrics")
    instrumental = not re.sub(r"\[[^\]]*\]", "", lyrics).strip()
    quality = value("music_quality", "standard")
    if not caption or len(caption) + len(lyrics) > 4096:
        raise ValueError("Add a description and keep it and the lyrics within 4,096 characters.")
    try:
        duration = float(value("music_max_seconds", "90"))
        seed = int(value("music_seed", "-1"))
        if not (0.08 <= duration <= 600 and -1 <= seed < 2**32 and quality in ("standard", "best")):
            raise ValueError
    except ValueError:
        raise ValueError("Check the length, seed and quality.") from None
    return dict(mode="music", engine="music", music_engine="ace_music", music_style=caption,
                music_lyrics=lyrics, music_quality=quality, music_max_seconds=duration,
                music_seed=seed, music_instrumental=instrumental, prompt=caption, label=caption[:80])


# Smallest Mac ACE runs on. Rig evidence (12 Dec 2026, a balloon holding the
# rest of a 64 GB Mac; rig, not a real 16 or 18 GB Mac): the process peaked at
# 6.58-6.89 GiB for Standard and 6.68-6.75 GiB for Best, at every size tried.
# Rule: peak + 4 GiB must fit the size's GPU budget (10 GiB at 16 GB, 12 GiB
# at 18 GB). Best needs 10.75 GiB, so 16 GB is refused and 18 GB is the floor.
MIN_RAM_GB = ram_limit("ace.start")
PEAK_GIB = ram_limit("ace.peak")


def ram_refusal():
    """The plain reason this Mac is below ACE's floor, or None (also when RAM is unknown)."""
    total = hostinfo.total_ram_bytes() / 2**30
    if 0 < total < MIN_RAM_GB - 0.5:
        return (f"ACE Music needs a Mac with at least {MIN_RAM_GB} GB of memory. "
                f"This Mac has {total:.0f} GB. YuE2 still makes songs here.")
    return None


def admission():
    total = hostinfo.total_ram_bytes() / 2**30
    if total <= 0:
        return dict(verdict="unknown", need_gib=None, free_gib=None)
    if ram_refusal():
        return dict(verdict="cannot", need_gib=PEAK_GIB, free_gib=None, reason=ram_refusal())
    # At or above the floor: wait while the Mac is busy instead of crashing.
    free = hostinfo.available_bytes() / 2**30
    need = PEAK_GIB + ram_limit("ace.reserve")
    busy = free < need or hostinfo.pressure_level() != 1
    return dict(verdict="busy" if busy else "ok", need_gib=need, free_gib=free)


def argv(p, folder, work):
    cmd = [str(installer.PYTHON), "-m", "ace_music_mlx.run", "--models", str(folder),
           "--out", str(work / "song.wav"), "--caption=" + p["music_style"],
           "--duration", str(p["music_max_seconds"]), "--bits", "16" if p["music_quality"] == "best" else "4"]
    if p["music_seed"] >= 0:
        cmd += ["--seed", str(p["music_seed"])]
    if p["music_lyrics"]:
        lyrics = work / "lyrics.txt"
        lyrics.write_text(p["music_lyrics"], encoding="utf-8")
        cmd += ["--lyrics-file", str(lyrics)]
    return cmd


def publish(panel, job, p, work, output):
    data = json.loads((work / "song.json").read_text())
    data.update(engine="music", music_engine="ace_music", params={**p, "music_seed": data["seed"]},
                style=p["music_style"], lyrics=p["music_lyrics"], instrumental=p["music_instrumental"],
                elapsed_sec=data["timings"]["total"], ended_naturally=data["stop_reason"] == "end_token")
    sidecar = work / "song.wav.json"
    sidecar.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    # The gallery sees the audio only after its metadata. The private staging
    # directory is on the output volume, including on external drives.
    published = []
    try:
        for source, target in [(sidecar, Path(str(output) + ".json")), (work / "song.wav", output)]:
            if target.exists():
                raise FileExistsError(target)
            source.rename(target)
            published.append(target)
        if job.get("cancel_requested"):
            raise panel.JobStopped("Music stopped")
    except BaseException:
        for target in published:
            target.unlink(missing_ok=True)
        raise
