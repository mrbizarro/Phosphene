"""Lazy safetensors shard reader supporting BF16, weight-only FP8 (e4m3fn), and MLX Q4 checkpoints.

Uses ``os.pread`` to stream individual layers/blocks into MLX without ever
materializing multi-gigabyte shards in RAM. Handles all three Ideogram 4.6 Dev
weight formats transparently:
  1. Official diffusers BF16 (``ideogram-ai/Ideogram-4.6-dev``) — fuses split
     ``to_q``/``to_k``/``to_v`` -> ``qkv`` and renames ``to_out.0`` -> ``o``.
  2. Official weight-only FP8 (``ideogram-ai/Ideogram-4.6-dev-fp8``) — decodes
     OCP ``float8_e4m3fn`` weights via an exact 256-entry LUT multiplied by
     per-row float32 ``weight_scale``.
  3. Pre-quantized MLX affine Q4 g64 (``Ouinche/Ideogram-4.6-dev-MLX-4bit``) —
     loads ``weight`` / ``scales`` / ``biases`` triples directly for
     ``mlx.nn.QuantizedLinear`` and ``mlx.nn.QuantizedEmbedding``.
"""
from __future__ import annotations

import json
import os
import struct
from pathlib import Path
from typing import Iterable

import mlx.core as mx
import mlx.nn as nn
import numpy as np

# ---------------------------------------------------------------------------
# Exact 256-entry OCP float8_e4m3fn -> float32 lookup table (no torch needed)
# ---------------------------------------------------------------------------


def _build_fp8_e4m3fn_lut() -> np.ndarray:
    lut = np.zeros(256, dtype=np.float32)
    for b in range(256):
        sign = -1.0 if (b & 0x80) else 1.0
        exp = (b >> 3) & 0x0F
        mant = b & 0x07
        if exp == 0:
            val = sign * (mant / 8.0) * (2.0 ** -6)
        elif exp == 15 and mant == 7:
            val = np.nan
        else:
            val = sign * (1.0 + mant / 8.0) * (2.0 ** (exp - 7))
        lut[b] = np.float32(val)
    return lut


FP8_E4M3FN_LUT: np.ndarray = _build_fp8_e4m3fn_lut()


def decode_fp8_e4m3fn(raw_u8: np.ndarray) -> np.ndarray:
    """Decode uint8-viewed OCP float8_e4m3fn bytes to float32."""
    return FP8_E4M3FN_LUT[raw_u8]


_ST_DTYPE_INFO: dict[str, tuple[np.dtype, mx.Dtype | None]] = {
    "BF16": (np.dtype("<u2"), mx.bfloat16),
    "F16": (np.dtype("<f2"), mx.float16),
    "F32": (np.dtype("<f4"), mx.float32),
    "F64": (np.dtype("<f8"), mx.float32),
    "U32": (np.dtype("<u4"), mx.uint32),
    "I32": (np.dtype("<i4"), mx.int32),
    "I64": (np.dtype("<i8"), mx.int64),
    "U8": (np.dtype("<u1"), mx.uint8),
    "I8": (np.dtype("<i1"), mx.int8),
    "F8_E4M3": (np.dtype("<u1"), None),
    "BOOL": (np.dtype("?"), mx.bool_),
}


