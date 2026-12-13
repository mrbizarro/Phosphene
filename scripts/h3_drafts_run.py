#!/usr/bin/env python3
"""Run the installed H3 runner as one of the two Pro drafts (Fast draft, Ultra-fast draft).

Usage (the Studio's draft lane):
    <h3 venv python> scripts/h3_drafts_run.py <h3 checkout> --draft-adapter A --draft-time-table T
        --draft-steps 2 <runner arguments...>

The drafts run a two-step add-on on the same H3 model and decode the pixels with the add-on's own
small decoder instead of the video decoder. This wrapper attaches both for this process only; the
engine checkout is not changed, so the installed engine stays exactly the pinned one (same as the
References and Restyle wrappers). The add-on's loader and decoder live beside this file in
`h3_drafts_lib/` and are loaded by path, never ahead of the engine's own modules.

Refused here, before any model loads: References pictures, the tiny draft decoder and the live
preview (the add-on comes out posterised through the tiny decoder), extend/video-to-audio,
Clean up sound and other samplers. Studio selects streamed drafts with --stream-dit.
"""
from __future__ import annotations

import argparse
import importlib.util
import runpy
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
LIB = os.path.join(HERE, "h3_drafts_lib")
ram_limit = runpy.run_path(os.path.join(HERE, "..", "ram_limits.py"))["ram_limit"]

# Runner flags the drafts cannot run with, and the plain reason (shown in the Studio log).
REFUSED = (
    ("--reference", "the drafts do not take References pictures"),
    ("--draft-decode", "the drafts use their own decoder"),
    ("--live-preview", "the drafts have no live preview"),
    ("--extend-from", "the drafts make one new clip"),
    ("--video-to-audio", "the drafts make one new clip"),
    ("--revoice-steps", "Clean up sound does not run on a draft"),
    ("--pika-flex", "the drafts run their own sampler"),
    ("--sigma-subset", "the drafts set their own schedule"),
    ("--sigma-knots", "the drafts set their own schedule"),
    ("--lora-adaln", "the drafts replace the AdaLN path"),
    ("--stream-dit", "the drafts need the model in memory (not the low-memory streamed mode)"),
    ("--draft-cache-dir", "the drafts do not keep a draft cache"),
    ("--low-memory", "the drafts need the model in memory (not the low-memory mode)"),
    ("--save-stage-a", "the drafts do not keep a finishing cache"),
)


def pop_flag(argv: list[str], flag: str) -> str | None:
    if flag not in argv:
        return None
    i = argv.index(flag)
    if i + 1 >= len(argv):
        raise SystemExit(f"{flag} needs a value")
    val = argv[i + 1]
    del argv[i:i + 2]
    return val


def refusal(argv: list[str], *, allow_stream: bool = False) -> str | None:
    """The first reason these runner arguments cannot run as a draft, or None. Pure, testable."""
    # Preserve resident argument handling, including --low-memory=value.
    argv = [part for arg in argv for part in
            (arg.split("=", 1) if (allow_stream and arg.startswith("--")) or
             arg.startswith("--low-memory=") else [arg])]
    for flag, why in REFUSED:
        if allow_stream and flag in ("--stream-dit", "--low-memory"):
            continue
        if flag in argv:
            if flag in ("--live-preview", "--low-memory"):
                if all(argv[i + 1:i + 2] == ["off"] for i, arg in enumerate(argv) if arg == flag):
                    continue
            return f"{flag}: {why}"
    if "--sampler" in argv:
        i = argv.index("--sampler")
        if i + 1 < len(argv) and argv[i + 1] != "euler":
            return "--sampler: the drafts run their own sampler"
    return None


def stream_argv(argv, adapter, full_weight_blocks):
    """Enable streaming only for an explicit runner request from Studio or the test override."""
    parser = argparse.ArgumentParser(add_help=False, allow_abbrev=False)
    parser.add_argument("--stream-dit", action="store_true")
    parser.add_argument("--low-memory", choices=("off", "on", "auto"), default="off")
    parser.add_argument("--dit-resident")
    opts, rest = parser.parse_known_args(argv)
    if not opts.stream_dit and opts.low_memory == "off":
        return argv, False
    if opts.dit_resident not in (None, "none"):
        parser.error("the draft add-on determines --dit-resident")
    if "--stream-vae-decoder" in rest:
        parser.error("the drafts use their own decoder")
    blocks = sorted(full_weight_blocks(adapter))
    policy = ",".join(f"blocks:{block}" for block in blocks) or "none"
    # Force the low-memory plan even when auto on a roomy host would choose resident.
    return rest + ["--low-memory", "on", "--stream-dit", "--stream-text-encoder",
                   "--dit-resident", policy], True


