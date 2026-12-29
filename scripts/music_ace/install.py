"""Install the publisher's pinned files, or verify a user-owned folder in place."""
from __future__ import annotations

import argparse
import fcntl
import hashlib
import http.client
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
if __name__ == "__main__":
    sys.path.insert(0, str(ROOT))

from scripts import hf_source
import install_components
import model_licences
from music_ace.ace_music_mlx import MODEL, REVISION
from version_check import LISTING_MAX_BYTES


def listing_flag(text):
    if not isinstance(text, str) or len(text) > LISTING_MAX_BYTES or len(text.encode("utf-8")) > LISTING_MAX_BYTES:
        return None
    try:
        flag = json.loads(text)["ace_music"]["listed"]
        return flag if type(flag) is bool else None
    except (ValueError, TypeError, KeyError, RecursionError):
        return None


def local_listing():
    try:
        with (ROOT / "MODEL_LISTING.json").open("rb") as source:
            return listing_flag(source.read(LISTING_MAX_BYTES + 1).decode("utf-8")) is True
    except (OSError, ValueError):
        return False


LISTED = local_listing()
FILES = install_components.component("ace_music")["files"]
BASE = f"{hf_source.HF}/{MODEL}/resolve/{REVISION}/"
ENGINE = ROOT / "music_ace"
PYTHON = ENGINE / ".venv/bin/python"


def read(path):
    try:
        data = json.loads(path.read_text())
        return data if isinstance(data, dict) else {}
    except (ValueError, OSError, RecursionError):
        return {}


def listed(state):
    value = read(state / "model_listing.json").get("ace_music")
    return LISTED and (value if type(value) is bool else True)


def refresh_listing(state, fetch):
    try:
        flag = listing_flag(fetch("MODEL_LISTING.json"))
        if type(flag) is bool:
            state.mkdir(parents=True, exist_ok=True)
            model_licences._atomic_write(state / "model_listing.json", {"ace_music": flag})
    except (OSError, ValueError, http.client.HTTPException, RecursionError):
        pass
    return listed(state)


def refresh_public_listing(state):
    import version_check
    if any(os.environ.get(key) == "1" for key in ("PHOSPHENE_OFFLINE", "HF_HUB_OFFLINE")):
        return listed(state)
    # Pinokio can start the installer without the panel. The public text
    # fetch only needs the constants and HTTP reader in version_check.
    if version_check.P is None:
        version_check.P = version_check
    return refresh_listing(state, version_check._fetch_main_text)


def listing_loop(state):
    # The native app does not run Studio's git updater.
    while True:
        refresh_public_listing(state)
        time.sleep(30 * 60)


def environment_ready():
    try:
        pins = (ROOT / "scripts/pinokio/ace_constraints.txt").read_bytes()
        return (os.access(PYTHON, os.X_OK) and (ENGINE / ".venv/pyvenv.cfg").is_file()
                and (ENGINE / ".venv/.ace-ready").read_text() == hashlib.sha256(pins).hexdigest())
    except OSError:
        return False


def stamp(path):
    s = path.stat()
    return [s.st_size, s.st_mtime_ns, s.st_ctime_ns, s.st_dev, s.st_ino]


def verified(path, spec):
    try:
        before = stamp(path)
        if before[0] != spec["bytes"] or not path.is_file():
            return False
        with path.open("rb") as source:
            digest = hashlib.file_digest(source, "sha256").hexdigest()
        return digest == spec["sha256"] and before == stamp(path)
    except OSError:
        return False


def pack(state, default):
    saved = read(state / "ace_music.json")
    path = Path(saved["folder"]) if saved.get("external") and isinstance(saved.get("folder"), str) else default
    try:
        path = path.resolve()
        ok = (saved.get("revision") == REVISION and isinstance(saved.get("folder"), str)
              and Path(saved["folder"]).resolve() == path
              and saved.get("files") == {name: stamp(path / name) for name in FILES})
    except (OSError, RuntimeError, ValueError):
        ok = False
    return path, ok


def promote_partial(path, spec):
    part = path.with_name(path.name + ".part")
    if part.is_symlink() or path.is_symlink():
        raise ValueError("Check the model folder and try again.")
    if not verified(part, spec):
        return False
    part.replace(path)
    return True


