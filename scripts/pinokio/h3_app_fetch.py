#!/usr/bin/env python3
"""Mac app only: download the Hailuo H3 weights, resumably, and verify every byte.

WHY THIS EXISTS (5.0.9). A fresh Mac-app user had no way to get H3: the app builds the
H3 runner only when the weights are already on the Mac, and the weights only came from
Pinokio's install_h3.js (which runs the engine's own scripts/download_selected.py). That
script uses hf_hub_download, whose Xet transfer restarts an unfinished file from zero
(measured 3 Nov 2026), so quitting the app 30 GB into the 41 GB master would cost the
whole file again. This fetcher downloads exactly the same files, from the same repos,
into the same folders, but:

  * pinned to exact repo commits, with every file's size and checksum written down
    below (sha256 for the large files, the git blob id for the small ones), so a file
    is only ever named as finished after it was checked;
  * resumable at the byte: each file grows as `<name>.part` with HTTP range requests
    (curl -C -), so a quit, a crash, a restart or a dropped connection continues from
    the last byte on disk;
  * disk-checked before it starts and before every file: the rest of the download plus
    room for the compact engine build that follows it.

Nothing here needs git, Hugging Face tools or a login (the three repos are public).

CHINA (5.0.76). huggingface.co is blocked in mainland China: a customer's install died here
with "curl: (28) Failed to connect to huggingface.co port 443 after 30003 ms". One quick
probe (scripts/hf_source.py) now decides the source for the session: when Hugging Face
cannot be reached, the files come from the China mirror (hf-mirror.com) and the log says
"Hugging Face unreachable, using the China mirror". A connection failure in the middle of a
download switches too (never a 401/403/404/429). The mirror is not trusted: the sizes and
checksums below were taken from Hugging Face, every file is checked before it gets its
name, no login is ever sent, and its redirects must stay on HTTPS.

  usage : h3_app_fetch.py --root <H3 models folder> [--components ID,ID] [--reserve-gb N] [--plan]
          --components picks parts by their install_components.json ids (h3_video_source,
          h3_text, h3_video_vae, h3_audio_vae); default = all four. `--components h3_text`
          is the picture-only install (MiniMax-H3-Image needs the shared text encoder, not
          the video model or its decoders); the plan, the disk check and @@progress then
          count only the selected files, and no other file is opened or touched.
  output: plain lines, "@@progress <done> <total>" now and then, and on failure one
          "FATAL error: <reason + what to do>" line (the Studio shows the reason).
  exit  : 0 = every file is in place and verified; 1 = failed (nothing finished is lost);
          3 = not enough free disk.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

HF = os.environ.get("PHOSPHENE_H3_FETCH_ENDPOINT", "https://huggingface.co").rstrip("/")


def _hf_source():
    """scripts/hf_source.py, imported by name (a compiled Pro copy sits beside it as a .so).
    None when it is missing: then Hugging Face only, exactly as before."""
    try:
        from scripts import hf_source as m          # run as an import from ROOT (the Studio)
        return m
    except ImportError:
        pass
    here = str(Path(__file__).resolve().parents[1])
    if here not in sys.path:
        sys.path.insert(0, here)
    try:
        import hf_source as m                       # run as a script
        return m
    except ImportError:
        return None


#: The base this run downloads from: HF, or the mirror once the session switched.
_SOURCE = {"base": HF, "mirror": False}


def _use_mirror(log=True) -> bool:
    """Switch this run to the China mirror (announced once). False when there is none."""
    m = _hf_source()
    if m is None or not m.mirror_base() or m.mode() == "hf":
        return False
    if not _SOURCE["mirror"]:
        _SOURCE.update(base=m.mirror_base(), mirror=True)
        if log:
            m.announce()
    return True


def choose_source() -> str:
    """Hugging Face, unless the session's probe says it cannot be reached."""
    m = _hf_source()
    if m is not None and m.use_mirror():
        _use_mirror()
    return _SOURCE["base"]

# (repo, commit, path in repo, folder under the layout, bytes, kind, digest)
#   kind "sha256": the LFS sha256 of the file; kind "git": the git blob id (sha1 of
#   "blob <size>\0" + bytes). Measured 9 Nov 2026 from the Hugging Face API
#   (paths-info at these commits). The same files download_selected.py fetches.
# 26 Dec 2026 (#2737): DeepBeepMeep/MiniMax-H3 started returning HTTP 403 on 25 Dec.
# FenomAI/Minimax-H3-WAN2GP carries the byte-identical 41,399,442,656-byte safetensors
# (sha256 85f57a3a7a26def920999f4be786ebb91d0e677ddf327d1848b7724ca829d187).
_DIT_REPO, _DIT_REV = "FenomAI/Minimax-H3-WAN2GP", "fb29887d76e0697520172d2be77c704b39fdbf25"
# Pinned fallback mirrors carrying the exact same SHA-256 if the primary returns HTTP 403/404.
_ALT_SOURCES = {
    "85f57a3a7a26def920999f4be786ebb91d0e677ddf327d1848b7724ca829d187": (
        ("DeepBeepMeep/MiniMax-H3", "3d3c6fb64d610dcd2d0ea5dd69a9360e69d5f24f", "MiniMax-H3-FL2VA-pruned_bf16.safetensors"),
    ),
}
_Q8_REPO, _Q8_REV = "ddalcu/MiniMax-H3-FL2VA-MLX-Serve-8bit", "64314cde0ac6d90f132bc94ae58e0c82f77396c6"
_META_REPO, _META_REV = "MiniMaxAI/MiniMax-H3", "42ed227ee7df40d41602854ae760620d6eb651fe"
FILES = (
    (_DIT_REPO, _DIT_REV, "MiniMax-H3-FL2VA-pruned_bf16.safetensors", "deepbeep-pruned-bf16",
     41399442656, "sha256", "85f57a3a7a26def920999f4be786ebb91d0e677ddf327d1848b7724ca829d187"),
    (_Q8_REPO, _Q8_REV, "text_encoder.safetensors", "ddalcu-q8",
     28222741760, "sha256", "79514b061aa0acbeb802bbe37e4853f1b0d0e6fe7fad4f61624057201773bf56"),
    (_Q8_REPO, _Q8_REV, "video_vae.safetensors", "ddalcu-q8",
     5207808496, "sha256", "7c1f131492e7eddacaac9069a61b81bdd39de5cc96561e677c5eab1cdce5e522"),
    (_Q8_REPO, _Q8_REV, "audio_vae.safetensors", "ddalcu-q8",
     605254808, "sha256", "8e505d95dd1561d47abd43d4238fd40d9bb1ae9e147ed0a4cba778d76ae4db48"),
    (_Q8_REPO, _Q8_REV, "config.json", "ddalcu-q8", 724, "git", "3cfcb114392cd7846566fbe2cfdbab30b95b3a82"),
    (_Q8_REPO, _Q8_REV, "tokenizer.json", "ddalcu-q8", 7032403, "git", "c6cc1014128b19d1fc46b1d30a23e3b1d35db421"),
    (_Q8_REPO, _Q8_REV, "tokenizer_config.json", "ddalcu-q8", 11003, "git", "204d76f78dac6dedc820418c30bf01145de78a21"),
    (_Q8_REPO, _Q8_REV, "vocab.json", "ddalcu-q8", 2776833, "git", "4783fe10ac3adce15ac8f358ef5462739852c569"),
    (_Q8_REPO, _Q8_REV, "merges.txt", "ddalcu-q8", 1671839, "git", "20024bfe7c83998e9aeaf98a0cd6a2ce6306c2f0"),
    (_Q8_REPO, _Q8_REV, "LICENSE", "ddalcu-q8", 17604, "git", "c389b45855337ccec8ddeb389f4fe902abcd0b19"),
    (_Q8_REPO, _Q8_REV, "NOTICE", "ddalcu-q8", 552, "git", "41d4acd322a0088b3055f6cdb07f289d0cfcac3b"),
    (_Q8_REPO, _Q8_REV, "MODIFICATIONS.md", "ddalcu-q8", 1630, "git", "5f97513622e2dada5e310f03fed7ead9eff7e880"),
    (_META_REPO, _META_REV, "FL2VA/text_encoder/config.json", "upstream-meta",
     1474, "git", "29e925092dee9f14278c53e7e7d876cea8a997bc"),
    (_META_REPO, _META_REV, "FL2VA/model_index.json", "upstream-meta",
     719, "git", "ed4dfb751d8417e5ab8cf58a6915214bda6ba676"),
)
TOTAL_BYTES = sum(f[4] for f in FILES)            # 75,446,762,501 bytes (~75.4 GB)
#: Room the compact engine build needs after the download (h3_build_q8.sh: ~22 GB on
#: disk) plus a margin so macOS is never left with nothing.
RESERVE_BYTES = 25 * 10 ** 9
#: Without the video source in the selection there is no compact engine to build after
#: it; only the margin stays (the picture-only install: the shared text encoder).
MARGIN_BYTES = 3 * 10 ** 9

