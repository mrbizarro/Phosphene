"""The "What's new" card: what a user got when Phosphene updated.

whats_new.json (shipped in the Studio, public) holds per version {free: [...], pro: [...]}.
The Pro pack may carry whats_new_pro.json beside its engine (same shape, pro[] only); those extra
lines are shown to Pro users only, so Pro-only detail never sits in the public repo. Free users see
the public Pro list too (public marketing copy: plain benefit wording, no trick or engine names).

Shown once per version: state/whats_new_seen.json remembers the last version the user closed.
If versions were skipped, the card combines every entry after the last seen one, newest first.

A version may carry a "date" and a "hero" (the big visual at the top: Make it vertical's three-way clip, or
one picture/clip). The top-level "showcase" holds the measured "What Pro adds" items shown to Free users.
"how" holds a short muted clip per new feature, recorded on the real Studio: where the button is and what
you get, a Free take and a Pro take when Pro adds something. The card shows it, and the feature itself links
to it (GET /whats-new/how?id=...). Every new feature gets one: it is the habit, not a one-off.
"earlier" lists every older entry so the card can page back through past releases without leaving the app.

One fixed format (5.0.20): every release reads header (version, date, "headline"), optional hero, New for everyone,
New in Pro, How it works. Each piece of media carries its real "w"/"h", read here from its poster or still, so the
window sizes every frame to the clip before the clip loads: no empty boxes, no jump, tall and wide both right.

Now in Pro (owner, 14 Nov 2026: "The Now in Pro section should be on the upper side of the report ... and should link
to the Pro page. We want to make conversions from the app."): a version may name Pro perks by id in "pro_perks"; their
line and measured gain come from pro_perks.json (the one list of Pro speed-ups and features, pro_perks.py) and sit
at the TOP of the window, right under the title and above the free changes, with the release's plain pro[] lines.
Free users get one button to the Pro page; a Pro member reads "Included in your Pro", no buy button, and one small
"What's in Pro" link. A perk that is not released (since null) never shows as new.

PRO BLOCK FIRST, AND IT STAYS FIRST (owner, 19 Nov 2026, on the 5.0.62 window: "why is there not a call to action to
the landing page in the Pro part, and why is the Pro part below? It should be above. We talk about these things many
times. Why does stuff keep coming back?"). It had come back because a later change on 14 Nov put the free changes
first and rewrote the one test that pinned the order in the same commit. scripts/check_whats_new.py now renders the
release's own window as a Free and as a Pro user and FAILS the release when the Pro block is not first, the Free
button is missing or points anywhere but the Pro page, or a line repeats. Do not move it; ask the owner.

NO LINE TWICE: two lines are the same line when one is the other with words added at the end (a perk's line and the
release's own line about the same perk), compared without case, spacing and end punctuation. _same_line() is that
rule; the merged lists and the Now in Pro block both go through it.

Coming next in Pro (owner, 14 Nov 2026: "it could be cool also if we have it coming in the pipeline next. Then for Pro,
if we don't have something to release in Pro, we can still tease it"): the unreleased perks that carry a 'next' line in
pro_perks.json are teased under the Now in Pro items; when a release adds nothing to Pro the block still shows, as
"Coming next in Pro" alone, so every update window has a Pro story and a Get Pro button for Free users.

Plain words, in the user's language (owner, 17 Nov 2026, on the 5.0.43 window "Fix: the Studio reads Pro settings from
the Pro pack": "people don't even understand what you're talking about"). Every line follows the project's PLAIN_WORDS
rule: what the user gets, in their words, never our code. A release users cannot notice is {"silent": true}: no lines,
no window. Each entry carries "i18n": {lang: {"headline", "free": [...], "pro": [...]}} for every language the Studio
speaks (scripts/check_whats_new.py refuses a missing one); card(lang=...) shows those lines, English when one is missing.
pro_perks.json carries the same per perk ("i18n": {lang: {"name", "now", "next", "gain"}}).
"""
from __future__ import annotations

import json
import re
from pathlib import Path

import distribution
import pro_perks
import pro_speed

