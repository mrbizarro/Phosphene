"""What the model chooser recommends for this Mac, read from DATA (data/model_fit.json).

The table says, per model and version, how it fits each memory class (fits / tight / does not
run, and on what evidence) and how long a 5-second clip took on measured Macs; and per memory
class, which set to recommend, in order of preference. This module only reads that table and
this Mac's facts. It never downloads, never starts anything, and imports nothing that does:
the chooser preselects what recommend() returns and the person presses Download.

Refresh without an app release: https://phosphene.video/app/model-fit.json plus a detached
Ed25519 signature (model-fit.json.sig) made with the app's update key, the same key and the
same verify-only code as the signed notice (app_notice.py). An unsigned or malformed file is
never used. A refreshed table may only change recommendations, verdicts, times and wording of
rows the shipped table already knows: it cannot add a model, a download source or an action,
so the worst a bad refresh can do is recommend a different shipped model. The shipped copy is
the fallback whenever the saved refresh is missing, stale (older version) or fails a check.
"""
from __future__ import annotations

import base64
import json
import os
import re
import threading
import time
import urllib.request
from pathlib import Path

from ram_limits import eight_gb_enabled, measured, ram_limit

ROOT = Path(__file__).resolve().parent
SHIPPED = ROOT / "data" / "model_fit.json"
REFRESH_URL = "https://phosphene.video/app/model-fit.json"
SAVED = "model_fit_remote.json"
SAVED_SIG = "model_fit_remote.json.sig"
MAX_BYTES = 256 * 1024
INTERVAL_SEC = 6 * 3600
VERDICTS = ("fits", "tight", "no")
BASES = ("measured", "fleet", "held", "rule", "chosen")
# The chooser's own download actions. A recommendation can only name these.
QUEUE_IDS = ("ltx", "ltx_q8", "flux2", "flux3", "ideogram46", "z_image", "h3", "pictures", "music", "ace_music", "voice")
GROUPS = ("video", "pictures", "music", "voice", "addons")

_lock = threading.Lock()
_cache: dict = {"key": None, "table": None}
_last = "not checked"


def _read(path: Path):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


# These bundled "no" cells restate Studio gates. Keep signed refreshes
# independent, and preserve all time, fleet and tight-memory observations.
_ROW_GATES = {
    # The LTX-2.5 8-bit pack and High add-on serve High, which streams from
    # "ltx.high_streamed"; the 2.3 pack keeps the resident Q8 tier.
    "ltx_q8": "ltx.high_streamed", "repo:hq_25": "ltx.high_streamed", "repo:q8": "ltx.standard",
    "repo:q4": "train.start", "flux3": "flux3.q4",
    **{f"hub:{variant}-q{q}": "flux3.q4" if q == 4 else ("flux3.q8" if q == 8 else "flux3.q6")
       for variant in ("distilled", "base") for q in (4, 6, 8)},
}


def shipped() -> dict:
    doc = _read(SHIPPED) or {"schema": 1, "version": "0", "rows": {}, "sets": [],
                             "classes": [8, 16, 24, 32, 48, 64]}
    use_8gb = eight_gb_enabled()
    doc["lowest_floor_gb"] = 8 if use_8gb else ram_limit("ltx.start")
    if not use_8gb:
        ltx_floor = ram_limit("ltx.start")
        for rid in ("ltx", "ideogram46", "z_image"):
            cells = doc["rows"].get(rid, {}).get("fit")
            if isinstance(cells, dict) and "8" in cells:
                cells["8"] = {"v": "no", "basis": "rule", "need": ltx_floor}
    for rid, gate in _ROW_GATES.items():
        minimum = ram_limit(gate)
        cells = doc["rows"].get(rid, {}).get("fit", {})
        for size, item in cells.items():
            if int(size) < minimum:
                if item.get("need") != minimum:
                    cells[size] = {"v": "no", "basis": "rule", "need": minimum}
            elif item.get("v") == "no":
                cells[size] = {"v": "tight", "basis": "rule"}
    return doc


