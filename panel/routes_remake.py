"""Remake (25 Nov 2026): a video you bring, with someone or something else in it.

Remake is Motion Control with a start picture (see the REMAKE block in
mlx_ltx_panel.py). The render itself is an ordinary queue job
(`mode=control`, `control_start_image`, `remake=1`); these two routes are
what the page needs before that job exists:

  POST /remake/source  {path}                    -> the clip's first frame as a picture, the size and
                                                    length the Remake will have, time and memory for it,
                                                    and which picture model can make the start picture
  POST /remake/frame   {frame, person?, request?, describe?, consent, width?, height?}
                                                 -> a new start picture: the person from `person` put
                                                    into `frame`, or `frame` changed as `request` says

`P` is assigned by mlx_ltx_panel at import-wiring time; see panel/__init__.py.
"""
from __future__ import annotations

from urllib.parse import parse_qs

from panel.routes import post, get

P = None  # the running mlx_ltx_panel module; assigned at wiring time

MAX_REMAKE_JSON = 64 * 1024


def _json_body(h):
    try:
        length = int(h.headers.get("Content-Length") or "0")
    except ValueError:
        h._json({"ok": False, "error": "invalid Content-Length"}, 400); return None
    if length <= 0 or length > MAX_REMAKE_JSON:
        h._json({"ok": False, "error": "a small JSON body is required"}, 400); return None
    try:
        payload = P.json.loads(h.rfile.read(length).decode() or "{}")
    except (P.json.JSONDecodeError, UnicodeDecodeError):
        h._json({"ok": False, "error": "invalid JSON body"}, 400); return None
    if not isinstance(payload, dict):
        h._json({"ok": False, "error": "invalid JSON body"}, 400); return None
    return payload


def _owned(value: str) -> str:
    """A path the Studio keeps: a pasted file is copied into uploads (the same
    rule every other reference follows), an upload or output is used in place."""
    value = P.normalize_pasted_path(str(value or ""))
    if not value:
        return ""
    src = P.Path(value)
    if not src.is_file():
        return ""
    src = src.resolve()
    try:
        from panel.routes_files import _output_roots
        if any(src.is_relative_to(r) for r in _output_roots()):
            return str(src)
    except Exception:                                              # noqa: BLE001
        pass
    return P.copy_attached_reference(str(src))


def _nearest_aspect(w: int, h: int) -> str:
    """The picture engine's own shape nearest the clip's (review S3): a
    vertical clip's start picture is drawn vertical, not 16:9 then cropped."""
    if not (w and h):
        return "16:9"
    shapes = {"16:9": 16 / 9, "4:3": 4 / 3, "1:1": 1.0, "3:4": 3 / 4, "9:16": 9 / 16}
    r = w / float(h)
    return min(shapes, key=lambda k: abs(shapes[k] - r))


def _auto_frame_block() -> dict:
    eng = P.remake_frame_engine()
    locked = P.remake_auto_frame_refusal()
    return {**eng, "locked": bool(locked), "locked_reason": (locked or {}).get("error", "")}


def _h3_block(src: str, stem: str) -> dict:
    """The same clip on Hailuo H3 Remake (L256): its own canvas, length, first frame and options.
    Never refuses the LTX-2.5 Remake: when H3 cannot run here it says why in `status`."""
    try:
        state = P.h3_remake_status()
        out = {"status": state}
        w, h, frames, duration = P._remake_jobs.canvas(src)
        if not w or not h:
            return out
        fps = float(P.h3_remake_spec()["fps"])
        frame = P.UPLOADS / "remake" / f"{stem}_first_{w}x{h}_{int(P.time.time())}.png"
        P.subprocess.run(
            [str(P.FFMPEG), "-loglevel", "error", "-y", "-i", src, "-frames:v", "1", "-update", "1",
             "-vf", (f"scale={w}:{h}:force_original_aspect_ratio=increase:flags=lanczos,"
                     f"crop={w}:{h}"), str(frame)],
            check=True, capture_output=True, timeout=60)
        used = round(frames / fps, 2)
        too_small = ((state["reason"] == "mac_too_small" and not state.get("offer"))
                     or state["reason"] in ("h3_missing", "needs_full"))
        out.update({
            "width": w, "height": h, "frames": frames, "fps": fps,
            "frame": str(frame), "frame_url": f"/image?path={P.quote(str(frame))}",
            "used_seconds": used, "trimmed": bool(duration and duration > used + 0.3),
            "estimate": P._remake_jobs.estimate(),
            "too_big": P._remake_jobs.message(state) if too_small else "",
        })
        return out
    except Exception as exc:                                       # noqa: BLE001
        return {"status": {"reason": "unavailable", "options": {}}, "error": str(exc)[:200]}


