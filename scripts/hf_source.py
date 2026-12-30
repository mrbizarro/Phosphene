#!/usr/bin/env python3
"""Where Hugging Face files come from: huggingface.co, or the China mirror when it cannot be reached.

WHY THIS EXISTS (5.0.76, owner-approved 20 Nov 2026). huggingface.co is blocked in mainland
China. A Founding customer's Hailuo H3 install died at "Downloading the model" with
`curl: (28) Failed to connect to huggingface.co port 443 after 30003 ms`, and the fleet shows
the default picture model failing the same way on Macs in China. hf-mirror.com serves the
same public files at the same paths. This module decides, once per session, which of the two
a download uses, and gives every downloader the same rules for the mirror.

THE RULES (security review of 20 Nov 2026)
  * Hugging Face first. One quick probe (a few seconds) decides the source for the session
    and is remembered for CACHE_TTL_S, so a China user does not wait 30 s per file. A real
    download that then fails to CONNECT to huggingface.co also switches the session.
  * Only a connection failure switches: never a 401/403/404/429 (those are answers).
  * The mirror is NOT trusted. Every file taken from it is checked against a size and SHA-256
    written down in advance from huggingface.co itself: either the pins a downloader already
    carries (H3, the add-ons, the packs' manifests) or hf_mirror_catalog.json, built straight
    from Hugging Face at a pinned commit and shipped inside the signed Studio. Bytes land in a
    temporary file, are verified, then renamed into place; a partial file resumes.
  * No Hugging Face token, cookie or other credential is ever sent to the mirror, including
    across redirects. Redirects must stay on HTTPS (the mirror hands big files to its CDN;
    the host may change, the checksum cannot), at most MAX_REDIRECTS of them.
  * Gated or private models are Hugging Face only (they need a login, which never goes to the
    mirror); `hf_only_reason()` says so in plain words.

Switches (support and test rooms; nothing a user has to set):
  PHOSPHENE_HF_SOURCE        auto (default) | hf (never the mirror) | mirror | modelscope
  PHOSPHENE_HF_MIRROR        replaces the mirror base; empty turns the mirror off. Only https://,
                             or http:// on this Mac (127.0.0.1 / localhost) for test rooms.
  PHOSPHENE_HF_PROBE_URL     replaces the probe address (test rooms)
  PHOSPHENE_HF_SOURCE_CACHE  replaces the file that remembers the probe for the session

Stdlib only: it runs inside the panel, the pack fetcher (with python -I) and small fetch
scripts, before anything optional is installed.

  usage : hf_source.py probe            print the source this session uses
          hf_source.py seed <repo> --hub <hub cache dir>   fetch a catalog repo into the HF cache
          hf_source.py check <repo> --hub <dir>            is that repo complete in the cache?
"""
from __future__ import annotations

import contextlib
import hashlib
import http.client
import json
import os
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

HF = "https://huggingface.co"
MIRROR = "https://hf-mirror.com"
MODELSCOPE = "https://www.modelscope.cn/models"
MODELSCOPE_REPO_ALIASES = {
    "ACE-Music/ACE-Music-V1-Flash": "acemusic/ACE-Music-V1-Flash",
    "akhaliq/Pika-H3-Flex-Turbo-LoRA": "Pika-Labs/Pika-H3-Flex-Turbo-LoRA",
    "MiniMaxAI/MiniMax-H3-Image": "MiniMax/MiniMax-H3-Image",
    "MiniMaxAI/MiniMax-H3": "MiniMax/MiniMax-H3",
}
MIRROR_REDIRECT = ("hf-mirror.com redirects this model to Hugging Face. "
                   "Try ModelScope or use a Hugging Face connection.")
MODES = ("auto", "hf", "mirror", "modelscope")
_ADDON_LOCK = threading.Lock()
#: What the install logs say when the session uses the mirror (owner's wording, 20 Nov 2026).
MIRROR_LINE = "Hugging Face unreachable, using the China mirror (hf-mirror.com)"
PROBE_URL = HF + "/api/models?limit=1"
PROBE_TIMEOUT_S = 6.0
CACHE_TTL_S = 15 * 60
MAX_REDIRECTS = 5
USER_AGENT = "Phosphene"
CHUNK = 1 << 20
CATALOG_FILE = Path(__file__).resolve().with_name("hf_mirror_catalog.json")
#: curl exit codes that mean "never reached the server": resolve, connect, TLS handshake.
#: 28 (timeout) counts only when nothing arrived (the caller knows that).
CURL_CONNECT_FAILURES = frozenset({5, 6, 7, 35})
CURL_TIMEOUT = 28

_MEMO: dict = {}
_ANNOUNCED = False
_LOCK = threading.Lock()


# ---- the source ---------------------------------------------------------------------------

def _loopback(url: str) -> bool:
    host = (urllib.parse.urlsplit(url).hostname or "").lower()
    return host in ("127.0.0.1", "localhost", "::1")


def _allowed_base(url: str) -> bool:
    p = urllib.parse.urlsplit(url)
    if p.username or p.password or p.query or p.fragment:
        return False          # never a credential-bearing or odd origin
    if p.scheme == "https" and p.hostname:
        return True
    return p.scheme == "http" and _loopback(url)


def mirror_base() -> str:
    """The mirror's base URL, or "" when the mirror is off."""
    if mode() == "modelscope":
        return MODELSCOPE
    env = os.environ.get("PHOSPHENE_HF_MIRROR")
    if env is None:
        return MIRROR
    v = env.strip().rstrip("/")
    return v if v and _allowed_base(v) else ""


