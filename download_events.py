"""Model download steps for anonymous analytics (`download_step`, 29 Nov 2026).

Why this exists: until now a model download reported only when it finished or
failed (`model_download`). The churn study of 28 Nov 2026 found 302 installs on
24 GB+ Macs that reached the ready screen, stayed a median of 44 minutes and
left without pressing Generate, almost certainly while a model downloaded. A
person who quits mid-download sent nothing at all, so the step that matters
most was invisible. This module gives every download lane the same five beats:

    started  ->  p25 / p50 / p75  ->  finished | failed | gave_up

`gave_up` carries `how`: `cancel` (the person pressed Stop / Pause, sent at
once) or `quit` (Phosphene closed, crashed or the Mac restarted while the
download ran, sent on the next start, because nothing can be sent reliably
while the app is quitting). The in-flight downloads are kept in one small
file in the state folder for that reason.

Closed values only: the pack is a registry key or a fixed word chosen by the
caller, sizes and times are coarse buckets, and nothing about the person, the
disk or the network is recorded. The sender is the Studio's own analytics
switch, so with analytics off nothing leaves the Mac.
"""
from __future__ import annotations

import json
import os
import threading
import time
from pathlib import Path
from typing import Callable

EVENT = "download_step"
FILE = "download_inflight.json"
MILESTONES = (25, 50, 75)
#: How often the in-flight file's "still running" clock is re-written (s). Only
#: used to size `minutes` for a download that was cut off by a quit.
TOUCH_EVERY_S = 60.0

_SIZE_EDGES = ((1, "<1"), (5, "1-5"), (20, "5-20"), (50, "20-50"))
_MIN_EDGES = ((1, "<1"), (5, "1-5"), (15, "5-15"), (30, "15-30"), (60, "30-60"), (120, "60-120"))


def size_bucket(total_bytes: float | int | None) -> str:
    gb = float(total_bytes or 0) / 1e9
    if gb <= 0:
        return "unknown"
    for edge, label in _SIZE_EDGES:
        if gb < edge:
            return label
    return "50+"


def minutes_bucket(seconds: float | int | None) -> str:
    m = max(0.0, float(seconds or 0)) / 60.0
    for edge, label in _MIN_EDGES:
        if m < edge:
            return label
    return "120+"


def percent_of(done: float | int | None, total: float | int | None) -> int | None:
    try:
        d, t = float(done or 0), float(total or 0)
    except (TypeError, ValueError):
        return None
    if t <= 0:
        return None
    return max(0, min(100, int(d * 100 // t)))


class DownloadSteps:
    """One record per download lane ("slot"). Thread-safe; never raises."""

    def __init__(self, state_dir: Callable[[], Path] | Path,
                 capture: Callable[[str, dict], None], clock: Callable[[], float] = time.time):
        self._state_dir = state_dir if callable(state_dir) else (lambda: Path(state_dir))
        self._capture = capture
        self._clock = clock
        self._lock = threading.Lock()
        self._quitting = False

    def quitting(self) -> None:
        """Phosphene is closing. From here on finish() leaves the records alone:
        the install threads stop their children at exit and would otherwise
        report a quit as the person's own cancel. sweep() reports them next start."""
        self._quitting = True

    # ---- file ---------------------------------------------------------------
    def _path(self) -> Path:
        return Path(self._state_dir()) / FILE

    def _read(self) -> dict:
        try:
            data = json.loads(self._path().read_text(encoding="utf-8"))
            return data if isinstance(data, dict) else {}
        except (OSError, ValueError):
            return {}

    def _write(self, data: dict) -> None:
        p = self._path()
        try:
            p.parent.mkdir(parents=True, exist_ok=True)
            if not data:
                p.unlink(missing_ok=True)
                return
            tmp = p.with_name(p.name + ".tmp")
            tmp.write_text(json.dumps(data, indent=1), encoding="utf-8")
            os.replace(tmp, p)
        except OSError:
            pass

    def _send(self, rec: dict, step: str, **extra) -> None:
        props = {"pack": rec.get("pack") or "other", "step": step,
                 "size": rec.get("size") or "unknown", "resumed": bool(rec.get("resumed"))}
        if rec.get("repair"):
            props["repair"] = True
        props.update(extra)
        try:
            self._capture(EVENT, props)
        except Exception:                                          # noqa: BLE001
            pass

    # ---- the five beats -----------------------------------------------------
    def start(self, slot: str, pack: str, total_bytes: float | int = 0,
              done_bytes: float | int = 0, *, repair: bool = False) -> None:
        """A download lane began (or resumed). Milestones already behind a
        resumed download are not sent again: a resume at 60% sends only p75."""
        try:
            now = self._clock()
            pct = percent_of(done_bytes, total_bytes) or 0
            rec = {"pack": str(pack or "other")[:40], "started": now, "seen": now,
                   "size": size_bucket(total_bytes), "resumed": pct > 0,
                   "reached": max([m for m in MILESTONES if m <= pct], default=0),
                   "repair": bool(repair)}
            with self._lock:
                data = self._read()
                data[slot] = rec
                self._write(data)
            self._send(rec, "started")
        except Exception:                                          # noqa: BLE001
            pass

    def progress(self, slot: str, percent: int | float | None) -> None:
        """Called as often as the caller likes; sends each milestone once."""
        if percent is None:
            return
        try:
            now = self._clock()
            sends: list[tuple[dict, str]] = []
            with self._lock:
                data = self._read()
                rec = data.get(slot)
                if not isinstance(rec, dict):
                    return
                changed = False
                for m in MILESTONES:
                    if float(percent) >= m > int(rec.get("reached") or 0):
                        rec["reached"] = m
                        sends.append((dict(rec), f"p{m}"))
                        changed = True
                if changed or now - float(rec.get("seen") or 0) >= TOUCH_EVERY_S:
                    rec["seen"] = now
                    self._write(data)
            for r, step in sends:
                self._send(r, step, minutes=minutes_bucket(now - float(r.get("started") or now)))
        except Exception:                                          # noqa: BLE001
            pass

    def finish(self, slot: str, outcome: str) -> None:
        """outcome: ok | failed | cancelled. Anything else (e.g. "busy": another
        fetcher owns the folder) drops the record without an event."""
        if self._quitting:
            return
        try:
            with self._lock:
                data = self._read()
                rec = data.pop(slot, None)
                self._write(data)
            if not isinstance(rec, dict):
                return
            mins = minutes_bucket(self._clock() - float(rec.get("started") or self._clock()))
            reached = int(rec.get("reached") or 0)
            if outcome == "ok":
                self._send(rec, "finished", minutes=mins)
            elif outcome == "failed":
                self._send(rec, "failed", minutes=mins, reached=reached)
            elif outcome == "cancelled":
                self._send(rec, "gave_up", how="cancel", minutes=mins, reached=reached)
        except Exception:                                          # noqa: BLE001
            pass

    def sweep(self) -> int:
        """At start, before any download begins: every lane still listed was
        cut off by a quit, a crash or a restart. Sends one gave_up(quit) each.
        Returns how many."""
        try:
            with self._lock:
                data = self._read()
                self._write({})
            n = 0
            for rec in data.values():
                if not isinstance(rec, dict):
                    continue
                ran = float(rec.get("seen") or 0) - float(rec.get("started") or 0)
                self._send(rec, "gave_up", how="quit", minutes=minutes_bucket(ran),
                           reached=int(rec.get("reached") or 0))
                n += 1
            return n
        except Exception:                                          # noqa: BLE001
            return 0