# Which FILES rows make up each install component. The ids and the file lists are the
# ones in install_components.json (test_h3_app_install.py holds the two equal), so a
# picture-only install, the first-run chooser and the size report name the same parts.
COMPONENTS = {
    "h3_video_source": ("deepbeep-pruned-bf16/MiniMax-H3-FL2VA-pruned_bf16.safetensors",),
    "h3_text": ("ddalcu-q8/text_encoder.safetensors", "ddalcu-q8/config.json",
                "ddalcu-q8/tokenizer.json", "ddalcu-q8/tokenizer_config.json",
                "ddalcu-q8/vocab.json", "ddalcu-q8/merges.txt", "ddalcu-q8/LICENSE",
                "ddalcu-q8/NOTICE", "ddalcu-q8/MODIFICATIONS.md",
                "upstream-meta/FL2VA/text_encoder/config.json",
                "upstream-meta/FL2VA/model_index.json"),
    "h3_video_vae": ("ddalcu-q8/video_vae.safetensors",),
    "h3_audio_vae": ("ddalcu-q8/audio_vae.safetensors",),
}
DEFAULT_COMPONENTS = ("h3_video_source", "h3_text", "h3_video_vae", "h3_audio_vae")
_DIT_REL = Path("deepbeep-pruned-bf16") / "MiniMax-H3-FL2VA-pruned_bf16.safetensors"


_Q8_DIR = "h3-dit-q8"


def q8_validated(pack: Path) -> bool:
    """The compact engine h3_build_q8.sh built AND validated in a fresh process: config,
    quant recipe, its `.built_ok` marker and every shard the index names (non-empty).
    The same test as the panel's _h3_q8_pack_validated(); the marker alone is not enough."""
    try:
        if not all((pack / n).is_file() for n in ("config.json", "quant_config.json", ".built_ok")):
            return False
        idx = json.loads((pack / "model.safetensors.index.json").read_text(encoding="utf-8"))
        names = set((idx.get("weight_map") or {}).values())
        return bool(names) and all((pack / n).is_file() and (pack / n).stat().st_size > 0 for n in names)
    except (OSError, ValueError, AttributeError):
        return False


def layout(root: Path) -> Path:
    """The folder the three weight folders go in: the same rule as h3_roots.sh (flat
    when a flat master, or a flat validated compact engine, is already there, else
    `<root>/models`, which is what a fresh Pinokio install writes), so a Pinokio library
    and an app download look the same."""
    if ((root / _DIT_REL).is_file() or q8_validated(root / _Q8_DIR)
            or (root / SMALL_Q6_DIR / SMALL_MARKER).is_file()) and not (root / "models").is_dir():
        return root
    return root / "models"


def _source_retired(root: Path) -> bool:
    """The 41 GB full-precision source is only needed to BUILD the compact engine (and
    for the explicit full-precision choice). Once a validated compact engine is on disk
    and the source is gone (the user freed the space), a Resume / Repair must not fetch
    it again: the compact engine renders the same bytes it always rendered."""
    lay = layout(root)
    return not (lay / _DIT_REL).is_file() and (q8_validated(lay / _Q8_DIR)
                                               or stream_pack_complete(lay / _Q8_DIR))


def target(root: Path, spec) -> Path:
    return layout(root) / spec[3] / spec[2]


def _rel(spec) -> str:
    return f"{spec[3]}/{spec[2]}"


# ---- The small pack (29 Nov 2026) ----------------------------------------------------
# 16-48 GB Macs: a ready-made 6-bit video model (h3-dit-q6/) plus a text adapter that lets the
# LTX-2.5 text encoder (Gemma 4 12B, mlx_models/gemma4-12b-ltx25-q4) stand in for the 28.2 GB
# H3 text encoder. About 23 GB to download with LTX-2.5 on the Mac, 29.7 GB without; no build
# step, no 41 GB master. Its rows come from scripts/pinokio/h3_small_pack.json, the ONE place
# for its files, sizes, sha256 and host.
#
#   * not hosted (the config's "hosted" false): refused, unless a stand-in host is set (below).
#   * the same resume (curl -C - into a .part) and the same sha256 check per file as every other
#     row. A small-pack file counts as finished only when its sha256 matched the CURRENT config:
#     a ledger (h3-small-pack/.verified.json) remembers which bytes were checked, so a new adapter
#     of the same size is never taken for the old one.
#   * h3-dit-q6/.small_pack_ok is written only when every Q6 file matched, and removed when not.
#   * Gemma: when the LTX-2.5 text encoder is missing or incomplete it is fetched by the Studio's
#     own LTX-2.5 downloader (scripts/fetch_pack_release.py --repo-key gemma4_25: GitHub first,
#     then our mirror, per-shard and per-file sha256, one writer per folder) into the folder
#     LTX-2.5 reads, so there is never a second copy.
#
# Off / override switches:
#   PHOSPHENE_H3_SMALL_BASE_URL=<url>/  host the small pack files from <url> (a stand-in server for
#                                       tests and local rigs); counts as hosted.
#   PHOSPHENE_H3_SMALL_CONFIG=<file>    read another pack config (tests).
#   PHOSPHENE_PACK_GITHUB / PHOSPHENE_PACK_MIRRORS  the Gemma downloader's own source switches.
#   The small pack is off whenever the config says hosted=false and no stand-in is set.
SMALL = "@small"                               # spec[0] of a small-pack row (spec[1] = repo path)
SMALL_CONFIG = Path(__file__).resolve().with_name("h3_small_pack.json")
SMALL_Q6_DIR = "h3-dit-q6"
SMALL_DIR = "h3-small-pack"
SMALL_MARKER = ".small_pack_ok"
SMALL_LEDGER = ".verified.json"
GEMMA_KEY = "gemma4_25"
REPO_ROOT = Path(__file__).resolve().parents[2]
#: Where required_files.json is read for the Gemma pack (tests point it at a fake registry).
GEMMA_REGISTRY_ROOT = REPO_ROOT
#: The small-pack components (install_components.json ids). gemma4_25 has no rows here: it is
#: the LTX-2.5 pack, checked and fetched through fetch_pack_release.py.
SMALL_COMPONENT_IDS = ("h3_small_q6", "h3_small_text", "h3_compact_text", "h3_text_tok", GEMMA_KEY)
#: Compact (30 Nov 2026): the pack's 4-bit H3 text encoder, repo folder text-encoder-q4/ (lands in
#: <layout>/h3-small-pack/text-encoder-q4/). Smallest's adapter lives in text-adapter/. The
#: repo-root licence files belong to both text components (fetched once, shared).
Q4_PREFIX = "text-encoder-q4/"
ADAPTER_PREFIX = "text-adapter/"
KNOWN_COMPONENTS = DEFAULT_COMPONENTS + SMALL_COMPONENT_IDS
#: Download options (install_components.json options.h3_video ids) -> components.
OPTIONS = {"small": ("h3_small_q6", "h3_small_text", "h3_text_tok", GEMMA_KEY,
                     "h3_video_vae", "h3_audio_vae"),
           "q4": ("h3_small_q6", "h3_compact_text", "h3_text_tok", "h3_video_vae", "h3_audio_vae")}
_SMALL_CACHE: dict = {}


def small_config() -> dict:
    """The pack config (cached on its mtime). {} when it cannot be read."""
    path = Path(os.environ.get("PHOSPHENE_H3_SMALL_CONFIG") or SMALL_CONFIG)
    try:
        key = (str(path), path.stat().st_mtime_ns)
    except OSError:
        return {}
    if _SMALL_CACHE.get("key") != key:
        try:
            cfg = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            cfg = {}
        _SMALL_CACHE.update(key=key, cfg=cfg if isinstance(cfg, dict) else {})
    return _SMALL_CACHE["cfg"]


def _small_override() -> str:
    v = os.environ.get("PHOSPHENE_H3_SMALL_BASE_URL", "").strip()
    return (v.rstrip("/") + "/") if v else ""


def small_base_url() -> str | None:
    """Where the small pack downloads from, or None when it is not hosted."""
    if _small_override():
        return _small_override()
    cfg = small_config()
    if not cfg.get("hosted") or not cfg.get("base_url"):
        return None
    return str(cfg["base_url"]).format(revision=cfg.get("revision", "main")).rstrip("/") + "/"


def small_hosted() -> bool:
    return small_base_url() is not None


def small_rows() -> tuple:
    """The config's files as rows of the FILES shape: repo path "h3-dit-q6/<f>" lands in
    <layout>/h3-dit-q6/<f>; everything else in <layout>/h3-small-pack/<path>."""
    cfg = small_config()
    rows = []
    for f in cfg.get("files") or ():
        try:
            path, size, sha = str(f["path"]), int(f["bytes"]), str(f["sha256"])
        except (KeyError, TypeError, ValueError):
            continue
        if ".." in Path(path).parts or path.startswith("/"):
            continue
        if path.startswith(SMALL_Q6_DIR + "/"):
            rows.append((SMALL, path, path[len(SMALL_Q6_DIR) + 1:], SMALL_Q6_DIR, size, "sha256", sha))
        else:
            rows.append((SMALL, path, path, SMALL_DIR, size, "sha256", sha))
    return tuple(rows)


def component_rels(cid: str) -> tuple:
    """The layout-relative files of one component (COMPONENTS, or a small-pack one)."""
    if cid in COMPONENTS:
        return COMPONENTS[cid]
    if cid == "h3_small_q6":
        return tuple(_rel(s) for s in small_rows() if s[3] == SMALL_Q6_DIR)
    if cid == "h3_small_text":
        return tuple(_rel(s) for s in small_rows() if s[3] == SMALL_DIR and not s[2].startswith(Q4_PREFIX))
    if cid == "h3_compact_text":
        return tuple(_rel(s) for s in small_rows() if s[3] == SMALL_DIR and not s[2].startswith(ADAPTER_PREFIX))
    if cid == "h3_text_tok":
        return tuple(r for r in COMPONENTS["h3_text"] if not r.endswith("/text_encoder.safetensors"))
    return ()


def _is_small(spec) -> bool:
    return spec[0] == SMALL


def wants_small(comps) -> bool:
    return any(c in ("h3_small_q6", "h3_small_text", "h3_compact_text") for c in comps)


