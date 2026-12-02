#!/usr/bin/env python3
"""Build Viggle Remake's swap/edit adapters for Phosphene's MLX H3 runner, on THIS Mac.

Viggle Remake (Viggle AI, 2026) is a pair of PEFT LoRAs (swap and edit) on MiniMax H3's
FL2VA transformer, run with video-to-video conditioning (source clip + 1-4 painted frames
+ optional pinned keyframes released at sigma < 0.9 + clean source soundtrack).

Phosphene does not host third-party weights or derivatives. The panel fetches the ORIGINAL
files from Viggle's Hugging Face repository at a pinned commit and SHA-256, together with
Viggle's LICENSE, NOTICE and MODIFICATIONS.md, and re-lays each adapter out locally into
the layout our MLX H3 runner applies directly (no runtime permute/swap needed, so streamed
low-memory LoRA loading works out of the box):

  * split diffusers q/k/v adapters become one block-diagonal `attn.qkv_proj` adapter whose
    B rows follow the DiT's per-head order `(heads, 3, head_dim)`;
  * diffusers' `ff.net.0.proj` rows `[value; gate]` swap to the runner's `[gate; value]`;
  * `proj_in` and `proj_out` map to `video_patch_proj` and `final_layer.video_out`, keeping
    their upstream float32 precision;
  * all 600 block tensors stay bfloat16 bit-for-bit (zero re-rounding); alpha == rank,
    so no scale is folded.

The build is deterministic (sorted keys, fixed metadata), so every Mac produces the exact
same bytes; ASSET_SHA256 pins them. Each converted file carries a modification notice in
its metadata, as Section III.2 of the MiniMax H3 Community License Agreement requires.
"""
from __future__ import annotations

import argparse
import fcntl
import hashlib
import json
import os
import re
import struct
import sys
import urllib.request
from pathlib import Path


def _hf_urlopen(req, timeout=60):
    """urllib.request.urlopen for a pinned-checksum Hugging Face download, with the China
    mirror rule (scripts/hf_source.py, 5.0.76): the mirror when huggingface.co cannot be
    reached, never a login sent there. Plain urlopen when the helper is missing."""
    import importlib
    import os as _os
    import sys as _sys
    try:
        hs = importlib.import_module("scripts.hf_source")
    except ImportError:
        d = _os.path.dirname(_os.path.abspath(__file__))
        d = d if _os.path.basename(d) == "scripts" else _os.path.join(d, "scripts")
        if d not in _sys.path:
            _sys.path.append(d)
        try:
            hs = importlib.import_module("hf_source")
        except ImportError:
            return urllib.request.urlopen(req, timeout=timeout)
    return hs.urlopen(req, timeout)


# ---- upstream release (fetched, never re-hosted) ----------------------------
SOURCE_REPO = "Viggle/Viggle-Remake"
SOURCE_REVISION = "7e5be143702dd53b9154482de673b8519ed2d4d6"
BASE_REPO = "MiniMaxAI/MiniMax-H3"
BASE_REVISION = "42ed227ee7df40d41602854ae760620d6eb651fe"

SIDE_FILES = {
    "LICENSE": "59b99642b95ea21630e311198ddbfffbfe05aadba0c2f5d884cbdf4efcc90f44",
    "NOTICE": "056dbf3d048e41160dd7dce83ee0ac19960c4514c23caef4213cea43a307385b",
    "MODIFICATIONS.md": "d3ceebd0e6f8583af59778f2b28486fa392be6b00f2b6184c98cc199adfb8907",
}

HEADS = 56
HEAD_DIM = 128
BLOCKS = 50

# Pinned source files per (mode, rank). Default shipped rank is 128 (Viggle's "near-identical"
# cut, half the download size of r256); r64 is also pinned for low-storage / fit-pass testing.
SOURCES = {('swap', 128): {'source_file': 'lora_lowrank/swap-r128/pytorch_lora_weights.safetensors', 'source_sha256': '0257365eee39ef0b58b267df371323e47f24863d95520c73e7c4438d022606a7', 'source_bytes': 1336059208, 'asset_name': 'viggle_remake_swap_r128_phosphene.safetensors', 'asset_sha256': '2f525a634be496005eb1e68d034c3af3ea4e34b22f53f27ad33af6ed4ea4b2d3', 'asset_bytes': 1886532752, 'rank': 128,
                           # Written into the built file's metadata; part of what asset_sha256 pins (5f94d8a5).
                           'knots': '1000,896.549851,698.273997,500,250,125,0'}}


