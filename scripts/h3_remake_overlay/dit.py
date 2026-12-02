"""MLX port of ``MiniMaxH3DiTModel`` — the 33B MiniMax-H3 diffusion transformer.

The module tree reproduces the *original* checkpoint names, so the released safetensors load
1:1 with no weight surgery:

    video_patch_proj / audio_patch_proj / condition_proj
    time_embedder.proj_in / .proj_out
    token_refiner.blocks.{i}.{norm1,norm2,attn.*,mlp.*} + token_refiner.final_norm
    blocks.{i}.{norm1,norm2,attn.*,mlp.*,adaln_proj.linear}
    final_layer.{norm,adaln_proj.linear,video_out,audio_out}

Two raw-checkpoint layout quirks are handled by reshape in the forward pass rather than by
rewriting weights:

* ``attn.qkv_proj`` rows are **per-head interleaved** — ``[h0: q,k,v][h1: q,k,v]...`` — so the
  projection output reshapes to ``(..., heads, 3, head_dim)`` and indexes q/k/v on axis -2.
* ``mlp.fc1`` is a fused **``[gate; value]``** SwiGLU projection; the reference computes
  ``fc2(silu(gate) * value)``.

MiniMax-H3 runs one stack over a single packed 1-D sequence holding text, conditioning and
target video rows, and audio rows. Attention is full self-attention over that sequence; there
is no cross-attention and no per-modality block weights. Modality-specific behaviour comes only
from the two input patch projections, the per-row AdaLN modality tag, and the two output heads.
"""

from __future__ import annotations

import math

import mlx.core as mx
import mlx.nn as nn

from .config import MODALITY_NUM, DiTConfig


def param_dtype(layer: nn.Module) -> mx.Dtype:
    """The dtype a layer's *activations* should be aligned to.

    The reference casts each input to its projection's parameter dtype, and reading
    ``layer.weight.dtype`` is the obvious way to do that — but it is wrong the moment the layer is
    quantized. ``QuantizedLinear.weight`` is **packed uint32 storage**, so casting activations to it
    truncates them to integers, silently and identically at every bit width. The scales carry the
    real compute dtype.
    """
    scales = getattr(layer, "scales", None)
    return scales.dtype if scales is not None else layer.weight.dtype


def timestep_embedding(
    timesteps: mx.array,
    dim: int,
    max_period: float = 10000.0,
    flip_sin_to_cos: bool = True,
    downscale_freq_shift: float = 0.0,
) -> mx.array:
    """Sinusoidal timestep embedding matching diffusers ``Timesteps`` / ``get_timestep_embedding``.

    Timesteps are consumed unscaled in ``[0, 1]``.
    """
    half_dim = dim // 2
    exponent = -math.log(max_period) * mx.arange(half_dim, dtype=mx.float32)
    exponent = exponent / (half_dim - downscale_freq_shift)
    emb = mx.exp(exponent)
    emb = timesteps.astype(mx.float32)[:, None] * emb[None, :]
    # diffusers builds [sin, cos] then swaps the halves when `flip_sin_to_cos`.
    if flip_sin_to_cos:
        return mx.concatenate([mx.cos(emb), mx.sin(emb)], axis=-1)
    return mx.concatenate([mx.sin(emb), mx.cos(emb)], axis=-1)


class TimestepEmbedder(nn.Module):
    """The timestep MLP shared by every AdaLN projection (``proj_in`` -> silu -> ``proj_out``).

    Kept in float32: it is a float32 module in the released mixed-precision checkpoint, and every
    block reads the same ``temb``, so a rounding applied here biases every block's modulation
    identically at every sampling step and accumulates coherently over the denoising trajectory.
    """

    def __init__(self, config: DiTConfig):
        super().__init__()
        self.proj_in = nn.Linear(config.timestep_input_dim, config.time_embed_hidden_size, bias=True)
        self.proj_out = nn.Linear(config.time_embed_hidden_size, config.time_embed_dim, bias=True)

    def __call__(self, sinusoid: mx.array) -> mx.array:
        return self.proj_out(nn.silu(self.proj_in(sinusoid)))