# Five-second Q8 I2V process peaks, rounded up, from the 12 Dec 2026 RAM rig
# (simulated 16 and 24 GB Macs, streamed: Fast 7.96 GiB, Ultra-fast 7.58 GiB).
FAST_PROCESS_GIB = ram_limit("h3.draft_fast_peak")
ULTRA_PROCESS_GIB = ram_limit("h3.draft_ultra_peak")
DRAFT_MARGIN_GIB = ram_limit("h3.draft_margin")
DRAFT_BLOCKS_GIB = ram_limit("h3.draft_blocks")
# Fast decode phase in the accompanying ramc-fast-24gb/metrics.json.
DRAFT_DECODE_GIB = ram_limit("h3.draft_decode")
RIG_FRAMES = 124


def recorded_peak_gib(width, height):
    return ULTRA_PROCESS_GIB if sorted((width, height)) == [288, 512] else FAST_PROCESS_GIB


def install_stream_plan(memory_plan):
    estimate_base = memory_plan.estimate

    def estimate(sizes, rows, width, height, *, lowmem, frames=None, **kwargs):
        passes = estimate_base(sizes, rows, width, height, lowmem=lowmem, frames=frames, **kwargs)
        if lowmem:
            # The planner passes window frames × window count, including frames held
            # for stitching. Scale the measured base linearly above 124 frames and
            # retain the entire five-second floor for shorter requests.
            scale = max(1.0, (frames or RIG_FRAMES) / RIG_FRAMES)
            process_peak = recorded_peak_gib(width, height)
            passes["denoise"] = round(passes["denoise"] + DRAFT_BLOCKS_GIB, 2)
            passes["decode"] = DRAFT_DECODE_GIB * scale
            # Keep the process measurement distinct from the MLX phase estimates.
            passes["making the clip"] = process_peak * scale + DRAFT_MARGIN_GIB
        return passes

    # Install before choose()/admit() so --admission-only and render price the same passes.
    memory_plan.estimate = estimate

    # The stock planner can select a streamed full VAE. Its loader bypasses the
    # draft decoder hook. Keep admission and cache settings, route decode through
    # the wrapper. The DiT stream flag selects encoder-only loading for keyframes.
    original = memory_plan.plan_for_request

    def plan_for_request(args, *a, **kw):
        plan = original(args, *a, **kw)
        args.stream_vae_decoder = False
        plan["stream_vae_decoder"] = False
        plan["draft_decoder"] = True
        plan["draft_resident_blocks_gib"] = DRAFT_BLOCKS_GIB
        return plan

    memory_plan.plan_for_request = plan_for_request


def _load(name: str, path: str):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


