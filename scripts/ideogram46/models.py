"""Pure-MLX Ideogram 4.6 Dev model definitions (Phosphene implementation).

Implements from first principles (no PyTorch import at runtime):
  - MT19937 Box-Muller seeded Gaussian RNG matching PyTorch CPU generator.
  - Resolution-aware LogitNormalSchedule (float64 Acklam ndtri + expit) and
    CFG-free 12-step Euler flow-matching sampler (V4_6_TURBO_12).
  - Qwen3-VL-8B-Instruct text encoder (36 layers, GQA 32/8, QK-RMSNorm,
    interleaved MRoPE, 13-layer tap concatenation in (B, L, H, 13) order)
    with resident and single-layer disk-streaming modes.
  - Ideogram 4.6 single-stream DiT (34 layers, dim 4608, 18 heads x 256,
    QK-RMSNorm, float32-inv_freq 3D interleaved MRoPE, SwiGLU MLP, AdaLN
    modulation, text + 4x4-patched reference + 2x2-patched output tokens)
    with resident and single-block disk-streaming modes.
  - Flux2 KL Autoencoder (both encoder for reference conditioning and decoder
    for output pixels, auto-detecting NCHW vs NHWC conv layouts and quantized
    mid-block attention).
"""
from __future__ import annotations

import gc
import hashlib
import json
import math
import os
from collections import OrderedDict
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Sequence

import mlx.core as mx
import mlx.nn as nn
import numpy as np
from PIL import Image

from . import pins
from .caption import verify_prompt_text
from .snapback import apply_snapback
from .weights import ComponentStore, apply_linear_dict, detect_checkpoint_layout

# ---------------------------------------------------------------------------
# Constants (matching official Ideogram 4.6 Dev spec)
# ---------------------------------------------------------------------------

SEQUENCE_PADDING_INDICATOR = -1
OUTPUT_IMAGE_INDICATOR = 2
LLM_TOKEN_INDICATOR = 3
INPUT_IMAGE_LATENT_INDICATOR = 5
IMAGE_POSITION_OFFSET = 65536
QWEN3_VL_ACTIVATION_LAYERS = (0, 3, 6, 9, 12, 15, 18, 21, 24, 27, 30, 33, 35)

LATENT_SHIFT: tuple[float, ...] = (
    0.01984364, 0.10149707, 0.29689495, 0.27188619, -0.21445648, -0.15979549,
    0.05021099, -0.15083604, -0.15360136, -0.20131799, 0.01922352, 0.0622626,
    0.10140969, -0.06739428, 0.3758261, -0.233712, 0.35164491, -0.02590912,
    -0.0271935, -0.10833897, -0.1476848, -0.01130957, -0.2298372, 0.23526423,
    -0.10893522, 0.11957631, 0.04047799, 0.3134589, -0.17225064, -0.18646109,
    -0.34691978, -0.03571246, 0.02583857, 0.10190072, 0.28402294, 0.26952152,
    -0.21634675, -0.17938656, 0.04358909, -0.15007621, -0.1548502, -0.18971131,
    0.02710861, 0.05609494, 0.10697846, -0.06854968, 0.38167698, -0.24269937,
    0.35705471, -0.03063305, -0.02946109, -0.11244286, -0.14336038, -0.01362137,
    -0.21863696, 0.23228983, -0.11739769, 0.11693044, 0.02563311, 0.31356594,
    -0.17420591, -0.19006285, -0.34905377, -0.04025005, 0.01924137, 0.07652984,
    0.2995608, 0.2628057, -0.22011674, -0.12715361, 0.04879879, -0.14075719,
    -0.15935895, -0.2123584, 0.01974813, 0.05523547, 0.10011992, -0.06428964,
    0.37781868, -0.21491644, 0.34254215, -0.03153528, -0.0310082, -0.10761415,
    -0.14730405, -0.02475182, -0.2285588, 0.2515081, -0.10445128, 0.12446,
    0.07062869, 0.30880162, -0.18016875, -0.18869164, -0.34533499, -0.0129177,
    0.02578168, 0.07993659, 0.28642181, 0.26038408, -0.22459419, -0.14820155,
    0.04059549, -0.14043529, -0.16111187, -0.2020305, 0.02602069, 0.04852717,
    0.10432153, -0.06309942, 0.38402443, -0.22397003, 0.34814481, -0.03774432,
    -0.03381438, -0.11245691, -0.14128767, -0.02853208, -0.21752016, 0.24872463,
    -0.11399775, 0.1222687, 0.05620835, 0.309178, -0.18065738, -0.19401479,
    -0.34495114, -0.01760592,
)

LATENT_SCALE: tuple[float, ...] = (
    1.63933691, 1.70204478, 1.73642566, 1.90004803, 1.6675316, 1.69059584,
    1.56853198, 1.62314944, 1.89106626, 1.58086668, 1.60822129, 1.60962993,
    1.63322129, 1.56074359, 1.73419528, 1.7919265, 1.64040632, 1.66802808,
    1.60390303, 1.75480492, 1.63187587, 1.64334594, 1.61722884, 1.60146046,
    1.63459219, 1.55291476, 1.68771497, 1.68415657, 1.78966054, 1.66631641,
    1.65626686, 1.65976433, 1.63487607, 1.69513249, 1.72933756, 1.91310663,
    1.67035057, 1.72286863, 1.56719251, 1.61934825, 1.88628859, 1.56911539,
    1.59455129, 1.60829869, 1.62470611, 1.56052853, 1.73677003, 1.77563606,
    1.63732541, 1.66370527, 1.59508952, 1.75153949, 1.63029275, 1.64517667,
    1.61659342, 1.59722044, 1.64103121, 1.5408531, 1.68610394, 1.67772755,
    1.78998563, 1.66621713, 1.65458955, 1.66041308, 1.64710857, 1.68163503,
    1.74000294, 1.92784786, 1.67411194, 1.67395548, 1.57406532, 1.62199356,
    1.87618195, 1.5584375, 1.57438785, 1.61711053, 1.63094305, 1.55644029,
    1.73124302, 1.80666627, 1.6463621, 1.65932006, 1.60816188, 1.75682671,
    1.64695873, 1.63121722, 1.61380832, 1.60478651, 1.63396035, 1.53505068,
    1.65534289, 1.67132281, 1.80317197, 1.6767314, 1.65700938, 1.68426259,
    1.65339716, 1.67540638, 1.73298504, 1.94067348, 1.67893609, 1.70635117,
    1.5730906, 1.61928553, 1.87148809, 1.56244866, 1.56697152, 1.61584394,
    1.62759496, 1.55480378, 1.73484107, 1.79055143, 1.64688773, 1.66121492,
    1.60135887, 1.75254572, 1.64798332, 1.62989921, 1.61381592, 1.60792883,
    1.63939668, 1.53075757, 1.65371318, 1.66801185, 1.80029087, 1.67591476,
    1.65655173, 1.68533454,
)

# ---------------------------------------------------------------------------
# Seeded Gaussian RNG (MT19937 Box-Muller matching PyTorch CPU)
# ---------------------------------------------------------------------------

_TWO_PI = 2.0 * math.pi
_FLT_EPS = float(np.finfo(np.float32).eps)


def seeded_randn(shape: tuple[int, ...], seed: int) -> np.ndarray:
    """Generate float32 standard-normal noise matching ``torch.manual_seed(seed)``."""
    n = int(math.prod(shape))
    s = int(seed) & 0xFFFFFFFF
    mt = [0] * 624
    mt[0] = s
    for i in range(1, 624):
        mt[i] = (1812433253 * (mt[i - 1] ^ (mt[i - 1] >> 30)) + i) & 0xFFFFFFFF
    idx = 624

    def next_u32() -> int:
        nonlocal idx
        if idx >= 624:
            for k in range(624):
                y = (mt[k] & 0x80000000) | (mt[(k + 1) % 624] & 0x7FFFFFFF)
                mt[k] = mt[(k + 397) % 624] ^ (y >> 1) ^ (0x9908B0DF if (y & 1) else 0)
            idx = 0
        y = mt[idx]
        idx += 1
        y ^= y >> 11
        y ^= (y << 7) & 0x9D2C5680
        y ^= (y << 15) & 0xEFC60000
        y ^= y >> 18
        return y

    count = n + (n & 1)
    u = np.empty(count, dtype=np.float32)
    scale = np.float32(1.0 / (1 << 24))
    for i in range(count):
        u[i] = np.float32(1.0) - np.float32(next_u32() & 0xFFFFFF) * scale
    u1 = np.maximum(u[0::2], _FLT_EPS)
    u2 = u[1::2]
    r = np.sqrt(-2.0 * np.log(u1.astype(np.float64))).astype(np.float32)
    theta = (_TWO_PI * u2.astype(np.float64)).astype(np.float32)
    out = np.empty(count, dtype=np.float32)
    out[0::2] = r * np.cos(theta)
    out[1::2] = r * np.sin(theta)
    return out[:n].reshape(shape)


# ---------------------------------------------------------------------------
# Resolution-aware Logit-Normal Schedule (no torch / scipy required)
# ---------------------------------------------------------------------------


