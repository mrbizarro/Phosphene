"""Host facts the panel and the warm helper need, on macOS and on Linux.

macOS answers with sysctl / vm_stat / sw_vers, as before. Linux on Apple
Silicon (Omarchy, with MLX on the GPU through Vulkan) answers from /proc and
the device tree. Every reader returns 0 / "" when it cannot tell, the same
fail-open contract the sysctl calls had.
"""

from __future__ import annotations

import contextlib
import ctypes
import math
import os
import platform
import re
import subprocess
import sys
import threading
import time
from pathlib import Path

IS_MAC = sys.platform == "darwin"

RENDER_START_MEMORY_SOURCE = "macos_memorystatus_v1"
RENDER_START_PRESSURE_LEVELS = {
    1: "normal",
    2: "warn",
    4: "critical",
}
_LIBSYSTEM = None
_LIBSYSTEM_TRIED = False

# The queue ETA asks for the same memory snapshot and chip name once per queued
# job on every /status poll (issue #165: 635 subprocesses for one answer).
_SNAPSHOT_REUSE_SEC = 2.0
_snapshot_reuse = threading.local()
_snapshot_lock = threading.Lock()
_snapshot_memo: tuple[float, dict | None] | None = None
_chip_brand_memo = ""

# Device-tree SoC -> marketing name, for the chips Linux runs on today.
_APPLE_SOCS = {
    "t8103": "Apple M1", "t6000": "Apple M1 Pro", "t6001": "Apple M1 Max", "t6002": "Apple M1 Ultra",
    "t8112": "Apple M2", "t6020": "Apple M2 Pro", "t6021": "Apple M2 Max", "t6022": "Apple M2 Ultra",
}


def _sysctl(name: str) -> str:
    try:
        return subprocess.run(["sysctl", "-n", name], capture_output=True, text=True,
                              errors="replace", timeout=3).stdout.strip()
    except Exception:                                      # noqa: BLE001
        return ""


def _meminfo() -> dict[str, int]:
    """/proc/meminfo in bytes."""
    out: dict[str, int] = {}
    try:
        for line in Path("/proc/meminfo").read_text().splitlines():
            key, _, rest = line.partition(":")
            parts = rest.split()
            if parts and parts[0].isdigit():
                out[key] = int(parts[0]) * (1024 if parts[1:] == ["kB"] else 1)
    except OSError:
        pass
    return out


def _device_tree(name: str) -> list[str]:
    try:
        return [s for s in Path("/proc/device-tree", name).read_bytes().decode(errors="replace").split("\0") if s]
    except OSError:
        return []


def total_ram_bytes() -> int:
    # TEST ONLY: a scratch panel that should look like a smaller Mac (the
    # first-run walk on a 16 GB "fresh install"). Never set by any launcher.
    fake = (os.environ.get("PHOSPHENE_TEST_RAM_GB") or "").strip()
    if fake:
        try:
            return int(float(fake) * 1024**3)
        except ValueError:
            pass
    if IS_MAC:
        out = _sysctl("hw.memsize")
        return int(out) if out.isdigit() else 0
    try:
        return os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES")
    except (ValueError, OSError, AttributeError):
        return 0


def memory_usage() -> dict:
    """{"total", "used", "swap_used"} in bytes; 0 for anything unreadable.

    macOS "used" is active + wired + compressed pages (vm_stat); Linux "used"
    is MemTotal - MemAvailable, the kernel's own reclaimable-aware number."""
    info = {"total": total_ram_bytes(), "used": 0, "swap_used": 0}
    if IS_MAC:
        try:
            vm = subprocess.run(["vm_stat"], capture_output=True, text=True, errors="replace", timeout=1).stdout
            m = re.search(r"page size of (\d+)", vm)
            page = int(m.group(1)) if m else 16384

            def pages(name: str) -> int:
                mm = re.search(rf"{re.escape(name)}:\s+(\d+)", vm)
                return int(mm.group(1)) if mm else 0

            info["used"] = (pages("Pages active") + pages("Pages wired down")
                            + pages("Pages occupied by compressor")) * page
        except Exception:                                  # noqa: BLE001
            pass
        m = re.search(r"used\s*=\s*([\d.]+)([KMG])", _sysctl("vm.swapusage"))
        if m:
            info["swap_used"] = int(float(m.group(1)) * {"K": 2**10, "M": 2**20, "G": 2**30}[m.group(2)])
        return info
    mi = _meminfo()
    if "MemTotal" in mi and "MemAvailable" in mi:
        info["used"] = mi["MemTotal"] - mi["MemAvailable"]
    info["swap_used"] = max(0, mi.get("SwapTotal", 0) - mi.get("SwapFree", 0))
    return info


