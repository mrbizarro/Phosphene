"""Go back to an earlier Studio release, and back to the latest (owner, 28 Nov 2026).

"I want version control so that you can roll back to the last version in case there are bugs in the
current version. Or even, you can pick whatever version you want and run a previous copy... at least
from the last 10 days... somebody was in mid-work, and they cannot go back to the previous version."

What this module owns (the routes are panel/routes_meta.py, the screen is webapp/js/settings.js):

  * THE LIST. Every release from the last WINDOW_DAYS days (at least MIN_COUNT releases when fewer
    shipped), each with its date and one line of What's new, read from whats_new.json in the Studio
    the person runs. That file arrived through the same channel the updater trusts (the signed Studio
    pin in the Mac app; the public git history in Pinokio), so the list is not a second source.
    A silent release (fixes only) reads "Fixes and reliability" in the screen's language.

  * THE CHECKS, before anything moves (refusal()):
      - a render running, jobs waiting, a model download, an update being finished: refused, with
        "after the queue finishes" offered for the first two (schedule());
      - Pinokio only: the Studio folder must be a clean checkout on main (local edits are never
        discarded, the same rule as Update);
      - stored data a target cannot read (data_block()): DATA_FORMATS lists every change of an
        on-disk format with the release that introduced it. A target older than that release is
        refused while that data exists. Checked across v5.0.51..v5.0.90 (28 Nov 2026): no stored
        format changed (every SCHEMA constant identical; storyboards, characters, the licence store,
        settings and the library keep their shape). Newer-only data (voices since 5.0.78, audio
        training specs) is simply not read by an older release and is still there afterwards.
        tests/test_version_rollback.py fails when a schema constant changes without a row here.

  * THE SWITCH.
      - Pinokio: the target is the release tag on public main. The tag is fetched from the same
        places Update uses (GitHub, our server, GitLab), must sit on public main (git checks every
        object by its hash), and the main branch is moved back to it with `git reset --keep`
        (refuses to touch local edits; untracked files - models, outputs, state - are never part of
        it). The update journal (update_transaction.py) records it as a normal transaction, so the
        older release's own dependency step runs when its pins differ, and the older Studio
        acknowledges its own start. Because main is now BEHIND public main, every Studio version
        (old ones too) shows its usual "Update available", and Pinokio's Update fast-forwards back to
        the latest: Back to latest works even from releases that predate this screen.
        The latest commit is kept under refs/phosphene/rollback/latest (so going back needs no
        download of what was already here); one ref, replaced on each switch, nothing older kept.
      - Mac app: the app owns the Studio folders, the signed pins and the restart. The Studio checks
        the same refusals and data, then hands the tag to the app (bridge message `versionSwitch`,
        native cap `versionSwitch`). The app pauses automatic updates while rolled back.

  * NEVER LOSE WORK: the library, renders, characters, LoRAs, models and the queue file live outside
    the code (state/, mlx_outputs/, mlx_models/) and are not touched; the settings file is copied to
    state/backups/ before every switch (the last BACKUPS_KEPT copies are kept).

  * PRO: Pinokio's Pro parts live in state/pro_parts/ and stay installed (the same signed pack keeps
    working on the older Studio). The Mac app's Pro pack is the app's call (see its own code).

  * TELEMETRY: one `version_rollback` event {from_version, to_version, direction, install, outcome}
    (docs/ANALYTICS.md). Versions only: it tells us which release made people go back.
"""
from __future__ import annotations

import json
import os
import shutil
import threading
import time
from datetime import date, datetime, timedelta
from pathlib import Path

P = None  # the running mlx_ltx_panel module; assigned at wiring time

WINDOW_DAYS = 10
MIN_COUNT = 10
BACKUPS_KEPT = 10
STATE_NAME = "version_rollback.json"
LATEST_REF = "refs/phosphene/rollback/latest"

# Every change of an on-disk format that an OLDER release cannot read, newest last:
#   (store, path under state/ that holds it, first release that writes the new format)
# A target below that release is refused while the path exists. Empty on purpose: v5.0.51 to v5.0.90
# changed no stored format (checked 28 Nov 2026, see the module note). Add a row in the same commit
# that changes a format; the test pins the schema constants so the row cannot be forgotten.
DATA_FORMATS: list[tuple[str, str, str]] = []