def _num(x) -> bool:
    return isinstance(x, (int, float)) and not isinstance(x, bool) and 0 <= x < 1e6


def _text(x, limit=600) -> bool:
    return isinstance(x, str) and len(x) <= limit and not re.search(r"[\x00-\x08\x0b-\x1f\x7f]", x)


def valid(table, base: dict | None = None) -> bool:
    """True when `table` is a well-formed fit table whose every row and every recommended id is
    one the shipped table (`base`) already knows. Structure only; never trusts a value's meaning."""
    base = base if base is not None else shipped()
    try:
        if not isinstance(table, dict) or table.get("schema") != 1 or not _text(table.get("version"), 40):
            return False
        known = set((base.get("rows") or {}).keys())
        rows = table.get("rows")
        if not isinstance(rows, dict) or not rows or not set(rows) <= known:
            return False
        for rid, row in rows.items():
            if not isinstance(row, dict) or row.get("group") not in GROUPS:
                return False
            if not _num(row.get("order", 0)) or not _text(row.get("engine", ""), 80):
                return False
            for key, cell in (row.get("fit") or {}).items():
                if not (str(key).isdigit() and isinstance(cell, dict) and cell.get("v") in VERDICTS
                        and cell.get("basis", "chosen") in BASES and _num(cell.get("need", 0))
                        and _text(cell.get("note", ""))):
                    return False
            for t in row.get("time") or []:
                if not (isinstance(t, dict) and _text(t.get("chip"), 24) and _num(t.get("ram"))
                        and _num(t.get("lo")) and _num(t.get("hi")) and t["lo"] <= t["hi"]
                        # A time comes from a real Mac or nowhere: a held or worked-out number
                        # must never read "on Macs like yours".
                        and t.get("basis") in ("measured", "fleet") and _text(t.get("what", ""), 200)
                        and _text(t.get("source", ""))):
                    return False
            if any(n not in known for n in row.get("needs") or []):
                return False
        for s in table.get("sets") or []:
            if not (isinstance(s, dict) and _num(s.get("min_ram_gb")) and _num(s.get("max_ram_gb"))):
                return False
            for option in s.get("options") or []:
                if not (isinstance(option, list) and option and all(i in QUEUE_IDS and i in known for i in option)):
                    return False
        if any(i not in QUEUE_IDS for i in table.get("everything_order") or []):
            return False
        lines = table.get("choice_lines") or {}
        if not isinstance(lines, dict) or any(v not in known for v in lines.values()):
            return False
        classes = table.get("classes")
        if not (isinstance(classes, list) and classes and all(isinstance(c, int) and not isinstance(c, bool)
                                                               and 1 <= c <= 1024 for c in classes)):
            return False
        ff = table.get("fast_first")
        if ff is not None:
            if not (isinstance(ff, dict) and _num(ff.get("below_ram_gb", 0))
                    and ff.get("first") in QUEUE_IDS and ff.get("first") in known
                    and ff.get("then") in QUEUE_IDS and ff.get("then") in known
                    and ff.get("first") != ff.get("then")):
                return False
            ff_order = ff.get("order")
            if ff_order is not None and not (isinstance(ff_order, list) and ff_order
                                             and all(i in QUEUE_IDS and i in known for i in ff_order)):
                return False
            for s in ff.get("sets") or []:
                if not (isinstance(s, dict) and _num(s.get("min_ram_gb")) and _num(s.get("max_ram_gb"))):
                    return False
                for option in s.get("options") or []:
                    if not (isinstance(option, list) and option and all(i in QUEUE_IDS and i in known for i in option)):
                        return False
        big = table.get("large_mac", {})
        if not (isinstance(big, dict) and all(_num(big.get(k, 0)) for k in ("min_ram_gb", "min_free_after_gb"))):
            return False
        # The hard minimum never drops below the shipped one.
        floor = table.get("lowest_floor_gb", 16)
        return _num(floor) and floor >= float(base.get("lowest_floor_gb", 16))
    except Exception:                                              # noqa: BLE001
        return False


