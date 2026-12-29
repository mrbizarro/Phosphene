"""/models family routes — moved out of the chain (slice 4).

Bodies are verbatim from mlx_ltx_panel.py's do_GET/do_POST chains except
the two mechanical renames the move forces: `self` -> `h`, and panel
globals -> `P.<name>`. See panel/routes_stats.py for the pattern and
panel/__init__.py for why P is assigned rather than imported.
"""
from __future__ import annotations

import json
from urllib.parse import parse_qs

from panel.routes import get, post
import model_choices
import model_center

P = None  # the running mlx_ltx_panel module; assigned at wiring time


@post("/models/video")
def post_models_video(h, path, qs, ctype) -> None:
    if h._read_form_body() is None:
        return
    # 5.0.40: the video model is LTX - its licence screen before the download.
    _lic = P.licence_refusal_for("ltx")
    if _lic:
        h._json(_lic, 451); return
    model_choices.asked_again(P, "ltx")
    code, payload = P.request_video_models()
    h._json(payload, code)


@post("/models/reuse-pinokio")
def post_models_reuse_pinokio(h, path, qs, ctype) -> None:
    _rb = h._read_form_body()
    if _rb is None:
        return
    body, form = _rb
    key = (form.get("repo_key", [""])[0] or "").strip()
    h._json(*P.pinokio_reuse_pack(key))


@post("/models/download")
def post_models_download(h, path, qs, ctype) -> None:
    _rb = h._read_form_body()
    if _rb is None:
        return
    body, form = _rb
    # POST { repo_key: "q4" | "gemma" | "q8" }
    # Validates the key against required_files.json (so the user
    # can't trick the panel into running `hf download` on an
    # arbitrary repo by faking the form). One slot — return 409
    # if a download is already in progress.
    key = (form.get("repo_key", [""])[0] or "").strip()
    repo = next((r for r in P._repos() if r.get("key") == key), None)
    if not repo:
        h._json({"error": f"unknown repo key: {key!r}. Valid keys: "
                             f"{[r['key'] for r in P._repos()]}"}, 400); return
    model_choices.asked_again(P, "repo:" + key)
    # A GitHub-release-mirrored pack does not go through `hf` at all
    # (scripts/fetch_pack_release.py is stdlib-only), so a missing hf
    # binary must not block the one lane that never needed it.
    # Mac app: the app is fetching this pack itself (app_models.json). Two
    # fetchers writing (or a repair deleting) one folder is not safe - refuse.
    reason = P.model_path_problem(repo, write=True)
    if reason:
        h._json({"error": reason}, 409); return
    if P.app_models_owns(repo):
        h._json({"error": "This model is already downloading in the background.",
                 "app_downloading": True}, 409); return
    if P.HF_BIN is None and (repo.get("mirror") or {}).get("kind") != "github-release":
        h._json({"error": "hf binary not found. Reinstall Phosphene "
                             "or install huggingface_hub>=1.0 in the venv."}, 500); return
    reason = P.model_download_room([repo])
    if reason:
        h._json({"error": reason}, 507); return
    # 5.0.40: an LTX pack shows the LTX licence screen before it downloads
    # (after the refusals above: no screen for a download that cannot start).
    _lic = P.repo_licence_refusal(repo)
    if _lic:
        h._json(_lic, 451); return
    with P.DOWNLOAD_LOCK:
        busy = P.DOWNLOAD["active"]
        busy_key = P.DOWNLOAD.get("key")
        busy_bg = bool(P.DOWNLOAD.get("background"))
        busy_repo = P.DOWNLOAD.get("repo_id")
        if not busy:
            P.DOWNLOAD["active"] = True
            P.DOWNLOAD["background"] = False
            P.DOWNLOAD["key"] = key
            P.DOWNLOAD["repo_id"] = repo["repo_id"]
            P.DOWNLOAD["started_ts"] = P.time.time()
            P.DOWNLOAD["last_line"] = "starting…"
    if busy:
        # 4.20: the background fetcher holds the slot after a fresh install. A
        # click for the pack it is fetching is already being served, and a
        # click for one queued behind it moves that one to the front - the
        # user asked for it, a 409 would only make them wait without saying so.
        if busy_bg and busy_key == key:
            h._json({"ok": True, "key": key, "already": True,
                     "note": "Already downloading in the background."}); return
        if busy_bg and P.deferred_prioritize(key):
            h._json({"ok": True, "key": key, "queued": True,
                     "note": "Queued next - it starts when the current background "
                             "download finishes."}, 202); return
        h._json({"error": f"another download is in progress: "
                             f"{busy_repo}. Wait for it to finish "
                             f"(or click Cancel)."}, 409); return
    P.threading.Thread(target=P._download_thread, args=(repo,), daemon=True).start()
    h._json({"ok": True, "key": key, "repo_id": repo["repo_id"]}); return


