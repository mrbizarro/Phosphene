#!/usr/bin/env python3
"""Long-lived warm worker for Ideogram 4.6 Dev (stdin/stdout JSON-lines protocol).

Keeps the Ideogram 4.6 transformer (when resident), Flux2 VAE, tokenizer,
prompt-embedding LRU cache, and reference-latent LRU cache warm between renders,
while still unloading Qwen3-VL text encoder and Magic Prompt immediately after
each uncached use so peak memory stays bounded.

Protocol:
  Request (one JSON line on stdin):
    {"id": "...", "cmd": "generate", "prompt": "...", "seeds": [42, ...],
     "outputs": ["/path/0.png", ...], "tier": "standard", "aspect": "1:1",
     "steps": 12, "refs": [...], "magic_prompt": false, "snapback": true, ...}
  or:
    {"id": "...", "cmd": "magic_prompt", "prompt": "...", "tier": "standard",
     "aspect": "1:1", "refs": [...], "seed": 42}
  or:
    {"id": "...", "cmd": "unload"}

  Response (one line on stdout, after any [ideogram46] progress lines):
    IDEO46_RESULT {"id": "...", "ok": true, "metrics": {...}}
"""
from __future__ import annotations

import argparse
import gc
import json
import signal
import sys
import time
from pathlib import Path

import mlx.core as mx
from PIL import Image

import image_cache_policy
from . import RUNNER_VERSION, pins
from .magic_prompt import expand_prompt_local
from .models import Ideogram46Engine, ULTRA_4K_CACHE_FLUSH_PIXELS, hash_reference_image
from .run import _apply_memory_caps, _emit_mlx_stage, _say, _system_ram_gb, choose_low_memory_mode
from .weights import detect_checkpoint_layout


def _emit_result(payload: dict) -> None:
    print("IDEO46_RESULT " + json.dumps(payload, ensure_ascii=False), flush=True)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    ap = argparse.ArgumentParser(description="Phosphene Ideogram 4.6 Dev warm worker.")
    ap.add_argument("--model", type=Path, required=True)
    ap.add_argument("--low-memory", default="auto", choices=("auto", "off", "llm", "full"))
    ap.add_argument("--quantize-bits", type=int, default=None, choices=(4, 8))
    ap.add_argument("--fast-kernels", dest="fast_kernels", action="store_true", default=True)
    ap.add_argument("--no-fast-kernels", dest="fast_kernels", action="store_false")
    ap.add_argument("--fast-rope", dest="fast_rope", action="store_true", default=False)
    ap.add_argument("--no-fast-rope", dest="fast_rope", action="store_false")
    ap.add_argument("--compile-blocks", dest="compile_blocks", action="store_true", default=False)
    ap.add_argument("--no-compile-blocks", dest="compile_blocks", action="store_false")
    ap.add_argument("--vae-tiling", default="auto", choices=("auto", "on", "off"))
    ap.add_argument("--vae-tile-size", type=int, default=1024)
    ap.add_argument("--vae-tile-overlap", type=int, default=256)
    ap.add_argument("--cache-dir", type=Path, default=None)
    ap.add_argument("--memory-gb", type=float, default=None)
    ap.add_argument("--wired-gb", type=float, default=None)
    return ap.parse_args(argv)


