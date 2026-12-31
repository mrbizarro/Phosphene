"""A small client for a running Phosphene studio: find it, talk to it, wait for a job.

Standard library only (Python 3.9+), so it runs on any Python on a Mac: the
studio's own venv, the Mac app's runtime, /usr/bin/python3. The CLI
(phosphene_cli.py) and the MCP server (phosphene_mcp.py) are both thin layers
over this one module, so they find the studio the same way and say the same
thing when it is not running.

Finding the studio, in order:
  1. PHOSPHENE_URL (e.g. http://127.0.0.1:8198), when set: that and nothing else.
  2. The records running studios write to ~/.phosphene/servers/<port>.json
     (agent_discovery.py in the studio), newest first, pid alive and answering.
  3. The ports the studio uses when nobody wrote a record (an older studio):
     8198 (Pinokio), 8199 (dev profile), 8930-8999 (the Mac app).

Every request goes through the studio's own HTTP API, the same routes its page
uses, so the studio applies the same checks to an agent as to a person: model
licences, what this Mac can run, and what Free and Pro include. Nothing here
decides any of that.
"""
from __future__ import annotations

import json
import mimetypes
import os
import re
import shutil
import socket
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

PINOKIO_PORT = 8198
DEV_PORT = 8199
MAC_APP_PORTS = range(8930, 9000)
TERMINAL = ("done", "failed", "cancelled", "stopped", "error")

NOT_RUNNING = (
    "Phosphene is not running on this Mac. Start it first: open the Phosphene app, "
    "or press Start on Phosphene in Pinokio. Then try again. "
    "(If it runs somewhere unusual, set PHOSPHENE_URL, e.g. http://127.0.0.1:8198.)")

COMMUNITY_MODELS_NOTICE = (
    "Community & Unofficial models are published independently by third parties on "
    "Hugging Face. Phosphene only facilitates browsing and local loading — it does not "
    "host, verify, endorse, or grant rights to third-party weights. Review each model's "
    "upstream license and terms before use."
)


class PhospheneError(Exception):
    """A failure with a sentence a person can act on. `status` and `body` carry the studio's answer, if any."""

    def __init__(self, message: str, status: int | None = None, body: dict | None = None):
        super().__init__(message)
        self.status = status
        self.body = body or {}


class NotRunning(PhospheneError):
    pass


def discovery_dir() -> Path:
    override = (os.environ.get("PHOSPHENE_DISCOVERY_DIR") or "").strip()
    return Path(override).expanduser() if override else Path.home() / ".phosphene" / "servers"


def _pid_alive(pid) -> bool:
    if isinstance(pid, bool):
        return False
    try:
        pid = int(pid)
    except (TypeError, ValueError, OverflowError):
        return False
    if pid <= 0:
        return False
    try:
        os.kill(pid, 0)
    except (ProcessLookupError, OverflowError):
        return False
    except PermissionError:
        return True
    return True


def _port_open(port: int, timeout: float = 0.15) -> bool:
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=timeout):
            return True
    except OSError:
        return False