def mode() -> str:
    m = (os.environ.get("PHOSPHENE_HF_SOURCE") or "auto").strip().lower()
    return m if m in MODES else "auto"


def _cache_file() -> Path:
    env = os.environ.get("PHOSPHENE_HF_SOURCE_CACHE")
    if env:
        return Path(env).expanduser()
    return Path.home() / "Library" / "Caches" / "Phosphene" / "hf_source.json"


def _read_cache() -> "bool | None":
    try:
        d = json.loads(_cache_file().read_text(encoding="utf-8"))
        if time.time() - float(d["ts"]) < CACHE_TTL_S and isinstance(d.get("reachable"), bool):
            return d["reachable"]
    except (OSError, ValueError, KeyError, TypeError):
        pass
    return None


def _write_cache(reachable: bool) -> None:
    f = _cache_file()
    # Include thread id so concurrent calls inside one process never race on the same temp file.
    tmp = f.with_name(f.name + f".{os.getpid()}.{threading.get_ident()}.tmp")
    replaced = False
    try:
        f.parent.mkdir(parents=True, exist_ok=True)
        tmp.write_text(json.dumps({"reachable": reachable, "ts": time.time()}), encoding="utf-8")
        os.replace(tmp, f)
        replaced = True
    except OSError:
        pass
    finally:
        if not replaced:
            try:
                tmp.unlink(missing_ok=True)
            except OSError:
                pass


def _probe_once(url: str, timeout: float) -> bool:
    """Any HTTP answer = reachable (a 4xx/5xx is the server talking). Only a failure to
    connect, resolve or finish TLS within `timeout` is "unreachable". DNS lookups are not
    covered by urllib's timeout, so the probe runs in a thread with its own deadline."""
    out = {"ok": False}

    def run():
        req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": USER_AGENT})
        try:
            with urllib.request.urlopen(req, timeout=timeout):
                out["ok"] = True
        except urllib.error.HTTPError:
            out["ok"] = True
        except Exception:  # noqa: BLE001 - URLError, timeout, ssl, reset: all "not reachable"
            out["ok"] = False

    t = threading.Thread(target=run, daemon=True)
    t.start()
    t.join(timeout + 2.0)
    return bool(out["ok"]) and not t.is_alive()


def hf_reachable(force: bool = False) -> bool:
    """Can this Mac reach huggingface.co? Probed once, remembered for the session."""
    with _LOCK:
        now = time.time()
        if not force:
            m = _MEMO.get("reachable")
            if m is not None and now - m[1] < CACHE_TTL_S:
                return m[0]
            cached = _read_cache()
            if cached is not None:
                _MEMO["reachable"] = (cached, now)
                return cached
        url = os.environ.get("PHOSPHENE_HF_PROBE_URL") or PROBE_URL
        ok = _probe_once(url, PROBE_TIMEOUT_S)
        if not ok:                       # one quick second look: a single dropped packet is not China
            ok = _probe_once(url, PROBE_TIMEOUT_S / 2)
        _MEMO["reachable"] = (ok, now)
        _write_cache(ok)
        return ok


def mark_unreachable() -> None:
    """A real download could not connect to huggingface.co: the session uses the mirror now."""
    with _LOCK:
        _MEMO["reachable"] = (False, time.time())
        _write_cache(False)


def use_mirror() -> bool:
    if not mirror_base():
        return False
    m = mode()
    if m in ("mirror", "modelscope"):
        return True
    if m == "hf":
        return False
    return not hf_reachable()


def announce(log=None) -> None:
    """Say once per process that the mirror is in use (the install log line)."""
    global _ANNOUNCED
    if _ANNOUNCED:
        return
    _ANNOUNCED = True
    line = {"modelscope": "Using ModelScope (modelscope.cn)",
            "mirror": "Using the China mirror (hf-mirror.com)"}.get(mode(), MIRROR_LINE)
    (log or (lambda s: print(s, flush=True)))(line)


def source_name() -> str:
    """The source that was really asked, for a sentence a person reads. With ModelScope chosen every failure
    was blamed on hf-mirror.com, and the person switched away from the wrong one (29 Dec 2026)."""
    return "ModelScope (modelscope.cn)" if mode() == "modelscope" else "the China mirror (hf-mirror.com)"


def not_there_line(repo_id: str) -> str:
    """A model off the checked list. Only Auto has tried Hugging Face; with a source picked by hand it was never asked."""
    blocked = "Hugging Face cannot be reached and " if mode() == "auto" else ""
    return f"{blocked}{repo_id} cannot come from {source_name()}: {hf_only_reason(repo_id)}."


def base() -> str:
    """The base URL this session downloads Hugging Face files from."""
    return mirror_base() if use_mirror() else HF


# Only digest-verified packs may use ModelScope's independent default branch.
_MODELSCOPE_PACKS = {
    "facebook/sam2.1-hiera-small", "madebyollin/taeh3",
    "inclusionAI/Ming-Image-0.2-Design", "amarck/Ming-Image-0.2-Design-MLX",
    "Ouinche/Ideogram-4.6-dev-MLX-4bit", "lightx2v/Minimax-h3-Turbo",
    "larryvrh/MiniMax-H3-Turbo-Lora", "Kijai/MiniMax-H3_comfy", "Pika-Labs/Pika-H3-Flex",
    "PrunaAI/P-H3-Image", "PrunaAI/P-H3-Image-Comfy",
    "witcherderivia/minimax-h3-image-restyle",
    "ddalcu/MiniMax-H3-FL2VA-MLX-Serve-8bit",
}


