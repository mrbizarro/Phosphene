#!/usr/bin/env python3
"""Pinned, resumable, SHA-256-verified weight fetcher for Ideogram 4.6 Dev.

Downloads directly from upstream Hugging Face at pinned revisions (never
re-hosted by Phosphene), enforces explicit acceptance of the Ideogram 4.6
licence (`model_licences.py`, key `ideogram46`), verifies byte counts and
SHA-256 hashes, writes the verbatim NOTICE file required by Section 3(iii) of
the Ideogram Non-Commercial Model Agreement, and falls back to China mirror
(`scripts/hf_source.py`) automatically when huggingface.co is unreachable.

Default source is the ungated `Ouinche/Ideogram-4.6-dev-MLX-4bit` build
(15.43 GB, rev `11dc4468b60da7dc339d8696c8ddfe59da70c441`); official gated
`ideogram-ai/Ideogram-4.6-dev-fp8` stays available as the second source.

Progress protocol (stdout, flushed):
    [ideogram46] [i/N] cached <path>
    [ideogram46] [i/N] fetching <path> (<MB> MB)
    [ideogram46] progress <done_bytes>/<total_bytes> <pct>% [<i/N>] <path>
    [ideogram46] [i/N] verified <path>
    [ideogram46] ready <dir>
"""
from __future__ import annotations

import argparse
import hashlib
import importlib
import os
import shutil
import signal
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Callable

from . import pins

CHUNK_BYTES = 4 * 1024 * 1024
_STOP_REQUESTED = False


def _say(*parts: object) -> None:
    print("[ideogram46]", *parts, flush=True)


def _ensure_ssl_certs() -> None:
    if not os.environ.get("SSL_CERT_FILE"):
        try:
            import certifi  # noqa: PLC0415
            os.environ["SSL_CERT_FILE"] = certifi.where()
        except Exception:
            pass


def _hf_token() -> str | None:
    for env_key in ("HF_TOKEN", "HUGGING_FACE_HUB_TOKEN", "HUGGINGFACE_HUB_TOKEN"):
        val = (os.environ.get(env_key) or "").strip()
        if val:
            return val
    for path in (Path.home() / ".cache" / "huggingface" / "token", Path.home() / ".huggingface" / "token"):
        try:
            if path.is_file():
                val = path.read_text(encoding="utf-8").strip()
                if val:
                    return val
        except OSError:
            pass
    return None


def _hf_urlopen(req: urllib.request.Request, timeout: float = 60.0):
    _ensure_ssl_certs()
    try:
        hs = importlib.import_module("scripts.hf_source")
    except ImportError:
        scripts_dir = str(Path(__file__).resolve().parent.parent)
        if scripts_dir not in sys.path:
            sys.path.append(scripts_dir)
        try:
            hs = importlib.import_module("hf_source")
        except ImportError:
            return urllib.request.urlopen(req, timeout=timeout)
    return hs.urlopen(req, timeout)


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        while True:
            buf = fh.read(CHUNK_BYTES)
            if not buf:
                break
            digest.update(buf)
    return digest.hexdigest()


def verify_directory(target_dir: Path, source_key: str = pins.DEFAULT_SOURCE, *, check_sha: bool = False) -> list[str]:
    """Return missing or size/sha-mismatched relative paths for ``source_key``."""
    root = Path(target_dir)
    entries = list(pins.SOURCES[source_key]["files"])
    bad: list[str] = []
    for entry in entries:
        rel = str(entry["path"])
        want_size = int(entry["bytes"])
        want_sha = str(entry.get("sha256") or "")
        p = root / rel
        try:
            st = p.stat()
        except OSError:
            bad.append(rel)
            continue
        if st.st_size != want_size:
            bad.append(rel)
            continue
        if check_sha and want_sha and _sha256_file(p) != want_sha:
            bad.append(rel)
    return bad


def partial_status(target_dir: Path, source_key: str = pins.DEFAULT_SOURCE) -> dict[str, object]:
    """Inspect completed and in-progress ``.part`` files for exact resume reporting."""
    root = Path(target_dir)
    src = pins.SOURCES[source_key]
    entries = list(src["files"])
    total_bytes = int(src["total_bytes"])
    done_bytes = 0
    complete_files = 0
    missing: list[str] = []
    for entry in entries:
        rel = str(entry["path"])
        want_size = int(entry["bytes"])
        p = root / rel
        if p.is_file():
            try:
                sz = p.stat().st_size
                if sz == want_size:
                    done_bytes += want_size
                    complete_files += 1
                    continue
            except OSError:
                pass
        missing.append(rel)
        part = p.with_name(p.name + ".part")
        if part.is_file():
            try:
                done_bytes += min(want_size, part.stat().st_size)
            except OSError:
                pass
    is_complete = len(missing) == 0
    is_partial = (not is_complete) and done_bytes > 0
    return {
        "source": source_key,
        "complete": is_complete,
        "partial": is_partial,
        "complete_files": complete_files,
        "total_files": len(entries),
        "done_bytes": done_bytes,
        "total_bytes": total_bytes,
        "partial_gb": round(done_bytes / 1e9, 2),
        "download_gb": round(total_bytes / 1e9, 2),
        "remaining_gb": round(max(0, total_bytes - done_bytes) / 1e9, 2),
        "percent": round(100.0 * done_bytes / max(1, total_bytes), 1),
        "missing": missing,
    }


