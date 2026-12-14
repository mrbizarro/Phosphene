"""Memory fixes for Gemma 3 picture captioning with mlx_vlm (used by caption_with_gemma.py).

Measured on 13 Dec 2026 (lab-captioner, 12B 4-bit, process footprint, temperature 0):
    stock mlx_vlm 0.4.4                                    11.96 GiB
    + clear MLX's cache after the vision step              11.07 GiB   same caption
    + vision attention in query blocks of 256              ~9.6  GiB   same caption, byte for byte

Why: Gemma 3's vision tower (SigLIP) has 72-wide attention heads and MLX's fused
attention kernel only takes 64, 80 and 128, so for the 4096 patches of an 896x896
picture it falls back to building every 4096 x 4096 score matrix per head: about
2.4 GiB for a moment, then kept by MLX as cache. Splitting the queries into blocks
gives the same answer row by row (softmax is per query row) and a quarter of the memory.

Nothing here changes what a caption says. `install()` is safe to call twice and does
nothing when mlx_vlm's Gemma 3 modules are not the ones it knows.
"""
from __future__ import annotations

#: query rows per block. 256 and 512 measured the same peak; 256 is the one tested.
VISION_QUERY_BLOCK = 256

_DONE = False


def attention_in_blocks(mx, sdpa, q, k, v, scale, mask, block):
    """Same as one fused call, one block of query rows at a time. q, k, v: (B, heads, L, d)."""
    n = q.shape[2]
    if n <= block:
        return sdpa(q, k, v, scale=scale, mask=mask)
    parts = []
    for start in range(0, n, block):
        piece_mask = mask
        if mask is not None and getattr(mask, "ndim", 0) >= 2 and mask.shape[-2] == n:
            piece_mask = mask[..., start:start + block, :]
        part = sdpa(q[:, :, start:start + block], k, v, scale=scale, mask=piece_mask)
        mx.eval(part)                       # frees this block's scores before the next block
        parts.append(part)
    return mx.concatenate(parts, axis=2)


def install(block: int = VISION_QUERY_BLOCK) -> bool:
    """Patch mlx_vlm's Gemma 3 vision attention and the image-embedding step. True when applied."""
    global _DONE
    if _DONE:
        return True
    try:
        import mlx.core as mx
        import mlx_vlm.models.gemma3.vision as vision
        import mlx_vlm.models.gemma3.gemma3 as gemma3
    except ImportError:
        return False
    attn = getattr(vision, "Attention", None)
    if attn is None or not all(hasattr(attn(8, 1), n) for n in ("q_proj", "k_proj", "v_proj", "out_proj", "scale", "num_heads")):
        return False

    def call(self, x, mask=None):
        q, k, v = self.q_proj(x), self.k_proj(x), self.v_proj(x)
        b, n, _ = q.shape
        heads = self.num_heads
        q = q.reshape(b, n, heads, -1).transpose(0, 2, 1, 3)
        k = k.reshape(b, k.shape[1], heads, -1).transpose(0, 2, 1, 3)
        v = v.reshape(b, v.shape[1], heads, -1).transpose(0, 2, 1, 3)
        out = attention_in_blocks(mx, mx.fast.scaled_dot_product_attention, q, k, v, self.scale, mask, block)
        return self.out_proj(out.transpose(0, 2, 1, 3).reshape(b, n, -1))

    attn.__call__ = call

    model_cls = getattr(gemma3, "Model", None)
    if model_cls is not None and hasattr(model_cls, "get_input_embeddings"):
        original = model_cls.get_input_embeddings

        def get_input_embeddings(self, *args, **kwargs):
            result = original(self, *args, **kwargs)
            mx.eval(result.inputs_embeds)   # finish the vision pass now, so its blocks are free before the language model starts
            mx.clear_cache()                # MLX keeps freed buffers; give the vision pass's back
            return result

        model_cls.get_input_embeddings = get_input_embeddings
    _DONE = True
    return True