def install(
    g,
    adapter: str,
    time_table: str,
    steps: int,
    pih3,
    dwd,
    *,
    max_raw_t: float | None = None,
    final_scale: float = 0.6,
    streaming: bool = False,
) -> dict:
    """Patch the loaded runner module `g` for one draft render. Returns the shared state (tests)."""
    import mlx.core as mx

    state: dict = {"features": None, "video_indices": None, "dwd_wb": None, "report": None,
                   "decoded_with": None}

    def build_schedules(points, config, subset=None, *, knots=None, sampler="euler", seed=0):
        v = g.MiniMaxH3Scheduler(shift=config.sigma_shift_video)
        a = g.MiniMaxH3Scheduler(shift=config.sigma_shift_audio)
        v.set_timesteps(sigmas=pih3.pih3_sigmas(
            steps, config.sigma_shift_video, final_step_size_scale=final_scale, max_raw_t=max_raw_t))
        a.set_timesteps(sigmas=pih3.pih3_sigmas(
            steps, config.sigma_shift_audio, final_step_size_scale=final_scale, max_raw_t=max_raw_t))
        return v, a

    base_cache = g.ModulationCache

    class DraftModulationCache(base_cache):
        @classmethod
        def build(cls, dit, timestep_table, dtype=mx.bfloat16):
            cache, dwd_wb, report = pih3.apply_pih3_adapter(
                dit, adapter, time_table, timestep_table, scale=1.0, dtype=dtype)
            if dwd_wb is None:
                raise RuntimeError("the draft add-on file has no pixel decoder (wrong file?)")
            state["dwd_wb"], state["report"] = dwd_wb, report
            orig_pack = dit.pack_inputs
            orig_norm_out = dit.final_layer.norm_out

            def pack_inputs(*a, **k):
                # video_indices is the 8th positional argument of pack_inputs
                state["video_indices"] = a[7] if len(a) > 7 else k.get("video_indices")
                return orig_pack(*a, **k)

            def norm_out(x, temb, ts_idx):
                # Every forward overwrites it, so what is kept is the LAST forward's: the one the
                # pixel decoder was trained on.
                vid = state["video_indices"]
                feats = dwd.dwd_modulate(x[:, vid, :], temb, ts_idx[vid], *state["dwd_wb"])
                feats = feats.astype(mx.bfloat16)
                mx.eval(feats)
                state["features"] = feats
                return orig_norm_out(x, temb, ts_idx)

            dit.pack_inputs = pack_inputs
            dit.final_layer.norm_out = norm_out
            return cache

    orig_load_vae = g.load_compact_video_vae
    orig_decode = g.decode_video

    def load_compact_video_vae(path):
        # Encodes (the first frame) run before the denoise and keep the real video VAE; once the
        # denoise has left its features, the decode loads the add-on's own pixel decoder instead.
        if state["features"] is None:
            if streaming:
                raise RuntimeError("missing final draft features for the pixel decoder")
            return orig_load_vae(path)
        print("[h3-drafts] decoding with the draft's own pixel decoder", flush=True)
        model = dwd.CleanSolH3DWDDecoder(adapter, dtype=mx.bfloat16)
        if streaming:
            # The runner checks this on decode errors. DWD has no VAE tile retry.
            model.decode_batch = 1
        return model

    def decode_video(model, rows, frames, latent_frames, latent_h, latent_w, patch):
        if not isinstance(model, dwd.CleanSolH3DWDDecoder):
            return orig_decode(model, rows, frames, latent_frames, latent_h, latent_w, patch)
        feats = state["features"]
        if feats is None:
            raise RuntimeError("the draft's features were not captured on the last step")
        pt, ph, pw = patch
        grid = (latent_frames // pt, latent_h // ph, latent_w // pw)
        n_gen = grid[0] * grid[1] * grid[2]
        try:
            video = model.decode(feats[:, -n_gen:, :], grid, target_frames=frames)
        finally:
            state["features"] = None
        state["decoded_with"] = "draft"
        return video

    g.build_schedules = build_schedules
    g.ModulationCache = DraftModulationCache
    g.load_compact_video_vae = load_compact_video_vae
    g.decode_video = decode_video
    return state


def main() -> int:
    if len(sys.argv) < 3:
        raise SystemExit("usage: h3_drafts_run.py <h3 checkout> --draft-adapter A "
                         "--draft-time-table T --draft-steps 2 <runner args...>")
    engine = sys.argv[1]
    argv = sys.argv[2:]
    adapter = pop_flag(argv, "--draft-adapter")
    table = pop_flag(argv, "--draft-time-table")
    steps = int(pop_flag(argv, "--draft-steps") or 2)
    raw_max_t = pop_flag(argv, "--draft-max-raw-t")
    raw_final_scale = pop_flag(argv, "--draft-final-scale")
    max_raw_t = float(raw_max_t) if raw_max_t is not None else None
    final_scale = float(raw_final_scale) if raw_final_scale is not None else 0.6
    if not adapter or not os.path.isfile(adapter):
        raise SystemExit(f"[h3-drafts] the draft add-on file is missing: {adapter}")
    if not table or not os.path.isfile(table):
        raise SystemExit(f"[h3-drafts] the draft time curve file is missing: {table}")
    override = os.environ.get("H3_DRAFTS_STREAM")
    allow_stream = override == "1" or (override != "0" and "--stream-dit" in argv)
    why = refusal(argv, allow_stream=allow_stream)
    if why:
        raise SystemExit(f"[h3-drafts] cannot run as a draft: {why}")
    # The runner counts sigma points: K forwards = K + 1 points. Whatever the caller passed, the
    # add-on's own count wins.
    pop_flag(argv, "--steps")
    argv = ["--steps", str(steps + 1)] + argv

    # Neither the Studio's root nor its scripts/ folder may shadow the engine's modules.
    root = os.path.dirname(HERE)
    sys.path[:] = [x for x in sys.path if os.path.abspath(x or os.curdir) not in (root, HERE)]
    sys.path.insert(0, os.path.join(engine, "scripts"))
    sys.path.insert(0, engine)
    os.chdir(engine)
    pih3 = _load("h3_drafts_pih3", os.path.join(LIB, "pih3_adapter.py"))
    dwd = _load("h3_drafts_dwd", os.path.join(LIB, "dwd_head.py"))
    import generate_staged as g

    streaming = False
    if allow_stream:
        argv, streaming = stream_argv(argv, adapter, pih3.pih3_full_weight_blocks)
    if streaming:
        from minimax_h3_mlx import memory_plan

        install_stream_plan(memory_plan)
    install(g, adapter, table, steps, pih3, dwd, max_raw_t=max_raw_t, final_scale=final_scale,
            streaming=streaming)
    print("[h3-drafts] starting draft render", flush=True)
    sys.argv = [os.path.join(engine, "scripts", "generate_staged.py")] + argv
    return int(g.main() or 0)


if __name__ == "__main__":
    raise SystemExit(main())
