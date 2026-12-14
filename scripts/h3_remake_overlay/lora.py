"""Low-rank adapters for the DiT, and the two things that make this checkpoint family awkward.

Written for larryvrh's ``MiniMax-H3-Turbo-Lora`` (4-step joint audio-video distillation, Apache-2.0),
but nothing here is specific to it beyond the defaults.

Two facts drive the design, both measured rather than assumed (``scripts/lora_numerics.py`` and
``scripts/lora_layout_probe.py``):

1. **Folding the update into the bf16 base destroys it.** The turbo delta is ~3.4e-4 of the weight
   it rides on, while bfloat16's relative ULP is 2^-8 ~ 3.9e-3. Rounding ``W + dW`` back to bf16
   keeps ~13 % of the update (correlation as low as 0.19 with the intended delta). The reference
   generator says as much in a comment; we measured it before believing it. ``fuse`` mode is kept
   as a control — it is the honest "what if we had folded" arm — and ``runtime`` is the default.

2. **The fused qkv rows are in a different order in the two lineages.** MiniMaxAI's release (and
   therefore DeepBeepMeep's pruned export, and this port) stores ``attn.qkv_proj`` **per-head
   interleaved**, ``(heads, 3, head_dim)``. The ComfyUI model definition the LoRA was trained
   through splits contiguously, ``(3, heads, head_dim)``. Applying ``lora_B`` unpermuted writes the
   q update onto the first 18.7 heads' q/k/v triplets and so on — silent, total corruption that
   presents as "the LoRA does nothing good". :func:`_permute_qkv_rows` fixes it.

The pruned lineage also **cannot accept the adaLN LoRA**: DeepBeepMeep replaced the
``[96768, 2688]`` per-block timestep projection with a ``[96768, 64]`` projection over a sampled
rank-64 curve, so the ``[16, 2688]`` ``lora_A`` has no input to consume. Those modules are reported
as skipped with the reason, never silently dropped. See :func:`plan` and the note in
``notes/TURBO_LORA_PROBE.md`` for what it would take to absorb them.
"""

from __future__ import annotations

import json
import struct
import time
from dataclasses import dataclass, field
from pathlib import Path

import mlx.core as mx
import mlx.nn as nn

LORA_A = ".lora_A.weight"
LORA_B = ".lora_B.weight"

# Modules whose fused output rows follow the attention head layout and therefore need remapping
# from the training lineage's (3, heads, head_dim) to this checkpoint's (heads, 3, head_dim).
QKV_SUFFIX = ".attn.qkv_proj"

# Set by `--lora-audit`: makes every wrapped layer record |lora_out| / |base_out| once.
AUDIT = False

# Set by `--lora-low-memory` (Remake's small-budget path only, chosen by h3_remake.small_budget):
# finish the add-on sum before the base output exists and take the audit in row slices. Same
# frames, a lower first-step peak, but one GPU wait per layer and about 15 per audited layer
# (first denoise step 183.9 s vs 171.7 s at 64 GB, w1-h3-remake runs r1b and r0). Off: the
# shipped order and audit, unchanged.
LOW_MEMORY = False


@dataclass
class ModuleReport:
    name: str
    status: str          # "applied" | "skipped"
    reason: str = ""
    rank: int = 0
    shape: tuple[int, ...] = ()


@dataclass
class LoRAReport:
    path: str
    scale: float
    mode: str
    applied: list[ModuleReport] = field(default_factory=list)
    skipped: list[ModuleReport] = field(default_factory=list)
    seconds: float = 0.0
    permuted_qkv: int = 0

    def summary(self) -> dict:
        by_reason: dict[str, int] = {}
        for m in self.skipped:
            by_reason[m.reason] = by_reason.get(m.reason, 0) + 1
        return {
            "path": self.path,
            "scale": self.scale,
            "mode": self.mode,
            "applied": len(self.applied),
            "skipped": len(self.skipped),
            "skipped_by_reason": by_reason,
            "qkv_rows_permuted": self.permuted_qkv,
            "seconds": round(self.seconds, 2),
        }

    def render(self) -> str:
        s = self.summary()
        lines = [
            f"LoRA {Path(self.path).name} scale {self.scale:g} mode {self.mode}: "
            f"{s['applied']} applied, {s['skipped']} skipped, "
            f"{self.permuted_qkv} qkv row-blocks re-ordered, {s['seconds']:.2f}s"
        ]
        for reason, count in sorted(s["skipped_by_reason"].items()):
            lines.append(f"  skipped {count}: {reason}")
        return "\n".join(lines)


