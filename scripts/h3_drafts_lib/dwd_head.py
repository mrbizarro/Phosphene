"""Clean-room MLX implementation of the DWD windowed pixel decoder (SolH3DWDHead architecture)
for Lakonik/pi-H3 2-step & 4-step DWD adapters on Apple Silicon.

Written from scratch for Phosphene from the published architecture specification:
  - dwd_norm_out: LayerNorm(5376, affine=False, eps=1e-5) modulated by (scale, shift) = linear(silu(temb))
  - SolH3DWDHead:
      1. feature_expand: Linear(5376, 8192) -> 2x2 spatial expansion to (T, 2*h_tok, 2*w_tok, 2048)
      2. Per-5-latent-block global tokens: concat([register_tokens (4), zero_class_token (1)])
      3. 8 windowed transformer blocks (dim=2048, 32 heads x 64, RMSNorm, QK-RMSNorm, 3D window-local
         RoPE theta=100 dim=48 on token rows only, alternating unshifted / shifted (dt=2, ds=8)
         5x16x16 windows + overlapping native-block global tokens, SwiGLU FFN hidden=8192)
      4. Final LayerNorm(2048) + dual pixel projections:
           - first_frame_proj_out (768 = 3*1*16*16) for every 5th latent (t % 5 == 0)
           - proj_out (3072 = 3*4*16*16) for the other 4 latents per block
      5. ImageNet RGB denormalization (mean=(0.485, 0.456, 0.406), std=(0.229, 0.224, 0.225)) -> uint8
"""

from __future__ import annotations

import gc
import math
from pathlib import Path

import mlx.core as mx
import mlx.nn as nn
import numpy as np

PIXEL_MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32)
PIXEL_STD = np.array([0.229, 0.224, 0.225], dtype=np.float32)

NUM_HEADS = 32
HEAD_DIM = 64
DIM = NUM_HEADS * HEAD_DIM  # 2048
FFN_HIDDEN = DIM * 4        # 8192
NUM_BLOCKS = 8
BLOCK_T = 5                 # native latent frames per temporal block (17 video frames)
WINDOW_SP = 16              # spatial window size in 16px tokens
SHIFT_T = 2                 # odd-layer temporal window shift
SHIFT_SP = WINDOW_SP // 2   # odd-layer spatial window shift (8)
ROPE_THETA = 100.0
ROPE_DIM = 48               # 75% of HEAD_DIM
NORM_EPS = 1e-5
NUM_GLOBAL = 5              # 4 learned registers + 1 zero class token


def dwd_modulate(
    hidden_states: mx.array,
    temb: mx.array,
    timestep_indices: mx.array,
    weight: mx.array,
    bias: mx.array,
) -> mx.array:
    """Apply MiniMaxH3DWDAdaLayerNormOut: scale, shift = linear(silu(temb)).chunk(2)."""
    proj = nn.silu(temb.astype(mx.float32)) @ weight.astype(mx.float32).T + bias.astype(mx.float32)
    scale, shift = mx.split(proj, 2, axis=-1)
    normed = mx.fast.layer_norm(hidden_states.astype(mx.float32), None, None, NORM_EPS)
    return normed * (1.0 + scale[timestep_indices]) + shift[timestep_indices]


