"""Clean MLX + Metal pooled-summary block-sparse attention (Sol-Attn method) for MiniMax-H3.

Memory-optimized BSHD variant:
  - Accepts `(1, T, H, 128)` directly from `Attention` after QK-norm + RoPE, avoiding 4 full-sequence transposes.
  - Pools 64-token block means in bounded chunks so float32 accumulation adds < 0.15 GiB peak.
  - Supports either a contiguous `prefix_len` or arbitrary `dense_ranges` (for Remake, where
    `ref_images + keyframes + audio` sit between `ref_video` and `target_video` and must stay
    exact KV sinks + dense queries while both `ref_video` and `target_video` route sparsely).
  - Fused online-softmax Metal kernel built on Apple MLX's installed MIT `steel/attn/attn.h` headers.
"""

from __future__ import annotations

import math
import re
from pathlib import Path
from typing import Sequence

import mlx.core as mx
import numpy as np

BLOCK_TOKENS = 64
LOG2_E = 1.0 / math.log(2.0)
Q_TILE = 32
K_TILE = 16
POOL_BLOCK_CHUNK = 64  # 64 * 64 = 4096 rows per fp32 pool chunk


def _collect_mlx_steel_headers() -> str:
    import mlx

    inc_root = Path(list(mlx.__path__)[0]).resolve() / "include"
    visited = {
        "mlx/backend/metal/kernels/utils.h",
        "mlx/backend/metal/kernels/bf16.h",
        "mlx/backend/metal/kernels/bf16_math.h",
    }

    def _expand(rel_path: str) -> str:
        if rel_path in visited:
            return ""
        visited.add(rel_path)
        lines = []
        with open(inc_root / rel_path, "r", encoding="utf-8") as fh:
            for raw in fh:
                match = re.match(r'\s*#include\s+"(mlx/[^"]+)"', raw)
                if match:
                    lines.append(_expand(match.group(1)))
                elif raw.strip() != "#pragma once":
                    lines.append(raw)
        return "".join(lines)

    return _expand("mlx/backend/metal/kernels/steel/attn/attn.h")


_METAL_HEADER: str | None = None