class RotaryPosEmbed3D:
    """3-axis rotary embedding over the ``(t, h, w)`` coordinates of the packed sequence.

    One ``inv_freq`` buffer of ``rope_inv_freq_len`` frequencies is shared by the three axes.
    Each axis contributes that many angles; the three blocks are concatenated to
    ``3 * rope_inv_freq_len`` and then concatenated with themselves, so the rotate-half convention
    rotates ``2 * 3 * rope_inv_freq_len`` of the head channels and passes the rest through.
    """

    def __init__(self, config: DiTConfig):
        n = config.rope_inv_freq_len
        self.inv_freq = 1.0 / (
            config.rope_theta ** (mx.arange(0, 2 * n, 2, dtype=mx.float32) / (2 * n))
        )

    def __call__(self, position_ids: mx.array) -> tuple[mx.array, mx.array]:
        # position_ids: (seq_len, 3) -> cos/sin: (seq_len, 2 * 3 * inv_freq_len)
        pos = position_ids.astype(mx.float32)
        freqs = pos[..., None] * self.inv_freq.reshape(1, 1, -1)  # (seq, 3, n)
        freqs = mx.concatenate([freqs[:, 0], freqs[:, 1], freqs[:, 2]], axis=-1)
        freqs = mx.concatenate([freqs, freqs], axis=-1)
        return mx.cos(freqs), mx.sin(freqs)


def apply_rotary(x: mx.array, cos: mx.array, sin: mx.array) -> mx.array:
    """Rotate the leading ``rotary_dim`` channels of every head, pass the rest through.

    ``x`` is ``(batch, heads, seq, head_dim)``; ``cos``/``sin`` are ``(seq, rotary_dim)``.
    """
    rotary_dim = cos.shape[-1]
    x_rot, x_pass = x[..., :rotary_dim], x[..., rotary_dim:]
    cos = cos.astype(x.dtype)[None, None, :, :]
    sin = sin.astype(x.dtype)[None, None, :, :]
    half = rotary_dim // 2
    x1, x2 = x_rot[..., :half], x_rot[..., half:]
    rotated = mx.concatenate([-x2, x1], axis=-1)
    out = x_rot * cos + rotated * sin
    if x_pass.shape[-1] == 0:
        return out
    return mx.concatenate([out, x_pass], axis=-1)


def apply_rotary_bshd(x: mx.array, cos: mx.array, sin: mx.array) -> mx.array:
    """Apply rotary directly on ``(batch, seq, heads, head_dim)`` without transposing."""
    rotary_dim = cos.shape[-1]
    x_rot, x_pass = x[..., :rotary_dim], x[..., rotary_dim:]
    cos = cos.astype(x.dtype)[None, :, None, :]
    sin = sin.astype(x.dtype)[None, :, None, :]
    half = rotary_dim // 2
    x1, x2 = x_rot[..., :half], x_rot[..., half:]
    rotated = mx.concatenate([-x2, x1], axis=-1)
    out = x_rot * cos + rotated * sin
    if x_pass.shape[-1] == 0:
        return out
    return mx.concatenate([out, x_pass], axis=-1)


