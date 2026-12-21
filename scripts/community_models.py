"""Community / Unofficial MLX Image Model Browser (Hugging Face Hub API).

Phosphene ONLY facilitates searching and locally loading user-selected
third-party repositories via the public Hugging Face Hub API. Phosphene does
NOT host, mirror, verify, endorse, or grant any license to third-party weights.
Users are solely responsible for checking each repository's upstream license
and terms before downloading or commercial use.
"""
from __future__ import annotations

import json
import re
import time
import urllib.parse
import urllib.request
from typing import Any

DISCLAIMER_TEXT = (
    "Community & Unofficial models are published independently by third parties on "
    "Hugging Face. Phosphene only facilitates browsing and local loading — we do not "
    "host, verify, endorse, or grant rights to third-party weights. You are solely "
    "responsible for reviewing each model's upstream license and terms before use."
)

_PART = r"[A-Za-z0-9_](?:[A-Za-z0-9._-]{0,94}[A-Za-z0-9_])?"
_REPO_RX = re.compile(rf"^(?!.*\.\.){_PART}/{_PART}\Z")
_CACHE: dict[str, tuple[float, list[dict[str, Any]]]] = {}
_CACHE_TTL = 180.0


def infer_mlx_family(repo_id: str, tags: list[str] | None = None) -> str:
    """Best-effort detection of which local mflux CLI family matches a third-party repo."""
    low = (repo_id + " " + " ".join(tags or [])).lower()
    if "z-image-turbo" in low or "z_image_turbo" in low:
        return "z_image_turbo"
    if "z-image" in low or "z_image" in low:
        return "z_image"
    if "qwen-image-edit" in low or "qwen_image_edit" in low:
        return "qwen_edit"
    if "qwen-image" in low or "qwen_image" in low or "qwen" in low:
        return "qwen"
    if "flux.2" in low or "flux2" in low or "klein" in low:
        return "flux2"
    if "fibo" in low:
        return "fibo"
    if "kontext" in low:
        return "kontext"
    if "flux" in low or "schnell" in low or "krea" in low:
        return "flux1"
    return "auto"


def _extract_license(tags: list[str]) -> str:
    for t in tags:
        if isinstance(t, str) and t.startswith("license:"):
            return t.split(":", 1)[1].strip() or "unknown"
    return "unknown"


def _normalize_hf_entry(raw: dict[str, Any]) -> dict[str, Any] | None:
    repo_id = str(raw.get("id") or raw.get("modelId") or "").strip()
    if not repo_id or not _REPO_RX.match(repo_id):
        return None
    tags = [str(t) for t in (raw.get("tags") or []) if isinstance(t, str)]
    lic = _extract_license(tags)
    family = infer_mlx_family(repo_id, tags)
    author = repo_id.split("/", 1)[0]
    return {
        "repo_id": repo_id,
        "author": author,
        "name": repo_id.split("/", 1)[1],
        "family": family,
        "license": lic,
        "gated": bool(raw.get("gated")),
        "downloads": int(raw.get("downloads") or 0),
        "likes": int(raw.get("likes") or 0),
        "url": f"https://huggingface.co/{repo_id}",
        "unofficial": True,
    }


def search_community_mlx_models(
    query: str = "",
    family: str = "all",
    limit: int = 24,
) -> dict[str, Any]:
    """Query Hugging Face Hub API for third-party MLX / mflux image checkpoints."""
    q = (query or "").strip()
    fam = (family or "all").strip().lower()
    lim = max(4, min(40, int(limit or 24)))

    # If user pasted an exact owner/repo-id, look up that exact model card directly
    if _REPO_RX.match(q):
        url = f"https://huggingface.co/api/models/{urllib.parse.quote(q, safe='/')}"
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Phosphene-Community-Browser/2.0"})
            with urllib.request.urlopen(req, timeout=12) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            norm = _normalize_hf_entry(data)
            items = [norm] if norm else []
            return {
                "ok": True,
                "source": "huggingface_api",
                "disclaimer": DISCLAIMER_TEXT,
                "models": items,
            }
        except Exception as exc:
            return {
                "ok": False,
                "source": "huggingface_api",
                "disclaimer": DISCLAIMER_TEXT,
                "error": f"Could not inspect {q} on Hugging Face: {exc}",
                "models": [],
            }

    search_term = q if q else "mflux"
    if fam != "all" and fam not in search_term.lower():
        fam_kw = {
            "flux2": "flux2 mflux",
            "flux1": "flux mflux",
            "z_image_turbo": "z-image mflux",
            "qwen": "qwen-image mflux",
            "fibo": "fibo mflux",
        }.get(fam, f"{fam} mlx")
        search_term = f"{q} {fam_kw}".strip() if q else fam_kw

    cache_key = f"{search_term}|{fam}|{lim}"
    now = time.time()
    cached = _CACHE.get(cache_key)
    if cached and (now - cached[0]) < _CACHE_TTL:
        return {
            "ok": True,
            "source": "huggingface_api",
            "disclaimer": DISCLAIMER_TEXT,
            "models": cached[1],
        }

    params = urllib.parse.urlencode({
        "search": search_term,
        "sort": "downloads",
        "direction": "-1",
        "limit": str(lim * 2),
    })
    url = f"https://huggingface.co/api/models?{params}"
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "Phosphene-Community-Browser/2.0"})
        with urllib.request.urlopen(req, timeout=12) as resp:
            raw_list = json.loads(resp.read().decode("utf-8"))
    except Exception as exc:
        return {
            "ok": False,
            "source": "huggingface_api",
            "disclaimer": DISCLAIMER_TEXT,
            "error": f"Hugging Face Hub lookup failed: {exc}",
            "models": [],
        }

    out: list[dict[str, Any]] = []
    for raw in raw_list if isinstance(raw_list, list) else []:
        norm = _normalize_hf_entry(raw)
        if not norm:
            continue
        low = norm["repo_id"].lower()
        # Keep MLX / mflux image repos (skip unrelated LLM/audio repos unless user explicitly searched)
        if not q and not any(k in low for k in ("mflux", "mlx", "flux", "z-image", "qwen-image", "fibo")):
            continue
        if fam != "all" and norm["family"] != fam:
            continue
        out.append(norm)
        if len(out) >= lim:
            break

    _CACHE[cache_key] = (now, out)
    return {
        "ok": True,
        "source": "huggingface_api",
        "disclaimer": DISCLAIMER_TEXT,
        "models": out,
    }


def validate_community_repo_id(repo_id: str) -> str:
    clean = (repo_id or "").strip()
    if not _REPO_RX.match(clean):
        raise ValueError("Community model must be a valid Hugging Face repo id like owner/model-name.")
    return clean
