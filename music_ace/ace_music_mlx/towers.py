import mlx.core as mx
import mlx.nn as nn
from mlx_lm.models.qwen3_5 import DecoderLayer, TextModelArgs
from mlx_lm.models.gated_delta import gated_delta_kernel, gated_delta_ops

from .weights import pack


class OffsetNorm(nn.RMSNorm):
    def __call__(self, inputs):
        gain = self.weight.astype(mx.float32) + 1
        return mx.fast.rms_norm(inputs.astype(mx.float32), gain, self.eps).astype(inputs.dtype)


def unit(x):
    return x * mx.rsqrt(mx.sum(x * x, -1, keepdims=True) + 1e-6)


def scan(net, x):
    batch, steps = x.shape[:2]
    conv_input = mx.pad(net.in_proj_qkv(x), [(0, 0), (net.conv_kernel_size - 1, 0), (0, 0)])
    channels = nn.silu(net.conv1d(conv_input))
    query, key, value = mx.split(channels, [net.key_dim, net.key_dim * 2], -1)
    query = query.reshape(batch, steps, net.num_k_heads, net.head_k_dim)
    key = unit(key.reshape(query.shape)).astype(mx.float32)
    value = value.reshape(batch, steps, net.num_v_heads, net.head_v_dim)
    read = unit(query).astype(mx.float32) * net.head_k_dim**-.5
    dt = nn.softplus(net.in_proj_a(x).astype(mx.float32) + net.dt_bias)
    gate = mx.exp(-mx.exp(net.A_log.astype(mx.float32)) * dt)
    beta = mx.sigmoid(net.in_proj_b(x)).astype(mx.float32)
    initial = mx.zeros((batch, net.num_v_heads, net.head_v_dim, net.head_k_dim))
    kernel = gated_delta_kernel if mx.default_device() == mx.gpu else gated_delta_ops
    mixed, _ = kernel(read, key, value.astype(mx.float32), gate, beta, initial)
    rounded = mixed.astype(x.dtype).astype(mx.float32)
    norm = mx.fast.rms_norm(rounded, None, net.layer_norm_epsilon).astype(x.dtype)
    product = norm * net.norm.weight * nn.silu(net.in_proj_z(x).reshape(value.shape).astype(mx.float32))
    return net.out_proj(product.astype(x.dtype).reshape(batch, steps, -1)), query


def attention_query(net, x):
    heads = net.num_attention_heads
    q = net.q_proj(x).reshape(*x.shape[:2], heads, -1)[..., :net.head_dim]
    return net.rope(net.q_norm(q).swapaxes(1, 2)).swapaxes(1, 2)


class Tower:
    def __init__(self, settings, weights, prefix, norm_name, *, audio=False, bits=16):
        args = TextModelArgs.from_dict(dict(settings))
        width = args.hidden_size
        self.final = OffsetNorm(width, eps=args.rms_norm_eps)
        self.final.weight = weights.take(norm_name, (width,))
        self.blocks = []
        self.refine = {}
        self.audio = audio
        for i in range(args.num_hidden_layers):
            root = f"{prefix}.layers.{i}."
            block = DecoderLayer(args, i)
            block.input_layernorm = OffsetNorm(width, eps=args.rms_norm_eps)
            block.post_attention_layernorm = OffsetNorm(width, eps=args.rms_norm_eps)
            if not block.is_linear:
                block.self_attn.q_norm = OffsetNorm(args.head_dim, eps=args.rms_norm_eps)
                block.self_attn.k_norm = OffsetNorm(args.head_dim, eps=args.rms_norm_eps)

            def transform(name, value):
                value = value.astype(mx.bfloat16)
                return value.swapaxes(1, 2) if name.endswith("conv1d.weight") else value

            weights.load_module(block, root, transform)
            pack(block, bits)
            mx.eval(block.parameters())
            self.blocks.append(block)
            if audio and i >= 18:
                heads = args.linear_num_key_heads if block.is_linear else args.num_attention_heads
                bank = []
                for field in ("key", "value"):
                    tensor = weights.take(root + "refiner_" + field, (16, width))
                    if tensor.dtype != mx.bfloat16:
                        raise ValueError("Refiner bank needs BF16")
                    bank.append(tensor.reshape(16, heads, -1).swapaxes(0, 1)[None])
                gain = weights.take(root + "refiner_scale", ())
                if gain.dtype != mx.float32:
                    raise ValueError("Refiner gain needs FP32")
                self.refine[i] = (*bank, gain)

    def __call__(self, x, mask, reverse=None, audio_start=None):
        for i, block in enumerate(self.blocks):
            normalized = block.input_layernorm(x)
            if block.is_linear:
                backward = self.audio and i % 2 == 1
                update, q = scan(block.linear_attn, normalized[:, reverse] if backward else normalized)
                if backward:
                    update, q = update[:, reverse], q[:, reverse]
            else:
                update = block.self_attn(normalized, mask)
                if i in self.refine:
                    q = attention_query(block.self_attn, normalized)
            if i in self.refine:
                key, value, gain = self.refine[i]
                audio_query = q[:, audio_start:].swapaxes(1, 2)
                read = mx.fast.scaled_dot_product_attention(audio_query, key, value, scale=q.shape[-1]**-.5)
                tail = update[:, audio_start:]
                delta = read.swapaxes(1, 2).reshape(tail.shape).astype(mx.float32) * gain
                allowed = mx.isfinite(mask[..., audio_start:]).reshape(1, -1, 1)
                tail = tail + mx.where(allowed, delta.astype(tail.dtype), 0)
                update = mx.concatenate([update[:, :audio_start], tail], axis=1)
            x = x + update
            x = x + block.mlp(block.post_attention_layernorm(x))
        return self.final(x)
