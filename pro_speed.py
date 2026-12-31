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

import datetime as _dt
import json
import os
import re
import time
from pathlib import Path
from zoneinfo import ZoneInfo

URL = "https://phosphene.video/data/pro-speed.json"
STATS_URL = "https://phosphene.video/stats.json"
PRICES_URL = "https://phosphene.video/data/prices.json"
PRICING_PAGE_URL = "https://phosphene.video/pricing/"
ROOT = Path(__file__).resolve().parent
BUNDLED = ROOT / "assets" / "pro" / "pro-speed.json"
REFRESH_SEC = 12 * 3600
STALE_SEC = 30 * 86400
PRICES_REFRESH_SEC = 3600
PRICES_STALE_SEC = 7 * 86400
PRICES_TIMEOUT_SEC = 2.5
FAIL_BACKOFF_SEC = 3600
MAX_BYTES = 2 * 1024 * 1024
MAX_ROWS = 6

# ---- Single price source (14 Dec 2026) ------------------------------------------------------------------
# Built-in fallback table read from phosphene-site src/data/site.ts + src/lib/price-change.ts:
# - Until 28 Dec 2026 23:59:59 UTC: today's live plans ($15/mo, $120/yr, $199 Founding 3-year;
#   China WeChat Pay: ¥668 1-year, ¥1,330 Founding).
# - From 29 Dec 2026 00:00:00 UTC onward: $19/mo, $149/yr, $299 Founding (same name and card, no seat cap; owner, 15 Dec 2026).
#   The post-29-Dec yuan amounts are the ones confirmed live by the site (prices.json, cnyConfirmed), so WeChat Pay
#   stays in sight in China when that file cannot be read in time. A later change needs its own confirmed amounts here.
PRICE_SWITCH_TZ = _dt.timezone.utc
PRICE_SWITCH_ISO = "2026-12-29T00:00:00Z"
PRICE_SWITCH_AT = _dt.datetime(2026, 12, 29, 0, 0, 0, tzinfo=PRICE_SWITCH_TZ).timestamp()

PRICES_BEFORE = {
    "phase": "before",
    "change_date": "2026-12-29",
    "valid_until": "2026-12-28",
    "currency": "USD",
    "monthly": 15,
    "yearly": 120,
    "three_year": 199,
    "three_year_years": 3,
    "three_year_kind": "founding",
    "founding_cny": 1330,
    "year_cny_wechat": 668,
    "cny_confirmed": True,
}

PRICES_AFTER = {
    "phase": "after",
    "change_date": "2026-12-29",
    "valid_until": None,
    "currency": "USD",
    "monthly": 19,
    "yearly": 149,
    "three_year": 299,
    "three_year_years": 3,
    "three_year_kind": "founding",
    "founding_cny": 2150,
    "year_cny_wechat": 1070,
    "cny_confirmed": True,
}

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
    rr = ((p.get("measured") or {}).get("rows") or {}).get("ram_range")
    rr_lo = _num(rr[0]) if isinstance(rr, list) and len(rr) == 2 else None
    rr_hi = _num(rr[1]) if isinstance(rr, list) and len(rr) == 2 else None
    p_min = _num(p.get("min_ram_gb")) if p.get("min_ram_gb") is not None else rr_lo
    floors = [v for v in (_num(site.get("min_ram_gb")), p_min) if v]
    applies = p.get("applies_when") if isinstance(p.get("applies_when"), str) and p.get("applies_when").strip() \
        else site.get("applies_when") if isinstance(site.get("applies_when"), str) else ""
    out = {"min_ram_gb": max(floors) if floors else 0,
           "mac_app_only": bool(site.get("mac_app_only") is True or p.get("mac_app_only") is True
                                or perk_id in MAC_APP_ONLY_IN_CODE),
           "applies_when": (applies or "").strip()[:300]}
    if rr_hi is not None and p.get("min_ram_gb") is None:
        out["max_ram_gb"] = rr_hi
    return out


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
        if ram < c["min_ram_gb"] or (c.get("max_ram_gb") is not None and ram > c["max_ram_gb"]) or (c["mac_app_only"] and not mac_app):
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


# ---- Public price data: live site fetch, cache, and UTC date-switched fallback ----------------

_ISO_DATE_RE = re.compile(r"^(\d{4})-(\d{2})-(\d{2})$")
_LD_JSON_RE = re.compile(
    r'<script[^>]+type=["\']application/ld\+json["\'][^>]*>(.*?)</script>',
    re.I | re.S,
)
_CHANGE_DATE_ATTR_RE = re.compile(r'data-price-change-date=["\'](\d{4}-\d{2}-\d{2})["\']')