def file_url(source, repo, revision, quoted_path):
    if source == MODELSCOPE and (repo in MODELSCOPE_REPO_ALIASES or repo in _MODELSCOPE_PACKS):
        repo = MODELSCOPE_REPO_ALIASES.get(repo, repo)
        # This snapshot matches all 20 ACE pins. Master changed README.md,
        # which would reject the install even with all model weights intact.
        revision = ("1e90e904ffef719ddf16e489a4983189c93ff1f6"
                    if repo == "acemusic/ACE-Music-V1-Flash" else "master")
    return f"{source}/{repo}/resolve/{revision}/{quoted_path}"


def official_url(repo, revision, path):
    """Resolve at download time so changing Settings works without restarting."""
    return resolve(file_url(HF, repo, revision, path))


def to_mirror(url: str) -> "str | None":
    """The same file on the mirror, or None for anything that is not a huggingface.co URL."""
    mb = mirror_base()
    if not mb or not isinstance(url, str):
        return None
    for prefix in (HF + "/", "http://huggingface.co/"):
        if url.startswith(prefix):
            path = url[len(prefix):]
            repo, sep, suffix = path.partition("/resolve/")
            if sep and repo in (load_catalog().get("hf_only") or {}):
                return None
            if sep and "/" in suffix:
                return file_url(mb, repo, *suffix.split("/", 1))
            return mb + "/" + path
    return None


def resolve(url: str, log=None) -> str:
    """`url` when Hugging Face answers, else the mirror's copy (announced once). For
    downloaders that check a pinned SHA-256 before using the file."""
    if use_mirror():
        alt = to_mirror(url)
        if alt:
            announce(log)
            return alt
    return url


def is_mirror_url(url: str) -> bool:
    if not isinstance(url, str):
        return False
    host = (urllib.parse.urlsplit(url).hostname or "").rstrip(".")
    mb = mirror_base()
    return (host in ("hf-mirror.com", "modelscope.cn") or host.endswith((".modelscope.cn", ".hf-mirror.com"))
            or bool(mb and url.startswith(mb + "/")))


def connect_failure(exc: BaseException) -> bool:
    """Did this exception mean the server was never reached (not an HTTP answer)?"""
    if isinstance(exc, urllib.error.HTTPError):
        return False
    if isinstance(exc, urllib.error.URLError):
        return True
    if isinstance(exc, (TimeoutError, ConnectionError)):
        return True
    import socket
    import ssl
    return isinstance(exc, (socket.timeout, socket.gaierror, ssl.SSLError))


def request_headers(url: str, token: "str | None" = None) -> dict:
    """Headers for a download. A token only ever goes to huggingface.co itself."""
    h = {"User-Agent": USER_AGENT}
    if token and url.startswith(HF + "/"):
        h["Authorization"] = f"Bearer {token}"
    return h


# ---- opening a mirror URL safely ----------------------------------------------------------

class _SafeRedirect(urllib.request.HTTPRedirectHandler):
    """Follow the mirror's redirects (its CDN) on HTTPS only, at most MAX_REDIRECTS, and
    drop any credential header on the way. The host may change; the checksum cannot."""
    max_redirections = MAX_REDIRECTS

    # hf-mirror.com answers 308 (seen 20 Nov 2026); urllib before Python 3.11 does not follow
    # 308 at all. For GET/HEAD a 308 means the same as a 307.
    def http_error_308(self, req, fp, code, msg, headers):
        return self.http_error_302(req, fp, code, msg, headers)

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if (urllib.parse.urlsplit(req.full_url).hostname == "hf-mirror.com" and
                urllib.parse.urlsplit(newurl).hostname in ("huggingface.co", "www.huggingface.co")):
            raise urllib.error.HTTPError(newurl, code, MIRROR_REDIRECT, headers, fp)
        if code == 308:
            code = 307
        newurl = urllib.parse.urljoin(req.full_url, newurl)
        p = urllib.parse.urlsplit(newurl)
        ok = p.scheme == "https" or (p.scheme == "http" and _loopback(newurl) and _loopback(req.full_url))
        if not ok or p.username or p.password:
            raise urllib.error.HTTPError(newurl, code, f"refused redirect to {p.scheme}://{p.hostname}",
                                         headers, fp)
        new = super().redirect_request(req, fp, code, msg, headers, newurl)
        if new is not None:
            for k in list(new.headers):
                if k.lower() in ("authorization", "cookie", "proxy-authorization"):
                    del new.headers[k]
            for k in list(new.unredirected_hdrs):
                if k.lower() in ("authorization", "cookie", "proxy-authorization"):
                    del new.unredirected_hdrs[k]
        return new


def opener():
    """An opener with the safe redirect rule (proxies from the environment still apply)."""
    return urllib.request.build_opener(_SafeRedirect())


def _open_download(req, timeout):
    response = opener().open(req, timeout=timeout)
    # ModelScope can return HTTP 200 with only the requested bytes. Treat it as
    # partial only when the server confirms the exact starting offset. A plain
    # 200 is still a full restart, otherwise a resume would corrupt the file.
    requested = req.get_header("Range", "")
    if requested.startswith("bytes=") and getattr(response, "status", None) == 200:
        start = requested[6:].partition("-")[0]
        content_range = getattr(response, "headers", {}).get("Content-Range", "")
        if start.isdigit() and content_range.startswith(f"bytes {start}-"):
            response.status = 206
    return response


