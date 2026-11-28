"""Install sizes, from ONE manifest (install_components.json).

The installers, the first-run chooser and the size report all read the same
per-component numbers, so a split download (a part fetched only when a mode
needs it, a source removed after the compact engine is built) changes one file
and every screen agrees. Pure data: nothing here touches the network or disk
beyond reading the manifest.

    totals("h3_video")                 -> today's sizes for a fresh install
    totals("h3_video", have={"h3_text"})  -> what is still to fetch / keep
    totals("h3_video", stage="before")    -> the 5.0.31 install, for the report
"""
from __future__ import annotations

import json
from pathlib import Path

MANIFEST = Path(__file__).resolve().with_name("install_components.json")
_CACHE: dict = {}


def load(path: Path | None = None) -> dict:
    p = Path(path or MANIFEST)
    key = (str(p), p.stat().st_mtime_ns)
    if key not in _CACHE:
        _CACHE.clear()
        _CACHE[key] = json.loads(p.read_text(encoding="utf-8"))
    return _CACHE[key]


def component(cid: str, manifest: dict | None = None) -> dict:
    return (manifest or load())["components"][cid]


def install_plan(kind: str, stage: str = "after", manifest: dict | None = None) -> dict:
    """{"needs": [...], "build_only": [...], "on_first_use": [...]} for one install type."""
    m = manifest or load()
    spec = m["installs"][kind][stage]
    return {"needs": list(spec.get("needs", ())),
            "build_only": list(spec.get("build_only", ())),
            "on_first_use": list(spec.get("on_first_use", ()))}


def totals(kind: str, have=(), stage: str = "after", retire_source: bool = True,
           manifest: dict | None = None) -> dict:
    """Bytes for one install type.

    download_bytes  what goes over the network (build-only sources included:
                    they must arrive before the compact engine can be built)
    kept_bytes      what stays on disk afterwards; a build-only source counts
                    only when the user keeps it (retire_source=False)
    peak_disk_bytes the most the install needs at once: kept + source while
                    building + the largest file being converted
    on_first_use_bytes  fetched later, only if the user picks that mode
    `have` = component ids already on this Mac (they cost nothing)."""
    m = manifest or load()
    plan = install_plan(kind, stage, m)
    have = set(have)
    comps = m["components"]

    def dl(cid):
        return 0 if cid in have else int(comps[cid]["download_bytes"])

    def disk(cid):
        return 0 if cid in have else int(comps[cid]["disk_bytes"])

    needs, build_only = plan["needs"], plan["build_only"]
    # A compact engine already on the Mac needs no source to build it.
    sources = [s for s in build_only
               if any(comps[n].get("built_from") == s and n not in have for n in needs)]
    download = sum(dl(c) for c in needs) + sum(dl(s) for s in sources)
    kept = sum(disk(c) for c in needs) + (0 if retire_source else sum(disk(s) for s in sources))
    transient = max([int(comps[c].get("transient_bytes", 0)) for c in needs if c not in have] or [0])
    peak = sum(disk(c) for c in needs) + sum(disk(s) for s in sources) + transient
    later = sum(dl(c) for c in plan["on_first_use"])
    return {"kind": kind, "stage": stage, "download_bytes": download, "kept_bytes": kept,
            "peak_disk_bytes": peak, "on_first_use_bytes": later,
            "components": needs, "build_only": sources, "on_first_use": plan["on_first_use"],
            "exact": all(comps[c].get("exact", True) for c in needs + sources)}


def size_table(manifest: dict | None = None) -> list[dict]:
    """Before/after rows for every install type (the report and the chooser)."""
    m = manifest or load()
    rows = []
    for kind, spec in m["installs"].items():
        before = totals(kind, stage="before", retire_source=False, manifest=m)
        after = totals(kind, stage="after", manifest=m)
        rows.append({"kind": kind, "label": spec["label"],
                     "before_download": before["download_bytes"], "before_kept": before["kept_bytes"],
                     "after_download": after["download_bytes"], "after_kept": after["kept_bytes"],
                     "after_on_first_use": after["on_first_use_bytes"], "exact": after["exact"]})
    return rows


if __name__ == "__main__":
    for r in size_table():
        print(f"{r['label']:24} download {r['before_download']/1e9:7.2f} -> {r['after_download']/1e9:7.2f} GB"
              f"   kept {r['before_kept']/1e9:7.2f} -> {r['after_kept']/1e9:7.2f} GB"
              f"   later {r['after_on_first_use']/1e9:5.2f} GB{'' if r['exact'] else '  (estimate)'}")