@post("/models/remove")
def post_models_remove(h, path, qs, ctype) -> None:
    gpu = getattr(P, "_GPU_LOCK", None)
    if gpu is not None and not gpu.acquire(blocking=False):
        h._json({"error": "Stop running jobs first."}, 409)
        return
    try:
        # Keep job admission locked until removal completes, including legacy links.
        with P.LOCK:
            if P.STATE.get("current") or P.STATE.get("queue") or model_choices.RUNNING.locked():
                h._json({"error": "Stop queued or running jobs and downloads first."}, 409)
                return
            return _post_models_remove_idle(h, path, qs, ctype)
    finally:
        if gpu is not None:
            gpu.release()


def _post_models_remove_idle(h, path, qs, ctype) -> None:
    _rb = h._read_form_body()
    if _rb is None:
        return
    body, form = _rb
    # POST { repo_key } — free the space a retired pack is holding.
    #
    # It REFUSES THREE THINGS, server-side, and says which. This is the
    # one endpoint in the panel that deletes multi-GB weights, so the
    # refusals are here rather than in the UI that calls it: a stale
    # tab, a replayed request or a curl must hit the same wall the
    # button does.
    #
    # And it NEVER TAKES A PATH FROM THE CLIENT. Every branch resolves
    # its own paths out of the registry from a key, so the worst a
    # malicious caller can do is delete a pack the registry names —
    # which is exactly what the button does.
    key = (form.get("repo_key", [""])[0] or "").strip()

    # (2) a download in flight is using that folder.
    with P.DOWNLOAD_LOCK:
        busy_key = P.DOWNLOAD.get("key") if P.DOWNLOAD["active"] else None

    targets: list[P.Path] = []
    label = ""
    if key == "music":
        with P.LOCK:
            jobs = [P.STATE.get("current")] + list(P.STATE.get("queue") or [])
            if any(j and (j.get("params") or {}).get("engine") == "music" for j in jobs):
                h._json({"error": "Music is queued or rendering — stop or remove those jobs first."}, 409); return
        targets = [P.MUSIC_MODELS] if P.MUSIC_MODELS.is_dir() else []
        label = "YuE2 weights"
    elif key.startswith("version:"):
        vid = key.split(":", 1)[1]
        ver = next((v for v in P.MODEL_VERSIONS if v["id"] == vid), None)
        if not ver:
            h._json({"error": f"unknown model version: {vid!r}"}, 400); return
        # (1) never the model this build renders with — and never the
        # REGISTRY DEFAULT either. Pinned back with
        # LTX_MODEL_VERSION=ltx23, `active` is ltx23, so this check
        # alone would have happily deleted 80 GB of 2.5: the generation
        # the product ships with, that the very next unset of that env
        # var boots into with no weights at all.
        if vid == P.ACTIVE_MODEL_VERSION:
            h._json({"error": "That's the model this build renders with."}, 400); return
        if (next((v for v in P.MODEL_VERSIONS if v["id"] == vid), {}) or {}).get("default"):
            h._json({"error": "That's the generation this build boots "
                                 "into by default — it is only inactive "
                                 "because LTX_MODEL_VERSION is set."}, 400); return
        for pack in ver.get("packs", ()):
            if busy_key and P._quant_for_repo_key(busy_key, vid) == pack["quant"]:
                h._json({"error": "A download is using that folder — "
                                     "cancel it first."}, 409); return
            p = P.Path(pack["path"])
            if p.is_dir():
                targets.append(p)
        label = f"{ver['label']}"
    else:
        repo = next((r for r in P._repos() if r.get("key") == key), None)
        # (3) not registered.
        if not repo:
            h._json({"error": f"unknown repo key: {key!r}"}, 400); return
        if busy_key == key:
            h._json({"error": "A download is using that folder — "
                                 "cancel it first."}, 409); return
        if P.app_models_owns(repo):
            h._json({"error": "This model is downloading in the background — "
                              "try again when it finishes.",
                     "app_downloading": True}, 409); return
        addon_key = P.model_version().get("hq_addon_repo_key")
        if key == addon_key:
            # The add-on has no directory of its own: delete exactly the
            # two files it consists of, BY NAME. A directory walk here
            # would delete the q8 pack.
            base = P.pack_path("q8")
            targets = [base / n for n in P.hq_weights().values()]
            label = f"{P.model_version()['label']} High add-on"
        else:
            _q = P._quant_for_repo_key(key)
            if _q and _q in P.version_quants():
                h._json({"error": "That's the model this build renders with."}, 400); return
            if key == "gemma":
                h._json({"error": "Gemma 3 is also what Enhance and the "
                                     "Storyboard planner run on."}, 400); return
            # A directory SHARED by several repos must never be
            # rmtree'd by key: the three IC-LoRAs all resolve
            # mlx_models/loras/ic, so removing one would take all
            # three. When the directory is shared, delete exactly this
            # repo's own declared files — the same rule the HQ add-on
            # branch above follows, and for the same reason.
            p = P.repo_dir(repo)
            shared = sum(1 for o in P._repos()
                         if str(o.get("local_dir")) == str(repo.get("local_dir"))) > 1
            if shared:
                targets = [p / f for f in (repo.get("files") or [])]
            elif p.is_dir():
                targets.append(p)
            label = repo.get("name") or key

    # 4.19.10 (review): another process may be WRITING one of these folders
    # (the Mac app's own download, a second studio). Take each folder's
    # one-writer lock (scripts/fetch_pack_release.py) before deleting, and
    # hold it until done, so no fetcher can be mid-write in what goes.
    locks = []
    for folder in dict.fromkeys(t if t.is_dir() else t.parent for t in targets):
        fd = P.pack_folder_lock(folder)
        if fd is None:
            P.pack_folder_unlock(locks)
            h._json({"error": "This model is downloading right now — try again "
                              "when it finishes."}, 409); return
        locks.append(fd)
    try:
        # 5.0.87 (review): never delete what lives outside this install's folders
        # (a link into another copy of Phosphene, another app, the user-wide Hugging
        # Face cache), and report what the disk really gets back: an APFS clone or a
        # hard link kept elsewhere frees nothing (the same rule as Manage models).
        # Checked once the writer locks are held, so "a download is using it"
        # is still the answer while something writes the folder.
        if targets and model_center.shared_elsewhere(P, targets):
            h._json({"error": "This model is stored in a folder another copy of Phosphene "
                              "or another app uses, so it is not removed here.",
                     "shared_elsewhere": True}, 409); return
        frees = model_center.measure(targets)[1] if targets else 0
        freed = _remove_targets(h, targets)
    finally:
        P.pack_folder_unlock(locks)
    if freed is None:
        return
    freed = min(freed, frees)
    P.push(f"[storage] removed {label} — {P._fmt_gb(freed)} freed")
    h._json({"ok": True, "freed": freed, "freed_label": P._fmt_gb(freed),
                "label": label}); return


