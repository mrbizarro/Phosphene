"""pro_speed.py - what Pro really saves on THIS Mac, for the Pro window's "On your Mac" block.

The numbers are not ours to type. The website publishes them at deploy time:

    https://phosphene.video/data/pro-speed.json   (contract v1, staging/pro-sell/SHARED.md)
    {"v": 1, "generated": ISO, "release": "5.0.x", "note": "...",
     "rows": [{"chip": "M1 Max", "ram": 64, "perk": "ltx-faster", "setting": "LTX-2.5 Balanced, 5 s, 576p",
               "free_s": 330, "pro_s": 245, "kind": "measured|estimate", "macs": 38, "renders": 492}],
     "conditions": {"<perk>": {"min_ram_gb": 16, "mac_app_only": false, "applies_when": "plain text"}},
     "totals": {"macs": 1106}}     # optional: the Macs in the speed measurements (the pricing page's proof row)

`measured` = Pro renders of that chip and memory were really timed; `estimate` = the fleet's Free median
divided by a measured Pro ratio. The site leaves out every row where the perk does not run.

This module only filters, and it filters hard, because a Pro saving shown to someone whose Mac will not get
it is the one thing the window must never do:

- the row's chip AND memory must be this Mac's exactly (an M4 Max 36 GB row says nothing about 48 GB);
- the perk must be in pro_perks.json and released in a version no newer than this Studio (`since`);
- this Mac must meet the perk's memory floor and install kind, taking the STRICTER of the site file's
  `conditions`, pro_perks.json (`min_ram_gb`, `mac_app_only`, `applies_when`) and MAC_APP_ONLY_IN_CODE;
- Pro must be quicker than Free in the row (free_s > pro_s > 0).

No row survives: nothing is shown for that perk. No file at all: the block hides. Sources, in order: a fresh
cached copy (state/pro-speed.json, under REFRESH_SEC old), the live file, an older cached copy (under
STALE_SEC), the copy bundled in the release (assets/pro/pro-speed.json, refreshed by
scripts/fetch_pro_speed.py when a release is built). Pure and stdlib only; the network reader is passed in so
tests never touch the internet.
"""
from __future__ import annotations

import json
import re
import time
from pathlib import Path

URL = "https://phosphene.video/data/pro-speed.json"
STATS_URL = "https://phosphene.video/stats.json"
ROOT = Path(__file__).resolve().parent
BUNDLED = ROOT / "assets" / "pro" / "pro-speed.json"
REFRESH_SEC = 12 * 3600
STALE_SEC = 30 * 86400
FAIL_BACKOFF_SEC = 3600
MAX_BYTES = 2 * 1024 * 1024
MAX_ROWS = 6

# Install kind, from the code that decides it rather than from any data file. These speed-ups run inside the
# Pro pack's helper, which only the Mac app carries: `_ltx_speedup_ask` in mlx_ltx_panel.py returns None
# outside the Mac app, so `ltx_speedup_status()["offered"]` is False on Pinokio, and Fast draft and the
# Standard speed-up go through the same gate (`ltx_speedup_decide`). The H3 speed-up is the Mac app's H3 lane
# (Pinokio members get Faster Flex Turbo instead). A data file may add a perk here; it can never take one out.
MAC_APP_ONLY_IN_CODE = frozenset({"ltx-faster", "ltx-fast-draft", "ltx-standard", "h3-faster"})

_CHIP_RE = re.compile(r"\bM(\d+)(?:\s+(Pro|Max|Ultra))?\b", re.I)
_KINDS = ("measured", "estimate")


def chip_class(brand: str) -> str:
    """'Apple M4 Max' -> 'M4 Max'; '' for anything that is not an Apple M chip."""
    m = _CHIP_RE.search(str(brand or ""))
    if not m:
        return ""
    return f"M{m.group(1)}" + (f" {m.group(2).title()}" if m.group(2) else "")


