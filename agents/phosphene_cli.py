#!/usr/bin/env python3
"""phosphene: drive the Phosphene studio running on this Mac from a terminal or a script.

    phosphene status                         is it running, where, Free or Pro, what it can make
    phosphene video "a red tram in the rain" [--engine ltx|h3] [--image still.png] [--quality ..] [--seconds 5] [--wait] [--out DIR]
    phosphene image "a poster of a red tram" [--n 2] [--aspect 1:1] [--mask M] [--pin X,Y:TXT] [--outpaint L,T,R,B] [--lora PATH[:SCALE]] [--wait] [--out DIR]
    phosphene segment IMAGE [--mode subject|background|point] [--point X,Y] [--points JSON] [--feather 2.0]
    phosphene split-layers IMAGE [--no-decontaminate]
    phosphene extract-layer IMAGE --mask MASK [--name NAME]
    phosphene erase-object IMAGE --mask MASK [--record-tree]
    phosphene upscale IMAGE [--scale 2] [--mode fast] [--record-tree]
    phosphene image-tree [--id TREE_ID] [--add IMAGE --label TEXT --op OP]
    phosphene image-meta IMAGE
    phosphene image-tools [--download lama|sam2|realesrgan_x2]
    phosphene community-models [QUERY] [--family all|flux2|flux1|z_image_turbo|qwen|fibo] [--limit 20]
    phosphene stage [NAME] [--args JSON]
    phosphene speech "Hello there." [--voice ryan] [--wait] [--out DIR]
    phosphene music "warm lo-fi piano, rain" [--lyrics FILE] [--seconds 60] [--wait] [--out DIR]
    phosphene jobs                           running, queued and recent jobs
    phosphene wait JOB [--out DIR]           wait until a job finishes (and copy its files)
    phosphene fetch JOB --out DIR            copy a finished job's files
    phosphene stop [JOB]                     stop the running job
    phosphene servers                        every Phosphene studio answering on this Mac
    phosphene mcp-config                     the MCP entry to paste into Claude Code / Codex / any MCP client

Add --json to any command for machine-readable output. Exit codes: 0 ok, 1 the studio refused
or the job failed, 2 bad arguments, 3 Phosphene is not running.

Works the same for a Pinokio install and for the Mac app: it finds the running studio by
itself (agents/phosphene_client.py). The studio checks every request exactly as it checks
its own page, including what Free and Pro include.
"""
from __future__ import annotations

import argparse
import json
import os
import shlex
import shutil
import sys
from pathlib import Path

# Never write __pycache__ beside these files: in the Mac app they sit inside a verified code
# folder, and a file that is not in its manifest fails the next launch's tree check.
sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))

from phosphene_client import NotRunning, Phosphene, PhospheneError, find_servers  # noqa: E402

HERE = Path(__file__).resolve().parent


def _print(args, data, text: str | None = None) -> None:
    if args.json or text is None:
        print(json.dumps(data, indent=2, default=str))
    else:
        print(text)


def _finish(args, ph: Phosphene, job_id: str) -> int:
    if not args.wait and not args.out:
        _print(args, {"ok": True, "id": job_id}, f"queued {job_id}  (phosphene wait {job_id} --out DIR)")
        return 0
    progress = None if args.json else (lambda line, _row: print(f"  {line}", file=sys.stderr, flush=True))
    row = ph.wait(job_id, timeout=args.timeout, on_progress=progress)
    if row.get("status") != "done":
        _print(args, {"ok": False, "id": job_id, "status": row.get("status"), "error": row.get("error")},
               f"{job_id} {row.get('status')}: {row.get('error') or ''}".strip())
        return 1
    files = ph.fetch(job_id, args.out) if args.out else ph.outputs_of(row)
    _print(args, {"ok": True, "id": job_id, "status": "done", "elapsed_sec": row.get("elapsed_sec"), "files": files},
           "\n".join([f"done {job_id} in {row.get('elapsed_sec')} s"] + files))
    return 0


