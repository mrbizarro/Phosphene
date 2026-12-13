"""Child-process shim: MLX buffer cache off on small Macs (see image_cache_policy.py).

image_cache_policy.child_env() puts this folder first on PYTHONPATH of image worker
processes that run scripts we do not own (H3 engine, Pro pack, HiDream lab, mflux).
Python imports this file at startup; it hooks the first `import mlx.core`, then hands
over to any real sitecustomize the environment already had. Never raises.
"""
import importlib.util
import os
import sys


def _chain():
    here = os.path.dirname(os.path.abspath(__file__))
    for entry in sys.path:
        if os.path.abspath(entry or ".") == here:
            continue
        candidate = os.path.join(entry or ".", "sitecustomize.py")
        if os.path.isfile(candidate):
            spec = importlib.util.spec_from_file_location("sitecustomize_next", candidate)
            if spec and spec.loader:
                spec.loader.exec_module(importlib.util.module_from_spec(spec))
            return


try:
    _policy = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "image_cache_policy.py")
    _spec = importlib.util.spec_from_file_location("image_cache_policy_shim", _policy)
    _mod = importlib.util.module_from_spec(_spec)
    _spec.loader.exec_module(_mod)
    if _mod.active():
        _mod.install_when_imported()
except Exception:  # noqa: BLE001
    pass
try:
    _chain()
except Exception:  # noqa: BLE001
    pass
