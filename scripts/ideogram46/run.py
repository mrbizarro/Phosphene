#!/usr/bin/env python3
"""Phosphene CLI runner for Ideogram 4.6 Dev (single image or multi-seed batch).

Progress protocol (stdout, flushed):
    [ideogram46] stage <name>
    [ideogram46] step <i/N> (<s/step>)
    [mlx] <stage>: peak <X> GiB · active <Y> GiB · cache <Z> GiB
    [ideogram46] done <seconds> <path>
    [ideogram46] error <message>

Exit codes: 0 ok · 2 bad input · 130 stopped · 1 other.
"""
from __future__ import annotations

from ram_limits import ram_limit
import argparse
import gc
import json
import os
import signal
import subprocess
import sys
import time
from pathlib import Path

import mlx.core as mx
from PIL import Image

import image_cache_policy
from . import RUNNER_VERSION, pins
from .magic_prompt import expand_prompt_local
from .models import Ideogram46Engine, ULTRA_4K_CACHE_FLUSH_PIXELS, hash_reference_image
from .weights import detect_checkpoint_layout

# Provisional thresholds for `--low-memory auto` on MLX Q4 vs FP8/BF16.
# Updated directly from Phase C Fit Pass + RAM rig measured peaks.
AUTO_FULL_MAX_RAM_GB_MLX4 = ram_limit("ideogram.full")
AUTO_LLM_MAX_RAM_GB_MLX4 = ram_limit("ideogram.text")
AUTO_FULL_MAX_RAM_GB_FP8 = ram_limit("ideogram.fp8_full")
AUTO_LLM_MAX_RAM_GB_FP8 = ram_limit("ideogram.fp8_text")


def _say(*parts: object) -> None:
    print("[ideogram46]", *parts, flush=True)


def _emit_mlx_stage(stage: str) -> dict[str, float]:
    peak = mx.get_peak_memory() / (1024 ** 3)
    active = mx.get_active_memory() / (1024 ** 3)
    cache = mx.get_cache_memory() / (1024 ** 3)
    print(
        f"[mlx] {stage}: peak {peak:.2f} GiB · active {active:.2f} GiB · cache {cache:.2f} GiB",
        flush=True,
    )
    return {"peak_gib": round(peak, 3), "active_gib": round(active, 3), "cache_gib": round(cache, 3)}


def _system_ram_gb() -> float:
    env = (
        os.environ.get("IDEOGRAM46_SIMULATE_RAM_GB")
        or os.environ.get("PHOSPHENE_TEST_RAM_GB")
        or os.environ.get("H3_SIMULATE_RAM_GB")
    )
    if env:
        try:
            return float(env)
        except ValueError:
            pass
    try:
        out = subprocess.check_output(["sysctl", "-n", "hw.memsize"], text=True).strip()
        return int(out) / (1024 ** 3)
    except Exception:
        return 32.0


def choose_low_memory_mode(
    requested: str,
    ram_gb: float,
    width: int,
    height: int,
    *,
    layout_kind: str = "mlx_q4",
) -> str:
    req = (requested or "auto").strip().lower()
    if req in ("off", "llm", "full"):
        return req
    is_q4 = layout_kind == "mlx_q4"
    full_floor = AUTO_FULL_MAX_RAM_GB_MLX4 if is_q4 else AUTO_FULL_MAX_RAM_GB_FP8
    llm_floor = AUTO_LLM_MAX_RAM_GB_MLX4 if is_q4 else AUTO_LLM_MAX_RAM_GB_FP8
    # Measured on Phase C RAM rig (9 Dec 2026):
    #   ramc-i46-std-16gb-abc (full):  3.98 GiB proc / 1.86 GiB MLX -> fits 16 GB (+6.02 GiB spare)
    #   ramc-i46-high-16gb-abc (full): 4.06 GiB proc / 2.16 GiB MLX -> fits 16 GB (+5.94 GiB spare)
    #   ramc-i46-4k-24gb-abc (full):   6.59 GiB proc / 4.56 GiB MLX -> fits 24 GB (+11.41 GiB spare)
    #   ramc-i46-std-24gb-abc (llm):   6.76 GiB proc / 5.69 GiB MLX -> fits 24 GB (+11.24 GiB spare)
    if ram_gb <= full_floor or (width * height > 4_000_000 and ram_gb < ram_limit("ideogram.ultra_resident")):
        return "full"
    if ram_gb <= llm_floor:
        return "llm"
    # Resident encoder (freed before transformer) + resident transformer fits cleanly
    return "off"