def _ndtri_scalar(p: float) -> float:
    """Inverse standard normal CDF (Acklam rational approximation, <1.15e-9 error)."""
    if p <= 0.0:
        return -math.inf
    if p >= 1.0:
        return math.inf
    a = (
        -3.969683028665376e+01,
        2.209460984245205e+02,
        -2.759285104469687e+02,
        1.383577518672690e+02,
        -3.066479806614716e+01,
        2.506628277459239e+00,
    )
    b = (
        -5.447609879822406e+01,
        1.615858368580409e+02,
        -1.556989798598866e+02,
        6.680131188771972e+01,
        -1.328068155288572e+01,
    )
    c = (
        -7.784894002430293e-03,
        -3.223964580411365e-01,
        -2.400758277161838e+00,
        -2.549732539343734e+00,
        4.374664141464968e+00,
        2.938163982698783e+00,
    )
    d = (
        7.784695709041462e-03,
        3.224671290700398e-01,
        2.445134137142996e+00,
        3.754408661907416e+00,
    )
    plow = 0.02425
    phigh = 1.0 - plow
    if p < plow:
        q = math.sqrt(-2.0 * math.log(p))
        return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / (
            (((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1.0
        )
    if p <= phigh:
        q = p - 0.5
        r = q * q
        return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (
            (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r) + 1.0
        )
    q = math.sqrt(-2.0 * math.log(1.0 - p))
    return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / (
        (((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1.0
    )


@dataclass(frozen=True)
class LogitNormalSchedule:
    mean: float
    std: float = pins.DEFAULT_STD
    logsnr_min: float = pins.LOGSNR_MIN
    logsnr_max: float = pins.LOGSNR_MAX

    def eval_scalar(self, u: float) -> float:
        t_min = 1.0 / (1.0 + math.exp(0.5 * self.logsnr_max))
        t_max = 1.0 / (1.0 + math.exp(0.5 * self.logsnr_min))
        if u <= 0.0:
            t_ = 1.0
        elif u >= 1.0:
            t_ = 0.0
        else:
            y = self.mean + self.std * _ndtri_scalar(float(u))
            if y >= 0.0:
                expit = 1.0 / (1.0 + math.exp(-y))
            else:
                ey = math.exp(y)
                expit = ey / (1.0 + ey)
            t_ = 1.0 - expit
        return float(np.float32(max(t_min, min(t_max, t_))))

    def step_pairs(self, num_steps: int) -> list[tuple[float, float]]:
        """Return ``[(t_val, s_val), ...]`` from pure noise (t~0) to clean image (t~1)."""
        intervals = np.linspace(0.0, 1.0, int(num_steps) + 1, dtype=np.float32)
        pairs: list[tuple[float, float]] = []
        for i in range(int(num_steps) - 1, -1, -1):
            t_val = self.eval_scalar(float(intervals[i + 1]))
            s_val = self.eval_scalar(float(intervals[i]))
            pairs.append((t_val, s_val))
        return pairs


def schedule_for_resolution(
    height: int,
    width: int,
    *,
    mu: float = pins.DEFAULT_MU,
    std: float = pins.DEFAULT_STD,
    alpha: float = pins.DEFAULT_ALPHA,
    known_resolution: tuple[int, int] = pins.KNOWN_RESOLUTION,
) -> LogitNormalSchedule:
    num_pixels = float(height * width)
    known_pixels = float(known_resolution[0] * known_resolution[1])
    mean = float(mu) + float(alpha) * math.log(num_pixels / known_pixels)
    return LogitNormalSchedule(mean=mean, std=float(std))


# ---------------------------------------------------------------------------
# Shared math helpers (MRoPE, RMSNorm, Embeddings)
# ---------------------------------------------------------------------------


def _rotate_half(x: mx.array) -> mx.array:
    half = x.shape[-1] // 2
    return mx.concatenate([-x[..., half:], x[..., :half]], axis=-1)


def _apply_rotary_pos_emb(
    q: mx.array,
    k: mx.array,
    cos: mx.array,
    sin: mx.array,
) -> tuple[mx.array, mx.array]:
    # q, k: (B, H, L, D); cos, sin: (B, L, D)
    c = cos[:, None, :, :]
    s = sin[:, None, :, :]
    return (q * c) + (_rotate_half(q) * s), (k * c) + (_rotate_half(k) * s)


def compute_mrope_cos_sin(
    position_ids: np.ndarray,
    *,
    head_dim: int,
    base: float = 5_000_000.0,
    mrope_section: tuple[int, int, int] = (24, 20, 20),
    dtype: mx.Dtype = mx.bfloat16,
) -> tuple[mx.array, mx.array]:
    """Compute interleaved 3D MRoPE cos/sin in float32 (exact even at offset 65536+).

    ``position_ids`` has shape ``(B, L, 3)`` (int64/int32).
    """
    pos = np.asarray(position_ids, dtype=np.float64)
    assert pos.ndim == 3 and pos.shape[-1] == 3
    inv_freq = 1.0 / (float(base) ** (np.arange(0, head_dim, 2, dtype=np.float64) / float(head_dim)))
    # (3, B, L, head_dim // 2)
    freqs_t = pos[..., 0:1] * inv_freq[None, None, :]
    freqs_h = pos[..., 1:2] * inv_freq[None, None, :]
    freqs_w = pos[..., 2:3] * inv_freq[None, None, :]

    out = freqs_t.copy()
    idx_h = np.arange(1, int(mrope_section[1]) * 3, 3)
    idx_w = np.arange(2, int(mrope_section[2]) * 3, 3)
    out[..., idx_h] = freqs_h[..., idx_h]
    out[..., idx_w] = freqs_w[..., idx_w]

    emb = np.concatenate([out, out], axis=-1).astype(np.float32)
    cos = mx.array(np.cos(emb)).astype(dtype)
    sin = mx.array(np.sin(emb)).astype(dtype)
    return cos, sin


def _load_embedding(store: ComponentStore, prefix: str, *, compute_dtype: mx.Dtype = mx.bfloat16) -> nn.Module:
    if store.is_quantized_mlx(prefix):
        qw = store.get(f"{prefix}.weight")
        qs = store.get(f"{prefix}.scales")
        qb = store.get(f"{prefix}.biases")
        group_size = 64
        dims = int(qs.shape[-1]) * group_size
        num_emb = int(qw.shape[0])
        bits = max(2, int(round(int(qw.shape[-1]) * 32 / max(1, dims))))
        emb = nn.QuantizedEmbedding(num_emb, dims, group_size=group_size, bits=bits)
        emb.weight = qw
        emb.scales = qs
        emb.biases = qb
        return emb
    w = store.get(f"{prefix}.weight").astype(compute_dtype)
    emb = nn.Embedding(int(w.shape[0]), int(w.shape[1]))
    emb.weight = w
    return emb


def _rms_norm(x: mx.array, weight: mx.array, eps: float, *, use_fast: bool = True) -> mx.array:
    if use_fast:
        return mx.fast.rms_norm(x, weight, eps)
    xf = x.astype(mx.float32)
    inv = mx.rsqrt(mx.mean(xf * xf, axis=-1, keepdims=True) + float(eps))
    return (xf * inv).astype(x.dtype) * weight


_SDPA_SCORE_BUDGET = 4096 * 4096  # ~0.60 GiB per 18-head bf16 score slice


def _sdpa(
    q: mx.array,
    k: mx.array,
    v: mx.array,
    *,
    scale: float,
    mask: str | None = None,
    use_fast: bool = True,
    allow_eval: bool = True,
) -> mx.array:
    B, H, Lq, D = q.shape
    Lk = int(k.shape[2])
    if use_fast:
        # MLX 0.31.1 fast SDPA falls back to materializing the full (B, H, Lq, Lk)
        # score matrix when head_dim=256 (37.8 GiB at 3840x2160!). Because softmax
        # is independent per query row, chunking along Q keeps the score matrix
        # <= ~0.60 GiB with exact mathematical equality (0.0 diff).
        if mask is None and allow_eval and int(D) > 128 and int(Lq) * Lk > _SDPA_SCORE_BUDGET:
            q_chunk = max(256, min(2048, _SDPA_SCORE_BUDGET // max(1, Lk)))
            outs: list[mx.array] = []
            for qs in range(0, int(Lq), q_chunk):
                qc = q[:, :, qs : qs + q_chunk, :]
                oc = mx.fast.scaled_dot_product_attention(qc, k, v, scale=scale, mask=None)
                mx.eval(oc)
                outs.append(oc)
            return mx.concatenate(outs, axis=2)
        return mx.fast.scaled_dot_product_attention(q, k, v, scale=scale, mask=mask)
    # Reference pure-MLX scaled dot-product attention (supports GQA)
    Hkv = k.shape[1]
    if Hkv != H:
        rep = H // Hkv
        k = mx.repeat(k, rep, axis=1)
        v = mx.repeat(v, rep, axis=1)
    scores = mx.matmul(q.astype(mx.float32), mx.transpose(k.astype(mx.float32), (0, 1, 3, 2))) * float(scale)
    if mask == "causal" and Lq > 1:
        Lk = k.shape[2]
        qi = mx.arange(Lq)[:, None]
        ki = mx.arange(Lk)[None, :]
        causal = ki <= (qi + (Lk - Lq))
        scores = mx.where(causal[None, None, :, :], scores, mx.array(-1e9, dtype=mx.float32))
    probs = mx.softmax(scores, axis=-1).astype(v.dtype)
    return mx.matmul(probs, v)


def _apply_1d_rope(
    q: mx.array,
    k: mx.array,
    cos: mx.array,
    sin: mx.array,
    *,
    head_dim: int,
    base: float,
    use_fast_rope: bool = False,
) -> tuple[mx.array, mx.array]:
    if use_fast_rope and hasattr(mx.fast, "rope"):
        return (
            mx.fast.rope(q, head_dim, traditional=False, base=float(base), scale=1.0, offset=0),
            mx.fast.rope(k, head_dim, traditional=False, base=float(base), scale=1.0, offset=0),
        )
    return _apply_rotary_pos_emb(q, k, cos, sin)


# ---------------------------------------------------------------------------
# 1. Qwen3-VL-8B Text Encoder (text-only forward + 13-layer tap)
# ---------------------------------------------------------------------------


@dataclass
class Qwen3VLTextConfig:
    vocab_size: int = 151936
    hidden_size: int = 4096
    intermediate_size: int = 12288
    num_hidden_layers: int = 36
    num_attention_heads: int = 32
    num_key_value_heads: int = 8
    head_dim: int = 128
    rms_norm_eps: float = 1e-6
    rope_theta: float = 5_000_000.0
    mrope_section: tuple[int, int, int] = (24, 20, 20)

    @classmethod
    def from_json(cls, path: Path) -> "Qwen3VLTextConfig":
        raw = json.loads(path.read_text(encoding="utf-8"))
        tc = raw.get("text_config", raw)
        rp = tc.get("rope_parameters") or tc.get("rope_scaling") or {}
        sec = rp.get("mrope_section", [24, 20, 20])
        return cls(
            vocab_size=int(tc.get("vocab_size", 151936)),
            hidden_size=int(tc.get("hidden_size", 4096)),
            intermediate_size=int(tc.get("intermediate_size", 12288)),
            num_hidden_layers=int(tc.get("num_hidden_layers", 36)),
            num_attention_heads=int(tc.get("num_attention_heads", 32)),
            num_key_value_heads=int(tc.get("num_key_value_heads", 8)),
            head_dim=int(tc.get("head_dim", 128)),
            rms_norm_eps=float(tc.get("rms_norm_eps", 1e-6)),
            rope_theta=float(rp.get("rope_theta", tc.get("rope_theta", 5_000_000.0))),
            mrope_section=(int(sec[0]), int(sec[1]), int(sec[2])),
        )


class Qwen3VLTextLayer(nn.Module):
    def __init__(
        self,
        cfg: Qwen3VLTextConfig,
        store: ComponentStore,
        prefix: str,
        *,
        compute_dtype: mx.Dtype = mx.bfloat16,
        quantize_bits: int | None = None,
        use_fast_kernels: bool = True,
        use_fast_rope: bool = False,
    ) -> None:
        super().__init__()
        self.num_heads = cfg.num_attention_heads
        self.num_kv_heads = cfg.num_key_value_heads
        self.head_dim = cfg.head_dim
        self.eps = cfg.rms_norm_eps
        self.rope_theta = cfg.rope_theta
        self.scale = 1.0 / math.sqrt(float(cfg.head_dim))
        self.use_fast_kernels = bool(use_fast_kernels)
        self.use_fast_rope = bool(use_fast_rope)

        self.input_layernorm_w = store.get(f"{prefix}.input_layernorm.weight").astype(compute_dtype)
        self.post_attention_layernorm_w = store.get(f"{prefix}.post_attention_layernorm.weight").astype(compute_dtype)
        self.q_norm_w = store.get(f"{prefix}.self_attn.q_norm.weight").astype(compute_dtype)
        self.k_norm_w = store.get(f"{prefix}.self_attn.k_norm.weight").astype(compute_dtype)

        kw = dict(compute_dtype=compute_dtype, quantize_bits=quantize_bits)
        self.q_proj = apply_linear_dict(self, store.load_linear_weights(f"{prefix}.self_attn.q_proj", **kw))
        self.k_proj = apply_linear_dict(self, store.load_linear_weights(f"{prefix}.self_attn.k_proj", **kw))
        self.v_proj = apply_linear_dict(self, store.load_linear_weights(f"{prefix}.self_attn.v_proj", **kw))
        self.o_proj = apply_linear_dict(self, store.load_linear_weights(f"{prefix}.self_attn.o_proj", **kw))
        self.gate_proj = apply_linear_dict(self, store.load_linear_weights(f"{prefix}.mlp.gate_proj", **kw))
        self.up_proj = apply_linear_dict(self, store.load_linear_weights(f"{prefix}.mlp.up_proj", **kw))
        self.down_proj = apply_linear_dict(self, store.load_linear_weights(f"{prefix}.mlp.down_proj", **kw))

    def __call__(self, x: mx.array, cos: mx.array, sin: mx.array) -> mx.array:
        B, L, _ = x.shape
        fk = self.use_fast_kernels
        h = _rms_norm(x, self.input_layernorm_w, self.eps, use_fast=fk)
        q = self.q_proj(h).reshape(B, L, self.num_heads, self.head_dim)
        k = self.k_proj(h).reshape(B, L, self.num_kv_heads, self.head_dim)
        v = self.v_proj(h).reshape(B, L, self.num_kv_heads, self.head_dim)

        q = _rms_norm(q, self.q_norm_w, self.eps, use_fast=fk).transpose(0, 2, 1, 3)
        k = _rms_norm(k, self.k_norm_w, self.eps, use_fast=fk).transpose(0, 2, 1, 3)
        v = v.transpose(0, 2, 1, 3)

        q, k = _apply_1d_rope(
            q, k, cos, sin,
            head_dim=self.head_dim,
            base=self.rope_theta,
            use_fast_rope=self.use_fast_rope,
        )
        attn = _sdpa(q, k, v, scale=self.scale, mask="causal", use_fast=fk)
        attn = attn.transpose(0, 2, 1, 3).reshape(B, L, self.num_heads * self.head_dim)
        x = x + self.o_proj(attn)

        m = _rms_norm(x, self.post_attention_layernorm_w, self.eps, use_fast=fk)
        x = x + self.down_proj(nn.silu(self.gate_proj(m)) * self.up_proj(m))
        return x


class Qwen3VLTextEncoder:
    """Runs Qwen3-VL text encoder and extracts concatenated 13-layer features."""

    def __init__(
        self,
        te_dir: Path,
        *,
        stream_layers: bool = True,
        compute_dtype: mx.Dtype = mx.bfloat16,
        quantize_bits: int | None = None,
        use_fast_kernels: bool = True,
        use_fast_rope: bool = False,
    ) -> None:
        self.te_dir = Path(te_dir)
        self.cfg = Qwen3VLTextConfig.from_json(self.te_dir / "config.json")
        self.store = ComponentStore(self.te_dir)
        self.stream_layers = stream_layers
        self.compute_dtype = compute_dtype
        self.quantize_bits = quantize_bits
        self.use_fast_kernels = bool(use_fast_kernels)
        self.use_fast_rope = bool(use_fast_rope)
        self.prefix = self._detect_prefix()
        self._embed_tokens: nn.Module | None = None
        self._layers: list[Qwen3VLTextLayer] | None = None

    def _detect_prefix(self) -> str:
        for cand in ("", "language_model.", "model.language_model."):
            if self.store.has(f"{cand}embed_tokens.weight"):
                return cand
        raise KeyError(f"Could not find embed_tokens.weight in {self.te_dir}")

    def _ensure_loaded(self) -> None:
        if self._embed_tokens is None:
            self._embed_tokens = _load_embedding(
                self.store, f"{self.prefix}embed_tokens", compute_dtype=self.compute_dtype
            )
            mx.eval(self._embed_tokens.parameters())
        if not self.stream_layers and self._layers is None:
            layers = []
            for i in range(self.cfg.num_hidden_layers):
                layer = Qwen3VLTextLayer(
                    self.cfg,
                    self.store,
                    f"{self.prefix}layers.{i}",
                    compute_dtype=self.compute_dtype,
                    quantize_bits=self.quantize_bits,
                    use_fast_kernels=self.use_fast_kernels,
                    use_fast_rope=self.use_fast_rope,
                )
                mx.eval(layer.parameters())
                layers.append(layer)
            self._layers = layers

    def encode_tokens(self, token_ids: np.ndarray) -> mx.array:
        """Encode ``token_ids`` of shape ``(1, L_text)`` -> ``(1, L_text, 4096 * 13)`` float32."""
        self._ensure_loaded()
        assert self._embed_tokens is not None
        ids_mx = mx.array(np.asarray(token_ids, dtype=np.int32))
        B, L = ids_mx.shape
        pos_1d = np.arange(L, dtype=np.int64)[None, :, None]
        pos_3d = np.repeat(pos_1d, 3, axis=-1)
        pos_3d = np.repeat(pos_3d, B, axis=0)
        cos, sin = compute_mrope_cos_sin(
            pos_3d,
            head_dim=self.cfg.head_dim,
            base=self.cfg.rope_theta,
            mrope_section=self.cfg.mrope_section,
            dtype=self.compute_dtype,
        )

        hidden = self._embed_tokens(ids_mx).astype(self.compute_dtype)
        mx.eval(hidden)

        tap_set = set(QWEN3_VL_ACTIVATION_LAYERS)
        captured: dict[int, mx.array] = {}
        for i in range(self.cfg.num_hidden_layers):
            if self.stream_layers:
                layer = Qwen3VLTextLayer(
                    self.cfg,
                    self.store,
                    f"{self.prefix}layers.{i}",
                    compute_dtype=self.compute_dtype,
                    quantize_bits=self.quantize_bits,
                    use_fast_kernels=self.use_fast_kernels,
                    use_fast_rope=self.use_fast_rope,
                )
                hidden = layer(hidden, cos, sin)
                mx.eval(hidden)
                del layer
                if i % 6 == 5:
                    mx.clear_cache()
            else:
                assert self._layers is not None
                hidden = self._layers[i](hidden, cos, sin)
                mx.eval(hidden)
            if i in tap_set:
                captured[i] = hidden.astype(mx.float32)

        # CRITICAL: interleave layers inside hidden dim -> (B, L, H, 13) -> (B, L, H*13)
        selected = [captured[i] for i in QWEN3_VL_ACTIVATION_LAYERS]
        stacked = mx.stack(selected, axis=-1)
        out = stacked.reshape(B, L, -1)
        mx.eval(out)
        return out

    def release(self) -> None:
        self._embed_tokens = None
        self._layers = None
        self.store.close()
        gc.collect()
        mx.clear_cache()


# ---------------------------------------------------------------------------
# 2. Ideogram 4.6 Single-Stream DiT Transformer
# ---------------------------------------------------------------------------


@dataclass
class Ideogram46TransformerConfig:
    emb_dim: int = 4608
    num_layers: int = 34
    num_heads: int = 18
    intermediate_size: int = 12288
    adanln_dim: int = 512
    in_channels: int = 128
    ref_in_channels: int = 512
    llm_features_dim: int = 4096 * len(QWEN3_VL_ACTIVATION_LAYERS)
    rope_theta: float = 5_000_000.0
    mrope_section: tuple[int, int, int] = (24, 20, 20)
    norm_eps: float = 1e-5

    @classmethod
    def from_json(cls, path: Path) -> "Ideogram46TransformerConfig":
        raw = json.loads(path.read_text(encoding="utf-8"))
        num_heads = int(raw.get("num_attention_heads", raw.get("num_heads", 18)))
        head_dim = int(raw.get("attention_head_dim", 256))
        emb_dim = int(raw.get("emb_dim", num_heads * head_dim))
        sec = raw.get("mrope_section", [24, 20, 20])
        return cls(
            emb_dim=emb_dim,
            num_layers=int(raw.get("num_layers", 34)),
            num_heads=num_heads,
            intermediate_size=int(raw.get("intermediate_size", 12288)),
            adanln_dim=int(raw.get("adaln_dim", raw.get("adanln_dim", 512))),
            in_channels=int(raw.get("in_channels", 128)),
            ref_in_channels=int(raw.get("ref_in_channels", 512)),
            llm_features_dim=int(raw.get("llm_features_dim", 53248)),
            rope_theta=float(raw.get("rope_theta", 5_000_000.0)),
            mrope_section=(int(sec[0]), int(sec[1]), int(sec[2])),
            norm_eps=float(raw.get("norm_eps", 1e-5)),
        )


def _sinusoidal_embedding(t: mx.array, dim: int, scale: float = 1e4) -> mx.array:
    t_f32 = t.astype(mx.float32)
    half = dim // 2
    freq_step = math.log(scale) / float(half - 1)
    freq = mx.exp(mx.arange(half, dtype=mx.float32) * (-freq_step))
    emb = t_f32[..., None] * freq
    out = mx.concatenate([mx.sin(emb), mx.cos(emb)], axis=-1)
    if dim % 2 == 1:
        out = mx.pad(out, [(0, 0)] * (out.ndim - 1) + [(0, 1)])
    return out


class Ideogram46Block(nn.Module):
    def __init__(
        self,
        cfg: Ideogram46TransformerConfig,
        store: ComponentStore,
        prefix: str,
        *,
        compute_dtype: mx.Dtype = mx.bfloat16,
        quantize_bits: int | None = None,
        use_fast_kernels: bool = True,
        compile_block: bool = False,
    ) -> None:
        super().__init__()
        self.num_heads = cfg.num_heads
        self.head_dim = cfg.emb_dim // cfg.num_heads
        self.hidden_size = cfg.emb_dim
        self.norm_eps = cfg.norm_eps
        self.attn_eps = 1e-5
        self.scale = 1.0 / math.sqrt(float(self.head_dim))
        self.use_fast_kernels = bool(use_fast_kernels)
        self._compiled_fn = None

        self.attention_norm1_w = store.get(f"{prefix}.attention_norm1.weight").astype(compute_dtype)
        self.attention_norm2_w = store.get(f"{prefix}.attention_norm2.weight").astype(compute_dtype)
        self.ffn_norm1_w = store.get(f"{prefix}.ffn_norm1.weight").astype(compute_dtype)
        self.ffn_norm2_w = store.get(f"{prefix}.ffn_norm2.weight").astype(compute_dtype)
        self.norm_q_w = store.get(f"{prefix}.attention.norm_q.weight").astype(compute_dtype)
        self.norm_k_w = store.get(f"{prefix}.attention.norm_k.weight").astype(compute_dtype)

        kw = dict(compute_dtype=compute_dtype, quantize_bits=quantize_bits)
        self.adaln_modulation = apply_linear_dict(self, store.load_linear_weights(f"{prefix}.adaln_modulation", **kw))
        self.qkv = apply_linear_dict(self, store.load_qkv_weights(f"{prefix}.attention", **kw))
        self.o = apply_linear_dict(self, store.load_o_weights(f"{prefix}.attention", **kw))
        self.w1 = apply_linear_dict(self, store.load_linear_weights(f"{prefix}.feed_forward.w1", **kw))
        self.w2 = apply_linear_dict(self, store.load_linear_weights(f"{prefix}.feed_forward.w2", **kw))
        self.w3 = apply_linear_dict(self, store.load_linear_weights(f"{prefix}.feed_forward.w3", **kw))

        if compile_block:
            self._compiled_fn = mx.compile(self._forward_eager)

    def _forward_eager(
        self,
        x: mx.array,
        cos: mx.array,
        sin: mx.array,
        adaln_input: mx.array,
    ) -> mx.array:
        B, L, _ = x.shape
        fk = self.use_fast_kernels
        mod = self.adaln_modulation(adaln_input)
        scale_msa, gate_msa, scale_mlp, gate_mlp = mx.split(mod, 4, axis=-1)
        gate_msa = mx.tanh(gate_msa)
        gate_mlp = mx.tanh(gate_mlp)
        scale_msa = 1.0 + scale_msa
        scale_mlp = 1.0 + scale_mlp

        h = _rms_norm(x, self.attention_norm1_w, self.norm_eps, use_fast=fk) * scale_msa
        qkv = self.qkv(h).reshape(B, L, 3, self.num_heads, self.head_dim)
        q = qkv[:, :, 0, :, :]
        k = qkv[:, :, 1, :, :]
        v = qkv[:, :, 2, :, :]

        q = _rms_norm(q, self.norm_q_w, self.attn_eps, use_fast=fk).transpose(0, 2, 1, 3)
        k = _rms_norm(k, self.norm_k_w, self.attn_eps, use_fast=fk).transpose(0, 2, 1, 3)
        v = v.transpose(0, 2, 1, 3)

        q, k = _apply_rotary_pos_emb(q, k, cos, sin)
        attn = _sdpa(q, k, v, scale=self.scale, mask=None, use_fast=fk, allow_eval=(self._compiled_fn is None))
        attn = attn.transpose(0, 2, 1, 3).reshape(B, L, self.hidden_size)
        attn_out = self.o(attn)
        x = x + gate_msa * _rms_norm(attn_out, self.attention_norm2_w, self.norm_eps, use_fast=fk)

        m = _rms_norm(x, self.ffn_norm1_w, self.norm_eps, use_fast=fk) * scale_mlp
        mlp_out = self.w2(nn.silu(self.w1(m)) * self.w3(m))
        x = x + gate_mlp * _rms_norm(mlp_out, self.ffn_norm2_w, self.norm_eps, use_fast=fk)
        return x

    def __call__(
        self,
        x: mx.array,
        cos: mx.array,
        sin: mx.array,
        adaln_input: mx.array,
    ) -> mx.array:
        if self._compiled_fn is not None:
            return self._compiled_fn(x, cos, sin, adaln_input)
        return self._forward_eager(x, cos, sin, adaln_input)


class Ideogram46Transformer:
    """Single-stream Ideogram 4.6 Dev DiT with resident and block-streamed modes."""

    def __init__(
        self,
        tf_dir: Path,
        *,
        stream_blocks: bool = False,
        compute_dtype: mx.Dtype = mx.bfloat16,
        quantize_bits: int | None = None,
        use_fast_kernels: bool = True,
        compile_blocks: bool = False,
    ) -> None:
        self.tf_dir = Path(tf_dir)
        self.cfg = Ideogram46TransformerConfig.from_json(self.tf_dir / "config.json")
        self.store = ComponentStore(self.tf_dir)
        self.stream_blocks = stream_blocks
        self.compute_dtype = compute_dtype
        self.quantize_bits = quantize_bits
        self.use_fast_kernels = bool(use_fast_kernels)
        self.compile_blocks = bool(compile_blocks) and not stream_blocks

        kw = dict(compute_dtype=compute_dtype, quantize_bits=quantize_bits)
        self.input_proj = apply_linear_dict(nn.Module(), self.store.load_linear_weights("input_proj", **kw))
        self.ref_latent_proj = apply_linear_dict(nn.Module(), self.store.load_linear_weights("ref_latent_proj", **kw))
        self.llm_cond_norm_w = self.store.get("llm_cond_norm.weight").astype(compute_dtype)
        self.llm_cond_proj = apply_linear_dict(nn.Module(), self.store.load_linear_weights("llm_cond_proj", **kw))
        self.t_mlp_in = apply_linear_dict(nn.Module(), self.store.load_linear_weights("t_embedding.mlp_in", **kw))
        self.t_mlp_out = apply_linear_dict(nn.Module(), self.store.load_linear_weights("t_embedding.mlp_out", **kw))
        self.adaln_proj = apply_linear_dict(nn.Module(), self.store.load_linear_weights("adaln_proj", **kw))
        self.embed_image_indicator = _load_embedding(self.store, "embed_image_indicator", compute_dtype=compute_dtype)
        self.reference_latent_indicator = _load_embedding(
            self.store, "reference_latent_indicator", compute_dtype=compute_dtype
        )
        self.final_adaln = apply_linear_dict(
            nn.Module(), self.store.load_linear_weights("final_layer.adaln_modulation", **kw)
        )
        self.final_linear = apply_linear_dict(
            nn.Module(), self.store.load_linear_weights("final_layer.linear", **kw)
        )

        self._blocks: list[Ideogram46Block] | None = None
        if not self.stream_blocks:
            blocks = []
            for i in range(self.cfg.num_layers):
                blk = Ideogram46Block(
                    self.cfg,
                    self.store,
                    f"layers.{i}",
                    compute_dtype=compute_dtype,
                    quantize_bits=quantize_bits,
                    use_fast_kernels=self.use_fast_kernels,
                    compile_block=self.compile_blocks,
                )
                mx.eval(blk.parameters())
                blocks.append(blk)
            self._blocks = blocks

    def prepare_conditioning(
        self,
        llm_features: mx.array,
        ref_latents: mx.array | None,
    ) -> tuple[mx.array, mx.array | None]:
        """Project constant text and reference tokens once before the denoising loop."""
        lf = llm_features.astype(self.compute_dtype)
        llm_h = self.llm_cond_proj(_rms_norm(lf, self.llm_cond_norm_w, 1e-6, use_fast=self.use_fast_kernels))
        ind_img_0 = self.embed_image_indicator(mx.zeros((1, 1), dtype=mx.int32))
        ind_ref_0 = self.reference_latent_indicator(mx.zeros((1, 1), dtype=mx.int32))
        llm_h = llm_h + ind_img_0 + ind_ref_0

        ref_h: mx.array | None = None
        if ref_latents is not None and ref_latents.shape[1] > 0:
            rf = ref_latents.astype(self.compute_dtype)
            ind_ref_1 = self.reference_latent_indicator(mx.ones((1, 1), dtype=mx.int32))
            ref_h = self.ref_latent_proj(rf) + ind_img_0 + ind_ref_1
            mx.eval(llm_h, ref_h)
        else:
            mx.eval(llm_h)
        return llm_h, ref_h

    def step(
        self,
        z: mx.array,
        t_val: float,
        llm_h: mx.array,
        ref_h: mx.array | None,
        cos: mx.array,
        sin: mx.array,
    ) -> mx.array:
        """One CFG-free velocity prediction over ``[text | ref | output]`` -> ``(B, N_img, 128)`` f32."""
        B = z.shape[0]
        cond_len = llm_h.shape[1] + (ref_h.shape[1] if ref_h is not None else 0)

        ind_img_1 = self.embed_image_indicator(mx.ones((1, 1), dtype=mx.int32))
        ind_ref_0 = self.reference_latent_indicator(mx.zeros((1, 1), dtype=mx.int32))
        img_h = self.input_proj(z.astype(self.compute_dtype)) + ind_img_1 + ind_ref_0

        parts = [llm_h]
        if ref_h is not None:
            parts.append(ref_h)
        parts.append(img_h)
        h = mx.concatenate(parts, axis=1)

        t_mx = mx.full((B,), float(t_val), dtype=mx.float32)
        scaled = 1e4 * t_mx
        t_emb = _sinusoidal_embedding(scaled, self.cfg.emb_dim).astype(self.compute_dtype)
        t_cond = self.t_mlp_out(nn.silu(self.t_mlp_in(t_emb)))[:, None, :]
        adaln_input = nn.silu(self.adaln_proj(t_cond))

        for i in range(self.cfg.num_layers):
            if self.stream_blocks:
                blk = Ideogram46Block(
                    self.cfg,
                    self.store,
                    f"layers.{i}",
                    compute_dtype=self.compute_dtype,
                    quantize_bits=self.quantize_bits,
                    use_fast_kernels=self.use_fast_kernels,
                    compile_block=False,
                )
                h = blk(h, cos, sin, adaln_input)
                mx.eval(h)
                del blk
                if i % 6 == 5:
                    mx.clear_cache()
            else:
                assert self._blocks is not None
                h = self._blocks[i](h, cos, sin, adaln_input)
                # Bound MLX lazy-graph activation footprint: at High/4K/multi-ref sequence
                # lengths, fusing all 34 blocks into one lazy graph materializes >40 GiB of
                # intermediate QKV/MLP buffers. Evaluating per block keeps peak to one block
                # with zero numerical change.
                mx.eval(h)
                if h.shape[1] > 12000 and (i % 6 == 5):
                    mx.clear_cache()

        out_tokens = h[:, cond_len:, :]
        scale = 1.0 + self.final_adaln(nn.silu(adaln_input))
        if self.use_fast_kernels:
            normed = mx.fast.layer_norm(out_tokens, weight=None, bias=None, eps=1e-6)
        else:
            ot_f32 = out_tokens.astype(mx.float32)
            mean = mx.mean(ot_f32, axis=-1, keepdims=True)
            var = mx.mean((ot_f32 - mean) ** 2, axis=-1, keepdims=True)
            normed = ((ot_f32 - mean) * mx.rsqrt(var + 1e-6)).astype(out_tokens.dtype)
        vel = self.final_linear(normed * scale).astype(mx.float32)
        mx.eval(vel)
        return vel

    def release(self) -> None:
        self._blocks = None
        self.store.close()
        gc.collect()
        mx.clear_cache()


# ---------------------------------------------------------------------------
# 3. Flux2 KL Autoencoder (Encoder + Decoder, MLX NHWC)
# ---------------------------------------------------------------------------


def _detect_conv_nhwc(store: ComponentStore, *, z_channels: int = 32, base_ch: int = 128) -> bool:
    """Detect whether VAE conv weights are stored in MLX NHWC ``(O, kH, kW, I)`` or PyTorch NCHW."""
    for probe, in_ch, k in (
        ("decoder.conv_in.weight", z_channels, 3),
        ("decoder.conv_out.weight", base_ch, 3),
        ("encoder.conv_out.weight", base_ch * 4, 3),
        ("encoder.down_blocks.1.resnets.0.conv1.weight", base_ch, 3),
    ):
        if store.has(probe):
            sh = store._shard(store.index[probe]).shape_of(probe)
            if len(sh) == 4:
                if sh[1] == k and sh[2] == k and sh[3] == in_ch:
                    return True
                if sh[1] == in_ch and sh[2] == k and sh[3] == k:
                    return False
    return False


class _ChunkedConv2d(nn.Module):
    """Exact height-strip Conv2d wrapper that bounds MLX im2col scratch memory.

    For 3x3 (pad=1, stride=1) and 1x1 (pad=0, stride=1) convolutions on large
    feature maps (e.g. 1024x1024x256 in Flux2 VAE where im2col allocates ~4.5 GiB),
    slicing along height with a 1-row halo produces mathematically bit-for-bit
    identical output while cutting peak im2col memory by 4-8x.
    """

    ELEM_THRESHOLD = 32_000_000  # ~64 MiB bf16 input -> ~576 MiB im2col
    GLOBAL_ENABLED = True

    def __init__(self, conv: nn.Conv2d, *, kernel_size: int, stride: int, padding: int, chunked: bool = True) -> None:
        super().__init__()
        self.conv = conv
        self.kernel_size = int(kernel_size)
        self.stride = int(stride)
        self.padding = int(padding)
        self.chunked = bool(chunked)

    def __call__(self, x: mx.array) -> mx.array:
        if not (self.chunked and self.GLOBAL_ENABLED) or x.ndim != 4:
            return self.conv(x)
        _, H, W, C = x.shape
        if self.stride != 1 or int(H) * int(W) * int(C) <= self.ELEM_THRESHOLD:
            return self.conv(x)
        if not (
            (self.kernel_size == 3 and self.padding == 1)
            or (self.kernel_size == 1 and self.padding == 0)
        ):
            return self.conv(x)
        strip_h = max(64, min(256, int(self.ELEM_THRESHOLD // max(1, int(W) * int(C)))))
        if strip_h >= int(H):
            return self.conv(x)
        halo = 1 if self.kernel_size == 3 else 0
        strips: list[mx.array] = []
        for y0 in range(0, int(H), strip_h):
            y1 = min(int(H), y0 + strip_h)
            top = halo if y0 > 0 else 0
            bot = halo if y1 < int(H) else 0
            sub = x[:, y0 - top : y1 + bot, :, :]
            out_s = self.conv(sub)
            if top or bot:
                end = int(out_s.shape[1]) - bot
                out_s = out_s[:, top:end, :, :]
            mx.eval(out_s)
            strips.append(out_s)
        return mx.concatenate(strips, axis=1)


def _load_conv2d(
    store: ComponentStore,
    prefix: str,
    in_ch: int,
    out_ch: int,
    kernel_size: int,
    stride: int = 1,
    padding: int = 0,
    *,
    dtype: mx.Dtype = mx.bfloat16,
    weights_are_nhwc: bool | None = None,
) -> nn.Module:
    w = store.get(f"{prefix}.weight").astype(dtype)
    if w.ndim == 4:
        if weights_are_nhwc is False:
            w = mx.transpose(w, (0, 2, 3, 1))
        elif weights_are_nhwc is None:
            if int(w.shape[1]) == in_ch and int(w.shape[2]) == kernel_size and int(w.shape[3]) == kernel_size:
                if not (int(w.shape[3]) == in_ch and int(w.shape[1]) == kernel_size):
                    w = mx.transpose(w, (0, 2, 3, 1))
    b = store.get_optional(f"{prefix}.bias")
    conv = nn.Conv2d(in_ch, out_ch, kernel_size=kernel_size, stride=stride, padding=padding, bias=(b is not None))
    conv.weight = w
    if b is not None:
        conv.bias = b.astype(dtype)
    return _ChunkedConv2d(conv, kernel_size=kernel_size, stride=stride, padding=padding)


def _load_gn(store: ComponentStore, prefix: str, channels: int, *, dtype: mx.Dtype = mx.bfloat16, num_groups: int = 32) -> nn.GroupNorm:
    groups = min(int(num_groups), int(channels))
    gn = nn.GroupNorm(groups, channels, eps=1e-6, affine=True, pytorch_compatible=True)
    gn.weight = store.get(f"{prefix}.weight").astype(dtype)
    gn.bias = store.get(f"{prefix}.bias").astype(dtype)
    return gn


def _load_vae_proj(store: ComponentStore, prefix: str, *, dtype: mx.Dtype = mx.bfloat16) -> nn.Module:
    if store.is_quantized_mlx(prefix):
        return apply_linear_dict(nn.Module(), store.load_linear_weights(prefix, compute_dtype=dtype))
    w = store.get(f"{prefix}.weight").astype(dtype)
    if w.ndim == 4:
        w = w.reshape(int(w.shape[0]), -1)
    b = store.get_optional(f"{prefix}.bias")
    lin = nn.Linear(int(w.shape[1]), int(w.shape[0]), bias=(b is not None))
    lin.weight = w
    if b is not None:
        lin.bias = b.astype(dtype)
    return lin


class Flux2ResnetBlock(nn.Module):
    def __init__(
        self,
        store: ComponentStore,
        prefix: str,
        in_ch: int,
        out_ch: int,
        *,
        dtype: mx.Dtype = mx.bfloat16,
        weights_are_nhwc: bool | None = None,
    ) -> None:
        super().__init__()
        self.norm1 = _load_gn(store, f"{prefix}.norm1", in_ch, dtype=dtype)
        self.conv1 = _load_conv2d(store, f"{prefix}.conv1", in_ch, out_ch, 3, 1, 1, dtype=dtype, weights_are_nhwc=weights_are_nhwc)
        self.norm2 = _load_gn(store, f"{prefix}.norm2", out_ch, dtype=dtype)
        self.conv2 = _load_conv2d(store, f"{prefix}.conv2", out_ch, out_ch, 3, 1, 1, dtype=dtype, weights_are_nhwc=weights_are_nhwc)
        self.shortcut = None
        if in_ch != out_ch:
            sc_key = f"{prefix}.conv_shortcut" if store.has(f"{prefix}.conv_shortcut.weight") else f"{prefix}.nin_shortcut"
            self.shortcut = _load_conv2d(store, sc_key, in_ch, out_ch, 1, 1, 0, dtype=dtype, weights_are_nhwc=weights_are_nhwc)

    def __call__(self, x: mx.array) -> mx.array:
        h = self.conv1(nn.silu(self.norm1(x)))
        h = self.conv2(nn.silu(self.norm2(h)))
        if self.shortcut is not None:
            x = self.shortcut(x)
        return x + h


class Flux2MidAttention(nn.Module):
    def __init__(self, store: ComponentStore, prefix: str, channels: int, *, dtype: mx.Dtype = mx.bfloat16) -> None:
        super().__init__()
        self.channels = channels
        self.scale = 1.0 / math.sqrt(float(channels))
        self.norm = _load_gn(store, f"{prefix}.group_norm", channels, dtype=dtype)
        self.to_q = _load_vae_proj(store, f"{prefix}.to_q", dtype=dtype)
        self.to_k = _load_vae_proj(store, f"{prefix}.to_k", dtype=dtype)
        self.to_v = _load_vae_proj(store, f"{prefix}.to_v", dtype=dtype)
        out_p = f"{prefix}.to_out.0" if store.has(f"{prefix}.to_out.0.weight") else f"{prefix}.to_out"
        self.to_out = _load_vae_proj(store, out_p, dtype=dtype)

    def __call__(self, x: mx.array) -> mx.array:
        B, H, W, C = x.shape
        h = self.norm(x).reshape(B, H * W, C)
        q = self.to_q(h)[:, None, :, :]
        k = self.to_k(h)[:, None, :, :]
        v = self.to_v(h)[:, None, :, :]
        a = mx.fast.scaled_dot_product_attention(q, k, v, scale=self.scale)
        a = self.to_out(a[:, 0, :, :]).reshape(B, H, W, C)
        return x + a


def _tile_intervals(total: int, tile: int, overlap: int) -> list[tuple[int, int]]:
    """Compute overlapping ``(start, end)`` tile spans covering ``[0, total)``."""
    if total <= tile:
        return [(0, total)]
    step = max(1, tile - overlap)
    spans: list[tuple[int, int]] = []
    pos = 0
    while pos < total:
        end = min(total, pos + tile)
        start = max(0, end - tile)
        spans.append((start, end))
        if end >= total:
            break
        pos += step
    return spans


def _tile_blend_weights(
    h: int,
    w: int,
    *,
    fade_top: int,
    fade_bottom: int,
    fade_left: int,
    fade_right: int,
) -> np.ndarray:
    """Smooth 2D cosine-ramp blending weights ``(h, w, 1)`` for seamless tile overlap."""
    wy = np.ones((h,), dtype=np.float32)
    wx = np.ones((w,), dtype=np.float32)
    if fade_top > 0:
        ft = min(fade_top, h)
        t = (np.arange(ft, dtype=np.float32) + 0.5) / float(ft)
        wy[:ft] *= 0.5 * (1.0 - np.cos(np.pi * t))
    if fade_bottom > 0:
        fb = min(fade_bottom, h)
        t = (np.arange(fb, dtype=np.float32) + 0.5) / float(fb)
        wy[h - fb:] *= 0.5 * (1.0 + np.cos(np.pi * t))
    if fade_left > 0:
        fl = min(fade_left, w)
        t = (np.arange(fl, dtype=np.float32) + 0.5) / float(fl)
        wx[:fl] *= 0.5 * (1.0 - np.cos(np.pi * t))
    if fade_right > 0:
        fr = min(fade_right, w)
        t = (np.arange(fr, dtype=np.float32) + 0.5) / float(fr)
        wx[w - fr:] *= 0.5 * (1.0 + np.cos(np.pi * t))
    return (wy[:, None] * wx[None, :])[..., None]


class Flux2Autoencoder:
    """Flux2 KL Autoencoder supporting both reference encoding and output decoding (with optional tiling)."""

    def __init__(self, vae_dir: Path, *, dtype: mx.Dtype = mx.bfloat16) -> None:
        self.vae_dir = Path(vae_dir)
        self.dtype = dtype
        self.store = ComponentStore(self.vae_dir)
        self.ch = 128
        self.ch_mult = (1, 2, 4, 4)
        self.z_channels = 32
        cfg_p = self.vae_dir / "config.json"
        if cfg_p.is_file():
            try:
                raw = json.loads(cfg_p.read_text(encoding="utf-8"))
                boc = raw.get("block_out_channels")
                if isinstance(boc, list) and len(boc) == 4 and int(boc[0]) > 0:
                    self.ch = int(boc[0])
                    self.ch_mult = tuple(max(1, int(c) // self.ch) for c in boc)
                if raw.get("latent_channels"):
                    self.z_channels = int(raw["latent_channels"])
            except Exception:
                pass
        self.mid_ch = self.ch * self.ch_mult[-1]
        self.weights_are_nhwc = _detect_conv_nhwc(self.store, z_channels=self.z_channels, base_ch=self.ch)
        self._enc_loaded = False
        self._dec_loaded = False

    def _load_encoder(self) -> None:
        if self._enc_loaded:
            return
        st = self.store
        dt = self.dtype
        nhwc = self.weights_are_nhwc
        self.enc_conv_in = _load_conv2d(st, "encoder.conv_in", 3, self.ch, 3, 1, 1, dtype=dt, weights_are_nhwc=nhwc)
        self.enc_down_blocks = []
        in_mult = (1,) + self.ch_mult
        for lvl in range(4):
            c_in = self.ch * in_mult[lvl]
            c_out = self.ch * self.ch_mult[lvl]
            res = []
            for r in range(2):
                res.append(Flux2ResnetBlock(st, f"encoder.down_blocks.{lvl}.resnets.{r}", c_in, c_out, dtype=dt, weights_are_nhwc=nhwc))
                c_in = c_out
            ds = None
            if lvl != 3:
                ds = _load_conv2d(st, f"encoder.down_blocks.{lvl}.downsamplers.0.conv", c_in, c_in, 3, 2, 0, dtype=dt, weights_are_nhwc=nhwc)
            self.enc_down_blocks.append((res, ds))
        mc = self.mid_ch
        self.enc_mid_r0 = Flux2ResnetBlock(st, "encoder.mid_block.resnets.0", mc, mc, dtype=dt, weights_are_nhwc=nhwc)
        self.enc_mid_attn = Flux2MidAttention(st, "encoder.mid_block.attentions.0", mc, dtype=dt)
        self.enc_mid_r1 = Flux2ResnetBlock(st, "encoder.mid_block.resnets.1", mc, mc, dtype=dt, weights_are_nhwc=nhwc)
        self.enc_norm_out = _load_gn(st, "encoder.conv_norm_out", mc, dtype=dt)
        self.enc_conv_out = _load_conv2d(st, "encoder.conv_out", mc, self.z_channels * 2, 3, 1, 1, dtype=dt, weights_are_nhwc=nhwc)
        self.quant_conv = _load_conv2d(st, "quant_conv", self.z_channels * 2, self.z_channels * 2, 1, 1, 0, dtype=dt, weights_are_nhwc=nhwc)
        self._enc_loaded = True

    def _load_decoder(self) -> None:
        if self._dec_loaded:
            return
        st = self.store
        dt = self.dtype
        nhwc = self.weights_are_nhwc
        mc = self.mid_ch
        self.post_quant_conv = _load_conv2d(st, "post_quant_conv", self.z_channels, self.z_channels, 1, 1, 0, dtype=dt, weights_are_nhwc=nhwc)
        self.dec_conv_in = _load_conv2d(st, "decoder.conv_in", self.z_channels, mc, 3, 1, 1, dtype=dt, weights_are_nhwc=nhwc)
        self.dec_mid_r0 = Flux2ResnetBlock(st, "decoder.mid_block.resnets.0", mc, mc, dtype=dt, weights_are_nhwc=nhwc)
        self.dec_mid_attn = Flux2MidAttention(st, "decoder.mid_block.attentions.0", mc, dtype=dt)
        self.dec_mid_r1 = Flux2ResnetBlock(st, "decoder.mid_block.resnets.1", mc, mc, dtype=dt, weights_are_nhwc=nhwc)

        # Diffusers up_blocks.0..3 go from lowest res (mc) to highest res (self.ch)
        self.dec_up_blocks = []
        c_in = mc
        out_mults = list(reversed(self.ch_mult))  # [4, 4, 2, 1]
        for lvl, m in enumerate(out_mults):
            c_out = self.ch * m
            res = []
            for r in range(3):
                res.append(Flux2ResnetBlock(st, f"decoder.up_blocks.{lvl}.resnets.{r}", c_in, c_out, dtype=dt, weights_are_nhwc=nhwc))
                c_in = c_out
            us = None
            if lvl != 3:
                us = _load_conv2d(st, f"decoder.up_blocks.{lvl}.upsamplers.0.conv", c_in, c_in, 3, 1, 1, dtype=dt, weights_are_nhwc=nhwc)
            self.dec_up_blocks.append((res, us))
        self.dec_norm_out = _load_gn(st, "decoder.conv_norm_out", self.ch, dtype=dt)
        self.dec_conv_out = _load_conv2d(st, "decoder.conv_out", self.ch, 3, 3, 1, 1, dtype=dt, weights_are_nhwc=nhwc)
        self._dec_loaded = True

    def _encode_tensor(self, arr_nhwc: np.ndarray, *, eval_per_block: bool = True) -> mx.array:
        h = self.enc_conv_in(mx.array(arr_nhwc).astype(self.dtype))
        if eval_per_block:
            mx.eval(h)
        for res_blocks, ds in self.enc_down_blocks:
            for rb in res_blocks:
                h = rb(h)
                if eval_per_block:
                    mx.eval(h)
            if ds is not None:
                # Asymmetric bottom/right pad matching PyTorch F.pad(x, (0, 1, 0, 1))
                h = mx.pad(h, [(0, 0), (0, 1), (0, 1), (0, 0)])
                h = ds(h)
                if eval_per_block:
                    mx.eval(h)
        h = self.enc_mid_r0(h)
        h = self.enc_mid_attn(h)
        h = self.enc_mid_r1(h)
        h = self.enc_conv_out(nn.silu(self.enc_norm_out(h)))
        moments = self.quant_conv(h)
        z = moments[..., : self.z_channels].astype(mx.float32)  # (1, lh, lw, 32)
        mx.eval(z)
        return z

    def _decode_tensor(self, z_nhwc: mx.array, *, eval_per_block: bool = True) -> mx.array:
        h = self.dec_conv_in(self.post_quant_conv(z_nhwc.astype(self.dtype)))
        h = self.dec_mid_r0(h)
        h = self.dec_mid_attn(h)
        h = self.dec_mid_r1(h)
        if eval_per_block:
            mx.eval(h)
        for res_blocks, us in self.dec_up_blocks:
            for rb in res_blocks:
                h = rb(h)
                if eval_per_block:
                    mx.eval(h)
            if us is not None:
                # 2x nearest-neighbor upsample in NHWC
                B, H, W, C = h.shape
                h = mx.broadcast_to(h[:, :, None, :, None, :], (B, H, 2, W, 2, C)).reshape(B, H * 2, W * 2, C)
                h = us(h)
                if eval_per_block:
                    mx.eval(h)
        out = self.dec_conv_out(nn.silu(self.dec_norm_out(h))).astype(mx.float32)
        mx.eval(out)
        return out

    def encode_image(
        self,
        image: Image.Image,
        *,
        tiled: bool = False,
        tile_px: int = 1024,
        overlap_px: int = 256,
    ) -> tuple[mx.array, tuple[int, int]]:
        """Encode one RGB PIL image into normalized 4x4-patched reference tokens ``(N_ref, 512)`` f32."""
        self._load_encoder()
        rgb = image.convert("RGB")
        target = pins.snap_reference_size(*rgb.size)
        if target != rgb.size:
            rgb = rgb.resize(target, Image.Resampling.BICUBIC)
        arr = (np.asarray(rgb, dtype=np.float32) / 127.5 - 1.0)[None, ...]  # (1, H, W, 3)
        _, H, W, _ = arr.shape
        t_px = max(256, int(tile_px) // 32 * 32)
        ov_px = max(64, min(t_px // 2, int(overlap_px) // 32 * 32))
        if tiled and (H > t_px or W > t_px):
            lh = H // pins.AE_SCALE_FACTOR
            lw = W // pins.AE_SCALE_FACTOR
            acc = np.zeros((lh, lw, self.z_channels), dtype=np.float32)
            wsum = np.zeros((lh, lw, 1), dtype=np.float32)
            ys = _tile_intervals(H, t_px, ov_px)
            xs = _tile_intervals(W, t_px, ov_px)
            ov_lat = ov_px // pins.AE_SCALE_FACTOR
            for yi, (y0, y1) in enumerate(ys):
                for xi, (x0, x1) in enumerate(xs):
                    tz = self._encode_tensor(arr[:, y0:y1, x0:x1, :])
                    tz_np = np.asarray(tz[0], dtype=np.float32)
                    ly0, ly1 = y0 // pins.AE_SCALE_FACTOR, y1 // pins.AE_SCALE_FACTOR
                    lx0, lx1 = x0 // pins.AE_SCALE_FACTOR, x1 // pins.AE_SCALE_FACTOR
                    bw = _tile_blend_weights(
                        ly1 - ly0,
                        lx1 - lx0,
                        fade_top=ov_lat if yi > 0 else 0,
                        fade_bottom=ov_lat if yi < len(ys) - 1 else 0,
                        fade_left=ov_lat if xi > 0 else 0,
                        fade_right=ov_lat if xi < len(xs) - 1 else 0,
                    )
                    acc[ly0:ly1, lx0:lx1, :] += tz_np * bw
                    wsum[ly0:ly1, lx0:lx1, :] += bw
                    del tz
                    mx.clear_cache()
            z = mx.array((acc / np.maximum(wsum, 1e-6))[None, ...])
        else:
            z = self._encode_tensor(arr)

        _, lh, lw, c = z.shape
        ps = pins.OUTPUT_PATCH_SIZE  # 2
        shift = np.asarray(LATENT_SHIFT, dtype=np.float32).reshape(ps, ps, c)
        scale = np.asarray(LATENT_SCALE, dtype=np.float32).reshape(ps, ps, c)
        shift_tile = mx.array(np.tile(shift, (lh // ps, lw // ps, 1))[None, ...])
        scale_tile = mx.array(np.tile(scale, (lh // ps, lw // ps, 1))[None, ...])
        z = (z - shift_tile) / scale_tile

        rps = pins.REF_PATCH_SIZE  # 4
        gh, gw = lh // rps, lw // rps
        # z: (1, gh, 4, gw, 4, 32) -> (gh, gw, 4, 4, 32) -> (gh*gw, 512)
        z = z.reshape(1, gh, rps, gw, rps, c).transpose(0, 1, 3, 2, 4, 5).reshape(gh * gw, rps * rps * c)
        mx.eval(z)
        return z, (gh, gw)

    def decode_latents(
        self,
        z: mx.array,
        grid_h: int,
        grid_w: int,
        *,
        tiled: bool = False,
        tile_px: int = 1024,
        overlap_px: int = 256,
    ) -> Image.Image:
        """Unpatch ``(1, grid_h*grid_w, 128)`` latents and decode to RGB PIL.Image."""
        self._load_decoder()
        shift = mx.array(np.asarray(LATENT_SHIFT, dtype=np.float32))
        scale = mx.array(np.asarray(LATENT_SCALE, dtype=np.float32))
        z = z.astype(mx.float32) * scale + shift

        ps = pins.OUTPUT_PATCH_SIZE  # 2
        c = self.z_channels
        lh, lw = grid_h * ps, grid_w * ps
        # (1, gh, gw, 2, 2, 32) -> (1, gh, 2, gw, 2, 32) -> (1, gh*2, gw*2, 32)
        z_nhwc = z.reshape(1, grid_h, grid_w, ps, ps, c).transpose(0, 1, 3, 2, 4, 5).reshape(1, lh, lw, c)
        t_lat = max(32, int(tile_px) // pins.AE_SCALE_FACTOR)
        ov_lat = max(8, min(t_lat // 2, int(overlap_px) // pins.AE_SCALE_FACTOR))

        if tiled and (lh > t_lat or lw > t_lat):
            H = lh * pins.AE_SCALE_FACTOR
            W = lw * pins.AE_SCALE_FACTOR
            acc = np.zeros((H, W, 3), dtype=np.float32)
            wsum = np.zeros((H, W, 1), dtype=np.float32)
            ys = _tile_intervals(lh, t_lat, ov_lat)
            xs = _tile_intervals(lw, t_lat, ov_lat)
            ov_out = ov_lat * pins.AE_SCALE_FACTOR
            for yi, (ly0, ly1) in enumerate(ys):
                for xi, (lx0, lx1) in enumerate(xs):
                    tile_out = self._decode_tensor(z_nhwc[:, ly0:ly1, lx0:lx1, :])
                    tile_np = np.asarray(tile_out[0], dtype=np.float32)
                    py0, py1 = ly0 * pins.AE_SCALE_FACTOR, ly1 * pins.AE_SCALE_FACTOR
                    px0, px1 = lx0 * pins.AE_SCALE_FACTOR, lx1 * pins.AE_SCALE_FACTOR
                    bw = _tile_blend_weights(
                        py1 - py0,
                        px1 - px0,
                        fade_top=ov_out if yi > 0 else 0,
                        fade_bottom=ov_out if yi < len(ys) - 1 else 0,
                        fade_left=ov_out if xi > 0 else 0,
                        fade_right=ov_out if xi < len(xs) - 1 else 0,
                    )
                    acc[py0:py1, px0:px1, :] += tile_np * bw
                    wsum[py0:py1, px0:px1, :] += bw
                    del tile_out
                    mx.clear_cache()
            merged = np.clip(acc / np.maximum(wsum, 1e-6), -1.0, 1.0)
            out_u8 = np.round((merged + 1.0) * 127.5).astype(np.uint8)
            return Image.fromarray(out_u8, mode="RGB")

        out = self._decode_tensor(z_nhwc)
        out = mx.clip(out, -1.0, 1.0)
        out_u8 = mx.round((out + 1.0) * 127.5).astype(mx.uint8)[0]
        mx.eval(out_u8)
        return Image.fromarray(np.asarray(out_u8), mode="RGB")

    def release(self) -> None:
        self.store.close()
        self._enc_loaded = False
        self._dec_loaded = False
        gc.collect()
        mx.clear_cache()


# ---------------------------------------------------------------------------
# 4. Position ID builders (matching upstream Ideogram 4.6 MRoPE grids)
# ---------------------------------------------------------------------------


def build_reference_position_ids(grids: Sequence[tuple[int, int]], start_position: int) -> np.ndarray:
    """Build ``(N_ref, 3)`` int64 (t, h, w) coordinates anchored right after text tokens."""
    blocks = []
    next_start = 0
    for gh, gw in grids:
        offset = next_start + 1
        h_idx = np.repeat(np.arange(gh, dtype=np.int64), gw)
        w_idx = np.tile(np.arange(gw, dtype=np.int64), gh)
        t_idx = np.zeros_like(h_idx)
        blocks.append(np.stack([t_idx, h_idx, w_idx], axis=1) + offset)
        next_start = offset + max(gh, gw)
    pos = np.concatenate(blocks, axis=0)
    return pos - int(pos.min()) + int(start_position)


def build_sequence_position_ids(
    num_text: int,
    ref_grids: Sequence[tuple[int, int]],
    grid_h: int,
    grid_w: int,
) -> np.ndarray:
    """Build ``(1, L_total, 3)`` int64 positions for ``[text | ref | output]``."""
    t_pos = np.arange(num_text, dtype=np.int64)
    text_3d = np.stack([t_pos, t_pos, t_pos], axis=1)

    parts = [text_3d]
    if ref_grids:
        parts.append(build_reference_position_ids(ref_grids, start_position=num_text))

    h_idx = np.repeat(np.arange(grid_h, dtype=np.int64), grid_w)
    w_idx = np.tile(np.arange(grid_w, dtype=np.int64), grid_h)
    t_idx = np.zeros_like(h_idx)
    img_3d = np.stack([t_idx, h_idx, w_idx], axis=1) + IMAGE_POSITION_OFFSET
    parts.append(img_3d)
    return np.concatenate(parts, axis=0)[None, ...]


# ---------------------------------------------------------------------------
# 5. End-to-End Engine Orchestrator (caching, tiling, fast kernels, warm mode)
# ---------------------------------------------------------------------------

VAE_TILING_AUTO_PIXELS = 1_500_000  # High (2 MP) and 4K (up to 16 MP); verified in Phase C
DEFAULT_DISK_CACHE_MAX_BYTES = 2 * 1024 * 1024 * 1024  # 2 GB on-disk cap (oldest first)
DEFAULT_MEM_CACHE_MAX_BYTES = 256 * 1024 * 1024        # 256 MiB in-memory cap (freed before 4K)
ULTRA_4K_CACHE_FLUSH_PIXELS = 4_000_000                # >4 MP (4K / 16 MP) flushes in-memory caches


def _array_nbytes(arr: mx.array | None) -> int:
    if arr is None:
        return 0
    nb = getattr(arr, "nbytes", None)
    if isinstance(nb, int) and nb > 0:
        return nb
    try:
        return int(arr.size) * int(arr.dtype.size)
    except Exception:
        return 0


def hash_reference_image(image: Image.Image) -> str:
    """Stable SHA-256 content hash of a reference image's RGB pixels and dimensions."""
    rgb = image.convert("RGB")
    h = hashlib.sha256()
    h.update(f"{rgb.size[0]}x{rgb.size[1]}:".encode("utf-8"))
    h.update(rgb.tobytes())
    return h.hexdigest()


def _component_fingerprint(component_dir: Path) -> str:
    """Fast revision fingerprint of a weight component directory (configs + shard sizes/mtimes)."""
    if not component_dir.is_dir():
        return "missing"
    h = hashlib.sha256()
    for name in ("config.json", "model.safetensors.index.json", "diffusion_pytorch_model.safetensors.index.json",
                 "tokenizer.json", "tokenizer_config.json", "chat_template.jinja"):
        p = component_dir / name
        if p.is_file():
            try:
                st = p.stat()
                if st.st_size <= 256 * 1024:
                    h.update(name.encode("utf-8"))
                    h.update(p.read_bytes())
                else:
                    h.update(f"{name}:{st.st_size}:{st.st_mtime_ns}".encode("utf-8"))
            except OSError:
                pass
    try:
        for p in sorted(component_dir.glob("*.safetensors")):
            st = p.stat()
            h.update(f"{p.name}:{st.st_size}:{st.st_mtime_ns}".encode("utf-8"))
    except OSError:
        pass
    return h.hexdigest()[:24]


class Ideogram46Engine:
    """End-to-end Ideogram 4.6 Dev MLX inference engine (T2I + Multi-Ref Edit + Snapback)."""

    def __init__(
        self,
        model_dir: Path,
        *,
        low_memory: str = "llm",
        quantize_bits: int | None = None,
        use_fast_kernels: bool = True,
        use_fast_rope: bool = False,
        compile_blocks: bool = False,
        vae_tiling: str = "auto",
        vae_tile_size: int = 1024,
        vae_tile_overlap: int = 256,
        prompt_cache: bool = True,
        ref_cache: bool = True,
        cache_dir: Path | None = None,
        keep_warm: bool = False,
        model_revision: str | None = None,
        vae_revision: str | None = None,
        encoder_dtype: mx.Dtype = mx.bfloat16,
        max_disk_cache_bytes: int = DEFAULT_DISK_CACHE_MAX_BYTES,
        max_mem_cache_bytes: int = DEFAULT_MEM_CACHE_MAX_BYTES,
    ) -> None:
        self.model_dir = Path(model_dir)
        self.layout = detect_checkpoint_layout(self.model_dir)
        self.image_root = Path(self.layout["image_root"])
        self.low_memory = (low_memory or "llm").strip().lower()
        self.quantize_bits = quantize_bits
        self.use_fast_kernels = bool(use_fast_kernels)
        self.use_fast_rope = bool(use_fast_rope)
        self.compile_blocks = bool(compile_blocks)
        self.vae_tiling = (vae_tiling or "auto").strip().lower()
        self.vae_tile_size = int(vae_tile_size)
        self.vae_tile_overlap = int(vae_tile_overlap)
        self.prompt_cache_enabled = bool(prompt_cache)
        self.ref_cache_enabled = bool(ref_cache)
        self.cache_dir = Path(cache_dir) if cache_dir else None
        self.keep_warm = bool(keep_warm)
        self.encoder_dtype = encoder_dtype
        self.model_revision = (model_revision or "").strip() or self._default_model_revision()
        self.vae_revision = (vae_revision or "").strip() or self.model_revision
        self.max_disk_cache_bytes = max(0, int(max_disk_cache_bytes))
        self.max_mem_cache_bytes = max(0, int(max_mem_cache_bytes))

        self._tokenizer = None
        self._vae: Flux2Autoencoder | None = None
        self._text_encoder: Qwen3VLTextEncoder | None = None
        self._transformer: Ideogram46Transformer | None = None
        # Each LRU entry stores (payload, nbytes, access_tick) for unified byte-bounded LRU eviction.
        self._prompt_lru: OrderedDict[str, tuple[mx.array, int, int, int]] = OrderedDict()
        self._ref_lru: OrderedDict[str, tuple[mx.array, tuple[int, int], int, int]] = OrderedDict()
        self._lru_tick = 0
        self._max_prompt_lru = 16
        self._max_ref_lru = 32
        self.last_cache_stats: dict[str, int | bool] = {
            "text_cache_used": False,
            "ref_cache_hits": 0,
            "ref_cache_misses": 0,
        }

    def _default_model_revision(self) -> str:
        kind = str(self.layout.get("kind") or "")
        if kind == "mlx_q4":
            return pins.COMMUNITY_MLX4_REVISION
        if kind == "fp8":
            return pins.OFFICIAL_FP8_REVISION
        if kind == "bf16":
            return pins.OFFICIAL_BF16_REVISION
        return kind or "unknown"

    def _should_tile_vae(self, width: int, height: int) -> bool:
        if self.vae_tiling == "on":
            return True
        if self.vae_tiling == "off":
            return False
        # Exact strip-chunked conv2d keeps untiled decode at 1.94 GiB (1 MP) and 3.85 GiB (2 MP).
        # Tile on 16 GB streamed runs above 1 MP (ramc-i46-high-16gb-abc: 1.88 GiB decode) and
        # always above 2.5 MP / 4K (c2_4k_probe2: 2.00 GiB decode vs untiled OOM).
        if self.low_memory == "full" and (width * height) > 1_100_000:
            return True
        return (width * height) > 2_500_000 or max(width, height) > self.vae_tile_size * 2

    def _encoder_quant_sig(self) -> str:
        q_cfg = ""
        cfg_p = self.image_root / "text_encoder" / "config.json"
        if cfg_p.is_file():
            try:
                raw = json.loads(cfg_p.read_text(encoding="utf-8"))
                q = raw.get("quantization") or raw.get("quantization_config") or {}
                if q:
                    q_cfg = json.dumps(q, sort_keys=True, separators=(",", ":"))
            except Exception:
                q_cfg = ""
        return f"kind={self.layout.get('kind')}|qbits={self.quantize_bits}|qcfg={q_cfg}"

    def _chat_template_sig(self, has_references: bool, template: str | None = None) -> str:
        mode_tpl = template if template is not None else ("edit_user_only" if has_references else "t2i_user_assistant")
        jinja_hash = ""
        jp = self.image_root / "tokenizer" / "chat_template.jinja"
        if jp.is_file():
            try:
                jinja_hash = hashlib.sha256(jp.read_bytes()).hexdigest()[:16]
            except OSError:
                jinja_hash = ""
        return f"{mode_tpl}|jinja={jinja_hash}"

    def _model_sig(self) -> str:
        te_fp = _component_fingerprint(self.image_root / "text_encoder")
        tok_fp = _component_fingerprint(self.image_root / "tokenizer")
        return (
            f"{self.image_root.resolve()}|rev={self.model_revision}|te_fp={te_fp}|tok_fp={tok_fp}"
            f"|dtype={self.encoder_dtype}|{self._encoder_quant_sig()}"
        )

    def _vae_sig(self) -> str:
        vae_fp = _component_fingerprint(self.image_root / "vae")
        return (
            f"{self.image_root.resolve()}|vae_rev={self.vae_revision}|vae_fp={vae_fp}"
            f"|kind={self.layout.get('kind')}|chunked={int(_ChunkedConv2d.GLOBAL_ENABLED)}"
        )

    def _prompt_cache_key(
        self,
        prompt: str,
        has_references: bool,
        *,
        original_prompt: str | None = None,
        magic_prompt_text: str | None = None,
        template: str | None = None,
        ref_hashes: Sequence[str] | None = None,
        canvas_size: tuple[int, int] | None = None,
    ) -> str:
        h = hashlib.sha256()
        h.update(b"i46_prompt_v2|")
        h.update(self._model_sig().encode("utf-8"))
        h.update(f"|tpl={self._chat_template_sig(has_references, template)}".encode("utf-8"))
        h.update(f"|ref={int(has_references)}|fk={int(self.use_fast_kernels)}|fr={int(self.use_fast_rope)}".encode("utf-8"))
        rh = ",".join(str(x) for x in (ref_hashes or ()))
        h.update(f"|ref_hashes={rh}".encode("utf-8"))
        sz = f"{int(canvas_size[0])}x{int(canvas_size[1])}" if canvas_size is not None else ""
        h.update(f"|size={sz}".encode("utf-8"))
        orig = prompt if original_prompt is None else str(original_prompt)
        mp_txt = "" if magic_prompt_text is None else str(magic_prompt_text)
        h.update(f"|orig_len={len(orig)}|orig=".encode("utf-8"))
        h.update(orig.encode("utf-8"))
        h.update(f"|mp_len={len(mp_txt)}|mp=".encode("utf-8"))
        h.update(mp_txt.encode("utf-8"))
        h.update(f"|eff_len={len(prompt)}|eff=".encode("utf-8"))
        h.update(prompt.encode("utf-8"))
        return h.hexdigest()

    def _ref_cache_key(self, image: Image.Image, tiled: bool) -> str:
        rgb = image.convert("RGB")
        target = pins.snap_reference_size(*rgb.size)
        img_hash = hash_reference_image(rgb)
        h = hashlib.sha256()
        h.update(b"i46_ref_v2|")
        h.update(self._vae_sig().encode("utf-8"))
        h.update(
            f"|img={img_hash}|sz={rgb.size[0]}x{rgb.size[1]}|tgt={target[0]}x{target[1]}"
            f"|tile={int(tiled)}:{self.vae_tile_size}:{self.vae_tile_overlap}".encode("utf-8")
        )
        return h.hexdigest()

    def mem_cache_bytes(self) -> int:
        """Total bytes currently retained across the in-memory prompt and reference LRU caches."""
        p_bytes = sum(v[2] for v in self._prompt_lru.values())
        r_bytes = sum(v[2] for v in self._ref_lru.values())
        return int(p_bytes + r_bytes)

    def clear_memory_caches(self) -> int:
        """Drop all in-memory prompt/reference caches and return freed bytes."""
        freed = self.mem_cache_bytes()
        self._prompt_lru.clear()
        self._ref_lru.clear()
        gc.collect()
        mx.clear_cache()
        return freed

    def _evict_mem_caches(self, incoming_bytes: int = 0) -> None:
        while len(self._prompt_lru) > self._max_prompt_lru:
            self._prompt_lru.popitem(last=False)
        while len(self._ref_lru) > self._max_ref_lru:
            self._ref_lru.popitem(last=False)
        if self.max_mem_cache_bytes <= 0:
            self._prompt_lru.clear()
            self._ref_lru.clear()
            return
        while (self.mem_cache_bytes() + max(0, int(incoming_bytes))) > self.max_mem_cache_bytes:
            p_oldest = next(iter(self._prompt_lru.items()), None)
            r_oldest = next(iter(self._ref_lru.items()), None)
            if p_oldest is None and r_oldest is None:
                break
            if p_oldest is not None and (r_oldest is None or p_oldest[1][3] <= r_oldest[1][3]):
                self._prompt_lru.popitem(last=False)
            else:
                self._ref_lru.popitem(last=False)

    def _put_prompt_lru(self, key: str, feats: mx.array, num_text: int) -> None:
        nb = _array_nbytes(feats)
        if self.max_mem_cache_bytes <= 0 or nb > self.max_mem_cache_bytes:
            return
        self._prompt_lru.pop(key, None)
        self._evict_mem_caches(incoming_bytes=nb)
        self._lru_tick += 1
        self._prompt_lru[key] = (feats, int(num_text), nb, self._lru_tick)
        self._evict_mem_caches(incoming_bytes=0)

    def _put_ref_lru(self, key: str, z: mx.array, grid: tuple[int, int]) -> None:
        nb = _array_nbytes(z)
        if self.max_mem_cache_bytes <= 0 or nb > self.max_mem_cache_bytes:
            return
        self._ref_lru.pop(key, None)
        self._evict_mem_caches(incoming_bytes=nb)
        self._lru_tick += 1
        self._ref_lru[key] = (z, grid, nb, self._lru_tick)
        self._evict_mem_caches(incoming_bytes=0)

    def _evict_disk_cache(self) -> int:
        """Enforce max_disk_cache_bytes across prompts/ and refs/ by removing oldest files first."""
        if self.cache_dir is None or not self.cache_dir.is_dir():
            return 0
        files: list[tuple[int, int, Path]] = []
        total = 0
        for sub in ("prompts", "refs"):
            d = self.cache_dir / sub
            if not d.is_dir():
                continue
            try:
                for p in d.glob("*.npz"):
                    try:
                        st = p.stat()
                        files.append((st.st_mtime_ns, st.st_size, p))
                        total += st.st_size
                    except OSError:
                        pass
            except OSError:
                pass
        if total <= self.max_disk_cache_bytes:
            return 0
        files.sort(key=lambda item: (item[0], str(item[2])))
        removed = 0
        for _mt, sz, p in files:
            if total <= self.max_disk_cache_bytes:
                break
            try:
                p.unlink()
                total -= sz
                removed += 1
            except OSError:
                pass
        return removed

    def _disk_cache_path(self, subdir: str, key: str) -> Path | None:
        if self.cache_dir is None:
            return None
        return self.cache_dir / subdir / f"{key[:32]}.npz"

    def _get_tokenizer(self):
        if self._tokenizer is None:
            tok_json = self.image_root / "tokenizer" / "tokenizer.json"
            if tok_json.is_file():
                try:
                    from tokenizers import Tokenizer  # noqa: PLC0415
                    self._tokenizer = ("fast", Tokenizer.from_file(str(tok_json)))
                except Exception:
                    self._tokenizer = None
            if self._tokenizer is None:
                from transformers import AutoTokenizer  # noqa: PLC0415
                self._tokenizer = ("hf", AutoTokenizer.from_pretrained(str(self.image_root / "tokenizer")))
        return self._tokenizer

    def _get_vae(self) -> Flux2Autoencoder:
        if self._vae is None:
            self._vae = Flux2Autoencoder(self.image_root / "vae")
        return self._vae

    def _get_transformer(self) -> Ideogram46Transformer:
        stream_dit = self.low_memory == "full"
        if self._transformer is not None:
            if (
                self._transformer.stream_blocks == stream_dit
                and self._transformer.use_fast_kernels == self.use_fast_kernels
                and self._transformer.compile_blocks == (self.compile_blocks and not stream_dit)
            ):
                return self._transformer
            self._transformer.release()
            self._transformer = None
        self._transformer = Ideogram46Transformer(
            self.image_root / "transformer",
            stream_blocks=stream_dit,
            quantize_bits=self.quantize_bits,
            use_fast_kernels=self.use_fast_kernels,
            compile_blocks=self.compile_blocks,
        )
        return self._transformer

    def tokenize(self, prompt: str, *, has_references: bool) -> np.ndarray:
        """Apply exact Ideogram 4.6 chat framing (assistant turn on T2I only)."""
        text = f"<|im_start|>user\n{prompt}<|im_end|>\n"
        if not has_references:
            text += "<|im_start|>assistant\n"
        tok_entry = self._get_tokenizer()
        if isinstance(tok_entry, tuple) and tok_entry[0] == "fast":
            raw_ids = tok_entry[1].encode(text, add_special_tokens=False).ids
        else:
            tok = tok_entry[1] if isinstance(tok_entry, tuple) else tok_entry
            raw_ids = tok(text, add_special_tokens=False)["input_ids"]
        ids = np.asarray(raw_ids, dtype=np.int32)
        if ids.ndim == 1:
            ids = ids[None, :]
        if ids.shape[1] > pins.MAX_TEXT_TOKENS:
            raise ValueError(f"Prompt has {ids.shape[1]} tokens, exceeding limit {pins.MAX_TEXT_TOKENS}.")
        return ids

    def encode_references(
        self,
        ref_images: Sequence[Image.Image],
        *,
        target_canvas: tuple[int, int] | None = None,
    ) -> tuple[mx.array | None, list[tuple[int, int]]]:
        self.last_cache_stats["ref_cache_hits"] = 0
        self.last_cache_stats["ref_cache_misses"] = 0
        if not ref_images:
            return None, []
        is_4k = (
            target_canvas is not None
            and (int(target_canvas[0]) * int(target_canvas[1])) > ULTRA_4K_CACHE_FLUSH_PIXELS
        )
        if is_4k:
            self.clear_memory_caches()
        snapped = pins.check_reference_sizes([im.size for im in ref_images])
        latents: list[mx.array] = []
        grids: list[tuple[int, int]] = []
        vae: Flux2Autoencoder | None = None
        try:
            for im, (sw, sh) in zip(ref_images, snapped):
                # check_reference_sizes may shrink every picture together to fit the shared token budget;
                # encode_image and the cache key size each picture on its own, so hand them the shared size.
                if pins.snap_reference_size(*im.size) != (sw, sh):
                    im = im.convert("RGB").resize((sw, sh), Image.Resampling.BICUBIC)
                use_tile = self._should_tile_vae(sw, sh)
                key = self._ref_cache_key(im, use_tile) if self.ref_cache_enabled else ""
                hit = None
                if self.ref_cache_enabled and key in self._ref_lru:
                    z_arr, g_tup, nb, _ = self._ref_lru[key]
                    self._lru_tick += 1
                    self._ref_lru[key] = (z_arr, g_tup, nb, self._lru_tick)
                    self._ref_lru.move_to_end(key)
                    hit = (z_arr, g_tup)
                elif self.ref_cache_enabled:
                    cp = self._disk_cache_path("refs", key)
                    if cp is not None and cp.is_file():
                        try:
                            with np.load(cp) as data:
                                z_arr = mx.array(data["z"])
                                g_tup = (int(data["gh"]), int(data["gw"]))
                                hit = (z_arr, g_tup)
                                if not is_4k:
                                    self._put_ref_lru(key, z_arr, g_tup)
                            try:
                                os.utime(cp, None)
                            except OSError:
                                pass
                        except Exception:
                            hit = None
                if hit is not None:
                    self.last_cache_stats["ref_cache_hits"] = int(self.last_cache_stats["ref_cache_hits"]) + 1
                    latents.append(hit[0])
                    grids.append(hit[1])
                    continue

                self.last_cache_stats["ref_cache_misses"] = int(self.last_cache_stats["ref_cache_misses"]) + 1
                if vae is None:
                    vae = self._get_vae() if self.keep_warm else Flux2Autoencoder(self.image_root / "vae")
                z, g = vae.encode_image(
                    im,
                    tiled=use_tile,
                    tile_px=self.vae_tile_size,
                    overlap_px=self.vae_tile_overlap,
                )
                latents.append(z)
                grids.append(g)
                if self.ref_cache_enabled:
                    if not is_4k:
                        self._put_ref_lru(key, z, g)
                    cp = self._disk_cache_path("refs", key)
                    if cp is not None:
                        try:
                            cp.parent.mkdir(parents=True, exist_ok=True)
                            tmp = cp.with_suffix(".tmp.npz")
                            np.savez(tmp, z=np.asarray(z, dtype=np.float32), gh=np.int32(g[0]), gw=np.int32(g[1]))
                            tmp.replace(cp)
                            self._evict_disk_cache()
                        except Exception:
                            pass
        finally:
            if vae is not None and not self.keep_warm:
                vae.release()
        ref_cat = mx.concatenate(latents, axis=0)[None, ...]  # (1, N_ref, 512)
        mx.eval(ref_cat)
        return ref_cat, grids

    def encode_prompt(
        self,
        prompt: str,
        *,
        has_references: bool,
        warn_on_caption_issues: bool = False,
        original_prompt: str | None = None,
        magic_prompt_text: str | None = None,
        template: str | None = None,
        ref_hashes: Sequence[str] | None = None,
        canvas_size: tuple[int, int] | None = None,
    ) -> tuple[mx.array, int]:
        issues = verify_prompt_text(prompt)
        if issues and not warn_on_caption_issues:
            raise ValueError("JSON caption check failed:\n" + "\n".join(issues))

        is_4k = (
            canvas_size is not None
            and (int(canvas_size[0]) * int(canvas_size[1])) > ULTRA_4K_CACHE_FLUSH_PIXELS
        )
        if is_4k:
            self.clear_memory_caches()

        self.last_cache_stats["text_cache_used"] = False
        key = (
            self._prompt_cache_key(
                prompt,
                has_references,
                original_prompt=original_prompt,
                magic_prompt_text=magic_prompt_text,
                template=template,
                ref_hashes=ref_hashes,
                canvas_size=canvas_size,
            )
            if self.prompt_cache_enabled
            else ""
        )
        if self.prompt_cache_enabled and key in self._prompt_lru:
            feats, num_text, nb, _ = self._prompt_lru[key]
            self._lru_tick += 1
            self._prompt_lru[key] = (feats, num_text, nb, self._lru_tick)
            self._prompt_lru.move_to_end(key)
            self.last_cache_stats["text_cache_used"] = True
            return feats, num_text
        if self.prompt_cache_enabled:
            cp = self._disk_cache_path("prompts", key)
            if cp is not None and cp.is_file():
                try:
                    with np.load(cp) as data:
                        feats = mx.array(data["feats"])
                        num_text = int(data["num_text"])
                        if not is_4k:
                            self._put_prompt_lru(key, feats, num_text)
                        self.last_cache_stats["text_cache_used"] = True
                    try:
                        os.utime(cp, None)
                    except OSError:
                        pass
                    return feats, num_text
                except Exception:
                    pass

        token_ids = self.tokenize(prompt, has_references=has_references)
        num_text = int(token_ids.shape[1])

        stream_llm = self.low_memory in ("llm", "full")
        te = Qwen3VLTextEncoder(
            self.image_root / "text_encoder",
            compute_dtype=self.encoder_dtype,
            stream_layers=stream_llm,
            quantize_bits=self.quantize_bits,
            use_fast_kernels=self.use_fast_kernels,
            use_fast_rope=self.use_fast_rope,
        )
        try:
            feats = te.encode_tokens(token_ids)
        finally:
            # Always free Qwen3-VL encoder before transformer runs so peak memory stays bounded.
            te.release()

        if self.prompt_cache_enabled:
            if not is_4k:
                self._put_prompt_lru(key, feats, num_text)
            cp = self._disk_cache_path("prompts", key)
            if cp is not None:
                try:
                    cp.parent.mkdir(parents=True, exist_ok=True)
                    tmp = cp.with_suffix(".tmp.npz")
                    np.savez(tmp, feats=np.asarray(feats, dtype=np.float32), num_text=np.int32(num_text))
                    tmp.replace(cp)
                    self._evict_disk_cache()
                except Exception:
                    pass
        return feats, num_text

    def denoise_batch(
        self,
        llm_features: mx.array,
        num_text: int,
        ref_latents: mx.array | None,
        ref_grids: Sequence[tuple[int, int]],
        width: int,
        height: int,
        steps: int,
        seeds: Sequence[int],
        *,
        mu: float = pins.DEFAULT_MU,
        std: float = pins.DEFAULT_STD,
        alpha: float = pins.DEFAULT_ALPHA,
        on_step: Callable[[int, int, float], None] | None = None,
        on_seed_start: Callable[[int, int, int], None] | None = None,
    ) -> list[mx.array]:
        """Denoise one or more seeds sharing a single transformer load & conditioning projection."""
        import time  # noqa: PLC0415

        if (width * height) > ULTRA_4K_CACHE_FLUSH_PIXELS:
            self.clear_memory_caches()

        grid_h = height // pins.OUTPUT_GRID_PX
        grid_w = width // pins.OUTPUT_GRID_PX
        num_image_tokens = grid_h * grid_w

        pos_ids = build_sequence_position_ids(num_text, ref_grids, grid_h, grid_w)
        sched = schedule_for_resolution(height, width, mu=mu, std=std, alpha=alpha)
        step_pairs = sched.step_pairs(steps)

        tf = self._get_transformer()
        out_latents: list[mx.array] = []
        try:
            head_dim = tf.cfg.emb_dim // tf.cfg.num_heads
            cos, sin = compute_mrope_cos_sin(
                pos_ids,
                head_dim=head_dim,
                base=tf.cfg.rope_theta,
                mrope_section=tf.cfg.mrope_section,
                dtype=tf.compute_dtype,
            )
            llm_h, ref_h = tf.prepare_conditioning(llm_features, ref_latents)
            total_seeds = len(seeds)
            for s_idx, seed in enumerate(seeds, start=1):
                if on_seed_start is not None:
                    on_seed_start(s_idx, total_seeds, int(seed))
                z = mx.array(seeded_randn((1, num_image_tokens, tf.cfg.in_channels), int(seed)))
                mx.eval(z)
                for idx, (t_val, s_val) in enumerate(step_pairs, start=1):
                    t0 = time.perf_counter()
                    vel = tf.step(z, t_val, llm_h, ref_h, cos, sin)
                    z = z + vel * float(s_val - t_val)
                    mx.eval(z)
                    if on_step is not None:
                        on_step(idx, len(step_pairs), time.perf_counter() - t0)
                out_latents.append(z)
        finally:
            if not self.keep_warm:
                tf.release()
                self._transformer = None
        return out_latents

    def denoise(
        self,
        llm_features: mx.array,
        num_text: int,
        ref_latents: mx.array | None,
        ref_grids: Sequence[tuple[int, int]],
        width: int,
        height: int,
        steps: int,
        seed: int,
        *,
        mu: float = pins.DEFAULT_MU,
        std: float = pins.DEFAULT_STD,
        alpha: float = pins.DEFAULT_ALPHA,
        on_step: Callable[[int, int, float], None] | None = None,
    ) -> mx.array:
        return self.denoise_batch(
            llm_features,
            num_text,
            ref_latents,
            ref_grids,
            width,
            height,
            steps,
            [seed],
            mu=mu,
            std=std,
            alpha=alpha,
            on_step=on_step,
        )[0]

    def decode(
        self,
        z: mx.array,
        width: int,
        height: int,
        *,
        output_size: tuple[int, int] | None = None,
        snapback: bool = True,
        first_reference: Image.Image | None = None,
    ) -> Image.Image:
        grid_h = height // pins.OUTPUT_GRID_PX
        grid_w = width // pins.OUTPUT_GRID_PX
        use_tile = self._should_tile_vae(width, height)
        vae = self._get_vae() if self.keep_warm else Flux2Autoencoder(self.image_root / "vae")
        try:
            img = vae.decode_latents(
                z,
                grid_h=grid_h,
                grid_w=grid_w,
                tiled=use_tile,
                tile_px=self.vae_tile_size,
                overlap_px=self.vae_tile_overlap,
            )
        finally:
            if not self.keep_warm:
                vae.release()
        if output_size is not None and output_size != (width, height):
            img = img.resize(output_size, Image.Resampling.BICUBIC)
        if snapback and first_reference is not None and img.size == first_reference.size:
            img = apply_snapback(img, first_reference)
        return img

    def close(self) -> None:
        if self._vae is not None:
            self._vae.release()
            self._vae = None
        if self._text_encoder is not None:
            self._text_encoder.release()
            self._text_encoder = None
        if self._transformer is not None:
            self._transformer.release()
            self._transformer = None
        self._prompt_lru.clear()
        self._ref_lru.clear()
        gc.collect()
        mx.clear_cache()
