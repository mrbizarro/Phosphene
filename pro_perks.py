"""pro_perks.py - reads pro_perks.json, the one list of every Pro speed-up and Pro feature.

Every place that tells people what Pro gives them reads its numbers from that file:

- What's new, "Now in Pro" at the top (whats_new.py): the perks a release names in its "pro_perks", and
  "Coming next in Pro": the unreleased perks that carry a 'next' line (coming()).
- The Pro moment after a Free render (pro_speedup.py): the measured Fast draft rows and the moment line.
- The saved-time figure on a finished Pro render (PRO_SPEEDUPS in mlx_ltx_panel.py): each perk's "ratio".

So a new speed-up is one entry in pro_perks.json, not an edit in four files. Pure and stdlib only: the
Studio imports it at start, the tests and the release gate read it without the engine.
"""
from __future__ import annotations

from ram_limits import ram_limit
import json
import re
from pathlib import Path

PERK_LIMITS = {
    "h3-remake-fast": "h3.remake_fast",
    "h3-fast-draft": "h3.fast_draft",
    "h3-quick-draft": "h3.ultra_draft",
    "ltx-fast-draft": "ltx.fast_draft",
    "ltx-standard": "ltx.streamed_standard_pro",
    "ltx-faster": "install.ltx_speedup",
    "ltx-pro-small-macs": "ltx.streamed_plain_pro",
    "h3-faster": "h3.high_i2v",
    "h3-flex-turbo": "h3.flex_turbo",
    "h3-image-ultra": "h3image.ultra",
    "ai-fill": "ltx.standard",
    "h3-image-keep": "h3image.keep",
    "h3-references": "h3.references",
    "h3-reference-voices": "h3.references",
    "revoice": "h3.revoice",
    "ming-design-faster": "ming.pro",
    "ming-design-faster-high": "ming.pro",
    "h3-p1": "install.hp1",
    "h3-720p": "h3.fast_hd_720",
    "ltx-1080p": "ltx.standard",
    "h3-second-take": "h3.second_take",
    "h3-flex-turbo-high": "install.hp3",
    "pro-more-macs": "pro.more_macs",
}
PERK_RESIDENT_LIMITS = {
    "ltx-standard": "ltx.standard",
    "h3-p1": "h3.fast_hd",
    "h3-flex-turbo-high": "h3.hp3_stream_max",
}
PATH = Path(__file__).resolve().with_name("pro_perks.json")
KINDS = ("speed-up", "feature")
PRO_URL = "https://phosphene.video/pricing/"
DEFAULT_MIN_RAM_GB = 48
_CACHE: dict[str, dict] = {}


def load(path: Path | None = None) -> dict:
    """The whole file ({"perks": [...], ...}); an empty list when it is missing or broken, so a bad edit
    hides Pro notes instead of breaking the Studio. Read once per path."""
    p = Path(path or PATH)
    key = str(p)
    if key not in _CACHE:
        try:
            doc = json.loads(p.read_text("utf-8"))
            if not isinstance(doc, dict) or not isinstance(doc.get("perks"), list):
                raise ValueError("no perks list")
        except (OSError, ValueError):
            doc = {"perks": []}
        if p == PATH:
            for perk in doc["perks"]:
                gate = PERK_LIMITS.get(perk.get("id"))
                if gate:
                    perk["min_ram_gb"] = int(ram_limit(gate))
                res_gate = PERK_RESIDENT_LIMITS.get(perk.get("id"))
                if res_gate:
                    perk["small_mac_below_gb"] = int(ram_limit(res_gate))
        _CACHE[key] = doc
    return _CACHE[key]


def perks(path: Path | None = None) -> list[dict]:
    return [p for p in load(path).get("perks") or [] if isinstance(p, dict) and p.get("id")]


def perk(pid: str, path: Path | None = None) -> dict | None:
    return next((p for p in perks(path) if p.get("id") == pid), None)


def _vkey(v: str | None) -> tuple[int, ...]:
    return tuple(int(x) for x in re.findall(r"\d+", str(v or ""))[:4])