def _num(v) -> float | None:
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return None
    return float(v) if v == v and v not in (float("inf"), float("-inf")) else None


def validate(doc) -> dict | None:
    """The document if it is a v1 pro-speed file with a rows list, else None. Bad rows are dropped, not fatal."""
    if not isinstance(doc, dict) or doc.get("v") != 1 or not isinstance(doc.get("rows"), list):
        return None
    rows = []
    for r in doc["rows"]:
        if not isinstance(r, dict):
            continue
        chip, perk, setting = r.get("chip"), r.get("perk"), r.get("setting")
        ram, free_s, pro_s = _num(r.get("ram")), _num(r.get("free_s")), _num(r.get("pro_s"))
        if not (isinstance(chip, str) and chip_class(chip) == chip.strip() and isinstance(perk, str) and perk
                and isinstance(setting, str) and setting.strip() and ram and ram > 0
                and free_s and pro_s and free_s > pro_s > 0 and r.get("kind") in _KINDS):
            continue
        macs, renders = _num(r.get("macs")), _num(r.get("renders"))
        rows.append({"chip": chip.strip(), "ram": int(round(ram)), "perk": perk, "setting": setting.strip()[:80],
                     "free_s": free_s, "pro_s": pro_s, "kind": r["kind"],
                     "macs": int(macs) if macs and macs >= 1 else 0,
                     "renders": int(renders) if renders and renders >= 1 else 0})
    cond = doc.get("conditions") if isinstance(doc.get("conditions"), dict) else {}
    totals = doc.get("totals") if isinstance(doc.get("totals"), dict) else {}
    tm = _num(totals.get("macs"))
    return {"v": 1, "generated": str(doc.get("generated") or "")[:40], "release": str(doc.get("release") or "")[:20],
            "rows": rows, "conditions": {k: v for k, v in cond.items() if isinstance(k, str) and isinstance(v, dict)},
            "totals": {"macs": int(tm)} if tm and tm >= 1 else {},
            # A hand-made preview file (note "SAMPLE ...") stays marked, so a test panel can label it on screen.
            "sample": str(doc.get("note") or "").startswith("SAMPLE")}


def _ver(s) -> tuple:
    try:
        return tuple(int(x) for x in str(s).strip().split("."))
    except ValueError:
        return ()


def released_by(perk: dict, version: str) -> bool:
    """Shipped as a Pro perk in a Studio no newer than `version` (pro_perks.json `since`).
    since=null or free_since set is not a shipped Pro perk."""
    if isinstance(perk.get("free_since"), str) and perk["free_since"].strip():
        return False
    since = _ver(perk.get("since")) if isinstance(perk.get("since"), str) else ()
    have = _ver(version)
    return bool(since and have and since <= have)


def conditions(perk_id: str, perk: dict | None, doc: dict | None) -> dict:
    """The stricter of the site file's conditions, pro_perks.json and the code's own install rule."""
    site = ((doc or {}).get("conditions") or {}).get(perk_id) or {}
    p = perk or {}
    floors = [v for v in (_num(site.get("min_ram_gb")), _num(p.get("min_ram_gb"))) if v]
    applies = p.get("applies_when") if isinstance(p.get("applies_when"), str) and p.get("applies_when").strip() \
        else site.get("applies_when") if isinstance(site.get("applies_when"), str) else ""
    return {"min_ram_gb": max(floors) if floors else 0,
            "mac_app_only": bool(site.get("mac_app_only") is True or p.get("mac_app_only") is True
                                 or perk_id in MAC_APP_ONLY_IN_CODE),
            "applies_when": (applies or "").strip()[:300]}


