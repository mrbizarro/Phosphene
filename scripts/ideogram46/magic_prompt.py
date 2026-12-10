"""Local offline Magic Prompt expander for Ideogram 4.6 Dev.

Supports BOTH checkpoint formats natively in MLX (no API key, 100% local):
  1. Baked MLX 4-bit Qwen3-VL model (``magic-prompt/`` via ``mlx_vlm``): supports
     both T2I (brief -> JSON caption) and multimodal I2I (reference images ->
     instruction_caption).
  2. Official ``magic_prompt_lora/`` PEFT adapter + ``lm_head.safetensors`` beside
     official ``text_encoder/`` weights: applies ``B(A(x)) * alpha / r`` on top of
     Qwen3-VL in MLX with KV-cache decoding (T2I brief -> JSON caption, and
     multimodal I2I instruction_caption: the reference pictures run through the
     Qwen3-VL vision tower in ``magic_prompt_lora/vision_tower/``, see
     ``qwen3vl_vision.py``).
"""
from __future__ import annotations

import gc
import io
import json
import math
from pathlib import Path
from typing import Sequence

import mlx.core as mx
import mlx.nn as nn
import numpy as np
from PIL import Image

from .caption import (
    extract_instruction_caption,
    is_json_prompt,
    lowest_terms_aspect,
    normalize_t2i_caption,
    strip_code_fences,
)
from .weights import ComponentStore, SafetensorsShard, apply_linear_dict

REFERENCE_MAX_SIDE_PX = 1024
REFERENCE_JPEG_QUALITY = 90
DEFAULT_MAX_NEW_TOKENS = 2048

_FALLBACK_PROMPTS = {
    "text_to_image_brief": (
        "You are a visual prompt expander. Given an aspect ratio and short prompt, "
        'return ONLY a JSON object {"aspect_ratio": "W:H", "prompt": "<rich visual brief>"} '
        "preserving any quoted text verbatim."
    ),
    "text_to_image_caption": (
        "You are an Ideogram 4.6 structured caption writer. Given an aspect ratio and visual brief, "
        "return ONLY a minified JSON caption object with keys high_level_description, style_description "
        "(aesthetics, lighting, photo OR art_style, medium, optional uppercase #RRGGBB color_palette), "
        "and compositional_deconstruction (background, elements with type 'obj' or 'text')."
    ),
    "image_to_image": (
        "You are an Ideogram 4.6 image-editing instruction writer. Given reference images, their aspect "
        'ratios, and a user edit request, return ONLY a JSON object containing "instruction_caption" '
        "with keys high_level_instruction, content_change_instructions, content_that_stay_the_same, "
        "style_change_instructions, and style_that_stay_the_same (each list item having type and desc)."
    ),
}


def shrink_reference(image: Image.Image) -> Image.Image:
    if max(image.size) <= REFERENCE_MAX_SIDE_PX:
        return image.convert("RGB")
    im = image.convert("RGB").copy()
    im.thumbnail((REFERENCE_MAX_SIDE_PX, REFERENCE_MAX_SIDE_PX), Image.Resampling.BICUBIC)
    buf = io.BytesIO()
    im.save(buf, format="JPEG", quality=REFERENCE_JPEG_QUALITY)
    buf.seek(0)
    return Image.open(buf).convert("RGB")


def load_system_prompts(magic_dir: Path | None) -> dict[str, str]:
    out = dict(_FALLBACK_PROMPTS)
    if magic_dir is None:
        return out
    for cand in (magic_dir / "system_prompts.json", magic_dir.parent / "magic_prompt_lora" / "system_prompts.json"):
        if cand.is_file():
            try:
                raw = json.loads(cand.read_text(encoding="utf-8"))
                for k in ("text_to_image_brief", "text_to_image_caption", "image_to_image"):
                    entry = raw.get(k)
                    if isinstance(entry, dict) and isinstance(entry.get("text"), str) and entry["text"].strip():
                        out[k] = entry["text"]
                    elif isinstance(entry, str) and entry.strip():
                        out[k] = entry
                break
            except Exception:
                pass
    return out