def _remove_targets(h, targets) -> int | None:
    """Delete the resolved targets; None after answering a 500."""
    freed = 0
    for t in targets:
        try:
            if t.is_dir():
                freed += P._dir_size_bytes(t)
                P.shutil.rmtree(t)
            elif t.is_file():
                freed += t.stat().st_size
                t.unlink()
        except OSError as exc:
            P.push(f"[storage] could not remove {t}: {exc}")
            h._json({"error": f"could not remove {t.name}: {exc}"}, 500); return None
    return freed


@post("/models/cancel")
def post_models_cancel(h, path, qs, ctype) -> None:
    # Best-effort kill — the next status poll will see active=False.
    # `cancelled` is what stops the worker's retry loop (INST-07): killing the
    # process alone made the attempt look failed and the worker started the
    # next one. The slot itself stays held until the worker releases it, so a
    # new download cannot start and be wiped by the old worker's cleanup.
    pending = P.deferred_pending_keys()
    P.install_plan.stop_requested_packs(P.STATE_DIR)
    P.DEFERRED_WAKE.set()
    with P.DOWNLOAD_LOCK:
        was_active = P.DOWNLOAD["active"]
        rid = P.DOWNLOAD.get("repo_id")
        if was_active:
            P.DOWNLOAD["cancelled"] = True
    if not was_active:
        if pending:
            h._json({"ok": True}); return
        h._json({"error": "no active download"}, 404); return
    P._kill_active_download()
    P.push(f"[hf] cancel requested for {rid}")
    h._json({"ok": True}); return


@post("/models/verify")
def post_models_verify(h, path, qs, ctype) -> None:
    # On-demand structural integrity re-scan of installed weights.
    h._json(P._model_integrity(force=True)); return


@post("/models/verify-deep")
def post_models_verify_deep(h, path, qs, ctype) -> None:
    # Deep (checksum) re-scan: hash every installed weight + compare to
    # the published upstream SHA-256. Slow (~1-2 min/repo), so it runs in
    # a daemon thread and the client polls /status.deep_verify. Catches
    # right-size-but-wrong-content weights — the residual "mosaic" cause
    # header+size can't see (GitHub #18 / #5).
    with P._DEEP_VERIFY_LOCK:
        if P._DEEP_VERIFY["active"]:
            h._json({"ok": True, "active": True,
                        "progress": P._DEEP_VERIFY["progress"]}); return
        P._DEEP_VERIFY["active"] = True
        P._DEEP_VERIFY["result"] = None
        P._DEEP_VERIFY["started_ts"] = P.time.time()
        P._DEEP_VERIFY["progress"] = "starting…"
    P.threading.Thread(target=P._deep_verify_thread, daemon=True).start()
    h._json({"ok": True, "active": True}, 202); return


