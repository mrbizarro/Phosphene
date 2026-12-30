"""Which Pro studios are out: Grade, the 3D Cinema Stage, Phosphene Agent (pro_doors.json).

They ship one after the other, from one tree. `released` shows a studio's door to everybody. `held` shows a Free person
nothing of it: no button, no Docs page, no line in the Pro window. The one word that stays is What's New's "coming next"
row, public since 5.2.23: it has no button and no link, and it goes when the studio is out. Where the Pro pack already has a held
studio (our own test copies), its people see it as usual. An unknown word or a missing line counts as held.

    shown(name)     may this Studio show the door at all?
    here(name)      has the Pro pack brought the studio itself? (asks the studio's own door in panel/)
    boot()          for the page: {name: {"shown", "here"}}
    html_attr(st)   for <html>: what the first paint needs. Is this a member, and which studios stay out of sight
    answers(P, module) does the Studio answer a door's state itself?
    closed(P, name) the answer of a studio's door while the pack is not loaded: is this a member, and what does it wait for
    clean_doc(text) a Docs page without what is held
"""
from __future__ import annotations

import html
import json
import re
import sys
from pathlib import Path

NAMES = ("grade", "cinema", "agent")
#: The studio's own server door, and what its Pro list entry and Docs page are called.
ROUTES = {"grade": "panel.routes_grade", "cinema": "panel.routes_cinema", "agent": "panel.routes_agent_mode"}
MODULES = {"grade": "grade_routes", "cinema": "cinema_routes", "agent": "agent_mode_routes"}
FEATURES = {"grade": "grade", "cinema": "cinema-stage", "agent": "agent-mode"}
DOCS = {"grade": "grade", "cinema": "cinema-stage", "agent": "agent-mode"}
FILE = Path(__file__).resolve().parent / "pro_doors.json"

_MARK = re.compile(r"^\[\[(/?)studio:([a-z]+)\]\]$")


def released(name: str) -> bool:
    try:
        return json.loads(FILE.read_text(encoding="utf-8")).get(name) == "released"
    except (OSError, ValueError, AttributeError):
        return False


def here(name: str) -> bool:
    door = sys.modules.get(ROUTES[name])
    try:
        return door is not None and door.pack() is not None
    except Exception:  # noqa: BLE001 - a pack that cannot start is not here
        return False


def shown(name: str) -> bool:
    return released(name) or here(name)


def held() -> tuple:
    return tuple(n for n in NAMES if not shown(n))


def held_features() -> frozenset:
    """The names the Pro list (pro_perks.json) and What's new use for what is held."""
    return frozenset(FEATURES[n] for n in held())


def boot() -> dict:
    return {n: {"shown": shown(n), "here": here(n)} for n in NAMES}


def html_attr(pro: dict | None = None) -> str:
    """data-pro is what the page reads for "is this a member" (settings.js keeps it current). It is here so a member never
    sees a selling word while the page starts. Display only: every gate asks the signed pass itself."""
    pro = pro or {}
    out = ' data-pro="%s"' % html.escape(str(pro.get("plan") or "pro") if pro.get("active") else "", quote=True)
    if pro.get("renewing"):
        out += ' data-pro-wait="expired"'
    names = held()
    return out + (' data-pro-held="%s"' % " ".join(names) if names else "")


def ask_again() -> None:
    """New Pro parts or a new pass: the doors look for their studio again at once."""
    for route in ROUTES.values():
        door = getattr(sys.modules.get(route), "_door", None)
        if isinstance(door, dict):
            door["missed_at"] = None


def retry_sec(P, usual: float) -> float:
    """How long a door waits before it looks for its studio again: a member's may arrive at any moment."""
    try:
        return min(usual, 2.0) if P is not None and P.pro_is_active() else usual
    except Exception:  # noqa: BLE001
        return usual


def answers(P, module) -> bool:
    """Does the Studio itself answer a door's state? Yes while the pack is not loaded, and once Pro is off: a pack that was
    loaded before says only no, and the page has to know whether to wait or to stop."""
    if module is None:
        return True
    try:
        return not P.pro_is_active()
    except Exception:  # noqa: BLE001
        return False


def closed(P, name: str) -> dict:
    """{"available": False, "member", "wait": {"state", "reason"} or None}. A pass that ran out offline is a member's too:
    the Studio renews it by itself, and nothing is sold meanwhile. States beyond pro_addon_state's own: `opening` (the parts
    are here and start now) and `expired`."""
    try:
        pro = P.pro_status()
        if pro.get("renewing"):
            return {"available": False, "member": True, "wait": {"state": "expired", "reason": None}}
        if not pro.get("active"):
            return {"available": False, "member": False, "wait": None}
        st = P.pro_door_setup_state(name)
        state = "opening" if st.get("state") == "ready" else st.get("state")
        return {"available": False, "member": True, "wait": {"state": state, "reason": st.get("reason")}}
    except Exception:  # noqa: BLE001 - the door still answers; without a clear yes nothing is unlocked and nothing is sold
        return {"available": False, "member": False, "wait": None}


def doc_held(rel: str) -> bool:
    """Is this Docs file the page of a studio that is held?"""
    return any(str(rel).endswith("docs/%s.md" % DOCS[n]) for n in held())


def clean_doc(text: str) -> str:
    """A Docs page without its [[studio:cinema]] ... [[/studio:cinema]] passages while that studio is held. The marks
    themselves (lines of their own) never reach the page."""
    out, open_, gone = [], [], set(held())
    for line in text.split("\n"):
        m = _MARK.match(line.strip())
        if m:
            if not m.group(1):
                open_.append(m.group(2))
            elif m.group(2) in open_:
                del open_[len(open_) - 1 - open_[::-1].index(m.group(2)):]
            continue
        if not gone.intersection(open_):
            out.append(line)
    return "\n".join(out)
