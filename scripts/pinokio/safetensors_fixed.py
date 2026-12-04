"""Write a .safetensors file whose BYTES do not depend on the MLX version.

WHY (3 Dec 2026, H3 venv mlx 0.32.4 -> 0.32.5). Two files a Mac builds for itself are
checked against a pinned SHA-256 of the file every Mac has today:
  * the streamed compact Hailuo H3 pack (scripts/pinokio/h3_stream_build.py shard step,
    pins in h3_app_fetch.STREAM_PACK), and
  * the Remake companion adapter (scripts/h3_remake_layout.py, pin in the Pro spec).
mx.save_safetensors in mlx <= 0.32.4 wrote the tensors' data in its hash map's order; 0.32.5
writes them in insertion order. The numbers are identical, the header names the same
tensors, but the data sits in a different order, so the file's SHA-256 changes and both
checks fail ("did not match the pinned compact engine twice" / "Remake could not finish
setup"). This writer puts the data in an explicit order (the one the pinned files use) and
writes the header the way MLX does (sorted keys, no spaces, no padding, "__metadata__" null
or a dict of strings), so the file is byte-identical under any MLX - the same fix
scripts/fetch_h3_turbo.py made for the Turbo adapter (its DATA_ORDER).

Only numpy and the standard library are used here; the arrays may be mx.arrays (read
through a same-width unsigned view, so bfloat16 needs no numpy support) or numpy arrays.
"""
from __future__ import annotations

import json
import os
import struct
from pathlib import Path

#: MLX dtype name -> (safetensors dtype, item bytes)
_DTYPES = {
    "bfloat16": ("BF16", 2), "float16": ("F16", 2), "float32": ("F32", 4),
    "uint32": ("U32", 4), "int32": ("I32", 4), "uint8": ("U8", 1), "int8": ("I8", 1),
    "uint16": ("U16", 2), "int16": ("I16", 2), "int64": ("I64", 8), "uint64": ("U64", 8),
    "bool": ("BOOL", 1),
}
_UINT_OF = {1: "uint8", 2: "uint16", 4: "uint32", 8: "uint64"}


def _dtype_name(arr) -> str:
    d = str(arr.dtype)
    return d.split(".")[-1]                 # "mlx.core.bfloat16" -> "bfloat16"; numpy "float32"


def _raw(arr) -> bytes:
    """The array's little-endian bytes in C order."""
    import numpy as np
    name = _dtype_name(arr)
    if hasattr(arr, "view") and type(arr).__module__.startswith("mlx"):
        import mlx.core as mx
        width = _DTYPES[name][1]
        if name != "bool":
            arr = arr.view(getattr(mx, _UINT_OF[width]))
        return np.ascontiguousarray(np.array(arr)).tobytes()
    return np.ascontiguousarray(arr).tobytes()


def header_bytes(arrays: dict, order: list, metadata: dict | None = None) -> bytes:
    """The 8-byte length plus the JSON header MLX writes for `arrays` laid out in `order`."""
    info, offset = {}, 0
    for k in order:
        a = arrays[k]
        st, width = _DTYPES[_dtype_name(a)]
        n = width
        for s in a.shape:
            n *= int(s)
        info[k] = {"data_offsets": [offset, offset + n], "dtype": st, "shape": [int(s) for s in a.shape]}
        offset += n
    head = {"__metadata__": dict(metadata) if metadata else None, **info}
    text = json.dumps(head, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    return struct.pack("<Q", len(text)) + text


def ordered_keys(keys, order_index) -> list:
    """`order_index` is a permutation of range(len(keys)) over sorted(keys): the data order."""
    s = sorted(keys)
    if sorted(order_index) != list(range(len(s))):
        raise ValueError("data order is not a permutation of the tensors")
    return [s[i] for i in order_index]


def write(path, arrays: dict, order: list, metadata: dict | None = None) -> None:
    """Write `arrays` to `path` with the data in `order` (every key exactly once). Writes the
    exact path given (no ".safetensors" appended) and fsyncs before returning."""
    if sorted(order) != sorted(arrays):
        raise ValueError("data order must name every tensor exactly once")
    path = Path(path)
    with open(path, "wb") as f:
        f.write(header_bytes(arrays, order, metadata))
        for k in order:
            f.write(_raw(arrays[k]))        # one tensor's bytes in memory at a time
        f.flush()
        os.fsync(f.fileno())