_METAL_BODY = """
  using namespace mlx::steel;
  using Elem = bfloat16_t;
  using Acc = float;

  constexpr int D_HEAD = 128;
  constexpr int WARPS_M = 4;
  constexpr short PAD = 8;
  constexpr short LDQ = D_HEAD + PAD;
  constexpr short LDK = BK + PAD;
  constexpr short LDV = D_HEAD + PAD;
  constexpr short SMEM_K = (BK + PAD) * D_HEAD;
  constexpr short SMEM_V = BK * (D_HEAD + PAD);
  constexpr short SMEM_KV = SMEM_K > SMEM_V ? SMEM_K : SMEM_V;

  threadgroup Elem q_smem[BQ * LDQ];
  threadgroup Elem kv_smem[SMEM_KV];

  const int seq_len = meta[0];
  const int num_blocks = meta[1];
  const int num_heads = meta[2];
  const int row_stride = num_heads * D_HEAD;
  const Acc scale_l2 = scale_arr[0];

  const ushort sg_id = simdgroup_index_in_threadgroup;
  const ushort lane_id = thread_index_in_simdgroup;
  const int q_tile_idx = threadgroup_position_in_grid.x;
  const int head_idx = threadgroup_position_in_grid.y;
  const int q_base = q_tile_idx * BQ;
  const int q_blk = q_base / 64;

  const device uint8_t* blk_mask = route_mask + ((long)head_idx * num_blocks + q_blk) * num_blocks;

  using QLoader = BlockLoaderT<Elem, BQ, D_HEAD, LDQ, 1, 1, WARPS_M * 32>;
  using KLoader = BlockLoaderT<Elem, BK, D_HEAD, 1, LDK, 0, WARPS_M * 32>;
  using VLoader = BlockLoaderT<Elem, BK, D_HEAD, LDV, 1, 0, WARPS_M * 32>;

  constexpr short FRAG = 8;
  using FragAcc = BaseMMAFrag<Acc, FRAG, FRAG>;
  constexpr int TILES_K = BK / FRAG;
  constexpr int TILES_D = D_HEAD / FRAG;

  MMATile<Acc, 1, 1, FragAcc> frag_q;
  MMATile<Acc, 1, TILES_K, FragAcc> frag_k;
  MMATile<Acc, 1, TILES_K, FragAcc> frag_s;
  MMATile<Acc, 1, 1, FragAcc> frag_v;
  MMATile<Acc, 1, TILES_D, FragAcc> frag_o;
  frag_o.clear();

  const short2 coord = FragAcc::get_coord(lane_id);
  const short rm = coord.y;
  const short rn = coord.x;
  const short warp_row = FRAG * sg_id;
  const short q_off = (warp_row + rm) * LDQ + rn;
  const short k_off = rm * LDK + rn;
  const short v_off = rm * LDV + rn;
  constexpr short k_d_stride = FRAG * LDK;

  {
    QLoader q_ld(q + (long)q_base * row_stride + head_idx * D_HEAD, row_stride, q_smem, sg_id, lane_id);
    if (q_base + BQ > seq_len) {
      q_ld.load_safe(short2(D_HEAD, seq_len - q_base));
    } else {
      q_ld.load_unsafe();
    }
  }

  constexpr Acc NEG_INF = Limits<Acc>::finite_min;
  Acc running_max = NEG_INF;
  Acc running_sum = 0.0f;

  int blk_j = 0;
  while (blk_j < num_blocks && !blk_mask[blk_j]) {
    ++blk_j;
  }
  int sub_tile = 0;
  int sum_cursor = 0;

  while (true) {
    const device Elem* k_ptr;
    const device Elem* v_ptr;
    int col_start;
    int col_limit;
    bool exact_phase;

    if (blk_j < num_blocks) {
      exact_phase = true;
      k_ptr = k;
      v_ptr = v;
      col_limit = seq_len;
      col_start = blk_j * 64 + sub_tile * BK;
      ++sub_tile;
      if (sub_tile == (64 / BK) || col_start + BK >= seq_len) {
        sub_tile = 0;
        ++blk_j;
        while (blk_j < num_blocks && !blk_mask[blk_j]) {
          ++blk_j;
        }
      }
    } else {
      if (sum_cursor >= num_blocks) {
        break;
      }
      exact_phase = false;
      k_ptr = k_mean;
      v_ptr = v_mean;
      col_limit = num_blocks;
      col_start = sum_cursor;
      sum_cursor += BK;
    }

    const int avail = col_limit - col_start;

    threadgroup_barrier(mem_flags::mem_threadgroup);
    {
      KLoader k_ld(k_ptr + (long)col_start * row_stride + head_idx * D_HEAD, row_stride, kv_smem, sg_id, lane_id);
      if (avail < BK) {
        k_ld.load_safe(short2(D_HEAD, avail));
      } else {
        k_ld.load_unsafe();
      }
    }

    frag_s.clear();
    threadgroup_barrier(mem_flags::mem_threadgroup);
    STEEL_PRAGMA_UNROLL
    for (short d_it = 0; d_it < TILES_D; ++d_it) {
      simdgroup_barrier(mem_flags::mem_none);
      frag_q.template load<Elem, 1, 1, LDQ, 1>(&q_smem[q_off + d_it * FRAG]);
      frag_k.template load<Elem, 1, 1, LDK, 1>(&kv_smem[k_off + d_it * k_d_stride]);
      simdgroup_barrier(mem_flags::mem_none);
      tile_matmad(frag_s, frag_q, frag_k, frag_s);
    }

    STEEL_PRAGMA_UNROLL
    for (short kt = 0; kt < TILES_K; ++kt) {
      STEEL_PRAGMA_UNROLL
      for (short lane_pair = 0; lane_pair < 2; ++lane_pair) {
        const int col_idx = col_start + rn + kt * FRAG + lane_pair;
        Acc logit = frag_s.frag_at(0, kt)[lane_pair] * scale_l2;
        if (exact_phase) {
          if (col_idx >= seq_len) logit = NEG_INF;
        } else {
          if (col_idx >= num_blocks || blk_mask[col_idx]) {
            logit = NEG_INF;
          } else {
            logit += log2_len[col_idx];
          }
        }
        frag_s.frag_at(0, kt)[lane_pair] = logit;
      }
    }

    threadgroup_barrier(mem_flags::mem_threadgroup);
    {
      VLoader v_ld(v_ptr + (long)col_start * row_stride + head_idx * D_HEAD, row_stride, kv_smem, sg_id, lane_id);
      if (avail < BK) {
        v_ld.load_safe(short2(D_HEAD, avail));
      } else {
        v_ld.load_unsafe();
      }
    }

    Acc next_max = running_max;
    frag_s.template row_reduce<PhosMaxOp>(&next_max);
    frag_s.template row_bin_op<PhosExp2SubOp>(&next_max);

    STEEL_PRAGMA_UNROLL
    for (short kt = 0; kt < TILES_K; ++kt) {
      frag_s.frag_at(0, kt)[0] = Acc(Elem(frag_s.frag_at(0, kt)[0]));
      frag_s.frag_at(0, kt)[1] = Acc(Elem(frag_s.frag_at(0, kt)[1]));
    }

    Acc rescale = fast::exp2(running_max - next_max);
    running_max = next_max;
    Acc tile_sum = 0.0f;
    frag_s.template row_reduce<PhosSumOp>(&tile_sum);
    running_sum = running_sum * rescale + tile_sum;
    frag_o.template row_bin_op<PhosMulOp>(&rescale);

    threadgroup_barrier(mem_flags::mem_threadgroup);
    STEEL_PRAGMA_UNROLL
    for (short dt = 0; dt < TILES_D; ++dt) {
      STEEL_PRAGMA_UNROLL
      for (short kt = 0; kt < TILES_K; ++kt) {
        simdgroup_barrier(mem_flags::mem_none);
        frag_v.template load<Elem, 1, 1, LDV, 1>(&kv_smem[v_off + kt * FRAG * LDV + dt * FRAG]);
        simdgroup_barrier(mem_flags::mem_none);
        FragAcc::mma(frag_o.frag_at(0, dt), frag_s.frag_at(0, kt), frag_v.frag_at(0, 0), frag_o.frag_at(0, dt));
      }
    }
  }

  frag_o.template row_bin_op<PhosDivOp>(&running_sum);
  threadgroup_barrier(mem_flags::mem_none);

  device Elem* out_ptr = out + (long)(q_base + warp_row + rm) * row_stride + head_idx * D_HEAD + rn;
  if (q_base + BQ > seq_len) {
    const short2 bounds = short2(D_HEAD - rn, seq_len - (q_base + warp_row + rm));
    if (bounds.x > 0 && bounds.y > 0) {
      frag_o.template store_safe<Elem, 1, 1>(out_ptr, row_stride, bounds);
    }
  } else {
    frag_o.template store<Elem, 1, 1>(out_ptr, row_stride);
  }
"""