def parse_brief(response: str) -> str:
    cleaned = strip_code_fences(response)
    try:
        data = json.loads(cleaned)
    except json.JSONDecodeError:
        data = None
    brief = data.get("prompt") if isinstance(data, dict) else None
    if isinstance(brief, str) and brief.strip():
        return brief.strip()
    raise RuntimeError(f"Magic Prompt returned no brief: {cleaned[:300]}")


def _sample_next_token(logits: mx.array, temperature: float, top_p: float, top_k: int) -> int:
    """Nucleus + top-k sampling on 1D logits array."""
    if temperature <= 1e-5:
        return int(mx.argmax(logits).item())
    scaled = (logits.astype(mx.float32) / float(temperature))
    probs = mx.softmax(scaled, axis=-1)
    p_np = np.asarray(probs, dtype=np.float32)
    if top_k > 0 and top_k < p_np.shape[0]:
        idx = np.argpartition(p_np, -top_k)[-top_k:]
        mask = np.zeros_like(p_np, dtype=bool)
        mask[idx] = True
        p_np = np.where(mask, p_np, 0.0)
    order = np.argsort(p_np)[::-1]
    sorted_p = p_np[order]
    if 0.0 < top_p < 1.0:
        cdf = np.cumsum(sorted_p)
        cut = int(np.searchsorted(cdf, top_p)) + 1
        sorted_p = sorted_p[: max(1, cut)]
        order = order[: max(1, cut)]
    total = float(sorted_p.sum())
    if total <= 0.0:
        return int(order[0])
    sorted_p = sorted_p / total
    choice = int(np.random.choice(len(order), p=sorted_p))
    return int(order[choice])


class _LoraLinear(nn.Module):
    """Wraps a base linear layer with an optional PEFT LoRA (B @ A * scale)."""

    def __init__(self, base: nn.Module, lora_a: mx.array | None, lora_b: mx.array | None, scale: float) -> None:
        super().__init__()
        self.base = base
        self.lora_a = lora_a
        self.lora_b = lora_b
        self.scale = float(scale)

    def __call__(self, x: mx.array) -> mx.array:
        y = self.base(x)
        if self.lora_a is not None and self.lora_b is not None:
            delta = (x.astype(self.lora_a.dtype) @ self.lora_a.T) @ self.lora_b.T
            y = y + (delta * self.scale).astype(y.dtype)
        return y


def _chat_text(system_text: str, user_text: str, image_counts: Sequence[int] | None = None) -> str:
    """Qwen chat prompt; pictures go first in the user turn, one vision block each.

    Shared by the baked ``mlx_vlm`` path and the PEFT path so both place image
    tokens identically. With no pictures the text is byte-identical to the
    text-only template.
    """
    img_blocks = "".join(
        "<|vision_start|>" + ("<|image_pad|>" * int(cnt)) + "<|vision_end|>" for cnt in (image_counts or ())
    )
    return (
        f"<|im_start|>system\n{system_text}<|im_end|>\n"
        f"<|im_start|>user\n{img_blocks}{user_text}<|im_end|>\n"
        "<|im_start|>assistant\n"
    )


def _edit_user_text(prompt: str, reference_images: Sequence[Image.Image]) -> str:
    lines = [f"  image {i}: {lowest_terms_aspect(*im.size)}" for i, im in enumerate(reference_images, start=1)]
    return "REFERENCE IMAGE ASPECT RATIOS:\n" + "\n".join(lines) + f"\n\nUSER PROMPT:\n{prompt}"


