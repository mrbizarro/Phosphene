"""Closed-vocabulary execution receipts; never accept request-provided labels."""
import math

ITEMS = ("h3_m5_a1", "h3_m5_b1", "h3_m4_c1", "h3_pro_d1", "h3_pro_sa1", "h3_pro_vd12")
PREFIXES = {"PHOS_M5_ACCEL": "m5_accel", "PHOS_M5_ATTEMPT": "m5_accel_attempted",
            "PHOS_M5_FALLBACK": "m5_accel_fallback"}
OOM_ERROR_CLASSES = frozenset({"metal_oom"})
BYTES_PER_GB = 1_000_000_000.0
BYTES_PER_GIB = float(1024 ** 3)
GB_TO_GIB = BYTES_PER_GB / BYTES_PER_GIB
MEMORY_GIB_MAX = 4096
MEMORY_PROP_KEYS = frozenset({"peak_mem_gib", "min_avail_gib", "oom"})
H3_PROFILE_REASONS = frozenset({
    "not_installed",
    "not_available_yet",
    "engine_outdated",
    "pro_setup",
    "ram",
    "memory_avail",
    "pressure_level",
    "memory_unknown",
    "low_memory",
    "opted_out",
    "speed_best",
    "speed_turbo",
    "speed_flex",
    "speed_flex_turbo",
    "speed_not_flex_turbo",
    "speed_conflict",
    "steps_pin",
    "user_lora",
    "references",
    "reference_image",
    "mode",
    "cell",
    "length",
    "geometry",
    "pack_incompatible",
    "size_mismatch",
    "notice_missing",
    "missing_notice",
    "notice_mismatch",
    "not_file",
    "sha256_mismatch",
    "stale_cache",
    "verify_failed",
    "launch_failed",
    "fallback",
    "out_of_memory",
    "other",
})


def clean(value):
    return sorted({x for x in value if isinstance(x, str) and x in ITEMS}) if isinstance(value, (list, tuple)) else []


def consume(job, line):
    parts = line.strip().split()
    if len(parts) != 2 or parts[0] not in PREFIXES or parts[1] not in ITEMS:
        return False
    key = PREFIXES[parts[0]]
    job[key] = clean(clean(job.get(key)) + [parts[1]])
    return True


def properties(job):
    return {key: clean(job.get(key)) for key in PREFIXES.values()}


def finite_gib(value, *, allow_zero=False, decimal_gb=False):
    """Validate and normalize a numeric memory measurement to GiB. Never throws."""
    try:
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            return None
        # Bound integers before float() so huge JSON integers (e.g. 10**400) never raise OverflowError.
        raw_max = int(MEMORY_GIB_MAX / GB_TO_GIB) + 1 if decimal_gb else MEMORY_GIB_MAX
        if isinstance(value, int):
            if value < 0 or (not allow_zero and value == 0) or value > raw_max:
                return None
            num = float(value)
        else:
            num = float(value)
            if not math.isfinite(num) or num < 0 or (not allow_zero and num == 0) or num > raw_max:
                return None
        gib = num * GB_TO_GIB if decimal_gb else num
        if not math.isfinite(gib) or gib > MEMORY_GIB_MAX:
            return None
        if gib < 0 or (not allow_zero and gib == 0):
            return None
        return gib
    except Exception:
        return None


def decimal_gb_to_gib(value, *, allow_zero=False):
    """Convert a decimal-GB memory measurement (bytes / 1e9) to GiB. Never throws."""
    return finite_gib(value, allow_zero=allow_zero, decimal_gb=True)


def _round_gib(value, *, minimum=0):
    return max(minimum, int(math.floor(value + 0.5)))


def peak_gib_from_metrics(data):
    """Extract the highest measured MLX allocator peak (GiB) from an engine metrics dict.

    Converts decimal-GB keys (peak_gb, peak_mlx_gb, mlx_peak_gb) to GiB without premature rounding.
    Reads only measured peak fields (never predicted `memory_plan` / `settings` budgets). Never throws."""
    try:
        if not isinstance(data, dict):
            return None
        found = []
        for key in ("peak_gib", "mlx_peak_gib"):
            gib = finite_gib(data.get(key))
            if gib is not None:
                found.append(gib)
        for key in ("peak_gb", "peak_mlx_gb", "mlx_peak_gb"):
            gib = decimal_gb_to_gib(data.get(key))
            if gib is not None:
                found.append(gib)
        phases = data.get("phases")
        if isinstance(phases, list):
            for item in phases:
                if not isinstance(item, dict):
                    continue
                gib = finite_gib(item.get("peak_gib"))
                if gib is not None:
                    found.append(gib)
                for key in ("peak_gb", "peak_mlx_gb"):
                    gib = decimal_gb_to_gib(item.get(key))
                    if gib is not None:
                        found.append(gib)
        return max(found) if found else None
    except Exception:
        return None