def parse_spec(spec: str) -> tuple[Path, float]:
    """``PATH`` or ``PATH:SCALE`` -> ``(path, scale)``. Default scale 1.0 (alpha == rank)."""
    text = str(spec)
    path, _, tail = text.rpartition(":")
    if path and tail:
        try:
            return Path(path), float(tail)
        except ValueError:
            pass
    return Path(text), 1.0


# Redistributions for other runtimes namespace the DiT under their own wrapper. Stripping a known
# prefix is safe because the suffix still has to match a module in our tree to be applied at all.
KNOWN_PREFIXES = ("diffusion_model.", "transformer.", "model.diffusion_model.")


def load_pairs(path: str | Path) -> dict[str, tuple[mx.array, mx.array]]:
    """Read a LoRA safetensors into ``{module_name: (A, B)}``, A ``[r, in]``, B ``[out, r]``."""
    raw = mx.load(str(path))
    names = sorted({k[: -len(LORA_A)] for k in raw if k.endswith(LORA_A)})
    prefix = ""
    for candidate in sorted(KNOWN_PREFIXES, key=len, reverse=True):
        if names and all(n.startswith(candidate) for n in names):
            prefix = candidate
            break
    pairs: dict[str, tuple[mx.array, mx.array]] = {}
    for name in names:
        a, b = raw.get(name + LORA_A), raw.get(name + LORA_B)
        if a is None or b is None:
            continue
        pairs[name[len(prefix):]] = (a, b)
    return pairs


FC1_SUFFIX = ".mlp.fc1"


def file_layout(path: str | Path) -> str:
    """The layout a LoRA DECLARES, from its own safetensors metadata, or "".

    Kijai's conversions stamp ``converted_layout`` (e.g. ``comfyui_minimax_h3``)
    and spell the transformations out in ``conversion``:

        qkv block-diag fused (contiguous q|k|v); mlp.fc1 swiglu halves swapped

    Reading that beats assuming it. Files without metadata (most of CivitAI)
    return "" and fall back to the caller's defaults.
    """
    try:
        with open(path, "rb") as f:
            n = struct.unpack("<Q", f.read(8))[0]
            head = json.loads(f.read(n))
        return str((head.get("__metadata__") or {}).get("converted_layout") or "")
    except Exception:
        return ""


def _swap_fc1_halves(b: mx.array) -> mx.array:
    """``lora_B`` rows ``[value; gate]`` -> ``[gate; value]``.

    ``fc1`` is a fused SwiGLU projection and our ``FeedForward`` reads it as
    ``[gate; value]`` (dit.py). The ComfyUI definition stores the halves the
    other way round, so a ComfyUI-lineage LoRA applied verbatim puts the gate
    update on the value path and the value update on the gate path. The result
    still renders — it is a plausible-looking, quietly wrong MLP.

    Rows, not columns: ``lora_A`` addresses the INPUT (hidden_size), which both
    layouts agree on, so only ``B`` is reordered.
    """
    out = b.shape[0]
    half = out // 2
    return mx.concatenate([b[half:], b[:half]], axis=0)


def _permute_qkv_rows(b: mx.array, heads: int, head_dim: int) -> mx.array:
    """``lora_B`` rows ``(3, heads, head_dim)`` -> ``(heads, 3, head_dim)``.

    ``b`` is ``[3*heads*head_dim, rank]``; only the row axis is touched.
    """
    rank = b.shape[1]
    return b.reshape(3, heads, head_dim, rank).transpose(1, 0, 2, 3).reshape(3 * heads * head_dim, rank)