def available_bytes() -> int:
    """Memory a new process can have without the system running out, in bytes;
    0 when unreadable.

    macOS: the kernel's own answer, kern.memorystatus_level (the percentage
    of memory available - what memory_pressure prints as "System-wide memory
    free percentage" and what jetsam decides on). It counts the file cache
    and purgeable memory the kernel hands back on demand, which the "used"
    ratio in memory_usage() counts as taken: a 16 GB Mac with a browser open
    reads ~4 GB "free" by that ratio while the kernel says ~9 GB is available.
    Fallback: free + inactive + speculative + purgeable pages. Linux:
    MemAvailable."""
    total = total_ram_bytes()
    if IS_MAC:
        lvl = _sysctl("kern.memorystatus_level")
        if lvl.isdigit() and total:
            return total * min(100, int(lvl)) // 100
        try:
            vm = subprocess.run(["vm_stat"], capture_output=True, text=True, errors="replace", timeout=1).stdout
            m = re.search(r"page size of (\d+)", vm)
            page = int(m.group(1)) if m else 16384

            def pages(name: str) -> int:
                mm = re.search(rf"{re.escape(name)}:\s+(\d+)", vm)
                return int(mm.group(1)) if mm else 0

            return (pages("Pages free") + pages("Pages inactive") + pages("Pages speculative")
                    + pages("Pages purgeable")) * page
        except Exception:                                  # noqa: BLE001
            return 0
    return int(_meminfo().get("MemAvailable", 0))


def pressure_level() -> int:
    """macOS memorystatus scale: 1 normal, 2 warning, 3 critical.

    Linux maps PSI memory stall (avg10, percent of wall time):
    "full" >= 10 -> 3, "some" >= 10 -> 2."""
    if IS_MAC:
        lvl = _sysctl("kern.memorystatus_vm_pressure_level")
        return int(lvl) if lvl.isdigit() else 1
    try:
        psi = Path("/proc/pressure/memory").read_text()
    except OSError:
        return 1
    avg = {m.group(1): float(m.group(2)) for m in re.finditer(r"^(some|full) avg10=([\d.]+)", psi, re.M)}
    if avg.get("full", 0.0) >= 10:
        return 3
    return 2 if avg.get("some", 0.0) >= 10 else 1


@contextlib.contextmanager
def reusing_memory_snapshot():
    """Inside this block (this thread only), strict_memory_snapshot() may answer
    with a reading up to 2 s old. For estimates only: admission at dispatch
    stays outside it and always reads fresh."""
    before = getattr(_snapshot_reuse, "on", False)
    _snapshot_reuse.on = True
    try:
        yield
    finally:
        _snapshot_reuse.on = before


def strict_memory_snapshot() -> dict | None:
    """_read_strict_memory_snapshot(), shared for 2 s inside reusing_memory_snapshot()."""
    global _snapshot_memo
    if not getattr(_snapshot_reuse, "on", False):
        return _read_strict_memory_snapshot()
    with _snapshot_lock:
        if _snapshot_memo is None or time.monotonic() - _snapshot_memo[0] >= _SNAPSHOT_REUSE_SEC:
            snap = _read_strict_memory_snapshot()
            _snapshot_memo = (time.monotonic(), snap)
        snap = _snapshot_memo[1]
    return dict(snap) if snap is not None else None