def _small_url(spec) -> str:
    base = small_base_url() or ""
    # The China mirror carries Hugging Face repos: a pack hosted there switches with the session
    # (never a stand-in host). Checksums come from the config either way.
    if not _small_override() and _SOURCE["mirror"] and base.startswith(HF + "/"):
        base = _SOURCE["base"] + base[len(HF):]
    return base + spec[1]


def _ledger_path(root: Path) -> Path:
    return layout(root) / SMALL_DIR / SMALL_LEDGER


def _ledger(root: Path) -> dict:
    p = _ledger_path(root)
    try:
        key = (str(p), p.stat().st_mtime_ns)
    except OSError:
        return {}
    if _SMALL_CACHE.get("ledger_key") != key:
        try:
            led = json.loads(p.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            led = {}
        _SMALL_CACHE.update(ledger_key=key, ledger=led if isinstance(led, dict) else {})
    return _SMALL_CACHE["ledger"]


def _ledger_record(root: Path, spec, sha: str) -> None:
    t = target(root, spec)
    try:
        st = t.stat()
    except OSError:
        return
    led = dict(_ledger(root))
    led[_rel(spec)] = {"bytes": st.st_size, "mtime_ns": st.st_mtime_ns, "sha256": sha}
    p = _ledger_path(root)
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_name(p.name + ".tmp")
    tmp.write_text(json.dumps(led, indent=1, sort_keys=True), encoding="utf-8")
    os.replace(tmp, p)


def small_verified(root: Path, spec):
    """True: these exact bytes matched this row's sha256; False: they matched another sha256
    (e.g. the adapter of an older pack); None: not known (never checked, or changed since)."""
    t = target(root, spec)
    try:
        st = t.stat()
    except OSError:
        return False
    if st.st_size != spec[4]:
        return False
    e = _ledger(root).get(_rel(spec))
    if not isinstance(e, dict) or e.get("bytes") != st.st_size or e.get("mtime_ns") != st.st_mtime_ns:
        return None
    return e.get("sha256") == spec[6]


def small_q6_verified(root: Path) -> bool:
    rows = [s for s in small_rows() if s[3] == SMALL_Q6_DIR]
    return bool(rows) and all(small_verified(root, s) is True for s in rows)


def small_marker(root: Path) -> Path:
    return layout(root) / SMALL_Q6_DIR / SMALL_MARKER


def update_small_marker(root: Path) -> bool:
    """Write h3-dit-q6/.small_pack_ok when every Q6 file matched its sha256; remove it when not."""
    m = small_marker(root)
    if small_q6_verified(root):
        if not m.is_file():
            cfg = small_config()
            rows = [s for s in small_rows() if s[3] == SMALL_Q6_DIR]
            m.write_text(json.dumps({"revision": cfg.get("revision"), "files": len(rows),
                                     "bytes": sum(s[4] for s in rows), "checked": "sha256",
                                     "written_at": time.strftime("%Y-%m-%d %H:%M:%S")}, indent=1),
                         encoding="utf-8")
        return True
    m.unlink(missing_ok=True)
    return False


def small_pack_ready(root: Path, gemma_dir: Path | None = None) -> bool:
    """Everything the small path renders from: the marker over a Q6 set that still matches the
    config, the adapter files, H3's tokenizer files and both decoders (and, when gemma_dir is
    given, a complete LTX-2.5 text encoder there)."""
    if not small_marker(root).is_file() or not small_q6_verified(root):
        return False
    text = set(component_rels("h3_small_text"))
    if not all(small_verified(root, s) is not False for s in small_rows() if _rel(s) in text):
        return False
    if not _shared_files_ready(root):
        return False
    return gemma_dir is None or not gemma_missing(gemma_dir)


def _shared_files_ready(root: Path) -> bool:
    rels = set(component_rels("h3_text_tok") + COMPONENTS["h3_video_vae"] + COMPONENTS["h3_audio_vae"])
    return all(finished(root, s) for s in FILES if _rel(s) in rels)


def q4_pack_ready(root: Path) -> bool:
    """Compact: the Q6 marker over a still-matching Q6 set, the 4-bit encoder (and licence files)
    checked, H3's tokenizer files and both decoders. No Gemma."""
    if not small_marker(root).is_file() or not small_q6_verified(root):
        return False
    text = [s for s in small_rows() if _rel(s) in set(component_rels("h3_compact_text"))]
    if not text or not all(small_verified(root, s) is not False for s in text):
        return False
    if not any(s[2].startswith(Q4_PREFIX) for s in text):
        return False
    return _shared_files_ready(root)


def option_ready(root: Path, option: str, gemma_dir: Path | None = None) -> bool:
    return q4_pack_ready(root) if option == "q4" else small_pack_ready(root, gemma_dir)


# ---- Gemma (the LTX-2.5 text encoder), shared with LTX-2.5 ------------------------------
def gemma_entry() -> dict:
    try:
        data = json.loads((GEMMA_REGISTRY_ROOT / "required_files.json").read_text(encoding="utf-8"))
        return next((r for r in data.get("repos", []) if r.get("key") == GEMMA_KEY), {}) or {}
    except (OSError, ValueError, AttributeError):
        return {}


def default_gemma_dir() -> Path:
    """The folder LTX-2.5 reads its text encoder from: LTX_MODELS_DIR/<name>, else the app's
    mlx_models/<name> (the Studio passes the exact folder with --gemma-dir)."""
    local = (small_config().get("gemma") or {}).get("local_dir") or gemma_entry().get("local_dir") \
        or "mlx_models/gemma4-12b-ltx25-q4"
    models = os.environ.get("LTX_MODELS_DIR", "").strip()
    return Path(models) / Path(local).name if models else REPO_ROOT / local


def gemma_bytes() -> int:
    return int((small_config().get("gemma") or {}).get("download_bytes") or 0)


def gemma_missing(gemma_dir: Path) -> list:
    """Declared files (required_files.json gemma4_25) that are absent, empty or the wrong size.
    fetch_pack_release.py names a file only after its sha256 matched, so present = checked."""
    e = gemma_entry()
    names = list(e.get("files") or []) or ["model.safetensors.index.json"]
    sizes = e.get("file_sizes") or {}
    out = []
    for n in names:
        s = _size(Path(gemma_dir) / n)
        if s <= 0 or (n in sizes and s != int(sizes[n])):
            out.append(n)
    return out


def gemma_left_bytes(gemma_dir: Path) -> int:
    if not gemma_missing(gemma_dir):
        return 0
    have = 0
    for n in gemma_entry().get("files") or []:
        have += _size(Path(gemma_dir) / n)
    try:
        have += sum(_size(p) for p in (Path(gemma_dir) / ".phosphene_parts").rglob("*") if p.is_file())
    except OSError:
        pass
    return max(1, gemma_bytes() - have)


def fetch_gemma(gemma_dir: Path) -> str | None:
    """Bring the LTX-2.5 text encoder in with the Studio's own LTX-2.5 downloader (the same
    sources, checks and folder lock). None when complete, else the reason."""
    gemma_dir = Path(gemma_dir)
    script = REPO_ROOT / "scripts" / "fetch_pack_release.py"
    env = dict(os.environ)
    env.setdefault("LTX_MODELS_DIR", str(gemma_dir.parent))
    cmd = [sys.executable, "-u", str(script), "--repo-key", GEMMA_KEY,
           "--root", str(GEMMA_REGISTRY_ROOT), "--dest", str(gemma_dir)]
    print(f"Downloading the LTX-2.5 text encoder ({_gb(gemma_bytes())}), shared with LTX-2.5", flush=True)
    try:
        proc = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                stderr=subprocess.STDOUT, text=True, errors="replace", env=env)
    except OSError as e:
        return f"the LTX-2.5 text encoder download could not start ({e}). Press Resume"
    for line in proc.stdout:
        line = line.rstrip()
        if line:
            print("  " + line[:300], flush=True)
    rc = proc.wait()
    if rc == 75:
        return ("the LTX-2.5 text encoder is being downloaded by another part of Phosphene right now. "
                "Wait for it to finish, then press Resume")
    if rc != 0 or gemma_missing(gemma_dir):
        return ("the LTX-2.5 text encoder did not download (the lines above say why). "
                "Press Resume: what is downloaded is kept")
    return None


def parse_components(value) -> tuple:
    """'h3_text,h3_video_vae' (or a list) -> the ids in a fixed order. Unknown ids raise
    ValueError, so a typo can never quietly download (or skip) the wrong 41 GB."""
    if value is None:
        return DEFAULT_COMPONENTS
    ids = [v.strip() for v in (value.split(",") if isinstance(value, str) else value) if str(v).strip()]
    bad = [v for v in ids if v not in KNOWN_COMPONENTS]
    if bad or not ids:
        raise ValueError("unknown component(s): " + (", ".join(bad) or "none given")
                         + "; known: " + ", ".join(KNOWN_COMPONENTS))
    return tuple(c for c in KNOWN_COMPONENTS if c in ids)


def selected_files(root: Path, components=None, streamed: bool = False) -> tuple:
    """The FILES rows this run fetches: the named components (default: all four).
    The ONE place the selection is built: plan, progress, the disk check and the
    download loop all read it, so they can never count different files.
    The default selection is FILES itself (today's full install, row for row)."""
    comps = parse_components(components)
    if comps == DEFAULT_COMPONENTS:
        # A source removed after a validated compact build is not part of the default
        # selection any more; asking for it by name (--components h3_video_source)
        # still fetches it - that is the explicit Full (bf16) download.
        # A streamed build (29 Nov 2026) fetches the source piece by piece through
        # stream_build(), never as a file, so it is not a row of this selection either.
        if streamed or (components is None and _source_retired(root)):
            src = set(COMPONENTS["h3_video_source"])
            return tuple(s for s in FILES if _rel(s) not in src)
        return FILES
    rels = {r for c in comps for r in component_rels(c)}
    rows = FILES + (small_rows() if wants_small(comps) else ())
    return tuple(s for s in rows if _rel(s) in rels)


