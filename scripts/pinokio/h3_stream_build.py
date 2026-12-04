#!/usr/bin/env python3
"""Engine side of the streamed compact Hailuo H3 build: the same Q8 pack, never the 41 GB master.

WHY THIS EXISTS (29 Nov 2026). A 16-59 GB Mac needs only the compact engine (h3-dit-q8,
21.7 GB), but until now it got there by downloading the whole 41.4 GB full-precision
master, building the pack from it (h3_build_q8.sh -> quantize_stream.py) and then being
offered "Free 41 GB". So the first install needed about 100 GB free. We may not host the
compact copy ourselves (the MiniMax H3 licence only allows it inside its territory),
so the cut that is ours to make is on the Mac: fetch the master piece by piece (HTTP byte
ranges), turn each piece into its part of the pack, and throw the piece away.

The split of work:
  * scripts/pinokio/h3_app_fetch.py (the Studio's Python, no MLX) owns the network, the
    resume state, the free-space rule and EVERY checksum: the master's header and each
    finished pack file are checked against pins taken from the pack every Mac renders today.
  * this file (run by the H3 engine's own venv, cwd = the engine checkout, exactly like
    h3_build_q8.sh) owns the arithmetic, and it is quantize_stream.py's arithmetic, line for
    line: the same sorted key order, the same QuantConfig recipe, mx.quantize on the CPU stream
    (bit-deterministic), the same bf16 casts, the same 5 GiB shard rule, the same insertion
    order into each shard, the same index/config/quant_config text. That is why the result is
    byte-identical to today's local build (tests/test_h3_stream_build.py proves it on a small
    synthetic master; the 29 Nov report proves it on a real shard).

Subcommands (all print plain lines; exit 0 = done, 1 = failed, 2 = bad input):
  plan   --header H --out plan.json [--chunk-bytes N]
         Read the master's header (the first 8 + n bytes of the file) and write the whole
         plan: which source tensors make which shard, grouped into download pieces of at most
         N source bytes (a tensor bigger than N is a piece of its own).
  chunk  --plan P --src piece.safetensors --out q.safetensors --shard S --chunk C
         Quantize one downloaded piece. Writes `q` atomically (tmp, then rename).
  shard  --plan P --work W --out FILE --shard S
         Load every quantized piece of shard S, in plan order, then write the shard with
         mx.save_safetensors in quantize_stream's insertion order. The pieces are removed
         once their data is in memory (so the disk never holds a shard twice).
  finish --plan P --out DIR
         Write model.safetensors.index.json, config.json and quant_config.json as
         quantize_stream.py writes them, each to `<name>.tmp` (the fetcher checks and renames).
"""
from __future__ import annotations

import argparse
import dataclasses
import json
import os
import struct
import sys
from pathlib import Path

GROUP, BITS = 64, 8
MAX_SHARD = 5 * 1024 ** 3                 # quantize_stream.py MAX_SHARD
DTYPE_BYTES = {"BF16": 2, "F16": 2, "F32": 4, "U32": 4}
CHUNK_BYTES = 512 * 1024 ** 2              # default source bytes per download piece
SOURCE_NAME = "MiniMax-H3-FL2VA-pruned_bf16.safetensors"   # quant_config.json "source"
PLAN_SCHEMA = 1


def parse_header(blob: bytes) -> tuple[int, dict]:
    """(header length n, tensors) from the first 8 + n bytes of a safetensors file."""
    if len(blob) < 8:
        raise ValueError("header too short")
    n = struct.unpack("<Q", blob[:8])[0]
    if len(blob) < 8 + n:
        raise ValueError("header truncated")
    hdr = json.loads(blob[8:8 + n])
    hdr.pop("__metadata__", None)
    return n, hdr


def _numel(shape) -> int:
    out = 1
    for s in shape:
        out *= int(s)
    return out