_SOL_METAL_KERNEL = None
DENSITY_SAMPLES: list[mx.array] | None = None


def _get_kernel():
    global _SOL_METAL_KERNEL, _METAL_HEADER
    if _SOL_METAL_KERNEL is None:
        if _METAL_HEADER is None:
            _METAL_HEADER = _collect_mlx_steel_headers() + """
struct PhosMaxOp { template <typename U> METAL_FUNC static constexpr U apply(U a, U b) { return metal::max(a, b); } };
struct PhosSumOp { template <typename U> METAL_FUNC static constexpr U apply(U a, U b) { return a + b; } };
struct PhosMulOp { template <typename U> METAL_FUNC static constexpr U apply(U a, U b) { return a * b; } };
struct PhosDivOp { template <typename U> METAL_FUNC static constexpr U apply(U a, U b) { return a / b; } };
struct PhosExp2SubOp { template <typename U> METAL_FUNC static constexpr U apply(U a, U b) { return fast::exp2(a - b); } };
"""
        _SOL_METAL_KERNEL = mx.fast.metal_kernel(
            name="phosphene_sol_sparse_attn_bshd",
            input_names=["q", "k", "v", "k_mean", "v_mean", "log2_len", "route_mask", "meta", "scale_arr"],
            output_names=["out"],
            source=_METAL_BODY,
            header=_METAL_HEADER,
        )
    return _SOL_METAL_KERNEL


def normalize_dense_ranges(
    seq_len: int,
    prefix_len: int = 0,
    dense_ranges: Sequence[tuple[int, int]] | None = None,
) -> tuple[tuple[int, int], ...]:
    """Return sorted, merged, clamped non-empty `[start, end)` spans in `[0, seq_len]`."""
    raw = dense_ranges if dense_ranges is not None else (((0, int(prefix_len)),) if prefix_len > 0 else ())
    cleaned = []
    for s, e in raw:
        lo = max(0, min(seq_len, int(s)))
        hi = max(0, min(seq_len, int(e)))
        if hi > lo:
            cleaned.append((lo, hi))
    if not cleaned:
        return ()
    cleaned.sort()
    merged = [cleaned[0]]
    for lo, hi in cleaned[1:]:
        prev_lo, prev_hi = merged[-1]
        if lo <= prev_hi:
            merged[-1] = (prev_lo, max(prev_hi, hi))
        else:
            merged.append((lo, hi))
    return tuple(merged)