def selected(root: Path) -> tuple:
    """The default selection for this folder (today's full set, minus a retired source)."""
    return selected_files(root)


def default_reserve(files) -> int:
    """Room left free after the download: the compact-engine build only follows when the
    video source is part of this run."""
    src = set(COMPONENTS["h3_video_source"])
    return RESERVE_BYTES if any(_rel(s) in src for s in files) else MARGIN_BYTES


def _size(p: Path) -> int:
    try:
        return p.stat().st_size
    except OSError:
        return 0


def finished(root: Path, spec) -> bool:
    """A file under its final name with the right size was checked before it got that
    name (the only writer is this script). A file someone else put there with the right
    size is trusted the same way the Studio's own probe trusts it."""
    if _is_small(spec):
        return small_verified(root, spec) is not False
    return _size(target(root, spec)) == spec[4]


def bytes_on_disk(root: Path, files=None) -> int:
    """Finished files plus the part files: the progress, without parsing anything."""
    done = 0
    for spec in (FILES if files is None else files):
        t = target(root, spec)
        if _size(t) == spec[4] and (not _is_small(spec) or finished(root, spec)):
            done += spec[4]
        else:
            done += min(_size(t.with_name(t.name + ".part")), spec[4])
    return done


def total_bytes(files=None) -> int:
    return TOTAL_BYTES if files is None else sum(s[4] for s in files)


def remaining_bytes(root: Path, files=None) -> int:
    return max(0, total_bytes(files) - bytes_on_disk(root, files))


def free_bytes(path: Path) -> int:
    p = path
    while not p.exists() and p != p.parent:
        p = p.parent
    try:
        return shutil.disk_usage(p).free
    except OSError:
        return 0


def plan(root: Path, reserve: int | None = None, components=None, stream=None,
         gemma_dir: Path | None = None) -> dict:
    """What is left of the selection and the disk it needs. `reserve` None = the default
    for the selection (default_reserve); the default selection is today's full set, so
    plan(root) is unchanged for every existing caller.

    `stream` (29 Nov 2026): True = the caller will run the streamed compact build (the Mac
    app passes it unless Settings asks for the full engine), False = never, None = only
    when a streamed build is already under way in this folder. Streamed, the 41.4 GB
    source still counts in total/done (same download), but the disk need is the compact
    pack (21.7 GB) instead of the source plus the room to build from it."""
    streamed = stream_planned(root, components, stream)
    files = selected_files(root, components, streamed=streamed)
    total = total_bytes(files)
    rem = remaining_bytes(root, files)
    complete = rem == 0 and all(finished(root, s) for s in files)
    out = {"components": list(parse_components(components)),
           "source_retired": components is None and _source_retired(root),
           "streamed": streamed}
    if streamed:
        lay = layout(root)
        src_total = _stream_source_bytes()
        src_left = 0 if stream_pack_complete(lay / _Q8_DIR) else max(0, src_total - stream_done_bytes(lay))
        total += src_total
        rem += src_left
        complete = complete and src_left == 0
        reserve_ = stream_reserve_bytes(lay) if src_left else MARGIN_BYTES
        if reserve is not None:
            reserve_ = max(reserve_, reserve) if src_left else reserve
        reserve = reserve_
        out["stream_source_left_bytes"] = src_left
    elif reserve is None:
        reserve = default_reserve(files)
    free = free_bytes(root)
    comps = parse_components(components)
    small_files_left = rem
    gem_ok = True
    if wants_small(comps):
        out["small"] = {"hosted": small_hosted(), "q6_verified": small_q6_verified(root),
                        "marker": small_marker(root).is_file()}
    if GEMMA_KEY in comps:
        # Shared with LTX-2.5: counted only when it is not complete in the folder LTX-2.5 reads.
        gd = Path(gemma_dir) if gemma_dir else default_gemma_dir()
        g_left = gemma_left_bytes(gd)
        g_total = gemma_bytes() if g_left else 0
        total += g_total
        rem += g_left
        complete = complete and not g_left
        g_free = free_bytes(gd)
        same = _same_volume(gd, root)
        g_need = g_left + MARGIN_BYTES if g_left else 0
        gem_ok = same or g_free >= g_need
        out["gemma"] = {"dir": str(gd), "complete": not g_left, "left_bytes": g_left,
                        "total_bytes": g_total, "same_volume": same, "free_bytes": g_free}
    need = rem + reserve if rem else 0
    if streamed and rem:
        # The source is never kept: what has to fit is the rest of the files plus the pack.
        need = rem - out["stream_source_left_bytes"] + reserve
    if GEMMA_KEY in comps and not out["gemma"]["same_volume"]:
        # The text encoder goes to the LTX-2.5 models drive: this drive needs only the rest.
        need = small_files_left + reserve if small_files_left else 0
    out.update({"total_bytes": total, "done_bytes": total - rem, "remaining_bytes": rem,
                "free_bytes": free, "need_bytes": need, "enough_space": free >= need and gem_ok,
                "complete": complete})
    return out


def _same_volume(a: Path, b: Path) -> bool:
    def dev(p: Path):
        p = Path(p)
        while not p.exists() and p != p.parent:
            p = p.parent
        try:
            return p.stat().st_dev
        except OSError:
            return None
    da, db = dev(a), dev(b)
    return da is None or db is None or da == db


def _digest(path: Path, kind: str, size: int) -> str:
    h = hashlib.sha256() if kind == "sha256" else hashlib.sha1(b"blob %d\0" % size)
    with open(path, "rb") as f:
        while True:
            b = f.read(8 * 1024 * 1024)
            if not b:
                break
            h.update(b)
    return h.hexdigest()


def _gb(n: int) -> str:
    return f"{n / 1e9:.1f} GB"


def _url(spec, base: str | None = None) -> str:
    if _is_small(spec):
        return _small_url(spec)
    source = base or _SOURCE["base"]
    m = _hf_source()
    if m is not None:
        return m.file_url(source, *spec[:3])
    return f"{source}/{spec[0]}/resolve/{spec[1]}/{spec[2]}"


def _candidate_specs(spec) -> tuple:
    """Primary spec followed by any pinned alternate mirrors for the exact same digest."""
    if _is_small(spec):
        return (spec,)
    alts = _ALT_SOURCES.get(spec[6]) or ()
    out = [spec]
    for repo, rev, path in alts:
        if (repo, rev, path) != (spec[0], spec[1], spec[2]):
            out.append((repo, rev, path, spec[3], spec[4], spec[5], spec[6]))
    return tuple(out)


def _progress(root: Path, files=None, streamed: bool = False, gemma_dir: Path | None = None) -> None:
    done, total = bytes_on_disk(root, files), total_bytes(files)
    if gemma_dir is not None:
        left = gemma_left_bytes(gemma_dir)
        if left:
            total += gemma_bytes()
            done += gemma_bytes() - left
    if streamed:
        done += min(_stream_source_bytes(), stream_done_bytes(layout(root)))
        total += _stream_source_bytes()
    print(f"@@progress {done} {total}", flush=True)


def _curl(url: str, part: Path) -> int:
    """One resumable transfer into `part` (continues from its size). curl's own retries
    cover short drops; a stall under 10 kB/s for 2 minutes ends the try."""
    # On Hugging Face: a short connect wait and few retries, so a blocked connection hands
    # over to the mirror in about a minute instead of curl's 6 x 30 s per try. Redirects
    # (the mirror's CDN) must stay on HTTPS; no credential is ever passed to curl.
    on_hf = not _SOURCE["mirror"]
    retries, connect = ("2", "15") if on_hf else ("5", "30")
    # -q must be first: curl then ignores ~/.curlrc (it could add a header or relax the
    # redirect rule for every request, the mirror's included).
    cmd = ["/usr/bin/curl", "-q", "-sS", "-L", "--fail", "-C", "-", "--retry", retries, "--retry-delay", "5",
           "--retry-all-errors", "--connect-timeout", connect, "--speed-limit", "10240", "--speed-time", "120",
           "--max-redirs", "5", "-A", "Phosphene-H3-app-fetch", "-o", str(part), url]
    if url.startswith("https://"):
        cmd[2:2] = ["--proto-redir", "=https"]
    if not Path(cmd[0]).exists():
        cmd[0] = "curl"
    # The lock's fd goes to curl too: a curl left running by a killed parent keeps the
    # folder locked, so a second download can never write the same part file.
    proc = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
                            text=True, errors="replace", pass_fds=_LOCK_FD)
    err = proc.stderr.read()
    rc = proc.wait()
    if rc != 0 and err.strip():
        print("  " + err.strip().splitlines()[-1][:200], flush=True)
    return rc


_LOCK_FD: tuple = ()


def _take_lock(folder: Path, wait_s: float = 90.0) -> bool:
    """One download per weights folder (flock; the kernel drops it when every holder,
    curl included, is gone). Waits a little for a download that is still ending."""
    import fcntl
    global _LOCK_FD
    folder.mkdir(parents=True, exist_ok=True)
    fd = os.open(str(folder / ".h3_app_fetch.lock"), os.O_RDWR | os.O_CREAT, 0o644)
    deadline = time.time() + wait_s
    while True:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            _LOCK_FD = (fd,)
            return True
        except OSError:
            if time.time() >= deadline:
                os.close(fd)
                return False
            time.sleep(2)


