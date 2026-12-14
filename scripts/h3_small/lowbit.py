"""Read the Compact pack's 4-bit Hailuo H3 text encoder with the PINNED engine.

The pinned engine (minimax_h3_mlx 2601037) quantises every text-encoder module it finds at
8 bits. The Compact pack's encoder keeps the picture part and the word table at 8 bits but
stores the 50 language layers at 4 bits (affine, group 64), so a module's bit width has to be
read from the file: packed uint32 width x 32 / (scale count x 64).

Two engine methods build the quantised modules, one for the whole load and one for the
streamed (low-memory) load. This module holds copies of both that read the bit width per
module instead of assuming 8 (the same change as the lab engine commit 1da12cf, L281). They are
installed only for a run whose encoder file really holds a non-8-bit module, and only while the
engine's own methods are the ones these copies were made from (source fingerprints below): a
moved engine pin that changes them fails loudly here and in tests/test_h3_compact_pack.py
instead of loading weights into the wrong shapes.

Nothing in the engine checkout changes (the Studio keeps the pinned engine; no Pro Faster-H3
rebind).
"""
from __future__ import annotations

import hashlib
import inspect
import json
import struct
from pathlib import Path

#: source_digest(inspect.getsource()) of the two engine methods at the pin 2601037.
PINNED_SOURCES = {
    "MiniMaxH3TextEncoder._load_weights": "760522953699497e",
    "_StreamedWeights.load": "270b2ad3c0a0480d",
}
#: The Pro pack's own engine: same streamed loader, a
#: whole-load method that adds the lazy word table (embed cache). Its method is wrapped, not
#: copied: during the call the module's `nn` answers quantize() with each module's bit width
#: from the file, and every quantised module is checked against the file's bit width afterwards.
PRO_ENGINE_SOURCES = {
    "MiniMaxH3TextEncoder._load_weights": "04084bafe1f75b17",
    "_StreamedWeights.load": "270b2ad3c0a0480d",
}


def _src_digest(fn) -> str:
    return source_digest(inspect.getsource(fn))


def source_digest(src: str) -> str:
    """sha256 (first 16 hex) of a method's source, trailing whitespace ignored."""
    return hashlib.sha256(src.rstrip().encode("utf-8")).hexdigest()[:16]


def header(path: Path) -> dict:
    """safetensors header (dict of key -> {dtype, shape, data_offsets}), no tensor read."""
    size = Path(path).stat().st_size
    with open(path, "rb") as fh:
        n = struct.unpack("<Q", fh.read(8))[0]
        if n <= 0 or n > size - 8:
            raise ValueError(f"{path} is not a safetensors file")
        d = json.loads(fh.read(n))
    d.pop("__metadata__", None)
    return d


