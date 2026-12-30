"""Who may use the Mac's graphics chip and memory for a picture, and when.

Making a picture, cutting somebody out and erasing something share one chip with every video. This module holds the rules they
share. Long work that nobody waits for runs as a *guest*: it holds the chip for one piece at a time and steps aside for a button
a person pressed. What the guests are is not known here: whoever runs one names its kind (`guest_kind`) and takes the chip with
`as_guest`. Without any guest every rule is the plain one: free, or busy.
"""
from __future__ import annotations

import shutil as _shutil
import threading as _threading
import time as _time
from contextlib import contextmanager as _contextmanager
from functools import wraps as _wraps
from pathlib import Path as _Path

P = None  # the running mlx_ltx_panel module; assigned at wiring time

_LOCK = _threading.Lock()
#: The kinds of work that step aside for a pressed button, as they mark the chip.
_GUESTS: set[str] = set()
#: Buttons waiting for a guest to step aside.
_WAITERS = 0


class GuestStopped(Exception):
    """The person took the work back before it had the chip."""


def guest_kind(kind: str) -> None:
    """From now on work that marks the chip with this word is a guest on it."""
    _GUESTS.add(str(kind))


def guest_running() -> bool:
    """True while a guest holds the chip."""
    return str((P._GPU_HOLDER or {}).get("kind") or "") in _GUESTS


def guest_wait(timeout: float = 240.0, given_up=None) -> bool:
    """A button found the chip taken. If a guest has it, wait for the piece it is at and take the chip; anything else
    answers "busy" as before. `given_up()`: whoever waits has pressed Stop meanwhile."""
    global _WAITERS
    if not guest_running():
        return False
    with _LOCK:
        _WAITERS += 1
    try:
        end = _time.time() + timeout
        while _time.time() < end:
            if given_up and given_up():
                return False
            if P._GPU_LOCK.acquire(timeout=0.5):
                return True
            if not guest_running() and P._GPU_LOCK.locked():
                # A real render got in first: that one is not ours to wait for.
                if not guest_running():
                    return False
        return False
    finally:
        with _LOCK:
            _WAITERS -= 1


def somebody_waits() -> bool:
    """Has a person pressed something that waits for the guest?"""
    with _LOCK:
        return _WAITERS > 0


@_contextmanager
def as_guest(kind: str, stopped, waiting):
    """The Mac's one graphics chip, once nobody who pressed a button waits for it. `stopped()`: was the work taken back?
    `waiting(True)` when it has to stand in line, `waiting(False)` when it has the chip. GuestStopped when it was taken back."""
    guest_kind(kind)
    while True:
        if stopped():
            raise GuestStopped()
        if somebody_waits():
            waiting(True)
            _time.sleep(0.4)
            continue
        if P._GPU_LOCK.acquire(timeout=1.0):
            break
        waiting(True)
    waiting(False)
    previous = P._thread_job()
    try:
        P.gpu_gate_mark(kind)
        yield
    finally:
        P._JOB_CTX.job = previous
        P.gpu_gate_unmark()
        P._GPU_LOCK.release()


def tools_problem() -> tuple[str, str] | None:
    """Every engine since 19 Nov 2026 brings OpenCV. An older one gets it here, once, about 40 MB, the way the
    lip-sync check does it. (code, sentence) when that does not work."""
    reason = None if P.face_tools_ready() else P.face_tools_autoinstall()
    return ("picture_tools", f"This needs a small picture tool that could not be added: {reason}.") if reason else None


def needs_tools(route):
    """For a route that measures or cuts pictures."""
    @_wraps(route)
    def ready(h, path, qs, ctype):
        problem = tools_problem()
        if problem:
            h._json({"ok": False, "code": problem[0], "error": problem[1]}, 503); return
        route(h, path, qs, ctype)
    return ready


def memory_now() -> dict:
    """{level, avail_gb, disk_gb, swap_gb} right now. What cannot be read stands in nobody's way."""
    out = {"level": 1, "avail_gb": 0.0, **P.memory_snapshot(), "disk_gb": 1e9, "swap_gb": 0.0}
    try:
        out["disk_gb"] = _shutil.disk_usage(_Path.home()).free / 1024**3
        out["swap_gb"] = float(P.hostinfo.memory_usage().get("swap_used") or 0) / 1024**3
    except Exception:                                            # noqa: BLE001
        pass
    return out


def memory_free(need: float) -> bool:
    """Is this much free right now, on a Mac that is not short of memory?"""
    now = memory_now()
    return now["level"] < 2 and now["avail_gb"] >= need
