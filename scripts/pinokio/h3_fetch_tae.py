#!/usr/bin/env python3
"""Fetch the H3 draft decoder (madebyollin's TAE for H3) to a target path.

The Hugging Face repo this came from (madebyollin/taeh3) was deleted in
September 2026 and every H3 install/update died at this step with
"Repository Not Found" (Pinokio report by @macstephen, who also found the
file in the author's GitHub repo). The same bytes live at a PINNED commit
of github.com/madebyollin/taehv (MIT); by default we fetch there first, verify
the sha256 against the copy that shipped for months, and only then place
it. Explicit mirror selections try the mirrored copy before GitHub.

Usage: h3_fetch_tae.py <target-path>
Exit 0 = the file is in place and verified. Non-zero = nothing placed.
"""
import contextlib
import hashlib
import os
import re
import sys
from pathlib import Path
import urllib.parse
import urllib.request

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from scripts import hf_source


def _plain(text) -> str:
    """An exception's text with Pinokio's two stop words defused.

    The draft decoder is OPTIONAL (drafts fall back to the full decoder).
    Pinokio 8.2 ends an install when a step's output matches /error:/i or
    /errno /i, and a dropped connection reads "<urlopen error [Errno 8] ...>".
    """
    return re.sub(r"(?i)errno ", "errno-", re.sub(r"(?i)error:", "problem -", str(text)))


EXPECTED_SHA256 = "4fd022bfcab08772fe0536b17ea1a3bbb5625be11e397868d1c5d891863d4c13"
EXPECTED_BYTES = 22709752
SOURCES = [
    ("github.com/madebyollin/taehv @ 62f7591 (MIT)",
     "https://github.com/madebyollin/taehv/raw/62f7591f59dfbb4c3c02b7a621d180a9eeaba26c/safetensors/taeh3.safetensors"),
    ("huggingface.co/madebyollin/taeh3 (original, may be gone)",
     hf_source.HF + "/madebyollin/taeh3/resolve/main/taeh3.safetensors"),
]


def _sources():
    sources = [(label, hf_source.resolve(url) if url.startswith(hf_source.HF + "/") else url)
               for label, url in SOURCES]
    if hf_source.mode() in ("modelscope", "mirror"):
        sources.sort(key=lambda item: not hf_source.is_mirror_url(item[1]))
    return [(urllib.parse.urlsplit(url).hostname if hf_source.is_mirror_url(url) else label, url)
            for label, url in sources]


def main() -> int:
    if len(sys.argv) != 2:
        print("usage: h3_fetch_tae.py <target-path>", file=sys.stderr)
        return 2
    target = sys.argv[1]
    if os.path.isfile(target):
        with open(target, "rb") as f:
            if os.fstat(f.fileno()).st_size == EXPECTED_BYTES and hashlib.sha256(f.read()).hexdigest() == EXPECTED_SHA256:
                print("TAE draft decoder already in place (verified)")
                return 0
        print("existing TAE file does not match the known hash - refetching")
    os.makedirs(os.path.dirname(target) or ".", exist_ok=True)
    for label, url in _sources():
        print(f"fetching TAE draft decoder from {label} ...")
        try:
            part = Path(target + ".part")
            if part.is_symlink():
                raise ValueError("Invalid decoder partial file")
            hf_source.download_part(url, part, EXPECTED_BYTES, hf_source.open_public,
                                    contextlib.nullcontext, None, lambda _: None)
            if hf_source.file_digest(part) != EXPECTED_SHA256:
                part.unlink()
                raise ValueError("decoder checksum mismatch")
            part.replace(target)
        except Exception as exc:
            print(f"  failed: {_plain(exc)}")
            continue
        print("TAE draft decoder ready (verified sha256)")
        return 0
    # "WARN:", not "ERROR:": Pinokio 8.2 stops an install on /error:/i in a
    # step's output, and a missing PREVIEW decoder is not worth the install -
    # it used to end Install Hailuo H3 here, before the compact Q8 build.
    print("WARN: could not fetch a verified TAE draft decoder from any source; "
          "drafts will fall back to the full decoder. Re-run 'Install Hailuo H3' "
          "later.", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