MAX_LINES = 8          # per section: a card, not a changelog
FREE_TITLE = "New for everyone"
PRO_TITLE = "New in Pro"
NOW_PRO_TITLE = "Now in Pro"
NOW_PRO_TITLE_MEMBER = "Included in your Pro"
NOW_PRO_CTA = "Get Pro"
NOW_PRO_ALSO = "Also in Pro"
COMING_TITLE = "Coming next in Pro"
COMING_TITLE_MEMBER = "Coming next in your Pro"
COMING_TAG = "Soon"
MAX_ALSO = 6
MAX_COMING = 3
THANKS = "Thank you for supporting Phosphene. This is what your Pro licence added."
PRICING_URL = "https://phosphene.video/pricing/"
PLANS_URL = "https://phosphene.video/pricing/#plans"
CHANGELOG_URL = "https://phosphene.video/changelog/"
SITE = "https://phosphene.video/"


def vkey(v: str) -> tuple:
    return tuple(int(x) for x in re.findall(r"\d+", str(v or ""))[:4])


def _lines(raw) -> list[dict]:
    out = []
    for it in raw or []:
        if isinstance(it, str) and it.strip():
            out.append({"text": it.strip()})
        elif isinstance(it, dict) and str(it.get("text") or "").strip():
            d = {"text": str(it["text"]).strip()}
            for k in ("media", "poster"):
                if isinstance(it.get(k), str) and it[k].startswith("/"):
                    d[k] = it[k]
            if isinstance(it.get("link"), str) and it["link"].startswith(SITE):
                d["link"] = it["link"]
            wh = (_dims(d.get("poster")) or _dims(d.get("media"))) if d.get("media") else None
            if wh:
                d["w"], d["h"] = wh
            out.append(d)
    return out


ROOT = Path(__file__).resolve().parent
_DIMS: dict[str, tuple[int, int] | None] = {}


def _image_dims(path: Path) -> tuple[int, int] | None:
    """Width and height of a JPEG, PNG or WebP from its header (no imaging library in the panel's import path)."""
    try:
        with path.open("rb") as f:
            head = f.read(32)
            if head[:8] == b"\x89PNG\r\n\x1a\n":
                return int.from_bytes(head[16:20], "big"), int.from_bytes(head[20:24], "big")
            if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
                kind = head[12:16]
                if kind == b"VP8X":
                    return 1 + int.from_bytes(head[24:27], "little"), 1 + int.from_bytes(head[27:30], "little")
                if kind == b"VP8 ":
                    f.seek(26)
                    b = f.read(4)
                    return int.from_bytes(b[0:2], "little") & 0x3FFF, int.from_bytes(b[2:4], "little") & 0x3FFF
                if kind == b"VP8L":
                    b = head[21:25]
                    bits = int.from_bytes(b, "little")
                    return (bits & 0x3FFF) + 1, ((bits >> 14) & 0x3FFF) + 1
                return None
            if head[:2] != b"\xff\xd8":
                return None
            f.seek(2)
            while True:
                m = f.read(2)
                if len(m) < 2 or m[0] != 0xFF:
                    return None
                if m[1] in (0xD8, 0x01) or 0xD0 <= m[1] <= 0xD7:
                    continue
                ln = int.from_bytes(f.read(2), "big")
                if m[1] in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
                    b = f.read(5)
                    return int.from_bytes(b[3:5], "big"), int.from_bytes(b[1:3], "big")
                f.seek(ln - 2, 1)
    except (OSError, ValueError):
        return None


def _dims(url: str | None) -> tuple[int, int] | None:
    """"/assets/whats_new/x.jpg" or "/webapp/..." -> (w, h), cached; None for anything else."""
    if not isinstance(url, str) or not url.startswith(("/assets/", "/webapp/")):
        return None
    if url not in _DIMS:
        p = (ROOT / url.lstrip("/")).resolve()
        _DIMS[url] = _image_dims(p) if ROOT in p.parents else None
    return _DIMS[url]


def _sized(out: dict) -> dict:
    d = _dims(out.get("poster")) or _dims(out.get("image"))
    if d and d[0] > 0 and d[1] > 0:
        out["w"], out["h"] = d
    return out


def _clip(c) -> dict | None:
    """One {video|image, poster, label} piece of a hero; local paths only, with its real w/h when known."""
    if not isinstance(c, dict):
        return None
    out = {k: c[k] for k in ("video", "image", "poster") if isinstance(c.get(k), str) and c[k].startswith("/")}
    if not (out.get("video") or out.get("image")):
        return None
    if isinstance(c.get("label"), str):
        out["label"] = c["label"].strip()
    return _sized(out)