def cmd_status(args, ph: Phosphene) -> int:
    info = ph.info()
    if args.json:
        _print(args, info)
        return 0
    pro = info.get("pro") or {}
    eng = info.get("engines") or {}
    ready = ", ".join(k for k, v in eng.items() if (v or {}).get("available")) or "nothing yet"
    j = ph.jobs()
    lines = [f"Phosphene {info.get('version') or ''} at {ph.url} ({info.get('distribution', '?')})".replace("  ", " "),
             f"Plan: {'Pro' if pro.get('active') else 'Free'}",
             f"Can make: {ready}",
             f"Jobs: {len(j['running'])} running, {len(j['queued'])} queued" + (" (queue paused)" if j["paused"] else "")]
    print("\n".join(lines))
    return 0


def cmd_servers(args, _ph) -> int:
    rows = find_servers()
    if args.json:
        _print(args, rows)
    elif not rows:
        print("No Phosphene studio is answering on this Mac.")
    else:
        for r in rows:
            i = r.get("info") or {}
            print(f"{r['url']}  {i.get('distribution', '?')}  {i.get('version') or ''}  (found by {r['source']})")
    return 0 if rows else 3


def cmd_video(args, ph: Phosphene) -> int:
    doc = ph.video(args.prompt, engine=args.engine, image=args.image, quality=args.quality,
                   seconds=args.seconds, length=args.length, seed=args.seed, label=args.label,
                   aspect=args.aspect)
    return _finish(args, ph, doc["id"])


def _parse_pin(spec: str) -> dict:
    raw = str(spec or "").strip()
    if raw.startswith("{"):
        obj = json.loads(raw)
        if not isinstance(obj, dict) or "x" not in obj or "y" not in obj or "text" not in obj:
            raise PhospheneError(f"Invalid --pin JSON (need x, y, text): {spec!r}")
        return {"x": float(obj["x"]), "y": float(obj["y"]), "text": str(obj["text"])}
    if ":" not in raw:
        raise PhospheneError(f"Invalid --pin {spec!r}. Use X,Y:instruction (e.g. 50,60:change coat to emerald).")
    coords, text = raw.split(":", 1)
    parts = [p.strip() for p in coords.split(",")]
    if len(parts) != 2:
        raise PhospheneError(f"Invalid --pin coordinates {coords!r}. Expected X,Y:instruction.")
    try:
        return {"x": float(parts[0]), "y": float(parts[1]), "text": text.strip()}
    except ValueError:
        raise PhospheneError(f"Invalid numeric --pin coordinates {coords!r}.") from None


def _parse_outpaint(spec: str) -> dict:
    raw = str(spec or "").strip()
    if raw.startswith("{"):
        obj = json.loads(raw)
        if not isinstance(obj, dict):
            raise PhospheneError(f"Invalid --outpaint JSON: {spec!r}")
        return {k: int(obj.get(k, 0) or 0) for k in ("left", "top", "right", "bottom")}
    parts = [p.strip() for p in raw.split(",")]
    if len(parts) != 4:
        raise PhospheneError(f"Invalid --outpaint {spec!r}. Use LEFT,TOP,RIGHT,BOTTOM (e.g. 128,0,128,0).")
    try:
        l, t, r, b = (int(p) for p in parts)
    except ValueError:
        raise PhospheneError(f"Invalid integer margins in --outpaint {spec!r}.") from None
    return {"left": l, "top": t, "right": r, "bottom": b}


def _parse_lora(spec: str) -> dict:
    raw = str(spec or "").strip()
    if ":" in raw:
        path_part, scale_part = raw.rsplit(":", 1)
        try:
            return {"path": path_part.strip(), "scale": float(scale_part)}
        except ValueError:
            pass
    return {"path": raw, "scale": 1.0}