def rows_for_mac(doc: dict | None, perks: list[dict], chip: str, ram_gb: float, mac_app: bool,
                 version: str, name_of=None) -> list[dict]:
    """The rows this Mac really gets, biggest saving first, at most MAX_ROWS. Empty when unsure."""
    if not doc or not chip or not ram_gb:
        return []
    ram = int(round(float(ram_gb)))
    by_id = {p.get("id"): p for p in perks if isinstance(p, dict) and p.get("id")}
    out = []
    for r in doc.get("rows") or []:
        if r["chip"] != chip or r["ram"] != ram:
            continue
        perk = by_id.get(r["perk"])
        if not perk or not released_by(perk, version):
            continue
        c = conditions(r["perk"], perk, doc)
        if ram < c["min_ram_gb"] or (c["mac_app_only"] and not mac_app):
            continue
        out.append({**r, "name": (name_of(perk) if name_of else perk.get("name")) or r["perk"],
                    "applies_when": c["applies_when"],
                    "saved_s": r["free_s"] - r["pro_s"]})
    out.sort(key=lambda x: -x["saved_s"])
    return out[:MAX_ROWS]


def asterisk_macs(rows: list[dict]) -> int:
    """{macs} for the asterisk line ("real renders from {macs} Macs like yours"): the smallest count among the
    shown fleet-estimate rows, so it is never overstated. 0 = no estimate row: the page says "measured" instead."""
    counts = [r["macs"] for r in rows if r.get("macs") and r.get("kind") == "estimate"]
    return min(counts) if counts else 0


# ---- the Pro window's value half (v2, 28 Nov 2026): measured pairs straight from pro_perks.json ----------
# Mr. Bizarro: plans first, then how much faster LTX is, how much faster Hailuo H3 is, what is coming next in Pro,
# what only Pro has and the iPhone app. Picture-model perks stay on the website's list, not in the window.
VALUE_GROUPS = {"ltx": ("ltx-faster", "ltx-fast-draft"), "h3": ("h3-faster",)}
# Hailuo H3's two Pro drafts (owner, 28 Nov 2026: "you should have both options"), shown side by side in the
# Hailuo H3 card, each with its own status: the ~2-minute Fast draft and the ~1-minute Ultra-fast draft.
H3_DRAFTS = ("h3-fast-draft", "h3-quick-draft")
# The measured row a perk's pair is read from when it has several (same take first, then the 64 GB lab run).
_ROW_ORDER = ("speedup", "resident")


def _is_picture_perk(perk: dict) -> bool:
    pid = str(perk.get("id") or "")
    return "image" in pid or pid.startswith("ph3-")


def measured_pair(perk: dict | None) -> dict | None:
    """{free_s, pro_s, machine} from a perk's measured rows, or None when it has no Free/Pro pair."""
    m = (perk or {}).get("measured")
    if not isinstance(m, dict) or not isinstance(m.get("rows"), dict):
        return None
    rows = m["rows"]
    pick = rows if (_num(rows.get("free_s")) and _num(rows.get("pro_s"))) else None
    for key in _ROW_ORDER:
        if pick is None and isinstance(rows.get(key), dict) and _num(rows[key].get("free_s")) and _num(rows[key].get("pro_s")):
            pick = rows[key]
    if pick is None:
        return None
    free_s, pro_s = _num(pick["free_s"]), _num(pick["pro_s"])
    if not (free_s > pro_s > 0):
        return None
    where = pick.get("where") if isinstance(pick.get("where"), str) else ""
    machine = where.split(",")[0].strip() if where else str(m.get("machine") or "")
    return {"free_s": free_s, "pro_s": pro_s, "machine": machine}


def value_block(perks: list[dict], version: str, doc: dict | None = None, name_of=None) -> dict:
    """What the window's value half shows: released speed-ups by engine, and the video speed-ups coming next.

    A released perk is shown only with a measured Free/Pro pair; a coming one (since=null) is marked coming and
    carries its lab pair when it has one. Picture-model perks are left out."""
    by_id = {p.get("id"): p for p in perks if isinstance(p, dict) and p.get("id")}
    name = (lambda p: (name_of(p) if name_of else p.get("name")) or p.get("id"))

    def item(p: dict) -> dict:
        return {"id": p["id"], "name": name(p), **(measured_pair(p) or {}), **conditions(p["id"], p, doc)}

    out = {k: [item(by_id[i]) for i in ids if i in by_id and released_by(by_id[i], version) and measured_pair(by_id[i])]
           for k, ids in VALUE_GROUPS.items()}
    out["h3_drafts"] = [draft_item(by_id[i], version, name(by_id[i]), doc)
                        for i in H3_DRAFTS if i in by_id and not by_id[i].get("free_since")]
    out["coming"] = [item(p) for p in perks
                     if p.get("kind") == "speed-up" and not released_by(p, version)
                     and not p.get("free_since") and not _is_picture_perk(p)
                     and p.get("id") not in H3_DRAFTS]
    return out