def open_url(url: str, offset: int = 0, timeout: float = 60.0, token: "str | None" = None):
    """Open `url` for reading from byte `offset`. A mirror URL gets no token and the safe
    redirect rule. Returns (response, resumed)."""
    headers = request_headers(url, None if is_mirror_url(url) else token)
    if offset:
        headers["Range"] = f"bytes={offset}-"
    req = urllib.request.Request(url, headers=headers)
    resp = _open_download(req, timeout)
    resumed = bool(offset) and getattr(resp, "status", 200) == 206
    return resp, resumed


#: The only caller headers a mirror request carries. Never Host (urllib stores the failed
#: huggingface.co attempt's Host among the request's own headers, and hf-mirror.com answers
#: such a request 200 with an empty body), never Authorization, Cookie or a proxy login.
_MIRROR_HEADERS = ("user-agent", "range", "accept", "accept-encoding")


def _open_on_mirror(req, alt: str, timeout: float):
    """The same request on the mirror: allowed headers only, safe redirects."""
    h = {k: v for k, v in req.headers.items() if k.lower() in _MIRROR_HEADERS}
    if not any(k.lower() == "user-agent" for k in h):
        h["User-Agent"] = USER_AGENT
    return _open_download(urllib.request.Request(alt, headers=h), timeout)


def _switch_after(exc: BaseException) -> bool:
    """A huggingface.co request failed: is it really blocked? Only a failure to connect
    counts, and only when a fresh probe agrees (a reset or a slow read in the middle of a
    transfer from a reachable Hugging Face is not China)."""
    if mode() == "hf" or not mirror_base() or not connect_failure(exc):
        return False
    return not hf_reachable(force=True)


_stdlib_urlopen = urllib.request.urlopen


def open_public(req, timeout=60):
    """Open public files with safe redirects, preserving an injected offline transport."""
    if mode() == "hf" and urllib.request.urlopen is not _stdlib_urlopen:
        return urllib.request.urlopen(req, timeout=timeout)
    return open_request(req, timeout)


def open_request(req, timeout: float = 60.0, log=None):
    """Open a urllib Request for a huggingface.co file, for a caller that checks the bytes
    against a pinned SHA-256 before using them. The mirror is used when this session cannot
    reach Hugging Face, or when this very request fails to connect; a mirror request never
    carries the caller's Authorization/Cookie header. Range and other headers are kept."""
    url = req.full_url
    if is_mirror_url(url):
        return _open_on_mirror(req, url, timeout)
    alt = to_mirror(url)
    if alt and use_mirror():
        announce(log)
        return _open_on_mirror(req, alt, timeout)
    try:
        return opener().open(req, timeout=timeout)
    except Exception as e:  # noqa: BLE001
        if alt and _switch_after(e):
            announce(log)
            return _open_on_mirror(req, alt, timeout)
        raise


def urlopen(req, timeout: float = 60.0):
    """Drop-in for urllib.request.urlopen(req, timeout=...) in a pinned-checksum downloader:
    huggingface.co requests follow the China mirror rule, anything else opens as before."""
    url = req.full_url if hasattr(req, "full_url") else str(req)
    if not hasattr(req, "full_url"):
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    if not is_mirror_url(url) and not url.startswith((HF + "/", "http://huggingface.co/")):
        return urllib.request.urlopen(req, timeout=timeout)
    return open_request(req, timeout)


# ---- verified download ---------------------------------------------------------------------

@contextlib.contextmanager
def _addon_slot():
    """The panel and standalone Pro fetchers share one China transfer slot."""
    if not use_mirror():
        yield
        return
    import fcntl
    lock = _cache_file().with_suffix(".addon.lock")
    lock.parent.mkdir(parents=True, exist_ok=True)
    with _ADDON_LOCK, lock.open("a") as handle:
        fcntl.flock(handle, fcntl.LOCK_EX)
        yield


def _retryable(exc):
    return (connect_failure(exc) or isinstance(exc, http.client.IncompleteRead)
            or isinstance(exc, urllib.error.HTTPError) and exc.code == 429)


def retry_addon(transfer):
    """Retry the whole stream, reopening the partial file at its actual length."""
    with _addon_slot():
        for attempt in range(4):
            try:
                return transfer()
            except (OSError, http.client.IncompleteRead) as exc:
                if attempt == 3 or not _retryable(exc):
                    raise
                time.sleep(2 ** (attempt + 1))


def download_part(url, part, size, open_fn, step, check_disk, progress, *, token=None):
    """Stream a Pro file. The caller verifies SHA-256 before packing or renaming."""
    def transfer():
        have = part.stat().st_size if part.exists() else 0
        if size is not None and have > size:
            part.unlink()
            have = 0
        progress(have)
        if have == size:
            return
        with step():
            if callable(check_disk):
                check_disk()
            req = urllib.request.Request(url, headers=request_headers(url, token))
            if have:
                req.add_header("Range", f"bytes={have}-")
            response = open_fn(req, timeout=60)
        with response:
            if getattr(response, "status", 200) != 206:
                have = 0
            with open(part, "ab" if have else "wb") as out:
                while True:
                    with step():
                        if callable(check_disk):
                            check_disk()
                        chunk = response.read(CHUNK)
                        if not chunk:
                            break
                        if size is not None and have + len(chunk) > size:
                            raise Rejected("download exceeds pinned size")
                        out.write(chunk)
                        have += len(chunk)
                    progress(have)
        if size is not None and have < size:
            raise http.client.IncompleteRead(b"", size - have)

    retry_addon(transfer)