def _parse_point(spec: str) -> list[float]:
    parts = [p.strip() for p in str(spec or "").split(",")]
    if len(parts) != 2:
        raise PhospheneError(f"Invalid --point {spec!r}. Expected X,Y in [0,1] (e.g. 0.5,0.6).")
    try:
        return [float(parts[0]), float(parts[1])]
    except ValueError:
        raise PhospheneError(f"Invalid numeric --point {spec!r}.") from None


def _copy_files_to_out(files: list[str], dest: str) -> list[str]:
    out_dir = Path(dest).expanduser()
    out_dir.mkdir(parents=True, exist_ok=True)
    saved = []
    for src in files:
        p = Path(src)
        target = out_dir / p.name
        if p.is_file():
            if not (target.exists() and os.path.samefile(src, target)):
                shutil.copy2(src, target)
            saved.append(str(target))
        else:
            saved.append(src)
    return saved


def cmd_image(args, ph: Phosphene) -> int:
    magic = True if args.magic_prompt else (False if args.no_magic_prompt else None)
    snapback = False if args.no_snapback else None
    color_cal = False if args.no_color_calibrate else None
    pins = [_parse_pin(p) for p in (args.pins or [])] or None
    outpaint = _parse_outpaint(args.outpaint) if args.outpaint else None
    loras = [_parse_lora(x) for x in (args.loras or [])] or None
    doc = ph.image(
        args.prompt, n=args.n, aspect=args.aspect, engine=args.engine,
        size=args.size, refs=args.refs or None,
        magic_prompt=magic, snapback=snapback, draft=bool(args.draft), steps=args.steps,
        seed=args.seed, label=args.label,
        mask_path=args.mask_path, pins=pins, outpaint=outpaint,
        color_calibrate=color_cal, mask_feather=args.mask_feather, loras=loras,
        tree_id=args.tree_id, parent_id=args.parent_id,
        community_repo=args.community_repo, community_family=args.community_family,
        community_ack=bool(args.community_ack),
    )
    if isinstance(doc, dict) and doc.get("id"):
        return _finish(args, ph, doc["id"])
    files = [c.get("png_path") for c in (doc.get("candidates") or []) if isinstance(c, dict) and c.get("png_path")]
    if args.out and files:
        files = _copy_files_to_out(files, args.out)
    out = {**doc, "files": files}
    _print(args, out, "\n".join([f"done ({doc.get('engine', 'image')}) in {doc.get('elapsed_seconds')} s"] + files))
    return 0 if doc.get("ok", True) else 1


def cmd_segment(args, ph: Phosphene) -> int:
    point = _parse_point(args.point) if args.point else None
    points = json.loads(args.points) if args.points else None
    doc = ph.segment_image(
        args.path, mode=args.mode, point=point, points=points,
        feather=args.feather, decontaminate=not args.no_decontaminate,
        record_tree=bool(args.record_tree), tree_id=args.tree_id or "",
        parent_id=args.parent_id or "", label=args.label or "",
    )
    lines = [
        f"segment ({doc.get('method', '?')}, {doc.get('coverage_pct', '?')}%)",
        f"cutout: {doc.get('cutout_path', '')}",
        f"mask:   {doc.get('mask_path', '')}",
    ]
    _print(args, doc, "\n".join(lines))
    return 0 if doc.get("ok", True) else 1


def cmd_split_layers(args, ph: Phosphene) -> int:
    doc = ph.split_layers(args.path, decontaminate=not args.no_decontaminate)
    layers = doc.get("layers") or []
    lines = [f"split {len(layers)} layer(s) ({doc.get('method', '?')})"] + [
        f"  {l.get('kind', '?')}  {l.get('name', '')}  {l.get('path', '')}" for l in layers
    ]
    _print(args, doc, "\n".join(lines))
    return 0 if doc.get("ok", True) else 1