# Files whose change between two releases means the Python environment must be repaired (the same
# rule /version/pull uses), so the older release's own scripts/post_update.sh runs.
_DEPS_PREFIXES = ("scripts/", "ltx-2-mlx/", "install")
_DEPS_FILES = ("update.js", "pinokio.js", "patch_ltx_codec.py", "required_files.json",
               "pip-build-constraints.txt", "requirements.txt", "pyproject.toml", "setup.py")

_lock = threading.Lock()
_pending: dict = {}          # {"tag", "since"} while a switch waits for the queue
_busy = {"on": False}


def vkey(v: str) -> tuple:
    try:
        return tuple(int(x) for x in str(v).lstrip("v").split("."))
    except ValueError:
        return ()


def _install() -> str:
    return "mac-app" if P._dist.is_mac_app() else "pinokio"


def _running() -> str:
    try:
        return str(P.running_version() or "").strip()
    except Exception:                                               # noqa: BLE001
        return ""


# ---- the list -----------------------------------------------------------------------------------

def _entries() -> dict:
    try:
        doc = json.loads((P.ROOT / "whats_new.json").read_text("utf-8"))
    except (OSError, ValueError):
        return {}
    return {k: v for k, v in doc.items() if isinstance(v, dict) and vkey(k) and len(vkey(k)) == 3}


def releases(today: date | None = None, lang: str | None = None) -> list[dict]:
    """Newest first: every release of the last WINDOW_DAYS days, at least MIN_COUNT of them."""
    import whats_new
    today = today or date.today()
    floor = today - timedelta(days=WINDOW_DAYS)
    rows = []
    for v, ent in sorted(_entries().items(), key=lambda kv: vkey(kv[0]), reverse=True):
        try:
            d = datetime.strptime(str(ent.get("date") or ""), "%Y-%m-%d").date()
        except ValueError:
            d = None
        loc = whats_new.localise(ent, lang)
        line = "" if ent.get("silent") else str(loc.get("headline") or "").strip()
        rows.append({"version": v, "tag": "v" + v, "date": d.isoformat() if d else "",
                     "line": line, "silent": bool(ent.get("silent")) or not line, "_d": d})
    keep = [r for r in rows if r["_d"] and r["_d"] >= floor]
    if len(keep) < MIN_COUNT:
        keep = rows[:max(MIN_COUNT, len(keep))]
    for r in keep:
        r.pop("_d", None)
    return keep


def data_block(target: str, state_dir: Path | None = None) -> str | None:
    """The store an older target cannot read, or None."""
    state_dir = state_dir or P.STATE_DIR
    for store, rel, since in DATA_FORMATS:
        if vkey(target) < vkey(since) and (state_dir / rel).exists():
            return store
    for store, since, check in DATA_CHECKS:
        if vkey(target) < vkey(since) and check():
            return store
    return None


