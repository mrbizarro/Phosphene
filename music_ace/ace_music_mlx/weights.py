import json
from pathlib import Path


def config(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


class Weights:
    """Consume checkpoint names as model components are constructed."""

    def __init__(self, tensors):
        self.pending = dict(tensors)

    @classmethod
    def open(cls, path):
        import mlx.core as mx
        return cls(mx.load(str(path)))

    def take(self, name, shape=None):
        if name not in self.pending:
            raise ValueError(f"Missing or already consumed tensor {name}")
        value = self.pending.pop(name)
        if shape is not None and tuple(value.shape) != tuple(shape):
            raise ValueError(f"{name} has shape {value.shape}, expected {shape}")
        return value

    def load_module(self, module, prefix, transform=None):
        from mlx.utils import tree_flatten
        values = []
        for name, target in tree_flatten(module.parameters()):
            value = self.take(prefix + name)
            if transform is not None:
                value = transform(name, value)
            if value.shape != target.shape:
                raise ValueError(f"Shape mismatch for {prefix}{name}: {value.shape} vs {target.shape}")
            values.append((name, value))
        module.load_weights(values, strict=True)
        module.eval()

    def finish(self):
        if self.pending:
            raise ValueError("Unexpected tensors: " + ", ".join(sorted(self.pending)))


def pack(module, bits):
    import mlx.nn as nn
    if bits in (4, 8):
        nn.quantize(module, bits=bits, group_size=64, mode="affine")
    elif bits != 16:
        raise ValueError(f"Unsupported precision {bits}")