def _iter_targets(model) -> dict[str, tuple[nn.Module, str]]:
    """Every wrappable linear in the DiT, keyed by its checkpoint name."""
    targets: dict[str, tuple[nn.Module, str]] = {}
    for prefix, blocks in (("blocks", model.blocks), ("token_refiner.blocks", model.token_refiner.blocks)):
        for i, blk in enumerate(blocks):
            targets[f"{prefix}.{i}.attn.qkv_proj"] = (blk.attn, "qkv_proj")
            targets[f"{prefix}.{i}.attn.out_proj"] = (blk.attn, "out_proj")
            targets[f"{prefix}.{i}.mlp.fc1"] = (blk.mlp, "fc1")
            targets[f"{prefix}.{i}.mlp.fc2"] = (blk.mlp, "fc2")
    if hasattr(model, "video_patch_proj"):
        targets["video_patch_proj"] = (model, "video_patch_proj")
    if hasattr(model, "final_layer") and hasattr(model.final_layer, "video_out"):
        targets["final_layer.video_out"] = (model.final_layer, "video_out")
    return targets


# Adapter dtypes whose RANGE covers a bfloat16 activation. float16 does not: its max is 65504,
# while the DiT's MLP inputs (the SwiGLU product fc2 reads) routinely exceed that. An F16 file
# (ai-toolkit and kohya both save them) computed in its stored dtype turned `x.astype(float16)`
# into inf, the delta into inf/NaN, and the whole render into a flat black clip that still
# reported success (2026-09-17). Anything not listed is promoted to bfloat16 — the activation
# dtype, so the adapter costs exactly what a BF16 file costs.
RUNTIME_SAFE_DTYPES = (mx.bfloat16, mx.float32)


def runtime_adapter_dtype(t: mx.array) -> mx.array:
    """``t`` in a dtype the runtime delta can be computed in without overflowing."""
    return t if t.dtype in RUNTIME_SAFE_DTYPES else t.astype(mx.bfloat16)


def _audit_ratio(delta: mx.array, y: mx.array, rows: int = 2048) -> float:
    """``|delta| / |y|`` over every element, accumulated slice by slice in float32."""
    d2 = y2 = 0.0
    flat_d = delta.reshape(-1, delta.shape[-1])
    flat_y = y.reshape(-1, y.shape[-1])
    for s in range(0, flat_d.shape[0], rows):
        a = flat_d[s:s + rows].astype(mx.float32)
        b = flat_y[s:s + rows].astype(mx.float32)
        part = mx.stack([mx.sum(a * a), mx.sum(b * b)])
        mx.eval(part)
        d2 += float(part[0].item())
        y2 += float(part[1].item())
    return float((d2 ** 0.5) / (y2 ** 0.5)) if y2 > 0 else float("inf")