def _hero(raw) -> dict | None:
    if not isinstance(raw, dict):
        return None
    kind = raw.get("kind")
    out = {"kind": kind}
    for k in ("title", "caption"):
        if isinstance(raw.get(k), str):
            out[k] = raw[k].strip()
    if isinstance(raw.get("still"), str) and raw["still"].startswith("/"):
        out["still"] = raw["still"]
    if kind == "vertical":
        parts = {k: _clip(raw.get(k)) for k in ("original", "free", "pro")}
        if not all(parts.values()):
            return None
        out.update(parts)
        return out
    if kind == "media":
        c = _clip(raw)
        return {**out, **c} if c else None
    return None


def _how_one(raw) -> dict | None:
    """One how-to clip: {id, title, free: clip, pro: clip}; at least one of free/pro."""
    if not isinstance(raw, dict) or not isinstance(raw.get("id"), str):
        return None
    out = {"id": raw["id"].strip(), "title": str(raw.get("title") or "").strip()}
    for k in ("free", "pro"):
        c = _clip(raw.get(k))
        if c:
            if isinstance((raw.get(k) or {}).get("caption"), str):
                c["caption"] = raw[k]["caption"].strip()
            out[k] = c
    return out if (out.get("free") or out.get("pro")) and out["id"] else None


def _hows(ent: dict) -> list[dict]:
    return [h for h in (_how_one(x) for x in (ent.get("how") or [])) if h] if isinstance(ent, dict) else []


def how(root: Path, how_id: str) -> dict | None:
    """The newest how-to clip with this id, from any version (the feature's own "How it works" link)."""
    pub = _load(root / "whats_new.json")
    for _v, ent in sorted(pub.items(), key=lambda kv: vkey(kv[0]), reverse=True):
        for h in _hows(ent):
            if h["id"] == how_id:
                return h
    return None


def _headline(ent: dict) -> str | None:
    h = ent.get("headline") if isinstance(ent, dict) else None
    return h.strip() if isinstance(h, str) and h.strip() else None


def _showcase(path: Path) -> list[dict]:
    try:
        doc = json.loads(path.read_text("utf-8"))
        return _lines(((doc.get("showcase") or {}).get("pro")))[:3]
    except (OSError, ValueError, AttributeError):
        return []


def _load(path: Path) -> dict:
    try:
        doc = json.loads(path.read_text("utf-8"))
        return {k: v for k, v in doc.items() if isinstance(v, dict) and vkey(k)}
    except (OSError, ValueError):
        return {}


def _tr_lines(raw, tr) -> list:
    """raw lines with their text swapped for the translated line at the same place (media and links kept)."""
    if not isinstance(tr, list):
        return list(raw or [])
    out = []
    for i, it in enumerate(raw or []):
        t = tr[i] if i < len(tr) and isinstance(tr[i], str) and tr[i].strip() else None
        if t is None:
            out.append(it)
        elif isinstance(it, dict):
            out.append({**it, "text": t})
        else:
            out.append(t)
    return out


def pick_lang(lang: str | None, have) -> str | None:
    """The translation key to use for a UI language: exact, then script aware
    for Chinese (zh-Hant for zh-TW/zh-HK, zh-Hans for zh-CN), then the base
    tag (pt-BR -> pt)."""
    if not lang or not have:
        return None
    lang = str(lang)
    if lang in have:
        return lang
    base = lang.split("-")[0].lower()
    if base == "zh":
        lower = {str(k).lower(): k for k in have}
        rest = [p.lower() for p in lang.replace("_", "-").split("-")[1:]]
        want = "zh-hant" if ({"hant", "tw", "hk", "mo"} & set(rest)) else "zh-hans"
        if want in lower:
            return lower[want]
        return None                       # never show the other script
    for k in have:
        if k.lower() == base or k.split("-")[0].lower() == base:
            return k
    return None


