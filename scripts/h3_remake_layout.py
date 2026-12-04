"""One-time per-adapter layout conversion, using the engine's own tensor operations."""
from pathlib import Path
import hashlib
import sys


HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE / 'pinokio'))
import safetensors_fixed  # noqa: E402

#: The pinned companion file's data order (h3_remake_order.json, beside this file).
ORDER_FILE = HERE / 'h3_remake_order.json'


def _pinned_order(keys):
    """The pinned file's data order for exactly these tensors, else None.

    WHY (3 Dec 2026). mx.save_safetensors wrote the data in its hash map's order up to mlx
    0.32.4 and in insertion order from 0.32.5, so the same tensors made a different file and
    the pinned check below refused it ("Remake could not finish setup"). The pinned file's
    order is fixed here, so the bytes no longer depend on the MLX version."""
    import json
    try:
        perm = json.loads(ORDER_FILE.read_text(encoding='utf-8'))['order']
        return safetensors_fixed.ordered_keys(keys, perm) if len(perm) == len(keys) else None
    except (OSError, ValueError, KeyError, TypeError):
        return None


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
    meta = {
        'converted_layout': 'phosphene_h3_runner',
        'conversion': 'qkv rows (3,heads,dim)->(heads,3,dim); mlp.fc1 halves [value;gate]->[gate;value]',
        'source_sha256': hashlib.sha256(Path(source).read_bytes()).hexdigest()}
    try:
        order = _pinned_order(list(out))
        if order is None:
            mx.save_safetensors(str(part), out, metadata=meta)
        else:
            safetensors_fixed.write(part, out, order, meta)
        if hashlib.sha256(part.read_bytes()).hexdigest() != expected:
            raise ValueError('Remake setup could not verify its download. Try again.')
        part.replace(dst)
    finally:
        part.unlink(missing_ok=True)

if __name__ == '__main__':
    convert(*sys.argv[1:])
