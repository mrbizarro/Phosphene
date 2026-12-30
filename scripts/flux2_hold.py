#!/usr/bin/env python3
"""FLUX.2 [klein] draws from pictures: mflux's own program, with two things of ours.

Every picture is looked at in its own shape. mflux squeezes each into the shape of the drawing: of an upright photo the man
came back twice as wide in a 16:9, and somebody's portrait was a stranger's.

And it can draw around a photo that stays where it is, the Image Studio's Expand:

    PHOS_FLUX2_HOLD='{"seen": [1248, 704], "at": [208, 0]}' python scripts/flux2_hold.py <what mflux-generate-flux2-edit takes>

Asked for a larger picture, the model was given the photo on a canvas whose new edges were a blurred mirror of it. It let
them stand: blurred strips, half a head twice. Given the photo itself, in its place, every new edge came out sharp, but
whoever the old edge had cut off stood there a second time: the first step decides who is where, and it saw only noise. So
the drawing begins one step later, with the photo already lying in it and the tone of its edge all around, and after every
step the photo is put back with as much noise as the rest still has. What comes next is drawn around it, and fits (some 45
drawings of three pictures, 27 Dec 2026). Its outermost tiles are let go, or a wave would break off where the photo ends.

    PHOS_FLUX2_READ='[1664, 768]' python scripts/flux2_hold.py <the same>

looks at each picture that large (its longest side) instead of as large as the drawing: somebody's portrait beside a large
drawing does not need its pixels.

    PHOS_FLUX2_HOLD='{"seen": [1664, 944], "at": [0, 0], "keep": false}' python scripts/flux2_hold.py <the same>

begins with the photo in the same way and then lets go of it: all of it is drawn anew, and everybody stays where they are and as
they stand. Beginning with noise alone, somebody seen from the side turned to the camera because a portrait of them did.

`seen`: how large the photo is in the drawing; `at`: where its corner lies. Both in the drawing's pixels, multiples of 16.
It is the first of --image-paths. --steps counts the one that is left out: 5 draws four. Everything else is mflux's own
program: its arguments, its progress, its way to stop.
"""
from __future__ import annotations

import json
import math
import os
import sys

TILE = 16                      # one token of the drawing is 16 x 16 pixels
LOOSE = 2                      # so many rows of the photo's tiles are let go where it is drawn on


