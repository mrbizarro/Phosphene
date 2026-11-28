"""Bounded, evictable Ming-Image Pro warm worker. No model or MLX imports in Studio."""
from __future__ import annotations

import atexit
import json
from pathlib import Path
import queue
import subprocess
import threading
import time
import uuid


class ResidencyUnavailable(RuntimeError):
    """The caller may retry staged after the resident process has been reaped."""


class MingWorker:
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
                stream.close()

    def close(self) -> None:
        with self._lock:
            self._close_locked()

    def alive(self) -> bool:
        """A warm worker is running (its memory is already counted as used)."""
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
    ) -> dict:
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
            registered = False
            try:
                register(proc)
                registered = True
                proc.stdin.write(json.dumps(dict(request, id=token)) + "\n")
                proc.stdin.flush()
                while True:
                    remaining = timeout - (time.monotonic() - started)
                    if remaining <= 0:
                        raise RuntimeError("Ming-Image Pro worker timed out")
                    try:
                        line = self._events.get(timeout=min(remaining, 0.25))
                    except queue.Empty:
                        continue
                    if line is None:
                        raise RuntimeError("Ming-Image Pro worker stopped before completing the image")
                    if line.startswith("MING_RESULT "):
                        receipt = json.loads(line[len("MING_RESULT ") :])
                        if receipt.get("id") != token:
                            raise RuntimeError("Ming-Image Pro worker returned an unexpected receipt")
                        if not receipt.get("ok"):
                            raise RuntimeError(receipt.get("error") or "Ming-Image Pro render failed")
                        if not Path(request["output"]).is_file():
                            raise RuntimeError("Ming-Image Pro worker returned no image")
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


WORKER = MingWorker()
atexit.register(WORKER.close)


def evict() -> None:
    """Call under Studio's GPU gate before another engine loads weights."""
    WORKER.close()