class Attention(nn.Module):
    """Full self-attention over the packed sequence, with per-head q/k RMSNorm."""

    def __init__(self, config: DiTConfig):
        super().__init__()
        self.heads = config.num_attention_heads
        self.head_dim = config.attention_head_dim
        self.scale = self.head_dim**-0.5

        self.qkv_proj = nn.Linear(config.hidden_size, 3 * config.inner_dim, bias=False)
        self.q_norm = nn.RMSNorm(config.attention_head_dim, eps=config.qk_norm_eps)
        self.k_norm = nn.RMSNorm(config.attention_head_dim, eps=config.qk_norm_eps)
        self.out_proj = nn.Linear(config.inner_dim, config.hidden_size, bias=False)

    def __call__(
        self,
        x: mx.array,
        rotary: tuple[mx.array, mx.array] | None = None,
        mask: mx.array | None = None,
        sol_prefix: int | None = None,
        sol_tau: float = 1.0,
        sol_dense_ranges: tuple[tuple[int, int], ...] | None = None,
    ) -> mx.array:
        B, S, _ = x.shape
        # Raw-checkpoint QKV rows are per-head interleaved: (..., heads, 3, head_dim).
        qkv = self.qkv_proj(x).reshape(B, S, self.heads, 3, self.head_dim)
        q, k, v = qkv[:, :, :, 0], qkv[:, :, :, 1], qkv[:, :, :, 2]

        if (sol_prefix is not None or sol_dense_ranges is not None) and mask is None and B == 1 and self.head_dim == 128:
            from .sol_attn import sol_sparse_attention_bshd

            q = self.q_norm(q)
            k = self.k_norm(k)
            if rotary is not None:
                q = apply_rotary_bshd(q, *rotary)
                k = apply_rotary_bshd(k, *rotary)
            out = sol_sparse_attention_bshd(
                q, k, v,
                prefix_len=0 if sol_prefix is None else int(sol_prefix),
                tau=sol_tau,
                scale=self.scale,
                dense_ranges=sol_dense_ranges,
            )
            return self.out_proj(out.reshape(B, S, self.heads * self.head_dim).astype(x.dtype))

        q = self.q_norm(q).transpose(0, 2, 1, 3)
        k = self.k_norm(k).transpose(0, 2, 1, 3)
        v = v.transpose(0, 2, 1, 3)

        if rotary is not None:
            q = apply_rotary(q, *rotary)
            k = apply_rotary(k, *rotary)

        out = mx.fast.scaled_dot_product_attention(q, k, v, scale=self.scale, mask=mask)
        out = out.transpose(0, 2, 1, 3).reshape(B, S, self.heads * self.head_dim)
        return self.out_proj(out.astype(x.dtype))


class FeedForward(nn.Module):
    """SwiGLU feed-forward. ``fc1`` is the fused ``[gate; value]`` projection."""

    def __init__(self, config: DiTConfig):
        super().__init__()
        self.fc1 = nn.Linear(config.hidden_size, 2 * config.ffn_hidden_size, bias=False)
        self.fc2 = nn.Linear(config.ffn_hidden_size, config.hidden_size, bias=False)
        self._ffn = config.ffn_hidden_size

    def __call__(self, x: mx.array) -> mx.array:
        fused = self.fc1(x)
        gate, value = fused[..., : self._ffn], fused[..., self._ffn :]
        return self.fc2(nn.silu(gate) * value)


class AdaLayerNormModulation(nn.Module):
    """Projects the shared timestep embedding into one block's six modulation parameters.

    ``(num_timesteps, time_embed_dim)`` -> six tensors of shape
    ``(num_timesteps * MODALITY_NUM, hidden_size)`` in
    ``shift_msa, scale_msa, gate_msa, shift_mlp, scale_mlp, gate_mlp`` order. Row layout is
    ``[t0_mod0, t0_mod1, t0_mod2, t1_mod0, ...]``, which
    ``timestep_indices * MODALITY_NUM + token_tags`` addresses.

    One projection is shared by ``norm1`` and ``norm2`` and by the three modalities, so it cannot
    be folded into either norm.
    """

    def __init__(self, config: DiTConfig):
        super().__init__()
        self.hidden_size = config.hidden_size
        self.apply_silu = config.adaln_curve_grid is None
        self.linear = nn.Linear(config.time_embed_dim, config.adaln_out_features, bias=True)

    def __call__(self, temb: mx.array) -> tuple[mx.array, ...]:
        # Activate at `temb`'s own (float32) precision, cast to the projection's dtype after.
        h = nn.silu(temb) if self.apply_silu else temb
        h = h.astype(param_dtype(self.linear))
        h = self.linear(h).reshape(-1, 6 * self.hidden_size)
        return tuple(h[..., i * self.hidden_size : (i + 1) * self.hidden_size] for i in range(6))