def _get_json(url: str, timeout: float = 3.0):
    with urllib.request.urlopen(url, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8", "replace"))


def probe(url: str, timeout: float = 3.0) -> dict | None:
    """The studio's identity at `url`, or None when nothing (or something else) answers there."""
    url = url.rstrip("/")
    try:
        info = _get_json(url + "/agents/info", timeout)
        if isinstance(info, dict) and info.get("app") == "phosphene":
            return info
    except urllib.error.HTTPError as e:
        if e.code != 404:
            return None
    except (OSError, ValueError):
        return None
    # A studio from before /agents/info: /pro/status is a Phosphene-only route.
    try:
        pro = _get_json(url + "/pro/status", timeout)
        if isinstance(pro, dict) and "active" in pro:
            return {"app": "phosphene", "url": url, "legacy": True, "pro": pro}
    except (OSError, ValueError):
        pass
    return None


def discovery_records() -> list[dict]:
    out = []
    d = discovery_dir()
    try:
        files = sorted(d.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True)
    except OSError:
        files = []
    for f in files:
        try:
            rec = json.loads(f.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if isinstance(rec, dict) and rec.get("app") == "phosphene" and rec.get("url"):
            rec["_file"] = str(f)
            out.append(rec)
    return out


def find_servers(scan: bool = True) -> list[dict]:
    """Every studio answering on this Mac: [{url, source, info}], best first."""
    explicit = (os.environ.get("PHOSPHENE_URL") or "").strip().rstrip("/")
    if explicit:
        info = probe(explicit)
        return [{"url": explicit, "source": "PHOSPHENE_URL", "info": info}] if info else []
    found, seen = [], set()
    for rec in discovery_records():
        url = str(rec["url"]).rstrip("/")
        if url in seen or not _pid_alive(rec.get("pid")):
            continue
        info = probe(url)
        if info:
            seen.add(url)
            found.append({"url": url, "source": "discovery", "record": rec.get("_file"), "info": info})
    if scan:
        for port in [PINOKIO_PORT, DEV_PORT, *MAC_APP_PORTS]:
            url = f"http://127.0.0.1:{port}"
            if url in seen or not _port_open(port):
                continue
            info = probe(url)
            if info:
                seen.add(url)
                found.append({"url": url, "source": "port scan", "info": info})
    return found


def find_server() -> str:
    servers = find_servers()
    if not servers:
        raise NotRunning(NOT_RUNNING)
    return servers[0]["url"]


def _multipart(fields: dict, files: dict) -> tuple[bytes, str]:
    boundary = "----phosphene" + uuid.uuid4().hex
    parts = []
    for k, v in fields.items():
        parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode())
    for k, path in files.items():
        p = Path(path)
        ctype = mimetypes.guess_type(p.name)[0] or "application/octet-stream"
        parts.append((f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"; filename="{p.name}"\r\n'
                      f"Content-Type: {ctype}\r\n\r\n").encode() + p.read_bytes() + b"\r\n")
    parts.append(f"--{boundary}--\r\n".encode())
    return b"".join(parts), f"multipart/form-data; boundary={boundary}"


def _loads_status(raw: bytes):
    # /status can carry control characters from prompts with newlines (docs/API.md).
    text = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", " ", raw.decode("utf-8", "replace"))
    return json.loads(text, strict=False)


def row_outputs(row: dict) -> list[str]:
    """Every file a finished job made. An image batch keeps only its first picture in output_path;
    the whole batch is params.candidate_paths."""
    paths = []
    params = row.get("params") if isinstance(row.get("params"), dict) else {}
    for v in [row.get(k) for k in ("output_path", "output_paths", "outputs", "paths")] + [params.get("candidate_paths")]:
        if isinstance(v, str) and v:
            paths.append(v)
        elif isinstance(v, list):
            paths += [x if isinstance(x, str) else (x or {}).get("path") for x in v if isinstance(x, (str, dict))]
    return [p for p in dict.fromkeys(paths) if p]


class WaitCancelled(PhospheneError):
    """The caller gave up waiting. The job itself keeps going in Phosphene."""


# The four shapes the Video tab offers, and the names the studio knows them by.
VIDEO_ASPECTS = {"16:9": "landscape", "9:16": "vertical", "1:1": "square", "4:5": "portrait_4_5"}


def _video_aspect_form(engine: str, aspect: str, quality: str | None) -> dict:
    """The form fields that ask for this shape, or a refusal when the engine has no such cell."""
    key = VIDEO_ASPECTS.get(str(aspect).strip())
    if not key:
        raise PhospheneError(f"There is no video shape {aspect!r}. Use one of: {', '.join(VIDEO_ASPECTS)}.")
    if engine == "h3":
        if key not in ("landscape", "vertical"):
            raise PhospheneError(f"H3 makes 16:9 and 9:16 clips, not {aspect}.")
        # `aspect` too: a studio that cannot run H3 falls back to LTX, which reads that one.
        return {"h3_orientation": "portrait" if key == "vertical" else "landscape", "aspect": key}
    if key != "landscape" and (quality or "").strip().lower() == "quick":
        # Quick is one fixed 640x448 cell; the page hides the shape picker for it.
        raise PhospheneError(f"Quick has one fixed shape, so it cannot make {aspect}. Use balanced or standard.")
    return {"aspect": key}


class Phosphene:
    """One studio. `Phosphene()` finds it; `Phosphene("http://127.0.0.1:8198")` uses that one."""

    def __init__(self, url: str | None = None, timeout: float = 30.0):
        self.url = (url or find_server()).rstrip("/")
        self.timeout = timeout

    # ---- transport
    def request(self, method: str, path: str, *, form: dict | None = None, json_body=None,
                files: dict | None = None, timeout: float | None = None, raw: bool = False):
        data, headers = None, {}
        if files:
            data, headers["Content-Type"] = _multipart({k: str(v) for k, v in (form or {}).items()}, files)
        elif json_body is not None:
            data, headers["Content-Type"] = json.dumps(json_body).encode(), "application/json"
        elif form is not None:
            data = urllib.parse.urlencode({k: str(v) for k, v in form.items() if v is not None}).encode()
            headers["Content-Type"] = "application/x-www-form-urlencoded"
        req = urllib.request.Request(self.url + path, data=data, method=method, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=timeout or self.timeout) as r:
                body = r.read()
        except urllib.error.HTTPError as e:
            body = e.read()
            try:
                doc = json.loads(body.decode("utf-8", "replace"))
            except ValueError:
                doc = {}
            msg = (doc.get("error") if isinstance(doc, dict) else None) or f"HTTP {e.code} from Phosphene"
            if e.code == 451 and isinstance(doc, dict) and doc.get("code") == "licence_required":
                # Deliberately no way to accept from here: accepting on someone's behalf is accepting
                # for them (docs/API.md, Model licences). The person reads the terms and ticks the box.
                msg += (" The person using this Mac has to read and accept that model's licence once, "
                        "in Phosphene itself; an agent cannot accept it for them.")
            raise PhospheneError(msg, e.code, doc if isinstance(doc, dict) else {}) from None
        except (urllib.error.URLError, ConnectionError, socket.timeout) as e:
            raise NotRunning(f"Lost the connection to Phosphene at {self.url} ({e}). " + NOT_RUNNING) from None
        if raw:
            return body
        return _loads_status(body) if body else {}

    def get(self, path: str, **kw):
        return self.request("GET", path, **kw)

    def post(self, path: str, **kw):
        return self.request("POST", path, **kw)

    # ---- what is here
    def info(self) -> dict:
        info = probe(self.url)
        if not info:
            raise NotRunning(NOT_RUNNING)
        return info

    def status(self) -> dict:
        return self.get("/status")

    # ---- inputs
    def upload(self, path: str) -> str:
        """Copy a picture into the studio's uploads and return the path it can use."""
        p = Path(path).expanduser()
        if not p.is_file():
            raise PhospheneError(f"There is no file at {p}.")
        doc = self.post("/upload", files={"image": str(p)}, timeout=120)
        out = doc.get("path") if isinstance(doc, dict) else None
        if not out:
            raise PhospheneError(f"Phosphene did not accept {p.name}: {doc}")
        return out

    # ---- make things
    def video(self, prompt: str, *, engine: str = "ltx", mode: str | None = None, image: str | None = None,
              quality: str | None = None, seconds: float | None = None, length: str | None = None,
              seed: int | None = None, label: str | None = None, extra: dict | None = None,
              aspect: str | None = None) -> dict:
        form: dict = {"prompt": prompt, "engine": engine}
        if aspect:
            form.update(_video_aspect_form(engine, aspect, quality))
        if engine == "h3":
            # The studio builds the H3 shape from BOTH axes and, when either is
            # missing or is not one it offers, renders its 3 s draft without a word
            # (h3_compose_tier and make_job in mlx_ltx_panel.py). So the length was
            # dropped whenever no quality was given. Send both, the quality
            # defaulting to the studio's own (draft), and refuse a shape the studio
            # does not list in /agents/info rather than queue a different clip.
            form["h3_quality"] = (quality or "draft").strip().lower()
            form["h3_length"] = (length or (f"{int(seconds)}s" if seconds else "5s")).strip().lower()
            self._check_h3(form["h3_quality"], form["h3_length"])
        if image:
            form["image"] = image if Path(image).is_absolute() and _under_studio(image) else self.upload(image)
        form["mode"] = mode or ("i2v" if image else "t2v")
        if engine != "h3":
            if quality:
                form["quality"] = quality
            if seconds:
                form["duration"] = seconds
        if seed is not None:
            form["seed"] = seed
        if label:
            # make_job reads the queue label from `preset_label` (the page's hidden
            # field); a `label` key is not in its allowlist and was dropped.
            form["preset_label"] = label
        form["open_when_done"] = "off"
        form.update(extra or {})
        return self.post("/queue/add", form=form)

    def _check_h3(self, quality: str, length: str) -> None:
        h3 = (self.info().get("engines") or {}).get("h3") or {}
        # A studio from before /agents/info lists neither; it gets the form as is.
        qualities, lengths = h3.get("qualities") or [], h3.get("lengths") or []
        if qualities and quality not in qualities:
            raise PhospheneError(f"H3 has no quality {quality!r}. This Phosphene offers: {', '.join(qualities)}.")
        if lengths and length not in lengths:
            raise PhospheneError(f"H3 has no {length} length. This Phosphene makes: {', '.join(lengths)}.")

    def image(self, prompt: str, *, n: int = 1, aspect: str = "16:9", engine: str = "auto",
              size: str | None = None, refs: list[str] | None = None,
              magic_prompt: bool | None = None, magic_prompt_text: str | None = None,
              snapback: bool | None = None, draft: bool = False, steps: int | None = None,
              seed: int | None = None, label: str | None = None,
              mask_path: str | None = None, pins: list[dict] | None = None,
              outpaint: dict | None = None, color_calibrate: bool | None = None,
              mask_feather: float | None = None, loras: list[dict] | None = None,
              tree_id: str | None = None, parent_id: str | None = None,
              community_repo: str | None = None, community_family: str | None = None,
              community_ack: bool = False, download_ok: bool = False,
              record_tree: bool | None = None, op_label: str | None = None) -> dict:
        engine_norm = _normalize_image_engine(engine)
        if community_repo and engine_norm in ("auto", ""):
            engine_norm = "community_mflux"

        use_studio2 = any((
            bool(mask_path),
            bool(pins),
            bool(outpaint),
            color_calibrate is not None,
            mask_feather is not None,
            bool(tree_id),
            bool(parent_id),
            bool(record_tree),
            bool(op_label),
            bool(community_repo),
            bool(community_family),
            bool(community_ack),
            engine_norm == "community_mflux",
        ))
        if use_studio2:
            payload: dict = {
                "prompt": prompt,
                "n": int(n),
                "aspect": aspect,
                "engine_override": engine_norm,
            }
            if size:
                payload["size"] = str(size).strip().lower()
            if refs:
                payload["refs"] = [str(Path(r).expanduser()) for r in refs]
            if mask_path:
                payload["mask_path"] = str(Path(mask_path).expanduser())
            if pins:
                payload["pins"] = list(pins)
            if outpaint:
                payload["outpaint"] = dict(outpaint)
            if snapback is not None:
                payload["snapback"] = bool(snapback)
                payload["ideo46_snapback"] = "1" if snapback else "0"
            if color_calibrate is not None:
                payload["color_calibrate"] = bool(color_calibrate)
            if mask_feather is not None:
                payload["mask_feather"] = float(mask_feather)
            if loras:
                payload["loras"] = _normalize_loras(loras, key="scale")
            if magic_prompt is not None:
                payload["magic_prompt"] = bool(magic_prompt)
                payload["ideo46_magic_prompt"] = "1" if magic_prompt else "0"
            if magic_prompt_text:
                payload["magic_prompt_text"] = magic_prompt_text
                payload["ideo46_magic_prompt_text"] = magic_prompt_text
            if draft:
                payload["draft"] = True
                payload["ideo46_draft"] = "1"
            if steps is not None:
                payload["steps"] = int(steps)
                payload["ideo46_steps"] = int(steps)
            if seed is not None:
                payload["seed"] = int(seed)
            if tree_id:
                payload["tree_id"] = str(tree_id)
            if parent_id:
                payload["parent_id"] = str(parent_id)
            if record_tree is not None:
                payload["record_tree"] = bool(record_tree)
            if op_label:
                payload["op_label"] = str(op_label)
            if community_repo:
                payload["community_repo"] = str(community_repo).strip()
            if community_family:
                payload["community_family"] = str(community_family).strip().lower()
            if community_ack:
                payload["community_ack"] = True
            if download_ok:
                payload["download_ok"] = True
            sz = str(size or "").strip().lower()
            req_to = 9600 if (engine_norm in ("ideogram46_ultra", "ideogram46_ultra_inline", "ideogram46_4k")
                              or sz in ("ultra", "4k", "16mp")) else 3600
            return self.post("/image/generate", json_body=payload, timeout=req_to)

        form: dict = {"mode": "image", "prompt": prompt, "n": n, "aspect": aspect, "engine_override": engine_norm}
        if size:
            form["size"] = str(size).strip().lower()
        if refs:
            resolved = [
                r if (Path(r).is_absolute() and _under_studio(r)) else self.upload(r)
                for r in refs
            ]
            form["refs"] = json.dumps(resolved)
        if magic_prompt is not None:
            form["ideo46_magic_prompt"] = "1" if magic_prompt else "0"
        if magic_prompt_text:
            form["ideo46_magic_prompt_text"] = magic_prompt_text
        if snapback is not None:
            form["ideo46_snapback"] = "1" if snapback else "0"
        if draft:
            form["ideo46_draft"] = "1"
        if steps is not None:
            form["ideo46_steps"] = int(steps)
        if loras:
            form["loras"] = json.dumps(_normalize_loras(loras, key="strength"))
        if download_ok:
            form["download_ok"] = "1"
        if seed is not None:
            form["seed"] = seed
        if label:
            form["preset_label"] = label   # as for video
        return self.post("/queue/add", form=form)

    make_image = image

    # ---- Image Studio 2.0 tools
    def segment_image(self, path: str, *, mode: str = "subject",
                      point: list[float] | tuple[float, float] | None = None,
                      points: list[dict] | None = None, feather: float = 2.0,
                      decontaminate: bool = True, record_tree: bool = False,
                      tree_id: str = "", parent_id: str = "", label: str = "") -> dict:
        """Auto-select subject/background (Apple Vision ANE) or multi-point +/- click-anything (SAM 2.1) + RGBA cutout."""
        body: dict = {
            "path": str(Path(path).expanduser()),
            "mode": str(mode or "subject").strip().lower(),
            "feather": float(feather),
            "decontaminate": bool(decontaminate),
            "record_tree": bool(record_tree),
        }
        if point is not None:
            body["point"] = [float(point[0]), float(point[1])]
        if points is not None:
            body["points"] = list(points)
        if tree_id:
            body["tree_id"] = str(tree_id)
        if parent_id:
            body["parent_id"] = str(parent_id)
        if label:
            body["label"] = str(label)
        return self.post("/image/segment", json_body=body, timeout=300)

    def split_layers(self, path: str, *, decontaminate: bool = True) -> dict:
        """Split foreground subjects into RGBA layers + LaMa MPS rendered background."""
        return self.post("/image/split_layers", json_body={
            "path": str(Path(path).expanduser()),
            "decontaminate": bool(decontaminate),
        }, timeout=300)

    def extract_layer(self, path: str, mask_path: str, *, name: str = "Extracted Layer",
                      decontaminate: bool = True) -> dict:
        """Pop any masked/clicked object into its own RGBA layer + LaMa MPS background fill."""
        return self.post("/image/extract_layer", json_body={
            "path": str(Path(path).expanduser()),
            "mask_path": str(Path(mask_path).expanduser()),
            "name": str(name or "Extracted Layer"),
            "decontaminate": bool(decontaminate),
        }, timeout=300)

    def erase_object(self, path: str, mask_path: str, *, record_tree: bool = False,
                     tree_id: str = "", parent_id: str = "", label: str = "Erase Object") -> dict:
        """1-click local LaMa MPS neural object removal."""
        body: dict = {
            "path": str(Path(path).expanduser()),
            "mask_path": str(Path(mask_path).expanduser()),
            "record_tree": bool(record_tree),
            "label": str(label or "Erase Object"),
        }
        if tree_id:
            body["tree_id"] = str(tree_id)
        if parent_id:
            body["parent_id"] = str(parent_id)
        return self.post("/image/inpaint_fast", json_body=body, timeout=300)

    def upscale_image(self, path: str, *, scale: int = 2, mode: str = "fast",
                      record_tree: bool = False, tree_id: str = "", parent_id: str = "") -> dict:
        """Local 2x upscaling (Real-ESRGAN MPS + fast fallback)."""
        body: dict = {
            "path": str(Path(path).expanduser()),
            "scale": int(scale),
            "mode": str(mode or "fast").strip().lower(),
            "record_tree": bool(record_tree),
        }
        if tree_id:
            body["tree_id"] = str(tree_id)
        if parent_id:
            body["parent_id"] = str(parent_id)
        return self.post("/image/upscale", json_body=body, timeout=600)

    def image_metadata(self, path: str) -> dict:
        """Read embedded Phosphene PNG chunk or sidecar metadata."""
        return self.post("/image/metadata", json_body={"path": str(Path(path).expanduser())})

    def image_tree(self, tree_id: str | None = None) -> dict:
        """List recent non-destructive image Edit Trees or fetch one by tree_id."""
        qs = f"?id={urllib.parse.quote(str(tree_id).strip())}" if tree_id else ""
        return self.get("/image/tree" + qs)

    def image_tree_add(self, path: str, *, label: str = "Version", op: str = "snapshot",
                       tree_id: str = "", parent_id: str = "", rgba: bool = False,
                       prompt: str = "", engine: str = "", seed: int | None = None,
                       width: int | None = None, height: int | None = None,
                       aspect: str = "", snapback: bool = False) -> dict:
        """Record a version or branch node in the Image Studio Edit Tree."""
        body: dict = {
            "path": str(Path(path).expanduser()),
            "label": str(label or "Version"),
            "op": str(op or "snapshot"),
            "rgba": bool(rgba),
            "snapback": bool(snapback),
        }
        if tree_id:
            body["tree_id"] = str(tree_id)
        if parent_id:
            body["parent_id"] = str(parent_id)
        if prompt:
            body["prompt"] = str(prompt)
        if engine:
            body["engine"] = str(engine)
        if seed is not None:
            body["seed"] = int(seed)
        if width is not None:
            body["width"] = int(width)
        if height is not None:
            body["height"] = int(height)
        if aspect:
            body["aspect"] = str(aspect)
        return self.post("/image/tree", json_body=body)

    def image_tools_status(self) -> dict:
        """Report local Apple Silicon MPS, Vision ANE, SAM 2.1, LaMa, Real-ESRGAN, and warm worker readiness."""
        return self.get("/image/tools/status")

    def download_image_tool(self, tool: str) -> dict:
        """User-approved download of verified permissive local image tools (lama, sam2, realesrgan_x2)."""
        return self.post("/image/tools/download", json_body={"tool": str(tool).strip().lower()}, timeout=1200)

    def search_community_models(self, query: str = "", *, family: str = "all", limit: int = 20) -> dict:
        """Search third-party MLX models on Hugging Face Hub (no Phosphene hosting or endorsement)."""
        qs = urllib.parse.urlencode({
            "q": str(query or ""),
            "family": str(family or "all").strip().lower(),
            "limit": int(limit or 20),
        })
        doc = self.get("/image/community_models?" + qs, timeout=30)
        if isinstance(doc, dict) and not doc.get("disclaimer"):
            doc["disclaimer"] = COMMUNITY_MODELS_NOTICE
        return doc

    def stage_tools(self) -> dict:
        """What the 3D Cinema Stage (part of Phosphene Pro, in beta) offers to programs on this Mac: {"tools": [...]}."""
        return self.get("/cinema/tools")

    def stage_do(self, what: str, args: dict | None = None) -> dict:
        """Use one of the tools stage_tools() lists."""
        return self.post_json("/cinema/do", {"what": str(what), "args": dict(args or {})}, timeout=30)

    def image_agent(self, spec: dict, *, timeout: float | None = None) -> dict:
        """POST JSON to /image/agent (Ideogram 4 layout or Ideogram 4.6 Dev prompt/layout/edit)."""
        wait_on = spec.get("wait", True) and not spec.get("validate_only", False)
        if timeout is None and wait_on:
            eng = str(spec.get("engine") or "").strip().lower()
            size = str(spec.get("size") or spec.get("tier") or "").strip().lower()
            if eng.startswith("ideogram46") and (
                eng in ("ideogram46_ultra", "ideogram46_ultra_inline", "ideogram46_4k")
                or size in ("ultra", "4k", "16mp")
            ):
                default_to = 9600
            else:
                default_to = 3600 if eng.startswith("ideogram46") else 1800
        else:
            default_to = 60
        return self.post("/image/agent", json_body=spec, timeout=timeout or default_to)

    def speech(self, text: str, *, voice: str | None = None, speed: float | None = None,
               seed: int | None = None) -> dict:
        spec: dict = {"text": text, "wait": False}
        if voice:
            spec["voice"] = voice
        if speed:
            spec["speed"] = speed
        if seed is not None:
            spec["seed"] = seed
        try:
            return self.post("/speech/generate", json_body=spec)
        except PhospheneError as e:
            if e.status == 404:  # a studio from before Audio > Speech (the 4.19 line)
                raise PhospheneError("This Phosphene has no text to speech. It comes with a newer version "
                                     "of Phosphene; video, images and music work here.", 404) from None
            raise

    def music(self, style: str, *, lyrics: str = "", instrumental: bool = False, seconds: int | None = None,
              title: str | None = None, seed: int | None = None) -> dict:
        form = {"mode": "music", "engine": "music", "music_style": style, "music_lyrics": lyrics,
                "music_instrumental": "on" if instrumental or not lyrics else "off"}
        if seconds:
            form["music_max_seconds"] = seconds
        if title:
            form["music_title"] = title
        if seed is not None:
            # music_params reads `music_seed` (the field the page posts); a plain
            # `seed` is not in its allowlist and the song got a random one.
            form["music_seed"] = seed
        return self.post("/queue/add", form=form)

    # ---- jobs
    def jobs(self) -> dict:
        s = self.status()
        cur = s.get("current")
        return {"running": [cur] if cur else [], "queued": s.get("queue") or [],
                "history": s.get("history") or [], "paused": bool(s.get("paused"))}

    def job(self, job_id: str) -> dict | None:
        j = self.jobs()
        for group, rows in (("running", j["running"]), ("queued", j["queued"]), ("history", j["history"])):
            for row in rows:
                if row and row.get("id") == job_id:
                    row = dict(row)
                    row.setdefault("status", "running" if group == "running" else "queued" if group == "queued" else None)
                    if group == "running":
                        row["status"] = row.get("status") or "running"
                    return row
        return None

    def wait(self, job_id: str, timeout: float = 3600, every: float = 5.0, on_progress=None, cancelled=None) -> dict:
        """Poll until the job ends. `cancelled` (a threading.Event) ends the wait early with WaitCancelled."""
        deadline = time.time() + timeout
        last = None
        while True:
            row = self.job(job_id)
            if row is None:
                raise PhospheneError(f"Phosphene has no job {job_id} (it may have been removed).")
            st = row.get("status")
            if st in TERMINAL:
                return row
            if on_progress:
                prog = row.get("progress") or {}
                line = f"{st} {prog.get('pct', '')}% {prog.get('phase_label', '')}".strip()
                if line != last:
                    on_progress(line, row)
                    last = line
            if time.time() > deadline:
                raise PhospheneError(f"Job {job_id} is still {st} after {int(timeout)} s; it keeps going in Phosphene.")
            if cancelled is not None:
                if cancelled.wait(every):
                    raise WaitCancelled(f"Stopped waiting for {job_id}; it keeps going in Phosphene.")
            else:
                time.sleep(every)

    def stop(self, job_id: str | None = None) -> dict:
        return self.post("/stop" + (f"?id={urllib.parse.quote(job_id)}" if job_id else ""), form={})

    def outputs_of(self, row: dict) -> list[str]:
        return row_outputs(row)

    def fetch(self, job_id: str, dest: str) -> list[str]:
        """Copy a finished job's files into `dest`. Returns the new paths."""
        row = self.job(job_id)
        if row is None:
            raise PhospheneError(f"Phosphene has no job {job_id}.")
        if row.get("status") != "done":
            raise PhospheneError(f"Job {job_id} is {row.get('status')}, not done: {row.get('error') or ''}".strip())
        out_dir = Path(dest).expanduser()
        out_dir.mkdir(parents=True, exist_ok=True)
        saved = []
        for src in self.outputs_of(row):
            target = out_dir / Path(src).name
            if Path(src).is_file():
                # Fetching into the folder the file already lives in (the studio's
                # outputs folder, by any spelling or symlink) leaves it where it is:
                # copying a file onto itself raises shutil.SameFileError, which is
                # no PhospheneError, so the CLI printed a traceback and MCP answered
                # with a protocol error instead of the path.
                if not (target.exists() and os.path.samefile(src, target)):
                    shutil.copy2(src, target)
            else:
                target.write_bytes(self.get("/file?path=" + urllib.parse.quote(src), raw=True, timeout=600))
            saved.append(str(target))
        if not saved:
            raise PhospheneError(f"Job {job_id} finished but names no output file.")
        return saved

    # ---- licences (the studio asks before some models run; a person accepts)
    def open_cut(self, spec: dict, *, wait: bool = True) -> dict:
        """An agent's cut -> a film in the Editor, ready to edit by hand. `spec` is a cut spec
        (`phosphene_cut: 1`, clips with in/at, soundtrack, overlays, levels; docs/API.md). Returns the new
        film's id, the notes (a clip slowed to fill its slot, a hole) and `editor_url` (relative to the studio).
        `wait` answers once the proxies are built, so the film plays at once."""
        doc = self.post("/storyboard/edit/import", json_body={"cut": spec, "wait": bool(wait)},
                        timeout=900 if wait else None)
        if isinstance(doc, dict) and doc.get("editor_url"):
            doc["editor_url"] = self.url + doc["editor_url"]
        return doc

    def licences(self) -> dict:
        return self.get("/licences")


PhospheneClient = Phosphene


def _normalize_image_engine(engine: str | None) -> str:
    eng = str(engine or "auto").strip().lower()
    if eng == "z_image_turbo":
        return "z_image_turbo_inline"
    return eng or "auto"


def _normalize_loras(loras: list | None, *, key: str = "scale") -> list[dict]:
    out: list[dict] = []
    for item in loras or []:
        if isinstance(item, str):
            raw = item.strip()
            if not raw:
                continue
            if ":" in raw:
                p, s = raw.rsplit(":", 1)
                try:
                    sc = float(s)
                    out.append({"path": p.strip(), key: sc})
                    continue
                except ValueError:
                    pass
            out.append({"path": raw, key: 1.0})
        elif isinstance(item, dict):
            lp = str(item.get("path") or "").strip()
            if not lp:
                continue
            raw_sc = item.get("scale", item.get("strength", 1.0))
            try:
                sc = float(raw_sc)
            except (TypeError, ValueError):
                sc = 1.0
            out.append({"path": lp, key: sc})
    return out


def _under_studio(path: str) -> bool:
    # A path inside the studio's uploads/outputs can be passed as is; anything else is uploaded.
    return "/uploads/" in path or "/panel_uploads/" in path or "/outputs/" in path or "/mlx_outputs/" in path