def fetch_one(root: Path, spec, tries: int = 6) -> str | None:
    """Bring one file in. Returns None when it is in place and verified, else the reason."""
    t = target(root, spec)
    size, kind, want = spec[4], spec[5], spec[6]
    small = _is_small(spec)
    if _size(t) == size:
        if not small:
            return None
        v = small_verified(root, spec)
        if v is None:                   # right size, never checked against this pack: check it now
            if size > 100 * 10 ** 6:
                print(f"Checking {spec[2]}", flush=True)
            got = _digest(t, kind, size)
            _ledger_record(root, spec, got)
            v = got == want
        if v:
            return None
        print(f"  {spec[2]} is not the file this pack names (an older copy); downloading it again", flush=True)
        t.unlink()
    t.parent.mkdir(parents=True, exist_ok=True)
    part = t.with_name(t.name + ".part")
    if t.exists():                      # a wrong-size file under the final name: start it over
        os.replace(t, part) if not part.exists() else t.unlink()
        if _size(part) > size:
            part.unlink()
    big = size > 100 * 10 ** 6
    specs = _candidate_specs(spec)
    src_idx = 0
    for attempt in range(1, tries + 1):
        have = _size(part)
        if have > size:                 # more bytes than the file has: not ours to keep
            part.unlink()
            have = 0
        if have < size:
            cur_spec = specs[src_idx]
            if big:
                print(f"Downloading {cur_spec[2]} ({_gb(size)})" + (f", resuming at {_gb(have)}" if have else ""), flush=True)
            # curl -L would follow a mirror redirect into a blocked HF connection
            # and retry for minutes before the picture installer could explain it.
            if _SOURCE["base"] == "https://hf-mirror.com" and cur_spec[0] in (_Q8_REPO, _META_REPO):
                m = _hf_source()
                if m and m.repo_source_status(cur_spec[0], "mirror", _url(cur_spec))["reason"] == m.MIRROR_REDIRECT:
                    return m.MIRROR_REDIRECT
            rc = _curl(_url(cur_spec), part)
            if rc != 0 and _size(part) < size:
                if rc == 22 and src_idx + 1 < len(specs):
                    src_idx += 1
                    print(f"  primary source refused {cur_spec[2]} (HTTP error); trying backup mirror {specs[src_idx][0]}", flush=True)
                    continue
                m = _hf_source()
                never_reached = m is not None and (rc in m.CURL_CONNECT_FAILURES
                                                   or (rc == m.CURL_TIMEOUT and _size(part) == have))
                mirrorable = not small or (not _small_override()
                                           and (small_base_url() or "").startswith(HF + "/"))
                if never_reached and mirrorable and not _SOURCE["mirror"] and _use_mirror(log=False):
                    m.mark_unreachable()
                    m.announce()
                    continue                     # straight to the mirror, resuming the same part
                if attempt < tries:
                    time.sleep(min(60, 5 * attempt))
                    continue
                where = " from the China mirror" if _SOURCE["mirror"] else ""
                return (f"the download of {spec[2]}{where} kept failing (curl exit {rc}). "
                        "Check the internet connection, then press Resume: what is downloaded is kept")
        if _size(part) != size:
            part.unlink(missing_ok=True)
            continue
        if big:
            print(f"Checking {spec[2]}", flush=True)
        got = _digest(part, kind, size)
        if got != want:
            part.unlink(missing_ok=True)
            if _SOURCE["mirror"] and big:
                # A damaged copy from the mirror is not fetched again and again (41 GB each).
                return (f"the China mirror sent a damaged copy of {spec[2]} (it did not match "
                        "Hugging Face's checksum, so it was not used). Press Resume to try again later")
            print(f"  {spec[2]} did not match its checksum; downloading it again", flush=True)
            continue
        os.replace(part, t)
        if small:
            _ledger_record(root, spec, got)
        return None
    return f"{spec[2]} could not be downloaded intact. Press Resume to try again"


# ---- The streamed compact build (29 Nov 2026) -----------------------------------------
# A 16-59 GB Mac renders the compact engine (h3-dit-q8, 21.7 GB), which used to be BUILT
# from the 41.4 GB full-precision master after the master was downloaded whole: about
# 100 GB free for a first install, then the "Free 41 GB" offer. We may not host the compact
# copy (MiniMax H3 licence, territory rule), so the master is now fetched piece by piece
# (HTTP byte ranges of the same pinned file), each piece is turned into its part of the pack
# by the H3 engine's own venv (scripts/pinokio/h3_stream_build.py, quantize_stream.py's
# arithmetic), and the piece is deleted. Same bytes downloaded, the master never on disk,
# and the pack is byte-identical to today's local build: every pack file is checked against
# the SHA-256 of the pack every current Mac renders (below) before it gets its name.
#
#   * resumable: finished pack files and quantized pieces are kept; a source piece grows
#     as a .part and continues at the byte. A quit costs at most one 512 MiB piece.
#   * a shard that does not match its pin is rebuilt once from a fresh download; a second
#     mismatch turns the streamed build off for this folder and the run continues on today's
#     path (the whole master, then h3_build_q8.sh), so a Mac is never left without H3.
#   * a metadata mismatch leaves verified shards in place for Resume.
#   * the mirror is not trusted here either: the header and every finished file are pinned.
#   * off switch: PHOSPHENE_H3_STREAM=0, or --no-stream (the Studio passes it when Settings
#     asks for the full engine, which keeps the master).
STREAM_DIRNAME = ".h3-stream"
#: The master's first 8 + 56,216 bytes (its safetensors header), pinned at _DIT_REV.
STREAM_HEADER = (56224, "74b6722593608d9183abb0699b2a6af6baa83a66876b3376e980c4c371f05f9d")
#: The compact pack quantize_stream.py builds from the pinned master (engine 26010372,
#: MLX 0.32.4): name, bytes, sha256. Taken from the 29 Nov 2026 receipt of a validated pack;
#: the streamed build reproduced model-00005 byte for byte from Hugging Face the same day.
#: b14a1538 adds audio_enabled and adaln_precomputed to config.json (1001 x 64 table).
STREAM_PACK = (
    ("model-00001.safetensors", 5332615218, "4a51ee19e726fdbabe5b9403ca18f1dd4a5defd55cc08c714738b10c0302c3b9"),
    ("model-00002.safetensors", 5249783487, "9b9f909963d834f87267061737325e00b2facea0c091497b92c4ee6c8dcab0f8"),
    ("model-00003.safetensors", 5290727018, "fb27554ebb28138ab7d3ee33f420b52b2915f40881741b812356fbdf484dcc9e"),
    ("model-00004.safetensors", 5337390301, "9eb9034ae28d3154ea35312ffc4eeaaf0a8f0bad8fddc8ca9e825bf0e47b5faf"),
    ("model-00005.safetensors", 493466222, "d70072110343e77944529023b2e92ab6df3159535ceec2a82933966c021f9ccd"),
    ("model.safetensors.index.json", 63995, "353a0ec1e1473b474c9f819afbd459c6bda69adcf123faa86df33fdf9812e546"),
    ("config.json", 607, "7e3c83e066d76199ca38dfb82e3ecc5875e24f528b6da2fab5a8cf5fe4db75a7"),
    ("quant_config.json", 161, "7e90148522b10b429bf2733f31d16c556fed69ba156bed8e0a0c52d36f782e3b"),
)
#: Written into the pack when the streamed build finished and every file matched.
STREAM_RECEIPT = ".streamed_build.json"
#: One source piece (at most 512 MiB) and its quantized piece, on disk at the same time.
STREAM_TEMP_BYTES = 2 * 512 * 1024 ** 2
#: Tests only: a smaller shard rule for a synthetic master (None = the real 5 GiB).
STREAM_MAX_SHARD = None
STREAM_CHUNK_BYTES = None


def stream_pack_bytes() -> int:
    return sum(r[1] for r in STREAM_PACK)


def _stream_source_spec():
    src = set(COMPONENTS["h3_video_source"])
    return next(s for s in FILES if _rel(s) in src)


def _stream_source_bytes() -> int:
    return _stream_source_spec()[4]


def _stream_off_by_env() -> bool:
    return os.environ.get("PHOSPHENE_H3_STREAM", "").strip().lower() in ("0", "off", "no", "false")


def _stream_state(lay: Path) -> dict:
    try:
        st = json.loads((lay / STREAM_DIRNAME / "state.json").read_text(encoding="utf-8"))
        return st if isinstance(st, dict) else {}
    except (OSError, ValueError):
        return {}


def _stream_save(lay: Path, st: dict) -> None:
    d = lay / STREAM_DIRNAME
    d.mkdir(parents=True, exist_ok=True)
    tmp = d / "state.json.tmp"
    tmp.write_text(json.dumps(st, indent=1), encoding="utf-8")
    os.replace(tmp, d / "state.json")


def stream_pack_complete(pack: Path) -> bool:
    """The streamed build finished: its receipt is there and every pack file has its size
    (each was checked against its SHA-256 before it got its name)."""
    if not (pack / STREAM_RECEIPT).is_file():
        return False
    return all(_size(pack / n) == b for n, b, _ in STREAM_PACK)


def stream_done_bytes(lay: Path) -> int:
    """Source bytes already turned into the pack (or sitting in the current .part): the
    progress, from a small state file and one stat, so /status can poll it."""
    if stream_pack_complete(lay / _Q8_DIR):
        return _stream_source_bytes()
    st = _stream_state(lay)
    done = int(st.get("src_done") or 0)
    cur = st.get("current")
    if cur:
        p = lay / STREAM_DIRNAME / (cur + ".part")
        done += max(0, _size(p) - int(st.get("current_header") or 0))
    return min(done, _stream_source_bytes())