def fetch_file(path, name, spec):
    path.parent.mkdir(parents=True, exist_ok=True)
    part = path.with_name(path.name + ".part")
    if part.is_symlink() or path.is_symlink():
        raise ValueError("Check the model folder and try again.")
    offset = part.stat().st_size if part.exists() else 0
    if offset >= spec["bytes"]:
        offset = 0
    headers = {"Range": f"bytes={offset}-"} if offset else {}
    req = urllib.request.Request(BASE + name, headers=headers)
    with hf_source.open_public(req, timeout=90) as response:
        append = response.status == 206
        if append and not response.headers.get("Content-Range", "").startswith(f"bytes {offset}-"):
            raise ValueError("The download did not resume correctly. Try again.")
        if not append and response.status != 200:
            raise ValueError("The download was interrupted. Try again.")
        with part.open("ab" if append else "wb") as out:
            while chunk := response.read(1024 * 1024):
                if out.tell() + len(chunk) > spec["bytes"]:
                    part.unlink()
                    raise ValueError(f"Could not verify {name}. Retry setup.")
                out.write(chunk)
    if part.stat().st_size < spec["bytes"]:
        raise http.client.IncompleteRead(b"", spec["bytes"] - part.stat().st_size)
    if not verified(part, spec):
        part.unlink()
        raise ValueError(f"Could not verify {name}. Retry setup.")
    part.replace(path)


def install(state, default, folder=None):
    if not model_licences.is_accepted(state, "ace_music"):
        raise ValueError("Open Audio → Compose and accept the ACE Music licence first.")
    default = default.resolve()
    old, ready = pack(state, default)
    target = folder.resolve() if folder is not None else (old if ready else default)
    external = folder is not None or target != default
    if folder is None and not listed(state):
        raise ValueError("Choose a folder containing the complete model.")
    print("Checking model files…", flush=True)
    stamps = {}
    missing = []
    for name, spec in FILES.items():
        path = target / name
        if not external and not path.resolve().is_relative_to(target.resolve()):
            raise ValueError("Check the model folder and try again.")
        if verified(path, spec):
            stamps[name] = stamp(path)
        elif external or not listed(state):
            raise ValueError(f"Missing or incorrect file: {name}. Check the model folder.")
        elif promote_partial(path, spec):
            # A completed download can be renamed in place even on a full drive.
            stamps[name] = stamp(path)
        else:
            missing.append(name)
    need = 0
    for name in missing:
        part = target / (name + ".part")
        size = FILES[name]["bytes"]
        partial = part.stat().st_size if part.is_file() else 0
        need += size - partial if partial < size else size
    runtime = install_components.totals("ace_music", have=["ace_music"])["peak_disk_bytes"] if not environment_ready() else 0
    if missing:
        target.mkdir(parents=True, exist_ok=True)
        if target.stat().st_dev == ENGINE.stat().st_dev:
            runtime += need
        elif shutil.disk_usage(target).free < need:
            raise ValueError("Free space on the model drive and retry setup.")
    if shutil.disk_usage(ENGINE).free < runtime:
        raise ValueError("Free space on the app drive and retry setup.")
    if not environment_ready():
        print("Setting up Python…", flush=True)
        subprocess.run(["bash", str(ROOT / "scripts/pinokio/ace_deps.sh"), str(ENGINE)], check=True)
    for name in missing:
        if not listed(state):
            raise ValueError("Choose a folder containing the complete model.")
        print("Downloading " + name, flush=True)
        hf_source.retry_addon(lambda: fetch_file(target / name, name, FILES[name]))
        stamps[name] = stamp(target / name)
    model_licences._atomic_write(state / "ace_music.json",
        dict(folder=str(target), external=external, revision=REVISION, files=stamps))
    print("ACE Music ready.", flush=True)


def lock(state, shared=False):
    state.mkdir(parents=True, exist_ok=True)
    handle = (state / "ace_music.lock").open("a")
    try:
        fcntl.flock(handle, (fcntl.LOCK_SH if shared else fcntl.LOCK_EX) | fcntl.LOCK_NB)
    except BlockingIOError:
        handle.close()
        raise ValueError("ACE Music is busy. Wait for it to finish and try again.") from None
    return handle


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--folder", type=Path)
    args = parser.parse_args()
    state = ROOT / os.environ.get("LTX_STATE_DIR", "state")
    default = ROOT / os.environ.get("LTX_MODELS_DIR", "mlx_models") / "ace_music"
    try:
        with lock(state):
            if args.folder is None and model_licences.is_accepted(state, "ace_music"):
                refresh_public_listing(state)
            install(state, default, args.folder)
    except subprocess.CalledProcessError:
        return 1  # The dependency script already printed the reason.
    except ValueError as exc:
        print(f"FATAL error: {exc}")
        return 1
    except (OSError, EOFError, http.client.HTTPException):
        print("FATAL error: ACE Music setup stopped. Check your connection and disk space, then retry.")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
