"""Clean-room MLX loader for the Lakonik/pi-H3 two-step (and four-step) adapters on MiniMax-H3.

Written for Phosphene's draft ladder from the published tensor layout; no upstream code.

What an adapter does to the Q8 Phosphene DiT
--------------------------------------------
* Blocks that carry ``lora_A``/``lora_B`` pairs (blocks 0..45 of a DWD adapter, 0..49 of a
  VAE-only one) get a rank-64 runtime ``LoRALinear`` on ``out_proj``, ``fc1`` and ``fc2``. A
  runtime wrapper that already exists (a character LoRA) is extended, never nested.
* Blocks that carry a full ``.weight`` instead (blocks 46..49 of a DWD adapter) get that weight as
  a plain linear. The base layer is released, so those blocks hold the adapter's weights only.
* ``fc1`` is stored ``[value; gate]`` by the adapter and ``[gate; value]`` by our feed-forward,
  so its halves are swapped (rows of ``B``, or rows of the full weight).
* Every block's AdaLN projection becomes a rank-8 one (``adaln_proj.linear.weight`` of the
  adapter) fed by a sampled rank-8 time curve (``time_embedder.table``, 1025 x 8).
  That curve is NOT in the adapter and cannot be derived from the base pack to useful precision
  (checked 26 Nov 2026: a least-squares recovery from the rank-64 curve is 2-30 % off). It is
  32,800 bytes, range-fetched from ``multimodalart/MiniMax-H3-Pruned`` by
  ``scripts/fetch_pih3_time_table.py``. The per-block ``folded_bias`` of the lab file IS the base
  pack's own ``adaln_proj.linear.bias`` (max difference 4e-5 on blocks 0, 20, 45, 49), so it is
  read from the loaded DiT and needs no file.
* The final layer (``norm_out``, ``proj_out``, audio head, rank-8 final AdaLN) is replaced.
* A DWD adapter also carries ``dwd_norm_out`` (applied to the last forward's hidden states) and
  the pixel decoder (``dwd_pixel_refiner.*``, see ``dwd_head.py``).

Low memory
----------
The streamer swaps the base weights of a streamed block in and out of a slot pool. Runtime LoRA
wrappers sit around the base, so the rank-64 factors (about 0.45 GiB resident) work on streamed
blocks unchanged. A block whose layers are replaced outright would be overwritten by the next
slot read, so those blocks must be kept resident: ``pih3_full_weight_blocks`` lists them and
``generate_staged.py`` adds them to the stream policy's resident set before the DiT loads.
"""

from __future__ import annotations

import gc
import json
import struct
from pathlib import Path

import mlx.core as mx
import mlx.nn as nn
import numpy as np

from minimax_h3_mlx.adaln import ModulationCache
from minimax_h3_mlx.lora import LoRALinear, _swap_fc1_halves

#: Max forwards the adapters were trained for.
SUPPORTED_STEPS = (2, 4)
TIME_TABLE_KEY = "time_embedder.table"
TIME_TABLE_SHAPE = (1025, 8)
#: The three layers of a block the adapter touches, as (adapter stem, parent attr, leaf attr, swap).
_PARTS = (
    ("attn.to_out.0", "attn", "out_proj", False),
    ("ff.net.0.proj", "mlp", "fc1", True),
    ("ff.net.2", "mlp", "fc2", False),
)


def pih3_sigmas(
    num_steps: int,
    shift: float,
    final_step_size_scale: float = 0.6,
    max_raw_t: float | None = None,
) -> list[float]:
    """Build the draft sigma schedule: ``num_steps`` values pushed through ``shift`` plus 0."""
    if num_steps not in SUPPORTED_STEPS:
        raise ValueError(f"pi-H3 supports 2 or 4 steps, got {num_steps}")
    top_t = float({2: 0.93, 4: 0.96}[num_steps] if max_raw_t is None else max_raw_t)
    end_raw_t = top_t * final_step_size_scale / (num_steps - 1 + final_step_size_scale)
    raw = np.linspace(top_t, end_raw_t, num_steps, dtype=np.float32)
    sig = (shift * raw / (1.0 + (shift - 1.0) * raw)).astype(np.float32)
    return [float(s) for s in sig] + [0.0]


def safetensors_header(path: str | Path) -> dict:
    with open(path, "rb") as fh:
        (n,) = struct.unpack("<Q", fh.read(8))
        head = json.loads(fh.read(n))
    head.pop("__metadata__", None)
    return head


def pih3_full_weight_blocks(adapter_path: str | Path) -> set[int]:
    """Blocks whose out_proj / fc1 / fc2 the adapter REPLACES (full weights, not LoRA pairs).

    Read from the safetensors header only (no tensor data), so it is cheap enough to call before
    the DiT loads. Empty for a VAE-only adapter.
    """
    blocks: set[int] = set()
    for key in safetensors_header(adapter_path):
        if not key.startswith("transformer_blocks.") or not key.endswith(".weight"):
            continue
        parts = key.split(".")
        stem = ".".join(parts[2:-1])
        if stem in {p[0] for p in _PARTS}:
            blocks.add(int(parts[1]))
    return blocks