def draft_item(p: dict, version: str, name: str, doc: dict | None = None) -> dict:
    """One Hailuo H3 draft for the window: its name, shipped or coming, its measured 5-second time (pro_s, and
    free_s when the same clip was timed on Free) and where that was measured. No measured time, no number."""
    m = p.get("measured") if isinstance(p.get("measured"), dict) else {}
    rows = m.get("rows") if isinstance(m.get("rows"), dict) else {}
    pair = measured_pair(p) or {}
    pro_s = pair.get("pro_s") or _num(rows.get("pro_s"))
    return {"id": p["id"], "name": name, "released": released_by(p, version),
            "pro_s": pro_s if pro_s and pro_s > 0 else None, "free_s": pair.get("free_s"),
            "machine": pair.get("machine") or str(m.get("machine") or ""), **conditions(p["id"], p, doc)}


# ---- reading the file: cache, live, bundled ------------------------------------------------------------

def _read_json(path: Path):
    try:
        if path.is_file() and path.stat().st_size <= MAX_BYTES:
            return json.loads(path.read_text("utf-8"))
    except (OSError, ValueError):
        pass
    return None


def http_get_json(url: str, timeout: float = 4.0):
    """GET a JSON document from phosphene.video; None on any failure."""
    import urllib.request
    req = urllib.request.Request(url, headers={"Accept": "application/json", "User-Agent": "phosphene-studio"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read(MAX_BYTES).decode("utf-8", "replace"))
    except Exception:  # noqa: BLE001 - offline, 404, bad JSON: the caller falls back
        return None


class Source:
    """One remote JSON file with a cached copy in the state folder and an optional bundled copy."""

    def __init__(self, url: str, cache: Path, bundled: Path | None, check=validate):
        self.url, self.cache, self.bundled, self.check = url, Path(cache), bundled, check
        self._failed_at = 0.0

    def get(self, online: bool, fetch=http_get_json, now: float | None = None) -> tuple[dict | None, str]:
        """(document, where it came from: live | cached | bundled | none)."""
        now = time.time() if now is None else now
        cached = self.check(_read_json(self.cache))
        try:
            age = now - self.cache.stat().st_mtime if cached else None
        except OSError:
            age = None
        if cached and age is not None and age < REFRESH_SEC:
            return cached, "cached"
        if online and now - self._failed_at >= FAIL_BACKOFF_SEC:
            live = self.check(fetch(self.url))
            if live:
                try:
                    self.cache.parent.mkdir(parents=True, exist_ok=True)
                    tmp = self.cache.with_suffix(".tmp")
                    tmp.write_text(json.dumps(live), "utf-8")
                    tmp.replace(self.cache)
                except OSError:
                    pass
                return live, "live"
            self._failed_at = now
        if cached and age is not None and age < STALE_SEC:
            return cached, "cached"
        if self.bundled is not None:
            b = self.check(_read_json(self.bundled))
            if b:
                return b, "bundled"
        return None, "none"


def validate_stats(doc) -> dict | None:
    """phosphene.video/stats.json: only the real render total is kept."""
    r = (doc or {}).get("renders") if isinstance(doc, dict) else None
    n = _num((r or {}).get("renders")) if isinstance(r, dict) else None
    return {"renders": int(n)} if n and n >= 1 else None