def ensure_notice_file(target_dir: Path) -> Path:
    """Write the verbatim Section 3(iii) NOTICE file beside the weights."""
    notice_path = Path(target_dir) / "NOTICE"
    if not notice_path.is_file() or pins.NOTICE_TEXT not in notice_path.read_text(encoding="utf-8", errors="replace"):
        notice_path.write_text(pins.NOTICE_TEXT + "\n", encoding="utf-8")
    return notice_path


def _check_licence(state_dir: Path | None) -> None:
    if state_dir is None:
        return
    repo_root = Path(__file__).resolve().parent.parent.parent
    if str(repo_root) not in sys.path:
        sys.path.insert(0, str(repo_root))
    import model_licences  # noqa: PLC0415

    if not model_licences.is_accepted(state_dir, pins.LICENSE_KEY):
        raise PermissionError(
            "The Ideogram 4.6 Dev licence has not been accepted on this Mac yet. "
            "Open Phosphene and accept the licence once before downloading."
        )


def _download_file(
    url: str,
    dst: Path,
    want_size: int,
    want_sha: str,
    token: str | None,
    *,
    on_bytes: Callable[[int], None] | None = None,
) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    part = dst.with_name(dst.name + ".part")
    last_err: Exception | None = None
    for _attempt in range(1, 6):
        if _STOP_REQUESTED:
            raise InterruptedError("Download stopped by user; partial progress saved for resume.")
        try:
            have = part.stat().st_size if part.is_file() else 0
            if have > want_size:
                part.unlink()
                have = 0
            if have < want_size:
                headers = {"User-Agent": "Phosphene"}
                if token:
                    headers["Authorization"] = f"Bearer {token}"
                if have > 0:
                    headers["Range"] = f"bytes={have}-"
                req = urllib.request.Request(url, headers=headers)
                with _hf_urlopen(req, timeout=120.0) as resp:
                    status = getattr(resp, "status", 200)
                    resumed = have > 0 and status == 206
                    mode = "ab" if resumed else "wb"
                    cur_file_bytes = have if resumed else 0
                    if on_bytes is not None:
                        on_bytes(cur_file_bytes)
                    with part.open(mode) as out_f:
                        while True:
                            if _STOP_REQUESTED:
                                raise InterruptedError("Download stopped by user; partial progress saved for resume.")
                            chunk = resp.read(CHUNK_BYTES)
                            if not chunk:
                                break
                            out_f.write(chunk)
                            cur_file_bytes += len(chunk)
                            if on_bytes is not None:
                                on_bytes(cur_file_bytes)
            if part.stat().st_size != want_size:
                raise IOError(f"size mismatch for {dst.name}: {part.stat().st_size} != {want_size}")
            if want_sha:
                got_sha = _sha256_file(part)
                if got_sha != want_sha:
                    part.unlink()
                    raise ValueError(f"SHA-256 mismatch for {dst.name}: {got_sha} != {want_sha}")
            os.replace(part, dst)
            return
        except InterruptedError:
            raise
        except urllib.error.HTTPError as exc:
            if exc.code in (401, 403):
                raise PermissionError(
                    f"Hugging Face returned HTTP {exc.code} for {url}. "
                    "Accept the Ideogram 4.6 Dev repo gate on Hugging Face and ensure your HF token is set."
                ) from exc
            last_err = exc
        except Exception as exc:  # noqa: BLE001
            last_err = exc
    raise RuntimeError(f"failed to fetch {dst.name}: {last_err}")