class _QwenVLDecoder:
    """Qwen3-VL language model in MLX: KV-cache decoding, optional vision input.

    ``layers`` hold callables (plain, Q4 or LoRA-wrapped linears), so the same
    loop serves the official PEFT pack and an ``mlx_vlm``-layout checkpoint.
    With pictures, the prefill step (1) replaces each ``<|image_pad|>``
    embedding with the vision tower's merged token, (2) gives image tokens 3D
    (t, row, col) MRoPE positions, and (3) adds the deepstack features to the
    hidden states at the image positions after the first decoder layers --
    the three things that make the model see rather than read an aspect ratio.
    """

    def __init__(
        self,
        cfg,
        *,
        embed: nn.Module,
        layers: list[dict],
        final_norm_w: mx.array,
        lm_head: nn.Module,
        vision=None,
        image_token_id: int = 151655,
    ) -> None:
        self.cfg = cfg
        self.embed = embed
        self.layers = layers
        self.final_norm_w = final_norm_w
        self.lm_head = lm_head
        self.vision = vision
        self.image_token_id = int(image_token_id)
        self.scale_attn = 1.0 / math.sqrt(float(cfg.head_dim))

    def _step(self, ids: np.ndarray, pos_3d: np.ndarray, kv: list, inject=None) -> mx.array:
        from .models import _apply_rotary_pos_emb, _rms_norm, compute_mrope_cos_sin  # noqa: PLC0415

        cfg = self.cfg
        B, L = ids.shape
        cos, sin = compute_mrope_cos_sin(
            pos_3d, head_dim=cfg.head_dim, base=cfg.rope_theta, mrope_section=cfg.mrope_section, dtype=mx.bfloat16
        )
        h = self.embed(mx.array(ids)).astype(mx.bfloat16)
        img_idx = feats = None
        deep: list[mx.array] = []
        if inject is not None:
            img_idx, feats, deep = inject
            h0 = h[0]
            h0[img_idx] = feats.astype(h0.dtype)
            h = h0[None]
        mask = "causal" if L > 1 else None
        for li, lyr in enumerate(self.layers):
            hn = _rms_norm(h, lyr["in_norm"], cfg.rms_norm_eps)
            q = _rms_norm(lyr["q"](hn).reshape(B, L, cfg.num_attention_heads, cfg.head_dim), lyr["q_norm"], cfg.rms_norm_eps).transpose(0, 2, 1, 3)
            k = _rms_norm(lyr["k"](hn).reshape(B, L, cfg.num_key_value_heads, cfg.head_dim), lyr["k_norm"], cfg.rms_norm_eps).transpose(0, 2, 1, 3)
            v = lyr["v"](hn).reshape(B, L, cfg.num_key_value_heads, cfg.head_dim).transpose(0, 2, 1, 3)
            q, k = _apply_rotary_pos_emb(q, k, cos, sin)
            if kv[li] is not None:
                k = mx.concatenate([kv[li][0], k], axis=2)
                v = mx.concatenate([kv[li][1], v], axis=2)
            kv[li] = (k, v)
            a = mx.fast.scaled_dot_product_attention(q, k, v, scale=self.scale_attn, mask=mask)
            a = a.transpose(0, 2, 1, 3).reshape(B, L, cfg.num_attention_heads * cfg.head_dim)
            h = h + lyr["o"](a)
            m = _rms_norm(h, lyr["post_norm"], cfg.rms_norm_eps)
            h = h + lyr["down"](nn.silu(lyr["gate"](m)) * lyr["up"](m))
            if li < len(deep):
                h0 = h[0]
                h = h0.at[img_idx].add(deep[li].astype(h0.dtype))[None]
        last = _rms_norm(h[:, -1, :], self.final_norm_w, cfg.rms_norm_eps)
        return self.lm_head(last)[0]

    def prefill(self, prompt_ids: Sequence[int], *, pixel_values: mx.array | None = None, grids=None):
        """Run the prompt; returns ``(last_logits, kv_cache, next_position)``."""
        from .qwen3vl_vision import multimodal_positions  # noqa: PLC0415

        ids = np.asarray([list(prompt_ids)], dtype=np.int32)
        L = ids.shape[1]
        kv: list = [None] * len(self.layers)
        inject = None
        if pixel_values is not None and grids:
            if self.vision is None:
                raise RuntimeError("pictures given but no vision tower is loaded")
            pos, nxt = multimodal_positions(
                list(prompt_ids), grids, image_token_id=self.image_token_id, merge_size=self.vision.cfg.spatial_merge_size
            )
            feats, deep = self.vision(pixel_values, grids)
            img_idx = np.nonzero(ids[0] == self.image_token_id)[0]
            if int(feats.shape[0]) != int(img_idx.size):
                raise ValueError(f"{int(feats.shape[0])} vision tokens for {int(img_idx.size)} image-pad tokens")
            inject = (mx.array(img_idx.astype(np.uint32)), feats, deep)
            pos_3d = pos[None]
        else:
            pos_3d = np.repeat(np.arange(L, dtype=np.int64)[None, :, None], 3, axis=-1)
            nxt = L
        logits = self._step(ids, pos_3d, kv, inject)
        mx.eval(logits)
        return logits, kv, nxt

    def generate(
        self,
        prompt_ids: Sequence[int],
        *,
        pixel_values: mx.array | None = None,
        grids=None,
        max_tokens: int,
        temperature: float,
        top_p: float,
        top_k: int,
        eos_ids: set[int],
    ) -> list[int]:
        logits, kv, nxt = self.prefill(prompt_ids, pixel_values=pixel_values, grids=grids)
        generated: list[int] = []
        for _ in range(max_tokens):
            tok = _sample_next_token(logits, temperature, top_p, top_k)
            if tok in eos_ids:
                break
            generated.append(tok)
            pos_3d = np.full((1, 1, 3), nxt, dtype=np.int64)
            nxt += 1
            logits = self._step(np.asarray([[tok]], dtype=np.int32), pos_3d, kv)
            mx.eval(logits)
        return generated


