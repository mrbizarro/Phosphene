"""Qwen3-VL vision tower + multimodal positions for local Magic Prompt (MLX).

Ideogram 4.6's Magic Prompt is a Qwen3-VL-8B LoRA. In edit mode it is meant to
SEE the reference pictures: they enter the language model as vision tokens
(``<|vision_start|><|image_pad|>*N<|vision_end|>``) whose embeddings come from
the vision tower, with three extra "deepstack" feature sets added to the first
language-model layers and real 3D (t, h, w) MRoPE positions for the image
tokens. Before this module the PEFT path only told the model each picture's
aspect ratio, so an edit such as "turn this rough collage into one scene" was
answered blind.

The forward here is written for this repo from the published architecture
(``config.json``'s ``vision_config``):

* patch embed: a Conv3d whose stride equals its kernel, applied as one matmul
  on the flattened (C, T, ph, pw) patches ``_preprocess_qwen3vl_images`` emits;
* a learned 48x48 position table, bilinearly resampled to the patch grid;
* 2D rotary embedding on (row, col) inside the vision blocks;
* ``depth`` pre-norm blocks (LayerNorm, fused qkv with bias, tanh-GELU MLP),
  attention bounded to one picture at a time;
* a 2x2 spatial merger to the LM width, plus one merger per
  ``deepstack_visual_indexes`` block.

Weights load from either naming in the wild: the official checkpoint
(``visual.*`` / ``model.visual.*``, PyTorch Conv3d layout O,C,T,H,W) or an
``mlx_vlm`` conversion (``vision_tower.*``, channels-last O,T,H,W,C).
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Sequence

import mlx.core as mx
import mlx.nn as nn
import numpy as np

from .weights import ComponentStore, apply_linear_dict

VISION_PREFIXES = ("vision_tower.", "model.visual.", "visual.")
IMAGE_TOKEN_ID = 151655
VISION_START_TOKEN_ID = 151652
VISION_END_TOKEN_ID = 151653

# mx.fast.scaled_dot_product_attention has fused kernels for these head sizes;
# the vision tower's 72 is zero-padded up to 80 (padding q/k with zeros leaves
# every dot product unchanged and the padded v columns are sliced off).
_FUSED_HEAD_DIMS = (64, 80, 128)


@dataclass(frozen=True)
class VisionConfig:
    depth: int = 27
    hidden_size: int = 1152
    intermediate_size: int = 4304
    num_heads: int = 16
    in_channels: int = 3
    patch_size: int = 16
    temporal_patch_size: int = 2
    spatial_merge_size: int = 2
    out_hidden_size: int = 4096
    num_position_embeddings: int = 2304
    deepstack_visual_indexes: tuple[int, ...] = (8, 16, 24)
    layer_norm_eps: float = 1e-6

    @classmethod
    def from_dict(cls, raw: dict) -> "VisionConfig":
        vc = raw.get("vision_config", raw)
        return cls(
            depth=int(vc.get("depth", 27)),
            hidden_size=int(vc.get("hidden_size", 1152)),
            intermediate_size=int(vc.get("intermediate_size", 4304)),
            num_heads=int(vc.get("num_heads", 16)),
            in_channels=int(vc.get("in_channels", 3)),
            patch_size=int(vc.get("patch_size", 16)),
            temporal_patch_size=int(vc.get("temporal_patch_size", 2)),
            spatial_merge_size=int(vc.get("spatial_merge_size", 2)),
            out_hidden_size=int(vc.get("out_hidden_size", 4096)),
            num_position_embeddings=int(vc.get("num_position_embeddings", 2304)),
            deepstack_visual_indexes=tuple(int(i) for i in vc.get("deepstack_visual_indexes", (8, 16, 24))),
        )


def image_token_ids(raw_cfg: dict) -> tuple[int, int, int]:
    """``(image_pad, vision_start, vision_end)`` token ids from a Qwen3-VL config."""
    return (
        int(raw_cfg.get("image_token_id", IMAGE_TOKEN_ID)),
        int(raw_cfg.get("vision_start_token_id", VISION_START_TOKEN_ID)),
        int(raw_cfg.get("vision_end_token_id", VISION_END_TOKEN_ID)),
    )


def detect_vision_prefix(store: ComponentStore) -> str | None:
    for p in VISION_PREFIXES:
        if store.has(f"{p}patch_embed.proj.weight"):
            return p
    return None


def _merge_order_coords(h: int, w: int, m: int) -> tuple[np.ndarray, np.ndarray]:
    """(row, col) of every patch, in the 2x2-merge-block order the processor emits.

    Patches are laid out block by block (block row, block col) and, inside a
    block, row-major over the m x m cell -- so a plain reshape to
    ``(-1, m*m*hidden)`` later groups exactly one merge block per row.
    """
    br = np.arange(h // m)[:, None, None, None]
    bc = np.arange(w // m)[None, :, None, None]
    ir = np.arange(m)[None, None, :, None]
    ic = np.arange(m)[None, None, None, :]
    shape = (h // m, w // m, m, m)
    rows = np.broadcast_to(br * m + ir, shape).reshape(-1)
    cols = np.broadcast_to(bc * m + ic, shape).reshape(-1)
    return rows, cols


def _layer_norm(x: mx.array, w: mx.array, b: mx.array, eps: float) -> mx.array:
    return mx.fast.layer_norm(x, w, b, eps)


class _Merger:
    def __init__(self, store: ComponentStore, prefix: str, *, cfg: VisionConfig, postshuffle: bool, dtype: mx.Dtype) -> None:
        self.postshuffle = postshuffle
        self.group = cfg.hidden_size * cfg.spatial_merge_size ** 2
        self.eps = cfg.layer_norm_eps
        self.norm_w = store.get(f"{prefix}norm.weight").astype(dtype)
        self.norm_b = store.get(f"{prefix}norm.bias").astype(dtype)
        self.fc1 = apply_linear_dict(nn.Module(), store.load_linear_weights(f"{prefix}linear_fc1", compute_dtype=dtype))
        self.fc2 = apply_linear_dict(nn.Module(), store.load_linear_weights(f"{prefix}linear_fc2", compute_dtype=dtype))

    def __call__(self, x: mx.array) -> mx.array:
        if self.postshuffle:
            x = _layer_norm(x.reshape(-1, self.group), self.norm_w, self.norm_b, self.eps)
        else:
            x = _layer_norm(x, self.norm_w, self.norm_b, self.eps).reshape(-1, self.group)
        # The mergers use the exact (erf) GELU; only the blocks' MLP uses tanh.
        return self.fc2(nn.gelu(self.fc1(x)))


class VisionTower:
    """Qwen3-VL vision encoder: pixels -> (merged tokens, deepstack features)."""

    def __init__(self, cfg: VisionConfig, store: ComponentStore, prefix: str, *, dtype: mx.Dtype = mx.bfloat16) -> None:
        self.cfg = cfg
        self.dtype = dtype
        self.head_dim = cfg.hidden_size // cfg.num_heads
        eps = cfg.layer_norm_eps

        w = store.get(f"{prefix}patch_embed.proj.weight")
        if w.ndim == 5:
            # PyTorch Conv3d is (O, C, T, H, W); an mlx_vlm conversion stores
            # channels-last (O, T, H, W, C). The flattened patch vector is
            # ordered (C, T, ph, pw), so bring C to the front either way.
            if int(w.shape[-1]) == cfg.in_channels and int(w.shape[1]) != cfg.in_channels:
                w = w.transpose(0, 4, 1, 2, 3)
            w = w.reshape(int(w.shape[0]), -1)
        self.patch_w = w.astype(dtype)
        pb = store.get_optional(f"{prefix}patch_embed.proj.bias")
        self.patch_b = pb.astype(dtype) if pb is not None else None
        self.pos_table = store.get(f"{prefix}pos_embed.weight").astype(dtype)
        self.grid_side = int(round(cfg.num_position_embeddings ** 0.5))

        rot_dim = self.head_dim // 2
        self.inv_freq = (1.0 / (10000.0 ** (np.arange(0, rot_dim, 2, dtype=np.float32) / np.float32(rot_dim)))).astype(np.float32)

        def lin(key: str) -> nn.Module:
            return apply_linear_dict(nn.Module(), store.load_linear_weights(key, compute_dtype=dtype))

        self.blocks = []
        for i in range(cfg.depth):
            bp = f"{prefix}blocks.{i}."
            self.blocks.append({
                "n1w": store.get(f"{bp}norm1.weight").astype(dtype),
                "n1b": store.get(f"{bp}norm1.bias").astype(dtype),
                "n2w": store.get(f"{bp}norm2.weight").astype(dtype),
                "n2b": store.get(f"{bp}norm2.bias").astype(dtype),
                "qkv": lin(f"{bp}attn.qkv"),
                "proj": lin(f"{bp}attn.proj"),
                "fc1": lin(f"{bp}mlp.linear_fc1"),
                "fc2": lin(f"{bp}mlp.linear_fc2"),
            })
        self.eps = eps
        self.merger = _Merger(store, f"{prefix}merger.", cfg=cfg, postshuffle=False, dtype=dtype)
        self.deepstack = [
            _Merger(store, f"{prefix}deepstack_merger_list.{j}.", cfg=cfg, postshuffle=True, dtype=dtype)
            for j in range(len(cfg.deepstack_visual_indexes))
        ]

    # -- position helpers -------------------------------------------------
    def _pos_embed(self, t: int, h: int, w: int) -> mx.array:
        """Bilinear resample of the learned square table to an h x w patch grid."""
        s = self.grid_side
        hi = np.linspace(0.0, s - 1, h).astype(np.float32)
        wi = np.linspace(0.0, s - 1, w).astype(np.float32)
        h0 = hi.astype(np.int64)
        w0 = wi.astype(np.int64)
        h1 = np.minimum(h0 + 1, s - 1)
        w1 = np.minimum(w0 + 1, s - 1)
        dh = (hi - h0.astype(np.float32))[:, None]
        dw = (wi - w0.astype(np.float32))[None, :]
        corners = (
            (h0[:, None] * s + w0[None, :], (1 - dh) * (1 - dw)),
            (h0[:, None] * s + w1[None, :], (1 - dh) * dw),
            (h1[:, None] * s + w0[None, :], dh * (1 - dw)),
            (h1[:, None] * s + w1[None, :], dh * dw),
        )
        acc = None
        for idx, wt in corners:
            rows = self.pos_table[mx.array(idx.reshape(-1).astype(np.int32))]
            term = rows * mx.array(wt.reshape(-1, 1).astype(np.float32)).astype(self.dtype)
            acc = term if acc is None else acc + term
        m = self.cfg.spatial_merge_size
        d = int(acc.shape[-1])
        acc = acc.reshape(h // m, m, w // m, m, d).transpose(0, 2, 1, 3, 4).reshape(-1, d)
        return mx.tile(acc, (t, 1)) if t > 1 else acc

    def _rotary(self, t: int, h: int, w: int) -> tuple[mx.array, mx.array]:
        rows, cols = _merge_order_coords(h, w, self.cfg.spatial_merge_size)
        if t > 1:
            rows, cols = np.tile(rows, t), np.tile(cols, t)
        freqs = np.concatenate(
            [rows[:, None].astype(np.float32) * self.inv_freq[None, :], cols[:, None].astype(np.float32) * self.inv_freq[None, :]],
            axis=-1,
        )
        emb = np.concatenate([freqs, freqs], axis=-1)  # (N, head_dim)
        return mx.array(np.cos(emb)), mx.array(np.sin(emb))

    # -- forward ---------------------------------------------------------
    def _attention(self, blk: dict, x: mx.array, rope: list[tuple[mx.array, mx.array]], sizes: list[int]) -> mx.array:
        n = int(x.shape[0])
        heads, hd = self.cfg.num_heads, self.head_dim
        qkv = blk["qkv"](x).reshape(n, 3, heads, hd)
        outs = []
        start = 0
        target = next((d for d in _FUSED_HEAD_DIMS if hd <= d), hd)
        for (cos, sin), size in zip(rope, sizes):
            part = qkv[start:start + size]
            start += size
            q, k, v = part[:, 0], part[:, 1], part[:, 2]  # (size, heads, hd)
            c = cos[:, None, :]
            s_ = sin[:, None, :]
            q = (q * c + _rotate_half(q) * s_).astype(x.dtype)
            k = (k * c + _rotate_half(k) * s_).astype(x.dtype)
            q, k, v = (a.transpose(1, 0, 2)[None] for a in (q, k, v))  # (1, heads, size, hd)
            if target != hd:
                pad = [(0, 0), (0, 0), (0, 0), (0, target - hd)]
                q, k, v = mx.pad(q, pad), mx.pad(k, pad), mx.pad(v, pad)
            o = mx.fast.scaled_dot_product_attention(q, k, v, scale=hd ** -0.5)[..., :hd]
            outs.append(o[0].transpose(1, 0, 2).reshape(size, heads * hd))
        out = outs[0] if len(outs) == 1 else mx.concatenate(outs, axis=0)
        return blk["proj"](out)

    def __call__(self, pixel_values: mx.array, grids: Sequence[Sequence[int]]) -> tuple[mx.array, list[mx.array]]:
        grids = [(int(t), int(h), int(w)) for t, h, w in grids]
        x = pixel_values.astype(self.dtype) @ self.patch_w.T
        if self.patch_b is not None:
            x = x + self.patch_b
        x = x + mx.concatenate([self._pos_embed(*g) for g in grids], axis=0)
        rope = [self._rotary(*g) for g in grids]
        # Attention never crosses from one picture (or frame) to the next.
        sizes = []
        rope_per_seq = []
        for (t, h, w), r in zip(grids, rope):
            for f in range(t):
                sizes.append(h * w)
                rope_per_seq.append((r[0][f * h * w:(f + 1) * h * w], r[1][f * h * w:(f + 1) * h * w]))

        deep: list[mx.array] = []
        ds_index = {blk_i: j for j, blk_i in enumerate(self.cfg.deepstack_visual_indexes)}
        for i, blk in enumerate(self.blocks):
            x = x + self._attention(blk, _layer_norm(x, blk["n1w"], blk["n1b"], self.eps), rope_per_seq, sizes)
            y = _layer_norm(x, blk["n2w"], blk["n2b"], self.eps)
            x = x + blk["fc2"](nn.gelu_approx(blk["fc1"](y)))
            if i in ds_index:
                deep.append(self.deepstack[ds_index[i]](x))
            mx.eval(x, *deep)  # bounded graph: one block at a time
        return self.merger(x), deep


def _rotate_half(x: mx.array) -> mx.array:
    half = x.shape[-1] // 2
    return mx.concatenate([-x[..., half:], x[..., :half]], axis=-1)


def multimodal_positions(
    ids: Sequence[int],
    grids: Sequence[Sequence[int]],
    *,
    image_token_id: int,
    merge_size: int,
) -> tuple[np.ndarray, int]:
    """3D MRoPE positions ``(L, 3)`` for a prompt with image-pad runs, and the next position.

    Text tokens advance all three axes together. A picture of ``t x h x w``
    merged tokens starts where its first token would have sat as text and
    spreads over (t, row, col) from there; the text after it resumes one past
    the largest position the picture used. Generated tokens continue from the
    returned next position.
    """
    out = np.zeros((len(ids), 3), dtype=np.int64)
    nxt = 0
    gi = 0
    i = 0
    n = len(ids)
    while i < n:
        if ids[i] == image_token_id:
            if gi >= len(grids):
                raise ValueError("more image-pad runs than pictures")
            t, h, w = (int(v) for v in grids[gi])
            gi += 1
            gh, gw = h // merge_size, w // merge_size
            count = t * gh * gw
            if list(ids[i:i + count]) != [image_token_id] * count:
                raise ValueError(f"picture {gi} needs {count} image-pad tokens in a row")
            tt = np.repeat(np.arange(t), gh * gw)
            hh = np.tile(np.repeat(np.arange(gh), gw), t)
            ww = np.tile(np.arange(gw), t * gh)
            out[i:i + count] = np.stack([tt, hh, ww], axis=-1) + nxt
            nxt = nxt + max(t, gh, gw)
            i += count
        else:
            out[i] = nxt
            nxt += 1
            i += 1
    if gi != len(grids):
        raise ValueError(f"{len(grids)} pictures but {gi} image-pad runs in the prompt")
    return out, nxt