def download_addon(url, dest, size, report, *, open_fn=None):
    """Standalone fetchers check the digest and convert the source after this returns."""
    mark = 0

    def progress(have):
        nonlocal mark
        if size and have >= mark:
            report(have)
            mark = have + (64 << 20)

    download_part(url, dest, size, open_fn or urlopen, contextlib.nullcontext, None, progress,
                  token=(os.environ.get("HF_TOKEN") or "").strip())


def file_digest(path: Path, kind: str = "sha256", size: "int | None" = None) -> str:
    """sha256 of the bytes, or (kind "git") the git blob id the HF API lists for small files."""
    if kind == "git":
        n = path.stat().st_size if size is None else size
        h = hashlib.sha1(b"blob %d\0" % n)
    else:
        h = hashlib.sha256()
    with open(path, "rb") as f:
        while True:
            b = f.read(8 * CHUNK)
            if not b:
                break
            h.update(b)
    return h.hexdigest()


class Rejected(Exception):
    """The bytes did not match the pinned size or checksum (nothing was put in place)."""


def fetch_verified(url: str, dest: Path, size: int, sha256: str, *, part: "Path | None" = None,
                   timeout: float = 60.0, attempts: int = 4, log=None, progress=None,
                   stop_event=None) -> None:
    """Download `url` into `dest`: grow `part` (resuming from its size), check the size and
    the SHA-256, then rename into place. Raises Rejected on a wrong file (the part is
    removed), InterruptedError if stop_event is set (keeping `part` for resume), or the
    last network error."""
    dest = Path(dest)
    # Never "<name>.incomplete": that is huggingface_hub's own partial file, which it resumes
    # from Hugging Face and promotes by size alone; a mirror prefix must never get there.
    part = Path(part) if part else dest.with_name(dest.name + ".phosphene-part")
    dest.parent.mkdir(parents=True, exist_ok=True)
    last: "BaseException | None" = None
    for attempt in range(1, attempts + 1):
        if stop_event is not None and stop_event.is_set():
            raise InterruptedError("paused")
        have = part.stat().st_size if part.exists() else 0
        if have > size:
            part.unlink()
            have = 0
        try:
            if have < size:
                resp, resumed = open_url(url, have, timeout)
                with resp:
                    if have and not resumed:
                        have = 0               # the server sent the whole file: start over
                    with open(part, "ab" if have else "wb") as fh:
                        while True:
                            if stop_event is not None and stop_event.is_set():
                                raise InterruptedError("paused")
                            b = resp.read(CHUNK)
                            if not b:
                                break
                            fh.write(b)
                            have += len(b)
                            if have > size:
                                break
                            if progress:
                                progress(have, size)
                            if stop_event is not None and stop_event.is_set():
                                raise InterruptedError("paused")
            got = part.stat().st_size if part.exists() else 0
            if got < size:
                raise http.client.IncompleteRead(b"", size - got)
            if got != size or file_digest(part) != sha256:
                part.unlink(missing_ok=True)
                raise Rejected(f"{dest.name} did not match its pinned size and checksum")
            os.replace(part, dest)
            return
        except (Rejected, InterruptedError):
            raise
        except urllib.error.HTTPError as e:
            if e.code in (301, 302, 307, 308, 401, 403, 404, 410):
                raise
            last = e
        except Exception as e:  # noqa: BLE001 - network: retry, resuming
            last = e
        if attempt < attempts:
            time.sleep(min(10, 2 ** attempt))
    raise last or IOError(f"could not download {dest.name}")


# ---- the catalog and the Hugging Face cache ------------------------------------------------

def load_catalog(path: "Path | None" = None) -> dict:
    try:
        d = json.loads(Path(path or CATALOG_FILE).read_text(encoding="utf-8"))
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def catalog_repo(repo_id: str, catalog: "dict | None" = None) -> "dict | None":
    cat = catalog if catalog is not None else load_catalog()
    entry = (cat.get("repos") or {}).get(str(repo_id))
    if not isinstance(entry, dict) or not entry.get("files"):
        return None
    return entry


def hf_only_reason(repo_id: str, catalog: "dict | None" = None) -> "str | None":
    """Why a repo cannot come from the mirror, in plain words, or None when it can."""
    cat = catalog if catalog is not None else load_catalog()
    if catalog_repo(repo_id, cat):
        return None
    why = (cat.get("hf_only") or {}).get(str(repo_id))
    return why or "it is not on Phosphene's list of checked mirror downloads"


_STATUS = {}
_STATUS_LOCK = threading.Lock()
_PROBES = threading.Semaphore(2)


class _SourceProbe(_SafeRedirect):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if urllib.parse.urlsplit(newurl).hostname in ("huggingface.co", "www.huggingface.co"):
            reason = MIRROR_REDIRECT if req.full_url.startswith(MIRROR + "/") else "ModelScope redirects to Hugging Face."
            raise urllib.error.HTTPError(newurl, code, reason, headers, fp)
        new = super().redirect_request(req, fp, code, msg, headers, newurl)
        if new:
            new.method = "HEAD"
        return new