def cmd_extract_layer(args, ph: Phosphene) -> int:
    doc = ph.extract_layer(args.path, args.mask_path, name=args.name, decontaminate=not args.no_decontaminate)
    obj = doc.get("object") or {}
    bg = doc.get("background") or {}
    lines = [
        f"extracted {obj.get('name', args.name)} ({doc.get('method', '?')})",
        f"object:     {obj.get('path', '')}",
        f"background: {bg.get('path', '')}",
    ]
    _print(args, doc, "\n".join(lines))
    return 0 if doc.get("ok", True) else 1


def cmd_erase_object(args, ph: Phosphene) -> int:
    doc = ph.erase_object(
        args.path, args.mask_path, record_tree=bool(args.record_tree),
        tree_id=args.tree_id or "", parent_id=args.parent_id or "", label=args.label,
    )
    _print(args, doc, f"erased ({doc.get('method', '?')}): {doc.get('png_path', '')}")
    return 0 if doc.get("ok", True) else 1


def cmd_upscale(args, ph: Phosphene) -> int:
    doc = ph.upscale_image(
        args.path, scale=args.scale, mode=args.mode, record_tree=bool(args.record_tree),
        tree_id=args.tree_id or "", parent_id=args.parent_id or "",
    )
    _print(args, doc, f"upscaled {doc.get('scale')}x ({doc.get('width')}x{doc.get('height')}, {doc.get('method', '?')}): {doc.get('png_path', '')}")
    return 0 if doc.get("ok", True) else 1


def cmd_image_tree(args, ph: Phosphene) -> int:
    if args.add:
        doc = ph.image_tree_add(
            args.add, label=args.label, op=args.op,
            tree_id=args.tree_id or "", parent_id=args.parent_id or "", rgba=bool(args.rgba),
        )
        node = doc.get("node") or {}
        tree = doc.get("tree") or {}
        _print(args, doc, f"recorded node {node.get('id', '')} ({node.get('label', '')}) in tree {tree.get('id', '')}")
        return 0 if doc.get("ok", True) else 1
    doc = ph.image_tree(tree_id=args.tree_id)
    if args.tree_id:
        tree = doc.get("tree") or {}
        nodes = tree.get("nodes") or []
        lines = [f"tree {tree.get('id', args.tree_id)}: {len(nodes)} node(s)"] + [
            f"  {n.get('id')}  {n.get('ver', '')}  {n.get('op', '')}  {n.get('label', '')}" for n in nodes
        ]
        _print(args, doc, "\n".join(lines))
    else:
        trees = doc.get("trees") or []
        lines = [f"{len(trees)} tree(s)"] + [
            f"  {t.get('id')}  {t.get('count', len(t.get('nodes') or []))} nodes  {t.get('title') or t.get('label') or ''}" for t in trees
        ]
        _print(args, doc, "\n".join(lines))
    return 0 if doc.get("ok", True) else 1


def cmd_image_meta(args, ph: Phosphene) -> int:
    doc = ph.image_metadata(args.path)
    meta = doc.get("metadata") or {}
    if not meta.get("found"):
        _print(args, doc, "no Phosphene metadata found")
    else:
        lines = [
            f"source: {meta.get('source', '?')}",
            f"engine: {meta.get('engine', '?')}  seed: {meta.get('seed', '?')}  aspect: {meta.get('aspect', '?')}",
            f"prompt: {meta.get('prompt', '')}",
        ]
        _print(args, doc, "\n".join(lines))
    return 0 if doc.get("ok", True) else 1


def cmd_image_tools(args, ph: Phosphene) -> int:
    if args.download:
        doc = ph.download_image_tool(args.download)
        _print(args, doc, f"downloaded {doc.get('tool', args.download)} ({doc.get('license', '')})")
        return 0 if doc.get("ok", True) else 1
    doc = ph.image_tools_status()
    seg = doc.get("segment") or {}
    inp = doc.get("inpaint") or {}
    up = doc.get("upscale") or {}
    lines = [
        f"segment: vision_ane={seg.get('vision_available')} sam2={seg.get('sam2_ready')}",
        f"inpaint: lama_ready={inp.get('ready')}",
        f"upscale: realesrgan_ready={up.get('ready_neural')} mps={up.get('mps_available')}",
    ]
    _print(args, doc, "\n".join(lines))
    return 0 if doc.get("ok", True) else 1