def _lm_layers(store: ComponentStore, prefix: str, n_layers: int, make_lin) -> list[dict]:
    layers = []
    for i in range(n_layers):
        lp = f"layers.{i}"
        layers.append({
            "in_norm": store.get(f"{prefix}{lp}.input_layernorm.weight").astype(mx.bfloat16),
            "post_norm": store.get(f"{prefix}{lp}.post_attention_layernorm.weight").astype(mx.bfloat16),
            "q_norm": store.get(f"{prefix}{lp}.self_attn.q_norm.weight").astype(mx.bfloat16),
            "k_norm": store.get(f"{prefix}{lp}.self_attn.k_norm.weight").astype(mx.bfloat16),
            "q": make_lin(f"{lp}.self_attn.q_proj"),
            "k": make_lin(f"{lp}.self_attn.k_proj"),
            "v": make_lin(f"{lp}.self_attn.v_proj"),
            "o": make_lin(f"{lp}.self_attn.o_proj"),
            "gate": make_lin(f"{lp}.mlp.gate_proj"),
            "up": make_lin(f"{lp}.mlp.up_proj"),
            "down": make_lin(f"{lp}.mlp.down_proj"),
        })
    return layers


def _load_vision_tower(candidates: Sequence[tuple[Path, Path]]):
    """First vision tower found among ``(weights_dir, config_json)`` candidates.

    Returns ``(VisionTower | None, image_token_id, store | None)``.
    """
    from .qwen3vl_vision import VisionConfig, VisionTower, detect_vision_prefix, image_token_ids  # noqa: PLC0415

    for wdir, cfg_path in candidates:
        if not wdir.is_dir() or not cfg_path.is_file():
            continue
        raw = json.loads(cfg_path.read_text(encoding="utf-8"))
        if "vision_config" not in raw:
            continue
        try:
            store = ComponentStore(wdir)
        except FileNotFoundError:
            continue
        prefix = detect_vision_prefix(store)
        if prefix is None:
            store.close()
            continue
        try:
            tower = VisionTower(VisionConfig.from_dict(raw), store, prefix)
        except KeyError as exc:
            # An incomplete tower must not take the whole render down; the
            # edit prompt then runs on aspect ratios alone, said out loud.
            print(f"[ideogram46] magic prompt: vision tower in {wdir} is incomplete (missing {exc}); skipping it", flush=True)
            store.close()
            continue
        return tower, image_token_ids(raw)[0], store
    return None, 151655, None


