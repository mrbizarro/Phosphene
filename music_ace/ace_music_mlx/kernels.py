"""One output per thread for the decoder's large maps. GPU only."""
from functools import lru_cache

import mlx.core as mx


@lru_cache(maxsize=16)
def build(label, inputs, body):
    return mx.fast.metal_kernel(name=label, input_names=inputs, output_names=["dest"], source=body)


def launch(kernel, arrays, shape, grid, **sizes):
    return kernel(inputs=arrays, template=list(sizes.items()), grid=grid,
                  threadgroup=(min(grid[0], 256), 1, 1),
                  output_shapes=[shape], output_dtypes=[arrays[0].dtype])[0]


def activate(x, alpha, scale):
    shader = build("ace_wave", ("src", "freq", "gain"), """
        uint pos = thread_position_in_grid.x;
        if (pos < TOTAL) {
            uint band = pos / DEPTH % WIDTH;
            float v = float(src[pos]);
            float s = metal::sin(float(freq[band]) * v);
            dest[pos] = half(v + (s * float(gain[band])) * s);
        }
    """)
    return launch(shader, [x, alpha, scale], x.shape, (x.size, 1, 1),
                  TOTAL=x.size, DEPTH=x.shape[-1], WIDTH=x.shape[-2])


@lru_cache(maxsize=16)
def weave_shader(groups):
    # Generate direct addresses for the small, fixed phase layout of each block.
    body = """
        uint3 p = thread_position_in_grid;
        if (p.x >= DEPTH) return;
        uint phase = (p.z % UP_T) * UP_F + (p.y % UP_F);
        uint cell = (p.z / UP_T) * WIDTH + p.y / UP_F;
        uint dst = (p.z * (WIDTH * UP_F) + p.y) * DEPTH + p.x;
        half residual = skip[cell * DEPTH + p.x];
    """
    names = ["skip"]
    for i, phases in enumerate(groups):
        names.append(f"tile{i}")
        for j, phase in enumerate(phases):
            address = f"(cell * {len(phases)} + {j}) * DEPTH + p.x"
            body += f"if (phase == {phase}) dest[dst] = residual + tile{i}[{address}];\n"
    suffix = "_".join("".join(map(str, group)) for group in groups)
    return build("ace_weave_" + suffix, tuple(names), body)


def interleave(shortcut, tiles, groups, stride):
    batch, time, width, channels = shortcut.shape
    t, f = stride
    shape = (batch, time * t, width * f, channels)
    return launch(weave_shader(groups), [shortcut, *tiles], shape,
                  (channels, width * f, batch * time * t), DEPTH=channels, WIDTH=width, UP_T=t, UP_F=f)


def overlap(waveform, window, hop, length):
    channels, count, size = waveform.shape
    kernel = build("ace_hann", ("waves", "taper"), """
        uint2 p = thread_position_in_grid.xy;
        if (p.x >= LENGTH) return;
        int center = int(p.x) + NFFT / 2;
        int remainder = center % STEP;
        float2 accum = float2(0);
        for (int k = BANDS - 1; k >= 0; --k) {
            int bin = remainder + k * STEP;
            int row = center / STEP - k;
            if (bin < NFFT && row >= 0 && row < ROWS) {
                float value = waves[(p.y * ROWS + row) * NFFT + bin];
                float weight = taper[bin];
                accum += float2(value, weight) * weight;
            }
        }
        dest[p.y * LENGTH + p.x] = accum.x / accum.y;
    """)
    return launch(kernel, [waveform, window], (channels, length), (length, channels, 1),
                  LENGTH=length, STEP=hop, ROWS=count, NFFT=size, BANDS=(size + hop - 1) // hop)