def stream_reserve_bytes(lay: Path) -> int:
    """Free space the rest of a streamed build needs: the pack files not yet on disk
    (quantized pieces already count), one piece in flight, and the margin."""
    pack = lay / _Q8_DIR
    have = sum(_size(pack / n) for n, b, _ in STREAM_PACK if _size(pack / n) == b)
    work = lay / STREAM_DIRNAME
    try:
        have += sum(_size(q) for q in work.glob("q-*.safetensors") if not q.name.endswith(".tmp.safetensors"))
    except OSError:
        pass
    return max(0, stream_pack_bytes() - have) + STREAM_TEMP_BYTES + MARGIN_BYTES


def stream_planned(root: Path, components=None, stream=None) -> bool:
    """Does the default install of this folder go the streamed way? `stream`: True = the
    caller will run it (the engine is set up first), False = never, None = only if one is
    already under way here. Never for a picked component set, never once the master (or a
    part of it) is on disk (that download continues as before), never after the build was
    turned off for this folder, never when a validated compact engine is already here."""
    if stream is False or _stream_off_by_env():
        return False
    if components is not None and parse_components(components) != DEFAULT_COMPONENTS:
        return False
    lay = layout(root)
    pack = lay / _Q8_DIR
    if stream_pack_complete(pack) and not (lay / _DIT_REL).is_file():
        return True
    src = lay / _DIT_REL
    if src.is_file() or _size(src.with_name(src.name + ".part")) > 0:
        return False
    if q8_validated(pack):
        return False
    st = _stream_state(lay)
    if st.get("disabled"):
        return False
    return bool(stream) or bool(st.get("started"))


def _stream_builder():
    """scripts/pinokio/h3_stream_build.py as a module (pure Python at import; MLX is only
    imported by its subcommands, which run in the engine's venv)."""
    import importlib.util
    path = Path(__file__).resolve().with_name("h3_stream_build.py")
    spec = importlib.util.spec_from_file_location("h3_stream_build", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod, path


def engine_python(engine: Path | None) -> Path | None:
    if engine is None:
        return None
    py = Path(engine) / ".venv" / "bin" / "python"
    return py if py.is_file() and (Path(engine) / "minimax_h3_mlx").is_dir() else None


def _sha256(path: Path) -> str:
    return _digest(path, "sha256", 0)


class StreamUnverifiable(Exception):
    """Incompatible plan or unverifiable shard. Build from the full source."""


def _curl_range(url: str, start: int, end: int, part: Path) -> int:
    """Append bytes [start, end] of `url` to `part`. A server that ignores the range (200
    with the whole 41 GB) is cut off by --max-filesize before a byte is written."""
    on_hf = not _SOURCE["mirror"]
    connect = "15" if on_hf else "30"
    # --retry 0 (5.0.97 review H1): curl writes the range to stdout, appended to the part,
    # and on an internal retry it asks for the same range from its start again and appends
    # it after the partial bytes (duplicate bytes, exit 0). _fetch_ranges resumes at the
    # byte on its own loop instead, and checks every call's length.
    cmd = ["/usr/bin/curl", "-q", "-sS", "-L", "--fail", "--retry", "0", "--connect-timeout", connect, "--speed-limit", "10240", "--speed-time", "120",
           "--max-redirs", "5", "--max-filesize", str(end - start + 1), "-A", "Phosphene-H3-app-fetch",
           "-r", f"{start}-{end}", url]
    if url.startswith("https://"):
        cmd[2:2] = ["--proto-redir", "=https"]
    if not Path(cmd[0]).exists():
        cmd[0] = "curl"
    with open(part, "ab") as out:
        proc = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=out, stderr=subprocess.PIPE,
                                text=True, errors="replace", pass_fds=_LOCK_FD)
        err = proc.stderr.read()
        rc = proc.wait()
    if rc != 0 and err.strip():
        print("  " + err.strip().splitlines()[-1][:200], flush=True)
    return rc


def _truncate(part: Path, length: int) -> None:
    with open(part, "r+b") as f:
        f.truncate(length)


def _fetch_ranges(part: Path, head_len: int, runs, size: int, label: str, tries: int = 6) -> str | None:
    """Bring `part` (head_len bytes of header already written) up to head_len + size bytes
    by appending the byte runs (master start, master end, offset in the data), resuming at
    the byte. Returns None when complete, else the reason. `tries` counts attempts that
    made no progress; an attempt that brought bytes in goes on at once and costs nothing."""
    specs = _candidate_specs(_stream_source_spec())
    src_idx = 0
    attempt = 0
    while attempt < tries:
        have = _size(part) - head_len
        if have > size:
            # Never a permanent error (5.0.97 review H1): the piece starts again from its header.
            print(f"  {label} came out longer than it should; downloading that piece again", flush=True)
            _truncate(part, head_len)
            have = 0
        if have == size:
            return None
        before = have
        rc = 0
        cur_spec = specs[src_idx]
        for a, b, off in runs:
            n = b - a
            if have >= off + n:
                continue
            start = have
            rc = _curl_range(_url(cur_spec), a + (have - off), b - 1, part)
            have = _size(part) - head_len
            if have > off + n:
                # More bytes than this run asked for: never keep them (a corrupt piece would
                # pass the size check). Back to where the call started.
                _truncate(part, head_len + start)
                have = start
                rc = rc or 1
            if rc != 0 or have < off + n:
                break
        if have == size:
            return None
        if rc == 63:                                  # --max-filesize: the range was ignored
            return (f"the server sent the whole file instead of the piece of {label} that was "
                    "asked for, so nothing was kept. Press Resume to try again later")
        if rc == 22 and src_idx + 1 < len(specs):
            src_idx += 1
            print(f"  primary source refused {label} (HTTP error); trying backup mirror {specs[src_idx][0]}", flush=True)
            continue
        m = _hf_source()
        never_reached = m is not None and (rc in m.CURL_CONNECT_FAILURES
                                           or (rc == m.CURL_TIMEOUT and have == before))
        if never_reached and not _SOURCE["mirror"] and _use_mirror(log=False):
            m.mark_unreachable()
            m.announce()
            continue
        if have > before:
            continue                                  # progress was made: go on right away
        attempt += 1
        if attempt < tries:
            time.sleep(min(60, 5 * attempt))
    where = " from the China mirror" if _SOURCE["mirror"] else ""
    return (f"the download of {label}{where} kept failing. Check the internet connection, "
            "then press Resume: what is downloaded is kept")


def _run_engine(py: Path, engine: Path, builder: Path, *args) -> int:
    proc = subprocess.Popen([str(py), "-u", str(builder), *args], cwd=str(engine),
                            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                            text=True, errors="replace", pass_fds=_LOCK_FD)
    tail = []
    for line in proc.stdout:
        line = line.rstrip()
        if line:
            tail = (tail + [line])[-5:]
            if not line.startswith("Traceback"):
                print(line, flush=True)
    rc = proc.wait()
    if rc != 0:
        for line in tail:
            print("  " + line[:200], flush=True)
    return rc