def pih3_is_dwd(adapter_path: str | Path) -> bool:
    """True when the adapter carries the pixel decoder and its norm (a ``..._dwd_adapter``)."""
    return any(k.startswith("dwd_pixel_refiner.") for k in safetensors_header(adapter_path))


def pih3_resident_bytes(adapter_path: str | Path) -> dict:
    """What the adapter keeps in memory during the denoise (bytes), from the header alone.

    ``lora``: rank-64 factors of every wrapped layer. ``full``: replaced layers (held as bf16, the
    same count of elements as the file's F16). ``other``: rank-8 AdaLN weights, final layer.
    ``decoder``: the DWD pixel decoder, loaded only after the DiT is gone.
    """
    out = {"lora": 0, "full": 0, "other": 0, "decoder": 0}
    for key, meta in safetensors_header(adapter_path).items():
        lo, hi = meta["data_offsets"]
        size = hi - lo
        if key.startswith("dwd_pixel_refiner."):
            out["decoder"] += size
        elif key.endswith((".lora_A.weight", ".lora_B.weight")):
            out["lora"] += size
        elif key.startswith("transformer_blocks.") and any(f".{p[0]}.weight" in key for p in _PARTS):
            out["full"] += size
        else:
            out["other"] += size
    return out


def load_time_table(path: str | Path) -> np.ndarray:
    """The rank-8 time curve (1025, 8) float32, from the small file the fetch script writes.

    Accepts the lab's ``rank8_adaln_base.npz`` too (same key, plus ``folded_bias`` arrays that are
    ignored here: the base pack's own bias is used).
    """
    path = Path(path)
    if path.suffix == ".npz":
        with np.load(str(path)) as z:
            table = np.asarray(z[TIME_TABLE_KEY], dtype=np.float32)
    else:
        table = np.asarray(mx.load(str(path))[TIME_TABLE_KEY].astype(mx.float32))
    if tuple(table.shape) != TIME_TABLE_SHAPE:
        raise ValueError(f"{path}: {TIME_TABLE_KEY} has shape {tuple(table.shape)}, "
                         f"expected {TIME_TABLE_SHAPE}")
    if not np.isfinite(table).all():
        raise ValueError(f"{path}: {TIME_TABLE_KEY} holds non-finite values")
    return table


def _interp_time_table(table: mx.array, timesteps: mx.array) -> mx.array:
    """Linear interpolation in a ``[N + 1, 8]`` table for t in [0, 1]."""
    tbl = table.astype(mx.float32)
    n_steps = tbl.shape[0] - 1
    pos = mx.clip(timesteps.astype(mx.float32), 0.0, 1.0) * float(n_steps)
    lo = mx.minimum(mx.floor(pos), float(n_steps - 1)).astype(mx.int32)
    frac = (pos - lo.astype(mx.float32))[:, None]
    return tbl[lo] + frac * (tbl[lo + 1] - tbl[lo])