def _pos_int(v) -> int | None:
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        n = float(v)
    elif isinstance(v, str):
        s = v.strip()
        if not s:
            return None
        try:
            n = float(s)
        except ValueError:
            return None
    else:
        return None
    if not (n == n and n > 0 and n < 1_000_000 and abs(n - round(n)) < 1e-6):
        return None
    return int(round(n))


def _iso_date(v) -> str | None:
    if not isinstance(v, str):
        return None
    s = v.strip()[:10]
    if not _ISO_DATE_RE.fullmatch(s):
        return None
    try:
        _dt.date.fromisoformat(s)
    except ValueError:
        return None
    return s


def _date_start_ts(iso_date: str | None) -> float | None:
    d = _iso_date(iso_date)
    if not d:
        return None
    y, m, day = (int(x) for x in d.split("-"))
    return _dt.datetime(y, m, day, 0, 0, 0, tzinfo=PRICE_SWITCH_TZ).timestamp()


def _date_after_ts(iso_date: str | None) -> float | None:
    d = _iso_date(iso_date)
    if not d:
        return None
    nxt = _dt.date.fromisoformat(d) + _dt.timedelta(days=1)
    return _dt.datetime(nxt.year, nxt.month, nxt.day, 0, 0, 0, tzinfo=PRICE_SWITCH_TZ).timestamp()


def price_now(now: float | None = None) -> float:
    """Current epoch timestamp, or PHOSPHENE_PRICE_NOW when set (tests / test-room clock override)."""
    if now is not None:
        return float(now)
    raw = (os.environ.get("PHOSPHENE_PRICE_NOW") or "").strip()
    if raw:
        try:
            return float(raw)
        except ValueError:
            pass
        if _ISO_DATE_RE.fullmatch(raw):
            ts = _date_start_ts(raw)
            if ts is not None:
                return ts
        try:
            dt = _dt.datetime.fromisoformat(raw.replace("Z", "+00:00"))
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=PRICE_SWITCH_TZ)
            return dt.timestamp()
        except ValueError:
            pass
    return time.time()


def enrich_prices(doc: dict, source: str) -> dict:
    """Compute derived per-month and yearly-saving amounts in one place."""
    monthly = int(doc["monthly"])
    yearly = int(doc["yearly"])
    three_year = int(doc["three_year"])
    years = int(doc.get("three_year_years") or 3)
    # Owner, 15 Dec 2026: Founding keeps its name after 29 Dec ($199 -> $299); never "Pro 3-Year Pass".
    kind = "founding"
    cny_confirmed = bool(doc.get("cny_confirmed"))
    founding_cny = _pos_int(doc.get("founding_cny")) if cny_confirmed else None
    year_cny = _pos_int(doc.get("year_cny_wechat")) if cny_confirmed else None
    if not (founding_cny and year_cny):
        cny_confirmed = False
        founding_cny = None
        year_cny = None
    return {
        "phase": "after" if doc.get("phase") == "after" else "before",
        "change_date": _iso_date(doc.get("change_date")) or "2026-12-29",
        "valid_until": _iso_date(doc.get("valid_until")),
        "switch_at": PRICE_SWITCH_ISO,
        "currency": "USD",
        "monthly": monthly,
        "yearly": yearly,
        "yearly_per_month": int(round(yearly / 12.0)),
        "yearly_save": max(0, monthly * 12 - yearly),
        "three_year": three_year,
        "three_year_years": years,
        "three_year_per_month": int(round(three_year / float(12 * years))),
        "three_year_kind": kind,
        "founding_cny": founding_cny,
        "year_cny_wechat": year_cny,
        "cny_confirmed": cny_confirmed,
        "source": source,
    }


def fallback_prices(now: float | None = None) -> dict:
    """Built-in date-switched fallback: today's prices through 28 Dec 23:59 UTC,
    $19/mo, $149/yr and $299 Founding from 29 Dec 00:00 UTC."""
    ts = price_now(now)
    base = PRICES_AFTER if ts >= PRICE_SWITCH_AT else PRICES_BEFORE
    return enrich_prices(base, "fallback")


def prices_expired(doc: dict | None, now: float | None = None) -> bool:
    """True when a pre-change price document has passed its valid_until / changeover date in UTC."""
    if not isinstance(doc, dict):
        return True
    ts = price_now(now)
    valid_until = _iso_date(doc.get("valid_until"))
    if valid_until:
        cutoff = _date_after_ts(valid_until)
        if cutoff is not None and ts >= cutoff:
            return True
    if doc.get("phase") == "before":
        chg = _date_start_ts(doc.get("change_date")) or PRICE_SWITCH_AT
        if ts >= chg:
            return True
    return False