def make_plan(blob: bytes, quant_config, chunk_bytes: int = CHUNK_BYTES, max_shard: int = MAX_SHARD) -> dict:
    """The whole build, decided from the header alone (no weights needed).

    `quant_config` is the engine's QuantConfig (its bits_for() names the modules the loader
    replays as quantized). Mirrors quantize_stream.py: keys in sorted order; a 2-D `.weight`
    of a named module whose in-features divide by GROUP becomes weight/scales/biases, every
    other tensor is copied through; a shard closes before the tensor that would take it past
    MAX_SHARD. Output byte counts are exact: what mx.quantize returns (uint32 packing, so
    out*in*bits/8 bytes) plus bf16 scales and biases (out*in/GROUP*2 bytes each)."""
    n, hdr = parse_header(blob)
    data_start = 8 + n
    grid, rank = hdr["adaln_t_table"]["shape"]
    items = []
    for k, meta in sorted(hdr.items()):
        shape = [int(s) for s in meta["shape"]]
        a, b = (int(x) for x in meta["data_offsets"])
        if b - a != _numel(shape) * DTYPE_BYTES[meta["dtype"]]:
            raise ValueError(f"{k}: size does not match its shape")
        base = k[: -len(".weight")] if k.endswith(".weight") else None
        bits = quant_config.bits_for(base) if base else None
        if bits and len(shape) == 2 and shape[1] % GROUP == 0:
            o, i = shape
            outs = [[base + ".weight", o * i * BITS // 8],
                    [base + ".scales", o * (i // GROUP) * 2],
                    [base + ".biases", o * (i // GROUP) * 2]]
            kind = "q"
        else:
            outs = [[k, b - a]]
            kind = "copy"
        items.append({"key": k, "kind": kind, "dtype": meta["dtype"], "shape": shape,
                      "src": [data_start + a, data_start + b], "outs": outs})
    # quantize_stream.py's flush rule, tensor by tensor.
    shards: list[list[dict]] = [[]]
    sb = 0
    for it in items:
        nb = sum(x for _, x in it["outs"])
        if sb + nb > max_shard and shards[-1]:
            shards.append([])
            sb = 0
        shards[-1].append(it)
        sb += nb
    out_shards = []
    for si, sh in enumerate(shards, 1):
        chunks, cur, cb = [], [], 0
        for it in sh:
            sz = it["src"][1] - it["src"][0]
            if cur and cb + sz > chunk_bytes:
                chunks.append(cur)
                cur, cb = [], 0
            cur.append(it)
            cb += sz
        if cur:
            chunks.append(cur)
        out_shards.append({
            "name": f"model-{si:05d}.safetensors",
            "out_keys": [ok for it in sh for ok, _ in it["outs"]],
            "out_bytes": sum(x for it in sh for _, x in it["outs"]),
            "src_bytes": sum(it["src"][1] - it["src"][0] for it in sh),
            "chunks": [{"tensors": c, "src_bytes": sum(t["src"][1] - t["src"][0] for t in c)}
                       for c in chunks],
        })
    return {"schema": PLAN_SCHEMA, "bits": BITS, "group_size": GROUP, "max_shard": max_shard,
            "chunk_bytes": chunk_bytes, "header_bytes": data_start,
            "data_bytes": max(it["src"][1] for it in items) - data_start,
            "src_bytes": sum(it["src"][1] - it["src"][0] for it in items),
            "adaln_t_table": [int(grid), int(rank)], "shards": out_shards}


def piece_header(chunk: dict) -> bytes:
    """The safetensors header of one download piece: its tensors, back to back, in plan
    order. The fetcher writes these bytes first and then the source ranges after them, so
    the piece is a valid safetensors file mx.load reads like the master itself. Padded with
    spaces to a multiple of 8 (the safetensors spec allows it; the data stays aligned)."""
    hdr, off = {}, 0
    for t in chunk["tensors"]:
        sz = t["src"][1] - t["src"][0]
        hdr[t["key"]] = {"dtype": t["dtype"], "shape": t["shape"], "data_offsets": [off, off + sz]}
        off += sz
    js = json.dumps(hdr, separators=(",", ":")).encode()
    js += b" " * ((8 - len(js) % 8) % 8)
    return struct.pack("<Q", len(js)) + js


def piece_runs(chunk: dict) -> list[tuple[int, int, int]]:
    """(master start, master end, offset in the piece's data) per contiguous byte run, so a
    piece whose tensors sit side by side in the master is ONE range request."""
    runs: list[list[int]] = []
    off = 0
    for t in chunk["tensors"]:
        a, b = t["src"]
        if runs and runs[-1][1] == a:
            runs[-1][1] = b
        else:
            runs.append([a, b, off])
        off += b - a
    return [tuple(r) for r in runs]


def _load_plan(p: Path) -> dict:
    plan = json.loads(p.read_text(encoding="utf-8"))
    if plan.get("schema") != PLAN_SCHEMA:
        raise SystemExit(f"plan schema {plan.get('schema')} is not {PLAN_SCHEMA}")
    return plan


def _engine():
    sys.path.insert(0, os.getcwd())          # the engine checkout (h3_build_q8.sh's cwd rule)
    import mlx.core as mx
    from minimax_h3_mlx.quantize import QuantConfig
    return mx, QuantConfig


def _qc(QuantConfig):
    return QuantConfig(bits=BITS, group_size=GROUP, quantize_adaln=True, adaln_bits=BITS)


def cmd_plan(a) -> int:
    _, QuantConfig = _engine()
    plan = make_plan(Path(a.header).read_bytes(), _qc(QuantConfig), a.chunk_bytes, a.max_shard)
    tmp = Path(str(a.out) + ".tmp")
    tmp.write_text(json.dumps(plan), encoding="utf-8")
    os.replace(tmp, a.out)
    n_chunks = sum(len(s["chunks"]) for s in plan["shards"])
    print(f"plan: {len(plan['shards'])} shards, {n_chunks} pieces, "
          f"{plan['src_bytes'] / 1e9:.1f} GB of source", flush=True)
    return 0


def _save(mx, path: Path, arrays: dict) -> None:
    """mx.save_safetensors to a temporary name, then rename: a file under its final name
    is always whole."""
    tmp = path.with_name(path.name[: -len(".safetensors")] + ".tmp.safetensors")
    mx.save_safetensors(str(tmp), arrays)
    with open(tmp, "rb") as f:
        os.fsync(f.fileno())
    os.replace(tmp, path)


#: The pinned pack's data order per shard (h3_stream_order.json, beside this file).
ORDER_FILE = Path(__file__).resolve().with_name("h3_stream_order.json")


def _pinned_order(name: str, keys: list):
    """The pinned shard's data order for exactly these tensors, else None.

    WHY (3 Dec 2026). mx.save_safetensors wrote a shard's data in its hash map's order up
    to mlx 0.32.4 and in insertion order from 0.32.5: same tensors, same header names, a
    different file, so every shard failed its pin twice and the streamed build turned
    itself off (the Mac then downloads the whole 41 GB master). The order of the pinned
    files is fixed here, so the bytes no longer depend on the MLX version. A shard whose
    tensors are not the pinned ones (a synthetic test master) keeps mx.save_safetensors."""
    try:
        table = json.loads(ORDER_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    perm = table.get(name)
    if not isinstance(perm, list) or len(perm) != len(keys):
        return None
    sys.path.insert(0, str(ORDER_FILE.parent))
    import safetensors_fixed
    try:
        return safetensors_fixed.ordered_keys(keys, perm)
    except ValueError:
        return None


def _save_fixed(path: Path, arrays: dict, order: list) -> None:
    """safetensors_fixed.write to a temporary name, then rename (as _save)."""
    import safetensors_fixed
    tmp = path.with_name(path.name[: -len(".safetensors")] + ".tmp.safetensors")
    safetensors_fixed.write(tmp, arrays, order)
    os.replace(tmp, path)


def cmd_chunk(a) -> int:
    mx, _ = _engine()
    plan = _load_plan(Path(a.plan))
    chunk = plan["shards"][a.shard]["chunks"][a.chunk]
    src = mx.load(str(a.src))
    out: dict = {}
    with mx.stream(mx.cpu):                  # quantize_stream.py: CPU quant, deterministic
        for t in chunk["tensors"]:
            k = t["key"]
            if t["kind"] == "q":
                w, sc, bi = mx.quantize(src[k], group_size=GROUP, bits=BITS)
                base = k[: -len(".weight")]
                add = {base + ".weight": w,
                       base + ".scales": sc.astype(mx.bfloat16),
                       base + ".biases": bi.astype(mx.bfloat16)}
            else:
                add = {k: src[k]}
            mx.eval(list(add.values()))
            out.update(add)
    _save(mx, Path(a.out), out)
    return 0


def cmd_shard(a) -> int:
    mx, _ = _engine()
    plan = _load_plan(Path(a.plan))
    sh = plan["shards"][a.shard]
    work = Path(a.work)
    pieces = [work / f"q-{a.shard:02d}-{c:03d}.safetensors" for c in range(len(sh["chunks"]))]
    missing = [p.name for p in pieces if not p.is_file()]
    if missing:
        print(f"FATAL error: missing pieces for {sh['name']}: {', '.join(missing[:3])}", flush=True)
        return 1
    loaded: dict = {}
    for p in pieces:
        loaded.update(mx.load(str(p)))
    # quantize_stream.py inserts each tensor's outputs in plan order; the same order here.
    shard = {k: loaded[k] for k in sh["out_keys"]}
    if len(shard) != len(loaded):
        print(f"FATAL error: {sh['name']}: pieces hold tensors the plan does not name", flush=True)
        return 1
    mx.eval(list(shard.values()))
    # The data is in memory now: drop the pieces first, so the disk never holds the
    # shard twice (a quit right here only costs this shard's download again).
    for p in pieces:
        p.unlink(missing_ok=True)
    order = _pinned_order(sh["name"], list(shard))
    if order is None:
        _save(mx, Path(a.out), shard)
    else:
        _save_fixed(Path(a.out), shard, order)
    print(f"  wrote {sh['name']} ({sh['out_bytes'] / 1e9:.2f} GB, {len(shard)} tensors)", flush=True)
    return 0


def finish_texts(plan: dict, config_asdict: dict) -> dict:
    """The three small files, as quantize_stream.py writes them (byte for byte)."""
    weight_map = {}
    for sh in plan["shards"]:
        for k in sh["out_keys"]:
            weight_map[k] = sh["name"]
    return {
        "model.safetensors.index.json": json.dumps(
            {"metadata": {"total_shards": len(plan["shards"])}, "weight_map": weight_map}, indent=1),
        "config.json": json.dumps(config_asdict, indent=1),
        "quant_config.json": json.dumps(
            {"bits": BITS, "group_size": GROUP, "quantize_adaln": True,
             "adaln_bits": BITS, "writer": "quantize_stream", "source": SOURCE_NAME}, indent=1),
    }


def cmd_finish(a) -> int:
    sys.path.insert(0, os.getcwd())
    from minimax_h3_mlx.config import DiTConfig
    plan = _load_plan(Path(a.plan))
    grid, rank = plan["adaln_t_table"]
    cfg = DiTConfig(time_embed_dim=rank, adaln_curve_grid=grid)
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    for name, text in finish_texts(plan, dataclasses.asdict(cfg)).items():
        (out / (name + ".tmp")).write_text(text)
    return 0


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("plan")
    p.add_argument("--header", required=True, type=Path)
    p.add_argument("--out", required=True, type=Path)
    p.add_argument("--chunk-bytes", type=int, default=CHUNK_BYTES)
    p.add_argument("--max-shard", type=int, default=MAX_SHARD, help=argparse.SUPPRESS)  # tests only
    p = sub.add_parser("chunk")
    p.add_argument("--plan", required=True, type=Path)
    p.add_argument("--src", required=True, type=Path)
    p.add_argument("--out", required=True, type=Path)
    p.add_argument("--shard", required=True, type=int)
    p.add_argument("--chunk", required=True, type=int)
    p = sub.add_parser("shard")
    p.add_argument("--plan", required=True, type=Path)
    p.add_argument("--work", required=True, type=Path)
    p.add_argument("--out", required=True, type=Path)
    p.add_argument("--shard", required=True, type=int)
    p = sub.add_parser("finish")
    p.add_argument("--plan", required=True, type=Path)
    p.add_argument("--out", required=True, type=Path)
    a = ap.parse_args(argv)
    return {"plan": cmd_plan, "chunk": cmd_chunk, "shard": cmd_shard, "finish": cmd_finish}[a.cmd](a)


if __name__ == "__main__":
    sys.exit(main())