def in_free(p: dict | None) -> bool:
    """Moved from Pro into Free (free_since is the Studio version it became Free in)."""
    return bool(p and isinstance(p.get("free_since"), str) and p["free_since"].strip())


def historical_pro(p: dict | None, version: str | None) -> bool:
    """True when a perk moved to Free in `free_since` but was still Pro in the earlier `version`."""
    if not (in_free(p) and version):
        return False
    cur, free_v = _vkey(version), _vkey(p.get("free_since"))
    return bool(cur and free_v and cur < free_v)


def released(p: dict | None) -> bool:
    """Shipped as a Pro perk in a Studio version. Unreleased perks (since=null) and perks that
    moved to Free (free_since set) are never advertised as Pro."""
    return bool(p and not in_free(p) and isinstance(p.get("since"), str) and p["since"].strip())


def _tr(p: dict, lang: str | None) -> dict:
    """The perk's own words in the user's language (its "i18n": {lang: {name, now, next, gain}}), {} for English or
    when there is none: the English then shows. Script-aware for Chinese: never serve zh-Hans to zh-Hant/TW/HK."""
    tr = p.get("i18n") if isinstance(p, dict) else None
    if not lang or not isinstance(tr, dict):
        return {}
    norm = str(lang).replace("_", "-")
    parts = [x.lower() for x in norm.split("-")]
    base = parts[0]
    if base == "en":
        return {}
    if lang in tr and isinstance(tr[lang], dict):
        return tr[lang]
    if base == "zh":
        lower = {str(k).lower(): v for k, v in tr.items() if isinstance(v, dict)}
        want = "zh-hant" if ({"hant", "tw", "hk", "mo"} & set(parts[1:])) else "zh-hans"
        return lower.get(want, {})
    for k, v in tr.items():
        if k.split("-")[0].lower() == base and isinstance(v, dict):
            return v
    return {}


def _word(p: dict, key: str, lang: str | None) -> str:
    t = _tr(p, lang).get(key)
    if isinstance(t, str) and t.strip():
        return t.strip()
    v = p.get(key)
    return v.strip() if isinstance(v, str) else ""


def teaser(p: dict | None, lang: str | None = None) -> str:
    """The perk's 'next' line: the one public sentence about what is coming ('' when it has none, when the
    perk is already released, or when it moved to Free)."""
    if not p or released(p) or in_free(p):
        return ""
    if not (isinstance(p.get("next"), str) and p["next"].strip()):
        return ""
    return _word(p, "next", lang)


def coming(path: Path | None = None, lang: str | None = None) -> list[dict]:
    """What is coming next in Pro (owner, 14 Nov 2026: "if we don't have something to release in Pro, we can still
    tease it"): the unreleased perks that carry a 'next' line, in file order. An unreleased perk without one is kept
    quiet. Same shape as line(), with the teaser as the text."""
    out = []
    for p in perks(path):
        t = teaser(p, lang)
        if t:
            out.append({**line(p, lang), "text": t})
    return out


def rows(pid: str, path: Path | None = None) -> dict:
    """The measured rows of one perk ({} when nothing was measured)."""
    m = (perk(pid, path) or {}).get("measured") or {}
    r = m.get("rows") if isinstance(m, dict) else None
    return r if isinstance(r, dict) else {}


def ram_bounds(pid: str, path: Path | None = None) -> tuple[int, int | None] | None:
    """Tested memory bounds (min_ram_gb, max_ram_gb) derived from the perk's own receipt row
    when it carries ram_range, falling back to min_ram_gb when set."""
    p = perk(pid, path)
    if not p:
        return None
    r = rows(pid, path)
    rr = r.get("ram_range") if isinstance(r, dict) else None
    if isinstance(rr, list) and len(rr) == 2 and isinstance(rr[0], (int, float)) and not isinstance(rr[0], bool):
        lo = int(rr[0])
        hi = int(rr[1]) if (isinstance(rr[1], (int, float)) and not isinstance(rr[1], bool)) else None
        return (lo, hi)
    if isinstance(p.get("min_ram_gb"), (int, float)) and not isinstance(p.get("min_ram_gb"), bool):
        return (int(p["min_ram_gb"]), None)
    return None


