"""Hailuo H3 small pack: H3 text conditioning from Gemma 4 12B + a "Plato's Key" pk_lora adapter, in MLX.

H3 conditions its DiT on layer 50 of Qwen3-VL-32B (5120 wide, one row per Qwen token, no template).
The adapter file (Hugging Face Alissonerdx/TE-PK-Minimax-H3, ``*_pk_lora_gemma4_12b``, Apache 2.0)
lets a Gemma 4 12B stand in for that 28 GB encoder:

1. Tokenise the prompt with the **Qwen** tokenizer (H3's own token grid).
2. Re-encode every Qwen piece on its own with the Gemma tokenizer, so each Qwen token boundary is
   an exact Gemma token boundary ("forced segmentation"). Prepend Gemma's ``<bos>``.
3. Run the Gemma text tower with a rank-32 LoRA on its language-model linears (applied on the
   activations, so it works on top of our 4-bit copy without touching its weights).
4. Take the hidden state at the *last* Gemma sub-token of every Qwen piece, from five layers
   (embedding output and layers 47, 37, 25, 13 of 48; unnormalised), concatenate (5 x 3840) and map
   to 5120 with the stored affine map ``(x - donor_mean) @ R * scale + target_mean``.
5. Row 0 gets Qwen's universal attention-sink vector (computed once from our own Qwen encoder,
   shipped beside the adapter as ``qwen_token0_sink.npy``), because the map cannot reproduce that outlier row.

Written from the published description of the format (file layout and metadata), not from the
ComfyUI node source. Text-only: the ``pk_lora_vision`` variant (References) is not handled here.
"""

from __future__ import annotations

import json
import os
import stat
from pathlib import Path

import mlx.core as mx
import mlx.nn as nn
import numpy as np
from tokenizers import Tokenizer

from minimax_h3_mlx.config import TAG_TEXT  # the pinned H3 engine (on sys.path)
from .gemma4_tower import Gemma4TextConfig, Gemma4TextTower, sanitize_weights


class _LoRALinear(nn.Module):
    """``base(x) + ((x @ A^T) @ B^T) * scale`` — works for Linear and QuantizedLinear bases."""

    def __init__(self, base: nn.Module, a: mx.array, b: mx.array, scale: float):
        super().__init__()
        self.base = base
        self.lora_a = a
        self.lora_b = b
        self.scale = scale

    def __call__(self, x):
        y = self.base(x)
        delta = (x @ self.lora_a.T.astype(x.dtype)) @ self.lora_b.T.astype(x.dtype)
        return y + (delta * self.scale).astype(y.dtype)


class ContextResidual(nn.Module):
    """Round-2 adapters: a small causal transformer over the donor rows that adds a learned correction to the
    linear map, so a row can use what came before it in the prompt (the linear map sees one row at a time).
    ``out = linear(h) + up(block(down(norm((h - donor_mean) / x_std))))``; ``up`` starts at zero."""

    def __init__(self, d_in: int, d_out: int, dim: int = 768, layers: int = 2, heads: int = 8):
        super().__init__()
        self.x_std = mx.ones((d_in,))
        self.inorm = nn.LayerNorm(d_in)
        self.down = nn.Linear(d_in, dim)
        self.blocks = [nn.TransformerEncoderLayer(dim, heads, mlp_dims=dim * 4, norm_first=True) for _ in range(layers)]
        self.onorm = nn.LayerNorm(dim)
        self.up = nn.Linear(dim, d_out)
        self.up.weight = mx.zeros_like(self.up.weight)
        self.up.bias = mx.zeros_like(self.up.bias)

    def __call__(self, hc: mx.array, pad_mask: mx.array | None = None) -> mx.array:
        """hc: (B, T, d_in) already minus donor_mean. pad_mask: (B, T) bool, True = real row."""
        z = self.down(self.inorm(hc / self.x_std))
        T = z.shape[1]
        mask = nn.MultiHeadAttention.create_additive_causal_mask(T).astype(z.dtype)
        if pad_mask is not None:
            mask = mask[None, None] + mx.where(pad_mask[:, None, None, :], 0.0, -1e9).astype(z.dtype)
        for b in self.blocks:
            z = b(z, mask)
        return self.up(self.onorm(z))