@post("/models/repair")
def post_models_repair(h, path, qs, ctype) -> None:
    _rb = h._read_form_body()
    if _rb is None:
        return
    body, form = _rb
    P.h3_status_invalidate()   # the 3 s /status memo must not outlive an install action
    # Re-download corrupt/partial weight files for a repo. We DELETE the
    # bad files first (hf skips files it believes are already complete,
    # so a same-size-but-corrupt file would never be re-fetched), then
    # run the normal resumable download. POST { repo_key }.
    key = (form.get("repo_key", [""])[0] or "").strip()
    repo = next((r for r in P._repos() if r.get("key") == key), None)
    if not repo:
        h._json({"error": f"unknown repo key: {key!r}"}, 400); return
    bad = [b["file"] for b in P._model_integrity(force=True)["bad"] if b["repo"] == key]
    # Union in deep (checksum) mismatches for this repo — right-size,
    # wrong-content files that header+size verification can't detect.
    with P._DEEP_VERIFY_LOCK:
        _dv_bad = (P._DEEP_VERIFY.get("result") or {}).get("bad", [])
    for _b in _dv_bad:
        if _b.get("repo") == key and _b.get("file") not in bad:
            bad.append(_b["file"])
    # H65: also include missing or wrong-size files (pack_file_ok decides) so
    # one-click Repair works on an incomplete pack, not only a complete-but-
    # corrupt one. Only these files are deleted (if partial) and re-downloaded.
    target = P.Q8_LOCAL_PATH if key == "q8" else P.repo_dir(repo)
    missing = P.pack_files_missing(P.Path(target), repo)
    targets = list(dict.fromkeys(bad + missing))
    if not targets:
        h._json({"ok": True, "nothing_to_repair": True,
                    "note": f"no missing or corrupt files detected for {key!r}"}); return
    reason = P.model_path_problem(repo, write=True)
    if reason:
        h._json({"error": reason}, 409); return
    # Mac app: the app is fetching this pack itself (app_models.json). Two
    # fetchers writing (or a repair deleting) one folder is not safe - refuse.
    if P.app_models_owns(repo):
        h._json({"error": "This model is already downloading in the background.",
                 "app_downloading": True}, 409); return
    if P.HF_BIN is None and (repo.get("mirror") or {}).get("kind") != "github-release":
        h._json({"error": "hf binary not found. Reinstall Phosphene."}, 500); return
    # 5.0.40: re-downloading an LTX pack shows the LTX licence screen first (after the refusals above).
    _lic = P.repo_licence_refusal(repo)
    if _lic:
        h._json(_lic, 451); return
    # CLAIM THE SLOT FIRST, delete second. This deleted the files and only
    # then found another download running — answering 409 "Wait or Cancel"
    # with nothing started to replace what it had just removed (Codex INST-11).
    with P.DOWNLOAD_LOCK:
        if P.DOWNLOAD["active"]:
            h._json({"error": f"another download is in progress: "
                                 f"{P.DOWNLOAD['repo_id']}. Wait or Cancel."}, 409); return
        P.DOWNLOAD["active"] = True
        P.DOWNLOAD["key"] = key
        P.DOWNLOAD["repo_id"] = repo["repo_id"]
        P.DOWNLOAD["started_ts"] = P.time.time()
        P.DOWNLOAD["last_line"] = "repairing…"
    # 4.19.10 (review): never delete files another process is writing (the
    # Mac app's own download): take the pack folder's one-writer lock for the
    # deletion, and give the slot back when it is held.
    locks = []
    for folder in dict.fromkeys([P.Path(target), P.repo_dir(repo)]):
        fd = P.pack_folder_lock(folder)
        if fd is None:
            P.pack_folder_unlock(locks)
            with P.DOWNLOAD_LOCK:
                P.DOWNLOAD.update({"active": False, "key": None, "repo_id": None,
                                   "started_ts": None})
            h._json({"error": "This model is downloading right now — try again "
                              "when it finishes."}, 409); return
        locks.append(fd)
    # The deep-check findings for this repo are CONSUMED by this repair. They
    # carry no file identity, so left in place a second Repair — after this
    # one had fetched good copies — would delete the now-valid files again.
    # A fresh deep check re-finds anything still wrong.
    with P._DEEP_VERIFY_LOCK:
        _dv = P._DEEP_VERIFY.get("result")
        if isinstance(_dv, dict) and _dv.get("bad"):
            _dv["bad"] = [b for b in _dv["bad"] if b.get("repo") != key]
    deleted = []
    try:
        for fname in targets:
            for cand in {P.Path(target) / fname, P.repo_dir(repo) / fname}:
                try:
                    if cand.exists():
                        cand.unlink()
                        if fname not in deleted:
                            deleted.append(fname)
                except OSError:
                    pass
    finally:
        # Released before the download starts: its fetcher takes the same lock.
        P.pack_folder_unlock(locks)
    with P._INTEGRITY_LOCK:           # bust the cache so the next scan re-checks
        P._INTEGRITY_CACHE["ts"] = 0.0
    P.push(f"[repair] {key}: re-downloading {len(targets)} file(s) "
         f"({', '.join(targets)}; removed {len(deleted)} corrupt/partial).")
    P.threading.Thread(target=P._download_thread, args=(repo, targets), daemon=True).start()
    h._json({"ok": True, "deleted": deleted, "files": targets,
             "missing": missing, "repo_id": repo["repo_id"]}, 202); return