def sink_block_mask(num_blocks: int, ranges: Sequence[tuple[int, int]]) -> mx.array:
    """Boolean `(num_blocks,)` mask marking every 64-token KV block overlapping a dense span."""
    mask = np.zeros(num_blocks, dtype=bool)
    for lo, hi in ranges:
        if hi <= lo:
            continue
        b0 = lo // BLOCK_TOKENS
        b1 = (hi - 1) // BLOCK_TOKENS
        mask[b0 : b1 + 1] = True
    return mx.array(mask)


def _pool_blocks_chunked(x: mx.array, seq_len: int, num_blocks: int) -> mx.array:
    """Compute float32 64-token block sums in bounded chunks to avoid 3x full-sequence fp32 peak."""
    parts = []
    for b0 in range(0, num_blocks, POOL_BLOCK_CHUNK):
        b1 = min(b0 + POOL_BLOCK_CHUNK, num_blocks)
        r0 = b0 * BLOCK_TOKENS
        r1 = min(b1 * BLOCK_TOKENS, seq_len)
        chunk = x[r0:r1].astype(mx.float32)
        need = (b1 - b0) * BLOCK_TOKENS - (r1 - r0)
        if need > 0:
            chunk = mx.concatenate([chunk, mx.zeros((need,) + x.shape[1:], dtype=mx.float32)], axis=0)
        s = chunk.reshape(b1 - b0, BLOCK_TOKENS, *x.shape[1:]).sum(axis=1)
        parts.append(s)
    return parts[0] if len(parts) == 1 else mx.concatenate(parts, axis=0)


def compute_sol_route_bshd(
    qt: mx.array,
    kt: mx.array,
    vt: mx.array,
    *,
    prefix_len: int = 0,
    dense_ranges: Sequence[tuple[int, int]] | None = None,
    tau: float = 1.0,
    scale: float | None = None,
) -> tuple[mx.array, mx.array, mx.array, mx.array, tuple[tuple[int, int], ...]]:
    """Compute 64-token block summaries and `(H, N, N)` exact routing mask for `(T, H, D)` inputs."""
    seq_len, _heads, head_dim = qt.shape
    scale = (head_dim**-0.5) if scale is None else scale
    scale_l2 = scale * LOG2_E
    num_blocks = (seq_len + BLOCK_TOKENS - 1) // BLOCK_TOKENS
    ranges = normalize_dense_ranges(seq_len, prefix_len=prefix_len, dense_ranges=dense_ranges)

    block_lens = mx.minimum(seq_len - mx.arange(num_blocks) * BLOCK_TOKENS, BLOCK_TOKENS).astype(mx.float32)
    inv_lens = (1.0 / block_lens)[:, None, None]

    q_mean = _pool_blocks_chunked(qt, seq_len, num_blocks) * inv_lens
    k_mean = (_pool_blocks_chunked(kt, seq_len, num_blocks) * inv_lens).astype(mx.bfloat16)
    v_sum = _pool_blocks_chunked(vt, seq_len, num_blocks).astype(mx.bfloat16)
    v_mean = (v_sum.astype(mx.float32) * inv_lens).astype(mx.bfloat16)

    km_h = k_mean.astype(mx.float32).transpose(1, 0, 2)
    mu_k = km_h.mean(axis=1)
    second_moment = (km_h.transpose(0, 2, 1) @ km_h / float(num_blocks)).astype(mx.bfloat16).astype(mx.float32)
    qm_h = q_mean.astype(mx.bfloat16).astype(mx.float32).transpose(1, 0, 2)

    score_mean = (qm_h * mu_k[:, None, :]).sum(axis=-1)
    score_m2 = ((qm_h @ second_moment) * qm_h).sum(axis=-1)
    score_var = mx.maximum(score_m2 - score_mean * score_mean, 0.0) * (scale_l2 * scale_l2)
    threshold = score_mean * scale_l2 + tau * mx.sqrt(score_var + 1e-6)

    block_scores = (q_mean.transpose(1, 0, 2) @ km_h.transpose(0, 2, 1)) * scale_l2
    blk_idx = mx.arange(num_blocks)
    local_band = mx.abs(blk_idx[:, None] - blk_idx[None, :]) <= 1
    sink = sink_block_mask(num_blocks, ranges)
    exact_mask = (block_scores > threshold[:, :, None]) | local_band[None, :, :] | sink[None, None, :]
    return k_mean, v_mean, block_lens, exact_mask, ranges