def _vparts(v: str):
    return [int(x) if x.isdigit() else 0 for x in re.split(r"[.-]", str(v))]


def _verify(body: bytes, sig_text: bytes) -> bool:
    try:
        import app_notice, pro_token                               # noqa: PLC0415, E401
        sig = base64.b64decode(sig_text.strip(), validate=True)
        return bool(pro_token.ed25519_verify(base64.b64decode(app_notice.SPARKLE_PUBLIC_KEY_B64), body, sig))
    except Exception:                                              # noqa: BLE001
        return False


def table(state_dir=None) -> dict:
    """The table in force: a saved refresh when it is signed, valid and newer than the shipped
    copy; otherwise the shipped copy."""
    base = shipped()
    if not state_dir:
        return base
    body_p, sig_p = Path(state_dir) / SAVED, Path(state_dir) / SAVED_SIG
    try:
        key = (body_p.stat().st_mtime_ns, sig_p.stat().st_mtime_ns, base.get("version"))
    except OSError:
        return base
    with _lock:
        if _cache["key"] == key:
            return _cache["table"]
    chosen = base
    try:
        body, sig = body_p.read_bytes(), sig_p.read_bytes()
        if len(body) <= MAX_BYTES and _verify(body, sig):
            remote = json.loads(body)
            if valid(remote, base) and _vparts(remote["version"]) > _vparts(base.get("version", "0")):
                chosen = remote
    except (OSError, ValueError):
        pass
    with _lock:
        _cache.update(key=key, table=chosen)
    return chosen


def accept(body: bytes, sig_text: bytes) -> dict | None:
    if len(body) > MAX_BYTES or not _verify(body, sig_text):
        return None
    try:
        t = json.loads(body)
    except ValueError:
        return None
    return t if valid(t) else None


def refresh(state_dir, version: str = "", url: str | None = None) -> str:
    """Fetch the signed table and keep it when it passes every check. Never acts on it."""
    global _last
    url = url or os.environ.get("PHOSPHENE_MODEL_FIT_URL") or REFRESH_URL
    if not url.startswith("https://"):
        _last = "refused (not https)"
        return _last

    def get(u, limit):
        req = urllib.request.Request(u, headers={"User-Agent": f"PhospheneStudio/{version or '0'}"})
        with urllib.request.urlopen(req, timeout=8) as r:
            data = r.read(limit + 1)
        if len(data) > limit:
            raise ValueError("too big")
        return data

    try:
        body, sig = get(url, MAX_BYTES), get(url + ".sig", 1024)
    except Exception:                                              # noqa: BLE001
        _last = "no refresh file"
        return _last
    if accept(body, sig) is None:
        _last = "rejected (unsigned or malformed)"
        return _last
    d = Path(state_dir)
    d.mkdir(parents=True, exist_ok=True)
    for name, data in ((SAVED, body), (SAVED_SIG, sig)):
        tmp = d / (name + ".tmp")
        tmp.write_bytes(data)
        os.replace(tmp, d / name)
    _last = "kept"
    return _last


def loop(state_dir, version_fn) -> None:
    time.sleep(30)
    while True:
        try:
            refresh(state_dir, version_fn())
        except Exception:                                          # noqa: BLE001
            pass
        time.sleep(INTERVAL_SEC)


def refresh_enabled() -> bool:
    return (os.environ.get("PHOSPHENE_MODEL_FIT_REFRESH", "1") != "0"
            and os.environ.get("PHOSPHENE_DISABLE_VERSION_CHECK") != "1")


# ---------------------------------------------------------------- lookups

def mem_class(t: dict, ram_gb: float):
    """The table's memory class for this Mac (largest class at or under its memory; a 36 GB Mac
    reads the 32 GB column), or None below the smallest class."""
    classes = sorted(int(c) for c in t.get("classes") or [16, 24, 32, 48, 64])
    fit = [c for c in classes if ram_gb + 0.5 >= c]
    return fit[-1] if fit else None


