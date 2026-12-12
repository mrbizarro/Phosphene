import mlx.core as mx

from .kernels import activate, interleave
from .audio import chunk_slices, inverse_stft
from .weights import Weights, config


def pair(bank, prefix, names=("weight", "bias")):
    return tuple(bank.take(f"{prefix}.{name}").astype(mx.float16) for name in names)


def dense(x, pair):
    weight, bias = pair
    return (x @ weight.T) + bias


def snake(x, factors):
    frequency, amplitude = factors
    if x.ndim == 3:
        return x + amplitude * mx.square(mx.sin(frequency * x))
    if mx.default_device() == mx.gpu:
        return activate(x, frequency, amplitude)
    x32 = x.astype(mx.float32)
    frequency = frequency[:, None]
    amplitude = amplitude[:, None]
    return (x32 + amplitude * mx.sin(frequency * x32) ** 2).astype(x.dtype)


def axis_phases(width, stride):
    padding = (width - stride) // 2
    for phase in range(stride):
        offset = phase + padding
        taps = list(range(offset % stride, width, stride))[::-1]
        high = offset // stride
        yield taps, len(taps) - 1 - high, high


class Upsample:
    def __init__(self, bank, name, stride):
        self.stride = stride
        self.activation = pair(bank, name + ".act", ("alpha", "inverse_beta"))
        self.conv, self.bias = pair(bank, name + ".conv1")
        self.shortcut = pair(bank, name + ".projection")
        kernel, self.up_bias = pair(bank, name + ".transposed_conv")
        buckets = {}
        index = 0
        for ti, tl, th in axis_phases(kernel.shape[1], stride[0]):
            row = mx.take(kernel, mx.array(ti), axis=1)
            for fi, fl, fh in axis_phases(kernel.shape[2], stride[1]):
                key = (tl, fl, th, fh, len(ti), len(fi))
                phase = mx.take(row, mx.array(fi), axis=2)
                buckets.setdefault(key, []).append((index, phase))
                index += 1
        self.phases = []
        for (tl, fl, th, fh, _, _), group in buckets.items():
            indices, filters = zip(*group)
            joined = mx.contiguous(mx.concatenate(list(filters), axis=0))
            self.phases.append((joined, ([tl, fl], [th, fh]), indices))
        mx.eval([w for w, _, _ in self.phases])

    def __call__(self, x):
        shortcut = dense(x, self.shortcut) + self.up_bias
        inner = mx.conv2d(snake(x, self.activation), self.conv, padding=1) + self.bias
        inner = snake(inner, self.activation)
        tiles = [mx.conv_general(inner, w, padding=pad) for w, pad, _ in self.phases]
        groups = tuple(indices for _, _, indices in self.phases)
        b, t, f, c = shortcut.shape
        st, sf = self.stride
        if st * sf == 1:
            out = tiles[0] + shortcut
        elif mx.default_device() == mx.gpu:
            out = interleave(shortcut, tiles, groups, self.stride)
        else:
            ordered = [None] * (st * sf)
            for tile, group in zip(tiles, groups):
                for i, chunk in zip(group, mx.split(tile, len(group), axis=-1)):
                    ordered[i] = chunk
            lattice = mx.stack(ordered, axis=3).reshape(b, t, f, st, sf, c)
            out = (lattice + shortcut[:, :, :, None, None]).transpose(0, 1, 3, 2, 4, 5)
            out = out.reshape(b, t * st, f * sf, c)
        mx.eval(out)
        return out


class Decoder:
    def __init__(self, directory):
        self.settings = config(directory / "config.json")
        bank = Weights.open(directory / "weights.safetensors")
        prefix = "bottleneck_block."
        self.activations = [pair(bank, prefix + name, ("alpha", "inverse_beta")) for name in ("act", "act2")]
        self.layers = [pair(bank, prefix + name) for name in ("conv1", "conv2", "shortcut")]
        self.shared = Upsample(bank, "pre_split_block", (1, 1))
        strides = [(2, 2)] * 2 + [(1, 2)] * 2 + [(1, 4)] + [(1, 2)] * 2
        self.stream = [Upsample(bank, f"decoder_stream.{i}", stride) for i, stride in enumerate(strides)]
        self.output, self.bias = pair(bank, "output_conv")
        bank.finish()

    def segment(self, frames):
        s = self.settings
        frames = frames[None].astype(mx.float16)
        hidden = dense(snake(frames, self.activations[0]), self.layers[0])
        hidden = dense(snake(hidden, self.activations[1]), self.layers[1]) + dense(frames, self.layers[2])
        image = hidden.reshape(1, frames.shape[1], 8 * s["width"], 8).swapaxes(2, 3)
        stereo = mx.concatenate(mx.split(self.shared(image), 2, axis=-1), axis=0)
        for block in self.stream:
            stereo = block(stereo)
        bins = (mx.conv2d(stereo, self.output, padding=3) + self.bias).astype(mx.float32)
        complex_bins = mx.pad(bins[..., 0] + 1j * bins[..., 1], [(0, 0), (0, 0), (0, 1)])
        count = frames.shape[1] * s["samples_per_latent"]
        return inverse_stft(complex_bins, s["fft_size"], s["hop_size"], count, mx).T

    def pieces(self, latent, progress=lambda i, n: None):
        s = self.settings
        windows = list(chunk_slices(len(latent), s["chunk_frames"], s["chunk_overlap"]))
        samples = s["samples_per_latent"]
        for i, (start, end, lo, hi) in enumerate(windows, 1):
            owned = self.segment(latent[start:end])[lo * samples:hi * samples]
            mx.eval(owned)
            progress(i, len(windows))
            yield owned