def localise(ent: dict, lang: str | None) -> dict:
    """One version's entry as the user reads it: silent -> no lines; otherwise headline/free/pro in their language."""
    if not isinstance(ent, dict):
        return {}
    if ent.get("silent"):
        return {k: v for k, v in ent.items() if k not in ("free", "pro", "headline", "pro_perks", "hero", "how")}
    tr_all = ent.get("i18n") if isinstance(ent.get("i18n"), dict) else {}
    key = pick_lang(lang, tr_all) if lang and str(lang).split("-")[0].lower() != "en" else None
    tr = tr_all.get(key) if key else None
    if not isinstance(tr, dict):
        return ent
    out = dict(ent)
    for k in ("headline", "section"):
        if isinstance(tr.get(k), str) and tr[k].strip():
            out[k] = tr[k]
    for k in ("free", "pro"):
        out[k] = _tr_lines(ent.get(k), tr.get(k))
    if isinstance(ent.get("hero"), dict) and isinstance(tr.get("hero"), dict):
        hero = dict(ent["hero"])
        for k in ("title", "caption"):
            if isinstance(tr["hero"].get(k), str) and tr["hero"][k].strip():
                hero[k] = tr["hero"][k]
        out["hero"] = hero
    if isinstance(ent.get("how"), list) and isinstance(tr.get("how"), dict):
        hows = []
        for h in ent["how"]:
            if not isinstance(h, dict):
                continue
            ht = tr["how"].get(h.get("id"))
            if not isinstance(ht, dict):
                hows.append(h)
                continue
            h2 = dict(h)
            if isinstance(ht.get("title"), str) and ht["title"].strip():
                h2["title"] = ht["title"]
            for side in ("free", "pro"):
                if isinstance(h.get(side), dict) and isinstance(ht.get(side), dict):
                    s2 = dict(h[side])
                    for f in ("label", "caption"):
                        if isinstance(ht[side].get(f), str) and ht[side][f].strip():
                            s2[f] = ht[side][f]
                    h2[side] = s2
            hows.append(h2)
        out["how"] = hows
    return out


def read_seen(state_dir: Path) -> str | None:
    try:
        return str(json.loads((state_dir / "whats_new_seen.json").read_text("utf-8")).get("last_seen") or "") or None
    except (OSError, ValueError, AttributeError):
        return None


def mark_seen(state_dir: Path, version: str) -> bool:
    if not vkey(version):
        return False
    prev = read_seen(state_dir)
    if prev and vkey(prev) > vkey(version):
        return True
    try:
        state_dir.mkdir(parents=True, exist_ok=True)
        tmp = state_dir / "whats_new_seen.json.tmp"
        tmp.write_text(json.dumps({"last_seen": version}), "utf-8")
        tmp.replace(state_dir / "whats_new_seen.json")
        return True
    except OSError:
        return False


def _norm_line(t: str) -> str:
    """A line as the duplicate check reads it: no case, one space, no punctuation or space at the end."""
    return re.sub(r"[\s.!?:;,…]+$", "", re.sub(r"\s+", " ", str(t or "")).strip().lower())


def _same_line(a: str, b: str) -> bool:
    """True when two lines say the same thing: equal, or one is the other with words added at the end (5.0.62
    showed "References on Hailuo H3: build a shot ... keep their look." and the same sentence plus "Switch it on
    under Face to keep." one under the other)."""
    x, y = _norm_line(a), _norm_line(b)
    if not x or not y:
        return False
    short, long_ = (x, y) if len(x) <= len(y) else (y, x)
    return long_ == short or long_.startswith(short + " ") or long_.startswith(short + ".") \
        or long_.startswith(short + ",") or long_.startswith(short + ":")


def dedupe(lines: list[dict]) -> list[dict]:
    """Drop every line that repeats an earlier one (_same_line); the first one stays."""
    out: list[dict] = []
    for ln in lines:
        if not any(_same_line(ln.get("text"), o.get("text")) for o in out):
            out.append(ln)
    return out


def _merge(entries: list[tuple[str, dict]], key: str, extra: dict, pro_user: bool) -> list[dict]:
    out = []
    for ver, ent in sorted(entries, key=lambda e: vkey(e[0]), reverse=True):
        lines = _lines(ent.get(key))
        if key == "pro" and pro_user:
            lines = lines + _lines((extra.get(ver) or {}).get("pro"))
        out += lines
    return dedupe(out)[:MAX_LINES]


def _perk_ids(ent: dict) -> list[str]:
    ids = ent.get("pro_perks") if isinstance(ent, dict) else None
    return [str(i) for i in ids if isinstance(i, str) and i.strip()] if isinstance(ids, list) else []


