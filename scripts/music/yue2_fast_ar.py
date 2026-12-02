#!/usr/bin/env python3
"""Fast semantic-token decode for the YuE2 MLX engine — Phosphene's own code, not the engine's.

The vendored engine (`lyra`, from vanch007/mlx-Yue) decodes one token at a
time: for every token it builds ~1,300 eager MLX ops per CFG branch in Python
and then blocks on `.item()` for the sampled id. On an M4 Max that is ~2.9 ms
of CPU per branch against ~3-5 ms of GPU, serialised, so the GPU idles through
about half of every token. This module replaces `lyra.ar.generate_tokens` with
the same ops arranged so the CPU stops being the bottleneck:

  * COMPILED LAYERS. Each layer's norms, projections, RoPE, residuals and MLP
    is one static-shape `mx.compile` graph, built once per model load. The
    KV-cache write and the attention call stay eager (compile cannot write its
    inputs), with the engine's exact `used` lengths.
  * SHARED CFG PROJECTIONS. With classifier-free guidance both branches read
    every weight anyway, so their projections run as one batch-2 matmul and
    only attention (separate caches, separate positions) stays per branch.
    ~2,600 ops → ~700 per token.
  * BATCHED TOKEN READS. The sampled id is only needed on the CPU for the EOS
    check, the repetition window and progress. The window lives on the device
    (which is exactly what `window_penalty` counts), so 8 tokens are built per
    round trip and the CPU encodes token t+1 while the GPU runs token t. EOS is
    observed up to 7 tokens late and the extra tokens are discarded.

WHAT CHANGES IN THE OUTPUT
--------------------------
Same weights, same prompt layout, same sampler and seed. The tokens are NOT
byte-identical to the stock decode: MLX rounds a batch-2 matrix multiply
differently from two batch-1 ones (one layer: 1 BF16 ulp), and a compiled
reduction and a fused multiply-subtract round differently from eager. That
compounds to ~1% in the logits, so a near-tied sample can go the other way;
after that the songs differ like two seeds. A seed does not reproduce a stock
run, so this is opt-in (`--fast-decode`) and recorded in the sidecar. Tokens
and caches are identical between two fast runs of the same request.

MEASURED (M4 Max 40-core GPU, 64 GB, macOS 26.6, MLX 0.32.2; the haiku battle
take, 8-bit AR, two CFG branches, GPU otherwise idle):
  stock   80 tok/s on the semantic stage, RTF 0.77 for a 120 s song
  fast   144 tok/s, RTF 0.62; with the engine's own BF16 AR 63 → 98 tok/s
Single-branch phases (score planning, guidance 1.0) use the compiled
single-row graphs: 8.9 → 7.1 ms/token.

The graphs capture the arrays they were built with, so they are rebuilt
whenever the model's parameter objects, module classes or attached adapter
tuples change (`_model_signature`): LoRA adapters folded in or swapped by
`yue2_lora` trigger a rebuild.
"""
from __future__ import annotations

import time
from collections.abc import Sequence

import mlx.core as mx
from mlx.utils import tree_flatten

from yue2.protocol import ABC_END, CONTEXT, EOD, MUSIC_END

from lyra import ar as _ar
from lyra import sampling as _sampling

PIPELINE_TOKENS = 8
EXECUTION = "compiled-batched"


def _model_signature(model) -> tuple:
    """What the compiled graphs capture: the identity of every parameter array
    (weights are immutable, so folding a LoRA in or out replaces them), every
    module's class (yue2_lora swaps projection classes) and any tuple or list
    attribute set on a module (its attached adapter deltas)."""
    parameters = tuple(id(array) for _, array in tree_flatten(model.parameters()))
    modules = tuple(
        (type(module), tuple(sorted((key, id(value)) for key, value in getattr(module, "__dict__", {}).items()
                                    if key not in ("_no_grad", "_training") and isinstance(value, (tuple, list)))))
        for module in model.modules()
    )
    return parameters, modules