def repo_source_status(repo_id, selected_source, requested_url=None, *, background=False):
    """Check a pinned file without fetching weights. Unknown connectivity is not HF-only."""
    def result(reason=None, available=None, pending=False):
        return dict(hf_required=bool(reason), reason=reason or "", available=False if reason else available,
                    pending=pending)

    if selected_source not in ("mirror", "modelscope"):
        return result()
    # A mirror can redirect the encoder while still serving the tokenizer.
    # Only the general availability hint uses a representative shard.
    url = requested_url
    if url is None:
        catalog = load_catalog()
        base_url = MODELSCOPE if selected_source == "modelscope" else MIRROR
        if repo_id == "MiniMaxAI/MiniMax-H3-Image":
            # The engine owns the image manifest, outside the hub catalog.
            revision = "6534ea1c979a5f8cb00c2bd1025d5ca4ee8d8901"
            path = "transformer/model-00001-of-00012.safetensors"
        else:
            why = hf_only_reason(repo_id, catalog)
            if why:
                return result(why)
            entry = catalog_repo(repo_id, catalog)
            revision = entry["revision"]
            path = max(entry["files"], key=lambda f: f["size"])["path"]
        url = file_url(base_url, repo_id, revision, urllib.parse.quote(path))

    def check():
        status = result()
        try:
            with _PROBES:
                req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": USER_AGENT})
                with urllib.request.build_opener(_SourceProbe()).open(req, timeout=PROBE_TIMEOUT_S):
                    status = result(available=True)
        except urllib.error.HTTPError as exc:
            if exc.code in (301, 302, 307, 308) and urllib.parse.urlsplit(
                    (exc.headers or {}).get("Location") or exc.url).hostname in ("huggingface.co", "www.huggingface.co"):
                status = result(MIRROR_REDIRECT if selected_source == "mirror" else "ModelScope redirects to Hugging Face.")
            elif exc.code in (401, 403, 404, 410):
                status = result("This source does not offer the required file without a Hugging Face login."
                                if exc.code in (401, 403) else "This source does not host the required model version.")
            exc.close()
        except (OSError, http.client.HTTPException, ValueError):
            pass
        finally:
            with _STATUS_LOCK:
                _STATUS[url] = (time.monotonic(), status)
        return status

    with _STATUS_LOCK:
        cached = _STATUS.get(url)
        if cached and time.monotonic() - cached[0] < CACHE_TTL_S:
            return cached[1]
        if background:
            pending = result(pending=True)
            _STATUS[url] = (time.monotonic(), pending)
            threading.Thread(target=check, daemon=True).start()
            return pending
    return check()


def _repo_dir(hub_root: Path, repo_id: str) -> Path:
    return Path(hub_root) / ("models--" + repo_id.replace("/", "--"))


def _safe_rel(path: str) -> bool:
    p = Path(path)
    return bool(path) and not p.is_absolute() and ".." not in p.parts and "\\" not in path


def hub_complete(repo_id: str, hub_root: Path, catalog: "dict | None" = None) -> bool:
    """Every catalog file of the repo is in the cache snapshot at its exact size (a quick
    look; seed_hub_cache is what checks the bytes)."""
    entry = catalog_repo(repo_id, catalog)
    if not entry:
        return False
    return _snapshot_sizes_ok(_repo_dir(hub_root, repo_id) / "snapshots" / entry["revision"], entry)


def hub_installed(repo_id: str, hub_root: Path, catalog: "dict | None" = None) -> bool:
    """True only when refs/main points to a complete cache snapshot holding every
    catalog file at its exact size (never true for partial files or unlinked blobs)."""
    entry = catalog_repo(repo_id, catalog)
    if not entry:
        return False
    rdir = _repo_dir(hub_root, repo_id)
    try:
        cur = (rdir / "refs" / "main").read_text(encoding="utf-8").strip()
    except OSError:
        cur = ""
    if not cur:
        return False
    return _snapshot_sizes_ok(rdir / "snapshots" / cur, entry)


def _snapshot_sizes_ok(snap: Path, entry: dict) -> bool:
    for f in entry["files"]:
        try:
            if (snap / f["path"]).stat().st_size != int(f["size"]):
                return False
        except OSError:
            return False
    return True


VERIFIED_FILE = ".phosphene_verified.json"


def _verified_load(rdir: Path) -> dict:
    try:
        d = json.loads((rdir / VERIFIED_FILE).read_text(encoding="utf-8"))
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def _verified_save(rdir: Path, record: dict) -> None:
    # Include thread id so concurrent seeds inside one process never collide on one temp file.
    tmp = rdir / f"{VERIFIED_FILE}.{os.getpid()}.{threading.get_ident()}.tmp"
    replaced = False
    try:
        tmp.write_text(json.dumps(record, sort_keys=True), encoding="utf-8")
        os.replace(tmp, rdir / VERIFIED_FILE)
        replaced = True
    except OSError:
        pass
    finally:
        if not replaced:
            try:
                tmp.unlink(missing_ok=True)
            except OSError:
                pass


def _blob_ok(blob: Path, size: int, sha: str, record: dict) -> bool:
    """The blob holds exactly these bytes: checked by SHA-256 once, then remembered by size
    and modification time (a blob that changes is checked again)."""
    try:
        st = blob.stat()
    except OSError:
        return False
    if not blob.is_file() or st.st_size != size:
        return False
    rec = record.get(blob.name) or {}
    if rec.get("sha256") == sha and rec.get("size") == size and rec.get("mtime") == int(st.st_mtime):
        return True
    if file_digest(blob) != sha:
        return False
    record[blob.name] = {"sha256": sha, "size": size, "mtime": int(st.st_mtime)}
    return True


