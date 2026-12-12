"""One Shot — its own door (2026-09-08).

A One Shot is one continuous shot of 30 s – 2 min that never cuts, rendered
as parts that continue from each other's last frame (`run_take_job_inner`).
It used to be a mode chip on the video form; it is a workflow tab now, and
these routes are its API — the same document the tab posts:

  POST /oneshot            {prompt, seconds, engine, quality, beats, camera,
                            image, character_id, handoff, light_lock, retake,
                            seed, label, ...} → {ok, id, plan}
  GET  /oneshot/options    what this Mac can do: engines, qualities, characters
  GET  /oneshot/estimate   ?engine&quality&seconds → parts, minutes, eta
  POST /oneshot/plan       {prompt, seconds, engine} → {ok, beats}  (20–40 s)
  GET  /oneshot/status     the running take, its parts, verdicts and log

`P.oneshot_form()` maps the document onto the make_job form, so the tab, the
API and /queue/add render exactly the same job. `P` is assigned by
mlx_ltx_panel at import-wiring time — see panel/__init__.py.
"""
from __future__ import annotations

from urllib.parse import parse_qs

from panel.routes import get, post

P = None  # the running mlx_ltx_panel module; assigned at wiring time

MAX_ONESHOT_JSON = 256 * 1024


def _read_document(h, ctype) -> dict | None:
    """The request as one flat dict: a JSON object, or a form (each field's
    first value). Answers the error itself and returns None when it did."""
    if (ctype or "").startswith("application/json"):
        try:
            length = int(h.headers.get("Content-Length") or "0")
        except ValueError:
            h._json({"ok": False, "error": "invalid Content-Length"}, 400); return None
        if length <= 0:
            h._json({"ok": False, "error": "Content-Length required for JSON body"}, 411); return None
        if length > MAX_ONESHOT_JSON:
            h._json({"ok": False, "error": f"body too large (max {MAX_ONESHOT_JSON} bytes)"}, 413); return None
        try:
            doc = P.json.loads(h.rfile.read(length).decode() or "{}")
        except (P.json.JSONDecodeError, UnicodeDecodeError):
            h._json({"ok": False, "error": "invalid JSON body"}, 400); return None
        if not isinstance(doc, dict):
            h._json({"ok": False, "error": "the body must be a JSON object"}, 400); return None
        return doc
    rb = h._read_form_body()
    if rb is None:
        return None
    _body, form = rb
    return {k: (v[0] if isinstance(v, list) and v else v) for k, v in form.items()}


@post("/oneshot")
def post_oneshot(h, path, qs, ctype) -> None:
    doc = _read_document(h, ctype)
    if doc is None:
        return
    form, err = P.oneshot_form(doc)
    if err:
        h._json({"ok": False, "error": err}, 400); return
    err = P._validate_character_quality(form)
    if err:
        h._json({"ok": False, "error": err}, 400); return
    try:
        job = P.make_job(form)
    except P.ReferencesRequestError as exc:
        h._json({"ok": False, **exc.refusal}, 400); return
    except P.CharacterRequestError as exc:
        h._json({"ok": False, "error": str(exc)}, 400); return
    _h3_ref = P.h3_job_settings_refusal(job.get("params") or {})
    if _h3_ref:
        h._json({"ok": False, "error": _h3_ref[1], "code": _h3_ref[0]}, 400); return
    refusal = P.h3_refs_refusal(job["params"])
    if refusal:
        h._json(refusal, 400); return
    take = (job.get("params") or {}).get("take") or {}
    if not take:
        # make_job refused the take (it logs why) — say so instead of queueing a clip
        h._json({"ok": False, "error": "the request did not become a One Shot — check seconds and engine"}, 400); return
    # H71: refuse before queueing when the base video model is missing.
    _base = P.base_models_refusal(job.get("params") or {})
    if _base:
        h._json({"ok": False, **_base}, 400); return
    # 4.19.8: a model whose licence asks for an "I accept" (model_licences.py).
    _lic = P.job_licence_refusal(job.get("params") or {})
    if _lic:
        h._json(_lic, 451); return
    with P.QUEUE_COND:
        P.STATE["queue"].append(job)
        P.QUEUE_COND.notify_all()
    P.persist_queue()
    engine = "h3" if take.get("engine") == "h3" else "ltx"
    quality = (form.get("h3_quality") or form.get("quality") or form.get("quality_choice") or [""])[0]
    minutes = P.take_estimate_minutes(engine, quality, take.get("seconds"))
    h._json({"ok": True, "id": job["id"],
             "plan": {"seconds": take.get("seconds"), "parts": len(take.get("parts") or []),
                      "beats": take.get("beats"), "engine": engine, "handoff": take.get("handoff"),
                      "minutes": minutes, "eta": (P._fmt_eta(minutes) if minutes else None)}})


@get("/oneshot/options")
def get_oneshot_options(h, parsed) -> None:
    h._json(P.oneshot_options())


@get("/oneshot/estimate")
def get_oneshot_estimate(h, parsed) -> None:
    q = parse_qs(parsed.query)
    engine = (q.get("engine", ["ltx"])[0] or "ltx").strip().lower()
    quality = (q.get("quality", [""])[0] or "").strip().lower()
    seconds = (q.get("seconds", ["0"])[0] or "0").strip()
    plan = P.take_plan(seconds, engine)
    if not plan:
        h._json({"ok": False, "error": f"seconds must be one of {list(P.TAKE_SECONDS)}",
                 "choices": list(P.TAKE_SECONDS)}, 400); return
    minutes = P.take_estimate_minutes(engine, quality, seconds)
    # VA-16: the ceiling if every part hits its worst case (a light-drift
    # retake plus every lip-sync retake) — a mechanism-derived bound, shown
    # as "up to", not a second point estimate.
    minutes_worst = P.take_estimate_minutes_worst(engine, quality, seconds)
    h._json({"ok": True, "seconds": plan["seconds"], "beats": plan["beats"],
             "parts": len(plan["parts"]), "beats_per_part": plan["beats_per_part"],
             "part_seconds": (15 if plan["engine"] == "h3" else P.TAKE_LTX_PART_FRAMES // 24),
             "engine": plan["engine"], "minutes": minutes,
             "eta": (P._fmt_eta(minutes) if minutes else None),
             "minutes_worst": minutes_worst,
             "eta_worst": (P._fmt_eta(minutes_worst) if minutes_worst else None)})


@post("/oneshot/plan")
def post_oneshot_plan(h, path, qs, ctype) -> None:
    doc = _read_document(h, ctype)
    if doc is None:
        return
    res = P.oneshot_plan_beats(doc.get("prompt"), doc.get("seconds") or 60, doc.get("engine") or "ltx")
    h._json(res, 200 if res.get("ok") else (409 if res.get("needs_pack") else 400))


@get("/oneshot/status")
def get_oneshot_status(h, parsed) -> None:
    h._json(P.oneshot_status())
