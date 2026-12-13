"""Unified background installer and render-time wait scheduler for Pro speed-up assets.

Pure coordination primitives (disk reserve, render/preparation exclusion, stalled-rate
expiry, install priority order, closed-vocabulary telemetry states, and Models page
plain-words status) live here so they are unit-tested deterministically without a GPU,
network, or licence.
"""
from __future__ import annotations

from ram_limits import ram_limit
import contextlib
import os
import shutil
import signal
import threading
import time
from pathlib import Path
from typing import Callable

import h3_drafts
import pro_speedup

# Disk reserve: install only while free space stays above file size plus 15 GB.
DISK_RESERVE_BYTES = 15_000_000_000

# Render-time wait cap and no-progress rate expiry (seconds).
WAIT_MAX_SEC = pro_speedup.WAIT_FOR_DOWNLOAD_MAX_SEC  # 45.0
STALL_TIMEOUT_SEC = 10.0
RATE_WINDOW_SEC = 5.0
RATE_MIN_DT_SEC = 0.25

# Priority order: most-used Pro speed-ups first, one at a time.
# 1. H3 High (hp1), 2. LTX speed-up, 3. Flex Turbo High (hp3), 4. Pro drafts, then the rest.
LANE_ORDER: tuple[str, ...] = (
    "hp1",
    "ltx_speedup",
    "hp3",
    "h3_drafts",
    "h3_flex_turbo",
    "h3_tristep",
    "h3_v13",
    "crisper_detail",
)

# Closed vocabulary for anonymous fleet telemetry (`pro_install_state` per lane).
INSTALL_STATES: frozenset[str] = frozenset((
    "installed",
    "installing",
    "waiting_disk",
    "not_installed",
    "not_applicable",
    "contract_mismatch",
    "contract_unknown",
    "error",
))

# Explicit compatibility states (Finding 2: unknown/checking is its own non-ready state).
CONTRACT_STATES: frozenset[str] = frozenset((
    "unknown",
    "checking",
    "ok",
    "mismatch",
))

# Static metadata per lane (plain words only; no method names, no em/en dashes).
LANE_SPECS: dict[str, dict] = {
    "hp1": {
        "id": "hp1",
        "name": "Faster Hailuo H3 High",
        "engine": "h3",
        "min_ram_gb": ram_limit("install.hp1"),
        "size_bytes": 2_480_973_992,
        "disk_bytes": 1_240_511_704,
        "pro_only": True,
    },
    "ltx_speedup": {
        "id": "ltx_speedup",
        "name": "Faster LTX clips",
        "engine": "ltx",
        "min_ram_gb": ram_limit("install.ltx_speedup"),
        "size_bytes": 1_233_512_968,
        "disk_bytes": 1_233_512_968,
        "pro_only": True,
    },
    "hp3": {
        "id": "hp3",
        "name": "Faster Flex Turbo High",
        "engine": "h3",
        "min_ram_gb": ram_limit("install.hp3"),
        "size_bytes": 364_308_928,
        "disk_bytes": 364_308_928,
        "pro_only": True,
    },
    "h3_drafts": {
        "id": "h3_drafts",
        "name": "Hailuo H3 Fast drafts",
        "engine": "h3",
        "min_ram_gb": h3_drafts.STREAM_MAC_CLASS_GB,
        "size_bytes": 3_806_574_360,
        "disk_bytes": 3_806_574_360,
        "pro_only": False,
    },
    "h3_flex_turbo": {
        "id": "h3_flex_turbo",
        "name": "Hailuo H3 Flex Turbo",
        "engine": "h3",
        "min_ram_gb": ram_limit("install.flex_turbo"),
        "size_bytes": 310_189_392,
        "disk_bytes": 310_189_392,
        "pro_only": False,
    },
    "h3_tristep": {
        "id": "h3_tristep",
        "name": "Hailuo H3 Fast",
        "engine": "h3",
        "min_ram_gb": ram_limit("install.tristep"),
        "size_bytes": 181_697_688,
        "disk_bytes": 181_697_688,
        "pro_only": False,
    },
    "h3_v13": {
        "id": "h3_v13",
        "name": "Hailuo H3 Best",
        "engine": "h3",
        "min_ram_gb": ram_limit("install.best"),
        "size_bytes": 1_956_165_376,
        "disk_bytes": 1_956_165_376,
        "pro_only": False,
    },
    "crisper_detail": {
        "id": "crisper_detail",
        "name": "Crisper detail",
        "engine": "ltx",
        "min_ram_gb": ram_limit("install.crisper"),
        "size_bytes": 1_233_512_728,
        "disk_bytes": 1_233_512_728,
        "pro_only": True,
    },
}


class DiskSpaceError(RuntimeError):
    """Raised when free space drops below file size + 15 GB before or during transfer."""


class TransferPausedStop(RuntimeError):
    """Raised internally when a transfer is cancelled cleanly."""