def source_url(name: str) -> str:
    return f"https://huggingface.co/{SOURCE_REPO}/resolve/{SOURCE_REVISION}/{name}"


def modification_notice(mode: str, rank: int) -> str:
    return (
        f"Modified by Phosphene (Mr Bizarro) in 2026: Viggle Remake {mode} r{rank} adapter "
        "re-laid out for the MLX H3 runner (fused per-head qkv, SwiGLU halves swapped, "
        "proj_in/proj_out mapped to video_patch_proj/final_layer.video_out, dtypes preserved). "
        "Original: Copyright (c) 2026 Viggle AI. Model Derivative of MiniMax H3, distributed "
        "under the MiniMax H3 Community License Agreement."
    )


def build_metadata(mode: str, rank: int, spec: dict) -> dict[str, str]:
    return {
        "converted_from": f"{SOURCE_REPO}@{SOURCE_REVISION}:{spec['source_file']}",
        "source_sha256": spec["source_sha256"],
        "base_model": f"{BASE_REPO}@{BASE_REVISION}",
        "license": "MiniMax H3 Community License Agreement (H3 Model Derivative); Viggle code Apache-2.0",
        "notice": "MiniMax H3 is licensed under the MiniMax H3 Community License Agreement, "
                  "Copyright (c) 2026 MiniMax. All Rights Reserved.",
        "credit": "Powered by Viggle Remake (https://huggingface.co/Viggle/Viggle-Remake)",
        "modification_notice": modification_notice(mode, rank),
        "fc1_layout": "[gate;value]",
        "qkv_layout": "per-head (heads,3,head_dim), the DiT's own order; apply with no permute",
        "lora_alpha": str(rank),
        "source_rank": str(rank),
        "qkv_fused_rank": str(3 * rank),
        "sampler": f"euler; knots {spec['knots']}; video shift 12; audio shift 3; keyframe_until 0.9",
        "phosphene_runner_flags": f"--remake {mode} --lora <this file>:1.0",
    }


_SRC_A = ".lora_A.weight"
_SRC_B = ".lora_B.weight"


def _plain(text) -> str:
    return re.sub(r"(?i)errno ", "errno-", re.sub(r"(?i)error:", "problem -", str(text)))


def file_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


class Source:
    """Random access to BF16 / F32 2-D matrices of a safetensors file."""

    def __init__(self, path: Path):
        import numpy as np
        self.np = np
        with open(path, "rb") as fh:
            (n,) = struct.unpack("<Q", fh.read(8))
            header = json.loads(fh.read(n))
        self.meta = header.pop("__metadata__", {}) or {}
        self.base = 8 + n
        self.tensors = header
        self.mm = np.memmap(path, dtype=np.uint8, mode="r")

    def shape(self, key: str) -> list[int]:
        return list(self.tensors[key]["shape"])

    def dtype(self, key: str) -> str:
        return str(self.tensors[key]["dtype"])

    def read_raw(self, key: str):
        """Return (dtype_str, numpy array): uint16 for BF16, float32 for F32."""
        np = self.np
        t = self.tensors[key]
        dt = t["dtype"]
        if dt not in ("BF16", "F32") or len(t["shape"]) != 2:
            raise ValueError(f"{key}: expected 2-D BF16 or F32 matrix, got {dt} {t['shape']}")
        a, b = t["data_offsets"]
        raw = self.mm[self.base + a : self.base + b]
        if raw.size != b - a:
            raise ValueError(f"{key}: source is truncated")
        if dt == "BF16":
            arr = raw.view("<u2").reshape(t["shape"])
            # BF16 NaN/Inf have exponent all 1s (0x7F80).
            if ((arr & 0x7F80) == 0x7F80).any():
                raise ValueError(f"{key}: inf/NaN in BF16 source")
            return "BF16", np.ascontiguousarray(arr)
        arr = raw.view("<f4").reshape(t["shape"])
        if not np.isfinite(arr).all():
            raise ValueError(f"{key}: inf/NaN in F32 source")
        return "F32", np.ascontiguousarray(arr)


