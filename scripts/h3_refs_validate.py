"""Run the pinned References converter with shard-at-a-time final validation."""
from __future__ import annotations

import hashlib
import json
import runpy
import struct
import sys
from pathlib import Path


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def validate_shards(folder, written, mx):
    index = json.loads((folder / "model.safetensors.index.json").read_text())
    weight_map = index["weight_map"]
    if (not written or index["metadata"]["total_shards"] != len(written)
            or set(weight_map.values()) != written.keys()):
        raise ValueError("Incomplete References shard index")
    for name, (expected_hash, tensors) in written.items():
        path = folder / name
        with path.open("rb") as fh:
            length, = struct.unpack("<Q", fh.read(8))
            if not 0 < length <= 100_000_000:
                raise ValueError(f"Invalid header length in {name}")
            header = json.loads(fh.read(length))
        header.pop("__metadata__", None)
        if set(header) != tensors.keys() or set(header) != {k for k, v in weight_map.items() if v == name}:
            raise ValueError(f"Incorrect tensor list in {name}")
        offset = 0
        for key in sorted(header, key=lambda k: header[k]["data_offsets"]):
            entry = header[key]
            shape, dtype, nbytes = tensors[key]
            if (entry["shape"] != shape or entry["dtype"] != dtype
                    or entry["data_offsets"] != [offset, offset + nbytes]):
                raise ValueError(f"Invalid tensor layout for {name}/{key}")
            offset += nbytes
        if path.stat().st_size != 8 + length + offset or digest(path) != expected_hash:
            raise ValueError(f"Size or SHA-256 mismatch in {name}")
        arrays = mx.load(str(path))
        mx.eval(list(arrays.values()))
        del arrays
        mx.clear_cache()


def main():
    converter = Path(sys.argv.pop(1)).resolve()
    sys.path.insert(0, str(converter.parents[1]))
    import mlx.core as mx
    import minimax_h3_mlx.load as loader

    written = {}
    save = mx.save_safetensors

    dtypes = {"bfloat16": "BF16", "float32": "F32", "uint32": "U32",
              "float16": "F16", "int32": "I32", "int64": "I64"}

    def record_shard(filename, tensors):
        save(filename, tensors)
        path = Path(filename)
        sizes = {key: (list(value.shape), dtypes[str(value.dtype).rsplit(".", 1)[-1]], value.nbytes)
                 for key, value in tensors.items()}
        written[path.name] = digest(path), sizes

    # Keep the pinned writer and its dequantization probe. Defer the last check
    # until main() returns, releasing the source mmap and the probe shard first.
    folder = None

    def defer_validation(path, *, verbose):
        nonlocal folder
        folder = Path(path)

    original_loader = loader.load_dit
    try:
        mx.save_safetensors = record_shard
        loader.load_dit = defer_validation
        runpy.run_path(str(converter), run_name="__main__")
    finally:
        mx.save_safetensors = save
        loader.load_dit = original_loader
    if folder is None:
        raise ValueError("Converter did not reach final validation")
    mx.clear_cache()
    validate_shards(folder, written, mx)


if __name__ == "__main__":
    main()