def fetch_weights(
    target_dir: Path,
    source_key: str = pins.DEFAULT_SOURCE,
    *,
    state_dir: Path | None = None,
    min_free_gb: float = 0.6,
    floor_free_gb: float = 0.0,
) -> Path:
    """Download and verify all pinned files for ``source_key`` into ``target_dir``."""
    global _STOP_REQUESTED
    _STOP_REQUESTED = False
    if source_key not in pins.SOURCES:
        raise ValueError(f"Unknown Ideogram 4.6 source {source_key!r} (expected {list(pins.SOURCES)})")
    _check_licence(state_dir)

    root = Path(target_dir)
    root.mkdir(parents=True, exist_ok=True)
    src = pins.SOURCES[source_key]
    entries = list(src["files"])
    total_bytes = int(src["total_bytes"])
    token = _hf_token() if src.get("gated") else None

    # On resume, verify the SHA-256 of EVERY existing file — including files that
    # already look complete by byte size — so a same-size corrupted file is
    # caught and re-downloaded without touching valid cached files.
    total = len(entries)
    verified_cached: set[str] = set()
    completed_bytes = 0
    part_bytes = 0
    for idx, entry in enumerate(entries, start=1):
        if _STOP_REQUESTED:
            raise InterruptedError("Download stopped by user; partial progress saved for resume.")
        rel = str(entry["path"])
        want_size = int(entry["bytes"])
        want_sha = str(entry.get("sha256") or "")
        dst = root / rel
        if dst.is_file():
            try:
                sz = dst.stat().st_size
            except OSError:
                sz = -1
            if sz == want_size:
                if not want_sha or _sha256_file(dst) == want_sha:
                    verified_cached.add(rel)
                    completed_bytes += want_size
                    continue
                _say(f"[{idx}/{total}] checksum mismatch {rel} — re-downloading")
                try:
                    dst.unlink()
                except OSError:
                    pass
        part = dst.with_name(dst.name + ".part")
        if part.is_file():
            try:
                part_bytes += min(want_size, part.stat().st_size)
            except OSError:
                pass

    remaining = max(0, total_bytes - (completed_bytes + part_bytes))
    free_bytes = shutil.disk_usage(root).free
    need_bytes = remaining + int(min_free_gb * 1e9)
    if remaining > 0 and free_bytes < need_bytes:
        need_gb = max(1, int(round(need_bytes / 1e9)))
        have_gb = round(free_bytes / 1e9, 1)
        raise RuntimeError(
            f"Ideogram 4.6 Dev needs {need_gb} GB free, you have {have_gb:.1f} GB. "
            "Free up space and click Resume to continue without re-downloading completed files."
        )

    last_emit = [0.0]

    for idx, entry in enumerate(entries, start=1):
        if _STOP_REQUESTED:
            raise InterruptedError("Download stopped by user; partial progress saved for resume.")
        rel = str(entry["path"])
        want_size = int(entry["bytes"])
        want_sha = str(entry.get("sha256") or "")
        dst = root / rel
        if rel in verified_cached:
            _say(f"[{idx}/{total}] cached {rel}")
            continue

        if floor_free_gb > 0:
            cur_free_gb = shutil.disk_usage(root).free / (1024 ** 3)
            if cur_free_gb < floor_free_gb:
                raise RuntimeError(
                    f"Stopped download: free disk fell to {cur_free_gb:.1f} GiB (floor {floor_free_gb:.1f} GiB)."
                )

        _say(f"[{idx}/{total}] fetching {rel} ({want_size / 1e6:.1f} MB)")
        url = pins.file_url(source_key, rel)

        def _on_bytes(file_bytes: int, base: int = completed_bytes, i: int = idx, r: str = rel) -> None:
            now = time.monotonic()
            if now - last_emit[0] < 1.0 and file_bytes < want_size:
                return
            last_emit[0] = now
            cur_total = min(total_bytes, base + file_bytes)
            pct = 100.0 * cur_total / max(1, total_bytes)
            _say(f"progress {cur_total}/{total_bytes} {pct:.1f}% [{i}/{total}] {r}")

        _download_file(url, dst, want_size, want_sha, token, on_bytes=_on_bytes)
        completed_bytes += want_size
        pct = 100.0 * min(total_bytes, completed_bytes) / max(1, total_bytes)
        _say(f"progress {min(total_bytes, completed_bytes)}/{total_bytes} {pct:.1f}% [{idx}/{total}] {rel}")
        _say(f"[{idx}/{total}] verified {rel}")

    ensure_notice_file(root)
    _say(f"ready {root}")
    return root


def main(argv: list[str] | None = None) -> int:
    global _STOP_REQUESTED

    def _on_sig(signum, _frame):
        global _STOP_REQUESTED
        _STOP_REQUESTED = True
        _say("stopped")

    signal.signal(signal.SIGTERM, _on_sig)
    signal.signal(signal.SIGINT, _on_sig)

    ap = argparse.ArgumentParser(description="Download and verify Ideogram 4.6 Dev weights.")
    ap.add_argument("--dir", type=Path, required=True, help="Target weight directory")
    ap.add_argument("--source", default=pins.DEFAULT_SOURCE, choices=tuple(pins.SOURCES.keys()))
    ap.add_argument("--state-dir", type=Path, default=None, help="Phosphene state dir for licence gate")
    ap.add_argument("--check", action="store_true", help="Verify existing files only")
    ap.add_argument("--check-sha", action="store_true", help="Verify SHA-256 of existing files")
    ap.add_argument("--floor-free-gb", type=float, default=0.0, help="Stop if free GiB falls below this floor")
    args = ap.parse_args(argv)

    if args.check or args.check_sha:
        bad = verify_directory(args.dir, args.source, check_sha=args.check_sha)
        if bad:
            _say(f"missing/invalid ({len(bad)}): {', '.join(bad[:8])}")
            return 1
        _say(f"verified {args.dir} ({args.source})")
        return 0

    try:
        fetch_weights(args.dir, args.source, state_dir=args.state_dir, floor_free_gb=args.floor_free_gb)
        return 0
    except InterruptedError as exc:
        _say(f"stopped {exc}")
        return 130
    except Exception as exc:  # noqa: BLE001
        _say(f"error {exc}")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
