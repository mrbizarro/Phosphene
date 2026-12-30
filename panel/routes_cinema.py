"""The door to the 3D Cinema Stage (part of Phosphene Pro, in beta): every /cinema/... request.

The stage ships only in the signed Pro pack, its page included. This door imports the pack's `cinema_routes` and hands it the
request. A Studio without the pack has nothing to import, so every address answers that the stage is part of Phosphene Pro and
the Images tab shows what it is (webapp/js/cinema_door.js). The pack's module refuses to start without a valid Pro pass for this
Mac, and it asks again on every request.

There is no Pro decision here on purpose: what would be unlocked is not in this tree.
"""
from __future__ import annotations

import threading
import time

import pro_doors
from panel.routes import get_when, post_when

P = None  # the running mlx_ltx_panel module; assigned at wiring time

PART_OF_PRO = {"error": "3D Cinema Stage is part of Phosphene Pro.", "code": "part_of_pro"}
RETRY_SEC = 20.0      # after a refused import, ask again this often (a licence may come back; nothing loops)

_lock = threading.Lock()
_door = {"module": None, "missed_at": None}


def pack():
    """The Pro pack's stage, or None."""
    with _lock:
        if _door["module"] is not None:
            return _door["module"]
        if _door["missed_at"] is not None and time.monotonic() - _door["missed_at"] < pro_doors.retry_sec(P, RETRY_SEC):
            return None
        try:
            import cinema_routes  # the Pro pack's compiled module
        except ImportError:
            _door["missed_at"] = time.monotonic()
            return None
        _door["module"] = cinema_routes
        return cinema_routes


def capabilities() -> dict:
    """What the stage can do here, for other features. {"available": False} when it is not part of this install."""
    m = pack()
    return m.capabilities(P) if m is not None else {"available": False}


def do(what: str, args=None) -> dict:
    """One of the things capabilities() names."""
    m = pack()
    return m.do(P, what, args) if m is not None else dict(PART_OF_PRO)


def _ours(path: str) -> bool:
    return path == "/cinema" or path.startswith("/cinema/")


def _shown(path: str) -> bool:
    """While the studio is held back (pro_doors.json) its addresses are like any other the Studio does not know."""
    return _ours(path) and pro_doors.shown("cinema")


@get_when(_shown)
def get_door(h, parsed) -> None:
    m = pack()
    if parsed.path == "/cinema/state" and pro_doors.answers(P, m):
        h._json(pro_doors.closed(P, "cinema")); return
    if m is None:
        h._json(PART_OF_PRO, 402); return
    m.handle_get(P, h, parsed)


@post_when(_shown)
def post_door(h, path, qs, ctype) -> None:
    m = pack()
    if m is None:
        h._json(PART_OF_PRO, 402); return
    m.handle_post(P, h, path, qs, ctype)
