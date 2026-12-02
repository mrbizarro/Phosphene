"""One-time per-adapter layout conversion, using the engine's own tensor operations."""
from pathlib import Path
import hashlib
import sys


def convert(source, destination, engine, expected):
    sys.path.insert(0, str(engine))
    import mlx.core as mx
    from minimax_h3_mlx import lora as L
    raw = mx.load(str(source))
    out = {}
    for k, v in raw.items():
        if k.endswith(L.LORA_B) and k[:-len(L.LORA_B)].endswith(L.QKV_SUFFIX):
            v = L._permute_qkv_rows(v, 56, 128)
        elif k.endswith(L.LORA_B) and k[:-len(L.LORA_B)].endswith(L.FC1_SUFFIX):
            v = L._swap_fc1_halves(v)
        out[k] = v
    mx.eval(list(out.values()))
    dst = Path(destination)
    part = dst.with_suffix('.partial.safetensors')
    try:
        mx.save_safetensors(str(part), out, metadata={
            'converted_layout': 'phosphene_h3_runner',
            'conversion': 'qkv rows (3,heads,dim)->(heads,3,dim); mlp.fc1 halves [value;gate]->[gate;value]',
            'source_sha256': hashlib.sha256(Path(source).read_bytes()).hexdigest()})
        if hashlib.sha256(part.read_bytes()).hexdigest() != expected:
            raise ValueError('Remake setup could not verify its download. Try again.')
        part.replace(dst)
    finally:
        part.unlink(missing_ok=True)

if __name__ == '__main__':
    convert(*sys.argv[1:])
