"""Bounded, evictable Ideogram 4.6 Dev warm worker (Free for everyone). No MLX imports in Studio."""
from __future__ import annotations

import atexit
import collections
import json
from pathlib import Path
import queue
import subprocess
import threading
import time
import uuid


class ResidencyUnavailable(RuntimeError):
    """The caller may retry staged after the resident process has been reaped."""


class Ideogram46Worker:
    def __init__(self, idle_seconds: int = 120):
        self.idle_seconds = idle_seconds
        self._lock = threading.RLock()
        self._proc = None
        self._key = None
        self._events = None
        self._timer = None
        self._serial = 0

    def _close_locked(self) -> None:
        self._serial += 1
        if self._timer:
            self._timer.cancel()
            self._timer = None
        proc, self._proc = self._proc, None
        self._key = None
        if proc is None:
            return
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=10)
        for stream in (proc.stdin, proc.stdout):
            if stream:
                try:
                    stream.close()
                except OSError:
                    pass

    def close(self) -> None:
        with self._lock:
            self._close_locked()

    def alive(self) -> bool:
        """True when the warm worker subprocess is running."""
        with self._lock:
            return self._proc is not None and self._proc.poll() is None

    def _expire(self, serial: int) -> None:
        with self._lock:
            if self._serial == serial:
                self._close_locked()

    def request(
        self,
        command: list[str],
        request: dict,
        env: dict[str, str],
        *,
        timeout: float,
        on_log=None,
        register=lambda proc: None,
        unregister=lambda proc: None,
        preflight=None,
        stall_seconds: float | None = None,
        hard_timeout: float | None = None,
    ) -> dict:
        """Send one render request to the warm worker.

        ``timeout`` is the estimate-based deadline. With ``stall_seconds`` set, a render that is past
        ``timeout`` but still printing progress (any worker line within ``stall_seconds``) keeps going
        until ``hard_timeout``; only a silent (stuck) or runaway worker is stopped. Fleet 11-12 Dec 2026
        (fw-20261211-1843): fixed deadlines stopped renders that were still stepping on slower Macs and
        with big reference pictures ("warm worker timed out", 12 failures on 6 Macs, also on 5.2.6)."""
        with self._lock:
            self._serial += 1
            if self._timer:
                self._timer.cancel()
            key = (tuple(command), tuple(sorted(env.items())))
            reusable = self._proc is not None and self._proc.poll() is None and self._key == key
            if preflight is not None:
                try:
                    preflight(reusable)
                except BaseException:
                    self._close_locked()
                    raise
            if not reusable:
                self._close_locked()
                self._events = queue.Queue()
                self._proc = subprocess.Popen(
                    command,
                    stdin=subprocess.PIPE,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.STDOUT,
                    text=True,
                    errors="replace",
                    env=env,
                    start_new_session=True,
                )
                self._key = key
                proc, events = self._proc, self._events

                def read():
                    try:
                        for line in proc.stdout:
                            events.put(line.rstrip())
                    finally:
                        events.put(None)

                threading.Thread(target=read, daemon=True).start()

            proc = self._proc
            token = uuid.uuid4().hex
            started = time.monotonic()
            last_line = started
            tail: collections.deque[str] = collections.deque(maxlen=12)
            registered = False
            try:
                register(proc)
                registered = True
                proc.stdin.write(json.dumps(dict(request, id=token), ensure_ascii=False) + "\n")
                proc.stdin.flush()
                while True:
                    now = time.monotonic()
                    verdict = deadline_verdict(
                        now - started, now - last_line, timeout,
                        stall_seconds=stall_seconds, hard_timeout=hard_timeout,
                    )
                    if verdict:
                        raise RuntimeError(f"Ideogram 4.6 Dev warm worker timed out: {verdict}")
                    try:
                        line = self._events.get(timeout=0.25)
                    except queue.Empty:
                        continue
                    last_line = time.monotonic()
                    if line is None:
                        # Keep the native abort line (libc++abi / [METAL] ...) so the message can say why:
                        # a Metal error kills the worker with SIGABRT and no Python traceback.
                        try:
                            rc = proc.wait(timeout=2.0)
                        except Exception:
                            rc = proc.poll()
                        native = next((ln for ln in reversed(tail) if _is_native_abort_line(ln)), "")
                        raise RuntimeError(
                            "Ideogram 4.6 Dev worker stopped"
                            + (f" (code {rc})" if rc is not None else "")
                            + " before completing the request"
                            + (f": {native[-300:]}" if native else "")
                        )
                    if line:
                        tail.append(line)
                    if line.startswith("IDEO46_RESULT "):
                        receipt = json.loads(line[len("IDEO46_RESULT ") :])
                        if receipt.get("id") != token:
                            raise RuntimeError("Ideogram 4.6 Dev worker returned an unexpected receipt")
                        if not receipt.get("ok"):
                            raise RuntimeError(receipt.get("error") or "Ideogram 4.6 Dev render failed")
                        for out_p in request.get("outputs") or []:
                            if not Path(out_p).is_file():
                                raise RuntimeError(f"Ideogram 4.6 Dev worker returned no image at {out_p}")
                        self._serial += 1
                        self._timer = threading.Timer(self.idle_seconds, self._expire, (self._serial,))
                        self._timer.daemon = True
                        self._timer.start()
                        return receipt.get("metrics") or {}
                    if on_log:
                        on_log(line)
            except BaseException:
                self._close_locked()
                raise
            finally:
                if registered:
                    unregister(proc)


def deadline_verdict(
    elapsed: float,
    silent_for: float,
    timeout: float,
    *,
    stall_seconds: float | None = None,
    hard_timeout: float | None = None,
) -> str:
    """Why a running Ideogram render must stop now, or "" to keep waiting.

    Without ``stall_seconds`` this is the old fixed deadline. With it, the deadline is only enforced
    against a worker that has been silent for ``stall_seconds``; a render still printing progress runs
    on until ``hard_timeout`` (default: 3 x ``timeout``)."""
    if elapsed < timeout:
        return ""
    if not stall_seconds or stall_seconds <= 0:
        return f"no result within {timeout:.0f} s"
    cap = float(hard_timeout) if hard_timeout and hard_timeout > timeout else timeout * 3.0
    if elapsed >= cap:
        return f"still not finished after {cap:.0f} s"
    if silent_for >= stall_seconds:
        return f"no progress for {silent_for:.0f} s (past the {timeout:.0f} s estimate)"
    return ""


_NATIVE_ABORT_MARKS = ("libc++abi", "terminating due to uncaught exception", "[metal]", "kiogpucommandbuffer",
                       "out of memory", "insufficient memory")


def _is_native_abort_line(line: str) -> bool:
    low = (line or "").lower()
    return any(k in low for k in _NATIVE_ABORT_MARKS)


WORKER = Ideogram46Worker()
atexit.register(WORKER.close)


def evict() -> None:
    """Call under Studio's GPU gate before another engine loads weights."""
    WORKER.close()