def _build_peft_decoder(lora_dir: Path, image_root: Path, *, want_vision: bool):
    """Official pack: base text encoder + PEFT LoRA + dense lm_head (+ vision tower).

    Returns ``(decoder, closers)``. The vision tower is read from
    ``magic_prompt_lora/vision_tower/`` (our converted pack) or, for the raw
    official layout, from the text encoder's own ``visual.*`` keys.
    """
    from .models import Qwen3VLTextConfig, _load_embedding  # noqa: PLC0415

    te_dir = image_root / "text_encoder"
    adapter_cfg = json.loads((lora_dir / "adapter_config.json").read_text(encoding="utf-8"))
    lora_scale = float(adapter_cfg.get("lora_alpha", 128)) / float(adapter_cfg.get("r", 128))
    cfg = Qwen3VLTextConfig.from_json(te_dir / "config.json")
    te_store = ComponentStore(te_dir)
    lora_shard = SafetensorsShard(lora_dir / ("adapter_" + "model.safetensors"))
    lm_head_shard = SafetensorsShard(lora_dir / "lm_head.safetensors")
    closers = [te_store, lora_shard, lm_head_shard]

    prefix = ""
    for cand in ("", "language_model.", "model.language_model."):
        if te_store.has(f"{cand}embed_tokens.weight"):
            prefix = cand
            break

    lora_pairs: dict[str, tuple[mx.array, mx.array]] = {}
    raw_pairs: dict[str, dict[str, str]] = {}
    for k in lora_shard.keys():
        for strip in ("base_model.model.model.language_model.", "base_model.model.model.", "base_model.model."):
            if k.startswith(strip):
                rest = k[len(strip):]
                if ".lora_A." in rest:
                    raw_pairs.setdefault(rest.split(".lora_A.")[0], {})["A"] = k
                elif ".lora_B." in rest:
                    raw_pairs.setdefault(rest.split(".lora_B.")[0], {})["B"] = k
                break
    for path_key, ab in raw_pairs.items():
        if "A" in ab and "B" in ab:
            lora_pairs[path_key] = (
                lora_shard.get(ab["A"]).astype(mx.bfloat16),
                lora_shard.get(ab["B"]).astype(mx.bfloat16),
            )

    def _lin(rel_key: str) -> _LoraLinear:
        base = apply_linear_dict(nn.Module(), te_store.load_linear_weights(f"{prefix}{rel_key}", compute_dtype=mx.bfloat16))
        ab = lora_pairs.get(rel_key)
        return _LoraLinear(base, ab[0] if ab else None, ab[1] if ab else None, lora_scale)

    vision, image_token_id = None, 151655
    if want_vision:
        vision, image_token_id, vstore = _load_vision_tower([
            (lora_dir / "vision_tower", lora_dir / "vision_tower" / "config.json"),
            (te_dir, te_dir / "config.json"),
        ])
        if vstore is not None and vstore is not te_store:
            closers.append(vstore)
        if vision is None:
            print("[ideogram46] magic prompt: no vision tower in this pack; reference pictures go in as aspect ratios only", flush=True)

    decoder = _QwenVLDecoder(
        cfg,
        embed=_load_embedding(te_store, f"{prefix}embed_tokens", compute_dtype=mx.bfloat16),
        layers=_lm_layers(te_store, prefix, cfg.num_hidden_layers, _lin),
        final_norm_w=te_store.get(f"{prefix}norm.weight").astype(mx.bfloat16),
        lm_head=apply_linear_dict(nn.Module(), {"weight": lm_head_shard.get("lm_head.weight").astype(mx.bfloat16)}),
        vision=vision,
        image_token_id=image_token_id,
    )
    return decoder, closers