def plan_tensors(src: Source, rank: int, blocks: int = BLOCKS,
                 heads: int = HEADS, head_dim: int = HEAD_DIM) -> dict:
    """{output key: (shape, dtype_str, make_array)}; one block in memory at a time."""
    np = src.np
    plan: dict = {}
    used: set = set()

    def pair(prefix: str) -> tuple[list[int], list[int], str, str]:
        sa, sb = src.shape(prefix + _SRC_A), src.shape(prefix + _SRC_B)
        da, db = src.dtype(prefix + _SRC_A), src.dtype(prefix + _SRC_B)
        if sa[0] != rank or sb[1] != rank:
            raise ValueError(f"{prefix}: expected rank {rank}, got A{sa} B{sb}")
        if da != db:
            raise ValueError(f"{prefix}: A dtype {da} != B dtype {db}")
        used.update((prefix + _SRC_A, prefix + _SRC_B))
        return sa, sb, da, db

    # proj_in -> video_patch_proj, proj_out -> final_layer.video_out
    for sp, dp in (("proj_in", "video_patch_proj"), ("proj_out", "final_layer.video_out")):
        sa, sb, da, db = pair(sp)
        plan[f"{dp}.lora_A.weight"] = (sa, da, lambda sp=sp: src.read_raw(sp + _SRC_A)[1])
        plan[f"{dp}.lora_B.weight"] = (sb, db, lambda sp=sp: src.read_raw(sp + _SRC_B)[1])

    for i in range(blocks):
        s, d = f"transformer_blocks.{i}", f"blocks.{i}"
        qkv = [f"{s}.attn.{p}" for p in ("to_q", "to_k", "to_v")]
        shapes = [pair(p) for p in qkv]
        if len({(tuple(a), tuple(b), da) for a, b, da, _ in shapes}) != 1:
            raise ValueError(f"{s}.attn: q/k/v shapes or dtypes disagree: {shapes}")
        (_r, in_cols), (out_rows, _r2), qkv_dt, _ = shapes[0]
        if out_rows != heads * head_dim:
            raise ValueError(f"{s}.attn: q rows {out_rows} != {heads} heads x {head_dim}")

        def qkv_a(qkv=qkv):
            return np.ascontiguousarray(np.concatenate([src.read_raw(p + _SRC_A)[1] for p in qkv], axis=0))

        def qkv_b(qkv=qkv, out_rows=out_rows, qkv_dt=qkv_dt):
            elem_dt = "<u2" if qkv_dt == "BF16" else "<f4"
            out = np.zeros((heads, 3, head_dim, 3 * rank), dtype=elem_dt)
            for j, p in enumerate(qkv):
                b = src.read_raw(p + _SRC_B)[1].reshape(heads, head_dim, rank)
                out[:, j, :, j * rank : (j + 1) * rank] = b
            return np.ascontiguousarray(out.reshape(3 * out_rows, 3 * rank))

        plan[f"{d}.attn.qkv_proj.lora_A.weight"] = ([3 * rank, in_cols], qkv_dt, qkv_a)
        plan[f"{d}.attn.qkv_proj.lora_B.weight"] = ([3 * out_rows, 3 * rank], qkv_dt, qkv_b)

        for sp, dp in (("attn.to_out.0", "attn.out_proj"),
                       ("ff.net.0.proj", "mlp.fc1"),
                       ("ff.net.2", "mlp.fc2")):
            p = f"{s}.{sp}"
            sa, sb, da, db = pair(p)
            if dp == "mlp.fc1" and sb[0] % 2:
                raise ValueError(f"{p}: SwiGLU B has an odd row count {sb}")

            def a_arr(p=p):
                return src.read_raw(p + _SRC_A)[1]

            def b_arr(p=p, swap=(dp == "mlp.fc1")):
                b = src.read_raw(p + _SRC_B)[1]
                if swap:
                    half = b.shape[0] // 2
                    b = np.ascontiguousarray(np.concatenate([b[half:], b[:half]], axis=0))
                return b

            plan[f"{d}.{dp}.lora_A.weight"] = (sa, da, a_arr)
            plan[f"{d}.{dp}.lora_B.weight"] = (sb, db, b_arr)

    unused = sorted(set(src.tensors) - used)
    if unused:
        raise ValueError(f"source has {len(unused)} tensors this layout does not use, e.g. {unused[:3]}")
    return plan


