import math

import mlx.core as mx
import mlx.nn as nn
from transformers import AutoTokenizer

from .conditions import text_inputs
from .layout import frame_layout
from .solver import integrate, grid, guide
from .towers import Tower
from .weights import Weights, config


class Synthesizer:
    def __init__(self, directory, bits=4):
        settings = config(directory / "config.json")
        self.sampler = settings["sampler"]
        tensors = Weights.open(directory / "weights.safetensors")
        self.encoders = []
        for name, max_length in [("prompt_encoder", 512), ("lyrics_encoder", 2048)]:
            values = tensors.take(name + ".embed_tokens.weight")
            embedding = nn.Embedding(*values.shape)
            embedding.weight = values
            if bits != 16:
                embedding = embedding.to_quantized(bits=bits, group_size=64, mode="affine")
            mx.eval(embedding.parameters())
            encoder = Tower(settings["text_tower"], tensors, name + ".transformer",
                            name + ".norm.weight", bits=bits)
            self.encoders.append((encoder, embedding, max_length))
        self.tokenizer = AutoTokenizer.from_pretrained(directory / "tokenizer", local_files_only=True)
        self.backbone = Tower(settings["tower"], tensors, "model.transformer", "model.final_norm.weight", audio=True)
        self.affine = {}
        for name in ("prompt_proj", "lyric_proj", "target_proj", "src_proj", "flow_head", "t_embed.mlp.0",
                     "t_embed.mlp.2", "proj_in", "proj_out"):
            self.affine[name] = (tensors.take("model." + name + ".weight"), tensors.take("model." + name + ".bias"))
        input_kernel, input_bias = self.affine["proj_in"]
        self.patch = input_kernel.shape[-1]
        self.affine["proj_in"] = (input_kernel.transpose(0, 2, 1).reshape(input_kernel.shape[0], -1), input_bias)
        self.mask, self.clock, self.codes, self.code_projection = [
            tensors.take("model.embeddings." + field + ".weight") for field in
            ("mask_embed", "time_embed", "ace_music_token_embed", "ace_music_token_proj")]
        self.silence = tensors.take("silence_latents")[0]
        self.vocal = tensors.take("model.vocal_ref_encoder.null_token").reshape(1, -1)
        self.nulls = [tensors.take("prompt_null_emb"), tensors.take("lyrics_null_emb")]
        tensors.finish()
        mx.eval(self.affine, self.mask, self.clock, self.codes, self.code_projection, self.nulls, self.silence)

    def linear(self, name, x):
        weight, bias = self.affine[name]
        return mx.addmm(bias, x, weight.T)

    def encode(self, condition):
        prompts = text_inputs(condition)
        actual, empty = [], []
        for text, (tower, embed, limit), name, blank in zip(
                prompts, self.encoders, ("prompt_proj", "lyric_proj"), self.nulls, strict=True):
            tokens = self.tokenizer(text, max_length=limit, truncation=True)["input_ids"]
            encoded = tower(embed(mx.array([tokens])), "causal")[0]
            actual.append(self.linear(name, encoded))
            empty.append(self.linear(name, mx.broadcast_to(blank, encoded.shape)))
        return tuple(mx.concatenate([*parts, self.vocal]) for parts in (actual, empty))

    def flow(self, x, t, static, music, text, mask, reverse):
        projected = self.linear("target_proj", x.astype(mx.bfloat16))
        frames = mx.concatenate([projected, static], axis=-1).reshape(music.shape[0], -1)
        patches = self.linear("proj_in", frames) + music
        angles = t * mx.exp(mx.arange(128) * -math.log(10000) / 128)
        clock = mx.concatenate([mx.cos(angles), mx.sin(angles)])[None].astype(mx.bfloat16)
        time = self.linear("t_embed.mlp.2", nn.silu(self.linear("t_embed.mlp.0", clock)))
        sequence = mx.concatenate([text, time, patches])[None]
        audio_start = text.shape[0] + 1
        hidden = self.backbone(sequence, mask, reverse, audio_start)[0, audio_start:]
        kernel, bias = self.affine["proj_out"]
        frames = mx.stack([mx.addmm(bias, hidden, kernel[:, :, i]) for i in range(self.patch)], axis=1)
        return self.linear("flow_head", frames.reshape(x.shape[0], -1))

    def generate(self, ids, condition, seed, *, noise=None, steps=15, method="ab3", scale=1.,
                 progress=lambda i, n: None, measure=lambda name: None):
        size = len(ids)
        if not size or any(type(code) is not int or not 0 <= code < len(self.codes) for code in ids):
            raise ValueError("Song contains an invalid music code")
        # A synthesis instance belongs to one song. Materialize before dropping
        # the language towers so no pending graph retains their parameters.
        text, blank = self.encode(condition)
        mx.eval(text, blank)
        measure("condition")
        self.encoders.clear()
        del self.tokenizer, self.nulls, self.vocal
        del self.affine["prompt_proj"], self.affine["lyric_proj"]
        if scale == 1:
            blank = None
        mx.clear_cache()
        measure("after_text_release")
        valid, marks, mask, reverse = (mx.array(a) for a in frame_layout(size, self.patch, len(text)))
        length = len(valid)
        source = self.silence[mx.arange(length) % len(self.silence)]
        static = mx.concatenate([self.linear("src_proj", source.astype(mx.bfloat16)),
                                 self.mask[valid.astype(mx.int32)], self.clock[marks]], axis=-1)
        rows = mx.array(ids + [ids[-1]] * (length - size))
        music = self.codes[rows].reshape(length // self.patch, -1) @ self.code_projection.T
        if noise is None:
            noise = mx.random.normal((size, source.shape[1]), key=mx.random.key(seed))
        if noise.shape != (size, source.shape[1]):
            raise ValueError("Forced noise must contain exactly the original song frames")
        state = mx.concatenate([noise, source[size:].astype(noise.dtype)])
        memory = mx.zeros(state.shape, dtype=mx.bfloat16)
        s = self.sampler
        mask = mask.astype(mx.bfloat16)
        calls = 0
        forward = mx.compile(self.flow) if mx.default_device() == mx.gpu else self.flow
        valid = valid[:, None]
        mx.eval(static, music, state)
        del self.codes, self.code_projection, self.mask, self.clock, self.silence
        del self.affine["src_proj"], source, rows, marks
        mx.clear_cache()

        def predict(x, t, interval, midpoint):
            nonlocal memory, calls
            time_value = mx.array(t, dtype=mx.float32)
            cond = forward(x, time_value, static, music, text, mask, reverse)
            if scale != 1 and s["cfg_interval_start"] <= interval / steps < s["cfg_interval_end"]:
                null = forward(x, time_value, static, music, blank, mask, reverse)
                output, next_memory = guide(cond, null, memory, valid, scale, s["apg_momentum"],
                                            s["apg_eta"], s["apg_norm_threshold"], mx)
                if not midpoint:
                    memory = next_memory
            else:
                output = cond.astype(mx.float32) * valid
            mx.eval(output)
            calls += 1
            progress(calls, steps + int(method == "ab3"))
            return output

        result = integrate(state, grid(steps, s["shift"], mx), predict, method, mx.eval)
        return result[:size]