def _build_baked_decoder(magic_dir: Path, *, want_vision: bool = True):
    """Our decoder over an ``mlx_vlm``-layout Qwen3-VL folder (``magic-prompt/``).

    Not used by the app (that folder runs through ``mlx_vlm``); it exists so
    the PEFT path's vision code can be checked against the baked path on the
    same weights, read-only.
    """
    from .models import Qwen3VLTextConfig, _load_embedding  # noqa: PLC0415

    cfg = Qwen3VLTextConfig.from_json(magic_dir / "config.json")
    store = ComponentStore(magic_dir)
    lp = "language_model.model."

    def _lin(rel_key: str) -> nn.Module:
        return apply_linear_dict(nn.Module(), store.load_linear_weights(f"{lp}{rel_key}", compute_dtype=mx.bfloat16))

    vision, image_token_id, vstore = None, 151655, None
    if want_vision:
        vision, image_token_id, vstore = _load_vision_tower([(magic_dir, magic_dir / "config.json")])
    decoder = _QwenVLDecoder(
        cfg,
        embed=_load_embedding(store, f"{lp}embed_tokens", compute_dtype=mx.bfloat16),
        layers=_lm_layers(store, lp, cfg.num_hidden_layers, _lin),
        final_norm_w=store.get(f"{lp}norm.weight").astype(mx.bfloat16),
        lm_head=apply_linear_dict(nn.Module(), store.load_linear_weights("language_model.lm_head", compute_dtype=mx.bfloat16)),
        vision=vision,
        image_token_id=image_token_id,
    )
    return decoder, [c for c in (store, vstore) if c is not None]


def _expand_with_decoder(
    decoder: _QwenVLDecoder,
    tokenizer,
    sys_prompts: dict[str, str],
    prompt: str,
    *,
    width: int,
    height: int,
    reference_images: Sequence[Image.Image] | None,
    seed: int,
    max_tokens: int,
    sampling: dict,
) -> tuple[str, str | None]:
    """Same routing as the baked path: pictures -> edit instruction, else brief -> caption."""
    np.random.seed(int(seed) & 0xFFFFFFFF)
    ar = lowest_terms_aspect(width, height)

    def _generate_text(system_text: str, user_text: str, images: Sequence[Image.Image] | None = None) -> str:
        counts = None
        pixel_values = grids = None
        if images and decoder.vision is not None:
            vc = decoder.vision.cfg
            pixel_values, grid_thw, counts = _preprocess_qwen3vl_images(
                images, patch_size=vc.patch_size, merge_size=vc.spatial_merge_size, temporal_patch_size=vc.temporal_patch_size
            )
            grids = np.asarray(grid_thw).tolist()
        ids = tokenizer(_chat_text(system_text, user_text, counts), add_special_tokens=False)["input_ids"]
        toks = decoder.generate(
            ids,
            pixel_values=pixel_values,
            grids=grids,
            max_tokens=max_tokens,
            temperature=sampling["temperature"],
            top_p=sampling["top_p"],
            top_k=sampling["top_k"],
            eos_ids=sampling["eos_ids"],
        )
        return str(tokenizer.decode(toks, skip_special_tokens=True))

    if reference_images:
        raw = _generate_text(sys_prompts["image_to_image"], _edit_user_text(prompt, reference_images), images=list(reference_images))
        return extract_instruction_caption(raw), None

    brief_raw = _generate_text(sys_prompts["text_to_image_brief"], f"Aspect ratio: {ar}\nPrompt: {prompt}")
    brief = parse_brief(brief_raw)
    cap_raw = _generate_text(sys_prompts["text_to_image_caption"], f"Aspect ratio: {ar}\nPrompt: {brief}")
    return normalize_t2i_caption(cap_raw), brief


def _sampling_config(cfg_dir: Path) -> dict:
    gen_cfg = {}
    if (cfg_dir / "generation_config.json").is_file():
        gen_cfg = json.loads((cfg_dir / "generation_config.json").read_text(encoding="utf-8"))
    eos_raw = gen_cfg.get("eos_token_id", [151645, 151643])
    return {
        "temperature": float(gen_cfg.get("temperature", 0.7)),
        "top_p": float(gen_cfg.get("top_p", 0.8)),
        "top_k": int(gen_cfg.get("top_k", 20)),
        "eos_ids": set(eos_raw if isinstance(eos_raw, list) else [int(eos_raw)]),
    }