# ---------------------------------------------------------------------------------------------
# Staged captioning: every picture through the vision tower FIRST, then free the tower, then load
# the language weights. Measured 13 Dec 2026 (12B, process footprint, temperature 0): 8.92 GiB
# against 9.57 for the fixes above on an eagerly loaded model and 11.96 for stock; the captions
# were byte for byte the stock ones. The vision pass needs the tower (~0.8 GiB) and nothing of the
# 6 GiB of language weights; the language pass needs the reverse.
# ---------------------------------------------------------------------------------------------

def _feature_dtype(mx, model):
    scales = getattr(getattr(model.language_model.model, "embed_tokens", None), "scales", None)
    return getattr(scales, "dtype", mx.bfloat16)


def encode_pictures(model, processor, formatted, paths, scratch):
    """Run each picture through the vision tower and projector and park the result on disk
    (256 x hidden, about 2 MB each). Returns {path: file} and {path: error} for pictures that failed.
    `model` must have been loaded lazily so the language weights are not in memory yet."""
    import pathlib
    import mlx.core as mx
    from mlx_vlm.utils import prepare_inputs

    scratch = pathlib.Path(scratch)
    scratch.mkdir(parents=True, exist_ok=True)
    dtype = _feature_dtype(mx, model)
    done, failed = {}, {}
    for i, path in enumerate(paths):
        try:
            inputs = prepare_inputs(processor, images=[str(path)], audio=None, prompts=formatted,
                                    image_token_index=model.config.image_token_index)
            hidden, _, _ = model.vision_tower(inputs["pixel_values"].transpose(0, 2, 3, 1).astype(dtype),
                                              output_hidden_states=True)
            features = model.multi_modal_projector(hidden)
            target = scratch / f"{i:05d}.safetensors"
            mx.save_safetensors(str(target), {"features": features})
            mx.clear_cache()
            done[str(path)] = target
        except Exception as exc:                      # noqa: BLE001 - one bad picture must not stop the rest
            failed[str(path)] = f"{type(exc).__name__}: {exc}"
    return done, failed


def free_vision(model):
    """Drop the vision tower and projector weights (the pictures are already encoded)."""
    import mlx.core as mx
    from mlx.utils import tree_map
    for name in ("vision_tower", "multi_modal_projector"):
        part = getattr(model, name)
        part.update(tree_map(lambda x: mx.zeros((1,), dtype=x.dtype) if isinstance(x, mx.array) else x, part.parameters()))
    mx.clear_cache()


def load_language(model):
    """Bring the language weights into memory now (they were loaded lazily)."""
    import mlx.core as mx
    mx.eval(model.language_model.parameters())


def use_encoded_pictures(model, files):
    """Make get_input_embeddings read the parked features instead of running the vision tower.
    Returns a setter: call it with the picture path before each generate(). mlx_vlm's Gemma 3
    already accepts `cached_image_features`, this only supplies them."""
    import mlx.core as mx
    current = {"path": None}
    original = model.get_input_embeddings

    def get_input_embeddings(input_ids, pixel_values, mask=None, **kwargs):
        features = mx.load(str(files[current["path"]]))["features"]
        return original(input_ids, pixel_values, mask=mask, cached_image_features=features, **kwargs)

    model.get_input_embeddings = get_input_embeddings

    def select(path):
        current["path"] = str(path)
    return select


def last_position_logits() -> bool:
    """The language head only needs the last position while a caption is being produced
    (mlx_vlm reads `logits[:, -1]`), so skip the 397 x 262144 logits of the prompt.
    Gave the same captions as stock in the 13 Dec run. True when applied."""
    try:
        import mlx_vlm.models.gemma3.language as language
    except ImportError:
        return False
    if getattr(language.LanguageModel, "_phos_last_only", False):
        return True

    def call(self, inputs, inputs_embeds=None, mask=None, cache=None, **kwargs):
        hidden = self.model(inputs, inputs_embeds=inputs_embeds, mask=mask, cache=cache)
        return language.LanguageModelOutput(logits=self.lm_head(hidden[:, -1:, :]))

    language.LanguageModel.__call__ = call
    language.LanguageModel._phos_last_only = True
    return True