def min_avail_gib_from_metrics(data):
    """Extract already-sampled lowest available system memory (GiB) from an engine metrics/sidecar dict.

    Never throws."""
    try:
        if not isinstance(data, dict):
            return None
        candidates = [
            (data.get("min_available_gib"), False),
            (data.get("min_avail_gib"), False),
            (data.get("min_available_gb"), True),
            (data.get("min_avail_gb"), True),
        ]
        guard = data.get("guard")
        if isinstance(guard, dict):
            candidates.extend([
                (guard.get("min_available_gib"), False),
                (guard.get("min_avail_gib"), False),
                (guard.get("min_available_gb"), True),
                (guard.get("min_avail_gb"), True),
            ])
        for raw, is_decimal_gb in candidates:
            gib = finite_gib(raw, allow_zero=True, decimal_gb=is_decimal_gb)
            if gib is not None:
                return gib
        return None
    except Exception:
        return None


def memory_properties(job):
    """Whole-GiB peak memory and min available memory from server-stamped job metrics only.

    Never reads `job["params"]`; omits fields when the engine did not measure them. Never throws."""
    try:
        if not isinstance(job, dict):
            return {}
        out = {}
        peak = finite_gib(job.get("peak_mem_gib"))
        if peak is None:
            # LTX WarmHelper also stamps its GiB peak under `mlx_peak_gb` for support_diagnostics.py.
            peak = finite_gib(job.get("mlx_peak_gb"))
        if peak is not None:
            out["peak_mem_gib"] = _round_gib(peak, minimum=1)
        min_avail = finite_gib(job.get("min_avail_gib"), allow_zero=True)
        if min_avail is not None:
            out["min_avail_gib"] = _round_gib(min_avail, minimum=0)
        return out
    except Exception:
        return {}


def is_oom_failure(error_class, crash_line=None, train_error=None):
    """True only when failure evidence is explicit OOM (Metal OOM or train OOM).

    Ambiguous kills (plain SIGKILL / oom_jetsam, helper_exit) return False so `oom` is omitted."""
    try:
        return bool(
            error_class in OOM_ERROR_CLASSES
            or crash_line == "gpu_oom"
            or train_error == "oom"
        )
    except Exception:
        return False


def clean_memory_prop(key, value):
    """Defense-in-depth validator for outgoing receipt memory / OOM properties. Never throws."""
    try:
        if key == "peak_mem_gib":
            return value if isinstance(value, int) and not isinstance(value, bool) and 1 <= value <= MEMORY_GIB_MAX else None
        if key == "min_avail_gib":
            return value if isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= MEMORY_GIB_MAX else None
        if key == "oom":
            return True if value is True else None
        return None
    except Exception:
        return None


def clean_h3_profile_reason(value):
    """Closed-vocabulary validator for Pro H3 High ordinary-path admission reason codes. Never throws."""
    try:
        if not isinstance(value, str):
            return None
        code = value.strip()
        return code if code in H3_PROFILE_REASONS else None
    except Exception:
        return None


def timing_properties(job, chip, engine):
    """Five-second wall times for the H3 speed trial, including its off arm.

    M5/M6 (items a1/b1) and M4 Max (item c1). Other chips stay coarse."""
    import re
    if engine != "h3" or not re.fullmatch(r"M[56](?: (?:Pro|Max|Ultra))?|M4 Max", chip or ""):
        return {}
    result = {"m5_trial_schema": 1}
    value = job.get("elapsed_sec")
    if isinstance(value, bool):
        return result
    try:
        seconds = float(value)
    except (ValueError, TypeError):
        return result
    if math.isfinite(seconds) and 0 < seconds <= 86400:
        result["wall_sec_fine"] = max(5, int(math.floor(seconds / 5 + .5)) * 5)
    return result


def retry_free(job, *, routed, returncode, gpu_error=False):
    """One fresh Free attempt for an accelerated job, never for a viewer stop."""
    if (not routed or job.get("h3_speed_retried_free") or returncode == 75
            or job.get("cancel_requested") or job.get("stop_after_part")
            or (returncode == 0 and not gpu_error)):
        return False
    job["h3_speed_retried_free"] = True
    # Failed acceleration must not be attributed to the successful Free clip.
    job["m5_accel_fallback"] = clean(clean(job.get("m5_accel_fallback"))
                                     + clean(job.get("m5_accel_attempted")))
    job.pop("m5_accel", None)
    return True
