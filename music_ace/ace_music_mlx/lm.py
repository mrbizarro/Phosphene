import math
import mlx.core as mx
import mlx.nn as nn
from mlx_lm.models.base import create_attention_mask, create_ssm_mask
from mlx_lm.models.cache import KVCache, ArraysCache
from mlx_lm.models.qwen3_5 import Qwen3_5TextModel, TextModelArgs

from .weights import Weights, config, pack


def initial_table(length, width):
    gaussian = mx.random.normal((length, width), key=mx.random.key(42), dtype=mx.bfloat16)
    return gaussian / math.sqrt(width)


def inject(state, decay, write, epsilon):
    kept = state * decay
    axis = write.astype(mx.float32)
    vector = kept.astype(mx.float32)
    dot = mx.sum(vector * axis, -1, keepdims=True)
    energy = mx.sum(axis * axis, -1, keepdims=True)
    perpendicular = vector - (dot / (energy + epsilon)) * axis
    return perpendicular.astype(kept.dtype) + write


def physical_weight(name, tensor):
    if name.endswith("conv1d.weight"):
        return tensor.transpose(0, 2, 1)
    if name == "norm.weight" or name.endswith(("layernorm.weight", "q_norm.weight", "k_norm.weight")):
        return tensor + 1
    return tensor


class LanguageModel:
    def __init__(self, text_config, layout, depth, constants, epsilon, context=24576):
        args = TextModelArgs.from_dict(dict(text_config))
        self.tower = Qwen3_5TextModel(args)
        pre, core, post = layout
        if depth not in (1, 2, 3) or min(layout) < 1 or sum(layout) != args.num_hidden_layers:
            raise ValueError("Invalid physical layer layout or loop depth")
        if not math.isfinite(epsilon) or epsilon <= 0:
            raise ValueError("Invalid orthogonal projection epsilon")
        self.epsilon = epsilon
        self.entry = pre
        self.context = context
        self.visits = (list(range(pre)) + list(range(pre, pre + core)) * depth
                       + list(range(pre + core, pre + core + post)))
        self.attention = next(i for i, j in enumerate(self.visits) if not self.tower.layers[j].is_linear)
        w = args.hidden_size
        self.projection = constants.take("projection.weight", (w, w)).astype(mx.bfloat16)
        dt = nn.softplus(constants.take("dt_bias", (w,)).astype(mx.float32))
        rate = mx.exp(constants.take("log_a", (w,)).astype(mx.float32))
        self.write_scale = dt.astype(mx.bfloat16)
        self.retention = mx.exp(-(dt * rate)).astype(mx.bfloat16)
        self.table = initial_table(context, w)
        constants.finish()

    @classmethod
    def load(cls, directory, bits=4, depth=2):
        layout = config(directory / "loop/config.json")
        if layout["injection"] != "orthoinj":
            raise ValueError("Unknown loop injection")
        net = cls(config(directory / "config.json")["text_config"], layout["layout"], depth,
                  Weights.open(directory / "loop/weights.safetensors"), layout["ortho_eps"])
        weights = Weights.open(directory / "model.safetensors")
        weights.load_module(net.tower, "model.language_model.", physical_weight)
        weights.finish()
        pack(net.tower, bits)
        mx.eval(net.tower.parameters(), net.table, net.projection, net.retention, net.write_scale)
        return net

    def new_cache(self):
        return [ArraysCache(size=2) if self.tower.layers[j].is_linear else KVCache()
                for j in self.visits]

    def hidden(self, ids, cache=None, *, decoding=False):
        slots = self.new_cache() if cache is None else cache
        if len(slots) != len(self.visits):
            raise ValueError("Cache does not match loop depth")
        offset = slots[self.attention].offset
        max_offset = offset if isinstance(offset, int) else int(offset.max().item())
        if max_offset + ids.shape[1] > self.context:
            raise ValueError("LM context exceeded")
        positions = mx.array(offset).reshape(-1, 1) + mx.arange(ids.shape[1])
        x = self.tower.embed_tokens(ids)
        if decoding:
            # The target-only sampler switches to a batched boolean mask after
            # prefill. Even a single row can select a different attention kernel.
            causal = mx.arange(max_offset + ids.shape[1]) <= positions[:, None, :, None]
        else:
            causal = create_attention_mask(x, slots[self.attention])
        recurrent = create_ssm_mask(x, slots[0])
        anchor = None
        for physical, slot in zip(self.visits, slots, strict=True):
            block = self.tower.layers[physical]
            if physical == self.entry:
                if anchor is None:
                    anchor = (x @ self.projection.T) * self.write_scale
                    x = self.table[positions]
                x = inject(x, self.retention, anchor, self.epsilon)
            x = block(x, recurrent if block.is_linear else causal, slot)
        return self.tower.norm(x)

    def logits(self, ids, cache=None):
        return self.tower.embed_tokens.as_linear(self.hidden(ids, cache))