def cmd_community_models(args, ph: Phosphene) -> int:
    doc = ph.search_community_models(query=args.query or "", family=args.family, limit=args.limit)
    models = doc.get("models") or []
    notice = doc.get("disclaimer") or ""
    lines = ([f"Notice: {notice}"] if notice else []) + [
        f"  {m.get('repo_id')}  [{m.get('family')}]  license={m.get('license')}  dl={m.get('downloads')}"
        for m in models
    ]
    _print(args, doc, "\n".join(lines) if lines else "no matching community models")
    return 0 if doc.get("ok", True) else 1


def stage_is_out() -> bool:
    """The Studio's own switch (pro_doors.json): the 3D Cinema Stage is a command once it is out."""
    try:
        return json.loads((Path(__file__).resolve().parent.parent / "pro_doors.json").read_text(encoding="utf-8")).get("cinema") == "released"
    except (OSError, ValueError):
        return False


def cmd_stage(args, ph: Phosphene) -> int:
    if not args.what:
        doc = ph.stage_tools()
        _print(args, doc, "\n".join(f"  {t.get('name')}  {t.get('description')}" for t in doc.get("tools") or []) or "nothing offered")
        return 0
    try:
        given = json.loads(args.args) if args.args else {}
    except ValueError:
        given = None
    if not isinstance(given, dict):
        raise PhospheneError("--args takes a JSON object.", 400)
    doc = ph.stage_do(args.what, given)
    _print(args, doc, json.dumps(doc, indent=2, ensure_ascii=False))
    return 0 if doc.get("ok", True) and not doc.get("error") else 1


def cmd_speech(args, ph: Phosphene) -> int:
    doc = ph.speech(args.text, voice=args.voice, speed=args.speed, seed=args.seed)
    return _finish(args, ph, doc.get("job_id") or doc.get("id"))


def cmd_music(args, ph: Phosphene) -> int:
    lyrics = Path(args.lyrics).read_text(encoding="utf-8") if args.lyrics else ""
    doc = ph.music(args.style, lyrics=lyrics, instrumental=args.instrumental, seconds=args.seconds,
                   title=args.title, seed=args.seed)
    return _finish(args, ph, doc["id"])


def cmd_jobs(args, ph: Phosphene) -> int:
    j = ph.jobs()
    if args.json:
        _print(args, j)
        return 0
    def line(r, st=None):
        p = r.get("params") or {}
        return f"{r.get('id')}  {st or r.get('status')}  {p.get('mode', '')}/{p.get('engine', 'ltx')}  {str(p.get('prompt', ''))[:60]}"
    for r in j["running"]:
        prog = r.get("progress") or {}
        print(line(r, "running") + (f"  {prog.get('pct')}%" if prog.get("pct") is not None else ""))
    for r in j["queued"]:
        print(line(r, "queued"))
    for r in j["history"][: args.limit]:
        print(line(r))
    return 0


def cmd_wait(args, ph: Phosphene) -> int:
    args.wait = True
    return _finish(args, ph, args.job)


def cmd_fetch(args, ph: Phosphene) -> int:
    files = ph.fetch(args.job, args.out)
    _print(args, {"ok": True, "files": files}, "\n".join(files))
    return 0


def cmd_stop(args, ph: Phosphene) -> int:
    _print(args, ph.stop(args.job), "stop requested")
    return 0


def cmd_open_cut(args, ph: Phosphene) -> int:
    spec = json.loads(Path(args.spec).read_text(encoding="utf-8"))
    doc = ph.open_cut(spec, wait=not args.no_wait)
    lines = [f"Opened {doc.get('title')!r} in the Editor: {doc.get('clips')} clips, {doc.get('duration')} s",
             f"  {doc.get('editor_url')}"] + [f"  note: {n}" for n in doc.get("notes") or []]
    _print(args, doc, "\n".join(lines))
    return 0 if doc.get("ok") else 1