def cell(t: dict, row_id: str, ram_gb: float) -> dict | None:
    row = (t.get("rows") or {}).get(row_id)
    c = mem_class(t, ram_gb)
    if not row:
        return None
    if c is None:
        return {"v": "no", "basis": "rule", "need": int(t.get("lowest_floor_gb", 16))}
    return (row.get("fit") or {}).get(str(c))


def chip_short(brand: str) -> str:
    """'Apple M4 Max' -> 'M4 Max'."""
    return re.sub(r"^Apple\s+", "", str(brand or "").strip())


def _chip_rank(chip: str):
    """'M4 Pro' -> (4, 1). None when it is not an Apple M chip name."""
    m = re.fullmatch(r"M(\d+)(?: (Pro|Max|Ultra))?", chip_short(chip))
    return (int(m.group(1)), ("", "Pro", "Max", "Ultra").index(m.group(2) or "")) if m else None


def time_for(t: dict, row_id: str, chip: str, ram_gb: float) -> dict | None:
    """How long a 5-second clip took: on a Mac like this one (same chip, same memory: 'exact'),
    else on the nearest measured Mac that is no stronger in any way (no more memory, no newer
    chip generation, no bigger chip tier), as an estimate with that Mac named. Never a faster
    Mac's number: a Mac with no such row gets no time at all."""
    rows = list(((t.get("rows") or {}).get(row_id) or {}).get("time") or [])
    if not rows:
        return None
    ram = round(float(ram_gb))
    exact = [r for r in rows if r["chip"].lower() == chip_short(chip).lower() and abs(r["ram"] - ram) < 1]
    if exact:
        return dict(max(exact, key=lambda r: r["hi"]), exact=True)
    mine = _chip_rank(chip)
    if mine is None:
        return None
    weaker = [(r, _chip_rank(r["chip"])) for r in rows]
    weaker = [(r, k) for r, k in weaker if k and r["ram"] <= ram + 0.5 and k[0] <= mine[0] and k[1] <= mine[1]]
    if not weaker:
        return None
    r, _k = max(weaker, key=lambda rk: (rk[0]["ram"], rk[1][0], rk[1][1], rk[0]["hi"]))
    return dict(r, exact=False)


def row_status(t: dict, row_id: str, ram_gb: float, *, code_fits: bool = True, code_need: float = 0,
               installed: bool = False, need_disk: int = 0, free: int | None = None) -> dict:
    """One plain status for a row on this Mac: fits | tight | disk | no.
    The Studio's own gate (code_fits) is the hard rule; the table can only make a verdict
    stricter, never lift a refusal. 'estimated' marks a verdict not measured on a real Mac."""
    c = cell(t, row_id, ram_gb) or {}
    v = c.get("v", "fits")
    need = max(float(c.get("need") or 0), float(code_need or 0))
    if not code_fits:
        v = "no"
    out = {"status": v, "need_ram": int(need) if v == "no" and need else None,
           "basis": c.get("basis", "rule"),
           # Only a lab run held to a smaller memory limit is shown as "estimated": it proved
           # the fit on a 64 GB Mac, not on a real Mac of this size (FIT_PROTOCOL trap 3).
           "estimated": c.get("basis") == "held"}
    if v == "no" and measured(_ROW_GATES.get(row_id), need):
        out["ram_measured"] = True
    if v == "no" or installed:
        return out
    if free is not None and need_disk > free:
        out.update(status="disk", short_bytes=int(need_disk - free))
    return out