def _rope_rows(rope, x: mx.array, positions: mx.array) -> mx.array:
    """SourceRoPE for a batch of single-query rows, each with its own position."""
    half = x.shape[-1] // 2
    angles = positions[:, None] * rope.inv_freq[None, :]           # [B, D/2] FP32
    cosine = mx.cos(angles).astype(x.dtype)[:, None, None, :]      # [B,1,1,D/2]
    sine = mx.sin(angles).astype(x.dtype)[:, None, None, :]
    first, second = x[..., :half], x[..., half:]
    first_cos = (first * cosine).astype(x.dtype)
    second_sin = (second * sine).astype(x.dtype)
    second_cos = (second * cosine).astype(x.dtype)
    first_sin = (first * sine).astype(x.dtype)
    rotated_first = (first_cos - second_sin).astype(x.dtype)
    rotated_second = (second_cos + first_sin).astype(x.dtype)
    return mx.concatenate([rotated_first, rotated_second], axis=-1)


def _compiled_layers(model, rows: int, signature):
    """Per-layer graphs for one decode step, built once per model and row
    count (2 for the batched CFG step, 1 for a single branch).

    MLX compile cannot mutate its inputs and its shapeless mode cannot infer
    slice shapes (0.32.2), so the cache writes and the attention call stay
    eager. Everything else in a layer is one static-shape graph. Same ops and
    dtypes as the engine's layer; MLX compiles a reduction and a fused
    multiply-subtract with other rounding (see the module docstring).
    """
    attr = f"_phosphene_layer_graphs_{rows}"
    cached = getattr(model, attr, None)
    if cached is not None and cached[0] == signature:
        return cached[1]
    graphs = []
    for layer in model.model.layers:
        attn = layer.self_attn

        def make_in(layer=layer, attn=attn, rows=rows):
            def run(x, positions):
                h = layer.input_layernorm(x)
                query = attn.q_norm(attn.q_proj(h).reshape(rows, 1, attn.n_heads, -1)).transpose(0, 2, 1, 3)
                key = attn.k_norm(attn.k_proj(h).reshape(rows, 1, attn.n_kv_heads, -1)).transpose(0, 2, 1, 3)
                value = attn.v_proj(h).reshape(rows, 1, attn.n_kv_heads, -1).transpose(0, 2, 1, 3)
                return _rope_rows(attn.rope, query, positions), _rope_rows(attn.rope, key, positions), value

            return mx.compile(run)

        def make_out(layer=layer, attn=attn, rows=rows):
            def run(x, output):
                x = x + attn.o_proj(output.transpose(0, 2, 1, 3).reshape(rows, 1, -1))
                return x + layer.mlp(layer.post_attention_layernorm(x))

            return mx.compile(run)

        graphs.append((make_in(), make_out()))
    object.__setattr__(model, attr, (signature, graphs))
    return graphs


def _step_single(model, graphs, token: mx.array, cache) -> mx.array:
    """``model.model(token, cache=cache)`` with the layer graphs: one branch."""
    backbone = model.model
    scale = backbone.layers[0].self_attn.scale
    positions = mx.array([cache[0].offset], dtype=mx.float32)
    x = backbone.embed_tokens(token)
    for (project, finish), layer_cache in zip(graphs, cache):
        query, key, value = project(x, positions)
        key_all, value_all = layer_cache.update_and_fetch(key, value)
        output = _ar._source_sdpa(query, key_all, value_all, scale=scale, mask=None)
        x = finish(x, output)
    return backbone.norm(x)


def _step_batched(model, graphs, token: mx.array, positive, negative) -> mx.array:
    """One token through both CFG branches. Returns hidden states [2,1,H]."""
    backbone = model.model
    scale = backbone.layers[0].self_attn.scale
    positions = mx.array([positive[0].offset, negative[0].offset], dtype=mx.float32)
    x = backbone.embed_tokens(token)
    x = mx.concatenate([x, x], axis=0)
    for (project, finish), pos_cache, neg_cache in zip(graphs, positive, negative):
        query, key, value = project(x, positions)
        key_pos, value_pos = pos_cache.update_and_fetch(key[0:1], value[0:1])
        key_neg, value_neg = neg_cache.update_and_fetch(key[1:2], value[1:2])
        output = mx.concatenate([
            _ar._source_sdpa(query[0:1], key_pos, value_pos, scale=scale, mask=None),
            _ar._source_sdpa(query[1:2], key_neg, value_neg, scale=scale, mask=None),
        ], axis=0)
        x = finish(x, output)
    return backbone.norm(x)


