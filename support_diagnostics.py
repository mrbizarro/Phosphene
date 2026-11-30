"""Support diagnostics: the fixed set of facts a support message carries (29 Nov 2026).

Every message a person sends us from the app carries this by default, behind a visible
"Include diagnostics so we can help faster (recommended)" box with a "See what's sent"
link that shows these exact bytes. Unticking sends the message alone. It travels ONLY
with a message the person sends; the analytics switch is a separate thing and does not
gate it (and is not gated by it).

The shape is schema "support-diag/1" (docs/API.md, "Support diagnostics"); the support
server keeps only the keys it knows and scrubs again. What is never in it: prompt text, media, file names, paths, licence keys, email
addresses, the user name. Job rows are built from closed fields only (engine, mode,
size, length, preset, outcome class) and never copy free text; the 30 log lines are the
one free-text part and go through `scrub_line` (paths, quoted text, emails, keys,
tokens, long ids) after the exact prompts of the recent jobs are cut out.

`build()` is pure (tests feed it); `collect(P, screen)` reads this Studio.
"""
from __future__ import annotations

import json
import os
import re
from typing import Any, Iterable

SCHEMA = "support-diag/1"
MAX_JOBS = 10
MAX_ERRORS = 30
MAX_MODELS = 40
LINE_CAP = 300
SIZE_CAP = 48 * 1024
SCREENS = ("video", "image", "music", "audio", "storyboard", "editor", "characters", "train",
           "settings", "models", "pro", "setup", "support", "menu", "unknown")
MEMORY_REFUSALS = ("h3_ram", "memory_low", "image_ram", "speech_ram")
OUTCOMES = {"done": "finished", "failed": "failed", "cancelled": "cancelled", "stopped": "cancelled"}

_KEYISH = re.compile(r"\b[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}\b|\bPHOS-[A-Z0-9-]{4,}", re.I)
_EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
_TOKEN = re.compile(r"\b(?:sk|hf|ghp|gho|pk|rk|phs|whsec)_[A-Za-z0-9_\-]{8,}")
_LONG = re.compile(r"\b[A-Za-z0-9_\-+/=]{40,}\b")
_PATH = re.compile(r"(?:/Users|/home|/Volumes|/private|/var/folders|/tmp)/[^\s\"'`,;)\]]*")
_QUOTED = re.compile(r"\"[^\"\n]{2,}\"|'[^'\n]{6,}'|“[^”\n]{2,}”")
_FILE = re.compile(r"\b[\w\-. ]{1,80}\.(?:mp4|mov|m4v|webm|png|jpe?g|webp|heic|gif|wav|mp3|m4a|flac|aiff?|srt|txt|json|safetensors)\b", re.I)
_ENGINE_RE = re.compile(r"^[a-z0-9_]{1,24}(?:/[a-z0-9_.-]{1,24})?$")
# A model is a registry word ("ltx25") or a Hugging Face repo id with an optional revision
# ("Qwen/Qwen-Image-Edit-2511", "MiniMax/H3-Image@1a2b3c4"): never a path.
_MODEL_RE = re.compile(r"^[A-Za-z0-9_.-]{1,40}(?:/[A-Za-z0-9_.-]{1,60})?(?:@[0-9a-f]{4,12})?$")
_PROMPTISH = re.compile(r"\b(?:prompt|lyrics|caption|dialogue|script|says?)\b\s*[:=]", re.I)