def _is_macos_metadata_file(path: Path) -> bool:
    """True only for positively identified AppleDouble (._*) or .DS_Store small regular files."""
    p = Path(path)
    name = p.name
    is_ad = name.startswith("._") and len(name) > 2
    is_ds = name == ".DS_Store"
    if not (is_ad or is_ds):
        return False
    try:
        st = os.lstat(p)
    except OSError:
        return False
    if not stat.S_ISREG(st.st_mode):
        return False
    min_size = 4 if is_ad else 8
    if st.st_size < min_size or st.st_size > 1024 * 1024:
        return False
    try:
        fd = os.open(p, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    except OSError:
        return False
    try:
        head = os.read(fd, 8)
    except OSError:
        return False
    finally:
        os.close(fd)
    if is_ad:
        return len(head) >= 4 and head[:4] == b"\x00\x05\x16\x07"
    return head == b"\x00\x00\x00\x01Bud1"


def _shards(path: Path) -> list[Path]:
    index = path / "model.safetensors.index.json"
    if index.exists():
        names = sorted(set(json.loads(index.read_text()).get("weight_map", {}).values()))
        found = [path / n for n in names if (path / n).exists()]
        if found:
            return found
    found = [
        p for p in sorted(path.glob("*.safetensors"))
        if not _is_macos_metadata_file(p)
    ]
    if not found:
        raise FileNotFoundError(f"no safetensors in {path}")
    return found


def load_gemma_tower(model_dir: str | Path) -> Gemma4TextTower:
    """Build and load the Gemma 4 text tower from a (possibly 4-bit) pack directory."""
    model_dir = Path(model_dir)
    raw = json.loads((model_dir / "config.json").read_text())
    config = Gemma4TextConfig.from_dict(raw)
    tower = Gemma4TextTower(config)
    weights: dict[str, mx.array] = {}
    for shard in _shards(model_dir):
        weights.update(mx.load(str(shard)))
    weights = sanitize_weights(weights, config)
    quantized = {k.rsplit(".scales", 1)[0] for k in weights if k.endswith(".scales")}
    if quantized:
        q = raw.get("quantization") or {}
        bits, group = int(q.get("bits", 4)), int(q.get("group_size", 64))
        nn.quantize(
            tower, group_size=group, bits=bits,
            class_predicate=lambda p, m: p in quantized and isinstance(m, (nn.Linear, nn.Embedding)),
        )
    tower.load_weights(list(weights.items()), strict=True)
    mx.eval(tower.parameters())
    return tower


def attach_lora(tower: Gemma4TextTower, adapter: dict[str, mx.array], rank: float, alpha: float) -> int:
    """Wrap every language-model linear named in ``te_lora.*`` with its LoRA pair. Returns the count."""
    scale = alpha / max(rank, 1.0)
    pairs: dict[str, dict[str, mx.array]] = {}
    for key, value in adapter.items():
        if not key.startswith("te_lora."):
            continue
        body = key[len("te_lora."):]
        mod, _, which = body.rpartition(".")
        pairs.setdefault(mod, {})[which] = value
    count = 0
    for mod_path, ab in pairs.items():
        parts = mod_path.split(".")
        if parts[0] != "layers":
            raise ValueError(f"unexpected adapter module path {mod_path!r}")
        layer = tower.layers[int(parts[1])]
        parent = layer
        for name in parts[2:-1]:
            parent = getattr(parent, name)
        leaf = parts[-1]
        base = getattr(parent, leaf)
        setattr(parent, leaf, _LoRALinear(base, ab["lora_A"], ab["lora_B"], scale))
        count += 1
    return count


class _HFTok:
    """tokenizers-style shim over the transformers tokenizer H3's own encoder uses (with the
    corrected pre-tokenizer regex), so the Qwen token grid matches today's encoder row for row."""

    def __init__(self, tok):
        self.tok = tok

    def encode(self, text, add_special_tokens=False):
        class _R:
            pass
        r = _R()
        r.ids = self.tok(text, add_special_tokens=add_special_tokens)["input_ids"]
        return r

    def decode(self, ids, skip_special_tokens=False):
        return self.tok.decode(ids, skip_special_tokens=skip_special_tokens)


def _qwen_tokenizer(path: Path):
    try:
        from transformers import AutoTokenizer
        return _HFTok(AutoTokenizer.from_pretrained(str(path.parent if path.is_file() else path),
                                                    fix_mistral_regex=True))
    except Exception:  # transformers missing: the raw file (may differ by a token on long prompts)
        return Tokenizer.from_file(str(path if path.is_file() else path / "tokenizer.json"))


class GemmaPKTextEncoder:
    """Drop-in for ``MiniMaxH3TextEncoder.encode`` (text only): ``(1, T, 5120)`` bf16 rows + tags."""

    def __init__(self, gemma_dir: str | Path, adapter_path: str | Path, qwen_tokenizer: str | Path,
                 sink_path: str | Path | None = None, lora: bool = True, verbose: bool = False):
        gemma_dir = Path(gemma_dir)
        self.tower = load_gemma_tower(gemma_dir)
        adapter = mx.load(str(adapter_path))
        with open(adapter_path, "rb") as fh:
            import struct
            n = struct.unpack("<Q", fh.read(8))[0]
            meta = json.loads(fh.read(n)).get("__metadata__", {})
        if meta.get("alignment") != "forced_qwen_seg":
            raise ValueError(f"adapter alignment {meta.get('alignment')!r} is not forced_qwen_seg")
        self.meta = meta
        self.layers = [int(v) for v in json.loads(meta["donor_layers"])]
        self.lora_count = 0
        if lora and meta.get("has_te_lora", "").lower() == "true":
            self.lora_count = attach_lora(self.tower, adapter, float(meta.get("lora_rank", 32)),
                                          float(meta.get("lora_alpha", meta.get("lora_rank", 32))))
        self.R = adapter["R"].astype(mx.float32)
        self.scale = adapter["scale"].astype(mx.float32).reshape(())
        self.donor_mean = adapter["donor_mean"].astype(mx.float32)
        self.target_mean = adapter["target_mean"].astype(mx.float32)
        self.d_target = int(self.R.shape[1])
        mx.eval(self.R, self.scale, self.donor_mean, self.target_mean)
        self.ctx = None
        if meta.get("ctx"):
            cfg = json.loads(meta["ctx"])
            self.ctx = ContextResidual(int(self.R.shape[0]), self.d_target, **cfg)
            self.ctx.load_weights([(k[len("ctx."):], v.astype(mx.float32)) for k, v in adapter.items() if k.startswith("ctx.")], strict=True)
            mx.eval(self.ctx.parameters())
        self.gemma_tok = Tokenizer.from_file(str(gemma_dir / "tokenizer.json"))
        self.qwen_tok = _qwen_tokenizer(Path(qwen_tokenizer))
        self.bos = 2
        self.sink = None
        if sink_path is not None and Path(sink_path).exists():
            self.sink = mx.array(np.load(sink_path).astype(np.float32).reshape(1, 1, -1))
        self.verbose = verbose

    # -- tokens ------------------------------------------------------------------------------

    def forced_segmentation(self, prompt: str, q_ids: list[int] | None = None) -> tuple[list[int], list[int]]:
        """Gemma ids (no bos) and the index of the last Gemma id of each Qwen token."""
        if q_ids is None:
            q_ids = self.qwen_tok.encode(prompt, add_special_tokens=False).ids
        if not q_ids:
            raise ValueError("empty prompt")
        space = self.gemma_tok.encode(" ", add_special_tokens=False).ids or [0]
        seq: list[int] = []
        last: list[int] = []
        for tid in q_ids:
            piece = self.qwen_tok.decode([tid], skip_special_tokens=False)
            sub = self.gemma_tok.encode(piece, add_special_tokens=False).ids or space
            seq.extend(sub)
            last.append(len(seq) - 1)
        return seq, last

    # -- encode ------------------------------------------------------------------------------

    def hidden(self, prompt: str, q_ids: list[int] | None = None) -> tuple[mx.array, list[int]]:
        """The five concatenated Gemma layers at the selected rows: ``(T, 5*3840)`` float32."""
        seq, last = self.forced_segmentation(prompt, q_ids)
        ids = mx.array([[self.bos] + seq], dtype=mx.int32)
        states = self.tower.all_hidden_states(ids)  # 49 entries: embeddings + 48 layers
        sel = mx.array([i + 1 for i in last], dtype=mx.int32)
        picks = [states[i][0][sel].astype(mx.float32) for i in self.layers]
        return mx.concatenate(picks, axis=-1), last

    def project(self, h: mx.array) -> mx.array:
        hc = h - self.donor_mean
        out = (hc @ self.R) * self.scale + self.target_mean
        if self.ctx is not None:
            out = out + self.ctx(hc[None])[0]
        return out

    def encode_segments(self, segments: list[str]) -> tuple[mx.array, np.ndarray]:
        """Remake's text-only presentation (the engine's ``encode_segments``): each segment is
        tokenised on its own with the Qwen tokenizer, so the H3 token grid is the one the real
        encoder would see; the rows then come from Gemma exactly as in ``encode``."""
        q_ids: list[int] = []
        for segment in segments:
            if not isinstance(segment, str):
                raise ValueError(f"every segment must be a string, got {type(segment).__name__}.")
            q_ids.extend(self.qwen_tok.encode(segment, add_special_tokens=False).ids)
        return self.encode("", q_ids=q_ids)

    def encode(self, prompt: str, images: list | None = None, label_format: str = "",
               q_ids: list[int] | None = None) -> tuple[mx.array, np.ndarray]:
        if images:
            raise NotImplementedError("text-only adapter: References need the vision variant / the Qwen encoder")
        h, _ = self.hidden(prompt, q_ids)
        out = self.project(h)
        if self.sink is not None:
            out = mx.concatenate([self.sink[0], out[1:]], axis=0)
        out = out[None].astype(mx.bfloat16)
        mx.eval(out)
        return out, np.full((out.shape[1],), TAG_TEXT, dtype=np.int64)
