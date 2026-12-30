"""Where a feature that is not in this tree joins the Studio's own work.

The Studio keeps projects, takes turns at the graphics chip and answers the page. A feature that ships in the Pro pack uses
those through here and nowhere else: `image_host()` hands it the Images tab's helpers, and `join()` lets it look after the
parts of a project that are its own. The Studio knows none of those parts. It keeps them exactly as they are, so a project
made with a feature opens, saves and comes back whole on a Studio that does not have it.
"""
from __future__ import annotations

import json as _json
from types import SimpleNamespace as _Space

#: Raised by one when something here changes its meaning. A feature built for another number does not start.
HOST = 1
#: What one layer may carry that this Studio does not know, in bytes of JSON.
_UNKNOWN_BYTES = 256 * 1024
_JOINED: dict[str, dict] = {}


def join(slug: str, *, layer_fields=(), layer=None, tree=None, usage=()) -> None:
    """`layer(item)` answers the feature's own fields (`layer_fields`) of a layer that is being saved, tidied up.
    `tree(tree_id)` answers what the feature has to say about a project that is being opened. `usage` names its buttons in the
    anonymous count of what is used (docs/ANALYTICS.md): a closed list, words only."""
    _JOINED[slug] = {"fields": frozenset(layer_fields), "layer": layer, "tree": tree, "usage": frozenset(usage)}


def leave(slug: str) -> None:
    _JOINED.pop(slug, None)


def kept_layer(item: dict, known) -> dict:
    """A layer as a project keeps it: the fields the Images tab knows, what each feature makes of its own, and everything
    else untouched. ValueError when that is more than a layer may carry."""
    out = {k: v for k, v in item.items() if k in known}
    rest = {k: v for k, v in item.items() if k not in known}
    for feature in _JOINED.values():
        if feature["layer"]:
            own = {k: rest.pop(k) for k in list(rest) if k in feature["fields"]}
            out.update(feature["layer"]({**own, "isBase": item.get("isBase")}))
    if rest and len(_json.dumps(rest)) > _UNKNOWN_BYTES:
        raise ValueError("Could not read the layers. Your project has not been changed.")
    return {**out, **rest}


def usage_names() -> frozenset:
    return frozenset().union(*(f["usage"] for f in _JOINED.values()))


def tree_notes(tree_id: str) -> dict:
    out: dict = {}
    for feature in _JOINED.values():
        if feature["tree"]:
            out.update(feature["tree"](tree_id) or {})
    return out


def image_host(version: int) -> _Space:
    """The helpers of the Images tab, for a feature built for this version of them."""
    if version != HOST:
        raise ImportError(f"this feature needs version {version} of the Images tab, and this Studio has {HOST}")
    from panel import routes_image  # noqa: PLC0415
    return _Space(version=HOST, read_json=routes_image._read_json_payload, library_errors=routes_image._library_errors,
                  gpu=routes_image._image_gpu, now_drawing=routes_image._now_drawing, small_tool=routes_image._small_tool,
                  picture_roots=routes_image._metadata_roots, own_picture=routes_image._own_picture,
                  img_prog=routes_image._IMG_PROG, img_prog_lock=routes_image._IMG_PROG_LOCK, img_prog_start=routes_image._img_prog_start,
                  img_prog_log=routes_image._img_prog_log, img_prog_finish=routes_image._img_prog_finish, step_re=routes_image._STEP_RE)