def _expand_via_peft_lora(
    prompt: str,
    *,
    lora_dir: Path,
    image_root: Path,
    width: int,
    height: int,
    reference_images: Sequence[Image.Image] | None,
    seed: int,
    max_tokens: int,
) -> tuple[str, str | None]:
    """Run official ``magic_prompt_lora`` + ``lm_head.safetensors`` on Qwen3-VL in MLX.

    Edit prompts with reference pictures run the Qwen3-VL vision tower on them
    (same preprocessing and image-token placement as the baked path); the
    text-to-image chain stays text-only, as it is in the baked path.
    """
    from transformers import AutoTokenizer  # noqa: PLC0415

    tok_dir = lora_dir if (lora_dir / "tokenizer.json").is_file() else (image_root / "tokenizer")
    needed = (lora_dir / "adapter_config.json", lora_dir / ("adapter_" + "model.safetensors"), lora_dir / "lm_head.safetensors")
    if not all(p.is_file() for p in needed):
        return prompt, None

    tokenizer = AutoTokenizer.from_pretrained(str(tok_dir))
    sys_prompts = load_system_prompts(lora_dir)
    decoder, closers = _build_peft_decoder(lora_dir, image_root, want_vision=bool(reference_images))
    try:
        return _expand_with_decoder(
            decoder,
            tokenizer,
            sys_prompts,
            prompt,
            width=width,
            height=height,
            reference_images=reference_images,
            seed=seed,
            max_tokens=max_tokens,
            sampling=_sampling_config(lora_dir),
        )
    finally:
        del decoder
        for c in closers:
            c.close()
        gc.collect()
        mx.clear_cache()


class _LightVLMProcessor:
    """Minimal processor shim for mlx_vlm.generate without torchvision."""

    def __init__(self, tokenizer, detokenizer) -> None:
        self.tokenizer = tokenizer
        self.detokenizer = detokenizer