def read_state() -> dict | None:
    """The recorded rollback while it is still true (the running version is the one rolled back to)."""
    path = P.STATE_DIR / STATE_NAME
    try:
        doc = json.loads(path.read_text("utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(doc, dict) or doc.get("to") != _running():
        # Updated since (or the switch never landed): the record is history, not a state.
        try:
            path.unlink()
        except OSError:
            pass
        return None
    return doc


def view(lang: str | None = None, today: date | None = None) -> dict:
    """GET /version/rollback: the list, the current version, the rolled-back line and what blocks a switch."""
    cur = _running()
    rows = releases(today, lang)
    newest = rows[0]["version"] if rows else cur
    state = read_state()
    for r in rows:
        r["current"] = r["version"] == cur
        r["blocked"] = data_block(r["version"])
    why = refusal()
    with _lock:
        pending = dict(_pending) if _pending else None
    return {"ok": True, "install": _install(), "current": cur,
            "latest": (state or {}).get("latest") or newest,
            "rolled_back": state, "releases": rows, "window_days": WINDOW_DAYS,
            "refusal": why, "pending": pending, "busy": _busy["on"]}


# ---- the checks ---------------------------------------------------------------------------------

def refusal() -> dict | None:
    """{"code", ...} when a switch cannot happen right now, else None. Codes are translated in the screen."""
    try:
        pu = P.post_update_status()
    except Exception:                                               # noqa: BLE001
        pu = {}
    if pu.get("pending") or pu.get("active"):
        return {"code": "update_running"}
    with P.LOCK:
        running = P.STATE.get("current") is not None
        waiting = len(P.STATE.get("queue") or [])
    if running:
        return {"code": "render_running", "queued": waiting, "can_wait": True}
    if waiting:
        return {"code": "queue_waiting", "queued": waiting, "can_wait": True}
    with P.DOWNLOAD_LOCK:
        if P.DOWNLOAD.get("active"):
            return {"code": "download_running"}
    # 5.0.94 review: every download and engine set-up holds a switch, not only the video set: the
    # first-run queue, H3, pictures, music, voice, FLUX.2, community models and the H3 source clean-up.
    # An older release cannot resume them and would restart unfinished files from zero.
    if _other_work_running():
        return {"code": "download_running"}
    if _install() == "mac-app" and _pro_member():
        # The app keeps one Pro token tied to the newest Pro pack and refuses the switch; say so here
        # instead of promising a restart that will not come.
        return {"code": "pro_mac_app"}
    if _install() == "pinokio":
        if not P._root_is_checkout():
            return {"code": "not_checkout"}
        branch = (P._git_capture(["rev-parse", "--abbrev-ref", "HEAD"]) or "").strip()
        if branch != "main":
            return {"code": "not_main", "branch": branch}
        if P._git_capture(["status", "--porcelain", "-uno"]):
            return {"code": "local_edits"}
    return None


def _other_work_running() -> bool:
    try:
        if (P.restart_busy_status(None, [], True) or {}).get("busy"):
            return True
    except Exception:                                               # noqa: BLE001
        pass
    try:
        mc = P._routes_models.model_choices
        if mc.RUNNING.locked() or getattr(mc, "_ACTIVE_MODEL", None):
            return True
        if (getattr(mc, "_FLUX2_STATE", {}) or {}).get("active"):
            return True
    except Exception:                                               # noqa: BLE001
        pass
    try:
        import model_community                                     # community models (Models page)
        if model_community.busy(P):
            return True
    except Exception:                                               # noqa: BLE001
        pass
    try:
        with P._H3_RETIRE_LOCK:
            if P._H3_RETIRE.get("state") == "running":
                return True
        if (getattr(P, "_H3_SRC_DL", {}) or {}).get("state") == "running":
            return True
    except Exception:                                               # noqa: BLE001
        pass
    return False


def _pro_member() -> bool:
    try:
        return bool((P.pro_status() or {}).get("active"))
    except Exception:                                               # noqa: BLE001
        return False


def _h3_compact_only() -> bool:
    """Hailuo H3 lives here only as its Compact engine (the 41 GB full copy was freed or never
    downloaded). Releases before 5.0.94 count H3 as installed only beside that full copy, so going
    back would break Hailuo H3 and ask for the big download again."""
    try:
        return P.h3_paths().get("dit") is None and P._h3_q8_dit_dir() is not None
    except Exception:                                               # noqa: BLE001
        return False


# Checks that are not a file in state/: (store, release that first reads it, check).
DATA_CHECKS = [("h3_compact_only", "5.0.94", _h3_compact_only)]


# ---- never lose work ----------------------------------------------------------------------------

def backup_settings(frm: str, to: str, state_dir: Path | None = None) -> Path | None:
    state_dir = state_dir or P.STATE_DIR
    src = state_dir / "panel_settings.json"
    if not src.is_file():
        return None
    out = state_dir / "backups"
    out.mkdir(parents=True, exist_ok=True)
    dest = out / f"settings-{frm or 'unknown'}-to-{to}-{time.strftime('%Y%m%d-%H%M%S')}.json"
    # copyfile, not copy2: the copy must carry NOW as its time, or the pruning below (newest first by
    # time) could remove the backup it has just written.
    shutil.copyfile(src, dest)
    os.chmod(dest, 0o600)              # it can hold the person's own tokens
    kept = sorted(out.glob("settings-*.json"), key=lambda p: p.stat().st_mtime, reverse=True)
    for old in kept[BACKUPS_KEPT:]:
        try:
            old.unlink()
        except OSError:
            pass
    return dest


def _record(frm: str, to: str, latest: str, **extra) -> None:
    doc = {"from": frm, "to": to, "latest": latest, "at": int(time.time()), "install": _install(), **extra}
    path = P.STATE_DIR / STATE_NAME
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(doc, indent=2) + "\n", "utf-8")
    os.replace(tmp, path)


def _event(frm: str, to: str, direction: str, outcome: str) -> None:
    try:
        P._analytics_capture("version_rollback", {
            "from_version": str(frm)[:16], "to_version": str(to)[:16], "direction": direction,
            "install": _install(), "outcome": outcome})
    except Exception:                                               # noqa: BLE001
        pass


# ---- the switch ---------------------------------------------------------------------------------

class SwitchError(RuntimeError):
    def __init__(self, code: str, detail: str = ""):
        super().__init__(detail or code)
        self.code = code
        self.detail = detail


def _fetch_tag(tx, tag: str) -> str:
    """The commit of a release tag, fetched from the places Update uses when it is not here yet."""
    import update_transaction as ut
    try:
        return tx.git("rev-parse", f"refs/tags/{tag}^{{commit}}")
    except ut.UpdateError:
        pass
    env = dict(os.environ, GIT_TERMINAL_PROMPT="0")
    ref = f"+refs/tags/{tag}:refs/tags/{tag}"
    try:
        origin = tx.git("config", "--get", "remote.origin.url")
    except ut.UpdateError:
        origin = ""
    places = [m for m in (ut.GITHUB_GIT, ut.OWN_GIT_MIRROR, ut.SECOND_GIT_MIRROR) if m]
    if origin and not ut._PUBLIC_REMOTES.search(origin.strip()):
        places = ["origin"]                       # a fork or a test remote keeps its own source
    for place in places:
        try:
            tx.command(["git", *ut._FAST_FAIL, "fetch", "--no-tags", place, ref], env=env)
            return tx.git("rev-parse", f"refs/tags/{tag}^{{commit}}")
        except ut.UpdateError:
            continue
    raise SwitchError("not_found")


def _deps_differ(tx, a: str, b: str) -> bool:
    changed = tx.git("diff", "--name-only", a, b).splitlines()
    return any(n.startswith(_DEPS_PREFIXES) or n in _DEPS_FILES for n in changed)


def switch_pinokio(tag: str) -> dict:
    """Move this checkout's main back to a release and leave it ready to restart. Raises SwitchError."""
    import update_transaction as ut
    tx = ut.Transaction(P.ROOT)
    target_version = tag.lstrip("v")
    cur = _running()
    try:
        with tx.locked():
            rec = tx.read()
            if rec and rec.get("phase") not in ("succeeded", "current"):
                raise SwitchError("update_running")
            tx.clean()
            head = tx.git("rev-parse", "HEAD")
            upstream = tx.git("rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}")
            target = _fetch_tag(tx, tag)
            if target == head:
                raise SwitchError("already_there")
            try:
                tx.fetch_upstream(upstream)
            except ut.UpdateError:
                pass                                  # offline: the tag must then already be on main here
            if not (tx._is_ancestor(target, f"refs/remotes/{upstream}") or tx._is_ancestor(target, head)):
                raise SwitchError("not_released")
            deps = _deps_differ(tx, head, target)
            # The newest commit this checkout has, kept so Back to latest needs nothing re-downloaded.
            latest_sha = head
            try:
                up = tx.git("rev-parse", f"refs/remotes/{upstream}^{{commit}}")
                if tx._is_ancestor(head, up):
                    latest_sha = up
            except ut.UpdateError:
                pass
            tx.git("update-ref", LATEST_REF, latest_sha)
            backup_settings(cur, target_version)
            tx.git("reset", "--keep", target)
            tx.clean()
            import uuid
            rec = dict(schema=1, id=uuid.uuid4().hex, previous=head, previous_ref=LATEST_REF,
                       candidate=target, upstream=upstream, phase="source_ready",
                       dependencies_started=False, source="rollback", rollback=True)
            if not deps:
                rec["phase"] = "awaiting_restart"
            tx.save(rec)
    except ut.Busy:
        raise SwitchError("update_running")
    except ut.UpdateError as exc:
        raise SwitchError("git_failed", str(exc)[:300])
    latest_version = ""
    try:
        latest_version = tx.git("show", f"{LATEST_REF}:VERSION").strip()
    except ut.UpdateError:
        pass
    _record(cur, target_version, latest_version or cur, deps=deps)
    return {"deps": deps, "target": target, "latest": latest_version or cur}


def _restart_when_ready() -> None:
    """After the older release's dependency step (if any): restart into it, never over a render."""
    while True:
        pu = P.post_update_status()
        if not (pu.get("pending") or pu.get("active")):
            break
        time.sleep(1.0)
    if (P.post_update_status() or {}).get("state") == "failed":
        _busy["on"] = False
        return                                         # the update banner shows the repair button
    while True:
        with P.LOCK:
            if P.STATE.get("current") is None:
                break
        time.sleep(1.0)
    try:
        P.update_transaction.Transaction(P.ROOT).request_restart()
    except Exception:                                               # noqa: BLE001
        _busy["on"] = False
        return
    P.persist_queue()
    time.sleep(0.4)
    try:
        os.chdir(str(P.ROOT))
        os.execv(P.sys.executable, [P.sys.executable] + P.sys.argv)
    except Exception as exc:                                        # noqa: BLE001
        P.sys.stderr.write(f"restart after rollback failed: {exc}\n")
        _busy["on"] = False


def start(tag: str) -> tuple[int, dict]:
    """POST /version/rollback {tag}: check, then switch (Pinokio) or hand over to the app (Mac)."""
    tag = str(tag or "").strip()
    if not tag.startswith("v"):
        tag = "v" + tag
    version = tag[1:]
    known = {r["version"] for r in releases()}
    if len(vkey(version)) != 3 or version not in known:
        return 404, {"ok": False, "code": "not_offered"}
    cur = _running()
    if version == cur:
        return 409, {"ok": False, "code": "already_there"}
    why = refusal()
    if why:
        return 409, {"ok": False, **why}
    blocked = data_block(version)
    if blocked:
        return 409, {"ok": False, "code": "data_newer", "store": blocked}
    with _lock:
        if _busy["on"]:
            return 409, {"ok": False, "code": "switching"}
        _busy["on"] = True
        _pending.clear()
    direction = "back" if vkey(version) < vkey(cur) else "forward"
    if _install() == "mac-app":
        # The app downloads the signed pin, pauses automatic updates and restarts the Studio.
        backup_settings(cur, version)
        _record(cur, version, (read_state() or {}).get("latest") or cur, handed_to_app=True)
        _busy["on"] = False
        _event(cur, version, direction, "handed_to_app")
        return 200, {"ok": True, "handoff": "app", "tag": tag}
    try:
        res = switch_pinokio(tag)
    except SwitchError as exc:
        _busy["on"] = False
        _event(cur, version, direction, exc.code)
        return 409, {"ok": False, "code": exc.code, "detail": exc.detail}
    _event(cur, version, direction, "ok")
    if res["deps"]:
        code, payload = P.post_update_start("version_rollback")
        if code >= 400:
            _busy["on"] = False
            return code, {"ok": False, "code": "deps_failed", "detail": str(payload.get("error") or "")}
    threading.Thread(target=_restart_when_ready, name="version-rollback-restart", daemon=True).start()
    return 200, {"ok": True, "switching": True, "tag": tag, "deps": res["deps"]}


def back_to_latest_noted() -> None:
    """The person pressed Back to latest (Pinokio's Update or the app's): one event, before the move."""
    state = read_state()
    if state:
        _event(state.get("to", ""), state.get("latest", ""), "latest", "pressed")


# ---- "after the queue finishes" -----------------------------------------------------------------

def schedule(tag: str) -> tuple[int, dict]:
    tag = str(tag or "").strip()
    tag = tag if tag.startswith("v") else "v" + tag
    if tag[1:] not in {r["version"] for r in releases()}:
        return 404, {"ok": False, "code": "not_offered"}
    with _lock:
        _pending.clear()
        _pending.update(tag=tag, since=int(time.time()))
    threading.Thread(target=_wait_then_switch, args=(tag,), name="version-rollback-wait", daemon=True).start()
    return 200, {"ok": True, "pending": {"tag": tag}}


def cancel() -> dict:
    with _lock:
        _pending.clear()
    return {"ok": True}


def _wait_then_switch(tag: str) -> None:
    while True:
        time.sleep(3.0)
        with _lock:
            if _pending.get("tag") != tag:
                return                                     # cancelled or replaced
        why = refusal()
        if why and why.get("can_wait"):
            continue
        if _install() == "mac-app":
            # The page hands the tag to the app; it polls this flag.
            with _lock:
                if _pending.get("tag") == tag:
                    _pending["ready"] = True
            return
        with _lock:
            if _pending.get("tag") != tag:
                return
            _pending.clear()
        start(tag)
        return