def _window_penalty(logits: mx.array, ids: mx.array, penalty: float) -> mx.array:
    """lyra.sampling.window_penalty with the recent ids already on the device."""
    frequency = mx.zeros((logits.shape[-1],), dtype=logits.dtype)
    frequency = frequency.at[ids].add(mx.ones(ids.shape, dtype=logits.dtype))
    base = mx.array(penalty, dtype=mx.float32)
    alpha = mx.power(base, frequency.astype(mx.float32)).astype(logits.dtype)
    multiplied = (logits * alpha).astype(logits.dtype)
    divided = (logits / alpha).astype(logits.dtype)
    return mx.where(logits < 0, multiplied, divided)


def _distribution(logits, sampling, recent: mx.array, step: int, phase: str, legacy_off: bool):
    """lyra.sampling.distribution, with the repetition window as a device array."""
    expected = _sampling._phase_size(phase)
    if logits.shape[-1] != expected:
        raise ValueError(f"Expected {expected} projected {phase} logits, got {logits.shape[-1]}")
    scores = logits.astype(logits.dtype if legacy_off else mx.float32)
    end = _sampling.end_index(phase)
    if step < sampling.min_tokens:
        positions = mx.arange(expected)
        scores = mx.where(positions == end, mx.array(-float("inf"), scores.dtype), scores)
    if sampling.repetition_penalty != 1.0 and recent.shape[0] > 0:
        scores = _window_penalty(scores, recent, sampling.repetition_penalty)

    if sampling.temperature == 0:
        return scores
    if sampling.temperature != 1:
        temperature = mx.array(sampling.temperature, dtype=mx.float32)
        scores = (scores.astype(mx.float32) / temperature).astype(scores.dtype)

    k = min(sampling.top_k, expected)
    threshold = mx.min(mx.topk(scores, k, axis=-1), axis=-1, keepdims=True)
    scores = mx.where(scores < threshold, mx.array(-float("inf"), scores.dtype), scores)

    if sampling.top_p < 1:
        indices = mx.argsort(-scores, axis=-1)
        values = mx.take_along_axis(scores, indices, axis=-1)
        probabilities = mx.softmax(values, axis=-1, precise=True)
        preceding_mass = (mx.cumsum(probabilities, axis=-1) - probabilities).astype(scores.dtype)
        removed = preceding_mass.astype(mx.float32) > mx.array(sampling.top_p, dtype=mx.float32)
        minimum = 3 if legacy_off else 1
        removed = removed & (mx.arange(expected) >= minimum)
        values = mx.where(removed, mx.array(-float("inf"), values.dtype), values)
        scores = mx.put_along_axis(values, indices, values, axis=-1)
    return scores


def _native_from_local(local: mx.array, phase: str) -> mx.array:
    """lyra.sampling.local_to_native on a device array of local ids."""
    if phase == "abc":
        return mx.where(local < EOD, local, mx.array(ABC_END, dtype=local.dtype))
    return local + MUSIC_END