@post("/music/install")
def post_music_install(h, path, qs, ctype) -> None:
    # Audio → Compose's "Install music engine" / "Repair music engine". Runs
    # install_music.js's own steps as a background task; progress rides
    # /status.music_install. Resumable: every step skips finished work.
    _rb = h._read_form_body()
    if _rb is None:
        return
    _body, form = _rb
    kind = "repair" if (form.get("kind", [""])[0] or "") == "repair" else "install"
    # 4.19.8: YuE2's weights are CC BY-NC 4.0 - its licence screen first.
    _lic = P.licence_refusal_for("yue2")
    if _lic:
        h._json(_lic, 451); return
    code, payload = P.music_install_start(kind)
    h._json(payload, code); return


@get("/a2v/separator")
def get_a2v_separator(h, parsed) -> None:
    # "Listen to the voice only": can this install separate a vocal, and is
    # an install running? File checks only - cheap enough to poll.
    h._json(P.a2v_separator_status()); return


@post("/a2v/separator/install")
def post_a2v_separator_install(h, path, qs, ctype) -> None:
    # The Lip-sync form's "Install vocal separation" button. Runs the same
    # scripts/pinokio/a2v_stems_deps.sh that install.js and Update run.
    _rb = h._read_form_body()
    if _rb is None:
        return
    code, payload = P.a2v_separator_install_start()
    h._json(payload, code); return


@post("/engine/repair")
def post_engine_repair(h, path, qs, ctype) -> None:
    # 4.17.4: "Repair engine" - the engine-env bar and a venv_broken failure
    # card both press this. Re-runs ONLY scripts/pinokio/ltx_engine_env.sh
    # (install.js's engine step) in the background; progress rides
    # /status.engine_env. No downloads, no Stop needed.
    _rb = h._read_form_body()
    if _rb is None:
        return
    code, payload = P.engine_env_repair_start()
    h._json(payload, code); return


@post("/h3/repair")
def post_h3_repair(h, path, qs, ctype) -> None:
    # 4.19.5: "Repair Hailuo H3" on an H3 failure card. Re-runs ONLY
    # scripts/pinokio/h3_deps.sh - the H3 venv's packages at the known-good set
    # (scripts/pinokio/h3_constraints.txt), the same install Install and Update
    # run - in the background; progress rides /status.h3_env. No weights, no
    # Stop: the panel never imports the H3 venv.
    _rb = h._read_form_body()
    if _rb is None:
        return
    code, payload = P.h3_env_repair_start()
    h._json(payload, code); return


@post("/music/cover/install")
def post_music_cover_install(h, path, qs, ctype) -> None:
    # The opt-in ~2.8 GB that lets YuE2 read a score off a real recording.
    # Separate from /music/install because the engine works without it.
    _lic = P.licence_refusal_for("yue2")
    if _lic:
        h._json(_lic, 451); return
    code, payload = P.music_cover_fetch_start()
    h._json(payload, code); return


@get("/music/lora/status")
def get_music_lora_status(h, parsed) -> None:
    # What the Voice / style picker can offer right now, plus whatever the
    # background download is doing. /status carries the same block for the
    # first paint; this route is what the picker polls while fetching.
    h._json({**P.music_lora_status(), "fetch": P.music_lora_fetch_state()}); return


@post("/music/lora/fetch")
def post_music_lora_fetch(h, path, qs, ctype) -> None:
    # The opt-in ~210 MB that makes Instrumental a real adapter instead of a
    # prompt convention. Separate from /music/install: the engine writes songs
    # without it, and a user who never asks for one never pays for it.
    _lic = P.licence_refusal_for("yue2")
    if _lic:
        h._json(_lic, 451); return
    code, payload = P.music_lora_fetch_start()
    h._json(payload, code); return


@post("/h3/app-install")
def post_h3_app_install(h, path, qs, ctype) -> None:
    # 5.0.9, Mac app only: the Hailuo H3 card's "Download Hailuo H3" / "Resume".
    # Runner, weights (resumable, checksummed), compact engine, as a background task;
    # progress rides /status.h3.app_install. The H3 licence screen comes first (451).
    _rb = h._read_form_body()
    if _rb is None:
        return
    _lic = P.licence_refusal_for("h3")
    if _lic:
        h._json(_lic, 451); return
    # The download option picked on the card (small / compact / full); none keeps the last one.
    option = (_rb[1].get("option", [""])[0] or "").strip() or None
    code, payload = P.h3_app_install_start("install", option=option)
    h._json(payload, code); return


