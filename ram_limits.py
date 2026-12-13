"""Read the Studio's local RAM policy once per process. No model imports."""
import json
import math
import sys
from pathlib import Path

TABLE = Path(__file__).with_suffix(".json")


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