def clean_install_state(value) -> str | None:
    if isinstance(value, str) and value in INSTALL_STATES:
        return value
    return None


def clean_install_state_map(raw) -> dict[str, str]:
    """Allowlist filter for anonymous `pro_install_state` telemetry map."""
    if not isinstance(raw, dict):
        return {}
    out: dict[str, str] = {}
    for lane_id in LANE_ORDER:
        st = clean_install_state(raw.get(lane_id))
        if st is not None:
            out[lane_id] = st
    return out


def volume_anchor(path: Path | str) -> Path | None:
    """Nearest existing directory on the volume holding `path`, or None if unmounted/unreadable."""
    cur = Path(path)
    while True:
        try:
            if cur.is_symlink() and not cur.exists():
                return None
            if cur.exists():
                return cur if cur.is_dir() else cur.parent
        except OSError:
            return None
        parent = cur.parent
        if parent == cur or str(parent) == "/Volumes":
            return None
        cur = parent


def free_disk_bytes(path: Path | str, *, disk_usage_fn=None) -> int | None:
    anchor = volume_anchor(path)
    if anchor is None:
        return None
    fn = disk_usage_fn or shutil.disk_usage
    try:
        usage = fn(str(anchor))
        free = getattr(usage, "free", usage)
        if isinstance(free, bool) or not isinstance(free, (int, float)):
            return None
        return max(0, int(free))
    except OSError:
        return None


def required_free_bytes(file_size_bytes: int, *, reserve_bytes: int = DISK_RESERVE_BYTES) -> int:
    return max(0, int(file_size_bytes)) + max(0, int(reserve_bytes))


def disk_space_ok(
    path: Path | str,
    file_size_bytes: int,
    *,
    reserve_bytes: int = DISK_RESERVE_BYTES,
    disk_usage_fn=None,
) -> tuple[bool, int | None, int]:
    """(ok, free_bytes, needed_bytes). Fail-closed when free space cannot be read."""
    need = required_free_bytes(file_size_bytes, reserve_bytes=reserve_bytes)
    free = free_disk_bytes(path, disk_usage_fn=disk_usage_fn)
    if free is None:
        return False, None, need
    return free >= need, free, need


def models_status_label(state: str, pct: int = 0) -> str:
    """Plain-words label for the Models page."""
    st = str(state or "")
    if st == "installed":
        return "Installed"
    if st == "installing":
        p = max(0, min(99, int(pct or 0)))
        return f"Installing {p}%"
    if st == "waiting_disk":
        return "Waiting for disk space"
    if st in ("contract_mismatch", "contract_unknown"):
        return "Getting ready"
    if st == "not_installed":
        return "Not installed"
    if st == "error":
        return "Not installed"
    return "Not applicable"


