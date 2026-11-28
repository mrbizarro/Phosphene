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
_DIT_REPO, _DIT_REV = "DeepBeepMeep/MiniMax-H3", "3d3c6fb64d610dcd2d0ea5dd69a9360e69d5f24f"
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
    if ((root / _DIT_REL).is_file() or q8_validated(root / _Q8_DIR)) and not (root / "models").is_dir():
        return root
    return root / "models"


def _source_retired(root: Path) -> bool:
    """The 41 GB full-precision source is only needed to BUILD the compact engine (and
    for the explicit full-precision choice). Once a validated compact engine is on disk
    and the source is gone (the user freed the space), a Resume / Repair must not fetch
    it again: the compact engine renders the same bytes it always rendered."""
    lay = layout(root)
    return not (lay / _DIT_REL).is_file() and q8_validated(lay / _Q8_DIR)


def target(root: Path, spec) -> Path:
    return layout(root) / spec[3] / spec[2]


def _rel(spec) -> str:
    return f"{spec[3]}/{spec[2]}"


def parse_components(value) -> tuple:
    """'h3_text,h3_video_vae' (or a list) -> the ids in a fixed order. Unknown ids raise
    ValueError, so a typo can never quietly download (or skip) the wrong 41 GB."""
    if value is None:
        return DEFAULT_COMPONENTS
    ids = [v.strip() for v in (value.split(",") if isinstance(value, str) else value) if str(v).strip()]
    bad = [v for v in ids if v not in COMPONENTS]
    if bad or not ids:
        raise ValueError("unknown component(s): " + (", ".join(bad) or "none given")
                         + "; known: " + ", ".join(DEFAULT_COMPONENTS))
    return tuple(c for c in DEFAULT_COMPONENTS if c in ids)


def selected_files(root: Path, components=None) -> tuple:
    """The FILES rows this run fetches: the named components (default: all four).
    The ONE place the selection is built: plan, progress, the disk check and the
    download loop all read it, so they can never count different files.
    The default selection is FILES itself (today's full install, row for row)."""
    comps = parse_components(components)
    if comps == DEFAULT_COMPONENTS:
        # A source removed after a validated compact build is not part of the default
        # selection any more; asking for it by name (--components h3_video_source)
        # still fetches it - that is the explicit Full (bf16) download.
        if components is None and _source_retired(root):
            src = set(COMPONENTS["h3_video_source"])
            return tuple(s for s in FILES if _rel(s) not in src)
        return FILES
    rels = {r for c in comps for r in COMPONENTS[c]}
    return tuple(s for s in FILES if _rel(s) in rels)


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
    return _size(target(root, spec)) == spec[4]


def bytes_on_disk(root: Path, files=None) -> int:
    """Finished files plus the part files: the progress, without parsing anything."""
    done = 0
    for spec in (FILES if files is None else files):
        t = target(root, spec)
        done += spec[4] if _size(t) == spec[4] else min(_size(t.with_name(t.name + ".part")), spec[4])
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


def plan(root: Path, reserve: int | None = None, components=None) -> dict:
    """What is left of the selection and the disk it needs. `reserve` None = the default
    for the selection (default_reserve); the default selection is today's full set, so
    plan(root) is unchanged for every existing caller."""
    files = selected_files(root, components)
    total = total_bytes(files)
    rem = remaining_bytes(root, files)
    if reserve is None:
        reserve = default_reserve(files)
    free = free_bytes(root)
    need = rem + reserve if rem else 0
    return {"total_bytes": total, "done_bytes": total - rem, "remaining_bytes": rem,
            "free_bytes": free, "need_bytes": need, "enough_space": free >= need,
            "complete": rem == 0 and all(finished(root, s) for s in files),
            "components": list(parse_components(components)),
            "source_retired": components is None and _source_retired(root)}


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
    return f"{base or _SOURCE['base']}/{spec[0]}/resolve/{spec[1]}/{spec[2]}"