@get("/h3/small-switch")
def get_h3_small_switch(h, parsed) -> None:
    # Old big H3 install on a 16-48 GB Mac: the small pack download and the big files that
    # could go afterwards, each with the space the disk really gets back.
    # target=q4 (Compact) or small (Smallest, the default).
    target = (parse_qs(parsed.query).get("target", [""])[0] or "").strip().lower()[:8] or None
    h._json(P.h3_small_switch_status(force=True, target=target)); return


@post("/h3/small-switch")
def post_h3_small_switch(h, path, qs, ctype) -> None:
    # Start / resume the small pack download for the switch (removes nothing). Licence first.
    _rb = h._read_form_body()
    if _rb is None:
        return
    _lic = P.licence_refusal_for("h3")
    if _lic:
        h._json(_lic, 451); return
    target = (_rb[1].get("target", [""])[0] or "").strip().lower()[:8] or None
    code, payload = P.h3_small_switch_start(target)
    h._json(payload, code); return


@post("/h3/small-switch/remove")
def post_h3_small_switch_remove(h, path, qs, ctype) -> None:
    # Remove the big files the person ticked (items=text_encoder,compact_engine,source),
    # only with confirmed=yes and only after the small pack checked out.
    _rb = h._read_form_body()
    if _rb is None:
        return
    form = _rb[1]
    items = ",".join(form.get("items", [""])).split(",")
    target = (form.get("target", [""])[0] or "").strip().lower()[:8] or None
    code, payload = P.h3_small_switch_remove(items, form.get("confirmed") == ["yes"], target)
    h._json(payload, code); return


@post("/h3/text-encoder")
def post_h3_text_encoder(h, path, qs, ctype) -> None:
    # Hailuo H3 small pack: the refusal card's "Download it" for a clip with a picture
    # when the pack's picture policy is full-encoder. Fetches only the 28.2 GB
    # ddalcu-q8/text_encoder.safetensors through the H3 fetcher (background; progress
    # rides /status.h3.text_encoder_download). Same H3 licence screen first (451).
    _rb = h._read_form_body()
    if _rb is None:
        return
    _lic = P.licence_refusal_for("h3")
    if _lic:
        h._json(_lic, 451); return
    P.h3_status_invalidate()
    code, payload = P.h3_text_encoder_install(P.push)
    h._json(payload, code); return


@post("/h3/source/retire")
def post_h3_source_retire(h, path, qs, ctype) -> None:
    # Smaller installs: remove the 41 GB full-precision H3 source after a fresh
    # check of the validated compact engine. Background; progress rides
    # /status.h3.source_retire. Refused (409) unless every condition holds.
    _rb = h._read_form_body()
    if _rb is None:
        return
    code, payload = P.h3_source_retire_start()
    h._json(payload, code); return


@post("/h3/source/retire/dismiss")
def post_h3_source_retire_dismiss(h, path, qs, ctype) -> None:
    # "Keep it": the one-time offer never returns by itself.
    _rb = h._read_form_body()
    if _rb is None:
        return
    P.h3_source_retire_dismiss()
    h._json({"ok": True}); return


@post("/h3/source/download")
def post_h3_source_download(h, path, qs, ctype) -> None:
    # The explicit full-precision engine after its source was freed: one pinned,
    # resumable, checksummed file. The H3 licence screen comes first (451).
    _rb = h._read_form_body()
    if _rb is None:
        return
    _lic = P.licence_refusal_for("h3")
    if _lic:
        h._json(_lic, 451); return
    code, payload = P.h3_source_download_start()
    h._json(payload, code); return


@post("/h3/app-install/stop")
def post_h3_app_install_stop(h, path, qs, ctype) -> None:
    if not P.h3_app_install_stop():
        h._json({"error": "no Hailuo H3 download is running"}, 404); return
    P.push("[h3-install] stop requested")
    h._json({"ok": True}); return


@post("/music/install/stop")
def post_music_install_stop(h, path, qs, ctype) -> None:
    if not P.music_install_stop():
        h._json({"error": "no music engine install is running"}, 404); return
    P.push("[music-install] stop requested")
    h._json({"ok": True}); return


@post("/storage/cleanup")
def post_storage_cleanup(h, path, qs, ctype) -> None:
    reason = P.model_path_problem(write=True)
    if reason:
        h._json({"error": reason}, 409); return

    import model_storage
    read = h._read_form_body()
    if read is None:
        return
    _, form = read
    if form.get("confirmed") != ["yes"]:
        h._json({"error": "Confirm the superseded files before removing them."}, 400)
        return
    locks = []
    try:
        # Acquire every candidate folder lock before re-reading the snapshot.
        for name in model_storage.RETIRED:
            folder = P.MODELS_DIR / name
            if not folder.is_dir() or folder.is_symlink():
                continue
            fd = P.pack_folder_lock(folder)
            if fd is None or fd < 0:
                h._json({"error": "A model folder is busy or cannot be locked. Try again later."}, 409)
                return
            locks.append(fd)
        args = P.storage_inventory_args()
        freed = model_storage.cleanup(P.MODELS_DIR, form.get("confirmation", [""])[0],
                                      args["protected"], args["required"])
        h._json({"ok": True, "freed": freed, "freed_label": P._fmt_gb(freed)})
    except ValueError as exc:
        h._json({"error": str(exc)}, 409)
    except OSError:
        h._json({"error": "Cleanup could not finish. Refresh Storage to see what remains."}, 500)
    finally:
        P.pack_folder_unlock(locks)