class _BlobLock:
    """huggingface_hub's own per-blob lock (<hub>/.locks/models--x--y/<blob>.lock, an
    flock), so a seed never writes a blob while the hub, or a second Phosphene, does."""

    def __init__(self, hub_root: Path, repo_id: str, blob_name: str):
        self.path = Path(hub_root) / ".locks" / ("models--" + repo_id.replace("/", "--")) / f"{blob_name}.lock"
        self.fd = None

    def busy(self) -> bool:
        """Someone else holds the lock right now (for a log line before waiting)."""
        import fcntl
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            fd = os.open(str(self.path), os.O_RDWR | os.O_CREAT, 0o644)
        except OSError:
            return False
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            fcntl.flock(fd, fcntl.LOCK_UN)
            return False
        except OSError:
            return True
        finally:
            os.close(fd)

    def __enter__(self):
        import fcntl
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.fd = os.open(str(self.path), os.O_RDWR | os.O_CREAT, 0o644)
        fcntl.flock(self.fd, fcntl.LOCK_EX)
        return self

    def __exit__(self, *exc):
        import fcntl
        try:
            fcntl.flock(self.fd, fcntl.LOCK_UN)
        finally:
            os.close(self.fd)


def hub_remaining_bytes(repo_id: str, hub_root: Path, catalog: "dict | None" = None) -> int:
    """Bytes still to download for a catalog repo (total minus complete files and in-flight partials)."""
    entry = catalog_repo(repo_id, catalog)
    if not entry:
        return 0
    rdir = _repo_dir(hub_root, repo_id)
    snap = rdir / "snapshots" / str(entry["revision"])
    # Also honour an already-complete snapshot at refs/main (same rule as seed_hub_cache).
    try:
        cur = (rdir / "refs" / "main").read_text(encoding="utf-8").strip()
    except OSError:
        cur = ""
    if cur and _snapshot_sizes_ok(rdir / "snapshots" / cur, entry):
        return 0
    blobs = rdir / "blobs"
    left = 0
    for f in entry["files"]:
        size = int(f["size"])
        blob_name = str(f.get("blob") or f.get("sha256") or "")
        done = 0
        try:
            if (snap / f["path"]).stat().st_size == size:
                done = size
        except OSError:
            pass
        if done < size and blob_name:
            blob = blobs / blob_name
            try:
                if blob.is_file() and blob.stat().st_size == size:
                    done = size
            except OSError:
                pass
        if done < size and blob_name:
            # Unverified partial files show download progress but never drive
            # remaining bytes to 0 before verify, rename, symlinks and refs/main.
            cap = max(0, size - 1) if size > 0 else 0
            for cand in (blobs / (blob_name + ".phosphene-mirror-part"),
                         blobs / (blob_name + ".incomplete")):
                try:
                    if cand.is_file():
                        done = max(done, min(cap, cand.stat().st_size))
                except OSError:
                    pass
        left += max(0, size - done)
    return left


def hub_repair_clean(repo_id: str, hub_root: Path, catalog: "dict | None" = None) -> int:
    """Remove partial or damaged files for a catalog repo, keeping intact verified blobs.
    Returns the number of files removed."""
    entry = catalog_repo(repo_id, catalog)
    if not entry:
        return 0
    rdir = _repo_dir(hub_root, repo_id)
    blobs = rdir / "blobs"
    removed = 0
    # Clear the cached verification memo so every remaining blob is checked fresh.
    vf = rdir / VERIFIED_FILE
    if vf.exists():
        try:
            vf.unlink()
        except OSError:
            pass
    if not blobs.is_dir():
        return 0
    expected = {str(f.get("blob") or f["sha256"]): (int(f["size"]), str(f["sha256"]).lower())
                for f in entry["files"]}
    for p in list(blobs.iterdir()):
        name = p.name
        if name.endswith((".phosphene-mirror-part", ".phosphene-part", ".incomplete", ".tmp")):
            try:
                p.unlink()
                removed += 1
            except OSError:
                pass
        elif name in expected:
            size, sha = expected[name]
            try:
                ok = p.is_file() and p.stat().st_size == size and file_digest(p) == sha
            except OSError:
                ok = False
            if not ok:
                try:
                    p.unlink()
                    removed += 1
                except OSError:
                    pass
    return removed