def _progress(root: Path, files=None) -> None:
    print(f"@@progress {bytes_on_disk(root, files)} {total_bytes(files)}", flush=True)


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
    if _size(t) == size:
        return None
    t.parent.mkdir(parents=True, exist_ok=True)
    part = t.with_name(t.name + ".part")
    if t.exists():                      # a wrong-size file under the final name: start it over
        os.replace(t, part) if not part.exists() else t.unlink()
        if _size(part) > size:
            part.unlink()
    big = size > 100 * 10 ** 6
    for attempt in range(1, tries + 1):
        have = _size(part)
        if have > size:                 # more bytes than the file has: not ours to keep
            part.unlink()
            have = 0
        if have < size:
            if big:
                print(f"Downloading {spec[2]} ({_gb(size)})" + (f", resuming at {_gb(have)}" if have else ""), flush=True)
            rc = _curl(_url(spec), part)
            if rc != 0 and _size(part) < size:
                m = _hf_source()
                never_reached = m is not None and (rc in m.CURL_CONNECT_FAILURES
                                                   or (rc == m.CURL_TIMEOUT and _size(part) == have))
                if never_reached and not _SOURCE["mirror"] and _use_mirror(log=False):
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
        return None
    return f"{spec[2]} could not be downloaded intact. Press Resume to try again"


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--root", required=True, type=Path, help="the H3 models folder (LTX_H3_MODELS)")
    ap.add_argument("--components", default=None,
                    help="comma-separated install_components.json ids; default: "
                         + ",".join(DEFAULT_COMPONENTS))
    ap.add_argument("--reserve-gb", type=float, default=None,
                    help="free space to leave after the download (default: room for the "
                         "compact build when the video source is selected, else a margin)")
    ap.add_argument("--plan", action="store_true", help="print what is left and the disk need as JSON")
    a = ap.parse_args(argv)
    root = a.root.expanduser()
    try:
        comps = parse_components(a.components)
    except ValueError as e:
        print(f"FATAL error: {e}.", flush=True)
        return 1
    sel = None if a.components is None else comps
    files = selected_files(root, sel)
    total = total_bytes(files)
    reserve = default_reserve(files) if a.reserve_gb is None else int(a.reserve_gb * 1e9)
    if a.plan:
        print(json.dumps(plan(root, reserve, sel)))
        return 0
    p = plan(root, reserve, sel)
    what = "Hailuo H3 weights" if comps == DEFAULT_COMPONENTS else \
        "Hailuo H3 files (" + ", ".join(comps) + ")"
    if p["complete"]:
        print(f"{what}: all in place.")
        _progress(root, files)
        return 0
    if not p["enough_space"]:
        print(f"FATAL error: Hailuo H3 needs {_gb(p['need_bytes'])} free for the rest of the download"
              + (" and the compact engine" if reserve >= RESERVE_BYTES else "")
              + f"; this disk has {_gb(p['free_bytes'])}. Free some space, then press Resume.",
              flush=True)
        return 3
    if not _take_lock(layout(root)):
        print("FATAL error: another Hailuo H3 download is still running on this Mac. "
              "Wait a minute, then press Resume.", flush=True)
        return 1
    choose_source()
    print(f"{what}: {_gb(p['remaining_bytes'])} to download of {_gb(total)}"
          f" (into {layout(root)})", flush=True)
    if p["source_retired"]:
        print("The full-precision source was removed after the compact engine was built; "
              "it is not downloaded again.", flush=True)
    _progress(root, files)
    for spec in sorted(files, key=lambda s: s[4]):          # small files first: quick to finish
        if finished(root, spec):
            continue
        rem = remaining_bytes(root, files)
        free = free_bytes(root)
        if free < rem + reserve:
            print(f"FATAL error: the disk filled up: {_gb(rem)} still to download and {_gb(free)} free. "
                  "Free some space, then press Resume.", flush=True)
            return 3
        err = fetch_one(root, spec)
        _progress(root, files)
        if err:
            print(f"FATAL error: {err}.", flush=True)
            return 1
    print(f"{what}: all in place and checked.", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