@get("/h3/rewriter")
def get_h3_rewriter(h, parsed) -> None:
    # H3 "Write it for me": is the prompt writer on this Mac, what would the
    # one-time setup cost, and what is the setup doing now. Free for everyone
    # (Apache 2.0, no licence screen, no Pro check).
    h._json(P.h3_rewriter.status()); return


@post("/h3/rewriter/install")
def post_h3_rewriter_install(h, path, qs, ctype) -> None:
    # Opt-in, on the first "Write it for me" click: download the publisher's
    # checkpoint (pinned), convert it to MLX here, delete the download.
    # Progress rides GET /h3/rewriter (`fetch`).
    _rb = h._read_form_body()
    if _rb is None:
        return
    def _gpu_take() -> None:
        P._GPU_LOCK.acquire()
        P.gpu_gate_mark("h3_rewriter_setup")

    def _gpu_give() -> None:
        P.gpu_gate_unmark()
        P._GPU_LOCK.release()
    # The download runs beside renders; the MLX conversion waits its turn on the GPU gate.
    code, payload = P.h3_rewriter.fetch_start(push=P.push, gpu=(_gpu_take, _gpu_give))
    h._json(payload, code); return


def _download_hints(plan):
    from scripts import hf_source
    source = hf_source.mode()
    if source not in ("mirror", "modelscope"):
        return

    def hint(row, repo):
        if not repo or row.get("complete") or row.get("installed") or row.get("state") == "installed":
            return
        status = hf_source.repo_source_status(repo, source, background=True)
        if status["pending"]:
            plan["checking_source"] = True
        if status["hf_required"]:
            row["hf_required"] = status["reason"]

    registry = {r["key"]: r for r in P._repos()}
    for row in plan.get("library", []):
        repo = registry.get(row["key"], {})
        if (repo.get("mirror") or {}).get("kind") != "github-release":
            hint(row, repo.get("repo_id"))
    for row in plan.get("cards", []):
        key = row["id"]
        if key in ("ltx", "ltx_q8"):
            for repo in model_choices._video_repos(P, key):
                if (repo.get("mirror") or {}).get("kind") != "github-release":
                    hint(row, repo.get("repo_id"))
        elif key == "flux2":
            hint(row, model_choices._flux2_repo_id(P))
        elif key == "pictures":
            hint(row, P.H3IMAGE_REPO)
        elif key == "z_image":
            hint(row, model_choices._z_image_repo_id(P))
    for row in plan.get("features", []):
        if row["id"] == "feature:ming":
            hint(row, P.MING_REPO)
            hint(row, P.MING_UPSTREAM_REPO)
        elif row.get("hub"):
            hint(row, model_center.hub_catalog(P)[row["id"][4:]]["repo"])


@get("/models/choices")
def get_model_choices(h, parsed):
    selected = parse_qs(parsed.query).get("selected", [""])[0]
    # The Hailuo H3 option the person is looking at (small pack / Compact / Full quality).
    h3_option = (parse_qs(parsed.query).get("h3_option", [""])[0] or "").strip().lower()[:16] or None
    try:
        plan = model_choices.quote(P, selected.split(",") if selected else [], h3_option=h3_option)
        if parse_qs(parsed.query).get("center") == ["1"]:
            plan = model_center.inventory(P, plan)
            _download_hints(plan)
        else:
            # The first-run chooser: was Hailuo H3 offered here (once per offer, not per tick).
            model_choices.shown_event(P, plan)
        h._json(plan)
    except ValueError:
        h._json({"error_code": "selection"}, 400)


