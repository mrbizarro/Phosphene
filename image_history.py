"""Non-destructive visual Edit Tree & PNG metadata recall for Image Studio 2.0.

Provides:
  1. `embed_png_metadata` / `read_png_metadata` — embeds standard PNG `tEXt`
     metadata chunks (`phosphene_meta` JSON) directly inside generated/edited
     PNGs and reads them back on drag-in (with `.png.json` sidecar and legacy
     `parameters` chunk fallback).
  2. `EditTreeStore` — lightweight atomic JSON persistence under `LTX_STATE_DIR`
     tracking branching image edit histories (`Original -> v1 -> v2` + parallel
     branches like `Cutout RGBA` or `Upscale 2x`) without touching any original
     pixels on disk.
"""
from __future__ import annotations

import json
import os
import threading
import time
import uuid
from pathlib import Path
from typing import Any

from PIL import Image
from PIL.PngImagePlugin import PngInfo

PNG_META_KEY = "phosphene_meta"
_TREE_LOCK = threading.Lock()
_GONE_KEPT = 20                                # deleted projects that can still be brought back


class LibraryError(RuntimeError):
    """A project library read or write failed. Never replace it with an empty one."""


def import_png_info(im):
    """Keep generation settings only. Never trust paths or references in an upload."""
    info = PngInfo()
    raw = im.info.get(PNG_META_KEY)
    try:
        meta = json.loads(raw) if isinstance(raw, str) and len(raw) <= 65536 else {}
    except (ValueError, RecursionError):
        meta = {}
    if not isinstance(meta, dict):
        meta = {}
    safe = {k: meta[k] for k in ("prompt", "engine", "model", "family", "aspect")
            if isinstance(meta.get(k), str)}
    for key in ("seed", "width", "height"):
        if type(meta.get(key)) is int:
            safe[key] = meta[key]
    for key in ("snapback", "color_calibrated"):
        if type(meta.get(key)) is bool:
            safe[key] = meta[key]
    legacy = im.info.get("parameters")
    if not safe.get("prompt") and isinstance(legacy, str) and legacy.strip():
        safe["prompt"] = legacy.strip().splitlines()[0][:65536]
    if safe:
        info.add_text(PNG_META_KEY, json.dumps(safe, ensure_ascii=False))
    return info


def png_info(meta: dict[str, Any]) -> PngInfo:
    """`meta` as the chunk embed_png_metadata() writes, for a picture that is only now being saved."""
    info = PngInfo()
    info.add_text(PNG_META_KEY, json.dumps({k: v for k, v in (meta or {}).items() if v is not None}, ensure_ascii=True, separators=(",", ":")))
    return info


def embed_png_metadata(png_path: str | Path, meta: dict[str, Any]) -> bool:
    """Embed `meta` as a standard PNG tEXt chunk (`phosphene_meta`) atomically."""
    p = Path(png_path)
    if not p.is_file() or p.suffix.lower() != ".png":
        return False
    clean = {k: v for k, v in (meta or {}).items() if v is not None}
    payload = json.dumps(clean, ensure_ascii=True, separators=(",", ":"))
    tmp = p.with_name(f".{p.name}.meta.tmp")
    try:
        with Image.open(p) as im:
            info = PngInfo()
            for k, v in (im.info or {}).items():
                if isinstance(k, str) and isinstance(v, str) and k != PNG_META_KEY:
                    try:
                        info.add_text(k, v)
                    except Exception:
                        pass
            info.add_text(PNG_META_KEY, payload)
            im.save(tmp, format="PNG", pnginfo=info)
        os.replace(tmp, p)
        return True
    except Exception:
        try:
            if tmp.exists():
                tmp.unlink()
        except OSError:
            pass
        return False