def scrub_line(line: Any, secrets: Iterable[str] = ()) -> str:
    """One log line with nothing that identifies the person or carries their words."""
    s = str(line or "").replace("\r", " ").replace("\n", " ")
    for sec in secrets or ():
        sec = str(sec or "").strip()
        if len(sec) >= 6:
            s = s.replace(sec, "[text removed]")
    if _PROMPTISH.search(s):
        # Everything after "prompt:" / "lyrics=" is the person's words, whatever it looks like.
        s = s[:_PROMPTISH.search(s).end()] + " [text removed]"
    s = _KEYISH.sub("[key removed]", s)
    s = _TOKEN.sub("[token removed]", s)
    s = _EMAIL.sub("[email removed]", s)
    s = _PATH.sub("~/[path]", s)
    s = _FILE.sub("[file]", s)
    s = _QUOTED.sub('"[text removed]"', s)
    s = _LONG.sub("[id removed]", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s[:LINE_CAP]


def _int(v) -> int | None:
    try:
        n = int(round(float(v)))
    except (TypeError, ValueError):
        return None
    return n


def _num(v, nd: int = 1) -> float | None:
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return round(f, nd) if f == f and f not in (float("inf"), float("-inf")) else None


def _word(v, cap: int = 40) -> str | None:
    """A closed-vocabulary-ish value: short, one token-ish, no paths or spaces runs."""
    s = str(v or "").strip()
    if not s or len(s) > cap or "/" in s or "\\" in s or "\n" in s:
        return None
    return s


def job_row(job: dict, error_class=None, model_label=None, fps: float = 24.0) -> dict:
    """One history job as closed fields. Never copies prompts, paths, file names or error text."""
    p = (job or {}).get("params") or {}
    eng = str(p.get("engine") or "").strip().lower()
    engine = eng if _ENGINE_RE.match(eng) else ("image" if p.get("mode") == "image" else "ltx")
    row: dict[str, Any] = {"engine": engine}
    model = model_label(job) if callable(model_label) else None
    if not model:
        m = str(p.get("model") or "").strip()
        model = m if _MODEL_RE.match(m) else _word(p.get("model_version"))
    if model and _MODEL_RE.match(str(model)):
        row["model"] = str(model)
    if _word(p.get("mode")):
        row["mode"] = _word(p.get("mode"))
    w, h = _int(p.get("width")), _int(p.get("height"))
    if w and h:
        row["size"] = f"{w}x{h}"
    secs = _num(p.get("seconds") or p.get("h3_seconds"))
    if secs is None:
        frames = _int(p.get("frames"))
        rate = _num(p.get("fps") or p.get("frame_rate")) or fps
        if frames and rate:
            secs = round(frames / rate, 1)
    if secs:
        row["seconds"] = secs
    for key in ("quality", "accel"):
        if _word(p.get(key)):
            row[key] = _word(p.get(key))
    if "pro_speedup_ran" in job:
        row["pro_speedup"] = bool(job.get("pro_speedup_ran"))
    dur = _int(job.get("elapsed_sec"))
    if dur is not None:
        row["duration_s"] = dur
    status = str(job.get("status") or "")
    refused = _word(job.get("refused_reason"))
    if status == "failed" and refused:
        row["outcome"] = "refused"
        row["error_code"] = refused
    else:
        row["outcome"] = OUTCOMES.get(status, _word(status) or "unknown")
        if status == "failed":
            code = error_class(job.get("error")) if callable(error_class) else None
            row["error_code"] = _word(code) or "other"
    peak = _num(job.get("mlx_peak_gb"))
    if peak:
        row["peak_gb"] = peak
    mem = job.get("mem_at_start")
    if isinstance(mem, dict) and _int(mem.get("level")) in (1, 2, 4):
        row["mem_pressure"] = _int(mem.get("level"))
    return row


def error_lines(lines: Iterable[Any], is_error, is_noise=None, secrets: Iterable[str] = (),
                limit: int = MAX_ERRORS) -> list[str]:
    """The last `limit` error-looking lines, oldest first, scrubbed, consecutive repeats folded."""
    picked: list[str] = []
    for raw in reversed(list(lines or [])):
        s = str(raw or "")
        if not s.strip() or (is_noise and is_noise(s)) or not is_error(s):
            continue
        clean = scrub_line(s, secrets)
        if clean and (not picked or picked[-1] != clean):
            picked.append(clean)
        if len(picked) >= limit:
            break
    return list(reversed(picked))


def build(*, system: dict, install_id: str | None = None, pro: dict | None = None,
          models: list | None = None, jobs: list | None = None, recent_errors: list | None = None,
          screen: str | None = None) -> dict:
    """The payload. `system` carries the machine/app facts already as payload keys."""
    d: dict[str, Any] = {"schema": SCHEMA}
    for k in ("app_version", "panel_version", "distribution", "edition", "os", "arch", "mac_model",
              "chip", "ram_gb", "gpu_cores", "disk_free_gb", "models_on", "models_free_gb", "locale"):
        v = (system or {}).get(k)
        if v not in (None, ""):
            d[k] = v
    if install_id:
        d["install_id"] = str(install_id)[:64]
    if pro:
        d["pro"] = {k: pro[k] for k in ("active", "plan", "state", "grace_days_left", "licence_id") if k in pro and pro[k] is not None}
    if models is not None:
        d["models"] = models[:MAX_MODELS]
    if jobs is not None:
        d["jobs"] = jobs[:MAX_JOBS]
        d["memory_refusals"] = sum(1 for j in d["jobs"] if j.get("outcome") == "refused"
                                   and j.get("error_code") in MEMORY_REFUSALS)
    if recent_errors is not None:
        d["recent_errors"] = [str(x)[:LINE_CAP] for x in recent_errors[-MAX_ERRORS:]]
    d["screen"] = screen if screen in SCREENS else "unknown"
    # Keep it small: errors go first, then the oldest jobs.
    while len(json.dumps(d, ensure_ascii=False)) > SIZE_CAP:
        if d.get("recent_errors"):
            d["recent_errors"] = d["recent_errors"][len(d["recent_errors"]) // 2 + 1:] or []
            if not d["recent_errors"]:
                d.pop("recent_errors")
        elif d.get("jobs"):
            d["jobs"] = d["jobs"][:-1]
        elif d.get("models"):
            d["models"] = d["models"][:-1]
        else:
            break
    return d


# ----------------------------------------------------------------------------- reading this Studio

def _models_on(P) -> tuple[str, int | None]:
    """mac | drive | drive_missing (never the drive's name) and the drive's free GB."""
    try:
        md = P.MODELS_DIR
        real = os.path.realpath(md)
        if real.startswith("/Volumes/"):
            if not os.path.isdir(real):
                return "drive_missing", None
            st = os.statvfs(real)
            return "drive", int(st.f_bavail * st.f_frsize / 1e9)
    except Exception:  # noqa: BLE001
        pass
    return "mac", None


def _disk_free(P) -> int | None:
    try:
        st = os.statvfs(str(P.ROOT))
        return int(st.f_bavail * st.f_frsize / 1e9)
    except Exception:  # noqa: BLE001
        return None


def _pro(P) -> dict:
    # Reports the plan Support should see; it decides nothing (no option is switched on or off here).
    try:
        st = P.pro_status()
    except Exception:  # noqa: BLE001
        return {"active": False, "state": "none"}
    if st.get("active"):
        return {"active": True, "plan": st.get("plan"), "state": "active"}
    return {"active": False, "state": "expired" if st.get("source") == "expired" else "none"}


def _models(P) -> list:
    out = []
    try:
        for r in P.repo_status_list():
            if not r.get("present_files"):
                continue
            row = {"name": str(r.get("name") or r.get("key") or "")[:60]}
            if r.get("size_gb") is not None:
                row["gb"] = _num(r.get("size_gb"))
            if not r.get("complete"):
                row["partial"] = True
            out.append(row)
    except Exception:  # noqa: BLE001
        pass
    return out


def collect(P, screen: str | None = None) -> dict:
    """The payload for this Studio. Every part is best effort: a broken reader leaves its key out."""
    mac = bool(getattr(P, "_dist", None) and P._dist.is_mac_app())
    try:
        mem = P.get_memory()
        ram = _int(mem.get("total_gb")) or _int(P.SYSTEM_RAM_GB)
    except Exception:  # noqa: BLE001
        ram = None
    models_on, models_free = _models_on(P)
    ver = None
    try:
        ver = P.running_version()
    except Exception:  # noqa: BLE001
        pass
    system = {
        "panel_version": ver,
        "app_version": (os.environ.get("PHOSPHENE_APP_VERSION") or None) if mac else ver,
        "distribution": "mac-app" if mac else "pinokio",
        "os": None, "arch": "arm64", "mac_model": None, "chip": None, "ram_gb": ram,
        "disk_free_gb": _disk_free(P), "models_on": models_on, "models_free_gb": models_free,
    }
    try:
        system["os"] = "macOS " + str(P.hostinfo.os_version())
        system["mac_model"] = P.hostinfo.hw_model()
    except Exception:  # noqa: BLE001
        pass
    try:
        system["chip"] = P.hostinfo.chip_brand() or None
    except Exception:  # noqa: BLE001
        pass
    if not system["chip"]:
        try:
            system["chip"] = P._analytics_chip_family()
        except Exception:  # noqa: BLE001
            pass
    pro = _pro(P)
    system["edition"] = "pro" if pro.get("active") else "free"
    try:
        lang = str(P.get_settings().get("ui_language") or "").strip()
        system["locale"] = lang if lang and lang != "auto" else None
    except Exception:  # noqa: BLE001
        pass
    if not system.get("locale"):
        env_lang = (os.environ.get("LANG") or "").split(".")[0]
        system["locale"] = env_lang if re.match(r"^[a-z]{2}(?:_[A-Z]{2})?$", env_lang) else None
    install_id = None
    try:
        install_id = P._analytics_install_id()
    except Exception:  # noqa: BLE001
        pass
    history, log = [], []
    try:
        with P.LOCK:
            history = [dict(j) for j in (P.STATE.get("history") or [])[:MAX_JOBS]]
            cur = P.STATE.get("current")
            log = list(P.STATE.get("log") or [])
    except Exception:  # noqa: BLE001
        cur = None
    secrets: list[str] = []
    for j in history + ([cur] if isinstance(cur, dict) else []):
        try:
            secrets += [str(s) for s in P._analytics_job_secrets(j)]
        except Exception:  # noqa: BLE001
            pass
    err_cls = getattr(P, "_analytics_error_class", None)
    active = str(getattr(P, "ACTIVE_MODEL_VERSION", "") or "")

    def _label(j):
        p = j.get("params") or {}
        eng = str(p.get("engine") or "ltx")
        if eng == "ltx" and not p.get("model_version") and active:
            return active
        return None
    jobs = [job_row(j, err_cls, _label) for j in history]
    is_err = lambda s: bool(P._BUG_REPORT_ERROR_RE.search(s) or P._BUG_REPORT_EXC_RE.search(s))  # noqa: E731
    errors = error_lines(log, is_err, getattr(P, "_bug_report_is_noise", None), secrets)
    return build(system=system, install_id=install_id, pro=pro, models=_models(P), jobs=jobs,
                 recent_errors=errors, screen=screen)


# ----------------------------------------------------------------------------- frozen copies + sending
# "See what's sent" must show the exact bytes that go out. The preview call freezes the payload
# under a short random id; Send passes that id back and the Studio sends those very bytes. A
# Send with no (or an expired) id builds a fresh copy, which is what the person saw only when
# they did not open the preview - the box text says what is in it either way.

import secrets as _secrets
import threading as _threading
import time as _time
import urllib.error as _uerr
import urllib.request as _ureq

FREEZE_TTL = 30 * 60
_FROZEN: dict[str, tuple[float, dict]] = {}
_FROZEN_LOCK = _threading.Lock()
API_BASE = os.environ.get("PHOSPHENE_SUPPORT_API", "https://phosphene.video/api/v1/support").rstrip("/")
CODE_RE = re.compile(r"^[SD]-[A-Z2-9]{8}$")
TOKEN_RE = re.compile(r"^phs_[A-Za-z0-9_-]{40,60}$")


def freeze(payload: dict) -> str:
    now = _time.time()
    fid = _secrets.token_urlsafe(12)
    with _FROZEN_LOCK:
        for k in [k for k, (t, _) in _FROZEN.items() if now - t > FREEZE_TTL]:
            _FROZEN.pop(k, None)
        if len(_FROZEN) > 50:
            _FROZEN.pop(next(iter(_FROZEN)))
        _FROZEN[fid] = (now, payload)
    return fid


def frozen(fid: str | None) -> dict | None:
    with _FROZEN_LOCK:
        hit = _FROZEN.get(str(fid or ""))
    if hit and _time.time() - hit[0] <= FREEZE_TTL:
        return hit[1]
    return None


def _token_file(state_dir) -> str:
    return os.path.join(str(state_dir), "support_token")


def support_token(state_dir, opener=None) -> str:
    """This install's anonymous support token (the same kind the Mac app keeps in its Keychain).
    Registered once with the support server and kept 0600 in state/."""
    path = _token_file(state_dir)
    try:
        with open(path, encoding="utf-8") as fh:
            tok = fh.read().strip()
        if TOKEN_RE.match(tok):
            return tok
    except OSError:
        pass
    code, body = _post(API_BASE + "/register", {}, None, opener)
    tok = str((body or {}).get("token") or "")
    if code != 201 or not TOKEN_RE.match(tok):
        raise RuntimeError("register_failed")
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write(tok)
    return tok


def _post(url: str, body: dict, token: str | None, opener=None) -> tuple[int, dict]:
    data = json.dumps(body, ensure_ascii=False).encode("utf-8")
    req = _ureq.Request(url, data=data, method="POST",
                        headers={"Content-Type": "application/json", "User-Agent": "Phosphene-Studio"})
    if token:
        req.add_header("Authorization", "Bearer " + token)
    try:
        with (opener or _ureq.urlopen)(req, timeout=15) as r:
            return r.status, json.loads(r.read() or b"{}")
    except _uerr.HTTPError as e:
        try:
            return e.code, json.loads(e.read() or b"{}")
        except ValueError:
            return e.code, {}


def send(payload: dict, state_dir, code: str | None = None, opener=None) -> dict:
    """Upload the payload. With a Support code (S-...) it joins that ticket; without one the server
    keeps it and answers a D-... code the email then carries. -> {ok, code?, ticket?, error?}"""
    if code is not None and not CODE_RE.match(code):
        return {"ok": False, "error": "bad_code"}
    try:
        tok = support_token(state_dir, opener)
    except Exception:  # noqa: BLE001
        return {"ok": False, "error": "offline"}
    body: dict[str, Any] = {"diagnostics": payload}
    if code:
        body["code"] = code
    try:
        st, out = _post(API_BASE + "/diagnostics", body, tok, opener)
    except Exception:  # noqa: BLE001 - offline, DNS, TLS: the message still goes, without the code
        return {"ok": False, "error": "offline"}
    if st == 401:
        try:
            os.unlink(_token_file(state_dir))   # a token the server forgot: register again next time
        except OSError:
            pass
    if st == 201 and out.get("ok"):
        res = {"ok": True, "code": out.get("code")}
        if out.get("ticket"):
            res["ticket"] = out["ticket"]
        return res
    return {"ok": False, "error": str(out.get("error") or f"http_{st}")[:60]}