def _parse_ram_range(raw) -> tuple[int, int | None] | None:
    if not isinstance(raw, (list, tuple)) or len(raw) != 2:
        return None
    lo, hi = raw[0], raw[1]
    if not isinstance(lo, (int, float)) or isinstance(lo, bool):
        return None
    if hi is not None and (not isinstance(hi, (int, float)) or isinstance(hi, bool)):
        return None
    return (int(lo), None if hi is None else int(hi))


def _parse_ram_ranges(obj) -> list[tuple[int, int | None]]:
    if not isinstance(obj, dict):
        return []
    out: list[tuple[int, int | None]] = []
    rrs = obj.get("ram_ranges")
    if isinstance(rrs, (list, tuple)):
        for item in rrs:
            parsed = _parse_ram_range(item)
            if parsed is not None:
                out.append(parsed)
    rr = _parse_ram_range(obj.get("ram_range"))
    if rr is not None and rr not in out:
        out.append(rr)
    return out


def _str_tokens(obj, keys: tuple[str, ...]) -> set[str]:
    if not isinstance(obj, dict):
        return set()
    out: set[str] = set()
    for k in keys:
        v = obj.get(k)
        if isinstance(v, str) and v.strip():
            out.add(v.strip().lower())
        elif isinstance(v, (list, tuple)):
            for item in v:
                if isinstance(item, str) and item.strip():
                    out.add(item.strip().lower())
    return out


def ram_ranges_for(p: dict | None) -> list[tuple[int, int | None]]:
    """Allowed (min_ram_gb, max_ram_gb) intervals for displaying a perk in What's New.

    Top-level ram_range / ram_ranges on the perk row take precedence; otherwise every
    ram_range / ram_ranges in measured.rows (top-level and sub-rows) is collected.
    A perk with no ram_range anywhere defaults to 48 GB+ only."""
    if not isinstance(p, dict):
        return []
    top = _parse_ram_ranges(p)
    if top:
        return top
    m = p.get("measured")
    r = m.get("rows") if isinstance(m, dict) else None
    found: list[tuple[int, int | None]] = []
    if isinstance(r, dict):
        for pair in _parse_ram_ranges(r):
            if pair not in found:
                found.append(pair)
        for v in r.values():
            if isinstance(v, dict):
                for pair in _parse_ram_ranges(v):
                    if pair not in found:
                        found.append(pair)
    return found if found else [(DEFAULT_MIN_RAM_GB, None)]


def fits_ram(p: dict | None, ram_gb: float | None, *,
             download: str | None = None, mode: str | None = None) -> bool:
    """True when perk `p` applies on a Mac with `ram_gb` GB of unified memory
    (and optional download / mode constraints when declared on the perk or its row)."""
    if not isinstance(p, dict):
        return False
    try:
        r = float(ram_gb or 0)
    except (TypeError, ValueError):
        return False
    if r <= 0:
        return False
    ranges = ram_ranges_for(p)
    if not any(lo <= r and (hi is None or r <= hi) for lo, hi in ranges):
        return False
    m = p.get("measured")
    row = m.get("rows") if isinstance(m, dict) and isinstance(m.get("rows"), dict) else {}
    if download is not None:
        dl = str(download).strip().lower()
        allowed_dl = _str_tokens(p, ("downloads", "download", "pack")) or _str_tokens(row, ("downloads", "download", "pack"))
        if allowed_dl and dl not in allowed_dl:
            return False
    if mode is not None:
        md = str(mode).strip().lower()
        allowed_mode = _str_tokens(p, ("modes", "mode")) or _str_tokens(row, ("modes", "mode"))
        if allowed_mode and md not in allowed_mode:
            return False
    return True


# Pro / Free wall-time ratios that estimates use instead of the published row, when what ships today measures
# differently. h3-faster: the row is the old h1 lane (930.2 -> 764.9 s), which no longer engages; Best now runs
# the Free engine with the exact Pro blocks (20 Dec 2026, M4 Max 64 GB: 976.4 -> 922.7 s, same frames and sound).
TIME_RATIO_TODAY = {"h3-faster": 922.7 / 976.4}