def read_png_metadata(image_path: str | Path, *, roots=None) -> dict[str, Any]:
    """Extract Phosphene (or sidecar / legacy) generation metadata from an image file."""
    p = Path(image_path).resolve()
    if roots is not None and not any(p.is_relative_to(root.resolve()) for root in roots):
        raise PermissionError("Choose a picture from the image library.")
    out: dict[str, Any] = {"found": False, "source": None, "path": str(p)}
    if not p.is_file():
        return out

    # 1. Embedded PNG tEXt/iTXt chunk
    try:
        with Image.open(p) as im:
            out["width"], out["height"] = im.size
            out["mode"] = im.mode
            raw = (im.info or {}).get(PNG_META_KEY)
            if isinstance(raw, str) and raw.strip():
                parsed = json.loads(raw)
                if isinstance(parsed, dict):
                    out.update(parsed)
                    out["found"] = True
                    out["source"] = "png_chunk"
                    return out
            # Legacy A1111/ComfyUI `parameters` fallback
            legacy = (im.info or {}).get("parameters")
            if isinstance(legacy, str) and legacy.strip():
                first_line = legacy.strip().splitlines()[0]
                out.update({"prompt": first_line, "found": True, "source": "png_parameters"})
                return out
    except Exception:
        pass

    # 2. Sidecar `<file>.png.json` fallback
    sidecar = p.with_suffix(p.suffix + ".json")
    # Never follow a sidecar link, even if the image itself is approved.
    if not sidecar.is_symlink() and sidecar.is_file():
        try:
            parsed = json.loads(sidecar.read_text(encoding="utf-8"))
            if isinstance(parsed, dict) and parsed.get("prompt"):
                out.update({
                    "prompt": parsed.get("prompt"),
                    "engine": parsed.get("engine"),
                    "model": parsed.get("model"),
                    "seed": parsed.get("seed"),
                    "aspect": parsed.get("aspect"),
                    "width": parsed.get("width") or out.get("width"),
                    "height": parsed.get("height") or out.get("height"),
                    "refs": parsed.get("refs") or [],
                    "found": True,
                    "source": "sidecar",
                })
                return out
        except Exception:
            pass
    return out


