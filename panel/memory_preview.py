"""Read-only estimate for the form. This never submits or admits a job."""
from __future__ import annotations

from functools import lru_cache

GIB = 1 << 30


@lru_cache(maxsize=4)
def _sizes(compact, dit, encoder, gemma, adapter):
    from scripts.h3_remake_overlay import memory_plan
    # Same substitutions as the Compact and Smallest runners, without
    # patching any shared function or loading a model in the Studio.
    header = {} if gemma else memory_plan._header(encoder) if encoder else None
    sizes = memory_plan.checkpoint_sizes(compact, dit, text_header=header)
    if gemma:
        from scripts.h3_small.run import gemma_resident_gib
        sizes.te_total = sizes.te_max_layer = sizes.te_max_unit = gemma_resident_gib(gemma, adapter)
    return sizes


def _video_need(p, q, total, available):
    width, height, frames = (int(q[k]) for k in ("width", "height", "frames"))
    if min(width, height, frames) < 1 or max(width, height, frames) > 8192:
        return None
    if q["engine"] == "ltx":
        speed = p.pro_speedup
        if speed.native_1080_canvas_ok(width, height):
            return speed.native_1080_min_headroom_gb(width, height, frames)
        if (q.get("quality") == "standard" and (width, height) in speed.STANDARD_CANVASES
                and speed.is_over_balanced_canvas(width, height)):
            return speed.standard_min_headroom_gb(width, height, frames)
        # TIER_MIN_RAM_GB describes installed RAM, never free memory.
        return p.ENCODE_HOLD_NEED_GB if not p.HELPER.is_alive() else None

    if q["engine"] != "h3":
        return None
    cell = p.H3_TIERS.get(p.h3_resolve_tier(q["tier"]))
    if not cell:
        return None
    draft = cell.get("pro_draft")
    refs = min(3, max(0, int(q.get("refs", 0))))
    if draft and total + .5 < p.h3_drafts.min_ram_gb(p.h3_drafts_spec()):
        return None
    spec = p.h3_refs_spec() if refs > 1 else None
    if refs > 1 and total + .5 < p.h3_refs.min_ram_gb(spec):
        return None
    w, h, f = cell["width"], cell["height"], cell["window_frames"]
    chain = cell["chain_windows"]
    history = chain > 1 or q.get("mode") == "extend"
    keys = {"i2v": 1, "keyframe": 2}.get(q.get("mode"), 0)
    rows = p._h3_packed_rows(w, h, f) + p.h3_revoice_extra_rows(
        w, h, keyframes=keys, history=history) + refs * p.H3_REFERENCE_ROWS
    budget = p.h3_memory_budget(total)[0]
    pack = p.h3_pack_choice()
    if not pack:
        return None
    encoder = gemma = adapter = None
    if pack in ("small", "q4"):
        state = p.h3_pack_state(pack)
        dit, compact = state["dit"], state["compact_root"]
        if pack == "small" and not (keys or history or refs or q.get("mode") == "v2a"):
            gemma, adapter = state["gemma_dir"], state["adapter"]
        else:
            encoder = state["encoder"]
            if not encoder:
                return None
    else:
        _, dit = p.h3_dit_choice()
        compact = p.h3_paths().get("compact_root")
    if spec:
        dit = p.h3_refs.paths(p.H3_MODELS, spec)["pack"]
    if dit and compact:
        from scripts.h3_remake_overlay import memory_plan as planner
        sizes = _sizes(compact, dit, encoder, gemma, adapter)
        plan = planner.choose(sizes, rows, w, h, budget, vision=bool(keys or refs),
                              mode="off" if draft else "auto", available_gib=available,
                              frames=f * chain)
        if history or q.get("mode") == "v2a":
            stream = plan.mode == "lowmem"
            work = planner.MEDIA_ENCODE_GIB[planner.LOWMEM_ENCODE_CHUNK if stream else 0]
            cache = planner.LOWMEM_CACHE_GIB if stream else 0
            plan.peak_gib = max(plan.peak_gib, (work + cache + planner.RUNTIME_GIB) * planner.MARGIN)
        if q.get("sound") == "1":
            kv = rows * planner.REVOICE_KV_BYTES_PER_ROW / GIB
            if not p.h3_revoice_store_fits_memory(w, h, f) and p.h3_supports_revoice_disk():
                kv = planner.revoice_disk_gib(kv)
            plan.peak_gib = max(plan.peak_gib, plan.passes["denoise"] + kv * planner.MARGIN)
        verdict = planner.admit(plan, {"ram_gib": total, "available_gib": available}, budget)
        return verdict.need_gib if verdict.verdict != "cannot" else None
    # Single-file full precision models have no sharded planner.
    need = p.H3_REVOICE_PEAK_BF16_GIB
    return need if need <= budget else None


def preview(p, q):
    lib = p.hostinfo._get_libsystem()
    capacity = p.hostinfo._memory_capacity(lib) if lib else None
    if not capacity:
        return {}
    total, free, _ = capacity
    if q.get("engine") == "music":
        from scripts.music.yue2_run import music_memory_need
        need = music_memory_need()
    elif q.get("engine") == "image":
        # The active image engine's preflight figure from /image/engine_status.
        need = float(q["estimate"])
    else:
        need = _video_need(p, q, total / GIB, free / GIB)
    return {"total": total, "free": free, "need": need * GIB if need and 0 < need <= total / GIB else 0}