@post("/models/choices")
def post_model_choices(h, path, qs, ctype):
    body = h._read_form_body()
    if body is None:
        return
    _, form = body
    selected = form.get("selected", [""])[0]
    try:
        ids = model_choices.validate(selected.split(",") if selected else [])
        if "ace_music" in ids:
            refusal = model_choices.ace_refusal(P)
            if refusal:
                h._json(refusal[1], refusal[0])
                return
        if any(model_center.disconnected(t) for key in ids for t in model_center.targets(P, key)):
            h._json({"error_code": "drive", "error": "Drive not connected."}, 409)
            return
        # The H3 download option goes to the H3 download before it can start (the queue may
        # reach H3 first): small = the small pack (h3_app_fetch.py --option small).
        h3_opt = (form.get("h3_option", [""])[0] or "").strip().lower()
        h3_opt_prev = None
        h3_opt_changed = False
        if "h3" in ids and h3_opt in getattr(P, "H3_APP_OPTIONS", ()):
            try:
                rec = json.loads((P.STATE_DIR / P.H3_APP_INSTALL_FILE).read_text(encoding="utf-8"))
                h3_opt_prev = rec.get("option")
            except (OSError, ValueError, AttributeError):
                h3_opt_prev = None
            if not P.h3_app_install_set_option(h3_opt):
                h._json({"error_code": "option"}, 400)
                return
            h3_opt_changed = True
        # The Hailuo H3 download option the person picked (owner, 29 Nov 2026). Its setting is
        # applied BEFORE the download starts, so the installer fetches what was picked: the small
        # pack (h3_pack=small), today's download (Compact, h3_pack=full), or Full quality (same
        # files, keeps the full-precision master: h3_dit=bf16). Put back if nothing starts.
        option = (form.get("h3_option", [""])[0] or "").strip().lower()
        setting = (model_choices.h3_option_setting(option, float(P.SYSTEM_RAM_GB))
                   if "h3" in ids and option else {})
        before = {k: P.get_settings().get(k) for k in setting} if setting else {}
        if setting:
            P.update_settings(setting)
        code, payload = model_choices.submit(P, ids,
                                            skip=form.get("skip", [""])[0] == "1",
                                            append=form.get("center", [""])[0] == "1",
                                            h3_option=option if "h3" in ids else None)
        if code != 202:
            if h3_opt_changed:
                P.h3_app_install_set_option(h3_opt_prev)
            if setting:
                restore = {k: (v if v is not None else "auto") for k, v in before.items() if k in ("h3_pack", "h3_dit") or v is not None}
                if restore:
                    P.update_settings(restore)
    except ValueError:
        code, payload = 400, {"error_code": "selection"}
    h._json(payload, code)


@post("/models/choices/pause")
def post_model_choices_pause(h, path, qs, ctype):
    body = h._read_form_body()
    form = body[1] if body else {}
    model = (form.get("model", [""])[0] or "").strip() or None
    code, payload = model_choices.pause(P, model=model)
    h._json(payload, code)


@post("/models/choices/resume")
def post_model_choices_resume(h, path, qs, ctype):
    body = h._read_form_body()
    form = body[1] if body else {}
    model = (form.get("model", [""])[0] or "").strip() or None
    code, payload = model_choices.resume(P, model=model)
    h._json(payload, code)


@post("/models/choices/repair")
def post_model_choices_repair(h, path, qs, ctype):
    body = h._read_form_body()
    form = body[1] if body else {}
    model = (form.get("model", [""])[0] or "").strip() or None
    code, payload = model_choices.repair(P, model=model)
    h._json(payload, code)


@post("/models/choices/speed")
def post_model_choices_speed(h, path, qs, ctype):
    """Time a short write and read on one mounted external drive (the chooser's
    speed line). Only a drive the chooser lists: never an arbitrary path."""
    body = h._read_form_body()
    if body is None:
        return
    _, form = body
    where = form.get("drive", [""])[0]
    listed = {d["path"] for d in model_choices.drives(P, 0) if not d.get("internal") and not d.get("problem")}
    if where not in listed:
        h._json({"error_code": "drive"}, 400)
        return
    try:
        # A drive that stopped answering blocks every write in the kernel:
        # give up after 25 s and say so, instead of a page that waits forever.
        h._json(model_choices._timed(lambda: model_choices.speed_check(where), 25))
    except TimeoutError:
        h._json({"error_code": "stuck"}, 409)
    except (OSError, ValueError):
        h._json({"error_code": "drive"}, 409)


@post("/models/choices/remove")
def post_model_choices_remove(h, path, qs, ctype):
    data = h._read_form_body()
    if data is None:
        return
    _, form = data
    payload, code = model_center.remove(P, form.get("model", [""])[0])
    h._json(payload, code)


@post("/models/choices/hub")
def post_model_center_hub(h, path, qs, ctype):
    data = h._read_form_body()
    if data is None:
        return
    _, form = data
    payload, code = model_center.hub_action(P, form.get("model", [""])[0],
                                          form.get("action", [""])[0])
    h._json(payload, code)


@post("/models/community")
def post_model_community(h, path, qs, ctype):
    """The community shelf: download (after the one acknowledgement) or pause one curated
    entry. Weights only, pinned files; never an arbitrary repo (model_community.valid_entry)."""
    data = h._read_form_body()
    if data is None:
        return
    _, form = data
    payload, code = model_center.community_action(P, form.get("model", [""])[0], form.get("action", [""])[0],
                                                  form.get("ack", [""])[0] == "1")
    h._json(payload, code)

