"""The door to Agent mode (Phosphene Agent, part of Phosphene Pro): every /agent-mode/... and /am/... request.

Agent mode itself ships only in the signed Pro pack: its routes are the pack's compiled module
`agent_mode_routes` (beside the Studio in the Mac app; on Pinokio in the Pro parts folder, which the Pro
parts loader puts on sys.path at start). This door imports it and hands it the request. A Studio without the pack has nothing
to import, so every route answers that Agent mode is part of Phosphene Pro, and the page shows its feature
window (webapp/js/agent_door.js). The pack's module refuses to import without a valid Pro pass for this Mac
(an ImportError, read here as "not installed"), and it checks Pro again on every request.

There is no Pro decision here on purpose: what would be unlocked is not in this tree.
"""
from __future__ import annotations

import threading
import time

import pro_doors
from panel.routes import get_when, post_when

P = None  # the running mlx_ltx_panel module; assigned at wiring time

PART_OF_PRO = {"error": "Agent mode is part of Phosphene Pro.", "code": "part_of_pro"}
NOT_HERE = {"pro": False, "locked": True, "available": False, "projects": [], "settings": {}, "agents": [], "fake": False}
RETRY_SEC = 20.0      # after a refused import, ask again this often (a licence may come back; nothing loops)

_lock = threading.Lock()
_door = {"module": None, "missed_at": None}


def pack():
    """The Pro pack's Agent mode routes, or None."""
    with _lock:
        if _door["module"] is not None:
            return _door["module"]
        if _door["missed_at"] is not None and time.monotonic() - _door["missed_at"] < pro_doors.retry_sec(P, RETRY_SEC):
            return None
        try:
            import agent_mode_routes  # the Pro pack's compiled module
        except ImportError:
            _door["missed_at"] = time.monotonic()
            return None
        _door["module"] = agent_mode_routes
        return agent_mode_routes


def _ours(path: str) -> bool:
    return path == "/agent-mode" or path.startswith("/agent-mode/") or path.startswith("/am/")


def _shown(path: str) -> bool:
    """While the studio is held back (pro_doors.json) its addresses are like any other the Studio does not know."""
    return _ours(path) and pro_doors.shown("agent")


@get_when(_shown)
def get_door(h, parsed) -> None:
    m = pack()
    if parsed.path == "/agent-mode/state" and pro_doors.answers(P, m):
        h._json({**NOT_HERE, **pro_doors.closed(P, "agent")}); return
    if m is None:
        h._json(PART_OF_PRO, 402); return
    m.handle_get(P, h, parsed)


@post_when(_shown)
def post_door(h, path, qs, ctype) -> None:
    m = pack()
    if m is None:
        h._json(PART_OF_PRO, 402); return
    m.handle_post(P, h, path, qs, ctype)
