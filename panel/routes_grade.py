"""The door to Grade (color grading, part of Phosphene Pro): every /grade/... request and the grade_export job.

Grade itself ships only in the signed Pro pack: its screen, its color work and its routes are the pack's modules,
and `grade_routes` is the one this door imports and hands the request to. A Studio without the pack has nothing to
import, so every route answers that Grade is part of Phosphene Pro and the page shows what it does (webapp/js/grade.js).
The pack checks Pro again on every request, and answers only to this Studio's own page.

Another part of the Studio (Agent mode) asks what Grade can do with capabilities() and has it done with do(): plain
values in and out, and it never has to know how Grade is built.

There is no Pro decision here on purpose: what would be unlocked is not in this tree.
"""
from __future__ import annotations

import threading
import time

import pro_doors
from panel.routes import get_when, post_when

P = None  # the running mlx_ltx_panel module; assigned at wiring time

PART_OF_PRO = {"error": "Grade is part of Phosphene Pro.", "code": "part_of_pro"}
RETRY_SEC = 20.0      # after a refused import, ask again this often (a licence may come back; nothing loops)

_lock = threading.Lock()
_door = {"module": None, "missed_at": None}


def pack():
    """The Pro pack's Grade routes, or None."""
    with _lock:
        if _door["module"] is not None:
            return _door["module"]
        if _door["missed_at"] is not None and time.monotonic() - _door["missed_at"] < pro_doors.retry_sec(P, RETRY_SEC):
            return None
        try:
            import grade_routes  # the Pro pack's compiled module
        except ImportError:
            _door["missed_at"] = time.monotonic()
            return None
        _door["module"] = grade_routes
        return grade_routes


def run(job) -> None:
    """The queue's worker: one export."""
    m = pack()
    if m is None:
        raise RuntimeError(PART_OF_PRO["error"])
    m.run(P, job)


def capabilities() -> dict:
    """{"available": False}, or what Grade can do now: its looks, its file formats, and "can": {name: {"about", "takes"}}."""
    m = pack()
    return {"available": False} if m is None else m.capabilities(P)


def do(what: str, args: dict | None = None) -> dict:
    """One of capabilities()["can"]. Long work answers {"job": id}, a job of the queue. A no is {"error": why}."""
    m = pack()
    return {"available": False, **PART_OF_PRO} if m is None else m.do(P, what, dict(args or {}))


def _ours(path: str) -> bool:
    return path == "/grade" or path.startswith("/grade/")


def _shown(path: str) -> bool:
    """While the studio is held back (pro_doors.json) its addresses are like any other the Studio does not know."""
    return _ours(path) and pro_doors.shown("grade")


@get_when(_shown)
def get_door(h, parsed) -> None:
    m = pack()
    if parsed.path == "/grade/state" and pro_doors.answers(P, m):
        h._json(pro_doors.closed(P, "grade")); return
    if m is None:
        h._json(PART_OF_PRO, 402); return
    m.handle_get(P, h, parsed)


@post_when(_shown)
def post_door(h, path, qs, ctype) -> None:
    m = pack()
    if m is None:
        h._json(PART_OF_PRO, 402); return
    m.handle_post(P, h, path, qs, ctype)