def validate_prices(doc, now: float | None = None) -> dict | None:
    """Validate a site price document (either flat or site.ts today/next shape). Returns normalized dict or None."""
    if not isinstance(doc, dict):
        return None
    # Support a site.ts-style combined document with `today` + `next` + `date` + `switched`.
    if isinstance(doc.get("today"), dict) and isinstance(doc.get("next"), dict):
        ts = price_now(now)
        change_date = _iso_date(doc.get("date") or doc.get("change_date")) or "2026-12-29"
        switch_ts = _date_start_ts(change_date) or PRICE_SWITCH_AT
        switched = bool(doc.get("switched")) or ts >= switch_ts
        branch = doc["next"] if switched else doc["today"]
        cny_confirmed = bool(doc.get("cnyConfirmed") if "cnyConfirmed" in doc else doc.get("cny_confirmed"))
        if not switched:
            cny_confirmed = True
        valid_until = None if switched else (
            (_dt.date.fromisoformat(change_date) - _dt.timedelta(days=1)).isoformat()
        )
        merged = {
            **branch,
            "phase": "after" if switched else "before",
            "change_date": change_date,
            "valid_until": valid_until,
            "three_year_kind": "founding",
            "cny_confirmed": cny_confirmed,
        }
        return validate_prices(merged, now=now)

    monthly = _pos_int(doc.get("monthly") if "monthly" in doc else doc.get("proMonth"))
    yearly = _pos_int(doc.get("yearly") if "yearly" in doc else doc.get("proYear"))
    three_year = _pos_int(doc.get("three_year") if "three_year" in doc else doc.get("founding"))
    if not (monthly and yearly and three_year and monthly < yearly < three_year):
        return None
    years = _pos_int(doc.get("three_year_years") if "three_year_years" in doc else doc.get("foundingYears")) or 3
    change_date = _iso_date(doc.get("change_date") or doc.get("date")) or "2026-12-29"
    valid_until = _iso_date(doc.get("valid_until") or doc.get("priceValidUntil"))
    raw_phase = doc.get("phase")
    if raw_phase in ("before", "after"):
        phase = raw_phase
    elif doc.get("switched") is True or (valid_until is None and monthly >= PRICES_AFTER["monthly"]):
        phase = "after"
    else:
        phase = "before"
    kind = "founding"  # owner, 15 Dec 2026: Founding keeps its name after 29 Dec
    cny_confirmed = bool(doc.get("cny_confirmed") if "cny_confirmed" in doc else doc.get("cnyConfirmed"))
    founding_cny = _pos_int(doc.get("founding_cny") if "founding_cny" in doc else doc.get("foundingCny"))
    year_cny = _pos_int(doc.get("year_cny_wechat") if "year_cny_wechat" in doc else doc.get("yearCnyWechat"))
    if not cny_confirmed:
        founding_cny = None
        year_cny = None
    return {
        "phase": phase,
        "change_date": change_date,
        "valid_until": valid_until,
        "currency": "USD",
        "monthly": monthly,
        "yearly": yearly,
        "three_year": three_year,
        "three_year_years": years,
        "three_year_kind": kind,
        "founding_cny": founding_cny,
        "year_cny_wechat": year_cny,
        "cny_confirmed": bool(cny_confirmed and founding_cny and year_cny),
    }