@post("/remake/source")
def post_remake_source(h, path, qs, ctype) -> None:
    payload = _json_body(h)
    if payload is None:
        return
    try:
        src = _owned(payload.get("path"))
    except ValueError as exc:
        h._json({"ok": False, "error": str(exc)}, 400); return
    if not src:
        h._json({"ok": False, "error": "This video is no longer where it was. Pick it again."}, 404)
        return
    unreadable = P.unreadable_video_refusal(src, "video")
    if unreadable:
        h._json({"ok": False, "error": unreadable}, 400); return
    width, height, frames, duration = P.remake_canvas(src)
    if not width or not height:
        h._json({"ok": False, "error": "Phosphene could not read the size of this video. "
                                       "Try an MP4 or MOV file."}, 400)
        return
    out_dir = P.UPLOADS / "remake"
    out_dir.mkdir(parents=True, exist_ok=True)
    stem = P._unicode_slug(P.Path(src).stem, max_chars=60, fallback="clip")
    frame = out_dir / f"{stem}_first_{width}x{height}_{int(P.time.time())}.png"
    try:
        # The first frame on the render's own canvas (scale to cover, centre
        # crop), so the picture that gets edited is the picture that renders.
        P.subprocess.run(
            [str(P.FFMPEG), "-loglevel", "error", "-y", "-i", src, "-frames:v", "1", "-update", "1",
             "-vf", (f"scale={width}:{height}:force_original_aspect_ratio=increase:flags=lanczos,"
                     f"crop={width}:{height}"), str(frame)],
            check=True, capture_output=True, timeout=60)
    except Exception:                                              # noqa: BLE001
        h._json({"ok": False, "error": "Phosphene could not take the first frame from this video."}, 500)
        return
    if not frame.is_file() or frame.stat().st_size == 0:
        h._json({"ok": False, "error": "Phosphene could not take the first frame from this video."}, 500)
        return
    used_seconds = round(frames / float(P.FPS), 1)
    h._json({
        "ok": True, "path": src, "name": P.Path(src).name,
        "frame": str(frame), "frame_url": f"/image?path={P.quote(str(frame))}",
        "width": width, "height": height, "frames": frames,
        "duration": round(duration, 2), "used_seconds": used_seconds,
        "trimmed": bool(duration and duration > used_seconds + 0.3),
        "estimate": P.remake_estimate(width, height, frames),
        "auto_frame": _auto_frame_block(),
        "default_prompt": P.REMAKE_DEFAULT_PROMPT,
        "too_big": P.remake_too_big_refusal(width, height, frames) or "",
        "h3": _h3_block(src, stem),
    })