class AdaLayerNormModulationOut(nn.Module):
    """``final_layer.adaln_proj`` — the ``linear`` sub-name matches the checkpoint."""

    def __init__(self, config: DiTConfig):
        super().__init__()
        self.apply_silu = config.adaln_curve_grid is None
        self.linear = nn.Linear(config.time_embed_dim, config.final_adaln_out_features, bias=True)


class FinalLayer(nn.Module):
    """Checkpoint's ``final_layer``: shared modulated norm plus the two output heads.

    The modulation table holds one row per *timestep* and is addressed per row of the packed
    sequence. The two halves of the projection are ``shift`` then ``scale``.
    """

    def __init__(self, config: DiTConfig):
        super().__init__()
        self.norm = nn.RMSNorm(config.hidden_size, eps=config.final_norm_eps)
        self.adaln_proj = AdaLayerNormModulationOut(config)
        self.video_out = nn.Linear(config.hidden_size, config.video_patch_dim, bias=True)
        self.audio_out = nn.Linear(config.hidden_size, config.audio_latents_dim, bias=True)
        self.hidden_size = config.hidden_size

    def norm_out(self, x: mx.array, temb: mx.array, timestep_indices: mx.array) -> mx.array:
        h = nn.silu(temb) if self.adaln_proj.apply_silu else temb
        h = self.adaln_proj.linear(h.astype(param_dtype(self.adaln_proj.linear)))
        # A low-rank adapter on this projection cannot ride the module (the pruned checkpoint feeds
        # it a 64-d curve, not the 2688-d embedding the adapter expects), so its per-timestep delta
        # is parked here by `lora.absorb_adaln_lora`. Rows align with `temb`.
        delta = getattr(self.adaln_proj, "lora_delta", None)
        if delta is not None:
            h = (h.astype(mx.float32) + delta).astype(h.dtype)
        shift, scale = h[..., : self.hidden_size], h[..., self.hidden_size :]
        x = self.norm(x)
        return x * (1.0 + scale[timestep_indices]) + shift[timestep_indices]


class TokenRefinerBlock(nn.Module):
    """Plain pre-norm block used to refine the projected text stream. No AdaLN, no rotary."""

    def __init__(self, config: DiTConfig):
        super().__init__()
        self.norm1 = nn.RMSNorm(config.hidden_size, eps=config.norm_eps)
        self.attn = Attention(config)
        self.norm2 = nn.RMSNorm(config.hidden_size, eps=config.norm_eps)
        self.mlp = FeedForward(config)

    def __call__(self, x: mx.array) -> mx.array:
        x = x + self.attn(self.norm1(x))
        return x + self.mlp(self.norm2(x))


class TokenRefiner(nn.Module):
    def __init__(self, config: DiTConfig):
        super().__init__()
        self.blocks = [TokenRefinerBlock(config) for _ in range(config.token_refiner_num_layers)]
        self.final_norm = nn.RMSNorm(config.hidden_size, eps=config.final_norm_eps)

    def __call__(self, x: mx.array) -> mx.array:
        for block in self.blocks:
            x = block(x)
        return self.final_norm(x)