class LoRALinear(nn.Module):
    """``y = base(x) + scale * (x @ A^T) @ B^T``, the update kept out of the base weight.

    The low-rank product is evaluated at run time precisely because folding it into a bf16 weight
    rounds it away (see the module docstring). Cost is ~1.5 % of the linear's FLOPs at rank 64.
    """

    def __init__(self, base: nn.Module, a: mx.array, b: mx.array, scale: float,
                 source: str | None = None):
        super().__init__()
        self.base = base
        # One wrapper, N adapters. Stacking is a sum of independent low-rank
        # deltas on the same base output, so a second LoRA is appended here
        # rather than wrapped around the wrapper: nesting would hide the base's
        # quantization metadata (`scales`) from `plan()`, which then compares
        # the adapter against PACKED uint32 storage and skips every module —
        # the applied=0 failure documented in `plan`.
        self.lora_a = [runtime_adapter_dtype(a)]
        self.lora_b = [runtime_adapter_dtype(b)]
        self.lora_scales = [float(scale)]
        # Which file each stacked adapter came from, in the same order: lets one adapter be
        # switched off mid-run (re-voice drops the speed adapter, keeps a character LoRA).
        self.lora_sources = [source]
        self._audit_ratio: float | None = None

    @property
    def lora_scale(self) -> float:         # the first adapter's scale, for callers that predate stacking
        return self.lora_scales[0]

    @property
    def adapters(self) -> int:
        return len(self.lora_a)

    def add(self, a: mx.array, b: mx.array, scale: float, source: str | None = None) -> None:
        """Stack another adapter on the same base layer."""
        self.lora_a.append(runtime_adapter_dtype(a))
        self.lora_b.append(runtime_adapter_dtype(b))
        self.lora_scales.append(float(scale))
        self.lora_sources.append(source)

    @property
    def weight(self) -> mx.array:          # keeps `param_dtype()` working through the wrapper
        return self.base.weight

    def _delta(self, x: mx.array) -> mx.array | None:
        delta = None
        for a, b, scale in zip(self.lora_a, self.lora_b, self.lora_scales):
            if scale == 0.0:
                continue
            # The stored dtype is range-safe by construction (`runtime_adapter_dtype`).
            part = (x.astype(a.dtype) @ a.T) @ b.T.astype(a.dtype)
            if scale != 1.0:
                part = part * scale
            delta = part if delta is None else delta + part.astype(delta.dtype)
        return delta

    def __call__(self, x: mx.array) -> mx.array:
        if LOW_MEMORY:
            return self._call_low_memory(x)
        y = self.base(x)
        delta = self._delta(x)
        if delta is None:
            return y
        delta = delta.astype(y.dtype)
        if AUDIT and self._audit_ratio is None:
            # Weight-space size (3.4e-4 of |W|) does not tell us whether the update survives the
            # bf16 residual add — only the ratio on *real* activations does. Measured once, on the
            # first forward, then never again.
            self._audit_ratio = float(
                (mx.sqrt(mx.sum(delta.astype(mx.float32) ** 2))
                 / mx.sqrt(mx.sum(y.astype(mx.float32) ** 2))).item()
            )
        return y + delta

    def _call_low_memory(self, x: mx.array) -> mx.array:
        # The add-on sum is built and finished BEFORE the base output exists, then added as
        # ``delta + y`` (IEEE addition is commutative: the same bits as ``y + delta``). The shipped
        # order keeps the base output and every add-on's full-width part alive at once; at Remake's
        # 30,706 rows that was 1.5 to 1.9 GiB more per block (w1-h3-remake, 13 Dec 2026: same
        # output sha on real Q8 blocks 0 and 5 with both Remake add-ons).
        delta = self._delta(x)
        if delta is None:
            return self.base(x)
        mx.eval(delta)
        y = self.base(x)
        delta = delta.astype(y.dtype)
        if AUDIT and self._audit_ratio is None:
            # Summed over row slices in float32: the whole-tensor float32 copies of ``delta`` and
            # ``y`` the shipped audit makes were the largest thing in Remake's first step
            # (w1-h3-remake, 13 Dec 2026). Read-only: the render never sees the ratio.
            self._audit_ratio = _audit_ratio(delta, y)
        return delta + y