def _splice_dense_queries(
    out_thd: mx.array,
    qt: mx.array,
    kt: mx.array,
    vt: mx.array,
    ranges: tuple[tuple[int, int], ...],
    scale: float,
) -> mx.array:
    """Replace query rows inside `ranges` with exact dense SDPA over all keys in one call."""
    if not ranges:
        return out_thd
    seq_len = qt.shape[0]
    if len(ranges) == 1 and ranges[0][0] == 0:
        end = ranges[0][1]
        dense = mx.fast.scaled_dot_product_attention(
            qt[:end].transpose(1, 0, 2)[None],
            kt.transpose(1, 0, 2)[None],
            vt.transpose(1, 0, 2)[None],
            scale=scale,
        )[0].transpose(1, 0, 2)
        return dense if end >= seq_len else mx.concatenate([dense, out_thd[end:]], axis=0)

    q_parts = [qt[lo:hi] for lo, hi in ranges]
    q_dense = mx.concatenate(q_parts, axis=0)
    dense_all = mx.fast.scaled_dot_product_attention(
        q_dense.transpose(1, 0, 2)[None],
        kt.transpose(1, 0, 2)[None],
        vt.transpose(1, 0, 2)[None],
        scale=scale,
    )[0].transpose(1, 0, 2)

    pieces = []
    cursor = 0
    dense_cursor = 0
    for lo, hi in ranges:
        if lo > cursor:
            pieces.append(out_thd[cursor:lo])
        span = hi - lo
        pieces.append(dense_all[dense_cursor : dense_cursor + span])
        dense_cursor += span
        cursor = hi
    if cursor < seq_len:
        pieces.append(out_thd[cursor:])
    return pieces[0] if len(pieces) == 1 else mx.concatenate(pieces, axis=0)


def sol_sparse_attention_bshd(
    q: mx.array,
    k: mx.array,
    v: mx.array,
    prefix_len: int = 0,
    tau: float = 1.0,
    scale: float | None = None,
    dense_ranges: Sequence[tuple[int, int]] | None = None,
) -> mx.array:
    """Pooled-summary block-sparse attention for `(1, T, H, 128)` bf16 tensors -> `(1, T, H, 128)`."""
    if q.ndim != 4 or q.shape[0] != 1 or q.shape[3] != 128:
        raise ValueError(f"Expected (1, T, H, 128), got {tuple(q.shape)}")
    qt = q[0].astype(mx.bfloat16)
    kt = k[0].astype(mx.bfloat16)
    vt = v[0].astype(mx.bfloat16)
    seq_len, heads, head_dim = qt.shape
    scale = (head_dim**-0.5) if scale is None else scale
    scale_l2 = scale * LOG2_E

    k_mean, v_mean, block_lens, exact_mask, ranges = compute_sol_route_bshd(
        qt, kt, vt, prefix_len=prefix_len, dense_ranges=dense_ranges, tau=tau, scale=scale
    )
    num_blocks = int(k_mean.shape[0])

    log2_len_buf = mx.concatenate([mx.log2(block_lens), mx.zeros((1,), dtype=mx.float32)])
    mask_buf = mx.concatenate([exact_mask.astype(mx.uint8).reshape(-1), mx.zeros((1,), dtype=mx.uint8)])
    meta_buf = mx.array([seq_len, num_blocks, heads], dtype=mx.int32)
    scale_buf = mx.array([scale_l2], dtype=mx.float32)

    q_tiles = (seq_len + Q_TILE - 1) // Q_TILE
    out_thd = _get_kernel()(
        inputs=[qt, kt, vt, k_mean, v_mean, log2_len_buf, mask_buf, meta_buf, scale_buf],
        grid=(128 * q_tiles, heads, 1),
        threadgroup=(128, 1, 1),
        template=[("BQ", Q_TILE), ("BK", K_TILE)],
        output_shapes=[(seq_len, heads, head_dim)],
        output_dtypes=[mx.bfloat16],
    )[0]

    if ranges:
        out_thd = _splice_dense_queries(out_thd, qt, kt, vt, ranges, scale)

    if DENSITY_SAMPLES is not None:
        DENSITY_SAMPLES.append(exact_mask.astype(mx.float32).mean())

    return out_thd[None]