class TransformerBlock(nn.Module):
    """Pre-norm attention and feed-forward, each modulated by AdaLN parameters selected per row."""

    def __init__(self, config: DiTConfig):
        super().__init__()
        self.norm1 = nn.RMSNorm(config.hidden_size, eps=config.norm_eps)
        self.attn = Attention(config)
        self.norm2 = nn.RMSNorm(config.hidden_size, eps=config.norm_eps)
        self.mlp = FeedForward(config)
        self.adaln_proj = AdaLayerNormModulation(config)

    def __call__(
        self,
        x: mx.array,
        modulation: tuple[mx.array, ...],
        adaln_indices: mx.array,
        rotary: tuple[mx.array, mx.array],
        mask: mx.array | None = None,
        sol_prefix: int | None = None,
        sol_tau: float = 1.0,
        sol_dense_ranges: tuple[tuple[int, int], ...] | None = None,
    ) -> mx.array:
        shift_msa, scale_msa, gate_msa, shift_mlp, scale_mlp, gate_mlp = modulation

        h = self.norm1(x)
        h = h * (1.0 + scale_msa[adaln_indices]) + shift_msa[adaln_indices]
        x = x + gate_msa[adaln_indices] * self.attn(
            h, rotary, mask, sol_prefix=sol_prefix, sol_tau=sol_tau, sol_dense_ranges=sol_dense_ranges
        )

        h = self.norm2(x)
        h = h * (1.0 + scale_mlp[adaln_indices]) + shift_mlp[adaln_indices]
        return x + gate_mlp[adaln_indices] * self.mlp(h)


    def compiled_call(self, x, modulation, adaln_indices, rotary, mask=None):
        """Compile the image block with live parameters; masked/video callers stay eager."""
        if mask is not None:
            return self(x, modulation, adaln_indices, rotary, mask)
        fn = self.__dict__.get("_image_compiled")
        if fn is None:
            fn = mx.compile(lambda x, mod, idx, rot: self(x, mod, idx, rot), inputs=self.state)
            object.__setattr__(self, "_image_compiled", fn)
        return fn(x, modulation, adaln_indices, rotary)