def bit_widths(path: Path) -> dict[str, int]:
    """Every quantised module prefix in the file -> its affine group-64 bit width."""
    h = header(Path(path))
    out = {}
    for key, meta in h.items():
        if not key.endswith(".scales"):
            continue
        prefix = key[:-len(".scales")]
        w = h.get(prefix + ".weight")
        if not w:
            continue
        out[prefix] = int(w["shape"][-1] * 32 // (meta["shape"][-1] * 64))
    return out


def needs_lowbit(path: Path) -> bool:
    try:
        return any(b != 8 for b in bit_widths(path).values())
    except (OSError, ValueError, KeyError, struct.error):
        return False


def _packed_bits(index, prefix: str) -> int:
    """Affine g64 bit width from packed uint32 width vs scale count (engine tensor_index)."""
    w = index[prefix + ".weight"].shape[-1]
    sc = index[prefix + ".scales"].shape[-1]
    return int(w * 32 // (sc * 64))


def install(te, check_sources: bool = True) -> bool:
    """Swap the two engine methods for the bit-aware copies. Returns True when installed,
    False when the engine already reads per-module bits (it defines _packed_bits)."""
    if hasattr(te, "_packed_bits") or getattr(te, "_phos_lowbit", False):
        return False
    wrap_whole_load = False
    if check_sources:
        got = {
            "MiniMaxH3TextEncoder._load_weights": _src_digest(te.MiniMaxH3TextEncoder._load_weights),
            "_StreamedWeights.load": _src_digest(te._StreamedWeights.load),
        }
        bad = {k: v for k, v in got.items() if v != PINNED_SOURCES[k]}
        if bad and got == PRO_ENGINE_SOURCES:
            bad, wrap_whole_load = {}, True
        if bad:
            raise RuntimeError(
                "The Hailuo H3 engine's text-encoder loader is not the one the Compact pack's "
                f"4-bit reader was made for ({', '.join(sorted(bad))}); update "
                "scripts/h3_small/lowbit.py for the new engine pin.")
    mx, nn, glob_mod, safe_open = te.mx, te.nn, te.glob, te.safe_open

    def _load_weights(self, model_dir: Path, dtype, verbose: bool) -> None:
        from mlx.utils import tree_flatten, tree_unflatten

        compact = model_dir / "text_encoder.safetensors"
        shards = [str(compact)] if compact.exists() else sorted(glob_mod.glob(str(model_dir / "*.safetensors")))
        if not shards:
            raise FileNotFoundError(f"No safetensors in {model_dir}.")
        quantized: dict[str, dict[str, int]] = {"language": {}, "vision": {}}
        from minimax_h3_mlx.tensor_stream import tensor_index
        index = tensor_index(shards)
        for key in index:
            if not key.endswith(".scales"):
                continue
            target = self._wanted(key)
            if target is not None:
                bucket, path = target
                quantized[bucket][path[: -len(".scales")]] = _packed_bits(index, key[: -len(".scales")])
        for bucket, module in (("language", self.language), ("vision", self.vision)):
            if module is not None and quantized[bucket]:
                targets = quantized[bucket]
                nn.quantize(
                    module, group_size=64, bits=8, mode="affine",
                    class_predicate=lambda path, _module, targets=targets: (
                        {"group_size": 64, "bits": targets[path], "mode": "affine"} if path in targets else False),
                )
        buckets: dict[str, dict] = {"language": {}, "vision": {}}
        expected = {
            "language": {k for k, _ in tree_flatten(self.language.parameters())},
            "vision": set() if self.vision is None else {k for k, _ in tree_flatten(self.vision.parameters())},
        }
        if self.taps is None:
            expected["language"].discard("norm.weight")
        skipped = 0
        for shard in shards:
            for key, tensor in mx.load(shard).items():
                target = self._wanted(key)
                if target is None:
                    skipped += 1
                    continue
                bucket, path = target
                if path not in expected[bucket]:
                    skipped += 1
                    continue
                buckets[bucket][path] = tensor if tensor.dtype == mx.uint32 else tensor.astype(dtype)
            if verbose:
                print(f"  {Path(shard).name}: kept {len(buckets['language']) + len(buckets['vision'])}")
        for bucket, module in (("language", self.language), ("vision", self.vision)):
            if module is None:
                continue
            missing = sorted(expected[bucket] - buckets[bucket].keys())
            if missing:
                raise KeyError(f"{bucket} encoder missing {len(missing)} tensors, e.g. {missing[:4]}.")
            weights = buckets[bucket]
            sanitize = getattr(module, "sanitize", None)
            if sanitize is not None:
                weights = sanitize(weights)
            module.update(tree_unflatten(list(weights.items())))
        mx.eval(self.language.parameters())
        if self.vision is not None:
            mx.eval(self.vision.parameters())
        self.skipped_tensors = skipped

    def load(self, prefix, module, sanitize=None):
        from mlx.utils import tree_flatten, tree_unflatten

        entries = {k[len(prefix) + 1:]: v for k, v in self.index.items() if k.startswith(prefix + ".")}
        targets = {k[:-len(".scales")] for k in entries if k.endswith(".scales")}
        box = nn.Module()
        box.unit = module

        def _pred(path, _m):
            local = path.removeprefix("unit.")
            if path == "unit" and "scales" in entries:
                local = ""
            elif local not in targets:
                return False
            key = (prefix + "." + local) if local else prefix
            return {"group_size": 64, "bits": _packed_bits(self.index, key), "mode": "affine"}

        nn.quantize(box, group_size=64, bits=8, mode="affine", class_predicate=_pred)
        module = box.unit
        expected = {k for k, _ in tree_flatten(module.parameters())}
        missing = expected - entries.keys()
        if missing:
            raise KeyError(f"{prefix} missing {len(missing)} tensors, e.g. {sorted(missing)[:4]}")
        host = self._host(prefix)
        self._read_ahead(prefix)
        self.stats["units"] += 1
        weights = {}
        for key in sorted(expected):
            if host is not None and key in host:
                raw = mx.array(host.pop(key))
                tensor = raw.view(mx.bfloat16) if entries[key].dtype == "BF16" else raw
            else:
                tensor = entries[key].mlx()
            weights[key] = tensor if tensor.dtype == mx.uint32 else tensor.astype(self.dtype)
            mx.eval(weights[key])
        del host
        if sanitize is not None:
            local_prefix = prefix.split(".", 1)[1] + "."
            weights = {k[len(local_prefix):]: v for k, v in sanitize(
                {local_prefix + k: v for k, v in weights.items()}
            ).items()}
        shapes = {k: v.shape for k, v in tree_flatten(module.parameters())}
        for key, value in weights.items():
            if value.shape != shapes[key]:
                raise ValueError(f"{prefix}.{key}: expected {shapes[key]}, got {value.shape}")
        module.update(tree_unflatten(list(weights.items())))
        mx.eval(module.parameters())
        if self.verbose:
            print(f"  stream {prefix}: {sum(v.nbytes for v in weights.values()) / 1024**2:.1f} MiB", flush=True)
        return module

    if wrap_whole_load:
        _load_weights = _wrapped_whole_load(te, te.MiniMaxH3TextEncoder._load_weights)
    te.MiniMaxH3TextEncoder._load_weights = _load_weights
    te._StreamedWeights.load = load
    te._phos_lowbit = True
    return True


class _BitAwareNN:
    """Stands in for the text-encoder module's `nn` during one whole load: quantize() gives each
    module the bit width its packed file rows say; everything else is the real mlx.nn."""

    def __init__(self, real, owner, bits):
        self._real, self._owner, self._bits = real, owner, bits

    def __getattr__(self, name):
        return getattr(self._real, name)

    def quantize(self, module, group_size=64, bits=8, mode="affine", class_predicate=None, **kw):
        bucket = ("language" if module is getattr(self._owner, "language", None)
                  else "vision" if module is getattr(self._owner, "vision", None) else None)
        table = self._bits.get(bucket) or {}

        def pred(path, m):
            hit = class_predicate(path, m) if class_predicate is not None else True
            if hit is True and path in table:
                return {"group_size": group_size, "bits": table[path], "mode": mode}
            return hit

        return self._real.quantize(module, group_size=group_size, bits=bits, mode=mode,
                                   class_predicate=pred, **kw)


def _wrapped_whole_load(te, real_load):
    """The engine's own whole-load method with per-module bit widths (see PRO_ENGINE_SOURCES)."""
    from minimax_h3_mlx.tensor_stream import tensor_index

    def _load_weights(self, model_dir, dtype, verbose):
        model_dir = Path(model_dir)
        compact = model_dir / "text_encoder.safetensors"
        shards = [str(compact)] if compact.exists() else sorted(te.glob.glob(str(model_dir / "*.safetensors")))
        index = tensor_index(shards)
        bits: dict[str, dict[str, int]] = {"language": {}, "vision": {}}
        for key in index:
            target = self._wanted(key)
            if target is None:
                continue
            bucket, path = target
            if key.endswith(".scales"):
                bits[bucket][path[: -len(".scales")]] = _packed_bits(index, key[: -len(".scales")])
        real_nn = te.nn
        te.nn = _BitAwareNN(real_nn, self, bits)
        try:
            real_load(self, model_dir, dtype, verbose)
        finally:
            te.nn = real_nn
        # The loader's update() takes the file's arrays whatever the module was built for, so
        # check what was built: every quantised module at its file's bit width.
        for bucket in ("language", "vision"):
            module = getattr(self, bucket, None)
            if module is None:
                continue
            built = dict(module.named_modules())
            for path, want in bits[bucket].items():
                got = getattr(built.get(path), "bits", None)
                if got is not None and got != want:
                    raise ValueError(f"{bucket}.{path}: file {want}-bit, built {got}-bit")

    return _load_weights
