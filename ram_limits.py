"""Read the Studio's local RAM policy once per process. No model imports."""
import json
import math
import os
import sys
from pathlib import Path

TABLE = Path(__file__).with_suffix(".json")


def eight_gb_enabled() -> bool:
    """8 GB unlocks (LTX 640x384 up to 3 s m8-43/m8-45, Ideogram 4.6 1024 m8-47).
    On by default in 5.2.13 once full-step rig receipts landed; PHOS_8GB=0 disables."""
    raw = (os.environ.get("PHOS_8GB") or "").strip().lower()
    if raw in ("0", "false", "no", "off"):
        return False
    return True


def read_limits(path=TABLE):
    rows = {}
    for row in json.loads(path.read_text(encoding="utf-8"))["gates"]:
        key = row["id"]
        value = row["min_ram_gb"]
        basis = row["basis"]
        if (not key or key in rows or type(value) not in (int, float)
                or not math.isfinite(value) or value < 0
                or not all(row.get(k) for k in ("feature", "scope", "note", "kind"))
                or not (basis == "legacy" or (basis.startswith(("receipt:", "break:"))
                                              and basis.partition(":")[2].strip()))):
            raise ValueError(f"Invalid RAM policy for {key}")
        rows[key] = row
    return rows


LIMITS = read_limits()


def ram_limit(key):
    return LIMITS[key]["min_ram_gb"]


def ram_setting(key, name):
    return LIMITS[key]["settings"][name]


def measured(key, required):
    """Never apply the evidence for a lower floor to a higher job estimate."""
    return bool(key and ram_limit(key) == required
                and LIMITS[key]["basis"].startswith("receipt:"))


if __name__ == "__main__":
    # The shell installers use decimal GB for H3 and music, GiB for speech.
    print(" ".join(format(ram_limit(key), "g") for key in sys.argv[1:]))
