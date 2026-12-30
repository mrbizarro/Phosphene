#!/usr/bin/env python3
"""Run the installed MiniMax-H3-Image runner for a DRAFT picture with smaller copies of its reference pictures.

    <h3 python> scripts/h3_image_draft_run.py <engine scripts/generate_h3_image.py> <picture edge> <reader edge> <runner args...>

A picture made with references pays for each reference twice: its picture copy and its copy inside the
text. The engine takes both at 1024 px on the short edge. Measured 18 Dec 2026 on an M4 Max 64 GB, a
1376x768 draft with three references (a place and two portraits), same request and seed:

    picture copy / reader copy     seconds      by eye
    1024 / 1024  (the engine's)    274          the people and the object hold
     768 /  768                    172          hold
     768 /  512                    138          hold
     512 /  768                    150          hold
     512 /  512                    109          hold here; faces drifted at this size on 12 Dec

768 / 512 is what the Studio asks for on a draft (two references 124 s, one 103 s, none 66 s; the peak stays
the text reader's, 30.8 GB against 32.9). Nothing in the engine checkout changes: the two sizes are set on
the engine's own module for this process only, then its own command-line runner runs as it is. An engine
without those two names runs unchanged.
"""
from __future__ import annotations

import os
import runpy
import sys


def main() -> int:
    if len(sys.argv) < 4:
        raise SystemExit("usage: h3_image_draft_run.py <engine runner script> <picture edge> <reader edge> <runner args...>")
    script = os.path.abspath(sys.argv[1])
    vae_edge, qwen_edge = int(sys.argv[2]), int(sys.argv[3])
    if not (256 <= vae_edge <= 2048 and 256 <= qwen_edge <= 1024):
        raise SystemExit("h3_image_draft_run.py: reference sizes out of range")
    engine = os.path.dirname(os.path.dirname(script))
    here = os.path.dirname(os.path.abspath(__file__))
    # Neither the Studio's root nor its scripts/ folder may shadow the engine's modules.
    sys.path[:] = [p for p in sys.path if os.path.abspath(p or os.curdir) not in (here, os.path.dirname(here))]
    sys.path.insert(0, os.path.join(engine, "scripts"))
    sys.path.insert(0, engine)
    try:
        import minimax_h3_mlx.h3_image as h3
        if hasattr(h3, "VAE_SHORT_EDGE") and hasattr(h3, "QWEN_SHORT_EDGE"):
            h3.VAE_SHORT_EDGE = (vae_edge, vae_edge)
            h3.QWEN_SHORT_EDGE = (qwen_edge, qwen_edge)
            print(f"draft references: picture copy {vae_edge} px, reader copy {qwen_edge} px", flush=True)
        else:
            print("draft references: this engine has no reference sizes to set; running as it is", flush=True)
    except Exception as exc:                                     # noqa: BLE001 - the picture matters more than the speed-up
        print(f"draft references: left at the engine's own sizes ({type(exc).__name__})", flush=True)
    sys.argv = [script] + sys.argv[4:]
    runpy.run_path(script, run_name="__main__")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
