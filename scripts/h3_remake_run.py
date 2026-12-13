#!/usr/bin/env python3
"""Process-local Remake overlay; the installed engine is never modified."""
from pathlib import Path
import hashlib
import importlib.abc
import importlib.util
import runpy
import sys

ENGINE_PIN = "26010372"
PIN_HASHES = {'minimax_h3_mlx/dit.py': 'fd722dd81f6b4f17e2b8bfa546098d4ee7ff7598dd1e4d533ebb0d491199291e', 'minimax_h3_mlx/lora.py': '65d47c8a2af3989d13f2a0dc50fdc611b13c6b4d7ca435ea6f218c7239a7d0b6', 'minimax_h3_mlx/memory_plan.py': '40bb4605f19b355ff09d53f28d24abcad3be443934fa8eda3eb0ec30e75c8f55', 'minimax_h3_mlx/packing.py': 'd54abdb6267d68865b14861af3042889a11415e7d3dfa8739cb2ec0e162b6585', 'minimax_h3_mlx/text_encoder.py': 'c16aec8cddf2994c53740c5ff193019ea781da9a0c8e33e47093f2fa8b1d115b', 'minimax_h3_mlx/video_vae.py': '2ab74fa93e470b7c4af7c56399179806b36896a8a8a16157f5fa86650d0d8bae', 'scripts/generate_staged.py': '920f5f47b0b3d523de349b74a89cba643048eff4290ee1425a3badad578a85d2'}
UPDATE_MESSAGE = "Remake needs an engine update. Update Phosphene and try again."

def check_pin(engine):
    try:
        return not (Path(engine) / 'minimax_h3_mlx/sol_attn.py').exists() and all(hashlib.sha256((Path(engine) / name).read_bytes()).hexdigest() == digest
                   for name, digest in PIN_HASHES.items())
    except OSError:
        return False

class Overlay(importlib.abc.MetaPathFinder):
    def __init__(self, directory): self.directory = directory
    def find_spec(self, fullname, path=None, target=None):
        if fullname.startswith("minimax_h3_mlx."):
            file = self.directory / (fullname.rsplit(".", 1)[1] + ".py")
            if file.is_file():
                return importlib.util.spec_from_file_location(fullname, file)
        return None

def main():
    if len(sys.argv) < 2 or not check_pin(sys.argv[1]):
        print(UPDATE_MESSAGE)
        return 4
    engine = str(Path(sys.argv[1]).resolve())
    overlay = Path(__file__).resolve().parent / "h3_remake_overlay"
    sys.path.insert(0, str(overlay.parents[1]))  # Studio RAM policy
    sys.path.insert(0, engine)
    sys.meta_path.insert(0, Overlay(overlay))
    sys.argv = [str(overlay / "generate_staged.py")] + sys.argv[2:]
    runpy.run_path(sys.argv[0], run_name="__main__")
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
