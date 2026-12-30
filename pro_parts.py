"""Pro parts for a Studio without the Mac app (Pinokio): Remote Control's Mac side and the Pro add-on.

The Mac app installs the whole signed Pro pack as its studio, so `import pro_remote` finds the
compiled module there. A Pinokio Studio is the public tree from GitHub and has no Pro pack. With
its own licence (Settings > Pro, pro_licence.py) it takes ONLY the Remote modules and the Pro add-on
(`_ps`, the sealed module that answers for the Studio-side Pro options: Faster Flex Turbo, Crisper detail,
AI fill, References) out of the same signed pack, from the same server, with the same checks as the
app's ProInstaller:

  1. POST <server>/v1/pro/latest  license_key, instance_id, device_id, app_version
     -> base64 manifest, Ed25519 signature, key id, a short-lived download URL
  2. the manifest signature is checked against the release key compiled in here (pro-2026-10)
  3. the download (header X-Phosphene-Licence) must have the manifest's exact size and sha256
  4. the pack carries the list of its parts (pro_components.json), and the signed manifest carries that list's sha256.
     Exactly the files it marks for a Studio like this one are read out, each with its own size and sha256; nothing else
     of the pack is written anywhere. A manifest may also name every part itself (`parts`: {file: sha256}); that is read
     the same way. A pack from before both (up to 5.2.26) is read by the names below
  5. state/pro_parts/<version>/ + current.json (the signed manifest, each part's sha256)

At start, activate() puts that folder on sys.path only when every part still matches the sha256
recorded at install. The modules check Pro themselves on every request (a signed, unexpired
token for this Mac), so installed parts with a lapsed licence do nothing; a refund removes the
token, not the files. The server is ours or a loopback test server (PHOSPHENE_LICENSE_SERVER).
"""
from __future__ import annotations

import base64
import fcntl
import hashlib
import json
import math
import os
import re
import shutil
import sys
import tarfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

import distribution as _dist

SO = ".cpython-311-darwin.so"
PARTS = ("pro_remote", "pro_remote_crypto", "pro_relay_grant")
# Taken when the pack carries it (every 5.0 pack does). Before 5.0.72 only PARTS were read out, so a
# paying Pinokio user's licence check said "Pro is active" while every option that asks the add-on
# (`_ps.extra`) read Free, and clicking Faster Flex Turbo opened the buy window. An install without it
# is fetched again once (`ADDON` missing from the record, unless the pack had none: `no_addon`).
# Re-voice (since 5.0.78) runs in its own sealed module beside the add-on; a pack without it (before
# 5.0.78) is fetched again once for it, like the add-on (`no_revoice` once a pack had none).
# Faster Ming-Image 0.2 Design (5.0.93): the sealed worker the Studio starts with the Ming Python. Taken
# when the pack carries it; no re-fetch for older packs (the next pack carries it).
# Smart captions (5.0.101): two compiled modules (`pro_captions` and `pro_captions_engine`) loaded inside
# the captions subprocess via `_ps.captions(...)`. An install made before they were extracted is fetched
# again once (`no_captions` once a pack had none).
# Fix small faces (`pro_h3_face`, 23 Dec 2026): the same, `no_h3_face` once a pack had none.
# These names are for packs without a list of parts. Nothing is ever added here: a newer pack says itself what it has.
OPTIONAL = ("_ps", "pro_revoice", "pro_ming", "pro_h3_ultra", "pro_h3_p1", "pro_h3_face", "pro_captions", "pro_captions_engine")
COMPONENTS = "pro_components.json"
ADDON = "_ps" + SO
REVOICE = "pro_revoice" + SO
MING = "pro_ming" + SO
H3_ULTRA = "pro_h3_ultra" + SO
H3_P1 = "pro_h3_p1" + SO
H3_FACE = "pro_h3_face" + SO
CAPTIONS = "pro_captions" + SO
CAPTIONS_ENGINE = "pro_captions_engine" + SO
TRUSTED = {"pro-2026-10": "K/27SibA0PprIa5SZ6W8ITdYs8LExFerEUeiJRMB2qg="}   # the app's ProKeys
MAX_PART = 64 << 20      # one file of a pack; over it, the whole pack is refused
MAX_PARTS, MAX_ALL = 400, 512 << 20
MAX_PACK = 1 << 30
CHECK_EVERY = 24 * 3600
TIMEOUT = 30
SYNC_STATE = "sync_state.json"
COOLDOWN_ERRORS = ("rate_limited", "unreachable", "refused")
_lock = threading.Lock()
_state = {"busy": False, "error": None, "checked_at": None, "restart_needed": False, "rolled_back": None,
          "phase": None, "last_manual": 0.0, "state_root": None}
MANUAL_GAP = 20          # seconds between two manual retries


def _server() -> str:
    try:
        import pro_licence
        return pro_licence._base()
    except Exception:                                               # noqa: BLE001
        return "https://phosphene.video/api"