def apply_pih3_adapter(
    dit,
    adapter_path: str | Path,
    time_table_path: str | Path,
    timesteps: mx.array,
    *,
    scale: float = 1.0,
    dtype: mx.Dtype = mx.bfloat16,
) -> tuple[ModulationCache, tuple[mx.array, mx.array] | None, dict]:
    """Attach a pi-H3 (VAE or DWD) adapter to a loaded ``MiniMaxH3DiT``.

    Call BEFORE ``drop_adaln_weights``: the base AdaLN bias is read from the loaded DiT.
    Returns ``(modulation_cache, dwd_norm_out_weight_bias_or_None, accounting_report)``.
    """
    adapter_path = Path(adapter_path)
    streamer = getattr(dit, "streamer", None)
    streamed = set(streamer.streamed) if streamer is not None else set()
    full_blocks = pih3_full_weight_blocks(adapter_path)
    stuck = sorted(full_blocks & streamed)
    if stuck:
        raise RuntimeError(
            f"pi-H3 replaces whole layers of blocks {stuck}, which are streamed from disk; keep "
            "them resident (pih3_full_weight_blocks, then the stream policy's resident_blocks) "
            "before the DiT loads"
        )
    raw = mx.load(str(adapter_path))
    table_np = load_time_table(time_table_path)

    lora_count = full_count = stacked_on_existing = 0
    for i, blk in enumerate(dit.blocks):
        for stem, parent_name, attr, swap_fc1 in _PARTS:
            parent = getattr(blk, parent_name)
            prefix = f"transformer_blocks.{i}.{stem}"
            ka, kb, kw = f"{prefix}.lora_A.weight", f"{prefix}.lora_B.weight", f"{prefix}.weight"
            current = getattr(parent, attr)
            if ka in raw and kb in raw:
                a = raw[ka].astype(mx.bfloat16)
                b = raw[kb].astype(mx.bfloat16)
                if swap_fc1:
                    b = _swap_fc1_halves(b)
                if isinstance(current, LoRALinear):
                    current.add(a, b, float(scale), source=str(adapter_path))
                    stacked_on_existing += 1
                else:
                    setattr(parent, attr, LoRALinear(current, a, b, float(scale),
                                                     source=str(adapter_path)))
                lora_count += 1
            elif kw in raw:
                w = raw[kw].astype(mx.bfloat16)
                if swap_fc1:
                    w = _swap_fc1_halves(w)
                lin = nn.Linear(w.shape[1], w.shape[0], bias=False)
                lin.weight = w
                mx.eval(lin.weight)
                if isinstance(current, LoRALinear):
                    # A stacked character LoRA keeps its delta; only the base layer is replaced.
                    current.base = lin
                    stacked_on_existing += 1
                else:
                    setattr(parent, attr, lin)
                full_count += 1
            else:
                raise KeyError(f"missing pi-H3 key {ka} / {kb} or {kw}")

    time_table = mx.array(table_np, dtype=mx.float32)
    temb = _interp_time_table(time_table, timesteps)
    mx.eval(temb)

    hidden = dit.config.hidden_size
    tables: list[tuple[mx.array, ...]] = []
    adapter_bias = pack_bias = 0
    for i, blk in enumerate(dit.blocks):
        w = raw[f"transformer_blocks.{i}.adaln_proj.linear.weight"].astype(mx.float32)
        kbias = f"transformer_blocks.{i}.adaln_proj.linear.bias"
        if kbias in raw:
            b = raw[kbias].astype(mx.float32)
            adapter_bias += 1
        else:
            b = blk.adaln_proj.linear.bias.astype(mx.float32)
            pack_bias += 1
        h = (temb @ w.T + b).reshape(-1, 6 * hidden)
        table = tuple(h[..., j * hidden : (j + 1) * hidden].astype(dtype) for j in range(6))
        mx.eval(table)
        tables.append(table)

    fl = dit.final_layer
    fl.norm.weight = raw["norm_out.norm.weight"].astype(mx.float32)
    for head, wkey, bkey in ((fl.video_out, "proj_out", "proj_out"),
                             (fl.audio_out, "audio_proj_out", "audio_proj_out")):
        base = head.base if isinstance(head, LoRALinear) else head
        base.weight = raw[f"{wkey}.weight"].astype(mx.float32)
        base.bias = raw[f"{bkey}.bias"].astype(mx.float32)
    fl_lin = nn.Linear(8, 2 * hidden, bias=True)
    fl_lin.weight = raw["norm_out.linear.weight"].astype(mx.float32)
    fl_lin.bias = raw["norm_out.linear.bias"].astype(mx.float32)
    fl.adaln_proj.linear = fl_lin
    fl.adaln_proj.apply_silu = False

    def _embed_timesteps_rank8(ts: mx.array, endpoint_timesteps=None) -> mx.array:
        return _interp_time_table(time_table, ts)

    dit.embed_timesteps = _embed_timesteps_rank8
    mx.eval(fl.norm.weight, fl_lin.weight, fl_lin.bias)

    dwd_wb = None
    if "dwd_norm_out.linear.weight" in raw:
        dw = raw["dwd_norm_out.linear.weight"].astype(mx.float32)
        db = raw["dwd_norm_out.linear.bias"].astype(mx.float32)
        mx.eval(dw, db)
        dwd_wb = (dw, db)

    total_lora_keys = sum(1 for k in raw if k.endswith(".lora_A.weight"))
    report = {
        "path": str(adapter_path),
        "scale": float(scale),
        "lora_applied": lora_count,
        "full_weight_replaced": full_count,
        "stacked_on_existing_lora": stacked_on_existing,
        "adaln_blocks": len(tables),
        "adaln_adapter_biases": adapter_bias,
        "adaln_pack_biases": pack_bias,
        "dwd_norm_out": dwd_wb is not None,
        "unaccounted_loras": total_lora_keys - lora_count,
        "full_weight_blocks": sorted(full_blocks),
    }
    del raw
    gc.collect()
    mx.clear_cache()
    print(
        f"Applied pi-H3 adapter {adapter_path.name} (scale {scale:g}): "
        f"{lora_count} LoRA + {full_count} full-weight layers ({stacked_on_existing} stacked), "
        f"{len(tables)} rank-8 AdaLN ({adapter_bias} adapter bias, {pack_bias} pack bias), "
        f"final layer, dwd_norm_out={dwd_wb is not None}, unaccounted={report['unaccounted_loras']}",
        flush=True,
    )
    return ModulationCache(tables, timesteps), dwd_wb, report