def recommend(t: dict, cards: list, parts: dict, ram_gb: float, free: int | None, *,
              reserve: int, chip: str = "") -> dict:
    """The one set to recommend for this Mac, first match wins in the table's order for this
    memory: every member runs here (never 'no'), is offered by this Studio, and the whole set
    leaves at least `reserve` free on the models drive. Installed members cost nothing.

    kind: set | installed (everything recommended is here) | no_space | below (under the lowest
    floor: nothing to download) | none (nothing offered)."""
    by_id = {c["id"]: c for c in cards}
    runtime = int((parts.get("runtime") or {}).get("disk", 0))
    floor = float(t.get("lowest_floor_gb", 16))
    base = dict(kind="none", ids=[], total_bytes=0, need_disk=0, free_after=None, time=None,
                large=False, lines={}, short_bytes=0, meanwhile=None)
    if ram_gb + 0.5 < floor:
        return dict(base, kind="below", floor_gb=int(floor))
    # Quick first (owner, 6 Dec 2026): its own sets for the Macs it covers. They live inside "fast_first" so a
    # Studio that does not download LTX-2.5 first (older releases reading a refreshed table) keeps the plain "sets".
    ff_sets = (t.get("fast_first") or {}).get("sets") if fast_first(t, ram_gb) else None
    options = next((s.get("options") or [] for s in (ff_sets or []) + (t.get("sets") or [])
                    if s["min_ram_gb"] <= ram_gb + 0.5 < s["max_ram_gb"]), [])

    def usable(rid, seen=()):
        """rid and every chooser download it expands to (the code's own graph, never the
        table's) is offered, runs here, and is not marked 'no'."""
        c = by_id.get(rid)
        if not c or not c.get("enabled", True) or not c.get("fits", True):
            return False
        if (cell(t, rid, ram_gb) or {}).get("v", "fits") == "no":
            return False
        return all(usable(x, seen + (rid,)) for x in c.get("parts") or [] if x in by_id and x != rid and x not in seen)

    def cost(ids):
        todo = [by_id[i] for i in ids if not by_id[i].get("installed")]
        seen, disk, dl = set(), 0, 0
        for c in todo:
            for part in c.get("parts") or [c["id"]]:
                if part in seen:
                    continue
                seen.add(part)
                disk += int((parts.get(part) or {}).get("disk", 0))
                dl += int((parts.get(part) or {}).get("bytes", 0))
        # Hailuo H3's Smallest pack shares LTX-2.5's text reader: downloaded together it comes
        # once (with LTX-2.5), the same way quote() and the page count it.
        h3p = parts.get("h3") or {}
        if h3p.get("small") and not h3p.get("shared_applied") and "ltx" in seen and "h3" in seen:
            sh = int(h3p.get("shared_bytes") or 0)
            disk, dl = max(0, disk - sh), max(0, dl - sh)
        return todo, dl, disk + (runtime if todo else 0) + reserve

    # Nothing fits the free space: point at the set closest to fitting (the smallest
    # shortfall), so the screen says the least that needs freeing, not the most.
    # Quick first (fast_first): its quick model rides beside the big one only while neither is here.
    # A Mac that already has Hailuo H3 is not asked to download LTX-2.5 to make its first video.
    ff = fast_first(t, ram_gb)
    if ff and (by_id.get(ff["then"]) or {}).get("installed") and not (by_id.get(ff["first"]) or {}).get("installed"):
        plain = next((s.get("options") or [] for s in (t.get("sets") or [])
                      if s["min_ram_gb"] <= ram_gb + 0.5 < s["max_ram_gb"]), [])
        options = [o for o in ([i for i in opt if i != ff["first"]] for opt in (plain or options)) if o]
    def has_video(ids):
        return any((t["rows"].get(i) or {}).get("group") == "video" for i in ids)

    fallback = None
    # Low disk (owner, 16 Dec 2026, fleet: 63% of 16 GB Macs left the chooser when it quietly
    # pre-ticked a picture model because no video model fitted): a video set ranked above the
    # first set that fits stays the recommendation, as no_space with how much to free; the set
    # that fits rides along as `meanwhile`, something the person can choose, never pre-ticked.
    video_miss = None          # the closest video set ranked above the first picture-only set
    pictures_seen = False
    leads_video = None
    for option in options:
        if not all(usable(i) for i in option):
            continue
        if leads_video is None:
            leads_video = has_video(option)
        todo, dl, need = cost(option)
        if fallback is None or need < fallback[2]:
            fallback = (option, dl, need)
        if free is None or need <= free:
            if video_miss and todo and not has_video(option):
                # A video set further down that fits (16 GB: Hailuo H3 Smallest when LTX-2.5 does
                # not) is still video for this Mac: recommend it as it is (review, 16 Dec 2026).
                later = next(((o, *cost(o)[1:]) for o in options[options.index(option) + 1:]
                              if has_video(o) and all(usable(i) for i in o) and cost(o)[2] <= free), None)
                if later:
                    l_option, l_dl, l_need = later
                    out = dict(base, kind="set" if cost(l_option)[0] else "installed", ids=list(l_option),
                               total_bytes=l_dl, need_disk=l_need, free_after=int(free - (l_need - reserve)))
                    break
                v_option, v_dl, v_need = video_miss
                out = dict(base, kind="no_space", ids=list(v_option), total_bytes=v_dl, need_disk=v_need,
                           short_bytes=int(v_need - (free or 0)),
                           meanwhile=dict(ids=list(option), total_bytes=dl, need_disk=need))
                break
            out = dict(base, kind="set" if todo else "installed", ids=list(option), total_bytes=dl,
                       need_disk=need, free_after=None if free is None else int(free - (need - reserve)))
            break
        if not has_video(option):
            pictures_seen = True
        elif not pictures_seen and (video_miss is None or need < video_miss[2]):
            video_miss = (option, dl, need)
    else:
        if fallback is None:
            return base
        # Nothing fits: on a Mac whose table leads with video, the closest video set, not a
        # smaller picture set (16 Dec 2026). 8 GB leads with pictures and keeps the smallest.
        option, dl, need = video_miss if (video_miss and leads_video) else fallback
        out = dict(base, kind="no_space", ids=list(option), total_bytes=dl, need_disk=need,
                   short_bytes=int(need - (free or 0)))
    video = next((i for i in out["ids"] if (t["rows"].get(i) or {}).get("time")), None)
    if video:
        out["time"] = dict(time_for(t, video, chip, ram_gb) or {}, row=video) if time_for(t, video, chip, ram_gb) else None
    big = t.get("large_mac") or {}
    out["large"] = bool(ram_gb + 0.5 >= float(big.get("min_ram_gb", 48)) and out["kind"] in ("set", "installed")
                        and out["free_after"] is not None
                        and out["free_after"] >= float(big.get("min_free_after_gb", 100)) * 1e9)
    if out["large"]:
        for key, rid in (t.get("choice_lines") or {}).items():
            if usable(rid):
                out["lines"][key] = dict(id=rid, time=time_for(t, rid, chip, ram_gb))
    return out