def _window_local_rope_tables(T: int, H: int, W: int, s: int, st: int, dtype: mx.Dtype) -> tuple[mx.array, mx.array]:
    """Build (1, T*H*W, 1, 24) cos/sin tables for 3D window-local RoPE (theta=100, dim=48)."""
    lt = ((np.arange(T, dtype=np.float32) + st) % BLOCK_T)
    ly = ((np.arange(H, dtype=np.float32) + s) % WINDOW_SP)
    lx = ((np.arange(W, dtype=np.float32) + s) % WINDOW_SP)

    tc = (lt + 0.5) / float(BLOCK_T) * 2.0 - 1.0
    yc = (ly + 0.5) / float(WINDOW_SP) * 2.0 - 1.0
    xc = (lx + 0.5) / float(WINDOW_SP) * 2.0 - 1.0

    gt, gy, gx = np.meshgrid(tc, yc, xc, indexing="ij")
    coords = np.stack([gt, gy, gx], axis=-1).reshape(1, -1, 3)

    exponents = np.arange(0, ROPE_DIM // 6, dtype=np.float32) * (6.0 / float(ROPE_DIM))
    inv_freq = 1.0 / (ROPE_THETA ** exponents)
    angles = (2.0 * math.pi) * coords[:, :, :, None] * inv_freq[None, None, None, :]
    angles = angles.reshape(1, T * H * W, 1, ROPE_DIM // 2).astype(np.float32)

    return mx.array(np.cos(angles)).astype(dtype), mx.array(np.sin(angles)).astype(dtype)


def _apply_rope_partial(x: mx.array, cos: mx.array, sin: mx.array) -> mx.array:
    """Apply rotary embedding to the first 48 channels of (1, N, H, 64)."""
    half = ROPE_DIM // 2
    x1 = x[..., :half]
    x2 = x[..., half : 2 * half]
    tail = x[..., 2 * half :]
    return mx.concatenate([x1 * cos - x2 * sin, x2 * cos + x1 * sin, tail], axis=-1)


def _build_geometry(T: int, H: int, W: int, shifted: bool, dtype: mx.Dtype) -> dict:
    """Precompute window padding, overlap indices, attention masks, and RoPE for one shift parity."""
    st, sp = (SHIFT_T, SHIFT_SP) if shifted else (0, 0)
    Tp = ((T + st + BLOCK_T - 1) // BLOCK_T) * BLOCK_T
    Hp = ((H + sp + WINDOW_SP - 1) // WINDOW_SP) * WINDOW_SP
    Wp = ((W + sp + WINDOW_SP - 1) // WINDOW_SP) * WINDOW_SP
    nt, nh, nw = Tp // BLOCK_T, Hp // WINDOW_SP, Wp // WINDOW_SP
    nb = (T + BLOCK_T - 1) // BLOCK_T

    valid = np.zeros((Tp, Hp, Wp), dtype=bool)
    valid[st : st + T, sp : sp + H, sp : sp + W] = True
    vw = (
        valid.reshape(nt, BLOCK_T, nh, WINDOW_SP, nw, WINDOW_SP)
        .transpose(0, 2, 4, 1, 3, 5)
        .reshape(nt, nh, nw, BLOCK_T * WINDOW_SP * WINDOW_SP)
    )
    pairs = []
    for j in range(nt):
        t0 = max(j * BLOCK_T - st, 0)
        t1 = min((j + 1) * BLOCK_T - st, T) - 1
        b0 = t0 // BLOCK_T
        b1 = max(t1, t0) // BLOCK_T
        pairs.append((b0, b1))
    gv = np.array([[True] * NUM_GLOBAL + [b1 != b0] * NUM_GLOBAL for b0, b1 in pairs], dtype=bool)
    gv = np.broadcast_to(gv[:, None, None, :], (nt, nh, nw, 2 * NUM_GLOBAL))
    w_mask = mx.array(np.concatenate([vw, gv], axis=-1).reshape(nt * nh * nw, 1, 1, -1))

    tok_v = (np.arange(nb * BLOCK_T).reshape(nb, BLOCK_T) < T)
    g_mask = mx.array(
        np.concatenate(
            [np.repeat(tok_v, H * W, axis=1), np.ones((nb, NUM_GLOBAL), dtype=bool)],
            axis=1,
        )[:, None, None, :]
    )

    cos, sin = _window_local_rope_tables(T, H, W, sp, st, dtype)
    return dict(
        T=T, H=H, W=W, Tp=Tp, Hp=Hp, Wp=Wp,
        nt=nt, nh=nh, nw=nw, nb=nb, st=st, sp=sp,
        pad_t_global=nb * BLOCK_T - T,
        pad_win=[(st, Tp - T - st), (sp, Hp - H - sp), (sp, Wp - W - sp), (0, 0), (0, 0)],
        g_blocks=mx.array(np.array(pairs, dtype=np.int32)),
        w_mask=w_mask,
        g_mask=g_mask,
        cos=cos,
        sin=sin,
    )


class CleanDWDBlock:
    """One SolH3DWDHead block executed cleanly in MLX."""

    def __init__(self, weights: dict[str, mx.array], idx: int, dtype: mx.Dtype):
        p = f"dwd_pixel_refiner.blocks.{idx}."
        self.norm1_w = weights[p + "norm1.weight"].astype(mx.float32)
        self.norm2_w = weights[p + "norm2.weight"].astype(mx.float32)
        self.scale1 = weights[p + "scale1"].astype(dtype)
        self.scale2 = weights[p + "scale2"].astype(dtype)
        self.qkv_w = weights[p + "attn.to_qkv.weight"].astype(dtype)
        self.qkv_b = weights[p + "attn.to_qkv.bias"].astype(dtype)
        self.out_w = weights[p + "attn.to_out.weight"].astype(dtype)
        self.out_b = weights[p + "attn.to_out.bias"].astype(dtype)
        self.ff_w1 = weights[p + "ff.w1.weight"].astype(dtype)
        self.ff_b1 = weights[p + "ff.w1.bias"].astype(dtype)
        self.ff_w2 = weights[p + "ff.w2.weight"].astype(dtype)
        self.ff_b2 = weights[p + "ff.w2.bias"].astype(dtype)
        self.dtype = dtype

    def _rms(self, x: mx.array, w: mx.array | None) -> mx.array:
        return mx.fast.rms_norm(x.astype(mx.float32), w, NORM_EPS).astype(self.dtype)

    def _ffn_chunked(self, x: mx.array, chunk: int = 32768) -> mx.array:
        n = x.shape[0]
        outs = []
        for start in range(0, n, chunk):
            xi = x[start : start + chunk]
            h = self._rms(xi, self.norm2_w) @ self.ff_w1.T + self.ff_b1
            half = h.shape[-1] // 2
            y = (nn.silu(h[..., :half]) * h[..., half:]) @ self.ff_w2.T + self.ff_b2
            outs.append(xi + y * self.scale2)
        return mx.concatenate(outs, axis=0) if len(outs) > 1 else outs[0]

    def __call__(self, x: mx.array, g: mx.array, geo: dict) -> tuple[mx.array, mx.array]:
        T, H, W = geo["T"], geo["H"], geo["W"]
        nb = geo["nb"]
        N = T * H * W
        scale = HEAD_DIM ** -0.5

        xg = mx.concatenate([x, g], axis=0)
        qkv = self._rms(xg, self.norm1_w) @ self.qkv_w.T + self.qkv_b
        qkv = qkv.reshape(-1, NUM_HEADS, 3, HEAD_DIM)
        q = self._rms(qkv[:, :, 0], None)
        k = self._rms(qkv[:, :, 1], None)
        v = qkv[:, :, 2]

        qx = _apply_rope_partial(q[:N][None], geo["cos"], geo["sin"])[0].reshape(T, H, W, NUM_HEADS, HEAD_DIM)
        kx = _apply_rope_partial(k[:N][None], geo["cos"], geo["sin"])[0].reshape(T, H, W, NUM_HEADS, HEAD_DIM)
        vx = v[:N].reshape(T, H, W, NUM_HEADS, HEAD_DIM)

        qg = q[N:].reshape(nb, NUM_GLOBAL, NUM_HEADS, HEAD_DIM)
        kg = k[N:].reshape(nb, NUM_GLOBAL, NUM_HEADS, HEAD_DIM)
        vg = v[N:].reshape(nb, NUM_GLOBAL, NUM_HEADS, HEAD_DIM)

        pad_tg = geo["pad_t_global"]
        if pad_tg > 0:
            kb = mx.pad(kx, [(0, pad_tg), (0, 0), (0, 0), (0, 0), (0, 0)])
            vb = mx.pad(vx, [(0, pad_tg), (0, 0), (0, 0), (0, 0), (0, 0)])
        else:
            kb, vb = kx, vx
        kb = kb.reshape(nb, BLOCK_T * H * W, NUM_HEADS, HEAD_DIM)
        vb = vb.reshape(nb, BLOCK_T * H * W, NUM_HEADS, HEAD_DIM)
        og = mx.fast.scaled_dot_product_attention(
            qg.transpose(0, 2, 1, 3),
            mx.concatenate([kb, kg], axis=1).transpose(0, 2, 1, 3),
            mx.concatenate([vb, vg], axis=1).transpose(0, 2, 1, 3),
            scale=scale,
            mask=geo["g_mask"],
        ).transpose(0, 2, 1, 3).reshape(nb * NUM_GLOBAL, DIM)

        nt, nh, nw = geo["nt"], geo["nh"], geo["nw"]
        pad_win = geo["pad_win"]

        def _to_win(arr: mx.array) -> mx.array:
            p = mx.pad(arr, pad_win)
            p = p.reshape(nt, BLOCK_T, nh, WINDOW_SP, nw, WINDOW_SP, NUM_HEADS, HEAD_DIM)
            return p.transpose(0, 2, 4, 6, 1, 3, 5, 7).reshape(
                nt * nh * nw, NUM_HEADS, BLOCK_T * WINDOW_SP * WINDOW_SP, HEAD_DIM
            )

        def _win_glob(garr: mx.array) -> mx.array:
            sel = garr[geo["g_blocks"]].reshape(nt, 1, 1, 2 * NUM_GLOBAL, NUM_HEADS, HEAD_DIM)
            sel = mx.broadcast_to(sel, (nt, nh, nw, 2 * NUM_GLOBAL, NUM_HEADS, HEAD_DIM))
            return sel.transpose(0, 1, 2, 4, 3, 5).reshape(nt * nh * nw, NUM_HEADS, 2 * NUM_GLOBAL, HEAD_DIM)

        ow = mx.fast.scaled_dot_product_attention(
            _to_win(qx),
            mx.concatenate([_to_win(kx), _win_glob(kg)], axis=2),
            mx.concatenate([_to_win(vx), _win_glob(vg)], axis=2),
            scale=scale,
            mask=geo["w_mask"],
        )
        ow = ow.reshape(nt, nh, nw, NUM_HEADS, BLOCK_T, WINDOW_SP, WINDOW_SP, HEAD_DIM)
        ow = ow.transpose(0, 4, 1, 5, 2, 6, 3, 7).reshape(geo["Tp"], geo["Hp"], geo["Wp"], DIM)
        st, sp = geo["st"], geo["sp"]
        ow = ow[st : st + T, sp : sp + H, sp : sp + W].reshape(N, DIM)

        x = x + (ow @ self.out_w.T + self.out_b) * self.scale1
        g = g + (og @ self.out_w.T + self.out_b) * self.scale1
        mx.eval(x, g)

        x = self._ffn_chunked(x)
        g = self._ffn_chunked(g)
        mx.eval(x, g)
        return x, g


class CleanSolH3DWDDecoder:
    """Load and execute the 8-block SolH3DWDHead pixel decoder directly from a pi-H3 DWD adapter."""

    def __init__(self, adapter_path: str | Path, dtype: mx.Dtype = mx.bfloat16):
        self.adapter_path = Path(adapter_path)
        self.dtype = dtype
        raw = mx.load(str(self.adapter_path))
        self.expand_w = raw["dwd_pixel_refiner.feature_expand.weight"].astype(dtype)
        self.expand_b = raw["dwd_pixel_refiner.feature_expand.bias"].astype(dtype)
        self.register_tokens = raw["dwd_pixel_refiner.register_tokens"].astype(dtype)
        self.blocks = [CleanDWDBlock(raw, i, dtype) for i in range(NUM_BLOCKS)]
        self.norm_out_w = raw["dwd_pixel_refiner.norm_out.weight"].astype(mx.float32)
        self.norm_out_b = raw["dwd_pixel_refiner.norm_out.bias"].astype(mx.float32)
        self.proj_out_w = raw["dwd_pixel_refiner.proj_out.weight"].astype(dtype)
        self.proj_out_b = raw["dwd_pixel_refiner.proj_out.bias"].astype(dtype)
        self.first_out_w = raw["dwd_pixel_refiner.first_frame_proj_out.weight"].astype(dtype)
        self.first_out_b = raw["dwd_pixel_refiner.first_frame_proj_out.bias"].astype(dtype)
        del raw
        gc.collect()
        mx.clear_cache()

    def decode(self, features: mx.array, token_grid: tuple[int, int, int], target_frames: int) -> np.ndarray:
        """Decode (1, T*h_tok*w_tok, 5376) post-dwd_norm_out features into (F, H_px, W_px, 3) uint8 RGB."""
        T, h_tok, w_tok = token_grid
        H, W = h_tok * 2, w_tok * 2

        f2d = features[0].astype(self.dtype)
        x = (f2d @ self.expand_w.T + self.expand_b).reshape(T, h_tok, w_tok, 2, 2, DIM)
        x = x.transpose(0, 1, 3, 2, 4, 5).reshape(T * H * W, DIM)

        nb = (T + BLOCK_T - 1) // BLOCK_T
        g_single = mx.concatenate([self.register_tokens[0], mx.zeros((1, DIM), dtype=self.dtype)], axis=0)
        g = mx.broadcast_to(g_single[None, :, :], (nb, NUM_GLOBAL, DIM)).reshape(nb * NUM_GLOBAL, DIM)
        mx.eval(x, g)

        geos = {
            False: _build_geometry(T, H, W, False, self.dtype),
            True: _build_geometry(T, H, W, True, self.dtype),
        }
        for idx, blk in enumerate(self.blocks):
            x, g = blk(x, g, geos[(idx % 2) == 1])

        x_norm = mx.fast.layer_norm(x.astype(mx.float32), self.norm_out_w, self.norm_out_b, NORM_EPS).astype(self.dtype)
        x4 = x_norm.reshape(T, H, W, DIM)
        mx.eval(x4)

        frame_chunks = []
        for start in range(0, T, BLOCK_T):
            chunk = x4[start : min(start + BLOCK_T, T)]
            tc = chunk.shape[0]
            p0 = chunk[0] @ self.first_out_w.T + self.first_out_b
            p0 = p0.reshape(H, W, 3, 1, 16, 16).transpose(3, 0, 4, 1, 5, 2).reshape(1, H * 16, W * 16, 3)
            mx.eval(p0)
            frame_chunks.append(np.array(p0.astype(mx.float32)))
            if tc > 1:
                pr = chunk[1:] @ self.proj_out_w.T + self.proj_out_b
                pr = pr.reshape(tc - 1, H, W, 3, 4, 16, 16).transpose(0, 4, 1, 5, 2, 6, 3).reshape(
                    (tc - 1) * 4, H * 16, W * 16, 3
                )
                mx.eval(pr)
                frame_chunks.append(np.array(pr.astype(mx.float32)))

        rgb_norm = np.concatenate(frame_chunks, axis=0)[:target_frames]
        rgb = np.clip(rgb_norm * PIXEL_STD + PIXEL_MEAN, 0.0, 1.0)
        return (rgb * 255.0 + 0.5).astype(np.uint8)