def plan(
    model,
    pairs: dict[str, tuple[mx.array, mx.array]],
    *,
    permute_qkv: bool = False,
    swap_fc1: bool = False,
) -> tuple[dict, list[ModuleReport]]:
    """Split the LoRA into what this checkpoint can take and what it cannot, with reasons.

MEASURED 2026-08-15 — both transforms default OFF, because the files we
    actually load are already in this checkpoint's layout.

    The same adapter exists in two places: our own repack
    (``lightx2v_v1.0_768p_ourlayout``) and Kijai's rank-resized conversion,
    whose metadata declares ``converted_layout: comfyui_minimax_h3``. Comparing
    the effective delta ``B @ A`` module by module between them:

        qkv_proj   as-is +0.975   permuted +0.012
        mlp.fc1    as-is +0.962   swapped  +0.002
        out_proj   as-is +0.968   (no transform involved)
        fc2        as-is +0.962   (no transform involved)

    +0.012 is orthogonal. Applying the permute does not translate the adapter
    into our layout, it rotates it into something that is not the adapter —
    and it had been running unconditionally on every H3 LoRA, our shipped
    Turbo adapter included. The render-level effect is subtle (the delta is
    ~1% of base, so a wrong 1% still looks like a plausible clip) which is
    exactly why it survived: nothing ever looked broken.

    Both flags stay as opt-in triage for a file that genuinely needs them."""
    targets = _iter_targets(model)
    applicable: dict[str, tuple[nn.Module, str, mx.array, mx.array]] = {}
    skipped: list[ModuleReport] = []
    heads, head_dim = model.config.num_attention_heads, model.config.attention_head_dim

    for name, (a, b) in pairs.items():
        rank = int(a.shape[0])
        if name not in targets:
            if name.endswith("adaln_proj.linear"):
                reason = (
                    f"adaLN projection: this checkpoint is the pruned lineage "
                    f"(adaln input dim {model.config.time_embed_dim}, LoRA expects {a.shape[1]})"
                )
            else:
                reason = "no matching module in the port's tree"
            skipped.append(ModuleReport(name, "skipped", reason, rank, tuple(b.shape)))
            continue
        parent, attr = targets[name]
        base = getattr(parent, attr)
        if isinstance(base, LoRALinear):
            base = base.base          # an adapter is already attached: inspect the layer under it
        # QuantizedLinear stores PACKED uint32 rows: weight is (out, in*bits/32),
        # and comparing a LoRA's logical dims against packed storage skipped all
        # 208 modules on the Q8 DiT — silently, with the render still "working"
        # (caught 2026-08-10 by the CivitAI validation render: applied=0). The
        # logical width lives in the quantization metadata: scales is
        # (out, in/group_size), so in = scales.shape[1] * group_size.
        out_dim = int(base.weight.shape[0])
        scales = getattr(base, "scales", None)
        if scales is not None:
            in_dim = int(scales.shape[1]) * int(getattr(base, "group_size", 64))
        else:
            in_dim = int(base.weight.shape[1])
        if int(a.shape[1]) != in_dim or int(b.shape[0]) != out_dim:
            skipped.append(ModuleReport(
                name, "skipped",
                f"shape mismatch: base [{out_dim}, {in_dim}] vs B[{b.shape[0]}] A[{a.shape[1]}]",
                rank, tuple(b.shape)))
            continue
        if permute_qkv and name.endswith(QKV_SUFFIX):
            b = _permute_qkv_rows(b, heads, head_dim)
        if swap_fc1 and name.endswith(FC1_SUFFIX):
            b = _swap_fc1_halves(b)
        applicable[name] = (parent, attr, a, b)
    return applicable, skipped