def _trusted() -> dict:
    keys = dict(TRUSTED)
    # A loopback test server may sign with a test key; never the real server.
    dev = (os.environ.get("PHOSPHENE_PRO_TEST_KEY") or "").strip()
    host = urllib.parse.urlparse(_server()).hostname
    if dev and host in ("127.0.0.1", "localhost", "::1") and re.fullmatch(r"[A-Za-z0-9+/]{43}=", dev):
        keys["test"] = dev
    return keys


def state_dir() -> Path:
    raw = (os.environ.get("LTX_STATE_DIR") or "").strip()
    return Path(raw) if raw else Path(__file__).resolve().parent / "state"


def root() -> Path:
    return state_dir() / "pro_parts"


def _sha(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def _read_json(name: str) -> dict | None:
    try:
        d = json.loads((root() / name).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not (isinstance(d, dict) and isinstance(d.get("version"), str) and isinstance(d.get("files"), dict)):
        return None
    if not re.fullmatch(r"[A-Za-z0-9._+-]{1,96}", d["version"]):
        return None
    if not re.fullmatch(r"[A-Za-z0-9._+-]{1,120}", str(d.get("dir", d["version"]))):
        return None
    return d


def _record() -> dict | None:
    return _read_json("current.json")


def _previous() -> dict | None:
    return _read_json("previous.json")


def _dir_of(rec: dict) -> Path:
    return root() / str(rec.get("dir") or rec["version"])


def _trusted_record(rec: dict) -> bool:
    """A restored install is trusted only if the signed manifest saved with it still verifies against a
    release key we know and names this version (the local file hashes alone prove nothing about who
    signed them)."""
    try:
        offer = {"key_id": rec.get("key_id"), "manifest": rec.get("manifest"), "signature": rec.get("signature")}
        import pro_token
        pk = _trusted().get(str(offer["key_id"]))
        if not pk:
            return False
        msg = _b64(str(offer["manifest"]))
        if not pro_token.ed25519_verify(_b64(pk), msg, _b64(str(offer["signature"]))):
            return False
        m = json.loads(msg.decode("utf-8"))
        return isinstance(m, dict) and m.get("version") == rec["version"] and m.get("component") == "panel"
    except (ValueError, TypeError, KeyError):
        return False


_PATH = r"[A-Za-z0-9_][A-Za-z0-9_.-]*(?:/[A-Za-z0-9_][A-Za-z0-9_.-]*){0,4}"


def _component_list(data: bytes, want: str) -> dict:
    """path -> {sha256, bytes, mode} of what this Studio takes out of the pack. `want`: the sha256 in the signed manifest."""
    if hashlib.sha256(data).hexdigest() != want:
        raise ValueError("bad_part")
    doc = json.loads(data.decode("utf-8"))
    rows = [r for r in doc["files"] if r["pinokio"] is True] if doc.get("schema") == 1 else []
    out, total = {}, 0
    for r in rows:
        path, size = r["path"], r["bytes"]
        if (not isinstance(path, str) or not re.fullmatch(_PATH, path)
                or path in out or path == COMPONENTS or r["mode"] not in ("644", "755")
                or not re.fullmatch(r"[0-9a-f]{64}", str(r["sha256"])) or type(size) is not int or not 0 < size <= MAX_PART
                or r["kind"] not in ("module", "helper", "licence")
                or (r["kind"] == "module" and ("/" in path or not path.endswith(SO)))):
            raise ValueError("bad_part")
        total += size
        out[path] = {"sha256": r["sha256"], "bytes": size, "mode": r["mode"]}
    if not out or len(out) > MAX_PARTS or total > MAX_ALL:
        raise ValueError("bad_part")
    return out


def _signed_components(rec: dict) -> str:
    """The sha256 of the pack's list of parts, from the signed manifest kept with the install. Empty: a pack without one."""
    try:
        v = json.loads(_b64(str(rec.get("manifest"))).decode("utf-8")).get("components_sha256")
    except (ValueError, TypeError, AttributeError):
        return ""
    return v if isinstance(v, str) and re.fullmatch(r"[0-9a-f]{64}", v) else ""


def _named_parts(rec: dict) -> dict:
    """The same rows from a signed manifest that names every part itself (`parts`). A Studio that read such a pack leaves
    this install to the next one. Empty: the manifest has none, or it has a list."""
    try:
        m = json.loads(_b64(str(rec.get("manifest"))).decode("utf-8"))
        named = m.get("parts") if not m.get("components_sha256") else None
    except (ValueError, TypeError, AttributeError):
        return {}
    if not named:
        return {}
    if (not isinstance(named, dict) or len(named) > MAX_PARTS or {p + SO for p in PARTS} - set(named)
            or not all(re.fullmatch(_PATH, k) and re.fullmatch(r"[0-9a-f]{64}", str(v)) for k, v in named.items())
            or any(k.endswith((".py", ".pyc", ".pth", ".dylib")) or (k.endswith(".so") and ("/" in k or not k.endswith(SO))) for k in named)):
        raise ValueError("bad_part")
    return {k: {"sha256": v, "bytes": None, "mode": "755" if re.fullmatch(r"[a-z0-9_]+_bin/[^/]+", k) else "644"} for k, v in named.items()}


def _verified_list(rec: dict, d: Path, want: str) -> str | None:
    """An install from a pack with a list: every part there, exactly as signed, and no code beside them."""
    try:
        files = _component_list((d / COMPONENTS).read_bytes(), want) if want else _named_parts(rec)
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return None
    if {p + SO for p in PARTS} - set(files) or set(rec["files"]) != set(files) | ({COMPONENTS} if want else set()):
        return None
    for name, row in files.items():
        p = d / name
        if (p.is_symlink() or p.parent.is_symlink() or not p.is_file() or row["bytes"] not in (None, p.stat().st_size)
                or _sha(p) != row["sha256"]):
            return None
        if row["mode"] == "755" and not os.access(p, os.X_OK):
            return None
    for p in d.rglob("*"):
        if p.is_symlink() or (p.suffix in (".so", ".py", ".pyc", ".dylib", ".pth") and p.relative_to(d).as_posix() not in files):
            return None
    return str(d)


def _takes_named(rec: dict) -> bool:
    """This install was taken by a manifest that names every part, not by the names an older Studio knew."""
    try:
        named = set(_named_parts(rec))
    except ValueError:
        return True             # a signed list nobody can read is never trusted: _verified_list refuses it
    return bool(named) and named == set(rec["files"])


def _verified(rec: dict | None) -> str | None:
    if not rec:
        return None
    d = _dir_of(rec)
    listed = _signed_components(rec)
    if listed and COMPONENTS in rec["files"]:
        return _verified_list(rec, d, listed) if _trusted_record(rec) else None
    if not listed and _takes_named(rec):
        return _verified_list(rec, d, "") if _trusted_record(rec) else None
    want = {p + SO for p in PARTS}
    allowed = want | {p + SO for p in OPTIONAL}
    if not (want <= set(rec["files"]) <= allowed) or not _trusted_record(rec):
        return None
    try:
        signed = _named_parts(rec)
    except ValueError:
        return None
    for name, sha in rec["files"].items():
        p = d / name
        if p.is_symlink() or not p.is_file() or _sha(p) != sha or signed.get(name, {"sha256": sha})["sha256"] != sha:
            return None                 # where the signature names a part, it has the last word, not our own note
    return str(d)


def installed() -> str | None:
    """The verified parts folder, or None."""
    return _verified(_record())


def addon_installed() -> bool:
    """The verified install carries the Pro add-on (`_ps`)."""
    rec = _record()
    return bool(rec and ADDON in rec.get("files", {}) and installed())


def _needs_addon(rec: dict | None) -> bool:
    """An install that has less than its pack offers: fetch the same version again, once. With a list of parts that is
    never a guess; without one (packs up to 5.2.26) it is the parts this Studio learned about later."""
    if not rec:
        return False
    files = rec.get("files", {})
    if _signed_components(rec):
        return COMPONENTS not in files          # an older Studio took it by names; this one can read the list
    try:
        if _named_parts(rec):
            return not _takes_named(rec)
    except ValueError:
        return False
    return ((ADDON not in files and not rec.get("no_addon"))
            or (REVOICE not in files and not rec.get("no_revoice"))
            or (H3_ULTRA not in files and not rec.get("no_h3_ultra"))
            or (H3_FACE not in files and not rec.get("no_h3_face"))
            or ((CAPTIONS not in files or CAPTIONS_ENGINE not in files) and not rec.get("no_captions")))


def _read_sync_state() -> dict:
    """Persisted retry cooldown/error for pending Pro parts sync (survives restarts)."""
    try:
        d = json.loads((root() / SYNC_STATE).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    if not isinstance(d, dict):
        return {}
    out = {}
    ra = d.get("retry_after")
    if isinstance(ra, (int, float)) and math.isfinite(ra) and ra > 0:
        out["retry_after"] = float(ra)
    err = d.get("error")
    if isinstance(err, str) and err:
        out["error"] = err[:60]
    av = d.get("app_version")
    if isinstance(av, str) and av:
        out["app_version"] = av[:64]
    ca = d.get("checked_at")
    if isinstance(ca, (int, float)) and math.isfinite(ca) and ca > 0:
        out["checked_at"] = int(ca)
    return out


def _write_sync_state(doc: dict | None) -> None:
    path = root() / SYNC_STATE
    if doc is None:
        try:
            path.unlink(missing_ok=True)
        except OSError:
            pass
        return
    part = None
    try:
        root().mkdir(parents=True, exist_ok=True)
        part = root() / (".sync.%s.tmp" % os.urandom(4).hex())
        part.write_text(json.dumps(doc, indent=1, sort_keys=True), encoding="utf-8")
        os.replace(part, path)
    except OSError:
        if part is not None:
            try:
                part.unlink(missing_ok=True)
            except OSError:
                pass


def cooldown_remaining(now: float | None = None, sync: dict | None = None) -> int:
    """Seconds remaining in the persisted retry cooldown (0 when a retry is allowed)."""
    sync = _read_sync_state() if sync is None else sync
    ra = sync.get("retry_after")
    if not isinstance(ra, (int, float)) or ra <= 0:
        return 0
    now = time.time() if now is None else now
    rem = ra - now
    if rem <= 0:
        return 0
    return min(RETRY, int(math.ceil(rem)))


def _needs_version_sync(rec: dict | None = None) -> bool:
    """Parts follow the Studio version: when an installed parts record was fetched under a
    different Studio version, keep syncing (honoring retry cooldown) until a fetch succeeds,
    even if automatic Studio updates are switched off."""
    rec = _record() if rec is None else rec
    if not rec:
        return False
    return rec.get("app_version") != _version()


def _stamp_app_version(rec: dict, app_version: str) -> None:
    """Record that this verified parts install was checked under `app_version` (avoids re-fetching
    on every start when the Studio bumped without a newer Pro pack)."""
    if rec.get("app_version") == app_version:
        return
    updated = dict(rec, app_version=app_version)
    part = root() / (".current.%s.tmp" % os.urandom(4).hex())
    try:
        part.write_text(json.dumps(updated, indent=1, sort_keys=True), encoding="utf-8")
        os.replace(part, root() / "current.json")
    except OSError:
        try:
            part.unlink(missing_ok=True)
        except OSError:
            pass


def addon_bundle() -> str | None:
    """The Pro pack version the add-on THIS process answers with is sealed to: the licence pass must be
    issued for it (the seal refuses a pass for another pack: wrong_bundle). The loaded module wins over
    the record (a newer install on disk waits for the next start)."""
    mod = sys.modules.get("_ps")
    if mod is not None:
        try:
            b = (mod._pro_seal_status() or {}).get("bundle")
            if isinstance(b, str) and re.fullmatch(r"[A-Za-z0-9._+-]{1,64}", b):
                return b
        except Exception:                                           # noqa: BLE001
            pass
    rec = _record()
    if rec and ADDON in rec.get("files", {}) and installed():
        return rec["version"]
    return None


def rollback() -> str | None:
    """The current install failed a check: switch back to the verified previous version (atomic
    pointer swap). Returns the folder now current, or None when there is nothing to go back to."""
    prev = _previous()
    d = _verified(prev)
    if not d:
        return None
    cur = root() / "current.json"
    part = root() / (".current.%s.tmp" % os.urandom(4).hex())
    try:
        part.write_text(json.dumps(prev, indent=1, sort_keys=True), encoding="utf-8")
        os.replace(part, cur)
    except OSError:
        return None
    with _lock:
        _state["rolled_back"] = prev["version"]
        _state["state_root"] = str(root())
    return d


def activate() -> str | None:
    """Called before `import pro_remote`. The Mac app's studio IS the Pro pack: nothing to do."""
    if _dist.is_mac_app():
        return None
    try:
        d = installed()
        if not d and _record() is not None:
            d = rollback()          # the current one no longer verifies: use the last good one
    except OSError:
        return None
    if d and d not in sys.path:
        sys.path.insert(0, d)
    return d


def _licence() -> dict | None:
    try:
        import pro_licence
        rec = pro_licence.load()
    except Exception:                                               # noqa: BLE001
        return None
    if not isinstance(rec, dict) or rec.get("status") not in (None, "active"):
        return None
    key, iid, dev = rec.get("key"), rec.get("instance_id"), rec.get("device")
    if not all(isinstance(v, str) and v for v in (key, iid, dev)):
        return None
    return {"key": key, "instance_id": iid, "device": dev}


def _version() -> str:
    try:
        return (Path(__file__).resolve().parent / "VERSION").read_text().strip() or "0"
    except OSError:
        return "0"


def _vt(v: str) -> tuple:
    return tuple(int(x) for x in re.findall(r"\d+", v.split("-")[0])[:3])


def _b64(s: str) -> bytes:
    return base64.b64decode(s, validate=True)


def _verify(offer: dict) -> tuple[dict, bytes]:
    import pro_token
    pk = _trusted().get(str(offer.get("key_id", "")))
    if not pk:
        raise ValueError("unknown_key")
    msg = _b64(str(offer.get("manifest", "")))
    if not pro_token.ed25519_verify(_b64(pk), msg, _b64(str(offer.get("signature", "")))):
        raise ValueError("bad_signature")
    m = json.loads(msg.decode("utf-8"))
    if not (isinstance(m, dict) and m.get("schema") == 1 and m.get("channel") == "pro" and m.get("component") == "panel"):
        raise ValueError("bad_manifest")
    if not isinstance(m.get("version"), str) or not re.fullmatch(r"[A-Za-z0-9._+-]{1,96}", m["version"]) \
            or not re.fullmatch(r"[A-Za-z0-9._+-]{1,160}", str(m.get("object", ""))) \
            or not re.fullmatch(r"[0-9a-f]{64}", str(m.get("sha256", ""))) \
            or not 0 < int(m.get("bytes", 0)) <= MAX_PACK or not 0 <= int(m.get("strip_components", -1)) <= 3:
        raise ValueError("bad_manifest")
    if _vt(str(m.get("min_app", "0"))) > _vt(_version()):
        raise ValueError("studio_too_old")
    return m, msg


class _SameOriginRedirect(urllib.request.HTTPRedirectHandler):
    def __init__(self, scheme: str, hostname: str, port):
        self._origin = (scheme, hostname, port)

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        u = urllib.parse.urlparse(newurl)
        if (u.scheme, u.hostname, u.port) != self._origin:
            raise ValueError("bad_url")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _download(url: str, dest: Path, size: int, licence: str, opener) -> None:
    u = urllib.parse.urlparse(url)
    base = urllib.parse.urlparse(_server())
    if u.scheme != base.scheme or u.hostname != base.hostname or u.port != base.port:
        raise ValueError("bad_url")           # the licence header only ever goes to our server
    n = dest.stat().st_size if dest.exists() else 0
    if n == size:
        return                         # caller checks the signed hash before extraction
    if n > size:
        dest.rename(dest.with_name(dest.name + ".invalid-" + os.urandom(4).hex()))
        n = 0
    headers = {"X-Phosphene-Licence": licence, "User-Agent": "Phosphene-Studio"}
    if n:
        headers["Range"] = "bytes=%d-" % n
    req = urllib.request.Request(url, headers=headers)
    _open = opener or urllib.request.build_opener(
        _SameOriginRedirect(base.scheme, base.hostname, base.port)
    ).open
    with _open(req, timeout=TIMEOUT) as r:
        if n and getattr(r, "status", 200) == 206:
            expected = "bytes %d-" % n
            if not r.headers.get("Content-Range", "").startswith(expected):
                raise ValueError("range")
            mode = "ab"
        else:
            # A server without Range support sends the complete object.
            n, mode = 0, "wb"
        with open(dest, mode) as f:
            while True:
                b = r.read(1 << 20)
                if not b:
                    break
                n += len(b)
                if n > size:
                    raise ValueError("size")
                f.write(b)
                f.flush()               # a crash keeps every received block
    if n != size:
        raise ValueError("size")


def _write_part(out: Path, name: str, data: bytes, mode: int = 0o644) -> str:
    to = out / name
    to.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(to, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, mode)
    with os.fdopen(fd, "wb") as f:
        f.write(data)
    if mode & 0o100:
        to.chmod(mode)              # whatever the umask is: a helper that cannot start is a broken install
    return hashlib.sha256(data).hexdigest()


def _member(t, mem, limit=MAX_PART) -> bytes:
    if not mem.isreg() or mem.size > limit:
        raise ValueError("bad_part")
    data = t.extractfile(mem).read(limit + 1)
    if len(data) != mem.size:
        raise ValueError("bad_part")
    return data


def _extract_list(pack: Path, strip: int, out: Path, want: str, named: dict | None = None) -> dict:
    """The parts of a pack that carries its own list. The list first (its sha256 is in the signed manifest), then exactly
    what it marks for this Studio. A part that is missing, twice or different refuses the whole pack."""
    def rel(mem):
        parts = [x for x in mem.name.split("/") if x not in ("", ".")]
        return "/".join(parts[strip:]) if len(parts) > strip else ""

    data, files = None, named
    if not named:
        with tarfile.open(pack, "r:gz") as t:
            data = next((_member(t, mem, 1 << 20) for mem in t if rel(mem) == COMPONENTS), None)
        if data is None:
            raise ValueError("bad_part")
        files = _component_list(data, want)
    if {p + SO for p in PARTS} - set(files):
        raise ValueError("pack_without_remote")
    got = {}
    with tarfile.open(pack, "r:gz") as t:
        for mem in t:
            name = rel(mem)
            row = files.get(name)
            if row is None:
                continue
            body = _member(t, mem)
            if name in got or row["bytes"] not in (None, len(body)):
                raise ValueError("bad_part")
            got[name] = _write_part(out, name, body, 0o755 if row["mode"] == "755" else 0o644)
            if got[name] != row["sha256"]:
                raise ValueError("bad_part")
    if set(got) != set(files):
        raise ValueError("bad_part")
    if data is not None:
        got[COMPONENTS] = _write_part(out, COMPONENTS, data)
    return got


def _extract(pack: Path, strip: int, out: Path, listed: str = "", named: dict | None = None) -> dict:
    if listed or named:
        return _extract_list(pack, strip, out, listed, named)
    need = {p + SO for p in PARTS}
    want = need | {p + SO for p in OPTIONAL}
    got = {}
    with tarfile.open(pack, "r:gz") as t:
        for mem in t:
            parts = [x for x in mem.name.split("/") if x not in ("", ".")]
            if len(parts) != strip + 1 or parts[-1] not in want:
                continue
            if parts[-1] in got:
                raise ValueError("bad_part")
            got[parts[-1]] = _write_part(out, parts[-1], _member(t, mem))
    if not need <= set(got):
        raise ValueError("pack_without_remote")
    return got


def _automatic_allowed() -> bool:
    P = _P[0]
    return P is not None and getattr(P, "get_settings", lambda: {})().get("update_automatically", True) is not False


def fetch(opener=None, *, automatic=False) -> dict:
    """Install or update the parts. {ok, version | error}. Never raises."""
    if _dist.is_mac_app():
        return {"ok": False, "error": "mac_app"}
    if automatic and not _automatic_allowed():
        return {"ok": False, "error": "automatic_updates_off"}
    lic = _licence()
    if not lic:
        return {"ok": False, "error": "no_licence"}
    with _lock:
        if _state["busy"]:
            return {"ok": False, "error": "busy"}
        _state["busy"] = True
    tmp = None
    download_lock = None
    try:
        # Different Studio processes may share state. Protect the resumable archive and
        # activation with a kernel lock that is released even when a process crashes.
        root().mkdir(parents=True, exist_ok=True)
        download_lock = open(root() / ".download.lock", "a")
        try:
            fcntl.flock(download_lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return _done({"ok": False, "error": "busy"})
        form = urllib.parse.urlencode({"license_key": lic["key"], "instance_id": lic["instance_id"],
                                       "device_id": lic["device"], "app_version": _version()}).encode()
        req = urllib.request.Request(_server() + "/v1/pro/latest", data=form, method="POST", headers={
            "Content-Type": "application/x-www-form-urlencoded", "Accept": "application/json",
            "User-Agent": "Phosphene-Studio"})
        try:
            with (opener or urllib.request.urlopen)(req, timeout=TIMEOUT) as r:
                offer = json.loads(r.read(1 << 16).decode("utf-8"))
        except urllib.error.HTTPError as e:
            try:
                why = json.loads(e.read(1 << 12).decode("utf-8")).get("error") or "refused"
            except (ValueError, AttributeError):
                why = "refused"
            return _done({"ok": False, "error": str(why)[:60]})
        except (urllib.error.URLError, OSError, ValueError):
            return _done({"ok": False, "error": "unreachable"})
        m, msg = _verify(offer)
        rec = _record()
        if rec and rec["version"] == m["version"] and installed() and not _needs_addon(rec):
            _stamp_app_version(rec, _version())
            return _done({"ok": True, "version": m["version"], "changed": False})
        root().mkdir(parents=True, exist_ok=True)
        tmp = root() / (".fetch-%d-%s" % (os.getpid(), os.urandom(4).hex()))
        tmp.mkdir()
        _phase("downloading")
        downloads = root() / "downloads"
        downloads.mkdir(exist_ok=True)
        pack = downloads / (m["sha256"] + ".tar.gz")
        _download(str(offer.get("url", "")), pack, int(m["bytes"]), lic["key"], opener)
        _phase("verifying")
        if _sha(pack) != m["sha256"]:
            pack.rename(pack.with_name(pack.name + ".invalid-" + os.urandom(4).hex()))
            raise ValueError("hash")
        out = tmp / "parts"
        out.mkdir()
        signed = {"manifest": offer["manifest"]}
        files = _extract(pack, int(m["strip_components"]), out, _signed_components(signed), _named_parts(signed))
        # A unique folder per install attempt: the version that is running is never touched.
        dest_name = "%s.%s" % (m["version"], os.urandom(3).hex())
        dest = root() / dest_name
        if not _probe(out):                       # a correctly signed package that cannot load here is refused
            raise ValueError("incompatible")
        # The user may switch updates off while the download/probe is running.
        if automatic and not _automatic_allowed():
            _phase(None)
            return {"ok": False, "error": "automatic_updates_off"}
        os.replace(out, dest)
        doc = {"version": m["version"], "dir": dest_name, "files": files, "key_id": offer["key_id"],
               "manifest": offer["manifest"], "signature": offer["signature"],
               "app_version": _version(), "installed_at": int(time.time())}
        if ADDON not in files:
            doc["no_addon"] = True                  # this pack has none: do not fetch it again for that
        if REVOICE not in files:
            doc["no_revoice"] = True
        if H3_ULTRA not in files:
            doc["no_h3_ultra"] = True
        if H3_FACE not in files:
            doc["no_h3_face"] = True
        if CAPTIONS not in files or CAPTIONS_ENGINE not in files:
            doc["no_captions"] = True
        old = _record()
        old_ok = _verified(old) if old else None
        cur = root() / "current.json"
        part = root() / (".current.%s.tmp" % os.urandom(4).hex())
        try:
            part.write_text(json.dumps(doc, indent=1, sort_keys=True), encoding="utf-8")
            if old_ok:                              # keep one verified previous version to roll back to
                pj = root() / (".previous.%s.tmp" % os.urandom(4).hex())
                pj.write_text(json.dumps(old, indent=1, sort_keys=True), encoding="utf-8")
                os.replace(pj, root() / "previous.json")
            os.replace(part, cur)                   # the atomic switch
        except OSError:
            shutil.rmtree(dest, ignore_errors=True)
            raise
        try:
            for dl in downloads.iterdir():
                if dl.is_file():
                    dl.unlink(missing_ok=True)
        except OSError:
            pass
        _prune(keep={dest_name})
        return _done({"ok": True, "version": m["version"], "changed": True})
    except (ValueError, KeyError, TypeError, AttributeError, OSError, tarfile.TarError) as e:
        return _done({"ok": False, "error": (e.args[0] if isinstance(e, ValueError) and e.args else type(e).__name__)[:60]})
    finally:
        if download_lock is not None:
            download_lock.close()
        if tmp is not None:
            shutil.rmtree(tmp, ignore_errors=True)
        with _lock:
            _state["busy"] = False


def _phase(name) -> None:
    with _lock:
        _state["phase"] = name


def _probe(parts_dir: Path) -> bool:
    """Would these modules import on this Studio? Tried in a throw-away interpreter with ONLY this
    folder in front, so a bad build is refused before it replaces anything.

    Token-gated optional modules (`pro_captions`, `pro_captions_engine`, `pro_revoice`, `pro_ming`,
    `pro_h3_ultra`, every whole Pro feature's) are intentionally NOT imported here: `_probe` runs without a licence token,
    and `pro_captions` raises `_PhsNotActive` at import time when no token is present."""
    import subprocess
    if not PROBE:
        return True
    code = "import sys; sys.path[:0] = [sys.argv[1], sys.argv[2]]; import pro_remote_crypto, pro_remote, pro_relay_grant"
    if (parts_dir / ADDON).is_file():
        code += ", _ps"
    try:
        r = subprocess.run([sys.executable, "-I", "-c", code, str(parts_dir), str(Path(__file__).resolve().parent)],
                           capture_output=True, timeout=60, cwd=str(parts_dir),
                           env={"PATH": "/usr/bin:/bin", "PHOSPHENE_PROBE": "1"})
    except (OSError, subprocess.SubprocessError):
        return False
    return r.returncode == 0


PROBE = True


def _prune(keep: set) -> None:
    """Remove install folders that are neither current nor the kept previous."""
    prev = _previous()
    if prev:
        keep.add(str(prev.get("dir") or prev["version"]))
    # And the one this Studio runs from: two updates without a restart made it neither, and Agent mode starts a new
    # process from that folder for every message (28 Dec 2026). The next start's update removes it.
    keep |= {Path(p).name for p in sys.path if p and Path(p).parent == root()}
    try:
        for p in root().iterdir():
            if p.is_dir() and p.name != "downloads" and not p.name.startswith(".") and p.name not in keep:
                shutil.rmtree(p, ignore_errors=True)
    except OSError:
        pass


def _done(r: dict) -> dict:
    now = time.time()
    ok = bool(r.get("ok"))
    err = None if ok else r.get("error")
    if ok:
        _write_sync_state(None)
    elif err and err not in ("busy", "no_licence", "mac_app", "automatic_updates_off"):
        _write_sync_state({
            "app_version": _version(),
            "error": str(err)[:60],
            "retry_after": now + RETRY,
            "checked_at": int(now),
        })
    with _lock:
        _state["error"] = err
        _state["checked_at"] = int(now)
        _state["phase"] = None
        _state["state_root"] = str(root())
    return r


PLAIN = {
    "no_licence": "Remote Control needs your Pro licence key in this Studio. Paste it in Settings > Pro.",
    "unreachable": "The licence server could not be reached. Check the internet connection.",
    "rate_limited": "The download server asked to wait; Phosphene will try again automatically.",
    "refused": "The licence server could not offer the Pro components right now; Phosphene will try again automatically.",
    "busy": "Already working on it.",
    "bad_signature": "The downloaded Pro components did not pass the signature check, so they were not installed. Try again; if it repeats, contact support.",
    "hash": "The download was damaged (its checksum did not match). Nothing was installed. Try again.",
    "size": "The download was cut short or the wrong size. Nothing was installed. Try again.",
    "range": "The download could not continue cleanly. Nothing was installed. Try again.",
    "incompatible": "These Pro components cannot run on this Studio yet. Your previous version stays in use. Update the Studio or try again later.",
    "studio_too_old": "These Pro components need a newer Studio. Update Phosphene in Pinokio, then try again.",
    "pack_without_remote": "The Pro download did not contain Remote Control. Contact support.",
    "bad_url": "The download address was refused for safety. Contact support.",
    "bad_part": "The Pro download did not match its signed list, so nothing was installed. Try again; if it repeats, contact support.",
    "OSError": "The components could not be saved (is the disk full?). Free some space and try again.",
    "TarError": "The download could not be unpacked. Try again.",
    "licence_not_active": "Your licence is not active, so the components were not offered. Check Settings > Pro.",
}


def explain(code) -> str | None:
    if not code:
        return None
    return PLAIN.get(str(code), "Remote Control could not be installed. Try again, or contact support.")


def status() -> dict:
    rec = _record()
    cur_root = str(root())
    with _lock:
        st = dict(_state)
    same_root = st.get("state_root") in (None, cur_root)
    ok = bool(rec and installed())
    sync = _read_sync_state()
    now = time.time()
    rem = cooldown_remaining(now, sync)
    err = st["error"] if same_root else None
    checked_at = st["checked_at"] if same_root else None
    if err is None and sync.get("error"):
        if rem > 0 or _needs_version_sync(rec) or not ok:
            err = sync.get("error")
            checked_at = checked_at or sync.get("checked_at")
    retry_after = float(sync["retry_after"]) if rem > 0 and "retry_after" in sync else None
    return {"installed": rec["version"] if ok else None, "app_version": rec.get("app_version") if ok else None,
            "addon": bool(ok and ADDON in rec.get("files", {})),
            "busy": st["busy"], "phase": st["phase"],
            "error": err, "message": explain(err), "checked_at": checked_at,
            "retry_after": retry_after, "cooldown_seconds": rem,
            "restart_needed": st["restart_needed"] if same_root else False,
            "rolled_back": st["rolled_back"] if same_root else None}


def retry_now() -> dict:
    """Settings > Remote 'Try again': one background attempt, rate limited, never stacks up."""
    if _dist.is_mac_app():
        return {"ok": False, "error": "mac_app"}
    if not _licence():
        return {"ok": False, "error": "no_licence", "message": explain("no_licence")}
    sync = _read_sync_state()
    now = time.time()
    rem = cooldown_remaining(now, sync)
    if rem > 0 and sync.get("error") in COOLDOWN_ERRORS:
        return {"ok": True, "started": False, "cooldown": rem,
                "message": "Waiting before trying again; Phosphene will retry automatically."}
    with _lock:
        if _state["busy"]:
            return {"ok": True, "started": False, "message": "Already working on it."}
        if now - _state["last_manual"] < MANUAL_GAP:
            return {"ok": True, "started": False, "message": "Just tried; give it a few seconds."}
        _state["last_manual"] = now
        _state["phase"] = "checking"
    threading.Thread(target=_manual_run, name="pro-parts-retry", daemon=True).start()
    return {"ok": True, "started": True}


_P = [None]


def _loaded_in_process(P) -> bool:
    """True when compiled Pro parts from an earlier install are already loaded in this process."""
    return (P is not None and getattr(P, "pro_remote", None) is not None) or (sys.modules.get("_ps") is not None)


def _finish_fetch(P, r: dict | None) -> None:
    if r is None:
        return
    if not r.get("ok"):
        if P is not None:
            _refresh(P)
        return
    if r.get("changed") and _loaded_in_process(P):
        with _lock:
            _state["restart_needed"] = True
            _state["state_root"] = str(root())
    if P is not None:
        _bring_up(P)


def _manual_run() -> None:
    r = fetch()
    _finish_fetch(_P[0], r)


def _bring_up(P) -> None:
    """Newly installed parts start without a Studio restart (routes look P.pro_remote up live)."""
    if getattr(P, "pro_remote", None) is not None:
        if sys.modules.get("_ps") is None:
            activate()                                 # the add-on was never loaded: the new folder goes first, no restart
        _refresh(P)
        return
    if sys.modules.get("_ps") is not None:
        # The old add-on is already imported (cannot be unloaded in-process); refresh Studio caches so
        # pro_addon_state sees restart_needed instead of leaving options stuck.
        _refresh(P)
        return
    if activate() is None:
        return
    _refresh(P)
    try:
        import importlib
        mod = importlib.import_module("pro_remote")
    except Exception as exc:                                        # noqa: BLE001
        print(f"[remote] Pro parts did not load: {type(exc).__name__}", flush=True)
        back = rollback()                                           # the next start uses the last good version
        with _lock:
            _state["error"] = "incompatible"
            _state["restart_needed"] = bool(back)
            _state["state_root"] = str(root())
        return
    P.pro_remote = mod
    try:
        from panel import remote_analytics
        remote_analytics.install(P, mod)
    except Exception:                                               # noqa: BLE001
        pass
    mod.boot(P)


def _refresh(P) -> None:
    """New parts on sys.path: the Studio forgets what it cached about Pro options (the H3 block)."""
    for name in ("h3_status_invalidate", "pro_addon_changed"):
        fn = getattr(P, name, None)
        if callable(fn):
            try:
                fn()
            except Exception:                                       # noqa: BLE001
                pass


IDLE_POLL = 30          # no licence yet: a licence pasted in Settings > Pro is noticed this fast
RETRY = 15 * 60         # the server refused or was unreachable (it allows a few offers a day)


def _next_wait(r: dict | None) -> int:
    if r is None:
        return IDLE_POLL
    return CHECK_EVERY if r.get("ok") else RETRY


def start(P, sleep=time.sleep, rounds=None) -> bool:
    """Background: fetch as soon as the Studio has a licence (at start, or within IDLE_POLL of
    activating one), then once a day; retry a failure after RETRY."""
    if _dist.is_mac_app():
        return False

    _P[0] = P

    def loop():
        n = 0
        while rounds is None or n < rounds:
            n += 1
            r = None
            wait = None
            if _licence():
                want_auto = _automatic_allowed()
                want_sync = (not want_auto) and _needs_version_sync()
                if want_auto or want_sync:
                    rem = cooldown_remaining()
                    if rem > 0:
                        wait = rem
                    else:
                        r = fetch(automatic=True) if want_auto else fetch()
            _finish_fetch(P, r)
            sleep(wait if wait is not None else _next_wait(r))
    if rounds is not None:
        loop()
        return True
    threading.Thread(target=loop, name="pro-parts", daemon=True).start()
    return True