def parse_pricing_html(html: str) -> dict | None:
    """Extract live USD plan prices from phosphene.video/pricing/ JSON-LD SoftwareApplication offers."""
    if not isinstance(html, str) or not html:
        return None
    m_chg = _CHANGE_DATE_ATTR_RE.search(html)
    change_date = _iso_date(m_chg.group(1)) if m_chg else None
    monthly = yearly = three_year = None
    three_year_name = ""
    valid_until = None

    for raw in _LD_JSON_RE.findall(html):
        try:
            obj = json.loads(raw)
        except ValueError:
            continue
        items = obj if isinstance(obj, list) else [obj]
        for item in items:
            if not isinstance(item, dict) or item.get("@type") != "SoftwareApplication":
                continue
            offers = item.get("offers")
            if not isinstance(offers, list):
                continue
            for off in offers:
                if not isinstance(off, dict):
                    continue
                if str(off.get("priceCurrency") or "USD").upper() != "USD":
                    continue
                price = _pos_int(off.get("price"))
                if not price:
                    continue
                name = str(off.get("name") or "")
                low = name.lower()
                spec = off.get("priceSpecification") if isinstance(off.get("priceSpecification"), dict) else {}
                unit = str(spec.get("unitCode") or "").upper()
                if valid_until is None:
                    vu = _iso_date(off.get("priceValidUntil"))
                    if vu:
                        valid_until = vu
                if unit == "MON" or "monthly" in low:
                    monthly = price
                elif unit == "ANN" or "yearly" in low:
                    yearly = price
                elif "founding" in low or "3-year" in low or "3 year" in low or not unit:
                    three_year = price
                    three_year_name = name

    if not (monthly and yearly and three_year and monthly < yearly < three_year):
        return None
    has_pre_markers = bool(valid_until or change_date)
    phase = "before" if has_pre_markers else "after"
    if not valid_until and change_date:
        valid_until = (_dt.date.fromisoformat(change_date) - _dt.timedelta(days=1)).isoformat()
    kind = "founding"  # owner, 15 Dec 2026: Founding keeps its name after 29 Dec
    # The page's offers are in dollars only: its yuan plans are the built-in confirmed ones while the dollar prices match.
    base = PRICES_AFTER if phase == "after" else PRICES_BEFORE
    cny = (monthly, yearly, three_year) == (base["monthly"], base["yearly"], base["three_year"])
    return validate_prices({
        "phase": phase,
        "change_date": change_date or "2026-12-29",
        "valid_until": valid_until,
        "monthly": monthly,
        "yearly": yearly,
        "three_year": three_year,
        "three_year_years": 3,
        "three_year_kind": kind,
        "founding_cny": base["founding_cny"] if cny else None,
        "year_cny_wechat": base["year_cny_wechat"] if cny else None,
        "cny_confirmed": cny,
    })


def http_get_text(url: str, timeout: float = PRICES_TIMEOUT_SEC) -> str | None:
    """GET a UTF-8 page from phosphene.video with a short timeout; None on any failure."""
    import urllib.request
    req = urllib.request.Request(url, headers={"Accept": "text/html,application/json", "User-Agent": "phosphene-studio"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.read(MAX_BYTES).decode("utf-8", "replace")
    except Exception:  # noqa: BLE001 - offline, 404, timeout: caller falls back
        return None


def fetch_site_prices(timeout: float = PRICES_TIMEOUT_SEC, get_json=http_get_json,
                      get_text=http_get_text, now: float | None = None) -> dict | None:
    """Fetch public price data from phosphene.video (JSON data endpoint first, then /pricing/ JSON-LD)."""
    raw_json = get_json(PRICES_URL, timeout=timeout)
    parsed = validate_prices(raw_json, now=now)
    if parsed:
        return parsed
    html = get_text(PRICING_PAGE_URL, timeout=timeout)
    if html:
        return parse_pricing_html(html)
    return None


class PriceSource:
    """Live site price reader with disk cache and built-in UTC date-switched fallback.

    Never returns expired pre-change prices once 29 Dec 00:00 UTC arrives, even if a stale
    cache file or pre-deploy site response still carries the old numbers.
    """

    def __init__(self, cache: Path):
        self.cache = Path(cache)
        self._failed_at = 0.0

    def get(self, online: bool, fetch=fetch_site_prices, now: float | None = None,
            speed_doc: dict | None = None) -> dict:
        ts = price_now(now)
        if isinstance(speed_doc, dict) and isinstance(speed_doc.get("prices"), dict):
            from_speed = validate_prices(speed_doc["prices"], now=ts)
            if from_speed and not prices_expired(from_speed, ts):
                return enrich_prices(from_speed, "live")
        cached = validate_prices(_read_json(self.cache), now=ts)
        if cached and prices_expired(cached, ts):
            cached = None
        try:
            age = ts - self.cache.stat().st_mtime if cached else None
        except OSError:
            age = None
        if cached and age is not None and 0 <= age < PRICES_REFRESH_SEC:
            return enrich_prices(cached, "cached")
        if online and (not self._failed_at or ts - self._failed_at >= FAIL_BACKOFF_SEC or ts < self._failed_at):
            live = validate_prices(fetch(), now=ts)
            if live and not prices_expired(live, ts):
                try:
                    self.cache.parent.mkdir(parents=True, exist_ok=True)
                    tmp = self.cache.with_suffix(".tmp")
                    tmp.write_text(json.dumps(live), "utf-8")
                    tmp.replace(self.cache)
                except OSError:
                    pass
                return enrich_prices(live, "live")
            self._failed_at = ts
        if cached and age is not None and 0 <= age < PRICES_STALE_SEC:
            return enrich_prices(cached, "cached")
        return fallback_prices(ts)