def stream_build(root: Path, engine: Path, files=None) -> str | None:
    """Build the compact pack from the master, piece by piece. None when the pack is in
    place and every file matched its pin; else the reason (what is done is kept). Raises
    StreamUnverifiable for an incompatible plan or unverifiable shard."""
    lay = layout(root)
    pack, work = lay / _Q8_DIR, lay / STREAM_DIRNAME
    if stream_pack_complete(pack):
        return None
    py = engine_python(engine)
    if py is None:
        return ("the Hailuo H3 engine is not set up yet, so the compact engine cannot be "
                "built while downloading. Press Resume")
    sb, builder = _stream_builder()
    work.mkdir(parents=True, exist_ok=True)
    pack.mkdir(parents=True, exist_ok=True)
    # A killed piece or shard save leaves *.tmp.safetensors (a shard's is up to 5.3 GB):
    # nothing counts or finishes them, so they go before the disk check (5.0.97 review L1).
    for leftover in work.glob("*.tmp.safetensors"):
        leftover.unlink(missing_ok=True)
    st = _stream_state(lay)
    st.setdefault("started", time.strftime("%Y-%m-%d %H:%M:%S"))
    st.setdefault("src_done", 0)
    st.setdefault("shards_ok", [])
    st.setdefault("failures", {})
    _stream_save(lay, st)
    spec = _stream_source_spec()
    pins = {n: (b, h) for n, b, h in STREAM_PACK}

    # 1. the master's header (which tensor sits where), pinned
    hdr = work / "header.bin"
    hb, hsha = STREAM_HEADER
    if _size(hdr) != hb or _sha256(hdr) != hsha:
        hdr.unlink(missing_ok=True)
        part = work / "header.bin.part"
        part.unlink(missing_ok=True)
        part.touch()
        err = _fetch_ranges(part, 0, [(0, hb, 0)], hb, "the model's table of contents")
        if err:
            return err
        if _sha256(part) != hsha:
            part.unlink(missing_ok=True)
            return "the model's table of contents did not match its checksum. Press Resume"
        os.replace(part, hdr)

    # 2. the plan, from the header alone (the engine's own quant recipe)
    planf = work / "plan.json"
    if not planf.is_file():
        args = ["plan", "--header", str(hdr), "--out", str(planf)]
        if STREAM_CHUNK_BYTES:
            args += ["--chunk-bytes", str(STREAM_CHUNK_BYTES)]
        if STREAM_MAX_SHARD:
            args += ["--max-shard", str(STREAM_MAX_SHARD)]
        if _run_engine(py, engine, builder, *args) != 0:
            return "the compact engine plan could not be made (the lines above say why). Press Resume"
    plan_ = json.loads(planf.read_text(encoding="utf-8"))
    names = [s["name"] for s in plan_["shards"]]
    if names != [n for n, _, _ in STREAM_PACK if n.startswith("model-0")] or plan_["src_bytes"] > spec[4]:
        planf.unlink(missing_ok=True)
        raise StreamUnverifiable("the plan does not name the pinned pack files")

    # 3. shard by shard, piece by piece
    for si, sh in enumerate(plan_["shards"]):
        name = sh["name"]
        final = pack / name
        want_b, want_h = pins[name]
        if name in st["shards_ok"] and _size(final) == want_b:
            continue
        for attempt in (1, 2):
            if _size(final) == want_b and _sha256(final) == want_h:
                break                                         # e.g. the state file was lost
            final.unlink(missing_ok=True)
            for ci, ch in enumerate(sh["chunks"]):
                q = work / f"q-{si:02d}-{ci:03d}.safetensors"
                if q.is_file():
                    continue
                free = free_bytes(lay)
                left = stream_reserve_bytes(lay) - MARGIN_BYTES
                if files:
                    left += remaining_bytes(root, files)
                if free < left + MARGIN_BYTES:
                    return (f"the disk filled up: the compact engine still needs {_gb(left)} and "
                            f"{_gb(free)} is free. Free some space, then press Resume")
                piece = f"src-{si:02d}-{ci:03d}.safetensors"
                head = sb.piece_header(ch)
                part = work / (piece + ".part")
                if _size(part) < len(head):
                    part.write_bytes(head)
                else:
                    with open(part, "rb") as f:
                        if f.read(len(head)) != head:
                            part.write_bytes(head)
                st.update(current=piece, current_header=len(head))
                _stream_save(lay, st)
                err = _fetch_ranges(part, len(head), sb.piece_runs(ch), ch["src_bytes"],
                                    f"{spec[2]} (piece {ci + 1} of part {si + 1})")
                if err:
                    return err
                src = work / piece
                os.replace(part, src)
                rc = _run_engine(py, engine, builder, "chunk", "--plan", str(planf), "--src", str(src),
                                 "--out", str(q), "--shard", str(si), "--chunk", str(ci))
                src.unlink(missing_ok=True)
                if rc != 0:
                    st.update(current=None, current_header=0)
                    _stream_save(lay, st)
                    return ("a piece of the compact engine could not be built (the lines above say "
                            "why; often memory or disk). Press Resume")
                st["src_done"] = int(st["src_done"]) + ch["src_bytes"]
                st.update(current=None, current_header=0)
                _stream_save(lay, st)
                _progress(root, files, streamed=True)
            tmp = work / name
            # The shard step holds a whole ~5.3 GB shard in memory: hold new renders and wait
            # for the one running, as the compact build always did (5.0.97 review M2).
            with _render_hold("writing a part of the Hailuo H3 compact engine"):
                rc = _run_engine(py, engine, builder, "shard", "--plan", str(planf), "--work", str(work),
                                 "--out", str(tmp), "--shard", str(si))
            if rc != 0:
                tmp.unlink(missing_ok=True)
                return "a part of the compact engine could not be written (the lines above say why). Press Resume"
            if _size(tmp) == want_b and _sha256(tmp) == want_h:
                os.replace(tmp, final)
                break
            tmp.unlink(missing_ok=True)
            for q in work.glob(f"q-{si:02d}-*.safetensors"):
                q.unlink(missing_ok=True)
            st["src_done"] = max(0, int(st["src_done"]) - sh["src_bytes"])
            st["failures"][name] = int(st["failures"].get(name, 0)) + 1
            _stream_save(lay, st)
            print(f"  {name} did not match the pinned compact engine; building it again from a fresh download",
                  flush=True)
            if attempt == 2 or st["failures"][name] >= 2:
                raise StreamUnverifiable(f"{name} did not match the pinned compact engine twice")
        else:
            raise StreamUnverifiable(f"{name} could not be verified")
        if name not in st["shards_ok"]:
            st["shards_ok"].append(name)
        _stream_save(lay, st)
        print(f"  {name}: checked, identical to the compact engine every Mac builds", flush=True)

    # 4. the index and the two small config files, then the receipt
    if _run_engine(py, engine, builder, "finish", "--plan", str(planf), "--out", str(work)) != 0:
        return "the compact engine's index could not be written. Press Resume"
    for n in ("model.safetensors.index.json", "config.json", "quant_config.json"):
        t = work / (n + ".tmp")
        b, h = pins[n]
        if _size(t) != b or _sha256(t) != h:
            t.unlink(missing_ok=True)
            # A changed config schema cannot be fixed by downloading the master again.
            # Keep the plan and verified shards so Resume can rerun finish alone.
            return (f"{n} did not match the pinned compact engine. All verified shards "
                    "were saved. Check for updates, then press Resume")
    for n in ("model.safetensors.index.json", "config.json", "quant_config.json"):
        os.replace(work / (n + ".tmp"), pack / n)
    receipt = {"schema": 1, "built_at": time.strftime("%Y-%m-%d %H:%M:%S"), "how": "streamed",
               "source": {"path": _rel(spec), "bytes": spec[4], "sha256_pinned": spec[6],
                          "header_sha256": hsha},
               "pack": {n: {"bytes": b, "sha256": h} for n, b, h in STREAM_PACK}}
    (pack / (STREAM_RECEIPT + ".tmp")).write_text(json.dumps(receipt, indent=1), encoding="utf-8")
    os.replace(pack / (STREAM_RECEIPT + ".tmp"), pack / STREAM_RECEIPT)
    shutil.rmtree(work, ignore_errors=True)
    return None


def _state_dir() -> Path:
    """The Studio's state folder (mlx_ltx_panel.STATE_DIR: LTX_STATE_DIR, else <repo>/state)."""
    env = os.environ.get("LTX_STATE_DIR")
    return Path(env) if env else Path(__file__).resolve().parents[2] / "state"


def _panel_rendering(state: Path) -> bool:
    """The same test as h3_build_q8.sh panel_rendering: a job is current in the panel's
    persisted queue and a panel process is alive. Fail-open: anything unreadable = idle."""
    q = state / "panel_queue.json"
    if not q.is_file():
        return False
    try:
        if subprocess.run(["pgrep", "-f", "mlx_ltx_panel.py"], stdout=subprocess.DEVNULL,
                          stderr=subprocess.DEVNULL).returncode != 0:
            return False
        return bool(json.loads(q.read_text(encoding="utf-8")).get("current"))
    except (OSError, ValueError, AttributeError):
        return False


class _render_hold:
    """STATE_DIR/h3_build.lock for the block (the panel starts no new job while it is live,
    _queue_hold), then wait up to 60 min for the job already running. Never fatal: after
    60 min the step goes ahead, as a streamed piece is small next to the old ~20 GB load."""

    def __init__(self, what: str):
        self.what, self.lock = what, _state_dir() / "h3_build.lock"

    def __enter__(self):
        try:
            self.lock.parent.mkdir(parents=True, exist_ok=True)
            self.lock.write_text(json.dumps({"pid": os.getpid(), "ts": int(time.time()), "what": self.what}),
                                 encoding="utf-8")
        except OSError:
            print("  could not ask Phosphene to hold new renders for this step", flush=True)
        waited = 0
        while _panel_rendering(self.lock.parent) and waited < 120:
            if waited == 0:
                print("  A render is running: waiting for it to finish before this step "
                      "(it needs about 5 GB of memory for a moment).", flush=True)
            waited += 1
            time.sleep(30)
        return self

    def __exit__(self, *exc):
        try:
            self.lock.unlink(missing_ok=True)
        except OSError:
            pass
        return False