def apply_lora(
    model,
    path: str | Path,
    scale: float = 1.0,
    mode: str = "runtime",
    verbose: bool = True,
    permute_qkv: bool = False,
    swap_fc1: bool = False,
) -> LoRAReport:
    """Attach (``runtime``) or merge (``fuse``) a LoRA onto a loaded DiT.

    ``scale = 0.0`` is a strict no-op in both modes: ``runtime`` short-circuits the delta and
    ``fuse`` skips the write, so a zero-scale render is bit-identical to no ``--lora`` at all.
    """
    if mode not in {"runtime", "fuse"}:
        raise ValueError(f"lora mode must be 'runtime' or 'fuse', got {mode!r}")
    started = time.perf_counter()
    pairs = load_pairs(path)
    applicable, skipped = plan(model, pairs, permute_qkv=permute_qkv, swap_fc1=swap_fc1)
    report = LoRAReport(path=str(path), scale=float(scale), mode=mode, skipped=skipped)

    for name, (parent, attr, a, b) in applicable.items():
        base = getattr(parent, attr)
        if permute_qkv and name.endswith(QKV_SUFFIX):
            report.permuted_qkv += 1
        if mode == "runtime":
            if isinstance(base, LoRALinear):
                base.add(a, b, scale, source=str(path))
            else:
                setattr(parent, attr, LoRALinear(base, a, b, scale, source=str(path)))
        elif isinstance(base, LoRALinear):
            skipped.append(ModuleReport(
                name, "skipped",
                "fuse mode cannot merge under a runtime adapter — stack in runtime mode",
                int(a.shape[0]), tuple(b.shape)))
            continue
        elif getattr(base, "scales", None) is not None:
            # Fusing into a QuantizedLinear would add a bf16 delta to PACKED
            # uint32 storage — silent weight corruption, not a merge. Runtime
            # mode is the correct spelling on a quantized DiT (LoRALinear
            # delegates to the wrapped layer, so packing never matters).
            skipped.append(ModuleReport(
                name, "skipped",
                "fuse mode cannot merge into a quantized layer — use runtime mode",
                int(a.shape[0]), tuple(b.shape)))
            continue
        elif scale != 0.0:
            # The merge itself is exact in float32; the loss is the single rounding back to the
            # base dtype, which is the whole point of the `fuse` control arm.
            w = base.weight
            merged = (w.astype(mx.float32) + (b.astype(mx.float32) @ a.astype(mx.float32)) * scale)
            base.weight = merged.astype(w.dtype)
            mx.eval(base.weight)
            del w, merged
        report.applied.append(ModuleReport(name, "applied", "", int(a.shape[0]), tuple(b.shape)))

    if mode == "fuse":
        mx.clear_cache()
    report.seconds = time.perf_counter() - started
    if verbose:
        print(report.render(), flush=True)
        for m in skipped[:2]:
            print(f"  e.g. {m.name}: {m.reason}", flush=True)
    return report


# ---------------------------------------------------------------------------------------------
# adaLN absorption
#
# The 51 adaLN modules cannot be wrapped — the pruned checkpoint's projection reads a 64-d curve,
# not the 2688-d timestep embedding their `lora_A` expects. They can still be applied *exactly*,
# because what they contribute depends on the timestep alone:
#
#     dM_b(t) = B_b @ (A_b @ silu(temb(t)))
#
# and the AdaLN table is already precomputed per distinct timestep. Feeding it needs the upstream
# `time_embedder`, which `scripts/fetch_time_embedder.py` range-fetches (63 MB of a 66 GB release)
# and `scripts/verify_time_embedder.py` proves is the right one: the recovered silu(temb) explains
# DeepBeepMeep's published `adaln_t_table` to a residual of 4e-12, against 1.8e-4 for the bare
# sinusoid and 4.7e-4 for shuffled weights.
# ---------------------------------------------------------------------------------------------

ADALN_SUFFIX = "adaln_proj.linear"


def _sinusoid(t: mx.array, dim: int = 256, max_period: float = 10000.0) -> mx.array:
    """The port's own ``timestep_embedding`` (flip_sin_to_cos), duplicated to avoid a cycle."""
    import math

    half = dim // 2
    exponent = -math.log(max_period) * mx.arange(half, dtype=mx.float32) / half
    emb = t.astype(mx.float32)[:, None] * mx.exp(exponent)[None, :]
    return mx.concatenate([mx.cos(emb), mx.sin(emb)], axis=-1)


def silu_temb(timesteps: mx.array, embedder_path: str | Path) -> mx.array:
    """``silu(time_embedder(sinusoid(t)))`` — the 2688-d vector the adaLN LoRA consumes."""
    w = mx.load(str(embedder_path))
    h = nn.silu(_sinusoid(timesteps) @ w["time_embedder.proj_in.weight"].T
                + w["time_embedder.proj_in.bias"])
    temb = h @ w["time_embedder.proj_out.weight"].T + w["time_embedder.proj_out.bias"]
    return nn.silu(temb.astype(mx.float32))


def apply_loras(model, specs, mode: str = "runtime", verbose: bool = True, **kw) -> list:
    """Apply several ``(path, scale)`` adapters in order. Runtime mode stacks
    them on the same base layers; every adapter gets its own report."""
    return [apply_lora(model, path, scale, mode=mode, verbose=verbose, **kw) for path, scale in specs]