def _apply_memory_caps(memory_gb: float | None, wired_gb: float | None) -> None:
    if memory_gb is not None and memory_gb > 0:
        limit_bytes = int(memory_gb * (1024 ** 3))
        if hasattr(mx, "set_memory_limit"):
            mx.set_memory_limit(limit_bytes)
        if hasattr(mx, "set_cache_limit"):
            mx.set_cache_limit(min(limit_bytes // 4, 2 * (1024 ** 3)))
    if wired_gb is not None and wired_gb > 0 and hasattr(mx, "set_wired_limit"):
        try:
            mx.set_wired_limit(int(wired_gb * (1024 ** 3)))
        except Exception:
            pass


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    ap = argparse.ArgumentParser(description="Phosphene Ideogram 4.6 Dev MLX runner.")
    ap.add_argument("--model", type=Path, required=True, help="Directory holding Ideogram 4.6 weights")
    ap.add_argument("--prompt", default="", help="Prompt text (natural language or JSON caption)")
    ap.add_argument("--prompt-file", type=Path, help="Read UTF-8 prompt from file")
    ap.add_argument("--out", type=Path, default=None, help="Output PNG path (single image)")
    ap.add_argument("--outs", default="", help="Comma-separated output PNG paths (multi-seed batch)")
    ap.add_argument("--tier", default="standard", choices=("standard", "high", "ultra"))
    ap.add_argument("--aspect", default="1:1", help="Aspect ratio (match, 1:1, 16:9, 9:16, 4:3, 3:4, 3:2, 2:3, 21:9, up to 6:1)")
    ap.add_argument("--width", type=int, default=None, help="Explicit width (multiple of 16)")
    ap.add_argument("--height", type=int, default=None, help="Explicit height (multiple of 16)")
    ap.add_argument(
        "--input-image",
        dest="input_images",
        action="append",
        type=Path,
        default=[],
        help="Reference picture path for editing (repeatable for multi-reference)",
    )
    ap.add_argument("--steps", type=int, default=pins.DEFAULT_STEPS)
    ap.add_argument("--mu", type=float, default=pins.DEFAULT_MU)
    ap.add_argument("--std", type=float, default=pins.DEFAULT_STD)
    ap.add_argument("--alpha", type=float, default=pins.DEFAULT_ALPHA)
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--seeds", default="", help="Comma-separated seeds sharing one text encoding")
    ap.add_argument("--magic-prompt", dest="magic_prompt", action="store_true", default=False)
    ap.add_argument("--no-magic-prompt", dest="magic_prompt", action="store_false")
    ap.add_argument("--magic-prompt-only", action="store_true", default=False, help="Expand prompt only and print JSON")
    ap.add_argument("--snapback", dest="snapback", action="store_true", default=True)
    ap.add_argument("--no-snapback", dest="snapback", action="store_false")
    ap.add_argument("--warn-on-caption-issues", action="store_true", default=False)
    ap.add_argument("--quantize-bits", type=int, default=None, choices=(4, 8))
    ap.add_argument("--low-memory", default="auto", choices=("auto", "off", "llm", "full"))
    ap.add_argument("--fast-kernels", dest="fast_kernels", action="store_true", default=True)
    ap.add_argument("--no-fast-kernels", dest="fast_kernels", action="store_false")
    ap.add_argument("--fast-rope", dest="fast_rope", action="store_true", default=False)
    ap.add_argument("--no-fast-rope", dest="fast_rope", action="store_false")
    ap.add_argument("--compile-blocks", dest="compile_blocks", action="store_true", default=False)
    ap.add_argument("--no-compile-blocks", dest="compile_blocks", action="store_false")
    ap.add_argument("--vae-tiling", default="auto", choices=("auto", "on", "off"))
    ap.add_argument("--vae-tile-size", type=int, default=1024)
    ap.add_argument("--vae-tile-overlap", type=int, default=256)
    ap.add_argument("--chunked-vae", dest="chunked_vae", action="store_true", default=True)
    ap.add_argument("--no-chunked-vae", dest="chunked_vae", action="store_false")
    ap.add_argument("--prompt-cache", dest="prompt_cache", action="store_true", default=True)
    ap.add_argument("--no-prompt-cache", dest="prompt_cache", action="store_false")
    ap.add_argument("--ref-cache", dest="ref_cache", action="store_true", default=True)
    ap.add_argument("--no-ref-cache", dest="ref_cache", action="store_false")
    ap.add_argument("--cache-dir", type=Path, default=None, help="Optional disk cache dir for prompt/ref embeddings")
    ap.add_argument("--memory-gb", type=float, default=None)
    ap.add_argument("--wired-gb", type=float, default=None)
    ap.add_argument("--metrics", type=Path, default=None, help="Optional JSON metrics output path")
    return ap.parse_args(argv)


def _resolve_batch(args: argparse.Namespace) -> tuple[list[int], list[Path]]:
    if args.seeds.strip():
        seeds = [int(s.strip()) for s in args.seeds.split(",") if s.strip()]
    else:
        seeds = [int(args.seed)]

    if args.outs.strip():
        outs = [Path(p.strip()) for p in args.outs.split(",") if p.strip()]
    elif args.out is not None:
        if len(seeds) == 1:
            outs = [args.out]
        else:
            stem, suf = args.out.stem, args.out.suffix or ".png"
            outs = [args.out.with_name(f"{stem}_{i:02d}{suf}") for i in range(len(seeds))]
    else:
        raise ValueError("Pass --out or --outs.")

    if len(outs) != len(seeds):
        raise ValueError(f"--outs count ({len(outs)}) must match --seeds count ({len(seeds)}).")
    return seeds, outs


def main(argv: list[str] | None = None) -> int:
    def _handle_signal(signum, _frame):
        _say("stopped")
        try:
            gc.collect()
            mx.clear_cache()
        except Exception:
            pass
        raise SystemExit(128 + int(signum))

    signal.signal(signal.SIGTERM, _handle_signal)
    signal.signal(signal.SIGINT, _handle_signal)

    args = parse_args(argv)
    image_cache_policy.install(mx)   # small Macs: MLX cache 0, held there, before any model load
    prompt = args.prompt_file.read_text(encoding="utf-8").strip() if args.prompt_file else args.prompt.strip()
    if not prompt:
        _say("error", "Prompt is empty. Type a description or edit instruction first.")
        return 2
    if args.steps < 1:
        _say("error", "--steps must be >= 1")
        return 2

    ref_images: list[Image.Image] = []
    for p in args.input_images:
        if not p.is_file():
            _say("error", f"Reference picture not found: {p}")
            return 2
        try:
            with Image.open(p) as im:
                ref_images.append(im.convert("RGB").copy())
        except Exception as exc:  # noqa: BLE001
            _say("error", f"Could not open reference picture {p.name}: {exc}")
            return 2

    is_edit = bool(ref_images)
    output_size: tuple[int, int] | None = None
    try:
        if is_edit and args.width is None and args.height is None and str(args.aspect or "match").strip().lower() in ("match", "auto", ""):
            output_size = ref_images[0].size
            width, height = pins.snap_reference_size(*output_size)
            pins.check_image_size("output image", width, height)
        else:
            width, height = pins.resolve_canvas(args.tier, args.aspect, args.width, args.height)
    except ValueError as exc:
        _say("error", str(exc))
        return 2

    if args.magic_prompt_only:
        try:
            layout = detect_checkpoint_layout(args.model)
            _apply_memory_caps(args.memory_gb, args.wired_gb)
            t0 = time.perf_counter()
            expanded, brief = expand_prompt_local(
                prompt,
                magic_dir=layout.get("magic_prompt_dir"),  # type: ignore[arg-type]
                magic_kind=layout.get("magic_prompt_kind"),  # type: ignore[arg-type]
                image_root=Path(layout["image_root"]),
                width=width,
                height=height,
                reference_images=ref_images if is_edit else None,
                seed=args.seed,
            )
            payload = {
                "ok": True,
                "original_prompt": prompt,
                "magic_prompt": expanded,
                "brief": brief,
                "changed": expanded != prompt,
                "seconds": round(time.perf_counter() - t0, 3),
            }
            if args.metrics:
                args.metrics.parent.mkdir(parents=True, exist_ok=True)
                args.metrics.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
            print("IDEO46_MAGIC " + json.dumps(payload, ensure_ascii=False), flush=True)
            return 0
        except Exception as exc:  # noqa: BLE001
            _say("error", f"Magic Prompt failed: {exc}")
            return 1

    try:
        seeds, outs = _resolve_batch(args)
    except ValueError as exc:
        _say("error", str(exc))
        return 2

    ram_gb = _system_ram_gb()
    try:
        layout = detect_checkpoint_layout(args.model)
    except Exception as exc:  # noqa: BLE001
        _say("error", str(exc))
        return 2

    low_mem = choose_low_memory_mode(
        args.low_memory,
        ram_gb,
        width,
        height,
        layout_kind=str(layout.get("kind") or "mlx_q4"),
    )
    _apply_memory_caps(args.memory_gb, args.wired_gb)
    from .models import _ChunkedConv2d  # noqa: PLC0415
    _ChunkedConv2d.GLOBAL_ENABLED = bool(args.chunked_vae)

    t_total = time.perf_counter()
    stage_stats: dict[str, dict[str, float]] = {}
    step_times: list[float] = []

    try:
        engine = Ideogram46Engine(
            args.model,
            low_memory=low_mem,
            quantize_bits=args.quantize_bits,
            use_fast_kernels=bool(args.fast_kernels),
            use_fast_rope=bool(args.fast_rope),
            compile_blocks=bool(args.compile_blocks),
            vae_tiling=str(args.vae_tiling),
            vae_tile_size=int(args.vae_tile_size),
            vae_tile_overlap=int(args.vae_tile_overlap),
            prompt_cache=bool(args.prompt_cache),
            ref_cache=bool(args.ref_cache),
            cache_dir=args.cache_dir,
            keep_warm=False,
        )
    except Exception as exc:  # noqa: BLE001
        _say("error", str(exc))
        return 2

    effective_prompt = prompt
    magic_used = False
    magic_brief: str | None = None
    try:
        if args.magic_prompt:
            _say("stage magic_prompt")
            mx.reset_peak_memory()
            t0 = time.perf_counter()
            expanded, magic_brief = expand_prompt_local(
                prompt,
                magic_dir=engine.layout.get("magic_prompt_dir"),  # type: ignore[arg-type]
                magic_kind=engine.layout.get("magic_prompt_kind"),  # type: ignore[arg-type]
                image_root=engine.image_root,
                width=width,
                height=height,
                reference_images=ref_images if is_edit else None,
                seed=seeds[0],
            )
            magic_used = expanded != prompt
            effective_prompt = expanded
            stage_stats["magic_prompt"] = {
                **_emit_mlx_stage("magic_prompt"),
                "seconds": round(time.perf_counter() - t0, 3),
            }

        if (width * height) > ULTRA_4K_CACHE_FLUSH_PIXELS or args.tier == "ultra":
            engine.clear_memory_caches()

        ref_hashes = [hash_reference_image(im) for im in ref_images]
        ref_latents = None
        ref_grids: list[tuple[int, int]] = []
        if is_edit:
            _say(f"stage ref_vae (refs={len(ref_images)}, canvas={width}x{height})")
            mx.reset_peak_memory()
            t0 = time.perf_counter()
            ref_latents, ref_grids = engine.encode_references(ref_images, target_canvas=(width, height))
            stage_stats["ref_vae"] = {
                **_emit_mlx_stage("ref_vae"),
                "seconds": round(time.perf_counter() - t0, 3),
            }

        _say(
            f"stage encode (low_memory={low_mem}, mode={'edit' if is_edit else 't2i'}, "
            f"refs={len(ref_images)}, canvas={width}x{height}, steps={args.steps}, "
            f"seeds={len(seeds)}, fast_kernels={int(args.fast_kernels)}, "
            f"compile_blocks={int(args.compile_blocks)}, vae_tiling={args.vae_tiling})"
        )
        mx.reset_peak_memory()
        t0 = time.perf_counter()
        llm_features, num_text = engine.encode_prompt(
            effective_prompt,
            has_references=is_edit,
            warn_on_caption_issues=args.warn_on_caption_issues,
            original_prompt=prompt,
            magic_prompt_text=effective_prompt if magic_used else "",
            ref_hashes=ref_hashes,
            canvas_size=(width, height),
        )
        encode_s = time.perf_counter() - t0
        stage_stats["encode"] = {**_emit_mlx_stage("encode"), "seconds": round(encode_s, 3)}

        _say("stage denoise")
        mx.reset_peak_memory()
        t0 = time.perf_counter()

        def on_seed_start(si: int, total_s: int, seed_v: int) -> None:
            if total_s > 1:
                _say(f"image {si}/{total_s} (seed={seed_v})")

        def on_step(step_i: int, total: int, dt: float) -> None:
            step_times.append(dt)
            _say(f"step {step_i}/{total} ({dt:.2f}s)")

        latents_list = engine.denoise_batch(
            llm_features,
            num_text,
            ref_latents,
            ref_grids,
            width,
            height,
            args.steps,
            seeds,
            mu=args.mu,
            std=args.std,
            alpha=args.alpha,
            on_step=on_step,
            on_seed_start=on_seed_start,
        )
        del llm_features, ref_latents
        denoise_s = time.perf_counter() - t0
        stage_stats["denoise"] = {**_emit_mlx_stage("denoise"), "seconds": round(denoise_s, 3)}

        _say("stage decode")
        mx.reset_peak_memory()
        t0 = time.perf_counter()
        saved_items: list[dict[str, object]] = []
        last_size = (width, height)
        last_mode = "RGB"
        for idx, (z, out_path, seed_v) in enumerate(zip(latents_list, outs, seeds)):
            image = engine.decode(
                z,
                width,
                height,
                output_size=output_size,
                snapback=bool(args.snapback),
                first_reference=ref_images[0] if ref_images else None,
            )
            out_path.parent.mkdir(parents=True, exist_ok=True)
            image.save(out_path)
            last_size = image.size
            last_mode = image.mode
            saved_items.append({
                "png_path": str(out_path.resolve()),
                "seed": int(seed_v),
                "width": int(image.size[0]),
                "height": int(image.size[1]),
            })
        del latents_list
        decode_s = time.perf_counter() - t0
        stage_stats["decode"] = {**_emit_mlx_stage("decode"), "seconds": round(decode_s, 3)}

        total_s = time.perf_counter() - t_total
        peak_gib = max((s["peak_gib"] for s in stage_stats.values()), default=0.0)
        _say(f"done {total_s:.2f}s {outs[0]}")

        if args.metrics:
            args.metrics.parent.mkdir(parents=True, exist_ok=True)
            payload = {
                "runner_version": RUNNER_VERSION,
                "layout": engine.layout.get("kind"),
                "task": "image-edit" if is_edit else "text-to-image",
                "references": len(ref_images),
                "width": last_size[0],
                "height": last_size[1],
                "render_width": width,
                "render_height": height,
                "steps": args.steps,
                "seed": seeds[0],
                "seeds": seeds,
                "outputs": saved_items,
                "original_prompt": prompt,
                "effective_prompt": effective_prompt,
                "magic_prompt_requested": bool(args.magic_prompt),
                "magic_prompt_used": bool(magic_used),
                "magic_prompt_text": effective_prompt if magic_used else "",
                "magic_prompt_brief": magic_brief or "",
                "snapback": bool(args.snapback and is_edit),
                "low_memory": low_mem,
                "fast_kernels": bool(args.fast_kernels),
                "fast_rope": bool(args.fast_rope),
                "compile_blocks": bool(args.compile_blocks),
                "vae_tiling": str(args.vae_tiling),
                "vae_tiled_used": bool(engine._should_tile_vae(width, height)),
                "cache": dict(engine.last_cache_stats),
                "total_seconds": round(total_s, 3),
                "encode_seconds": round(encode_s, 3),
                "denoise_seconds": round(denoise_s, 3),
                "decode_seconds": round(decode_s, 3),
                "mean_step_seconds": round(sum(step_times) / max(1, len(step_times)), 3),
                "peak_gib": round(peak_gib, 3),
                "stages": stage_stats,
                "torch_imported": "torch" in sys.modules,
                "output": str(outs[0].resolve()),
                "mode": last_mode,
            }
            args.metrics.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
        return 0
    except Exception as exc:  # noqa: BLE001
        _say("error", str(exc))
        return 1
    finally:
        engine.close()


if __name__ == "__main__":
    raise SystemExit(main())