def generate_tokens(
    model,
    prefix: Sequence[int],
    sampling,
    seed: int,
    phase: str,
    negative: Sequence[int] | None = None,
    cfg_scale: float = 1.0,
    legacy_off: bool = False,
    cancelled=None,
    on_token=None,
) -> tuple[list[int], dict, bool]:
    """Drop-in for `lyra.ar.generate_tokens`: same arguments, same returns."""
    if phase not in {"abc", "semantic"}:
        raise ValueError("phase must be 'abc' or 'semantic'")
    prefix = _ar._native_tokens(prefix, model.args.vocab_size)
    if len(prefix) + sampling.max_tokens > CONTEXT:
        raise ValueError("Prefix + requested generation budget exceeds 24576; no implicit truncation")
    if cfg_scale != 1.0 and negative is None:
        raise ValueError("CFG requires a negative prefix")
    negative_tokens = None
    if negative is not None:
        negative_tokens = _ar._native_tokens(negative, model.args.vocab_size)
        if len(negative_tokens) + sampling.max_tokens > CONTEXT:
            raise ValueError("Negative prefix + requested generation budget exceeds context")
    if cancelled is not None and cancelled():
        raise InterruptedError("Cancelled before prefill")
    use_cfg = cfg_scale != 1.0

    rng = _sampling.RequestRNG(seed)
    positive_cache = negative_cache = None
    signature = _model_signature(model)
    mx.synchronize()
    started = time.perf_counter()
    try:
        conditional, positive_cache = _ar.prefill(
            model, prefix, capacity=len(prefix) + sampling.max_tokens, phase=phase, cancelled=cancelled)
        unconditional = None
        if use_cfg:
            unconditional, negative_cache = _ar.prefill(
                model, negative_tokens, capacity=len(negative_tokens) + sampling.max_tokens,
                phase=phase, cancelled=cancelled)
        mx.eval(conditional)
        if unconditional is not None:
            mx.eval(unconditional)
        mx.synchronize()
        prefill_seconds = time.perf_counter() - started

        graphs = _compiled_layers(model, 2 if use_cfg else 1, signature)
        history: list[int] = []
        first = None
        eos = False
        end = _sampling.end_index(phase)
        recent = mx.zeros((sampling.max_tokens,), dtype=mx.int32)   # local ids by step
        token_input = None
        pending = []
        stride = max(1, min(PIPELINE_TOKENS, sampling.max_tokens))

        def flush():
            nonlocal first, recent
            values = [int(v) for v in mx.concatenate(pending).tolist()] if len(pending) > 1 else [int(pending[0].item())]
            pending.clear()
            mx.eval(recent)
            for local_token in values:
                if first is None:
                    first = time.perf_counter() - started
                token = _sampling.local_to_native(local_token, phase)
                if on_token is not None:
                    on_token(phase, token)
                if local_token == end:
                    return True
                history.append(token)
            return False

        for step in range(sampling.max_tokens):
            if step == 0:
                hidden = None
            elif use_cfg:
                hidden = _step_batched(model, graphs, token_input, positive_cache, negative_cache)
                both = _ar.project_logits(model, hidden[:, -1, :], phase)
                conditional, unconditional = both[0:1], both[1:2]
            else:
                hidden = _step_single(model, graphs, token_input, positive_cache)
                conditional = _ar.project_logits(model, hidden[:, -1, :], phase)
            logits = _sampling.guided_logits(conditional, unconditional, cfg_scale)
            window = recent[max(0, step - sampling.penalty_window):step] if step else recent[0:0]
            scores = _distribution(logits, sampling, window, step, phase, legacy_off)
            if sampling.temperature == 0:
                next_local = mx.argmax(scores, axis=-1)
            else:
                next_local = rng.categorical(scores)
            pending.append(next_local)
            recent[step:step + 1] = next_local
            token_input = _native_from_local(next_local, phase).astype(mx.int32)[None, :]
            if (step + 1) % stride == 0 or step + 1 == sampling.max_tokens:
                if flush():
                    eos = True
                    break
                if cancelled is not None and cancelled():
                    raise InterruptedError(f"Cancelled during {phase}")

        mx.synchronize()
        seconds = time.perf_counter() - started
        count = len(history) + int(eos)
        timing = {
            "seconds": seconds,
            "prefill_seconds": prefill_seconds,
            "ttft_seconds": first,
            "output_tokens": count,
            "content_tokens": len(history),
            "output_tps": count / seconds,
            "prefix_tokens": len(prefix),
            "cfg_branches": 1 if cfg_scale == 1.0 else 2,
            "execution": EXECUTION,
            "attention": "sdpa",
            "backend": "mlx",
        }
        return history, timing, not eos
    finally:
        _ar._close_caches(positive_cache)
        _ar._close_caches(negative_cache)


def install() -> None:
    """Point the engine's AR stage at the fast decode. Idempotent."""
    _ar.generate_tokens = generate_tokens


if __name__ == "__main__":                                       # pragma: no cover
    import argparse

    parser = argparse.ArgumentParser(description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.parse_args()