def places(seen, at, wide: int, tall: int) -> tuple[list[int], list[float]]:
    """The tokens of a drawing that lie on the photo, row by row as the photo's own come, and how firmly each is held."""
    cols, rows, x, y, wide, tall = (int(v) // TILE for v in (*seen, *at, wide, tall))
    where, firm = [], []
    for r in range(rows):
        for c in range(cols):
            edge = [d for d, more in ((c, x), (cols - 1 - c, wide - x - cols), (r, y), (rows - 1 - r, tall - y - rows)) if more > 0]
            where.append((y + r) * wide + x + c)
            firm.append(min([1.0, *(d / LOOSE for d in edge)]))
    return where, firm


def underneath(photo, seen, at, wide: int, tall: int):
    """What the drawing begins with under its noise: the photo, and beyond its edges their own tone, softer the farther out."""
    import numpy as np  # noqa: PLC0415
    cols, rows, x, y, wide, tall = (int(v) // TILE for v in (*seen, *at, wide, tall))
    photo = np.asarray(photo, dtype=np.float32).reshape(rows, cols, -1)
    rim = np.array([(r, c) for r in range(rows) for c in range(cols) if r in (0, rows - 1) or c in (0, cols - 1)])
    tone = np.stack([photo[max(0, r - 2):r + 3, max(0, c - 2):c + 3].mean((0, 1)) for r, c in rim])
    spots = np.stack(np.meshgrid(np.arange(tall) - y, np.arange(wide) - x, indexing="ij"), -1).reshape(-1, 1, 2)
    far = ((spots - rim[None]) ** 2).sum(-1).astype(np.float32)
    share = np.exp(-(far - far.min(1, keepdims=True)) / 128)                    # tones within about 8 tiles count together
    out = ((share @ tone) / share.sum(1, keepdims=True)).reshape(tall, wide, -1)
    out[y:y + rows, x:x + cols] = photo
    return out.reshape(1, tall * wide, -1)


def own_shape(picture, wide: int, tall: int, longest: int = 0) -> tuple[int, int]:
    """How large a picture is looked at: in its own shape, with as many pixels as the drawing has, or so long on its longest side."""
    from PIL import Image  # noqa: PLC0415
    with Image.open(picture) as im:
        w, h = im.size
    k = longest / max(w, h) if longest else math.sqrt(wide * tall / (w * h))
    return max(TILE, round(w * k / TILE) * TILE), max(TILE, round(h * k / TILE) * TILE)


def look_at(*, vae, tiling_config, height, width, image_paths=None, first=None, read=()):
    """The tokens of the pictures, one after the other, and where each token lies. `first`: how large the first one is looked at.
    `read`: the longest side of each instead."""
    from mflux.models.common.latent_creator.latent_creator import LatentCreator  # noqa: PLC0415
    from mflux.models.flux2.latent_creator.flux2_latent_creator import Flux2LatentCreator as Latents  # noqa: PLC0415
    from mflux.models.flux2.variants.edit.flux2_klein_edit_helpers import _Flux2KleinEditHelpers as Helpers  # noqa: PLC0415
    packed, ids = [], []
    for i, path in enumerate(image_paths or []):
        w, h = first if first and i == 0 else own_shape(path, width, height, read[i] if i < len(read) else 0)
        pic = LatentCreator.encode_image(vae=vae, image_path=path, height=h, width=w, tiling_config=tiling_config)
        pic = Latents.patchify_latents(Helpers.crop_to_even_spatial(Helpers.ensure_4d_latents(pic)))
        pic = Helpers.bn_normalize_vae_encoded_latents(pic, vae=vae)
        packed.append(Latents.pack_latents(pic))
        ids.append(Latents.prepare_grid_ids(pic, t_coord=10 + 10 * i))
    return packed, ids


def look(read=()) -> None:
    """Teach mflux's FLUX.2 to look at every picture in its own shape. `read`: how large, by its longest side."""
    import mlx.core as mx  # noqa: PLC0415
    from mflux.models.flux2.variants.edit.flux2_klein_edit_helpers import _Flux2KleinEditHelpers as Helpers  # noqa: PLC0415

    def seen(*, batch_size=1, **asked):
        packed, ids = look_at(read=read, **asked)
        return (mx.concatenate(packed, axis=1), mx.concatenate(ids, axis=1)) if packed else (None, None)
    Helpers.prepare_reference_image_conditioning = staticmethod(seen)


def hold(seen, at, keep=True, read=()) -> None:
    """Teach mflux's FLUX.2 to begin with the first picture in its place, and to keep it there (`keep`). `read` as for `look`."""
    import mlx.core as mx  # noqa: PLC0415
    import numpy as np  # noqa: PLC0415
    from mflux.models.common.config.config import Config  # noqa: PLC0415
    from mflux.models.common.schedulers.flow_match_euler_discrete_scheduler import FlowMatchEulerDiscreteScheduler as Steps  # noqa: PLC0415
    from mflux.models.flux2.variants.edit.flux2_klein_edit_helpers import _Flux2KleinEditHelpers as Helpers  # noqa: PLC0415
    mx.set_cache_limit(1 << 30)          # 14 GB at its most instead of 21, just as fast (M4 Max)
    kept: dict = {}
    made, fresh, plain = Config.__init__, Helpers.prepare_generation_latents, Steps.step

    def config(self, *args, **more):
        made(self, *args, **more)
        kept["config"] = self

    def noise(**asked):
        out = fresh(**asked)
        kept["start"], kept["noise"] = out[0], out[0] + 0
        return out

    def there(*, height, width, batch_size=1, **asked):
        packed, ids = look_at(height=height, width=width, first=seen, read=read, **asked)
        ids[0] = ids[0] + mx.array([[[0, at[1] // TILE, at[0] // TILE, 0]]], dtype=ids[0].dtype)
        begin(packed[0], width, height)
        return mx.concatenate(packed, axis=1), mx.concatenate(ids, axis=1)

    def begin(photo, width, height):
        where, firm = places(seen, at, width, height)
        kept.update(photo=photo, where=mx.array(where), firm=mx.array(firm)[None, :, None])
        left = float(kept["config"].scheduler.sigmas[1])
        under = mx.array(underneath(np.array(photo.astype(mx.float32)), seen, at, width, height))
        kept["start"][:] = ((1 - left) * under + left * kept["noise"]).astype(kept["start"].dtype)

    def step(self, noise, timestep, latents, **more):
        sigmas = more["sigmas"] if "sigmas" in more else self.sigmas
        new = plain(self, noise, timestep, latents, **more)
        if timestep + 2 < len(sigmas):   # not after the last one: there the edge of the photo is as the model sees it, and the two are blended
            left, where, firm = sigmas[timestep + 1], kept["where"], kept["firm"]
            back = (1 - left) * kept["photo"] + left * kept["noise"][:, where]
            new[:, where] = (firm * back + (1 - firm) * new[:, where]).astype(new.dtype)
        return new

    Config.__init__ = config
    Config.init_time_step = property(lambda self: 1)
    Helpers.prepare_generation_latents = staticmethod(noise)
    Helpers.prepare_reference_image_conditioning = staticmethod(there)
    if keep:
        Steps.step = step


def main() -> int:
    said = json.loads(os.environ.get("PHOS_FLUX2_HOLD") or "{}")
    read = [max(0, int(v)) for v in json.loads(os.environ.get("PHOS_FLUX2_READ") or "[]")]
    if not said:
        try:
            look(read)
        except (ImportError, AttributeError) as exc:         # another mflux than the one we ship: as it draws by itself, then
            print(f"pictures are looked at in the shape of the drawing: {exc}", file=sys.stderr)
        from mflux.models.flux2.cli.flux2_edit_generate import main as draw  # noqa: PLC0415
        return draw() or 0
    seen, at = [int(v) for v in said["seen"]], [int(v) for v in said["at"]]
    if any(v % TILE for v in (*seen, *at)) or min(seen) < TILE or min(at) < 0:
        raise SystemExit(f"the photo does not lie on whole tiles: {said}")
    hold(seen, at, said.get("keep") is not False, read)
    from mflux.models.flux2.cli.flux2_edit_generate import main as draw  # noqa: PLC0415
    return draw() or 0


if __name__ == "__main__":
    sys.exit(main())