class SafetensorsShard:
    """Header-indexed handle to a single safetensors file using ``os.pread``."""

    def __init__(self, path: Path) -> None:
        self.path = Path(path)
        self._fd = os.open(str(self.path), os.O_RDONLY)
        try:
            hdr_len_raw = os.pread(self._fd, 8, 0)
            if len(hdr_len_raw) != 8:
                raise ValueError(f"truncated safetensors header in {self.path}")
            (hdr_len,) = struct.unpack("<Q", hdr_len_raw)
            hdr_raw = os.pread(self._fd, hdr_len, 8)
            if len(hdr_raw) != hdr_len:
                raise ValueError(f"truncated safetensors metadata in {self.path}")
            self._data_offset = 8 + hdr_len
            meta = json.loads(hdr_raw.decode("utf-8"))
            meta.pop("__metadata__", None)
            self.tensors: dict[str, dict] = meta
        except Exception:
            os.close(self._fd)
            self._fd = -1
            raise

    def close(self) -> None:
        if self._fd >= 0:
            os.close(self._fd)
            self._fd = -1

    def __del__(self) -> None:
        try:
            self.close()
        except Exception:
            pass

    def keys(self) -> Iterable[str]:
        return self.tensors.keys()

    def dtype_of(self, key: str) -> str:
        return str(self.tensors[key]["dtype"])

    def shape_of(self, key: str) -> tuple[int, ...]:
        return tuple(int(d) for d in self.tensors[key]["shape"])

    def get(self, key: str, *, cast_fp8_dtype: mx.Dtype = mx.bfloat16) -> mx.array:
        info = self.tensors[key]
        st_dtype = info["dtype"]
        shape = tuple(int(d) for d in info["shape"])
        start, end = info["data_offsets"]
        nbytes = int(end) - int(start)
        raw = os.pread(self._fd, nbytes, self._data_offset + int(start))
        if len(raw) != nbytes:
            raise IOError(f"short read for {key} in {self.path}: {len(raw)} != {nbytes}")
        np_dt, mx_dt = _ST_DTYPE_INFO[st_dtype]
        arr_np = np.frombuffer(raw, dtype=np_dt).reshape(shape)
        if st_dtype == "BF16":
            return mx.array(arr_np).view(mx.bfloat16)
        if st_dtype == "F8_E4M3":
            f32 = decode_fp8_e4m3fn(arr_np)
            arr = mx.array(f32)
            return arr.astype(cast_fp8_dtype) if cast_fp8_dtype != mx.float32 else arr
        if st_dtype == "F64":
            return mx.array(arr_np.astype(np.float32))
        arr = mx.array(arr_np)
        return arr if mx_dt is None or arr.dtype == mx_dt else arr.astype(mx_dt)