def _preprocess_qwen3vl_images(
    images: Sequence[Image.Image],
    *,
    patch_size: int = 16,
    merge_size: int = 2,
    temporal_patch_size: int = 2,
) -> tuple[mx.array, mx.array, list[int]]:
    """Pure PIL/NumPy Qwen3-VL vision preprocessor (zero torchvision dependency).

    Returns ``(pixel_values, image_grid_thw, token_counts_per_image)`` matching
    ``mlx_vlm.models.qwen3_vl.vision.PatchEmbed``.
    """
    factor = patch_size * merge_size  # 32 px
    all_pv: list[np.ndarray] = []
    grids: list[list[int]] = []
    counts: list[int] = []
    for im in images:
        rgb = shrink_reference(im)
        w, h = rgb.size
        nw = max(factor, int(round(w / factor)) * factor)
        nh = max(factor, int(round(h / factor)) * factor)
        if (nw, nh) != (w, h):
            rgb = rgb.resize((nw, nh), Image.Resampling.BICUBIC)
        arr = (np.asarray(rgb, dtype=np.float32) / 255.0 - 0.5) / 0.5  # (H, W, 3)
        chw = np.transpose(arr, (2, 0, 1))  # (3, H, W)
        tchw = np.repeat(chw[None, ...], temporal_patch_size, axis=0)  # (T=2, 3, H, W)
        gh, gw = nh // patch_size, nw // patch_size
        # Group into (grid_t=1, gh//m, m, patch_size, gw//m, m, patch_size) -> (gh*gw, 3*T*p*p)
        patches = tchw.reshape(
            1,
            temporal_patch_size,
            3,
            gh // merge_size,
            merge_size,
            patch_size,
            gw // merge_size,
            merge_size,
            patch_size,
        )
        patches = patches.transpose(0, 3, 6, 4, 7, 2, 1, 5, 8)
        pv = patches.reshape(gh * gw, 3 * temporal_patch_size * patch_size * patch_size)
        all_pv.append(pv)
        grids.append([1, gh, gw])
        counts.append((gh // merge_size) * (gw // merge_size))
    pixel_values = mx.array(np.concatenate(all_pv, axis=0))
    image_grid_thw = mx.array(np.asarray(grids, dtype=np.int64))
    return pixel_values, image_grid_thw, counts


def _load_mlx_vlm_clean(magic_dir: Path):
    """Load mlx_vlm model + lightweight processor without requiring torchvision."""
    from mlx_vlm.tokenizer_utils import load_tokenizer  # noqa: PLC0415
    from mlx_vlm.utils import StoppingCriteria, load_model  # noqa: PLC0415
    from transformers import AutoTokenizer  # noqa: PLC0415

    model = load_model(magic_dir)
    tokenizer = AutoTokenizer.from_pretrained(str(magic_dir))
    detok_cls = load_tokenizer(magic_dir, return_tokenizer=False)
    detokenizer = detok_cls(tokenizer)
    eos_ids = getattr(model.config, "eos_token_id", None)
    if eos_ids is None:
        eos_ids = getattr(tokenizer, "eos_token_id", 151645)
    if isinstance(eos_ids, int):
        eos_ids = [eos_ids]
    tokenizer.stopping_criteria = StoppingCriteria(list(eos_ids), tokenizer)
    return model, _LightVLMProcessor(tokenizer, detokenizer)


def expand_prompt_local(
    prompt: str,
    *,
    magic_dir: Path | None,
    magic_kind: str | None,
    width: int,
    height: int,
    image_root: Path | None = None,
    reference_images: Sequence[Image.Image] | None = None,
    seed: int = 42,
    max_tokens: int = DEFAULT_MAX_NEW_TOKENS,
) -> tuple[str, str | None]:
    """Expand a plain-text prompt into a structured Ideogram 4.6 caption locally."""
    if is_json_prompt(prompt) or magic_dir is None or magic_kind is None:
        return prompt, None

    if magic_kind == "peft_lora":
        root = image_root or magic_dir.parent
        return _expand_via_peft_lora(
            prompt,
            lora_dir=magic_dir,
            image_root=root,
            width=width,
            height=height,
            reference_images=reference_images,
            seed=seed,
            max_tokens=max_tokens,
        )

    if magic_kind != "mlx_vlm":
        return prompt, None

    try:
        from mlx_vlm import generate as vlm_generate  # noqa: PLC0415
    except ImportError:
        return prompt, None

    sys_prompts = load_system_prompts(magic_dir)
    ar = lowest_terms_aspect(width, height)

    model, processor = _load_mlx_vlm_clean(magic_dir)
    try:
        mx.random.seed(int(seed))
        gen_cfg = {}
        cfg_path = magic_dir / "generation_config.json"
        if cfg_path.is_file():
            try:
                gen_cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
            except Exception:
                gen_cfg = {}
        temp = float(gen_cfg.get("temperature", 0.7))
        top_p = float(gen_cfg.get("top_p", 0.8))

        def _chat(system_text: str, user_text: str, images: list[Image.Image] | None = None) -> str:
            extra_kw: dict[str, object] = {}
            img_counts = None
            if images:
                pixel_values, grid_thw, img_counts = _preprocess_qwen3vl_images(images)
                extra_kw["pixel_values"] = pixel_values
                extra_kw["image_grid_thw"] = grid_thw
            chat = _chat_text(system_text, user_text, img_counts)
            ids = processor.tokenizer(chat, add_special_tokens=False)["input_ids"]
            input_ids = mx.array([ids], dtype=mx.int32)
            mask = mx.ones_like(input_ids)
            res = vlm_generate(
                model,
                processor,
                prompt="",
                input_ids=input_ids,
                mask=mask,
                max_tokens=max_tokens,
                temperature=temp,
                top_p=top_p,
                verbose=False,
                **extra_kw,
            )
            return str(getattr(res, "text", res))

        if reference_images:
            raw = _chat(sys_prompts["image_to_image"], _edit_user_text(prompt, reference_images), images=list(reference_images))
            return extract_instruction_caption(raw), None

        brief_raw = _chat(sys_prompts["text_to_image_brief"], f"Aspect ratio: {ar}\nPrompt: {prompt}")
        brief = parse_brief(brief_raw)
        cap_raw = _chat(sys_prompts["text_to_image_caption"], f"Aspect ratio: {ar}\nPrompt: {brief}")
        return normalize_t2i_caption(cap_raw), brief
    finally:
        del model, processor
        gc.collect()
        mx.clear_cache()