def convert(source: Path, write, *, mode: str, rank: int, spec: dict,
            blocks: int = BLOCKS, heads: int = HEADS, head_dim: int = HEAD_DIM) -> None:
    """Re-lay the source out deterministically (sorted keys, fixed metadata)."""
    plan = plan_tensors(Source(source), rank=rank, blocks=blocks, heads=heads, head_dim=head_dim)
    keys = sorted(plan)
    header: dict = {"__metadata__": build_metadata(mode, rank, spec)}
    off = 0
    for k in keys:
        shape, dt, _ = plan[k]
        itemsize = 2 if dt == "BF16" else 4
        n = shape[0] * shape[1] * itemsize
        header[k] = {"data_offsets": [off, off + n], "dtype": dt, "shape": shape}
        off += n
    blob = json.dumps(header, separators=(",", ":"), sort_keys=True).encode()
    blob += b" " * (-len(blob) % 8)
    write(struct.pack("<Q", len(blob)))
    write(blob)
    for k in keys:
        shape, dt, make = plan[k]
        data = make()
        if tuple(data.shape) != (shape[0], shape[1]):
            raise ValueError(f"internal: {k} has shape {data.shape} for {shape}")
        write(data.tobytes())


def _download(url: str, dest: Path, want_bytes: int | None, want_sha: str, label: str) -> int:
    have = dest.stat().st_size if dest.is_file() else 0
    if want_bytes is not None and have > want_bytes:
        dest.unlink()
        have = 0
    if want_bytes is None or have < want_bytes:
        headers = {"User-Agent": "Phosphene"}
        token = (os.environ.get("HF_TOKEN") or "").strip()
        if token:
            headers["Authorization"] = f"Bearer {token}"
        if have:
            headers["Range"] = f"bytes={have}-"
            print(f"resuming {label} at {have // (1 << 20)} MB", flush=True)
        else:
            size = f" (~{want_bytes // (1 << 20)} MB)" if want_bytes else ""
            print(f"downloading {label} from {SOURCE_REPO}{size}", flush=True)
        req = urllib.request.Request(url, headers=headers)
        written = have
        try:
            with _hf_urlopen(req, 60) as resp, open(dest, "ab" if have else "wb") as fh:
                if have and resp.status != 206:
                    fh.seek(0)
                    fh.truncate()
                    written = 0
                step = 64 << 20
                mark = written + step
                while True:
                    chunk = resp.read(1 << 20)
                    if not chunk:
                        break
                    fh.write(chunk)
                    written += len(chunk)
                    if want_bytes and written >= mark:
                        print(f"PROGRESS {written} {want_bytes}", flush=True)
                        mark += step
        except Exception as exc:  # noqa: BLE001
            print(f"REMAKE FETCH FAILED ({label}) at {written // (1 << 20)} MB: {_plain(exc)} "
                  "(partial kept for resume; the panel offers a retry)", file=sys.stderr)
            return 1
        if want_bytes is not None and written != want_bytes:
            print(f"REMAKE FETCH INCOMPLETE ({label}): {written} of {want_bytes} bytes "
                  "(partial kept for resume)", file=sys.stderr)
            return 1
    if file_sha256(dest) != want_sha:
        dest.unlink()
        print(f"REMAKE DIGEST MISMATCH ({label}) - download discarded; the panel offers a retry",
              file=sys.stderr)
        return 1
    return 0


def build_one(source: Path, target: Path, *, mode: str, rank: int, spec: dict) -> int:
    partial = target.with_suffix(target.suffix + ".partial")
    print(f"building {spec['asset_name']} on this Mac (re-layout, dtypes preserved)", flush=True)
    h = hashlib.sha256()
    try:
        with open(partial, "wb") as out:
            def write(b: bytes) -> None:
                out.write(b)
                h.update(b)
            convert(source, write, mode=mode, rank=rank, spec=spec)
    except Exception as exc:  # noqa: BLE001
        try:
            partial.unlink(missing_ok=True)
        except OSError:
            pass
        print(f"REMAKE BUILD FAILED ({mode}): {_plain(exc)} (the panel offers a retry)", file=sys.stderr)
        return 1
    size = partial.stat().st_size
    digest = h.hexdigest()
    want_sha = spec.get("asset_sha256") or ""
    want_bytes = int(spec.get("asset_bytes") or 0)
    if want_sha and (size != want_bytes or digest != want_sha):
        partial.unlink(missing_ok=True)
        print(f"REMAKE BUILD MISMATCH ({mode}): {size} bytes, sha256 {digest[:12]} "
              f"(want {want_bytes}, {want_sha[:12]}) - nothing installed", file=sys.stderr)
        return 1
    partial.replace(target)
    print(f"built {target.name}: {size} bytes, sha256 {digest}", flush=True)
    return 0