class ComponentStore:
    """Lazy multi-shard reader for one component folder (transformer, text_encoder, vae)."""

    def __init__(self, comp_dir: Path, *, index_candidates: tuple[str, ...] = (
        "diffusion_pytorch_model.safetensors.index.json",
        "model.safetensors.index.json",
    ), single_candidates: tuple[str, ...] = (
        "diffusion_pytorch_model.safetensors",
        "model.safetensors",
        "0.safetensors",
    )) -> None:
        self.root = Path(comp_dir)
        self.index: dict[str, str] = {}
        self._shards: dict[str, SafetensorsShard] = {}

        found_index = None
        for cand in index_candidates:
            p = self.root / cand
            if p.is_file():
                found_index = p
                break
        if found_index is not None:
            data = json.loads(found_index.read_text(encoding="utf-8"))
            self.index = {str(k): str(v) for k, v in (data.get("weight_map") or {}).items()}
        else:
            single = None
            for cand in single_candidates:
                p = self.root / cand
                if p.is_file():
                    single = cand
                    break
            if single is None:
                st_files = sorted(f.name for f in self.root.glob("*.safetensors"))
                if not st_files:
                    raise FileNotFoundError(f"no safetensors weights found in {self.root}")
                for fn in st_files:
                    sh = self._shard(fn)
                    for k in sh.keys():
                        self.index[k] = fn
            else:
                sh = self._shard(single)
                for k in sh.keys():
                    self.index[k] = single

    def _shard(self, fname: str) -> SafetensorsShard:
        sh = self._shards.get(fname)
        if sh is None:
            sh = SafetensorsShard(self.root / fname)
            self._shards[fname] = sh
        return sh

    def has(self, key: str) -> bool:
        return key in self.index

    def keys(self) -> Iterable[str]:
        return self.index.keys()

    def get(self, key: str, *, cast_fp8_dtype: mx.Dtype = mx.bfloat16) -> mx.array:
        return self._shard(self.index[key]).get(key, cast_fp8_dtype=cast_fp8_dtype)

    def get_optional(self, key: str) -> mx.array | None:
        if key not in self.index:
            return None
        return self.get(key)

    def is_quantized_mlx(self, prefix: str) -> bool:
        return f"{prefix}.scales" in self.index and f"{prefix}.biases" in self.index

    def is_fp8_linear(self, prefix: str) -> bool:
        return f"{prefix}.weight_scale" in self.index

    def load_linear_weights(
        self,
        prefix: str,
        *,
        compute_dtype: mx.Dtype = mx.bfloat16,
        quantize_bits: int | None = None,
        group_size: int = 64,
    ) -> dict[str, mx.array]:
        """Load weights for a linear layer, handling MLX Q4, weight-only FP8, and BF16."""
        out: dict[str, mx.array] = {}
        if self.is_quantized_mlx(prefix):
            out["weight"] = self.get(f"{prefix}.weight")
            out["scales"] = self.get(f"{prefix}.scales")
            out["biases"] = self.get(f"{prefix}.biases")
            b = self.get_optional(f"{prefix}.bias")
            if b is not None:
                out["bias"] = b.astype(compute_dtype)
            return out

        if self.is_fp8_linear(prefix):
            w_f32 = self.get(f"{prefix}.weight", cast_fp8_dtype=mx.float32)
            scale = self.get(f"{prefix}.weight_scale").astype(mx.float32)
            w = (w_f32 * scale[:, None]).astype(compute_dtype)
        else:
            w = self.get(f"{prefix}.weight").astype(compute_dtype)

        if quantize_bits in (4, 8) and w.ndim == 2 and w.shape[-1] % group_size == 0:
            qw, qs, qb = mx.quantize(w, group_size=group_size, bits=quantize_bits)
            out["weight"] = qw
            out["scales"] = qs
            out["biases"] = qb
        else:
            out["weight"] = w

        b = self.get_optional(f"{prefix}.bias")
        if b is not None:
            out["bias"] = b.astype(compute_dtype)
        return out

    def load_qkv_weights(
        self,
        layer_prefix: str,
        *,
        compute_dtype: mx.Dtype = mx.bfloat16,
        quantize_bits: int | None = None,
        group_size: int = 64,
    ) -> dict[str, mx.array]:
        """Load fused attention QKV (either pre-fused ``.qkv`` or split ``.to_q/.to_k/.to_v``)."""
        fused_prefix = f"{layer_prefix}.qkv"
        if self.has(f"{fused_prefix}.weight"):
            return self.load_linear_weights(
                fused_prefix, compute_dtype=compute_dtype, quantize_bits=quantize_bits, group_size=group_size
            )
        parts = []
        for name in ("to_q", "to_k", "to_v"):
            p = f"{layer_prefix}.{name}"
            d = self.load_linear_weights(p, compute_dtype=compute_dtype, quantize_bits=None)
            parts.append(d["weight"])
        w = mx.concatenate(parts, axis=0)
        if quantize_bits in (4, 8) and w.shape[-1] % group_size == 0:
            qw, qs, qb = mx.quantize(w, group_size=group_size, bits=quantize_bits)
            return {"weight": qw, "scales": qs, "biases": qb}
        return {"weight": w}

    def load_o_weights(
        self,
        layer_prefix: str,
        *,
        compute_dtype: mx.Dtype = mx.bfloat16,
        quantize_bits: int | None = None,
        group_size: int = 64,
    ) -> dict[str, mx.array]:
        """Load attention output projection (``.o`` or diffusers ``.to_out.0``)."""
        if self.has(f"{layer_prefix}.o.weight"):
            return self.load_linear_weights(
                f"{layer_prefix}.o", compute_dtype=compute_dtype, quantize_bits=quantize_bits, group_size=group_size
            )
        return self.load_linear_weights(
            f"{layer_prefix}.to_out.0", compute_dtype=compute_dtype, quantize_bits=quantize_bits, group_size=group_size
        )

    def close(self) -> None:
        for sh in self._shards.values():
            sh.close()
        self._shards.clear()