@post("/remake/frame")
def post_remake_frame(h, path, qs, ctype) -> None:
    payload = _json_body(h)
    if payload is None:
        return
    # The one switch (REMAKE_AUTO_FRAME_OPEN): open to everyone today.
    locked = P.remake_auto_frame_refusal()
    if locked:
        h._json({"ok": False, **locked}, 403); return
    # The rights confirmation comes before any picture of a real person is made.
    if P.remake_consent_refusal({"remake": "1", "remake_consent": payload.get("consent")}):
        h._json({"ok": False, "code": "remake_consent", "error": P.REMAKE_CONSENT_REFUSAL}, 400); return
    try:
        frame = _owned(payload.get("frame"))
        person = _owned(payload.get("person")) if payload.get("person") else ""
    except ValueError as exc:
        h._json({"ok": False, "error": str(exc)}, 400); return
    if not frame:
        h._json({"ok": False, "error": "The first frame is missing. Pick the video again."}, 404)
        return
    request = " ".join(str(payload.get("request") or "").split())[:600]
    # The canvas the picture is fitted to: positive, at most the Remake size
    # (review L5: an unchecked size went straight to ffmpeg).
    try:
        cw = max(0, int(payload.get("width") or 0))
        ch = max(0, int(payload.get("height") or 0))
    except (TypeError, ValueError):
        cw = ch = 0
    if str(payload.get("engine") or "") == "h3":
        # Hailuo H3 Remake renders on its own canvases (480x832 / 832x480), taller than LTX's 768 cap:
        # only one of those sizes is accepted (the nearest in shape), so the start picture lines up with
        # frame 0 instead of being cropped twice (5.0.102 review B1).
        try:
            canvases = [tuple(int(v) for v in c) for c in (P.h3_remake_spec() or {}).get("canvases") or ()]
        except (TypeError, ValueError):
            canvases = []
        if canvases and cw and ch:
            cw, ch = min(canvases, key=lambda c: abs(c[0] / c[1] - cw / ch))
        elif canvases:
            cw = ch = 0
    else:
        cw, ch = min(cw, P.REMAKE_MAX_SIDE), min(ch, P.REMAKE_MAX_SIDE)
    # The description of the person (the same words go to the video step).
    describe = " ".join(str(payload.get("describe") or "").split())[:600]
    if payload.get("person") and not person:
        h._json({"ok": False, "error": "This photo is no longer where it was. Pick it again."}, 404)
        return
    if not person and not request:
        h._json({"ok": False, "error": "Add a photo of the person, or say what to change in the frame."}, 400)
        return
    eng = P.remake_frame_engine()
    if not eng.get("ready"):
        h._json({"ok": False, "error": eng.get("reason") or "No picture model is ready.",
                 "code": "pack_missing"}, 400)
        return
    keep_worn = P._remake_on(payload.get("keep_worn"))
    if person:
        base = P.REMAKE_FRAME_PROMPT_PERSON_KEEP_WORN if keep_worn else P.REMAKE_FRAME_PROMPT_PERSON
        extra = " ".join(x.rstrip(".") + "." for x in (request, describe) if x)
        prompt = base + (f" Also: {extra}" if extra else "")
        refs = [frame, person]
    else:
        prompt = (request.rstrip(".") + "." + (f" {describe.rstrip('.')}." if describe else "")
                  + P.REMAKE_FRAME_PROMPT_EDIT_TAIL)
        refs = [frame]
    engine = eng["engine"]
    try:
        cfg = P._build_image_engine_config(engine, form={})
    except ValueError as exc:
        h._json({"ok": False, "error": str(exc)}, 400); return
    lic = P.licence_refusal_for(P.model_licences.licence_for_image_cfg(cfg))
    if lic:
        h._json(lic, 451); return
    out_dir = P.UPLOADS / "remake" / str(int(P.time.time() * 1000))
    out_dir.mkdir(parents=True, exist_ok=True)
    if not P._GPU_LOCK.acquire(blocking=False):
        h._json({"ok": False, "code": "busy",
                 "error": "A render is running. Press Remake again when it has finished."}, 429)
        return
    P.gpu_gate_mark("image")
    t0 = P.time.time()
    try:
        try:
            P._preflight_image_job(cfg, engine_override=engine, refs=len(refs))
            P.push(f"[remake] making the start picture with {eng['name']} "
                   f"({'person photo' if person else 'request'})")
            candidates = P.agent_image_engine.generate(
                prompt=prompt, n=1, aspect="match" if cfg.kind == "h3image" else _nearest_aspect(cw, ch),
                output_dir=out_dir, base_seed=None, refs=refs, config=cfg,
                on_log=lambda line: P.push(f"[image] {line}"))
        except P.RenderRefused as exc:
            h._json({"ok": False, "error": str(exc), "code": getattr(exc, "reason", "refused")}, 400); return
        except FileNotFoundError as exc:
            h._json({"ok": False, "error": str(exc), "code": "pack_missing"}, 404); return
        except Exception as exc:                                   # noqa: BLE001
            name = type(exc).__name__
            if "Cancel" in name:
                h._json({"ok": False, "error": "Stopped.", "code": "cancelled"}, 409); return
            h._json({"ok": False, "error": P.friendly_job_error(str(exc)) if hasattr(P, "friendly_job_error")
                     else str(exc)}, 500)
            return
    finally:
        P.gpu_gate_unmark()
        P._GPU_LOCK.release()
    png = next((c.get("png_path") for c in candidates if c.get("png_path")), "")
    if not png or not P.Path(png).is_file():
        h._json({"ok": False, "error": "The picture model finished without a picture. Try again."}, 500)
        return
    # On the render's canvas, like the first frame it replaces.
    try:
        if cw and ch:
            png = P.remake_fit_start_image(png, cw, ch)
    except Exception:                                              # noqa: BLE001
        pass
    # Hailuo H3 Remake (L256): match the source camera's softness, exposure and subtle grain so
    # the start picture blends like real footage instead of carrying an AI gloss into the clip.
    if str(payload.get("engine") or "") == "h3":
        try:
            png = P.remake_match_source_optics(png, frame)
        except Exception:                                          # noqa: BLE001
            pass
    h._json({"ok": True, "path": png, "url": f"/image?path={P.quote(str(png))}",
             "engine": eng["name"], "seconds": round(P.time.time() - t0, 1)})


@get('/remake/status')
def get_remake_status(h, parsed):
    """Hailuo H3 Remake on this Mac (L256): offered options, setup and the adapter download."""
    option = (parse_qs(parsed.query).get('option') or [None])[0]
    h._json({**P.h3_remake_status(option), 'download': dict(P._h3_remake_dl_state)})


@post('/h3/remake/install')
def post_remake_install(h, path, qs, ctype):
    refusal = P.licence_refusal_for('h3')
    if refusal:
        h._json(refusal, 451); return
    option = (qs.get('option') or [None])[0] if isinstance(qs, dict) else None
    result = P._remake_jobs.install(option) if option else P._remake_jobs.install()
    h._json(result, 200 if result.get('ok') else 403)