def fast_first(t: dict, ram_gb: float) -> dict | None:
    """The quick-first download order for this Mac: picture model first, then LTX-2.5,
    then Hailuo H3, so a new user can make a first picture within minutes while video
    keeps downloading. None without the rule or above below_ram_gb."""
    ff = t.get("fast_first") or {}
    try:
        if not ff or ram_gb + 0.5 >= float(ff.get("below_ram_gb", 0)):
            return None
    except (TypeError, ValueError):
        return None
    if not ff.get("first") or not ff.get("then"):
        return None
    out = dict(first=ff["first"], then=ff["then"])
    if isinstance(ff.get("order"), list) and ff["order"]:
        out["order"] = list(ff["order"])
    return out


def presets(t: dict, cards: list, parts: dict, ram_gb: float, free: int | None, *, reserve: int,
            recommended: list) -> dict:
    """The full list's three one-tap selections. Each stays inside the free space (with the
    work reserve) and inside what runs here; none of them ever downloads by itself."""
    by_id = {c["id"]: c for c in cards}
    runtime = int((parts.get("runtime") or {}).get("disk", 0))

    def runs(rid):
        c = by_id.get(rid)
        return bool(c and c.get("enabled", True) and c.get("fits", True)
                    and (cell(t, rid, ram_gb) or {}).get("v", "fits") != "no")

    def ok(rid):
        # The code's own graph: Sharper video expands to Video with sound, so both must run.
        c = by_id.get(rid)
        return bool(runs(rid) and not c.get("installed")
                    and all(runs(x) for x in c.get("parts") or [] if x in by_id and x != rid))

    def disk(ids):
        seen, total = set(), 0
        for i in ids:
            for part in by_id[i].get("parts") or [i]:
                if part not in seen:
                    seen.add(part)
                    total += int((parts.get(part) or {}).get("disk", 0))
        return total + (runtime if ids else 0) + reserve

    def needs_ok(rid, chosen):
        return all(n in chosen or (by_id.get(n) or {}).get("installed")
                   for n in by_id[rid].get("parts") or [] if n in by_id and n != rid)

    every = []
    for rid in t.get("everything_order") or []:
        if ok(rid) and needs_ok(rid, every) and (free is None or disk(every + [rid]) <= free):
            every.append(rid)
    fitting = sorted((i for i in by_id if ok(i) and not any(x in by_id and x != i for x in by_id[i].get("parts") or [])),
                     key=lambda i: disk([i]))
    light = [fitting[0]] if fitting and (free is None or disk([fitting[0]]) <= free) else []
    rec = [i for i in recommended if ok(i)]
    if rec and free is not None and disk(rec) > free:
        rec = []
    return {"lightest": light, "recommended": rec, "everything": every}