def _perk_mac_app_only(p: dict | None) -> bool:
    if not isinstance(p, dict):
        return False
    pid = str(p.get("id") or "")
    return bool(p.get("mac_app_only") is True or pid in pro_speed.MAC_APP_ONLY_IN_CODE)


def _perk_lines(ent: dict, perks_path: Path | None = None, lang: str | None = None,
                version: str | None = None, *, mac_app: bool = True) -> list[dict]:
    """The released perks one version names, as What's new lines (text + gain).

    Current summaries pass version=None and never include perks with free_since set,
    nor Mac-app-only perks on Pinokio installs (mac_app=False).
    Dated earlier release entries pass their own version so moved perks stay as history."""
    out = []
    for pid in _perk_ids(ent):
        p = pro_perks.perk(pid, perks_path)
        if version is None and not mac_app and _perk_mac_app_only(p):
            continue
        if pro_perks.released(p) or (version is not None and pro_perks.historical_pro(p, version)):
            out.append(pro_perks.line(p, lang))
    return out


def now_in_pro(picked: list[tuple[str, dict]], pro_lines: list[dict], pro_active: bool,
               perks_path: Path | None = None, lang: str | None = None, *,
               mac_app: bool | None = None) -> dict | None:
    """The Now in Pro block for the top of the window, or None when this release adds nothing to Pro AND nothing
    is being teased (no heading over an empty box). items: the named perks first (newest release first), then the
    plain pro[] lines that are not already a perk's line. coming: the unreleased perks with a 'next' line, teased
    under the items; with no items the block is titled "Coming next in Pro" and the tease is the whole block.
    also: the other released perks' names, for Free users. Perks with free_since set are never included here.
    On Pinokio installs (mac_app=False), Mac-app-only perks are omitted from items, coming and also."""
    is_mac = distribution.is_mac_app() if mac_app is None else bool(mac_app)
    items, seen = [], set()
    for _, ent in sorted(picked, key=lambda e: vkey(e[0]), reverse=True):
        for ln in _perk_lines(ent, perks_path, lang, mac_app=is_mac):
            if ln["id"] not in seen:
                seen.add(ln["id"])
                items.append(ln)
    items = dedupe(items + [dict(ln) for ln in pro_lines])
    coming = [
        c for c in pro_perks.coming(perks_path, lang)
        if c["id"] not in seen and (is_mac or not _perk_mac_app_only(pro_perks.perk(c["id"], perks_path)))
    ][:MAX_COMING]
    if not items and not coming:
        return None
    teasing = not items                      # nothing new for Pro this time: the tease carries the block
    coming_title = COMING_TITLE_MEMBER if pro_active else COMING_TITLE
    title = coming_title if teasing else (NOW_PRO_TITLE_MEMBER if pro_active else NOW_PRO_TITLE)
    also = [] if pro_active else [pro_perks.line(p, lang)["name"] for p in pro_perks.perks(perks_path)
                                  if pro_perks.released(p) and (is_mac or not _perk_mac_app_only(p)) and p["id"] not in seen and p.get("name")][:MAX_ALSO]
    return {"title": title, "teasing": teasing,
            "items": items[:MAX_LINES], "also": also, "also_title": NOW_PRO_ALSO,
            "coming": coming, "coming_title": coming_title, "coming_tag": COMING_TAG,
            "cta": None if pro_active else {"label": NOW_PRO_CTA, "url": pro_perks.pro_url(perks_path)}}