def _handle_request(engine: Ideogram46Engine, req: dict, default_low_mem: str) -> dict:
    cmd = str(req.get("cmd") or "generate").strip().lower()
    if cmd == "unload":
        before_active = mx.get_active_memory() / (1024 ** 3)
        before_cache = mx.get_cache_memory() / (1024 ** 3)
        engine.close()
        after_active = mx.get_active_memory() / (1024 ** 3)
        after_cache = mx.get_cache_memory() / (1024 ** 3)
        return {
            "unloaded": True,
            "before_active_gib": round(before_active, 3),
            "before_cache_gib": round(before_cache, 3),
            "after_active_gib": round(after_active, 3),
            "after_cache_gib": round(after_cache, 3),
        }

    prompt = str(req.get("prompt") or "").strip()
    if not prompt:
        raise ValueError("Prompt is empty. Type a description or edit instruction first.")

    ref_paths = [Path(p) for p in (req.get("refs") or []) if p]
    ref_images: list[Image.Image] = []
    for p in ref_paths:
        if not p.is_file():
            raise ValueError(f"Reference picture not found: {p}")
        with Image.open(p) as im:
            ref_images.append(im.convert("RGB").copy())
    is_edit = bool(ref_images)

    tier = str(req.get("tier") or "standard").strip().lower()
    aspect = str(req.get("aspect") or ("match" if is_edit else "1:1")).strip()
    req_w = req.get("width")
    req_h = req.get("height")
    output_size: tuple[int, int] | None = None
    if is_edit and req_w is None and req_h is None and aspect.lower() in ("match", "auto", ""):
        output_size = ref_images[0].size
        width, height = pins.snap_reference_size(*output_size)
        pins.check_image_size("output image", width, height)
    else:
        width, height = pins.resolve_canvas(tier, aspect, req_w, req_h)

    if cmd == "magic_prompt":
        t0 = time.perf_counter()
        expanded, brief = expand_prompt_local(
            prompt,
            magic_dir=engine.layout.get("magic_prompt_dir"),  # type: ignore[arg-type]
            magic_kind=engine.layout.get("magic_prompt_kind"),  # type: ignore[arg-type]
            image_root=engine.image_root,
            width=width,
            height=height,
            reference_images=ref_images if is_edit else None,
            seed=int(req.get("seed", 42)),
        )
        return {
            "original_prompt": prompt,
            "magic_prompt": expanded,
            "brief": brief or "",
            "changed": expanded != prompt,
            "seconds": round(time.perf_counter() - t0, 3),
        }

    steps = int(req.get("steps") or pins.DEFAULT_STEPS)
    if steps < 1:
        raise ValueError("steps must be >= 1")
    seeds = [int(s) for s in (req.get("seeds") or [int(req.get("seed", 42))])]
    outs_raw = req.get("outputs") or ([req["output"]] if req.get("output") else [])
    outs = [Path(p) for p in outs_raw]
    if len(outs) != len(seeds) or not outs:
        raise ValueError("outputs list must match seeds list")

    req_low_mem = str(req.get("low_memory") or default_low_mem).strip().lower()
    if req_low_mem == "auto":
        req_low_mem = choose_low_memory_mode(
            "auto",
            _system_ram_gb(),
            width,
            height,
            layout_kind=str(engine.layout.get("kind") or "mlx_q4"),
        )
    engine.low_memory = req_low_mem
    magic_req = bool(req.get("magic_prompt", False))
    snapback = bool(req.get("snapback", True))

    t_total = time.perf_counter()
    stage_stats: dict[str, dict[str, float]] = {}
    step_times: list[float] = []
    effective_prompt = prompt
    magic_used = False
    magic_brief = ""

    if magic_req:
        _say("stage magic_prompt")
        mx.reset_peak_memory()
        t0 = time.perf_counter()
        expanded, brief = expand_prompt_local(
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
        magic_brief = brief or ""
        stage_stats["magic_prompt"] = {
            **_emit_mlx_stage("magic_prompt"),
            "seconds": round(time.perf_counter() - t0, 3),
        }

    if (width * height) > ULTRA_4K_CACHE_FLUSH_PIXELS or tier == "ultra":
        engine.clear_memory_caches()

    ref_hashes = [hash_reference_image(im) for im in ref_images]
    ref_latents = None
    ref_grids: list[tuple[int, int]] = []
    if is_edit:
        _say(f"stage ref_vae (refs={len(ref_images)}, canvas={width}x{height})")
        mx.reset_peak_memory()
        t0 = time.perf_counter()
        ref_latents, ref_grids = engine.encode_references(ref_images, target_canvas=(width, height))
        stage_stats["ref_vae"] = {**_emit_mlx_stage("ref_vae"), "seconds": round(time.perf_counter() - t0, 3)}

    _say(
        f"stage encode (warm=1, low_memory={req_low_mem}, mode={'edit' if is_edit else 't2i'}, "
        f"refs={len(ref_images)}, canvas={width}x{height}, steps={steps}, seeds={len(seeds)})"
    )
    mx.reset_peak_memory()
    t0 = time.perf_counter()
    llm_features, num_text = engine.encode_prompt(
        effective_prompt,
        has_references=is_edit,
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
        steps,
        seeds,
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
    for z, out_path, seed_v in zip(latents_list, outs, seeds):
        img = engine.decode(
            z,
            width,
            height,
            output_size=output_size,
            snapback=snapback,
            first_reference=ref_images[0] if ref_images else None,
        )
        out_path.parent.mkdir(parents=True, exist_ok=True)
        img.save(out_path)
        last_size = img.size
        saved_items.append({
            "png_path": str(out_path.resolve()),
            "seed": int(seed_v),
            "width": int(img.size[0]),
            "height": int(img.size[1]),
        })
    del latents_list
    mx.clear_cache()
    decode_s = time.perf_counter() - t0
    stage_stats["decode"] = {**_emit_mlx_stage("decode"), "seconds": round(decode_s, 3)}

    total_s = time.perf_counter() - t_total
    peak_gib = max((s["peak_gib"] for s in stage_stats.values()), default=0.0)
    _say(f"done {total_s:.2f}s {outs[0]}")

    metrics_path = req.get("metrics")
    metrics = {
        "runner_version": RUNNER_VERSION,
        "warm_worker": True,
        "layout": engine.layout.get("kind"),
        "task": "image-edit" if is_edit else "text-to-image",
        "references": len(ref_images),
        "width": last_size[0],
        "height": last_size[1],
        "render_width": width,
        "render_height": height,
        "steps": steps,
        "seed": seeds[0],
        "seeds": seeds,
        "outputs": saved_items,
        "original_prompt": prompt,
        "effective_prompt": effective_prompt,
        "magic_prompt_requested": magic_req,
        "magic_prompt_used": magic_used,
        "magic_prompt_text": effective_prompt if magic_used else "",
        "magic_prompt_brief": magic_brief,
        "snapback": bool(snapback and is_edit),
        "low_memory": req_low_mem,
        "cache": dict(engine.last_cache_stats),
        "total_seconds": round(total_s, 3),
        "encode_seconds": round(encode_s, 3),
        "denoise_seconds": round(denoise_s, 3),
        "decode_seconds": round(decode_s, 3),
        "mean_step_seconds": round(sum(step_times) / max(1, len(step_times)), 3),
        "peak_gib": round(peak_gib, 3),
        "stages": stage_stats,
        "output": str(outs[0].resolve()),
    }
    if metrics_path:
        mp = Path(metrics_path)
        mp.parent.mkdir(parents=True, exist_ok=True)
        mp.write_text(json.dumps(metrics, indent=2, ensure_ascii=False), encoding="utf-8")
    return metrics


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    image_cache_policy.install(mx)   # small Macs: MLX cache 0, held there, before any model load
    _apply_memory_caps(args.memory_gb, args.wired_gb)
    layout = detect_checkpoint_layout(args.model)
    ram_gb = _system_ram_gb()
    default_low_mem = choose_low_memory_mode(
        args.low_memory, ram_gb, 1024, 1024, layout_kind=str(layout.get("kind") or "mlx_q4")
    )

    engine = Ideogram46Engine(
        args.model,
        low_memory=default_low_mem,
        quantize_bits=args.quantize_bits,
        use_fast_kernels=bool(args.fast_kernels),
        use_fast_rope=bool(args.fast_rope),
        compile_blocks=bool(args.compile_blocks),
        vae_tiling=str(args.vae_tiling),
        vae_tile_size=int(args.vae_tile_size),
        vae_tile_overlap=int(args.vae_tile_overlap),
        prompt_cache=True,
        ref_cache=True,
        cache_dir=args.cache_dir,
        keep_warm=True,
    )

    def _on_sig(signum, _frame):
        _say("stopped")
        try:
            engine.close()
        except Exception:
            pass
        raise SystemExit(128 + int(signum))

    signal.signal(signal.SIGTERM, _on_sig)
    signal.signal(signal.SIGINT, _on_sig)

    try:
        for raw_line in sys.stdin:
            line = raw_line.strip()
            if not line:
                continue
            req_id = ""
            try:
                req = json.loads(line)
                req_id = str(req.get("id") or "")
                metrics = _handle_request(engine, req, default_low_mem)
                _emit_result({"id": req_id, "ok": True, "metrics": metrics})
            except Exception as exc:  # noqa: BLE001
                _emit_result({"id": req_id, "ok": False, "error": str(exc)})
    finally:
        engine.close()
        gc.collect()
        mx.clear_cache()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