def apply_linear_dict(mod: nn.Module, weights: dict[str, mx.array], group_size: int = 64, bits: int = 4) -> nn.Module:
    """Return an ``nn.Linear`` or ``nn.QuantizedLinear`` populated from ``weights``."""
    if "scales" in weights and "biases" in weights:
        qw = weights["weight"]
        qs = weights["scales"]
        qb = weights["biases"]
        # Infer bits from packed uint32 width vs scales width:
        # in_features = scales.shape[-1] * group_size; packed = in_features * bits // 32
        in_features = int(qs.shape[-1]) * group_size
        out_features = int(qw.shape[0])
        inferred_bits = max(2, int(round(int(qw.shape[-1]) * 32 / max(1, in_features))))
        has_bias = "bias" in weights
        ql = nn.QuantizedLinear(in_features, out_features, bias=has_bias, group_size=group_size, bits=inferred_bits)
        ql.weight = qw
        ql.scales = qs
        ql.biases = qb
        if has_bias:
            ql.bias = weights["bias"]
        return ql
    w = weights["weight"]
    has_bias = "bias" in weights
    lin = nn.Linear(int(w.shape[1]), int(w.shape[0]), bias=has_bias)
    lin.weight = w
    if has_bias:
        lin.bias = weights["bias"]
    return lin


def detect_checkpoint_layout(model_dir: Path) -> dict[str, Path | str | None]:
    """Detect layout of an Ideogram 4.6 Dev checkpoint directory.

    Returns dict with keys:
      - ``kind``: ``"mlx_q4"`` | ``"diffusers_fp8"`` | ``"diffusers_bf16"``
      - ``image_root``: directory containing ``transformer/``, ``text_encoder/``, ``vae/``, ``tokenizer/``
      - ``magic_prompt_dir``: ``magic-prompt/`` (baked MLX VLM) or ``magic_prompt_lora/`` (PEFT adapter) or None
      - ``magic_prompt_kind``: ``"mlx_vlm"`` | ``"peft_lora"`` | None
    """
    root = Path(model_dir)
    if (root / "image-model" / "transformer").is_dir():
        img_root = root / "image-model"
        kind = "mlx_q4"
    elif (root / "transformer").is_dir():
        img_root = root
        te_cfg = img_root / "text_encoder" / "config.json"
        is_fp8 = False
        if te_cfg.is_file():
            try:
                is_fp8 = bool(json.loads(te_cfg.read_text(encoding="utf-8")).get("ideogram_fp8_weight_only", False))
            except Exception:
                is_fp8 = False
        kind = "diffusers_fp8" if is_fp8 else "diffusers_bf16"
    else:
        raise FileNotFoundError(
            f"Unrecognized Ideogram 4.6 checkpoint layout at {root}: "
            "expected transformer/ or image-model/transformer/"
        )

    mp_dir: Path | None = None
    mp_kind: str | None = None
    if (root / "magic-prompt" / "config.json").is_file():
        mp_dir = root / "magic-prompt"
        mp_kind = "mlx_vlm"
    elif (root / "magic_prompt_lora" / "adapter_config.json").is_file():
        mp_dir = root / "magic_prompt_lora"
        mp_kind = "peft_lora"
    elif (img_root / "magic_prompt_lora" / "adapter_config.json").is_file():
        mp_dir = img_root / "magic_prompt_lora"
        mp_kind = "peft_lora"

    return {
        "kind": kind,
        "image_root": img_root,
        "magic_prompt_dir": mp_dir,
        "magic_prompt_kind": mp_kind,
    }