def _stream_disable(root: Path, why: str) -> None:
    lay = layout(root)
    work = lay / STREAM_DIRNAME
    st = _stream_state(lay)
    for p in list(work.glob("q-*.safetensors")) + list(work.glob("src-*")):
        p.unlink(missing_ok=True)
    pack = lay / _Q8_DIR
    for n, _, _ in STREAM_PACK:
        (pack / n).unlink(missing_ok=True)
    st.update(disabled=why, src_done=0, current=None, shards_ok=[])
    _stream_save(lay, st)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--root", required=True, type=Path, help="the H3 models folder (LTX_H3_MODELS)")
    ap.add_argument("--components", default=None,
                    help="comma-separated install_components.json ids; default: "
                         + ",".join(DEFAULT_COMPONENTS))
    ap.add_argument("--reserve-gb", type=float, default=None,
                    help="free space to leave after the download (default: room for the "
                         "compact build when the video source is selected, else a margin)")
    ap.add_argument("--engine", type=Path, default=None,
                    help="the H3 engine checkout (with its .venv): build the compact engine "
                         "while downloading, so the full-precision source never sits on disk")
    ap.add_argument("--no-stream", action="store_true",
                    help="download the full-precision source as a file (the full engine choice)")
    ap.add_argument("--option", default=None, choices=sorted(OPTIONS),
                    help="a download option of install_components.json (small = Smallest: "
                         + ",".join(OPTIONS["small"]) + "; q4 = Compact: " + ",".join(OPTIONS["q4"]) + ")")
    ap.add_argument("--gemma-dir", type=Path, default=None,
                    help="the folder LTX-2.5 reads its text encoder from (default: "
                         "LTX_MODELS_DIR or mlx_models / gemma4-12b-ltx25-q4)")
    ap.add_argument("--plan", action="store_true", help="print what is left and the disk need as JSON")
    a = ap.parse_args(argv)
    root = a.root.expanduser()
    if a.option:
        a.components = ",".join(OPTIONS[a.option])
    try:
        comps = parse_components(a.components)
    except ValueError as e:
        print(f"FATAL error: {e}.", flush=True)
        return 1
    sel = None if a.components is None else comps
    if wants_small(comps) or GEMMA_KEY in comps:
        return _main_small(root, comps, a)
    engine = a.engine.expanduser() if a.engine else None
    # --engine with a usable engine: stream when this folder can; otherwise only continue a
    # streamed build already under way (stream_planned's None).
    stream = False if a.no_stream else (True if engine_python(engine) else None)
    if stream is False and sel is None:
        # The full engine was chosen after a streamed build started (5.0.97 review M1): its
        # finished pack files and pieces would never be removed or counted, so they go now.
        lay0 = layout(root)
        st0 = _stream_state(lay0)
        if st0.get("started") and not st0.get("disabled") and not stream_pack_complete(lay0 / _Q8_DIR):
            print("The full engine was chosen: removing the unfinished compact engine pieces first.", flush=True)
            _stream_disable(root, "the full engine was chosen")
    streamed = stream_planned(root, sel, stream)
    files = selected_files(root, sel, streamed=streamed)
    explicit = None if a.reserve_gb is None else int(a.reserve_gb * 1e9)
    reserve = explicit if explicit is not None else (MARGIN_BYTES if streamed else default_reserve(files))
    if a.plan:
        print(json.dumps(plan(root, explicit, sel, stream)))
        return 0
    p = plan(root, explicit, sel, stream)
    what = "Hailuo H3 weights" if comps == DEFAULT_COMPONENTS else \
        "Hailuo H3 files (" + ", ".join(comps) + ")"
    if p["complete"]:
        print(f"{what}: all in place.")
        _progress(root, files, streamed)
        return 0
    if not p["enough_space"]:
        print(f"FATAL error: Hailuo H3 needs {_gb(p['need_bytes'])} free for the rest of the download"
              + (" and the compact engine" if streamed or reserve >= RESERVE_BYTES else "")
              + f"; this disk has {_gb(p['free_bytes'])}. Free some space, then press Resume.",
              flush=True)
        return 3
    if streamed and engine_python(engine) is None:
        print("FATAL error: the compact Hailuo H3 engine is being built while downloading, and "
              "that needs the Hailuo H3 engine set up first. Press Resume in Phosphene.", flush=True)
        return 1
    if not _take_lock(layout(root)):
        print("FATAL error: another Hailuo H3 download is still running on this Mac. "
              "Wait a minute, then press Resume.", flush=True)
        return 1
    choose_source()
    print(f"{what}: {_gb(p['remaining_bytes'])} to download of {_gb(p['total_bytes'])}"
          f" (into {layout(root)})", flush=True)
    if p["source_retired"]:
        print("The full-precision source was removed after the compact engine was built; "
              "it is not downloaded again.", flush=True)
    if streamed:
        print(f"The compact engine is built while downloading: the {_gb(_stream_source_bytes())} "
              "full-precision source never sits on disk.", flush=True)
    _progress(root, files, streamed)
    for spec in sorted(files, key=lambda s: s[4]):          # small files first: quick to finish
        if finished(root, spec):
            continue
        rem = remaining_bytes(root, files)
        free = free_bytes(root)
        room = (stream_reserve_bytes(layout(root)) if streamed and not stream_pack_complete(
            layout(root) / _Q8_DIR) else reserve)
        if free < rem + room:
            print(f"FATAL error: the disk filled up: {_gb(rem)} still to download and {_gb(free)} free. "
                  "Free some space, then press Resume.", flush=True)
            return 3
        err = fetch_one(root, spec)
        _progress(root, files, streamed)
        if err:
            print(f"FATAL error: {err}.", flush=True)
            return 1
    if streamed:
        try:
            err = stream_build(root, engine, files)
        except StreamUnverifiable as e:
            # Only plan and shard failures require the full source. Metadata errors use err below.
            print(f"The compact engine built while downloading could not be verified ({e}); "
                  "downloading the full-precision source instead, as before.", flush=True)
            _stream_disable(root, str(e))
            return _fetch_source_file(root)
        if err:
            print(f"FATAL error: {err}.", flush=True)
            return 3 if err.startswith("the disk filled up") else 1
        print("Compact Hailuo H3 engine: built while downloading, every file checked.", flush=True)
    print(f"{what}: all in place and checked.", flush=True)
    return 0


def _main_small(root: Path, comps: tuple, a) -> int:
    """The small pack (and/or the shared Gemma): rows from the config, no build step after."""
    gd = (a.gemma_dir.expanduser() if a.gemma_dir else default_gemma_dir()) if GEMMA_KEY in comps else None
    explicit = None if a.reserve_gb is None else int(a.reserve_gb * 1e9)
    p = plan(root, explicit, comps, False, gemma_dir=gd)
    if a.plan:
        print(json.dumps(p))
        return 0
    files = selected_files(root, comps)
    if wants_small(comps) and not small_hosted():
        print("FATAL error: the Hailuo H3 small pack is not available for download yet.", flush=True)
        return 1
    if wants_small(comps) and not small_rows():
        print("FATAL error: the Hailuo H3 small pack list could not be read; reinstall Phosphene.", flush=True)
        return 1
    what = "Hailuo H3 Compact pack" if "h3_compact_text" in comps else "Hailuo H3 small pack"
    reserve = explicit if explicit is not None else MARGIN_BYTES
    if not p["enough_space"]:
        g = p.get("gemma") or {}
        if g and not g.get("same_volume") and g.get("free_bytes", 0) < g.get("left_bytes", 0) + MARGIN_BYTES:
            print(f"FATAL error: the LTX-2.5 text encoder needs {_gb(g['left_bytes'] + MARGIN_BYTES)} free on "
                  f"its drive; it has {_gb(g['free_bytes'])}. Free some space, then press Resume.", flush=True)
        else:
            print(f"FATAL error: the {what} needs {_gb(p['need_bytes'])} free for the rest of the download; "
                  f"this disk has {_gb(p['free_bytes'])}. Free some space, then press Resume.", flush=True)
        return 3
    if not _take_lock(layout(root)):
        print("FATAL error: another Hailuo H3 download is still running on this Mac. "
              "Wait a minute, then press Resume.", flush=True)
        return 1
    if wants_small(comps) and not _small_override() and (small_base_url() or "").startswith(HF + "/"):
        choose_source()
    if wants_small(comps) and not small_q6_verified(root):
        small_marker(root).unlink(missing_ok=True)          # a pack changed or damaged: not ready
    if p["complete"] and (not wants_small(comps) or update_small_marker(root)):
        print(f"{what}: all in place.")
        _progress(root, files, gemma_dir=gd)
        return 0
    print(f"{what}: {_gb(p['remaining_bytes'])} to download of {_gb(p['total_bytes'])}"
          f" (into {layout(root)})", flush=True)
    if gd is not None:
        g = p.get("gemma") or {}
        print("The LTX-2.5 text encoder is already on this Mac: it is shared, not downloaded again."
              if g.get("complete") else
              f"The LTX-2.5 text encoder is downloaded once into {gd} and shared with LTX-2.5.", flush=True)
    _progress(root, files, gemma_dir=gd)
    for spec in sorted(files, key=lambda s: s[4]):          # small files first: quick to finish
        if finished(root, spec) and (not _is_small(spec) or small_verified(root, spec) is True):
            continue
        rem = remaining_bytes(root, files)
        free = free_bytes(root)
        if free < rem + reserve:
            print(f"FATAL error: the disk filled up: {_gb(rem)} still to download and {_gb(free)} free. "
                  "Free some space, then press Resume.", flush=True)
            return 3
        err = fetch_one(root, spec)
        _progress(root, files, gemma_dir=gd)
        if err:
            print(f"FATAL error: {err}.", flush=True)
            return 1
    if "h3_small_q6" in comps:
        if not update_small_marker(root):
            print("FATAL error: the ready-made Hailuo H3 video model did not check out. Press Resume.", flush=True)
            return 1
        print("Ready-made Hailuo H3 video model (Q6): every file matched its checksum.", flush=True)
    if gd is not None and gemma_missing(gd):
        err = fetch_gemma(gd)
        _progress(root, files, gemma_dir=gd)
        if err:
            print(f"FATAL error: {err}.", flush=True)
            return 1
    print(f"{what}: all in place and checked.", flush=True)
    return 0


def _fetch_source_file(root: Path) -> int:
    """The fallback after an unverifiable streamed build: today's path, the source as a file
    (h3_build_q8.sh then builds the compact engine from it)."""
    spec = _stream_source_spec()
    if not finished(root, spec):
        rem = remaining_bytes(root, (spec,))
        free = free_bytes(root)
        if free < rem + RESERVE_BYTES:
            print(f"FATAL error: Hailuo H3 needs {_gb(rem + RESERVE_BYTES)} free for the full-precision "
                  f"source and the compact engine; this disk has {_gb(free)}. Free some space, then "
                  "press Resume.", flush=True)
            return 3
        err = fetch_one(root, spec)
        _progress(root, selected_files(root))
        if err:
            print(f"FATAL error: {err}.", flush=True)
            return 1
    print("Hailuo H3 weights: all in place and checked.", flush=True)
    return 0

if __name__ == "__main__":
    sys.exit(main())