def absorb_adaln_lora(
    dit,
    cache,
    path: str | Path,
    embedder_path: str | Path,
    scale: float = 1.0,
    verbose: bool = True,
) -> dict:
    """Add the adaLN LoRA's timestep-dependent delta into a built :class:`ModulationCache`.

    Mutates ``cache.tables`` (and the final layer's projection) in place. Returns a report that
    includes the *measured* size of the delta against the modulation it corrects — the number that
    says whether the correction survives the table's bfloat16 storage at all.
    """
    if scale == 0.0:
        return {"blocks": 0, "final": False, "scale": 0.0}
    pairs = load_pairs(path)
    adaln = {k: v for k, v in pairs.items() if k.endswith(ADALN_SUFFIX)}
    if not adaln:
        if verbose:
            print("adaLN LoRA: this file carries no adaln_proj pairs — nothing to absorb. "
                  "(Re-distributions converted for pruned runtimes drop them.)", flush=True)
        return {"blocks": 0, "final": False, "scale": scale, "reason": "no adaln pairs in file"}

    hidden = dit.config.hidden_size
    st = silu_temb(cache.timesteps, embedder_path)          # (T, 2688) float32
    rel_num = rel_den = 0.0
    applied = 0

    for index in range(len(dit.blocks)):
        key = f"blocks.{index}.{ADALN_SUFFIX}"
        if key not in adaln:
            continue
        a, b = adaln[key]
        delta = ((st @ a.astype(mx.float32).T) @ b.astype(mx.float32).T) * scale   # (T, 96768)
        delta = delta.reshape(-1, 6 * hidden)                                      # (T*3, 32256)
        table = cache.tables[index]
        merged = []
        for i, part in enumerate(table):
            piece = delta[:, i * hidden : (i + 1) * hidden]
            rel_num += float(mx.sum(piece.astype(mx.float32) ** 2).item())
            rel_den += float(mx.sum(part.astype(mx.float32) ** 2).item())
            merged.append((part.astype(mx.float32) + piece).astype(part.dtype))
        cache.tables[index] = tuple(merged)
        mx.eval(cache.tables[index])
        del delta, merged
        applied += 1

    final_key = f"final_layer.{ADALN_SUFFIX}"
    final = False
    if final_key in adaln:
        a, b = adaln[final_key]
        # The final layer re-projects every forward instead of reading a table, so the delta is
        # parked on the module and added inside `FinalLayer.norm_out`.
        final_delta = ((st @ a.astype(mx.float32).T) @ b.astype(mx.float32).T) * scale
        previous = getattr(dit.final_layer.adaln_proj, "lora_delta", None)
        if previous is not None:
            final_delta = previous + final_delta     # a second adaLN LoRA adds to the first, not over it
        dit.final_layer.adaln_proj.lora_delta = final_delta
        mx.eval(dit.final_layer.adaln_proj.lora_delta)
        final = True

    mx.clear_cache()
    ratio = (rel_num / rel_den) ** 0.5 if rel_den else float("nan")
    report = {"blocks": applied, "final": final, "scale": float(scale),
              "delta_over_modulation": ratio, "timesteps": int(cache.num_timesteps)}
    if verbose:
        print(f"adaLN LoRA absorbed into the modulation cache: {applied} blocks"
              f"{' + final layer' if final else ''}, |dM|/|M| = {ratio:.3e} "
              f"(bf16 table ULP is 3.9e-3)", flush=True)
    return report


def audit_output_scale(model, limit: int = 6) -> list[tuple[str, float]]:
    """Ratio ``|lora_out| / |base_out|`` recorded by wrapped layers, if auditing was enabled."""
    out = []
    for name, (parent, attr) in _iter_targets(model).items():
        layer = getattr(parent, attr)
        ratio = getattr(layer, "_audit_ratio", None)
        if ratio is not None:
            out.append((name, float(ratio)))
    return out[:limit] if limit else out