# The things a person can make, in the order the first-run screen asks (owner, 26 Nov 2026:
# start from what they want to make, each already set to the version that runs best here).
# Each kind lists its candidate rows best first; a refreshed table may override the list
# with a "makes" key of the same shape, but it can only name rows the Studio offers.
# Pictures (owner, 30 Nov 2026: "FLUX.2 should not be there; instead H3 Image and/or FLUX.3"): two
# picture cards, FLUX.3 [klein] and MiniMax-H3-Image. FLUX.2 [klein] stays on the Models page.
MAKES = (("video", ("ltx",)), ("pictures", ("flux3", "ideogram46")), ("h3_pictures", ("pictures",)),
         ("music", ("music",)), ("ace_music", ("ace_music",)), ("voice", ("voice",)), ("detailed", ("h3",)))


def makes(t: dict, cards: list, ram_gb: float) -> list:
    """[{kind, id}] one row per thing to make: the first candidate that this Studio offers and
    that runs on this Mac (status not 'no'), else the first offered candidate so the row can
    say why it cannot run. A kind with no offered candidate is left out."""
    by_id = {c["id"]: c for c in cards}
    spec = MAKES
    custom = t.get("makes")
    if isinstance(custom, list) and custom:
        try:
            spec = tuple((str(m["kind"]), tuple(str(x) for x in m["ids"])) for m in custom)
        except (KeyError, TypeError):
            spec = MAKES
    out = []
    for kind, ids in spec:
        offered = [i for i in ids if i in by_id]
        if not offered:
            continue
        runs = [i for i in offered if by_id[i].get("fits", True)
                and (cell(t, i, ram_gb) or {}).get("v", "fits") != "no"]
        out.append({"kind": kind, "id": (runs or offered)[0]})
    # Owner, 29 Nov 2026: on a Mac that runs Hailuo H3 it is the first thing offered, ahead of
    # LTX. Where it does not run (8 GB, or not offered here) the order stays as it was.
    if h3_runs(t, cards, ram_gb):
        out.sort(key=lambda m: m["id"] != "h3")
    return out


def h3_runs(t: dict, cards: list, ram_gb: float) -> bool:
    """Hailuo H3 is offered by this Studio and runs on this Mac (the code's own gate and the
    table's verdict), whatever the free space: then it is shown first and highlighted."""
    c = next((c for c in cards if c.get("id") == "h3"), None)
    return bool(c and c.get("enabled", True) and c.get("fits", True)
                and (cell(t, "h3", ram_gb) or {}).get("v", "fits") != "no")


def older_base_chip(chip: str) -> bool:
    """An M1 to M4 without Pro, Max or Ultra: on 16 GB these are the Macs where a Hailuo H3
    clip is slow, because of the chip, not the memory (measured on real Macs, Nov 2026)."""
    k = _chip_rank(chip)
    return bool(k and k[0] <= 4 and k[1] == 0)


def status_line() -> str:
    return _last