class TransferTracker:
    """Tracks transfer and packing progress with strict 10 s no-progress expiry.

    Never revives a rate from lifetime averages (`bytes_done / elapsed_since_start`).
    """

    def __init__(
        self,
        *,
        clock: Callable[[], float] = time.monotonic,
        stall_timeout_sec: float = STALL_TIMEOUT_SEC,
        rate_window_sec: float = RATE_WINDOW_SEC,
    ) -> None:
        self._clock = clock
        self._stall_timeout_sec = float(stall_timeout_sec)
        self._rate_window_sec = float(rate_window_sec)
        self._lock = threading.Lock()
        self._active = False
        self._bytes_done = 0
        self._bytes_total = 0
        self._packing = False
        self._pack_bytes = 0
        self._rate_bps = 0.0
        self._last_progress_mono: float | None = None
        self._samples: list[tuple[float, int]] = []
        self._paused = False

    def start(self, total_bytes: int) -> None:
        now = float(self._clock())
        with self._lock:
            self._active = True
            self._bytes_done = 0
            self._bytes_total = max(0, int(total_bytes))
            self._packing = False
            self._pack_bytes = 0
            self._rate_bps = 0.0
            self._last_progress_mono = now
            self._samples = []
            self._paused = False

    def finish(self, *, ok: bool = True) -> None:
        with self._lock:
            self._active = False
            self._paused = False
            if ok and self._bytes_total > 0:
                self._bytes_done = max(self._bytes_done, self._bytes_total)
            self._rate_bps = 0.0

    def set_paused(self, paused: bool) -> None:
        now = float(self._clock())
        with self._lock:
            was_paused = self._paused
            self._paused = bool(paused)
            if paused:
                self._rate_bps = 0.0
                self._samples.clear()
            elif was_paused and self._active:
                self._last_progress_mono = now
                self._samples.clear()

    def update(
        self,
        bytes_done: int,
        *,
        total_bytes: int | None = None,
        packing: bool = False,
        pack_bytes: int | None = None,
    ) -> None:
        now = float(self._clock())
        with self._lock:
            if not self._active:
                return
            if total_bytes is not None and int(total_bytes) > 0:
                self._bytes_total = int(total_bytes)
            bd = max(0, int(bytes_done))
            progressed = False
            if packing:
                if not self._packing:
                    self._packing = True
                    progressed = True
                if pack_bytes is not None:
                    pb = max(0, int(pack_bytes))
                    if pb > self._pack_bytes:
                        self._pack_bytes = pb
                        progressed = True
                if bd > self._bytes_done:
                    self._bytes_done = bd
                    progressed = True
                if progressed:
                    self._last_progress_mono = now
                # Packing does not fabricate a download byte rate.
                if self._last_progress_mono is not None and (now - self._last_progress_mono) >= self._stall_timeout_sec:
                    self._rate_bps = 0.0
                return

            self._packing = False
            if bd > self._bytes_done:
                self._bytes_done = bd
                self._last_progress_mono = now
                progressed = True
                self._samples.append((now, bd))
                cutoff = now - self._rate_window_sec
                while len(self._samples) > 2 and self._samples[0][0] < cutoff:
                    self._samples.pop(0)
                if len(self._samples) >= 2:
                    dt = self._samples[-1][0] - self._samples[0][0]
                    db = self._samples[-1][1] - self._samples[0][1]
                    if dt >= RATE_MIN_DT_SEC and db > 0:
                        self._rate_bps = db / dt
            if not progressed:
                # Never revive rate from lifetime averages; expire after stall_timeout_sec.
                if self._last_progress_mono is None or (now - self._last_progress_mono) >= self._stall_timeout_sec:
                    self._rate_bps = 0.0
                    self._samples.clear()

    def set_state_for_test(
        self,
        *,
        active: bool = True,
        bytes_done: int = 0,
        bytes_total: int = 0,
        rate_bps: float = 0.0,
        last_progress_mono: float | None = None,
        packing: bool = False,
        pack_bytes: int = 0,
    ) -> None:
        with self._lock:
            self._active = bool(active)
            self._bytes_done = int(bytes_done)
            self._bytes_total = int(bytes_total)
            self._rate_bps = float(rate_bps)
            self._last_progress_mono = (
                float(self._clock()) if last_progress_mono is None else float(last_progress_mono)
            )
            self._packing = bool(packing)
            self._pack_bytes = int(pack_bytes)
            self._paused = False

    def snapshot(self) -> dict:
        now = float(self._clock())
        with self._lock:
            if not self._active:
                pct = 100 if (self._bytes_total > 0 and self._bytes_done >= self._bytes_total) else 0
                return {
                    "active": False,
                    "downloading": False,
                    "paused": False,
                    "bytes_done": self._bytes_done,
                    "bytes_total": self._bytes_total,
                    "pct": pct,
                    "rate_bps": 0.0,
                    "eta_sec": None,
                    "stalled": False,
                    "packing": False,
                    "idle_sec": 0.0,
                    "last_progress_mono": self._last_progress_mono,
                }
            idle = (
                max(0.0, now - self._last_progress_mono)
                if self._last_progress_mono is not None
                else self._stall_timeout_sec
            )
            stalled = (not self._paused) and (idle >= self._stall_timeout_sec)
            rate = 0.0 if (stalled or self._paused) else self._rate_bps
            if self._paused or stalled:
                eta = None
            elif self._packing:
                # Actively packing within the 10 s progress window: nearly done.
                eta = 0.0
            else:
                eta = pro_speedup.download_eta_sec(self._bytes_done, self._bytes_total, rate)
            if self._bytes_total > 0:
                pct = int(min(99, max(0, (self._bytes_done * 100) // self._bytes_total)))
            else:
                pct = 0
            return {
                "active": True,
                "downloading": not self._paused,
                "paused": self._paused,
                "bytes_done": self._bytes_done,
                "bytes_total": self._bytes_total,
                "pct": pct,
                "rate_bps": rate,
                "eta_sec": eta,
                "stalled": stalled,
                "packing": self._packing,
                "idle_sec": round(idle, 3),
                "last_progress_mono": self._last_progress_mono,
            }


def _signal_proc(proc, sig: int) -> None:
    """Send SIGSTOP/SIGCONT/SIGTERM to a subprocess (or its process group when isolated)."""
    if proc is None:
        return
    try:
        if proc.poll() is not None:
            return
    except Exception:
        return
    pid = getattr(proc, "pid", None)
    if not isinstance(pid, int) or pid <= 0:
        return
    try:
        pgid = os.getpgid(pid)
        if pgid == pid and pgid != os.getpgrp():
            os.killpg(pgid, sig)
            return
    except OSError:
        pass
    try:
        os.kill(pid, sig)
    except OSError:
        pass


class RenderPrepCoordinator:
    """Shared exclusion between renders (loading/running) and Pro asset transfer/packing.

    Rule: no transfer or packing runs while a render is loading or running.
    - While a render is in its <= 45 s pre-load wait for one specific lane, ONLY that lane
      may continue transferring/packing; all other lanes are paused.
    - Before a render loads its model (including when it declines to wait), it calls
      `begin_render(render_id)`, which pauses all in-process transfers/packing at their
      chunk boundary (waiting for the current chunk to finish) and SIGSTOPs any registered
      installer subprocess.
    - When the render finishes, `end_render(render_id)` sends SIGCONT to paused subprocesses
      and wakes paused chunk/packing loops and the background install queue.
    """

    def __init__(self) -> None:
        self._cond = threading.Condition(threading.Lock())
        self._active_renders: set[str] = set()
        self._wait_render_id: str | None = None
        self._allowed_lane: str | None = None
        self._active_steps: dict[str, int] = {}
        self._subprocs: dict[str, object] = {}
        self._paused_subprocs: set[str] = set()
        self._pause_hooks: list[Callable[[bool], None]] = []

    def add_pause_hook(self, fn: Callable[[bool], None]) -> None:
        with self._cond:
            self._pause_hooks.append(fn)

    def is_render_busy(self) -> bool:
        with self._cond:
            return bool(self._active_renders)

    def can_run_lane(self, lane_id: str) -> bool:
        with self._cond:
            return self._can_run_locked(lane_id)

    def _can_run_locked(self, lane_id: str) -> bool:
        if self._active_renders:
            return False
        if self._wait_render_id is not None:
            return self._allowed_lane == lane_id
        return True

    def _pause_disallowed_subprocs_locked(self) -> None:
        for lid, proc in list(self._subprocs.items()):
            if not self._can_run_locked(lid) and lid not in self._paused_subprocs:
                _signal_proc(proc, signal.SIGSTOP)
                self._paused_subprocs.add(lid)

    def _resume_allowed_subprocs_locked(self) -> None:
        for lid in list(self._paused_subprocs):
            if self._can_run_locked(lid):
                proc = self._subprocs.get(lid)
                if proc is not None:
                    _signal_proc(proc, signal.SIGCONT)
                self._paused_subprocs.discard(lid)

    def begin_render_wait(self, render_id: str, lane_id: str, *, sync_timeout: float = 2.0) -> None:
        """Allow ONLY `lane_id` while this render waits up to 45 s before model load."""
        deadline = time.monotonic() + max(0.0, float(sync_timeout))
        with self._cond:
            self._wait_render_id = str(render_id)
            self._allowed_lane = str(lane_id)
            self._pause_disallowed_subprocs_locked()
            self._resume_allowed_subprocs_locked()
            while any(c > 0 for lid, c in self._active_steps.items() if lid != lane_id):
                rem = deadline - time.monotonic()
                if rem <= 0:
                    break
                self._cond.wait(timeout=rem)
            self._cond.notify_all()

    def end_render_wait(self, render_id: str) -> None:
        with self._cond:
            if self._wait_render_id == str(render_id):
                self._wait_render_id = None
                self._allowed_lane = None
                self._resume_allowed_subprocs_locked()
                self._cond.notify_all()

    def begin_render(self, render_id: str, *, sync_timeout: float = 5.0) -> None:
        """Pause all Pro transfers and packing before the render loads its model."""
        rid = str(render_id)
        deadline = time.monotonic() + max(0.0, float(sync_timeout))
        hooks: list[Callable[[bool], None]] = []
        with self._cond:
            was_busy = bool(self._active_renders)
            self._active_renders.add(rid)
            if self._wait_render_id == rid:
                self._wait_render_id = None
                self._allowed_lane = None
            self._pause_disallowed_subprocs_locked()
            while sum(self._active_steps.values()) > 0:
                rem = deadline - time.monotonic()
                if rem <= 0:
                    break
                self._cond.wait(timeout=rem)
            if not was_busy:
                hooks = list(self._pause_hooks)
            self._cond.notify_all()
        for fn in hooks:
            try:
                fn(True)
            except Exception:
                pass

    def end_render(self, render_id: str) -> None:
        """Resume paused Pro transfers/packing once the render finishes."""
        rid = str(render_id)
        hooks: list[Callable[[bool], None]] = []
        with self._cond:
            self._active_renders.discard(rid)
            if self._wait_render_id == rid:
                self._wait_render_id = None
                self._allowed_lane = None
            still_busy = bool(self._active_renders)
            if not still_busy:
                self._resume_allowed_subprocs_locked()
                hooks = list(self._pause_hooks)
            self._cond.notify_all()
        for fn in hooks:
            try:
                fn(False)
            except Exception:
                pass

    @contextlib.contextmanager
    def render_scope(self, render_id: str):
        self.begin_render(render_id)
        try:
            yield
        finally:
            self.end_render(render_id)

    def wait_until_allowed(
        self,
        lane_id: str,
        *,
        stop_event: threading.Event | None = None,
        poll_sec: float = 0.25,
    ) -> bool:
        """Block until `lane_id` is allowed to transfer/pack. False if stopped."""
        with self._cond:
            while not self._can_run_locked(lane_id):
                if stop_event is not None and stop_event.is_set():
                    return False
                self._cond.wait(timeout=poll_sec)
            if stop_event is not None and stop_event.is_set():
                return False
            return True

    @contextlib.contextmanager
    def step(self, lane_id: str, *, stop_event: threading.Event | None = None):
        """Guard one chunk of transfer or packing so `begin_render` waits for its boundary."""
        with self._cond:
            while not self._can_run_locked(lane_id):
                if stop_event is not None and stop_event.is_set():
                    raise TransferPausedStop("stopped")
                self._cond.wait(timeout=0.25)
            if stop_event is not None and stop_event.is_set():
                raise TransferPausedStop("stopped")
            self._active_steps[lane_id] = self._active_steps.get(lane_id, 0) + 1
        try:
            yield
        finally:
            with self._cond:
                cur = self._active_steps.get(lane_id, 1) - 1
                if cur <= 0:
                    self._active_steps.pop(lane_id, None)
                else:
                    self._active_steps[lane_id] = cur
                self._cond.notify_all()

    def register_subproc(self, lane_id: str, proc) -> None:
        with self._cond:
            self._subprocs[lane_id] = proc
            if not self._can_run_locked(lane_id):
                _signal_proc(proc, signal.SIGSTOP)
                self._paused_subprocs.add(lane_id)

    def unregister_subproc(self, lane_id: str, proc=None) -> None:
        with self._cond:
            cur = self._subprocs.get(lane_id)
            if proc is None or cur is proc:
                self._subprocs.pop(lane_id, None)
                self._paused_subprocs.discard(lane_id)

    def terminate_subproc(self, lane_id: str) -> None:
        """Cleanly resume (if SIGSTOPped) and terminate a registered installer subprocess."""
        with self._cond:
            proc = self._subprocs.get(lane_id)
            was_paused = lane_id in self._paused_subprocs
            self._paused_subprocs.discard(lane_id)
        if proc is None:
            return
        if was_paused:
            _signal_proc(proc, signal.SIGCONT)
        _signal_proc(proc, signal.SIGTERM)

    def reset_for_test(self) -> None:
        with self._cond:
            self._active_renders.clear()
            self._wait_render_id = None
            self._allowed_lane = None
            self._active_steps.clear()
            self._subprocs.clear()
            self._paused_subprocs.clear()
            self._cond.notify_all()


class ProInstallManager:
    """Sequential background installer for all eligible Pro speed-up files.

    Installs one lane at a time in `LANE_ORDER`, pausing during renders via `coordinator`,
    enforcing `file_size + 15 GB` free space before and during transfer, and supporting
    render-time prioritization and <= 45 s waiting for every lane.
    """

    def __init__(
        self,
        *,
        coordinator: RenderPrepCoordinator | None = None,
        clock: Callable[[], float] = time.monotonic,
        disk_usage_fn=None,
        reserve_bytes: int = DISK_RESERVE_BYTES,
        wait_max_sec: float = WAIT_MAX_SEC,
        wait_poll_sec: float = 0.25,
        stall_timeout_sec: float = STALL_TIMEOUT_SEC,
    ) -> None:
        self.coordinator = coordinator or RenderPrepCoordinator()
        self._clock = clock
        self._disk_usage_fn = disk_usage_fn
        self._reserve_bytes = int(reserve_bytes)
        self._wait_max_sec = float(wait_max_sec)
        self._wait_poll_sec = float(wait_poll_sec)
        self._stall_timeout_sec = float(stall_timeout_sec)

        self._lock = threading.Lock()
        self._wake = threading.Event()
        self._stop = threading.Event()
        self._worker_thread: threading.Thread | None = None
        self._active_lane: str | None = None
        self._priority_queue: list[str] = []
        self._skipped_disk_session: set[str] = set()
        self._failed_session: dict[str, int] = {}
        self._max_session_failures = 2
        self._lane_done_events: dict[str, threading.Event] = {
            lid: threading.Event() for lid in LANE_ORDER
        }
        self._trackers: dict[str, TransferTracker] = {
            lid: TransferTracker(clock=clock, stall_timeout_sec=stall_timeout_sec)
            for lid in LANE_ORDER
        }
        self._lane_errors: dict[str, str | None] = {lid: None for lid in LANE_ORDER}

        # Pluggable host hooks wired by mlx_ltx_panel (or tests).
        self._is_eligible_host: Callable[[], bool] = lambda: False
        self._lane_check: Callable[[str], dict] | None = None
        self._lane_install: Callable[[str, TransferTracker, Callable[[], None]], dict] | None = None
        self._on_log: Callable[[str], None] = lambda msg: None
        self._on_lane_done: Callable[[str, bool], None] | None = None

        self.coordinator.add_pause_hook(self._on_render_pause_changed)

    def configure(
        self,
        *,
        is_eligible_host: Callable[[], bool],
        lane_check: Callable[[str], dict],
        lane_install: Callable[[str, TransferTracker, Callable[[], None]], dict],
        on_log: Callable[[str], None] | None = None,
        on_lane_done: Callable[[str, bool], None] | None = None,
    ) -> None:
        with self._lock:
            self._is_eligible_host = is_eligible_host
            self._lane_check = lane_check
            self._lane_install = lane_install
            if on_log is not None:
                self._on_log = on_log
            if on_lane_done is not None:
                self._on_lane_done = on_lane_done

    def _on_render_pause_changed(self, paused: bool) -> None:
        with self._lock:
            active = self._active_lane
        if active and active in self._trackers:
            self._trackers[active].set_paused(paused)
        if not paused:
            self._wake.set()

    def reset_session(self) -> None:
        """Reset per-session skips (called on app start, Pro activation, or Pro update)."""
        with self._lock:
            self._skipped_disk_session.clear()
            self._failed_session.clear()
            for lid in LANE_ORDER:
                self._lane_errors[lid] = None
        self._wake.set()

    def ensure_started(self) -> bool:
        """Start or wake the sequential background installer if Pro is active on Mac app."""
        if not self._is_eligible_host():
            return False
        with self._lock:
            if self._worker_thread is None or not self._worker_thread.is_alive():
                self._stop.clear()
                self._worker_thread = threading.Thread(
                    target=self._run_loop, daemon=True, name="pro-install-all",
                )
                self._worker_thread.start()
        self._wake.set()
        return True

    def stop(self, timeout: float = 2.0) -> None:
        self._stop.set()
        self._wake.set()
        with self._lock:
            t = self._worker_thread
            active = self._active_lane
        if active:
            self.coordinator.terminate_subproc(active)
        if t is not None and t.is_alive() and t is not threading.current_thread():
            t.join(timeout=timeout)

    def trigger_lane(self, lane_id: str, *, clear_skip: bool = True) -> bool:
        """Request/prioritize installation of one lane (e.g. at render time)."""
        if lane_id not in LANE_SPECS:
            return False
        if not self._is_eligible_host():
            return False
        with self._lock:
            if clear_skip:
                self._skipped_disk_session.discard(lane_id)
                if self._failed_session.get(lane_id, 0) >= self._max_session_failures:
                    self._failed_session[lane_id] = self._max_session_failures - 1
            if lane_id in self._priority_queue:
                self._priority_queue.remove(lane_id)
            self._priority_queue.insert(0, lane_id)
            if self._active_lane != lane_id:
                self._lane_done_events[lane_id].clear()
        return self.ensure_started()

    def lane_tracker(self, lane_id: str) -> TransferTracker:
        return self._trackers[lane_id]

    def lane_progress(self, lane_id: str) -> dict:
        if lane_id not in self._trackers:
            return {"active": False, "downloading": False, "eta_sec": None, "stalled": False, "pct": 0}
        return self._trackers[lane_id].snapshot()

    def lane_status(self, lane_id: str) -> dict:
        """Full status dict for one lane (used by Models page, /status, and analytics)."""
        spec = LANE_SPECS[lane_id]
        info = self._check_lane_safe(lane_id)
        prog = self._trackers[lane_id].snapshot()
        with self._lock:
            is_active = self._active_lane == lane_id
            skipped_disk = lane_id in self._skipped_disk_session
            err = self._lane_errors.get(lane_id)

        installed = bool(info.get("installed"))
        can_use = bool(info.get("can_use"))
        size_bytes = int(info.get("size_bytes") or spec["size_bytes"])
        min_ram = float(info.get("min_ram_gb") or spec["min_ram_gb"])
        dest_root = info.get("install_root")
        contract_state = info.get("contract_state")

        if installed:
            if contract_state == "mismatch":
                state = "contract_mismatch"
            elif contract_state in ("unknown", "checking"):
                state = "contract_unknown"
            else:
                state = "installed"
        elif is_active or prog.get("active"):
            state = "installing"
        elif not can_use:
            state = "not_applicable"
        elif skipped_disk:
            state = "waiting_disk"
        else:
            # Check disk proactively so Models page shows Waiting for disk space honestly.
            if dest_root is not None:
                ok_disk, _, _ = disk_space_ok(
                    dest_root, size_bytes,
                    reserve_bytes=self._reserve_bytes,
                    disk_usage_fn=self._disk_usage_fn,
                )
                if not ok_disk:
                    state = "waiting_disk"
                else:
                    state = "error" if err else "not_installed"
            else:
                state = "error" if err else "not_installed"

        pct = 100 if state == "installed" else int(prog.get("pct") or 0)
        return {
            "id": lane_id,
            "name": spec["name"],
            "engine": spec["engine"],
            "base": spec["engine"],
            "size_bytes": size_bytes,
            "disk_bytes": int(info.get("disk_bytes") or spec["disk_bytes"]),
            "min_ram_gb": min_ram,
            "installed": installed,
            "can_use": can_use,
            "state": state,
            "pct": pct,
            "status_text": models_status_label(state, pct),
            "bytes_done": int(prog.get("bytes_done") or 0),
            "bytes_total": int(prog.get("bytes_total") or size_bytes),
            "eta_sec": prog.get("eta_sec"),
            "stalled": bool(prog.get("stalled")),
            "paused": bool(prog.get("paused")),
            "reason": str(info.get("reason") or ""),
            "error": err,
        }

    def all_statuses(self) -> list[dict]:
        return [self.lane_status(lid) for lid in LANE_ORDER]

    def telemetry_state_map(self) -> dict[str, str]:
        """Closed-vocabulary {lane_id: state} map for anonymous analytics."""
        raw = {lid: self.lane_status(lid)["state"] for lid in LANE_ORDER}
        return clean_install_state_map(raw)

    def _check_lane_safe(self, lane_id: str) -> dict:
        fn = self._lane_check
        if fn is None:
            return {"installed": False, "can_use": False, "reason": "unconfigured"}
        try:
            res = fn(lane_id)
            return res if isinstance(res, dict) else {"installed": False, "can_use": False}
        except Exception:
            return {"installed": False, "can_use": False, "reason": "check_error"}

    def _pick_next_lane(self) -> tuple[str, dict] | tuple[None, None]:
        with self._lock:
            order = list(self._priority_queue) + [lid for lid in LANE_ORDER if lid not in self._priority_queue]
            skipped_disk = set(self._skipped_disk_session)
            failures = dict(self._failed_session)

        for lid in order:
            if self._stop.is_set() or not self._is_eligible_host():
                return None, None
            info = self._check_lane_safe(lid)
            if info.get("installed"):
                with self._lock:
                    if lid in self._priority_queue:
                        self._priority_queue.remove(lid)
                    self._lane_done_events[lid].set()
                continue
            if not info.get("can_use"):
                with self._lock:
                    if lid in self._priority_queue:
                        self._priority_queue.remove(lid)
                    self._lane_done_events[lid].set()
                continue
            if lid in skipped_disk:
                with self._lock:
                    if lid in self._priority_queue:
                        self._priority_queue.remove(lid)
                    self._lane_done_events[lid].set()
                continue
            if failures.get(lid, 0) >= self._max_session_failures:
                with self._lock:
                    if lid in self._priority_queue:
                        self._priority_queue.remove(lid)
                    self._lane_done_events[lid].set()
                continue
            size_bytes = int(info.get("size_bytes") or LANE_SPECS[lid]["size_bytes"])
            dest_root = info.get("install_root")
            if dest_root is not None:
                ok_disk, free_b, need_b = disk_space_ok(
                    dest_root, size_bytes,
                    reserve_bytes=self._reserve_bytes,
                    disk_usage_fn=self._disk_usage_fn,
                )
                if not ok_disk:
                    with self._lock:
                        self._skipped_disk_session.add(lid)
                        if lid in self._priority_queue:
                            self._priority_queue.remove(lid)
                        self._lane_done_events[lid].set()
                    self._on_log(
                        f"[pro:install] skipped {lid} (waiting for disk space: "
                        f"free={free_b}, need={need_b})"
                    )
                    continue
            return lid, info
        return None, None

    def _run_loop(self) -> None:
        while not self._stop.is_set():
            self._wake.clear()
            if not self._is_eligible_host():
                break
            lid, info = self._pick_next_lane()
            if lid is None:
                # Idle until woken by activation, update, or render-time trigger.
                self._wake.wait(timeout=30.0)
                if self._stop.is_set() or not self._is_eligible_host():
                    break
                # Re-check once after wakeup; if still nothing to do, exit thread cleanly.
                lid, info = self._pick_next_lane()
                if lid is None:
                    break
            # Never start while a render is loading or running (unless this lane is the waited lane).
            if not self.coordinator.wait_until_allowed(lid, stop_event=self._stop):
                break
            if self._stop.is_set() or not self._is_eligible_host():
                break
            # Re-verify eligibility and disk right before starting after waiting for render.
            info = self._check_lane_safe(lid)
            if info.get("installed") or not info.get("can_use"):
                with self._lock:
                    if lid in self._priority_queue:
                        self._priority_queue.remove(lid)
                    self._lane_done_events[lid].set()
                continue
            size_bytes = int(info.get("size_bytes") or LANE_SPECS[lid]["size_bytes"])
            dest_root = info.get("install_root")
            if dest_root is not None:
                ok_disk, _, _ = disk_space_ok(
                    dest_root, size_bytes,
                    reserve_bytes=self._reserve_bytes,
                    disk_usage_fn=self._disk_usage_fn,
                )
                if not ok_disk:
                    with self._lock:
                        self._skipped_disk_session.add(lid)
                        if lid in self._priority_queue:
                            self._priority_queue.remove(lid)
                        self._lane_done_events[lid].set()
                    continue

            self._run_one_lane(lid, info, size_bytes, dest_root)

    def _run_one_lane(self, lane_id: str, info: dict, size_bytes: int, dest_root) -> None:
        tracker = self._trackers[lane_id]
        tracker.start(size_bytes)
        with self._lock:
            self._active_lane = lane_id
            self._lane_errors[lane_id] = None
            self._lane_done_events[lane_id].clear()
            if lane_id in self._priority_queue:
                self._priority_queue.remove(lane_id)

        def _check_disk() -> None:
            if dest_root is None:
                return
            ok_disk, free_b, need_b = disk_space_ok(
                dest_root, size_bytes,
                reserve_bytes=self._reserve_bytes,
                disk_usage_fn=self._disk_usage_fn,
            )
            if not ok_disk:
                raise DiskSpaceError(
                    f"free disk space {free_b} dropped below required {need_b} bytes"
                )

        ok = False
        disk_short = False
        err_msg: str | None = None
        try:
            install_fn = self._lane_install
            if install_fn is None:
                raise RuntimeError("no installer configured")
            res = install_fn(lane_id, tracker, _check_disk)
            if isinstance(res, dict):
                ok = bool(res.get("ok"))
                if res.get("disk_full") or res.get("code") == "disk_full":
                    disk_short = True
                if not ok:
                    err_msg = str(res.get("error") or res.get("code") or "failed")
            else:
                ok = bool(res)
        except DiskSpaceError as exc:
            ok = False
            disk_short = True
            err_msg = str(exc)
        except TransferPausedStop:
            ok = False
            err_msg = "stopped"
        except Exception as exc:  # noqa: BLE001
            ok = False
            err_msg = str(exc) or type(exc).__name__
        finally:
            tracker.finish(ok=ok)
            # Call post-install hook (e.g. contract check for ltx_speedup) BEFORE signalling done_event!
            if self._on_lane_done is not None:
                try:
                    self._on_lane_done(lane_id, ok)
                except Exception:
                    pass
            with self._lock:
                self._active_lane = None
                if disk_short:
                    self._skipped_disk_session.add(lane_id)
                    self._lane_errors[lane_id] = None
                elif not ok:
                    self._failed_session[lane_id] = self._failed_session.get(lane_id, 0) + 1
                    self._lane_errors[lane_id] = err_msg
                else:
                    self._lane_errors[lane_id] = None
                self._lane_done_events[lane_id].set()

    def wait_if_nearly_ready(
        self,
        lane_id: str,
        *,
        render_id: str = "render",
        on_waiting: Callable[[bool], None] | None = None,
        is_cancelled: Callable[[], bool] | None = None,
        max_wait_sec: float | None = None,
        poll_sec: float | None = None,
    ) -> bool:
        """If `lane_id` is installing and expected to finish within 45 s (and not stalled),
        wait for it while pausing all other lanes. Returns True iff lane is now ready."""
        if lane_id not in LANE_SPECS:
            return False
        cap = self._wait_max_sec if max_wait_sec is None else float(max_wait_sec)
        poll = self._wait_poll_sec if poll_sec is None else float(poll_sec)

        prog = self.lane_progress(lane_id)
        if not prog.get("active") or prog.get("stalled"):
            return False
        eta = prog.get("eta_sec")
        if eta is None or eta > cap:
            return False

        self.coordinator.begin_render_wait(render_id, lane_id)
        if on_waiting is not None:
            on_waiting(True)
        done_evt = self._lane_done_events[lane_id]
        deadline = float(self._clock()) + max(0.0, cap)
        try:
            while float(self._clock()) < deadline:
                if is_cancelled is not None and is_cancelled():
                    break
                cur = self.lane_progress(lane_id)
                if not cur.get("active"):
                    break
                if cur.get("stalled"):
                    break
                cur_eta = cur.get("eta_sec")
                if cur_eta is None or cur_eta > cap:
                    break
                rem = max(0.0, deadline - float(self._clock()))
                step = min(poll, rem)
                if step <= 0:
                    break
                if done_evt.wait(timeout=step):
                    break
        finally:
            if on_waiting is not None:
                on_waiting(False)
            self.coordinator.end_render_wait(render_id)

        info = self._check_lane_safe(lane_id)
        if not info.get("installed"):
            return False
        if info.get("contract_state") not in (None, "ok"):
            return False
        return True