def ratio(pid: str, default: float = 1.0, path: Path | None = None) -> float:
    """How many times faster Pro is, for the saved-time figure: the perk's own "ratio" when it states one,
    else free_s / pro_s of its single measured row."""
    p = perk(pid, path) or {}
    try:
        if p.get("ratio"):
            return float(p["ratio"])
        r = rows(pid, path)
        if r.get("free_s") and r.get("pro_s"):
            return round(float(r["free_s"]) / float(r["pro_s"]), 2)
    except (TypeError, ValueError, ZeroDivisionError):
        pass
    return default


def moment(pid: str, path: Path | None = None, *, lang: str | None = None) -> str:
    """The perk's gentle in-app line in the user's language ('' when it has none)."""
    p = perk(pid, path)
    if not p or not (isinstance(p.get("moment"), str) and p["moment"].strip()):
        return ""
    return _word(p, "moment", lang)


def pro_url(path: Path | None = None) -> str:
    u = load(path).get("pro_url")
    return u if isinstance(u, str) and u.startswith("https://phosphene.video/") else PRO_URL


def line(p: dict, lang: str | None = None) -> dict:
    """What What's new shows for one perk: name, the one line, the measured gain (in the user's language)."""
    name = _word(p, "name", lang)
    return {"id": p["id"], "kind": p.get("kind") or "speed-up", "name": name,
            "text": _word(p, "now", lang) or name, "gain": _word(p, "gain", lang)}


def problems(path: Path | None = None) -> list[str]:
    """What the release gate refuses: a perk without a line, a kind, or (for a speed-up) a measurement
    and where it came from. Numbers are never projected."""
    out, seen = [], set()
    for p in perks(path):
        pid = p["id"]
        if pid in seen:
            out.append(f"{pid}: listed twice")
        seen.add(pid)
        if p.get("kind") not in KINDS:
            out.append(f"{pid}: kind must be one of {KINDS}")
        for k in ("name", "now", "gain"):
            if not str(p.get(k) or "").strip():
                out.append(f"{pid}: no {k}")
        m = p.get("measured")
        if p.get("kind") == "speed-up":
            if not isinstance(m, dict) or not m.get("rows") or not str(m.get("source") or "").strip():
                out.append(f"{pid}: a speed-up needs measured.rows and measured.source")
        mo = p.get("moment")
        if mo is not None and not isinstance(mo, str):
            out.append(f"{pid}: moment must be text")
        if isinstance(mo, str) and mo.strip():
            if "{saved}" not in mo:
                out.append(f"{pid}: moment must include {{saved}}")
            if "—" in mo or "keeps phosphene free" in mo.lower():
                out.append(f"{pid}: moment contains disallowed phrasing or em dash")
            if isinstance(p.get("i18n"), dict):
                for lc, tr_row in p["i18n"].items():
                    if isinstance(tr_row, dict) and "moment" in tr_row:
                        tmo = tr_row.get("moment")
                        if not isinstance(tmo, str) or "{saved}" not in tmo:
                            out.append(f"{pid}: i18n.{lc}.moment must be text with {{saved}}")
                        elif "—" in tmo:
                            out.append(f"{pid}: i18n.{lc}.moment must not contain an em dash")
        nx = p.get("next")
        if nx is not None and not isinstance(nx, str):
            out.append(f"{pid}: next must be text")
        tr = p.get("i18n")
        if tr is not None and not isinstance(tr, dict):
            out.append(f"{pid}: i18n must be {{lang: {{name, now, next, gain}}}}")
        fs = p.get("free_since")
        if fs is not None and not (isinstance(fs, str) and fs.strip()):
            out.append(f"{pid}: free_since must be a non-empty version string")
        if in_free(p) and isinstance(p.get("since"), str) and p["since"].strip():
            out.append(f"{pid}: moved to Free in {fs} so 'since' must be null (not {p['since']!r})")
        if in_free(p) and isinstance(nx, str) and nx.strip():
            out.append(f"{pid}: moved to Free in {fs} so it must not carry a 'next' tease")
        if released(p) and isinstance(nx, str) and nx.strip():
            out.append(f"{pid}: released in {p['since']} but still carries a 'next' tease: remove it")
    return out
