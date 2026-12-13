"""MLX buffer cache off for image workers on small Macs.

Rule (director, 13 Dec 2026): on a Mac with installed memory <= the limit in
`ram_limits.json` row `image.no_cache_max_ram_gb` (24 GB), every image worker
runs with the MLX cache limit at 0 for the whole job and every later request to
raise it is held at 0. Above that size nothing changes. Kill switch: environment
`PHOSPHENE_IMAGE_CACHE=keep` restores the old behaviour. There is no UI.

Why: the freed-buffer cache counts against the Mac's memory. Ideogram 4.6 at
1024x1024 measured 8.66 GiB tree peak with the cache and 2.33 GiB without it
(+10% time, identical pictures); MLX's own peak barely moves.

Two ways in, one rule:
  * `install(mx)` is called at the start of each worker the Studio owns.
  * `child_env(env)` puts `scripts/image_cache_shim/sitecustomize.py` on a child's
    PYTHONPATH, so image scripts that live in the H3 engine, the sealed Pro pack,
    the HiDream lab or the mflux binaries get the same rule without editing them.
Both are safe to run twice in one process.

No MLX import at module import time; stdlib only (the shim loads this file by path).
"""
from __future__ import annotations

import os
import sys

KILL_SWITCH = "PHOSPHENE_IMAGE_CACHE"      # "keep" = today's behaviour
LIMIT_KEY = "image.no_cache_max_ram_gb"
# Used only when ram_limits.json is absent (a tree older than the table). Same value as the row.
FALLBACK_MAX_RAM_GB = 24.0
SHIM_DIR_NAME = "image_cache_shim"
_PINNED = "_phosphene_cache_pinned"


def kept(env=None) -> bool:
    env = os.environ if env is None else env
    return str(env.get(KILL_SWITCH, "")).strip().lower() == "keep"


def max_ram_gb() -> float:
    """The row in ram_limits.json when the table exists, else the same number."""
    try:
        import ram_limits
        return float(ram_limits.ram_limit(LIMIT_KEY))
    except Exception:  # noqa: BLE001 - no table, or a table without the row
        return FALLBACK_MAX_RAM_GB


def installed_gb(env=None) -> float:
    """Installed memory in GiB; 0 when unreadable (then the rule stays off)."""
    env = os.environ if env is None else env
    fake = str(env.get("PHOSPHENE_TEST_RAM_GB") or "").strip()
    if fake:
        try:
            return float(fake)
        except ValueError:
            pass
    # Read the kernel's page count directly: no child process, so callers that watch subprocess
    # calls (worker launches, fallbacks) see only their own commands.
    try:
        total = os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES")
        if total > 0:
            return total / 1024 ** 3
    except (ValueError, OSError, AttributeError):
        pass
    try:
        import subprocess
        out = subprocess.check_output(["sysctl", "-n", "hw.memsize"], text=True, timeout=5).strip()
        if out.isdigit():
            return int(out) / 1024 ** 3
    except Exception:  # noqa: BLE001
        pass
    return 0.0


def active(ram_gb=None, env=None, limit_gb=None) -> bool:
    """True when this Mac gets the rule: not kept, memory known, at or below the limit."""
    if kept(env):
        return False
    gb = installed_gb(env) if ram_gb is None else float(ram_gb)
    limit = max_ram_gb() if limit_gb is None else float(limit_gb)
    return 0 < gb <= limit + 1e-6


def install(mx, ram_gb=None, env=None, limit_gb=None):
    """Cache limit to 0 and pinned there. Returns restore(); a no-op when the rule is off.

    Never touches active arrays: clear_cache() frees only retained, unused buffers.
    """
    if not active(ram_gb, env, limit_gb) or getattr(mx, _PINNED, False):
        return lambda: None
    native = mx.set_cache_limit
    previous = native(0)

    def set_cache_limit(limit):
        return native(0)          # the previous value, like the real setter; never raised

    mx.set_cache_limit = set_cache_limit
    metal = getattr(mx, "metal", None)
    native_metal = getattr(metal, "set_cache_limit", None)
    if native_metal is not None:
        try:
            metal.set_cache_limit = lambda limit: native_metal(0)
        except Exception:  # noqa: BLE001 - a read-only alias is not worth failing a render
            native_metal = None
    setattr(mx, _PINNED, True)
    try:
        mx.clear_cache()
    except Exception:  # noqa: BLE001
        pass

    def restore():
        mx.set_cache_limit = native
        if native_metal is not None:
            try:
                metal.set_cache_limit = native_metal
            except Exception:  # noqa: BLE001
                pass
        try:
            delattr(mx, _PINNED)
        except AttributeError:
            pass
        native(previous)

    return restore


def shim_dir():
    from pathlib import Path
    return Path(__file__).resolve().parent / "scripts" / SHIM_DIR_NAME


def child_env(env: dict, ram_gb=None) -> dict:
    """Return env with the shim first on PYTHONPATH when the rule applies. Otherwise unchanged."""
    shim = shim_dir()
    if not (shim / "sitecustomize.py").is_file() or not active(ram_gb, env):
        return env
    parts = [p for p in str(env.get("PYTHONPATH", "")).split(os.pathsep) if p]
    if str(shim) not in parts:
        env["PYTHONPATH"] = os.pathsep.join([str(shim)] + parts)
    return env


def install_when_imported():
    """Used by the shim: apply `install` right after `mlx.core` is first imported."""
    import importlib.abc
    import importlib.machinery

    if "mlx.core" in sys.modules:
        install(sys.modules["mlx.core"])
        return

    class _Loader(importlib.abc.Loader):
        def __init__(self, inner):
            self._inner = inner

        def create_module(self, spec):
            return self._inner.create_module(spec)

        def exec_module(self, module):
            self._inner.exec_module(module)
            try:
                install(module)
            except Exception:  # noqa: BLE001 - never block a render over the policy
                pass

        def __getattr__(self, name):
            return getattr(self._inner, name)

    class _Finder(importlib.abc.MetaPathFinder):
        def find_spec(self, fullname, path=None, target=None):
            if fullname != "mlx.core":
                return None
            sys.meta_path.remove(self)
            try:
                spec = importlib.machinery.PathFinder.find_spec(fullname, path, target)
            finally:
                pass
            if spec is None or spec.loader is None:
                return spec
            spec.loader = _Loader(spec.loader)
            return spec

    sys.meta_path.insert(0, _Finder())