def seed_hub_cache(repo_id: str, hub_root: Path, *, log=None, catalog: "dict | None" = None,
                   progress=None, pinned: bool = False, stop_event=None) -> bool:
    """Put every catalog file of `repo_id` into the Hugging Face cache, from the source this
    session uses, verified, laid out the way huggingface_hub itself lays it out (blobs/,
    snapshots/<commit>/, refs/main). Afterwards the engines load it offline. Returns True when
    the repo is complete; False when the repo is not in the catalog. Raises on a failure.

    Every blob used is checked against the catalog's SHA-256 (once; remembered in
    .phosphene_verified.json), including blobs already in the cache. Partial downloads use
    their own name, never huggingface_hub's "<blob>.incomplete", under the hub's own lock."""
    log = log or (lambda s: print(s, flush=True))
    entry = catalog_repo(repo_id, catalog)
    if not entry:
        return False
    rev = str(entry["revision"])
    if len(rev) != 40 or any(c not in "0123456789abcdef" for c in rev):
        raise ValueError(f"catalog entry for {repo_id} is not pinned to a commit")
    for f in entry["files"]:
        blob_name = str(f.get("blob") or f.get("sha256") or "")
        if not _safe_rel(str(f.get("path", ""))) or not blob_name or "/" in blob_name \
                or blob_name.startswith(".") or len(str(f.get("sha256", ""))) != 64:
            raise ValueError(f"catalog entry for {repo_id} has an unsafe file: {f.get('path')!r}")
    rdir = _repo_dir(hub_root, repo_id)
    refs = rdir / "refs"
    try:
        current = (refs / "main").read_text().strip()
    except OSError:
        current = ""
    # A complete snapshot the hub itself downloaded at a newer revision stays in charge:
    # the engines load it offline, nothing is downloaded again.
    # Not for a caller that loads the catalog's exact revision (pinned=True, FLUX 3).
    if not pinned and current and current != rev and _snapshot_sizes_ok(rdir / "snapshots" / current, entry):
        if base() != HF:
            announce(log)
        return True
    snap = rdir / "snapshots" / rev
    src = base()
    if src != HF:
        announce(log)
    record = _verified_load(rdir)
    total = sum(int(f["size"]) for f in entry["files"])
    done = 0
    for f in sorted(entry["files"], key=lambda x: int(x["size"])):
        if stop_event is not None and stop_event.is_set():
            raise InterruptedError("paused")
        path, size, sha = str(f["path"]), int(f["size"]), str(f["sha256"]).lower()
        blob_name = str(f.get("blob") or sha)
        link = snap / path
        blob = rdir / "blobs" / blob_name
        lock = _BlobLock(hub_root, repo_id, blob_name)
        if lock.busy():
            log(f"Waiting for another download of {repo_id}/{path} to finish")
        with lock:
            if not _blob_ok(blob, size, sha, record):
                if blob.exists() or blob.is_symlink():
                    blob.unlink()                   # wrong bytes under a checksum name: never keep
                url = file_url(src, repo_id, rev, urllib.parse.quote(path))
                if size > 50 * 10 ** 6:
                    log(f"Downloading {repo_id}/{path} ({size / 1e9:.1f} GB)")
                part = blob.with_name(blob_name + ".phosphene-mirror-part")
                try:
                    fetch_verified(url, blob, size, sha, part=part,
                                   progress=(lambda h, s, d=done: progress(d + h, total)) if progress else None,
                                   stop_event=stop_event)
                except InterruptedError:
                    raise
                except Exception as e:  # noqa: BLE001
                    if src == HF and _switch_after(e):
                        src = mirror_base()
                        announce(log)
                        url = file_url(src, repo_id, rev, urllib.parse.quote(path))
                        fetch_verified(url, blob, size, sha, part=part,
                                       progress=(lambda h, s, d=done: progress(d + h, total)) if progress else None,
                                       stop_event=stop_event)
                    else:
                        raise
                st = blob.stat()
                record[blob_name] = {"sha256": sha, "size": size, "mtime": int(st.st_mtime)}
                _verified_save(rdir, record)
            target = os.path.relpath(blob, link.parent)
            if not (link.is_symlink() and os.readlink(link) == target):   # under the lock: no race
                link.parent.mkdir(parents=True, exist_ok=True)
                if link.is_symlink() or link.exists():
                    link.unlink()
                os.symlink(target, link)
        done += size
        if progress:
            progress(done, total)
    _verified_save(rdir, record)
    refs.mkdir(parents=True, exist_ok=True)
    if current != rev:
        # Atomic and thread-safe: a quit mid-write must never leave an empty or half
        # refs/main, and two threads in the same process seeding the same repo must
        # not share one temp path (os.replace() raised FileNotFoundError when the
        # first thread moved .main.<pid>.tmp out from under the second).
        tmp = refs / f".main.{os.getpid()}.{threading.get_ident()}.tmp"
        replaced = False
        try:
            tmp.write_text(rev)
            os.replace(tmp, refs / "main")
            replaced = True
        finally:
            if not replaced:
                try:
                    tmp.unlink(missing_ok=True)
                except OSError:
                    pass
    return True


def fetch_local(repo, name, directory):
    """A registry file downloaded to the panel's model folder instead of the hub cache."""
    entry = catalog_repo(repo)
    spec = next((f for f in (entry or {}).get("files", []) if f["path"] == name), None)
    if not spec or not _safe_rel(name):
        raise Rejected("No pinned checksum for this model file")
    url = file_url(base(), repo, entry["revision"], urllib.parse.quote(name))
    fetch_verified(url, Path(directory) / name, int(spec["size"]), spec["sha256"])


def main(argv=None) -> int:
    import argparse
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("cmd", choices=("probe", "seed", "check", "file"))
    ap.add_argument("repo", nargs="?")
    ap.add_argument("--hub", type=Path)
    ap.add_argument("--dest", type=Path)
    ap.add_argument("--name")
    ap.add_argument("--force", action="store_true", help="probe again even if remembered")
    a = ap.parse_args(argv)
    if a.cmd == "probe":
        ok = hf_reachable(force=a.force)
        print(json.dumps({"hf_reachable": ok, "source": base(), "mode": mode()}))
        return 0
    if a.cmd == "file":
        if not a.repo or not a.dest or not a.name:
            ap.error("file needs a repo, --dest and --name")
        fetch_local(a.repo, a.name, a.dest)
        return 0
    if not a.repo or not a.hub:
        ap.error("seed/check need a repo and --hub")
    if a.cmd == "check":
        ok = hub_complete(a.repo, a.hub)
        print("complete" if ok else "incomplete")
        return 0 if ok else 1
    try:
        if not seed_hub_cache(a.repo, a.hub):
            print(f"FATAL error: {a.repo} cannot come from the mirror: {hf_only_reason(a.repo)}.", flush=True)
            return 2
    except Exception as e:  # noqa: BLE001
        print(f"FATAL error: {a.repo}: {e}", flush=True)
        return 1
    print(f"{a.repo}: all files in place and checked.", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