def card(root: Path, state_dir: Path, version: str, pro_active: bool, force: bool = False,
         pack_json: Path | None = None, perks_path: Path | None = None, lang: str | None = None, *,
         mac_app: bool | None = None) -> dict:
    """The card for this Studio, in the user's language (lang, e.g. "es"). show=False when there is nothing new,
    the release is silent, or it was already closed."""
    is_mac = distribution.is_mac_app() if mac_app is None else bool(mac_app)
    pub = {v: localise(e, lang) for v, e in _load(root / "whats_new.json").items()}
    extra = {v: localise(e, lang) for v, e in _load(pack_json).items()} if (pack_json and pro_active) else {}
    last = read_seen(state_dir)
    cur = vkey(version)
    if force or not last:
        picked = [(v, e) for v, e in pub.items() if vkey(v) == cur]   # first run / reopened: this version only
    else:
        picked = [(v, e) for v, e in pub.items() if vkey(last) < vkey(v) <= cur]
    if force or not last:
        picked += [(v, {}) for v in extra if vkey(v) == cur and v not in pub]
    free = _merge(picked, "free", extra, pro_active)
    pro = _merge(picked, "pro", extra, pro_active)
    # A tease alone never opens the window: it rides along with a release that has something to say.
    has_nip_trigger = bool(free or pro or any(_perk_lines(e, perks_path, lang, mac_app=is_mac) for _, e in picked))
    # Owner, 12 Dec 2026: a small release keeps the last big release's Pro news and its buy buttons in the window
    # ("the big release stays on until we have a new big release, and the small stuff keeps changing"). When the
    # versions shown name no Pro perk, the Pro box carries the newest earlier release that did. Pro users get the
    # same block (CONVERSION_RULES.md: both windows lead with it; theirs carries the small "What's in Pro" link).
    nip_picked = picked
    if has_nip_trigger and not pro and not any(_perk_lines(e, perks_path, lang, mac_app=is_mac) for _, e in picked):
        for v, e in sorted(pub.items(), key=lambda kv: vkey(kv[0]), reverse=True):
            if vkey(v) <= cur and _perk_lines(e, perks_path, lang, mac_app=is_mac):
                nip_picked = picked + [(v, {"pro_perks": e.get("pro_perks")})]
                break
    nip = now_in_pro(nip_picked, pro, pro_active, perks_path, lang, mac_app=is_mac) if has_nip_trigger else None
    seen_now = bool(last) and vkey(last) >= cur
    newest = sorted(picked, key=lambda e: vkey(e[0]), reverse=True)
    hero = next((h for h in (_hero(e.get("hero")) for _, e in newest) if h), None)
    hows, seen_how = [], set()
    for _, e in newest:
        for h in _hows(e):
            if h["id"] not in seen_how:
                seen_how.add(h["id"])
                hows.append(h)
    shown = {v for v, _ in picked}
    # A how-to clip shows once: in the current view when it is there, otherwise in the oldest earlier release that
    # carries it (the one that introduced the feature), never repeated down the list.
    how_home: dict[str, str] = {}
    for v, e in sorted(pub.items(), key=lambda kv: vkey(kv[0])):
        if v not in shown and vkey(v) <= cur:
            for h in _hows(e):
                if h["id"] not in seen_how:
                    how_home.setdefault(h["id"], v)
    earlier = []
    for v, e in sorted(pub.items(), key=lambda kv: vkey(kv[0]), reverse=True):
        if v in shown or vkey(v) > cur:
            continue
        ent = {"version": v, "date": e.get("date") if isinstance(e.get("date"), str) else None,
               "headline": _headline(e), "free": _lines(e.get("free")),
               "pro": dedupe([{"text": ln["text"]} for ln in _perk_lines(e, perks_path, lang, version=v)] + _lines(e.get("pro"))),
               "how": [h for h in _hows(e) if how_home.get(h["id"]) == v]}
        h = _hero(e.get("hero"))
        if h and h.get("still"):
            ent["still"] = h["still"]
            d = _dims(h["still"])
            if d:
                ent["still_w"], ent["still_h"] = d
        if ent["free"] or ent["pro"]:
            earlier.append(ent)
    date = next((e.get("date") for _, e in newest if isinstance(e.get("date"), str)), None)
    headline = next((hl for hl in (_headline(e) for _, e in newest) if hl), None)
    # A release may name its everyone-section ("section", e.g. "The Studio, redesigned"); otherwise New for everyone.
    section = next((e["section"] for _, e in newest if isinstance(e.get("section"), str) and e["section"].strip()), None)
    return {
        "version": version, "pro_active": bool(pro_active),
        "show": bool(free or pro or nip) and (force or not seen_now),   # nip alone cannot be set without free/pro
        "title": "What's new in %s" % version,
        "free": free, "pro": pro,
        "free_title": FREE_TITLE, "pro_title": PRO_TITLE, "section": section,
        "thanks": THANKS if pro_active else None,
        "pricing_url": PRICING_URL, "plans_url": PLANS_URL, "changelog_url": CHANGELOG_URL,
        "date": date, "headline": headline, "hero": hero, "how": hows,
        "showcase": [] if pro_active else _showcase(root / "whats_new.json"),
        "earlier": earlier,
        "now_in_pro": nip,
    }