def _read_strict_memory_snapshot() -> dict | None:
    """Fail-closed raw memory snapshot used ONLY by Standard 720p admission.

    Every raw field (installed memory, vm_stat page size and active/wired/compressed
    page counts, swap usage, pressure level, and kernel available-memory percentage)
    must come from a successful command with a valid finite value; any failed, empty,
    missing, zero, or malformed output returns None instead of substituting defaults.
    Legacy readers above remain unchanged for all other features and switch-off parity."""
    if not IS_MAC:
        return None

    def _run_strict(cmd: list[str], timeout: float = 2.0) -> str | None:
        try:
            r = subprocess.run(cmd, capture_output=True, text=True, errors="replace", timeout=timeout)
        except Exception:                                  # noqa: BLE001
            return None
        if getattr(r, "returncode", 1) != 0 or not isinstance(r.stdout, str):
            return None
        return r.stdout

    fake = (os.environ.get("PHOSPHENE_TEST_RAM_GB") or os.environ.get("H3_SIMULATE_RAM_GB") or "").strip()
    real_total_bytes = None
    if fake:
        try:
            fake_gb = float(fake)
        except ValueError:
            return None
        if not math.isfinite(fake_gb) or fake_gb <= 0.0:
            return None
        total_bytes = int(fake_gb * 1024**3)
        real_out = _run_strict(["sysctl", "-n", "hw.memsize"])
        if real_out is not None and real_out.strip().isdigit() and int(real_out.strip()) > 0:
            real_total_bytes = int(real_out.strip())
    else:
        mem_out = _run_strict(["sysctl", "-n", "hw.memsize"])
        if mem_out is None:
            return None
        mem_s = mem_out.strip()
        if not mem_s.isdigit():
            return None
        total_bytes = int(mem_s)
    if total_bytes <= 0:
        return None

    vm = _run_strict(["vm_stat"])
    if not vm:
        return None
    mp = re.search(r"page size of (\d+)", vm)
    if not mp:
        return None
    page_size = int(mp.group(1))
    if page_size <= 0:
        return None

    def _pages(label: str) -> int | None:
        mm = re.search(rf"{re.escape(label)}:\s+(\d+)", vm)
        return int(mm.group(1)) if mm else None

    active = _pages("Pages active")
    wired = _pages("Pages wired down")
    comp = _pages("Pages occupied by compressor")
    if active is None or wired is None or comp is None:
        return None
    used_bytes = (active + wired + comp) * page_size
    if used_bytes <= 0:
        return None
    denom = real_total_bytes if real_total_bytes else total_bytes
    pressure_pct = round(used_bytes / denom * 100)
    if real_total_bytes:
        used_bytes = max(1, int(used_bytes * total_bytes // real_total_bytes))
    if pressure_pct <= 0:
        return None

    swap_out = _run_strict(["sysctl", "-n", "vm.swapusage"])
    if not swap_out:
        return None
    ms = re.search(r"used\s*=\s*([\d.]+)([KMG])", swap_out)
    if not ms:
        return None
    try:
        swap_val = float(ms.group(1))
    except ValueError:
        return None
    if not math.isfinite(swap_val) or swap_val < 0.0:
        return None
    swap_bytes = int(swap_val * {"K": 2**10, "M": 2**20, "G": 2**30}[ms.group(2)])
    swap_gb = swap_bytes / 1024**3

    pl_out = _run_strict(["sysctl", "-n", "kern.memorystatus_vm_pressure_level"])
    if not pl_out:
        return None
    pl_s = pl_out.strip()
    if not pl_s.isdigit():
        return None
    level = int(pl_s)
    if level <= 0:
        return None

    ml_out = _run_strict(["sysctl", "-n", "kern.memorystatus_level"])
    if not ml_out:
        return None
    ml_s = ml_out.strip()
    if not ml_s.isdigit():
        return None
    ml_pct = int(ml_s)
    if not (0 < ml_pct <= 100):
        return None
    avail_bytes = total_bytes * ml_pct // 100
    if avail_bytes <= 0:
        return None
    avail_gb = round(avail_bytes / 1024**3, 1)
    if avail_gb <= 0.0:
        return None

    return {
        "total_bytes": total_bytes,
        "total_gb": total_bytes / 1024**3,
        "page_size": page_size,
        "used_bytes": used_bytes,
        "pressure_pct": pressure_pct,
        "swap_bytes": swap_bytes,
        "swap_gb": swap_gb,
        "level": level,
        "avail_bytes": avail_bytes,
        "avail_gb": avail_gb,
    }


def _get_libsystem():
    global _LIBSYSTEM, _LIBSYSTEM_TRIED
    if not _LIBSYSTEM_TRIED:
        _LIBSYSTEM_TRIED = True
        if IS_MAC:
            try:
                lib = ctypes.CDLL("/usr/lib/libSystem.B.dylib")
                lib.sysctlbyname.argtypes = [
                    ctypes.c_char_p,
                    ctypes.c_void_p,
                    ctypes.POINTER(ctypes.c_size_t),
                    ctypes.c_void_p,
                    ctypes.c_size_t,
                ]
                lib.sysctlbyname.restype = ctypes.c_int
                _LIBSYSTEM = lib
            except Exception:                              # noqa: BLE001
                _LIBSYSTEM = None
    return _LIBSYSTEM


def _sysctlbyname_int(name: str, *, unsigned64: bool = False) -> int | None:
    """Read one integer sysctl directly in-process via libSystem (zero spawns)."""
    lib = _get_libsystem()
    if lib is None:
        return None
    try:
        buf = ctypes.c_uint64(0) if unsigned64 else ctypes.c_int32(0)
        size = ctypes.c_size_t(ctypes.sizeof(buf))
        rc = lib.sysctlbyname(name.encode("ascii"), ctypes.byref(buf), ctypes.byref(size), None, 0)
        if rc != 0 or size.value != ctypes.sizeof(buf):
            return None
        return int(buf.value)
    except Exception:                                      # noqa: BLE001
        return None


def _read_macos_memorystatus() -> tuple[int | None, int | None, int | None]:
    """Read (hw.memsize, kern.memorystatus_level, kern.memorystatus_vm_pressure_level)
    directly in-process via libSystem sysctlbyname (zero subprocesses).

    Returns (None, None, None) if libSystem cannot be loaded. Never starts a
    process and never falls back to vm_stat."""
    if _get_libsystem() is None:
        return None, None, None
    return (
        _sysctlbyname_int("hw.memsize", unsigned64=True),
        _sysctlbyname_int("kern.memorystatus_level", unsigned64=False),
        _sysctlbyname_int("kern.memorystatus_vm_pressure_level", unsigned64=False),
    )


def render_start_memory_snapshot() -> dict:
    """Single versioned render-start memory telemetry sample. Never raises.

    Definition (`macos_memorystatus_v1`):
      - available_gib: round(hw.memsize * kern.memorystatus_level / 100 / 2**30, 1)
      - pressure_level: kern.memorystatus_vm_pressure_level mapped strictly from
        {1: "normal", 2: "warn", 4: "critical"}
      - source: "macos_memorystatus_v1" when a direct macOS reading was obtained,
        None on non-macOS or when the direct reader is unavailable / returns no
        valid reading

    Any unreadable, missing, or out-of-range value is None (never 0, never mixed
    with vm_stat, and never starts a subprocess)."""
    if not IS_MAC:
        return {"available_gib": None, "pressure_level": None, "source": None}
    try:
        total_bytes, level_pct, pressure_raw = _read_macos_memorystatus()
    except Exception:                                      # noqa: BLE001
        total_bytes = level_pct = pressure_raw = None

    avail_gib: float | None = None
    if (isinstance(total_bytes, int) and not isinstance(total_bytes, bool) and total_bytes > 0
            and isinstance(level_pct, int) and not isinstance(level_pct, bool)
            and 0 <= level_pct <= 100):
        val = round((total_bytes * (level_pct / 100.0)) / (1024 ** 3), 1)
        if math.isfinite(val) and val >= 0.0:
            avail_gib = val

    pressure_str: str | None = (
        RENDER_START_PRESSURE_LEVELS.get(pressure_raw)
        if isinstance(pressure_raw, int) and not isinstance(pressure_raw, bool)
        else None
    )
    source = (
        RENDER_START_MEMORY_SOURCE
        if (avail_gib is not None or pressure_str is not None)
        else None
    )
    return {
        "available_gib": avail_gib,
        "pressure_level": pressure_str,
        "source": source,
    }


def chip_brand() -> str:
    """'Apple M1 Max' style string, or '' when unknown."""
    # TEST ONLY, like PHOSPHENE_TEST_RAM_GB: a scratch panel that should look
    # like another chip (the chooser walk for an 'M4, 16 GB'). Never set by a launcher.
    fake = (os.environ.get("PHOSPHENE_TEST_CHIP") or "").strip()
    if fake:
        return fake if fake.startswith("Apple ") else "Apple " + fake
    if IS_MAC:
        global _chip_brand_memo
        # The chip cannot change while we run. A failed read is asked again.
        if _chip_brand_memo:
            return _chip_brand_memo
        brand = _sysctl("machdep.cpu.brand_string")
        if brand:  # never let a failed read replace a good one
            _chip_brand_memo = brand
        return brand
    for compat in _device_tree("compatible"):
        vendor, _, soc = compat.partition(",")
        if vendor == "apple" and soc in _APPLE_SOCS:
            return _APPLE_SOCS[soc]
    return ""


def hw_model() -> str:
    if IS_MAC:
        return _sysctl("hw.model")
    names = _device_tree("model")
    return names[0] if names else ""


def os_version() -> str:
    if IS_MAC:
        return platform.mac_ver()[0]
    return f"Linux {platform.release()}"


def keep_awake_prefix() -> list[str]:
    """argv prefix that keeps the machine from idle-sleeping while a child runs.

    Linux gets none: systemd-inhibit needs an interactive polkit grant outside
    a local seat session, and a refused grant would fail the render it wraps."""
    return ["caffeinate", "-i"] if IS_MAC else []


def h3_env_defaults() -> dict[str, str]:
    """Environment the Hailuo H3 runner needs on this system, applied only where the caller has not set it.

    Linux: the MLX Vulkan backend addresses one storage buffer through a 2 GiB binding, and the video VAE's
    default 8-tile batch asks attention for 2.48 GB at 640x384 (H3_VAE_BATCH=1 decodes tile by tile)."""
    return {} if IS_MAC else {"H3_VAE_BATCH": "1"}


# Only the loopback memory view consumes this sample. Never add it to host
# facts, job state, diagnostics or telemetry. Read executable paths, never argv.
def _process_footprints(lib):
    count = lib.proc_listallpids(None, 0)
    if count <= 0:
        return
    pids = (ctypes.c_int * (count + 256))()
    count = lib.proc_listallpids(pids, ctypes.sizeof(pids))
    info = (ctypes.c_uint32 * 16)()  # proc_bsdshortinfo, sys/proc_info.h
    path = ctypes.create_string_buffer(4096)
    # rusage_info_v0: 16-byte UUID, seven uint64 fields, ri_phys_footprint,
    # start and exit times (sys/resource.h).
    usage = (ctypes.c_uint64 * 12)()
    for pid in pids[:max(0, count)]:
        if pid <= 0 or lib.proc_pid_rusage(pid, 0, usage) or not usage[9]:
            continue
        if lib.proc_pidinfo(pid, 13, 0, info, 64) != 64:
            continue
        if lib.proc_pidpath(pid, path, len(path)) > 0:
            exe = path.value
        else:
            exe = bytes(info)[16:32].split(b"\0")[0]
        exe = exe.decode("utf-8", "replace")
        args = ()
        if "/" not in exe or exe.rsplit("/", 1)[-1].lower().startswith("python"):
            # proc_pidpath refuses some apps' processes (Firefox): the command line still has
            # the program path, and a Python process's script says whose it is.
            path_arg, args = _process_args(lib, pid)
            if "/" not in exe and path_arg.startswith("/"):
                exe = path_arg
        yield pid, info[1], info[9], exe, usage[9], args


_ARGS_BUF = None


def _process_args(lib, pid):
    """(program path, arguments) of one process from KERN_PROCARGS2; ("", ()) when macOS will
    not say. The buffer is argc, the program path, padding, argc arguments, then the
    environment, which is never read."""
    global _ARGS_BUF
    try:
        if _ARGS_BUF is None:
            _ARGS_BUF = ctypes.create_string_buffer(1 << 18)
        mib = (ctypes.c_int * 3)(1, 49, pid)  # CTL_KERN, KERN_PROCARGS2
        size = ctypes.c_size_t(len(_ARGS_BUF))
        if lib.sysctl(mib, 3, _ARGS_BUF, ctypes.byref(size), None, 0) or size.value <= 4:
            return "", ()
        return _parse_procargs(_ARGS_BUF.raw[:size.value])
    except Exception:                                      # noqa: BLE001
        return "", ()


def _parse_procargs(raw):
    argc = int.from_bytes(raw[:4], sys.byteorder)
    path, _, rest = raw[4:].partition(b"\0")
    rest = rest.lstrip(b"\0")
    args = rest.split(b"\0")[:max(0, argc)] if argc > 0 else []
    decode = lambda b: b.decode("utf-8", "replace")
    return decode(path), tuple(decode(a) for a in args)


def _is_phosphene_copy(exe, args):
    """A Python process whose interpreter or script lives in a Phosphene folder: another Studio,
    a Pro worker or a helper. It is Phosphene to the user, never "python3.11"."""
    if not exe.rsplit("/", 1)[-1].lower().startswith("python"):
        return False
    args = tuple(args)
    # A venv interpreter resolves to a shared uv Python: the path it was started as (argv[0])
    # is what names the install.
    started = args[0] if args else ""
    script = next((a for a in args[1:] if not a.startswith("-")), "")
    if script.rsplit("/", 1)[-1] == "mlx_ltx_panel.py":
        return True
    return any(part.lower().startswith("phosphene")
               for path in (exe, started, script) for part in path.split("/")[:-1])


def _group_footprints(rows, studio_pid, uid):
    """Fold Studio's child tree first, then nested helper bundles."""
    rows = [tuple(row) + ((),) * (6 - len(row)) for row in rows]
    children = {}
    parents = {}
    paths = {}
    roots = [studio_pid]
    for pid, parent, user, exe, _, args in rows:
        children.setdefault(parent, []).append(pid)
        parents[pid] = parent
        if "/" in exe:
            paths[pid] = exe
        # Every Phosphene process takes its children along (another Studio's renders).
        if user == uid and ("/Phosphene.app/" in exe or _is_phosphene_copy(exe, args)):
            roots.append(pid)
    owned = set()
    todo = roots
    while todo:
        pid = todo.pop()
        if pid not in owned:
            owned.add(pid)
            todo.extend(children.get(pid, ()))
    apps = {}
    studio = 0
    for pid, parent, user, exe, size, args in rows:
        if user != uid or not exe:
            continue
        if "/" not in exe:
            # macOS gave only the short process name (a sandboxed helper such as Firefox's
            # plugin-container): count it with the nearest app it was started from.
            # A shell or launcher in between has a path but no app: keep climbing.
            up, hops = parent, 0
            while up in parents and ".app/" not in paths.get(up, "") and hops < 8:
                up, hops = parents[up], hops + 1
            if ".app/" in paths.get(up, ""):
                exe = paths[up]
        root, sep, _ = exe.partition(".app/")
        name = root.rsplit("/", 1)[-1]
        if pid in owned or (sep and name == "Phosphene") or _is_phosphene_copy(exe, args):
            studio += size
            continue
        if (not name or exe.startswith(("/System/Library/", "/usr/libexec/", "/usr/sbin/"))
                or (not sep and (".xpc/" in exe or ".framework/" in exe))):
            continue
        # Only foreground app bundles are candidates for a close suggestion.
        # In particular never suggest the launcher, the shell or a daemon.
        bundle = root + ".app" if sep else ""
        candidate = bool(bundle and not bundle.startswith("/Library/")
                         and name.lower() not in {"pinokio", "finder", "dock", "systemuiserver",
                                                 "loginwindow", "terminal", "iterm", "iterm2"})
        key = (name, bundle, candidate)
        apps[key] = apps.get(key, 0) + size
    return studio, sorted(apps.items(), key=lambda item: -item[1])


def _memory_capacity(lib):
    """Same available-page fallback as available_bytes, without subprocesses."""
    total, percent, _ = _read_macos_memorystatus()
    stats = (ctypes.c_uint32 * 64)()
    count = ctypes.c_uint32(len(stats))
    host = lib.mach_host_self()
    try:
        if lib.host_statistics64(host, 4, stats, ctypes.byref(count)) or count.value < 24:
            return None
    finally:
        lib.mach_port_deallocate(ctypes.c_uint32.in_dll(lib, "mach_task_self_"), host)
    page = os.sysconf("SC_PAGE_SIZE")
    if not total:
        return None
    free = (total * percent // 100 if percent is not None and 0 <= percent <= 100
            else (stats[0] + stats[2] + stats[22] + stats[23]) * page)
    if 0 <= free <= total:
        return total, free, stats[3] * page
    return None


def _swap_used(lib):
    """Swap in use on disk (vm.swapusage, struct xsw_usage), 0 when unreadable."""
    try:
        usage = (ctypes.c_uint64 * 4)()
        size = ctypes.c_size_t(ctypes.sizeof(usage))
        if lib.sysctlbyname(b"vm.swapusage", usage, ctypes.byref(size), None, 0):
            return 0
        return int(usage[2])
    except Exception:                                      # noqa: BLE001
        return 0


def _read_memory_view():
    lib = _get_libsystem()
    if not IS_MAC or lib is None:
        return None
    capacity = _memory_capacity(lib)
    if not capacity:
        return None
    total, free, _wired = capacity
    studio, apps = _group_footprints(_process_footprints(lib), os.getpid(), os.getuid())
    if not studio or not 0 <= free <= total:
        return None
    # Footprint includes compressed pages. Keep the actual app readings
    # separate from the proportional drawing when they overlap reclaimable RAM.
    other = sum(size for _, size in apps[5:])
    # macOS is what the apps do not explain. Wired memory is not used here: an app's
    # GPU buffers are wired and already in its footprint, so a render was counted twice
    # (a 64 GB Mac read about 130 GB while swapping).
    system = max(0, total - free - studio - sum(size for _, size in apps))
    return dict(total=total, free=free, studio=studio, system=system, other=other, swap=_swap_used(lib),
                candidates=[(name, size) for (name, _, close), size in apps if close],
                apps=[dict(name=name, size=size, close=close, bundle=bundle)
                      for (name, bundle, close), size in apps[:5]])


_view_lock = threading.Lock()
_view_at = -math.inf
_view_data = None


def local_memory_view():
    """One sample across all tabs, including failed attempts. Never log errors."""
    global _view_at, _view_data
    with _view_lock:
        if time.monotonic() - _view_at >= 3:
            try:
                _view_data = _read_memory_view()
            except Exception:
                _view_data = None
            _view_at = time.monotonic()
        return _view_data