def mcp_entry() -> dict:
    return {"mcpServers": {"phosphene": {"command": sys.executable, "args": [str(HERE / "phosphene_mcp.py")]}}}


def cmd_mcp_config(args, _ph) -> int:
    entry = mcp_entry()
    if args.json:
        _print(args, entry)
        return 0
    srv = entry["mcpServers"]["phosphene"]
    print(json.dumps(entry, indent=2))
    line = " ".join(shlex.quote(x) for x in [srv["command"], *srv["args"]])
    print("\nClaude Code:  claude mcp add phosphene -- " + line)
    print("Codex:        codex mcp add phosphene -- " + line)
    return 0


def build_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(prog="phosphene", description="Drive the Phosphene studio running on this Mac.")
    ap.add_argument("--url", help="a studio URL (default: find the running one)")
    ap.add_argument("--json", action="store_true", help="machine-readable output")
    sub = ap.add_subparsers(dest="cmd", required=True)

    def make(name, fn, help_):
        p = sub.add_parser(name, help=help_)
        p.set_defaults(fn=fn)
        p.add_argument("--json", action="store_true", default=argparse.SUPPRESS)
        return p

    def finishing(p, label=True):
        p.add_argument("--wait", action="store_true", help="wait until it is finished")
        p.add_argument("--out", help="copy the finished files here (implies --wait)")
        p.add_argument("--timeout", type=float, default=3600, help="seconds to wait (default 3600)")
        p.add_argument("--seed", type=int)
        if label:
            p.add_argument("--label")

    make("status", cmd_status, "is Phosphene running, Free or Pro, what it can make")
    make("servers", cmd_servers, "every studio answering on this Mac")
    p = make("video", cmd_video, "make a video clip")
    p.add_argument("prompt")
    p.add_argument("--engine", default="ltx", choices=["ltx", "h3"])
    p.add_argument("--image", help="start frame (a picture on this Mac)")
    p.add_argument("--quality", help="LTX: quick|balanced|standard|high|high_720p; H3: draft (default)|fast_hd|standard|high|...")
    p.add_argument("--seconds", type=float, help="length in seconds (LTX any; H3 3, 5 (default), 10 or 15)")
    p.add_argument("--length", help="H3 length key, e.g. 5s, 10s, 10s_dense")
    p.add_argument("--aspect", choices=["16:9", "9:16", "1:1", "4:5"],
                   help="shape (default 16:9; H3 makes 16:9 and 9:16; LTX quick has one fixed shape)")
    finishing(p)
    p = make("image", cmd_image, "make or edit still images (Image Studio 2.0)")
    p.add_argument("prompt")
    p.add_argument("--n", type=int, default=1)
    p.add_argument("--aspect", default="16:9", help="aspect ratio (e.g. 16:9, 1:1, 3:4, match, 6:1, 1:6)")
    p.add_argument("--engine", default="auto", help="image engine (e.g. auto, ideogram46, ideogram46_high, ideogram46_ultra, z_image_turbo, ideogram4, community_mflux)")
    p.add_argument("--size", choices=["standard", "high", "ultra"], help="size tier for Ideogram 4.6 Dev (default: standard)")
    p.add_argument("--ref", dest="refs", action="append", default=[], help="reference picture path (repeatable, up to 4 for edit chains)")
    p.add_argument("--mask", dest="mask_path", help="grayscale mask PNG path (white=edit, black=keep) for brush/auto-select inpainting")
    p.add_argument("--pin", dest="pins", action="append", default=[], help="localized click-to-pin edit X,Y:instruction (repeatable)")
    p.add_argument("--outpaint", help="drag-edge outpaint margins LEFT,TOP,RIGHT,BOTTOM in pixels (e.g. 128,0,128,0)")
    p.add_argument("--lora", dest="loras", action="append", default=[], help="style LoRA PATH or PATH:SCALE (repeatable, mflux engines)")
    p.add_argument("--draft", action="store_true", help="Quick draft (8 steps instead of 12 on Ideogram 4.6 Dev)")
    p.add_argument("--steps", type=int, help="explicit step count (Ideogram 4.6 Dev)")
    p.add_argument("--magic-prompt", dest="magic_prompt", action="store_true", help="expand prompt locally with Magic Prompt (Ideogram 4.6 Dev)")
    p.add_argument("--no-magic-prompt", dest="no_magic_prompt", action="store_true", help="disable Magic Prompt")
    p.add_argument("--no-snapback", dest="no_snapback", action="store_true", help="disable Snapback pixel preservation on edits")
    p.add_argument("--no-color-calibrate", dest="no_color_calibrate", action="store_true", help="disable CIE-Lab colour calibration on canvas edits")
    p.add_argument("--mask-feather", dest="mask_feather", type=float, help="mask edge feather radius in pixels (default 24)")
    p.add_argument("--tree-id", dest="tree_id", help="Image Edit Tree id to record this version under")
    p.add_argument("--parent-id", dest="parent_id", help="Image Edit Tree parent node id to branch from")
    p.add_argument("--community-repo", dest="community_repo", help="third-party Hugging Face repo id (owner/name) for community_mflux")
    p.add_argument("--community-family", dest="community_family", help="optional mflux family override for --community-repo")
    p.add_argument("--community-ack", dest="community_ack", action="store_true", help="acknowledge third-party community model non-endorsement notice")
    finishing(p)
    p = make("segment", cmd_segment, "auto-select subject/background or multi-point click-anything RGBA cutout")
    p.add_argument("path", help="local image path")
    p.add_argument("--mode", default="subject", choices=["subject", "background", "point"])
    p.add_argument("--point", help="single normalized X,Y point in [0,1] for --mode point")
    p.add_argument("--points", help="JSON list of {x,y,positive} prompts for SAM 2.1 multi-point segmentation")
    p.add_argument("--feather", type=float, default=2.0)
    p.add_argument("--no-decontaminate", dest="no_decontaminate", action="store_true")
    p.add_argument("--record-tree", dest="record_tree", action="store_true")
    p.add_argument("--tree-id", dest="tree_id", default="")
    p.add_argument("--parent-id", dest="parent_id", default="")
    p.add_argument("--label", default="")
    p = make("split-layers", cmd_split_layers, "split foreground subjects into RGBA layers + LaMa background")
    p.add_argument("path", help="local image path")
    p.add_argument("--no-decontaminate", dest="no_decontaminate", action="store_true")
    p = make("extract-layer", cmd_extract_layer, "pop a masked object into its own RGBA layer + LaMa background")
    p.add_argument("path", help="local image path")
    p.add_argument("--mask", dest="mask_path", required=True, help="grayscale mask PNG path")
    p.add_argument("--name", default="Extracted Layer")
    p.add_argument("--no-decontaminate", dest="no_decontaminate", action="store_true")
    p = make("erase-object", cmd_erase_object, "1-click local LaMa MPS neural object removal")
    p.add_argument("path", help="local image path")
    p.add_argument("--mask", dest="mask_path", required=True, help="grayscale mask PNG path")
    p.add_argument("--record-tree", dest="record_tree", action="store_true")
    p.add_argument("--tree-id", dest="tree_id", default="")
    p.add_argument("--parent-id", dest="parent_id", default="")
    p.add_argument("--label", default="Erase Object")
    p = make("upscale", cmd_upscale, "local 2x image upscaler (Real-ESRGAN MPS / fast fallback)")
    p.add_argument("path", help="local image path")
    p.add_argument("--scale", type=int, choices=[2], default=2)
    p.add_argument("--mode", default="fast")
    p.add_argument("--record-tree", dest="record_tree", action="store_true")
    p.add_argument("--tree-id", dest="tree_id", default="")
    p.add_argument("--parent-id", dest="parent_id", default="")
    p = make("image-tree", cmd_image_tree, "list, inspect, or add nodes to the Image Edit Tree")
    p.add_argument("--id", dest="tree_id", default=None, help="fetch a single tree by id (or target tree for --add)")
    p.add_argument("--add", help="local PNG path to record as a version/branch node")
    p.add_argument("--parent-id", dest="parent_id", default="")
    p.add_argument("--label", default="Version")
    p.add_argument("--op", default="snapshot")
    p.add_argument("--rgba", action="store_true")
    p = make("image-meta", cmd_image_meta, "read embedded Phosphene PNG chunk / sidecar metadata")
    p.add_argument("path", help="local PNG path")
    p = make("image-tools", cmd_image_tools, "check local image tool readiness or install a permissive tool")
    p.add_argument("--download", choices=["lama", "sam2", "realesrgan_x2"],
                   help="user-approved download of a verified permissive local tool")
    p = make("community-models", cmd_community_models, "search independent third-party Hugging Face MLX models (unendorsed)")
    p.add_argument("query", nargs="?", default="")
    p.add_argument("--family", default="all", choices=["all", "flux2", "flux1", "z_image_turbo", "qwen", "fibo"])
    p.add_argument("--limit", type=int, default=20)
    if stage_is_out():
        p = make("stage", cmd_stage, "the 3D Cinema Stage (Phosphene Pro, beta): list what it offers, or use one of them")
        p.add_argument("what", nargs="?", help="a name from the list")
        p.add_argument("--args", help="JSON object with that tool's arguments")
    p = make("speech", cmd_speech, "text to speech")
    p.add_argument("text")
    p.add_argument("--voice")
    p.add_argument("--speed", type=float)
    # No --label here or on music: the studio names a speech or music job itself
    # (make_job), and no form field sets it, so the option did nothing.
    finishing(p, label=False)
    p = make("music", cmd_music, "make a song or an instrumental")
    p.add_argument("style", help="the style: genre, instruments, mood")
    p.add_argument("--lyrics", help="a text file with the lyrics (none = instrumental)")
    p.add_argument("--instrumental", action="store_true")
    p.add_argument("--seconds", type=int)
    p.add_argument("--title")
    finishing(p, label=False)
    p = make("jobs", cmd_jobs, "running, queued and recent jobs")
    p.add_argument("--limit", type=int, default=10)
    p = make("wait", cmd_wait, "wait for a job to finish")
    p.add_argument("job")
    p.add_argument("--out")
    p.add_argument("--timeout", type=float, default=3600)
    p = make("fetch", cmd_fetch, "copy a finished job's files")
    p.add_argument("job")
    p.add_argument("--out", required=True)
    p = make("stop", cmd_stop, "stop the running job")
    p.add_argument("job", nargs="?")
    p = make("open-cut", cmd_open_cut, "turn a cut spec (JSON) into a film in the Editor, ready to edit by hand")
    p.add_argument("spec", help="the cut spec file (phosphene_cut: 1; see docs/API.md)")
    p.add_argument("--no-wait", action="store_true", help="answer before the proxies are built")
    make("mcp-config", cmd_mcp_config, "the MCP server entry for agent tools")
    return ap


def main(argv=None) -> int:
    args = build_parser().parse_args(argv)
    try:
        ph = None if args.fn in (cmd_servers, cmd_mcp_config) else Phosphene(args.url)
        return args.fn(args, ph)
    except NotRunning as e:
        _print(args, {"ok": False, "error": str(e), "code": "not_running"}, str(e))
        return 3
    except PhospheneError as e:
        _print(args, {"ok": False, "error": str(e), "status": e.status, **({"detail": e.body} if e.body else {})}, str(e))
        return 1


if __name__ == "__main__":
    sys.exit(main())