class EditTreeStore:
    """Atomic JSON store for non-destructive branching image edit trees."""

    def __init__(self, state_dir: str | Path) -> None:
        self.state_dir = Path(state_dir)
        self.path = self.state_dir / "image_studio_trees.json"

    MAX_PROJECTS = 2000

    def _load(self) -> dict[str, Any]:
        try:
            try:
                raw = self.path.read_bytes()
            except FileNotFoundError:
                if self.path.exists() or self.path.is_symlink() or (self.state_dir.is_symlink() and not self.state_dir.exists()):
                    raise
                return {"schema": "phosphene/image_tree@1", "trees": {}}
            data = json.loads(raw)
            if (not isinstance(data, dict) or not isinstance(data.get("trees"), dict)
                    or data.get("schema", "phosphene/image_tree@1") != "phosphene/image_tree@1"
                    or any(not isinstance(t, dict) or not isinstance(t.get("nodes"), list)
                           or any(not isinstance(n, dict) for n in t["nodes"])
                           for t in data["trees"].values())):
                raise ValueError("Invalid image library")
            return data
        except (ValueError, OSError, RecursionError) as exc:
            message = "Could not read your image projects. Saving is paused to protect them."
            backup = self.path.with_suffix(".recovery.json")
            try:
                # Keep the first damaged copy intact across polls and retries.
                if not backup.exists():
                    if "raw" in locals():
                        with backup.open("xb") as out:
                            out.write(raw)
                    else:
                        # A hard link can preserve an unreadable file without read access.
                        os.link(self.path, backup, follow_symlinks=False)
                message += f" Recovery copy: {backup.name}."
            except OSError:
                message += " Could not make a recovery copy. Check folder access and free space."
            raise LibraryError(message) from exc

    def _save(self, data: dict[str, Any], *, protect: str = "", source: str = "") -> None:
        trees = data["trees"]
        # Never remove the project being saved, either side of a fork, or a star.
        # Allow overflow while there are no older eligible projects.
        if len(trees) > self.MAX_PROJECTS and protect:
            pool = sorted((k for k, t in trees.items() if k not in (protect, source) and not t.get("starred")),
                          key=lambda k: trees[k].get("updated_at", 0))
            for k in pool[:len(trees) - self.MAX_PROJECTS]:
                del trees[k]
        try:
            self.state_dir.mkdir(parents=True, exist_ok=True)
            tmp = self.path.with_suffix(".json.tmp")
            tmp.write_text(json.dumps(data, indent=2), encoding="utf-8")
            os.replace(tmp, self.path)
        except OSError as exc:
            raise LibraryError("Could not save your image project. Check folder access and free space.") from exc

    def add_version(
        self,
        *,
        image_path: str,
        label: str,
        op: str = "generate",
        tree_id: str | None = None,
        parent_id: str | None = None,
        prompt: str = "",
        engine: str = "",
        seed: int | None = None,
        width: int | None = None,
        height: int | None = None,
        aspect: str = "",
        rgba: bool = False,
        snapback: bool = False,
        layers: list[dict[str, Any]] | None = None,
        project_name: str | None = None,
        extra: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Record a root or child version node; branches automatically off non-leaf parents."""
        now = time.time()
        with _TREE_LOCK:
            data = self._load()
            trees = data["trees"]
            tid = (tree_id or "").strip()
            if not tid or tid not in trees:
                tid = f"tree_{uuid.uuid4().hex[:10]}"
                clean_pname = (project_name or "").strip()[:60] or (label or "").strip()[:60] or "Untitled Project"
                trees[tid] = {
                    "id": tid,
                    "name": clean_pname,
                    "created_at": now,
                    "updated_at": now,
                    "nodes": [],
                }
            tree = trees[tid]
            if project_name and project_name.strip():
                tree["name"] = project_name.strip()[:60]
            elif not tree.get("name"):
                tree["name"] = (label or "Untitled Project").strip()[:60]
            nodes = tree["nodes"]
            pid = (parent_id or "").strip() or None
            if pid and not any(n["id"] == pid for n in nodes):
                pid = nodes[-1]["id"] if nodes else None

            # Compute friendly version tag: v0, v1, v2 or branch tag v1b, v1c
            if not nodes or pid is None:
                ver = f"v{len(nodes)}"
                is_branch = False
            else:
                siblings = [n for n in nodes if n.get("parent_id") == pid]
                parent = next((n for n in nodes if n["id"] == pid), None)
                if not siblings:
                    ver = f"v{len(nodes)}"
                    is_branch = False
                else:
                    suffix = chr(ord("b") + min(24, len(siblings) - 1))
                    base_v = (parent or {}).get("ver", f"v{len(nodes)}")
                    ver = f"{base_v}{suffix}"
                    is_branch = True

            node = {
                "id": f"node_{uuid.uuid4().hex[:10]}",
                "tree_id": tid,
                "parent_id": pid,
                "ver": ver,
                "branch": is_branch,
                "label": (label or op or "Edit").strip()[:80],
                "op": op,
                "path": str(image_path),
                "prompt": prompt,
                "engine": engine,
                "seed": seed,
                "width": width,
                "height": height,
                "aspect": aspect,
                "rgba": bool(rgba),
                "snapback": bool(snapback),
                "created_at": now,
                **({"layers": list(layers)} if layers else {}),
                **(extra or {}),
            }
            nodes.append(node)
            tree["updated_at"] = now
            self._save(data, protect=tid)
            return {"tree": tree, "node": node}

    def update_node_layers(
        self,
        *,
        tree_id: str,
        node_id: str,
        layers: list[dict[str, Any]],
        image_path: str | None = None,
        width: int | None = None,
        height: int | None = None,
        project_name: str | None = None,
        window: str = "",
        seen: int | None = None,
    ) -> dict[str, Any] | None:
        """Update the live Photoshop-style layer stack stored on an existing Edit Tree node.

        `window` and `seen` say which window saves, and which state of this version it started from. When another window has
        saved here since, nothing is written: {"elsewhere": the version as it is}."""
        now = time.time()
        with _TREE_LOCK:
            data = self._load()
            tree = data["trees"].get((tree_id or "").strip())
            if not tree:
                return None
            target = next((n for n in tree.get("nodes", []) if n.get("id") == node_id), None)
            if not target:
                return None
            if window and seen is not None and int(target.get("rev") or 0) != seen and target.get("window") != window:
                return {"elsewhere": dict(target)}
            target.update(rev=int(target.get("rev") or 0) + 1, window=window)
            if project_name and project_name.strip():
                tree["name"] = project_name.strip()[:60]
            # The picture of its layers is made anew with every change. Nothing but this version ever used the one before:
            # whoever takes it to Video gets a picture of their own.
            staged = any(isinstance(q, dict) and not q.get("isBase") and q.get("visible") is not False for q in target.get("layers") or [])
            before = str(target.get("path") or "") if staged and image_path else ""
            # Only pictures this very version had made. Projects from before this was noted keep theirs: somebody may have picked one elsewhere.
            if before != target.get("drawn"):
                before = ""
            target["layers"] = list(layers)
            if width and height:
                target.update(width=width, height=height)
            if image_path:
                target["path"] = target["drawn"] = str(image_path)
            tree["updated_at"] = now
            self._save(data, protect=tree["id"])
            spare = before if before and json.dumps(before) not in json.dumps(data) else ""
            return {"tree": tree, "node": target, "spare": spare}

    def rename_tree(self, *, tree_id: str, name: str) -> dict[str, Any] | None:
        """Rename an Image Studio project (Edit Tree)."""
        clean = (name or "").strip()[:60] or "Untitled Project"
        now = time.time()
        with _TREE_LOCK:
            data = self._load()
            tree = data["trees"].get((tree_id or "").strip())
            if not tree:
                return None
            tree["name"] = clean
            tree["updated_at"] = now
            self._save(data)
            return tree

    def star_tree(self, *, tree_id: str, starred: bool) -> dict[str, Any] | None:
        """Toggle starred/pinned status on an Image Studio project."""
        with _TREE_LOCK:
            data = self._load()
            tree = data["trees"].get((tree_id or "").strip())
            if not tree:
                return None
            tree["starred"] = bool(starred)
            self._save(data)
            return tree

    def delete_tree(self, *, tree_id: str) -> bool:
        """Remove an Image Studio project from the Edit Tree store (never deletes source PNGs)."""
        with _TREE_LOCK:
            data = self._load()
            tid = (tree_id or "").strip()
            if tid not in data["trees"]:
                return False
            # The last few stay in a drawer of their own: a press on the wrong ✕ is taken back with one press.
            gone = data.get("gone") if isinstance(data.get("gone"), dict) else {}
            gone.pop(tid, None)
            gone[tid] = data["trees"].pop(tid)
            data["gone"] = dict(list(gone.items())[-_GONE_KEPT:])
            self._save(data)
            return True

    def bring_back_tree(self, *, tree_id: str) -> bool:
        """A deleted project is there again, as it was."""
        with _TREE_LOCK:
            data = self._load()
            tid, gone = (tree_id or "").strip(), data.get("gone")
            if not isinstance(gone, dict) or tid not in gone or tid in data["trees"]:
                return False
            data["trees"][tid] = gone.pop(tid)
            self._save(data)
            return True

    def change_tree(self, *, tree_id: str, change) -> Any:
        """`change(tree)` changes a project in place, and the library is saved. What it returns is returned; with None nothing is
        saved. For what a feature keeps beside the versions of a project."""
        with _TREE_LOCK:
            data = self._load()
            tree = data["trees"].get((tree_id or "").strip())
            if not tree:
                return None
            said = change(tree)
            if said is not None:
                tree["updated_at"] = time.time()
                self._save(data, protect=tree["id"])
            return said

    def fork_tree(
        self,
        *,
        source_tree_id: str | None = None,
        source_node_id: str | None = None,
        name: str | None = None,
        image_path: str | None = None,
        layers: list[dict[str, Any]] | None = None,
        width: int | None = None,
        height: int | None = None,
    ) -> dict[str, Any] | None:
        """Clone an existing project (or specific version node / live layer stack) into a brand-new standalone Project."""
        now = time.time()
        with _TREE_LOCK:
            data = self._load()
            trees = data["trees"]
            src_tree = trees.get((source_tree_id or "").strip()) if source_tree_id else None
            src_node = None
            if src_tree and src_tree.get("nodes"):
                if source_node_id:
                    src_node = next((n for n in src_tree["nodes"] if n.get("id") == source_node_id), None)
                if src_node is None:
                    src_node = src_tree["nodes"][-1]

            base_name = (name or "").strip()[:60]
            if not base_name:
                src_name = (src_tree.get("name") if src_tree else "") or ((src_node or {}).get("label") or "Project")
                base_name = f"{src_name[:48].rstrip()} (Fork)"

            path_final = (image_path or "").strip() or (src_node.get("path") if src_node else "")
            if not path_final:
                return None
            layers_final = list(layers) if layers else (list(src_node.get("layers") or []) if src_node else [])
            w_final = width or (src_node.get("width") if src_node else None)
            h_final = height or (src_node.get("height") if src_node else None)

            new_tid = f"tree_{uuid.uuid4().hex[:10]}"
            root_node = {
                "id": f"node_{uuid.uuid4().hex[:10]}",
                "tree_id": new_tid,
                "parent_id": None,
                "ver": "v0",
                "branch": False,
                "label": f"Forked from {(src_node or {}).get('ver', 'v0')}" if src_node else "Forked Project",
                "op": "fork",
                "path": str(path_final),
                "prompt": (src_node or {}).get("prompt", ""),
                "engine": (src_node or {}).get("engine", ""),
                "seed": (src_node or {}).get("seed"),
                "width": w_final,
                "height": h_final,
                "aspect": (src_node or {}).get("aspect", ""),
                "rgba": bool((src_node or {}).get("rgba", False)),
                "snapback": False,
                "created_at": now,
                **({"layers": layers_final} if layers_final else {}),
            }
            new_tree = {
                "id": new_tid,
                "name": base_name,
                "forked_from": (source_tree_id or "").strip() or None,
                "created_at": now,
                "updated_at": now,
                "nodes": [root_node],
            }
            trees[new_tid] = new_tree
            self._save(data, protect=new_tid, source=new_tree['forked_from'] or '')
            return {"tree": new_tree, "node": root_node}

    def get_tree(self, tree_id: str) -> dict[str, Any] | None:
        with _TREE_LOCK:
            data = self._load()
            t = data["trees"].get(tree_id)
            if t and not t.get("name"):
                nodes = t.get("nodes") or []
                t["name"] = (nodes[-1].get("label") if nodes else "Untitled Project")[:60]
            return t

    def list_trees(self, limit: int = 500) -> list[dict[str, Any]]:
        return self.page(limit=limit)[0]

    def page(self, *, offset=0, limit=100):
        with _TREE_LOCK:
            data = self._load()
            items = sorted(
                data["trees"].values(),
                key=lambda t: (1 if t.get("starred") else 0, t.get("updated_at", 0)),
                reverse=True,
            )
            for t in items:
                if not t.get("name"):
                    nodes = t.get("nodes") or []
                    t["name"] = (nodes[-1].get("label") if nodes else "Untitled Project")[:60]
            return items[offset:offset + max(1, int(limit))], len(items)