class MiniMaxH3DiT(nn.Module):
    """The MiniMax-H3 joint video + audio diffusion transformer.

    The caller builds the packed layout: patchified video latents, row order, the ``(t, h, w)``
    position grid, per-row modality tags and per-row timestep indices. See ``packing.py``.
    """

    def __init__(self, config: DiTConfig):
        super().__init__()
        self.config = config

        # 1. Per-modality input projections.
        self.video_patch_proj = nn.Linear(config.video_patch_dim, config.hidden_size, bias=True)
        self.audio_patch_proj = nn.Linear(config.audio_latents_dim, config.hidden_size, bias=True)
        self.condition_proj = nn.Linear(config.text_dim, config.hidden_size, bias=True)

        # 2. Timestep embedding, shared by every AdaLN projection. Pruned inference checkpoints
        #    carry a sampled low-rank curve instead of the original 13B-parameter projection path.
        if config.adaln_curve_grid is None:
            self.time_embedder = TimestepEmbedder(config)
        else:
            self.adaln_t_table = mx.zeros(
                (config.adaln_curve_grid, config.time_embed_dim), dtype=mx.float32
            )

        # 3. Text stream refiner.
        self.token_refiner = TokenRefiner(config)

        # 4. The block stack.
        self.blocks = [TransformerBlock(config) for _ in range(config.num_layers)]

        # 5. Shared output norm and the two per-modality heads. Both heads run over every row;
        #    the rows of each modality are selected afterwards.
        self.final_layer = FinalLayer(config)

        # Rotary is a computed buffer, not a parameter (`rope.inv_freq` is recomputed bit-exactly).
        self.rope = RotaryPosEmbed3D(config)

    def embed_timesteps(self, timesteps: mx.array) -> mx.array:
        """Return original MLP embeddings or linearly interpolated pruned AdaLN coordinates."""
        if self.config.adaln_curve_grid is None:
            return self.time_embedder(
                timestep_embedding(timesteps, self.config.timestep_input_dim)
            )

        grid = self.config.adaln_curve_grid
        position = mx.clip(timesteps.astype(mx.float32), 0.0, 1.0) * (grid - 1)
        lower = mx.minimum(mx.floor(position).astype(mx.int32), grid - 2)
        fraction = (position - lower.astype(mx.float32))[:, None]
        return self.adaln_t_table[lower] * (1.0 - fraction) + self.adaln_t_table[lower + 1] * fraction

    def pack_inputs(
        self,
        video_latents: mx.array,
        audio_latents: mx.array,
        text_embeds: mx.array,
        timestep: mx.array,
        timestep_indices: mx.array,
        token_tags: mx.array,
        position_ids: mx.array,
        video_indices: mx.array,
        audio_indices: mx.array,
        text_indices: mx.array,
    ) -> tuple[mx.array, mx.array, mx.array, tuple[mx.array, mx.array]]:
        """Everything the block stack needs before its first block: ``(x, temb, adaln_rows, rope)``.

        Split out of :meth:`__call__` so a step-skipping sampler can evaluate the block-0 modulated
        input — its skip indicator — without running the 50-block stack. The projections here are
        ~0.03% of a forward, so recomputing them on a probe is free relative to what a skip saves.
        """
        seq_len = position_ids.shape[0]
        if position_ids.ndim != 2 or position_ids.shape[-1] != 3:
            raise ValueError(f"`position_ids` must be (seq_len, 3), got {position_ids.shape}.")
        if token_tags.shape != (seq_len,) or timestep_indices.shape != (seq_len,):
            raise ValueError(
                "`token_tags` and `timestep_indices` must be (seq_len,) matching `position_ids`, got "
                f"{token_tags.shape} and {timestep_indices.shape} for seq_len={seq_len}."
            )

        rotary = self.rope(position_ids)

        # 1. Project each modality and scatter the rows into the packed buffer. The text stream
        #    sets the dtype of the packed sequence.
        video_embeds = self.video_patch_proj(video_latents.astype(param_dtype(self.video_patch_proj)))
        has_audio = audio_indices.shape[0] > 0
        audio_embeds = (
            self.audio_patch_proj(audio_latents.astype(param_dtype(self.audio_patch_proj)))
            if has_audio else None
        )
        text = self.condition_proj(text_embeds.astype(param_dtype(self.condition_proj)))
        text = self.token_refiner(text)

        B = text.shape[0]
        x = mx.zeros((B, seq_len, text.shape[-1]), dtype=text.dtype)
        x[:, text_indices] = text
        x[:, video_indices] = video_embeds.astype(text.dtype)
        if has_audio:
            x[:, audio_indices] = audio_embeds.astype(text.dtype)

        # 2. One timestep embedding per distinct noise level, shared by all AdaLN projections.
        temb = self.embed_timesteps(timestep)

        # 3. Row -> AdaLN table row. `maximum(tags, 0)` mirrors the reference clamp: padding rows
        #    carry tag -1 and must not index backwards. They never reach the outputs.
        adaln_indices = timestep_indices * MODALITY_NUM + mx.maximum(token_tags, 0)
        return x, temb, adaln_indices, rotary

    def skip_indicator(self, x: mx.array, adaln_indices: mx.array, modulation) -> mx.array:
        """The block-0 AdaLN-modulated input — the quantity a TeaCache-style skip test watches.

        The modulation carries the timestep, so this tensor moves both with the trajectory and with
        the schedule; its step-to-step relative L1 is the standard proxy for how much the stack's
        output would have moved.
        """
        block = self.blocks[0]
        shift_msa, scale_msa = modulation[0], modulation[1]
        h = block.norm1(x)
        return h * (1.0 + scale_msa[adaln_indices]) + shift_msa[adaln_indices]

    def __call__(
        self,
        video_latents: mx.array,
        audio_latents: mx.array,
        text_embeds: mx.array,
        timestep: mx.array,
        timestep_indices: mx.array,
        token_tags: mx.array,
        position_ids: mx.array,
        video_indices: mx.array,
        audio_indices: mx.array,
        text_indices: mx.array,
        modulation_cache: "ModulationCache | None" = None,
        mask: mx.array | None = None,
    ) -> tuple[mx.array, mx.array]:
        """Predict the video and audio velocity for one packed sequence.

        Args:
            video_latents: ``(B, num_video_tokens, video_patch_dim)`` patchified rows, ordered to
                match ``video_indices`` (conditioning rows included).
            audio_latents: ``(B, num_audio_tokens, audio_latents_dim)`` ordered as ``audio_indices``.
            text_embeds: ``(B, num_text_tokens, text_dim)`` ordered as ``text_indices``.
            timestep: ``(num_timesteps,)`` the *distinct* noise levels present, unscaled in [0, 1].
            timestep_indices: ``(seq_len,)`` index into ``timestep`` for every row.
            token_tags: ``(seq_len,)`` modality per row (0 video, 1 text, 2 audio, -1 padding).
            position_ids: ``(seq_len, 3)`` the ``(t, h, w)`` rotary coordinates per row.
            modulation_cache: optional precomputed AdaLN table; when supplied the ``adaln_proj``
                weights are never read, which is what lets them be dropped at inference time.

        Returns:
            ``(video_velocity, audio_velocity)`` in the row order of ``video_indices`` /
            ``audio_indices``.
        """
        x, temb, adaln_indices, rotary = self.pack_inputs(
            video_latents,
            audio_latents,
            text_embeds,
            timestep,
            timestep_indices,
            token_tags,
            position_ids,
            video_indices,
            audio_indices,
            text_indices,
        )

        skip = getattr(self, "skip_blocks", None) or ()
        sol_prefix = getattr(self, "sol_prefix", None)
        sol_dense_ranges = getattr(self, "sol_dense_ranges", None)
        sol_dense_blocks = int(getattr(self, "sol_dense_blocks", 2))
        sol_tau = float(getattr(self, "sol_tau", 1.0))
        sol_active = sol_prefix is not None or sol_dense_ranges is not None
        streamer = getattr(self, "streamer", None)
        pipeline = streamer is not None and getattr(streamer.policy, "pipeline", False)
        pending = None          # pipelined stream: the block queued on the GPU, not yet confirmed
        for i, block in enumerate(self.blocks):
            if i in skip:
                # Gate-ranked layer skipping (opt-in, `--skip-blocks`): the residual stream passes
                # through untouched. Empty by default, so every existing render is unchanged.
                continue
            use_sol = sol_active and i >= sol_dense_blocks
            blk_sol = sol_prefix if use_sol else None
            blk_ranges = sol_dense_ranges if use_sol else None
            modulation = (
                modulation_cache.get(i) if modulation_cache is not None else block.adaln_proj(temb)
            )
            if streamer is not None:
                # Streamed DiT (low-memory): attach this block's weights, evaluate, release.
                try:
                    streamer.acquire(i)
                    x = block(
                        x, modulation, adaln_indices, rotary, mask,
                        sol_prefix=blk_sol, sol_tau=sol_tau, sol_dense_ranges=blk_ranges,
                    )
                    if pipeline:
                        # Queue this block, then confirm the previous one and free its slot: the
                        # GPU never waits for the host to build the next block's graph.
                        mx.async_eval(x)
                        if pending is not None:
                            mx.eval(pending[1])
                            streamer.release(pending[0])
                        pending = (i, x)
                        continue
                    mx.eval(x)
                except BaseException:
                    streamer.abort()
                    raise
                streamer.release(i)
            else:
                if use_sol:
                    x = block(
                        x, modulation, adaln_indices, rotary, mask,
                        sol_prefix=blk_sol, sol_tau=sol_tau, sol_dense_ranges=blk_ranges,
                    )
                    mx.eval(x)
                else:
                    call = block.compiled_call if getattr(self, "compile_image_blocks", False) else block
                    x = call(x, modulation, adaln_indices, rotary, mask)

        if pending is not None:
            try:
                mx.eval(pending[1])
            except BaseException:
                streamer.abort()
                raise
            streamer.release(pending[0])
            pending = None

        # 4. Both heads run over every row, then each modality's rows are selected.
        x = self.final_layer.norm_out(x, temb, timestep_indices)
        heads = getattr(self, "pdd_heads", None)
        if heads is not None:
            # MiniMax-H3-Image (PDD): one fused output head per denoise step, picked by the caller.
            weight, bias = heads
            step = int(self.pdd_step)
            video_out = x.astype(mx.float32) @ weight[step].T + bias[step]
        else:
            video_out = self.final_layer.video_out(x.astype(param_dtype(self.final_layer.video_out)))
        if audio_indices.shape[0] == 0:
            return video_out[:, video_indices], mx.zeros((x.shape[0], 0, self.config.audio_latents_dim), dtype=video_out.dtype)
        audio_out = self.final_layer.audio_out(x.astype(param_dtype(self.final_layer.audio_out)))
        return video_out[:, video_indices], audio_out[:, audio_indices]