def licence_accepted(state_dir: Path) -> bool:
    gate = Path(__file__).resolve().parent / "pinokio" / "h3_licence_gate.sh"
    m = re.search(r'^H3_LICENCE_VERSION="([^"]+)"', gate.read_text(), re.M) if gate.is_file() else None
    if not m:
        return any(state_dir.glob("licence-h3-*.accepted"))
    return (state_dir / f"licence-h3-{m.group(1)}.accepted").is_file()


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--dir", required=True, help="target directory (e.g. the H3 pack's remake/)")
    ap.add_argument("--mode", choices=("swap",), default="swap")
    ap.add_argument("--rank", type=int, choices=(128,), default=128)
    ap.add_argument("--source", default=None,
                    help="already-downloaded upstream safetensors (single mode only)")
    ap.add_argument("--keep-source", action="store_true",
                    help="keep the downloaded upstream safetensors after conversion")
    ap.add_argument("--licence-state", default=None,
                    help="Phosphene state dir: skip (exit 0) unless H3 licence is accepted there")
    args = ap.parse_args()

    if args.licence_state and not licence_accepted(Path(args.licence_state)):
        print("H3 Remake skipped: accept the MiniMax H3 licence in Phosphene first.")
        return 0
    modes = ("swap",)
    if args.source and len(modes) != 1:
        print("REMAKE BUILD FAILED: --source requires --mode swap or --mode edit", file=sys.stderr)
        return 2

    target_dir = Path(args.dir)
    target_dir.mkdir(parents=True, exist_ok=True)
    lock_fh = open(target_dir / ".h3_remake.lock", "w")
    try:
        fcntl.flock(lock_fh, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        print("REMAKE FETCH BUSY: another H3 Remake download is running for this folder",
              file=sys.stderr)
        return 1

    # Upstream LICENSE + NOTICE + MODIFICATIONS.md beside the adapters (MiniMax H3 III.1 / III.4).
    for name, sha in SIDE_FILES.items():
        dest = target_dir / ("viggle_remake_" + name)
        if dest.is_file() and file_sha256(dest) == sha:
            continue
        if args.source:
            local_side = Path(args.source).parent / name
            if local_side.is_file() and file_sha256(local_side) == sha:
                dest.write_bytes(local_side.read_bytes())
                continue
        rc = _download(source_url(name), dest, None, sha, name)
        if rc:
            return rc

    for mode in modes:
        spec = SOURCES[(mode, args.rank)]
        target = target_dir / spec["asset_name"]
        want_sha = spec.get("asset_sha256") or ""
        want_bytes = int(spec.get("asset_bytes") or 0)
        if target.is_file() and want_sha and target.stat().st_size == want_bytes and file_sha256(target) == want_sha:
            print(f"already installed: {target.name} (verified)", flush=True)
            continue
        if args.source:
            src_path = Path(args.source)
            if not src_path.is_file():
                print(f"REMAKE BUILD FAILED: source file not found: {src_path}", file=sys.stderr)
                return 1
            if file_sha256(src_path) != spec["source_sha256"]:
                print(f"REMAKE DIGEST MISMATCH ({mode}): {src_path} does not match pinned sha256",
                      file=sys.stderr)
                return 1
            cleanup_src = False
        else:
            src_path = target_dir / f".source_{mode}_r{args.rank}.safetensors"
            rc = _download(source_url(spec["source_file"]), src_path,
                           spec["source_bytes"], spec["source_sha256"], f"{mode}-r{args.rank}")
            if rc:
                return rc
            cleanup_src = not args.keep_source

        rc = build_one(src_path, target, mode=mode, rank=args.rank, spec=spec)
        if cleanup_src and src_path.is_file():
            try:
                src_path.unlink()
            except OSError:
                pass
        if rc:
            return rc
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
