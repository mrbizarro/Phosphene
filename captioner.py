"""Which Gemma 3 picture captioner this Mac runs (Train Character auto-caption, Agent mode).

Two captioners share one code path (mlx_vlm, Gemma 3 vision):

    gemma12b   gemma-3-12b-it-4bit   the one that has always shipped, best captions
    gemma4b    gemma-3-4b-it-4bit    a smaller one for Macs the 12B does not fit

Nothing here knows a Mac size. Each captioner has a row in ram_limits.json
(`caption.gemma12b`, `caption.gemma4b`) whose `min_ram_gb` is the smallest Mac
the rig measured it on, and whose `basis` is the receipt (`receipt:<ledger id>`).
`pick()` takes the best captioner whose row the Mac meets and, when none does
(an 8 GB Mac, which the rig cannot imitate), the smallest one anyway: untested
is not blocked.

No model imports at module level, so the Panel and the tests can read it cheaply.
"""
from __future__ import annotations

import os
from pathlib import Path

import ram_limits

#: best quality first. `limit` is the ram_limits.json row id.
CANDIDATES = (
    {"id": "gemma12b", "folder": "gemma-3-12b-it-4bit",
     "repo": "mlx-community/gemma-3-12b-it-4bit", "limit": "caption.gemma12b"},
    {"id": "gemma4b", "folder": "gemma-3-4b-it-4bit",
     "repo": "mlx-community/gemma-3-4b-it-4bit", "limit": "caption.gemma4b"},
)

#: For a lab or a user who wants a specific one: PHOS_CAPTIONER=gemma12b|gemma4b.
FORCE_ENV = "PHOS_CAPTIONER"


def floor_gb(candidate: dict) -> float:
    return ram_limits.ram_limit(candidate["limit"])


def receipt(candidate: dict) -> str:
    """The ledger id behind the candidate's floor, e.g. 'ramc-fit-...'."""
    basis = ram_limits.LIMITS[candidate["limit"]]["basis"]
    return basis.partition(":")[2] if basis.startswith("receipt:") else ""


def by_id(cid: str) -> dict:
    for c in CANDIDATES:
        if c["id"] == cid:
            return c
    raise KeyError(cid)


def pick(ram_gb: float, forced: str | None = None) -> dict:
    """The captioner for a Mac with `ram_gb` GB (GiB as the app reports it)."""
    forced = forced if forced is not None else os.environ.get(FORCE_ENV, "").strip()
    if forced:
        return by_id(forced)
    for c in CANDIDATES:
        if ram_gb >= floor_gb(c):
            return c
    return CANDIDATES[-1]


def folder_for(candidate: dict, models_dir: str | os.PathLike) -> Path:
    return Path(models_dir) / candidate["folder"]


def choose(ram_gb: float, models_dir: str | os.PathLike, forced: str | None = None) -> dict:
    """pick() plus where it lives and whether it is installed:
    {"candidate", "path", "installed"}. When the best captioner for this Mac is not
    installed but a smaller one is, the installed one is used (a caption now beats a
    download first) and `wanted` names the one the Mac could have."""
    best = pick(ram_gb, forced)
    path = folder_for(best, models_dir)
    if (path / "config.json").is_file():
        return {"candidate": best, "path": path, "installed": True, "wanted": best}
    if not (forced if forced is not None else os.environ.get(FORCE_ENV, "").strip()):
        # Fall back only to a captioner the Mac also fits: a smaller one, never a bigger one.
        for c in CANDIDATES[CANDIDATES.index(best) + 1:]:
            p = folder_for(c, models_dir)
            if (p / "config.json").is_file():
                return {"candidate": c, "path": p, "installed": True, "wanted": best}
    return {"candidate": best, "path": path, "installed": False, "wanted": best}
