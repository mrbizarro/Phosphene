"""Hair, cut out strand by strand.

A cut-out from a photo keeps bits of the old room between the curls, and they
give the picture away the moment it stands somewhere else. This solves the
opacity of every pixel around a head again:

1. what is certainly this person, what is certainly the old room, and the band
   of hair between the two, from the outline and the face;
2. how much each pixel in the band looks like the hair, and how much like the
   room right behind it;
3. an opacity that fits both and follows the picture's own lines. It is the
   closed-form matting equation, with the large-window operator that turns one
   step into a handful of box filters, solved by conjugate gradients;
4. the hair's own colour under every half-covered pixel, so no light or colour
   of the old room is left on it.

Only the band around a found face is touched, and only where hair and room can
be told apart: black hair before a black wall keeps the outline it had. That is
measured, on hair and room further away from the edge, where the answer is known.
"""
from __future__ import annotations

import numpy as np

#: A face is worked on at this height at most. More shows no more hair.
FACE_PX = 230


def _box(x: np.ndarray, r: int) -> np.ndarray:
    import cv2  # noqa: PLC0415
    return cv2.boxFilter(x, cv2.CV_32F, (2 * r + 1, 2 * r + 1), borderType=cv2.BORDER_REFLECT)


def _blur(x: np.ndarray, s: float) -> np.ndarray:
    """A soft blur, wide ones worked out small: nobody can tell, and it takes no time."""
    import cv2  # noqa: PLC0415
    k = max(1, int(s / 3.5))
    if k == 1:
        return cv2.GaussianBlur(x, (0, 0), s)
    h, w = x.shape[:2]
    small = cv2.resize(x, (max(2, w // k), max(2, h // k)), interpolation=cv2.INTER_AREA)
    return cv2.resize(cv2.GaussianBlur(small, (0, 0), s / k), (w, h), interpolation=cv2.INTER_LINEAR)


class _Guide:
    """The picture as a guide: opacity runs along its lines and stops at its edges."""

    def __init__(self, rgb: np.ndarray, r: int, eps: float):
        self.I, self.r = rgb, r
        self.mean = _box(rgb, r)
        var = {}
        for i in range(3):
            for j in range(i, 3):
                var[i, j] = _box(rgb[..., i] * rgb[..., j], r) - self.mean[..., i] * self.mean[..., j]
        a, b, c = var[0, 0] + eps, var[0, 1], var[0, 2]
        d, e, f = var[1, 1] + eps, var[1, 2], var[2, 2] + eps
        inv = [d * f - e * e, c * e - b * f, b * e - c * d, a * f - c * c, b * c - a * e, a * d - b * b]
        det = a * inv[0] + b * inv[1] + c * inv[2]
        self.inv = [q / np.maximum(det, 1e-12) for q in inv]

    def lines(self, p: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        """The straight line from colour to opacity in every window."""
        mp = _box(p, self.r)
        cov = _box(self.I * p[..., None], self.r) - self.mean * mp[..., None]
        x, y, z = cov[..., 0], cov[..., 1], cov[..., 2]
        i = self.inv
        a = np.dstack([i[0] * x + i[1] * y + i[2] * z, i[1] * x + i[3] * y + i[4] * z, i[2] * x + i[4] * y + i[5] * z])
        b = mp - np.einsum("ijk,ijk->ij", a, self.mean)
        return _box(a, self.r), _box(b, self.r)

    def lap(self, p: np.ndarray) -> np.ndarray:
        a, b = self.lines(p)
        return p - (np.einsum("ijk,ijk->ij", a, self.I) + b)


def _solve(guide: _Guide, start: np.ndarray, known: np.ndarray, want: np.ndarray, weight: np.ndarray, steps: int) -> np.ndarray:
    """Conjugate gradients on the unknown pixels, the known ones held."""
    free = (~known).astype(np.float32)
    fixed = start * known
    rhs = (weight * want - guide.lap(fixed)) * free

    def apply(v):
        return (guide.lap(v) + weight * v) * free

    x = start * free
    r = rhs - apply(x)
    p, rr = r.copy(), float((r * r).sum())
    first = max(rr, 1e-12)
    for _ in range(steps):
        q = apply(p)
        k = rr / max(float((p * q).sum()), 1e-12)
        x += k * p
        r -= k * q
        new = float((r * r).sum())
        if new < first * 1e-5:
            break
        p = r + (new / max(rr, 1e-12)) * p
        rr = new
    return np.clip(x + fixed, 0, 1)


def _spread(rgb: np.ndarray, w: np.ndarray, sigmas: tuple[float, ...]) -> np.ndarray:
    """The colour of the marked pixels, carried on to the others: the nearest wins."""
    out, left = np.zeros_like(rgb), np.ones(w.shape, np.float32)
    for s in sigmas:
        ww = _blur(w, s)
        col = _blur(rgb * w[..., None], s) / np.maximum(ww[..., None], 1e-5)
        k = left * np.clip(ww * 12, 0, 1)
        out += col * k[..., None]
        left -= k
    out += col * left[..., None]
    return out


def _tones(px: np.ndarray, k: int = 4, rounds: int = 8) -> list[tuple[np.ndarray, np.ndarray, float]]:
    """A few typical tones of these pixels: (mean, inverse covariance, share)."""
    if len(px) > 6000:
        px = px[:: len(px) // 6000 + 1]
    at = px[np.argsort(px.sum(1))][np.linspace(0, len(px) - 1, k * 2 + 1).astype(int)[1::2]]
    for _ in range(rounds):
        near = ((px[:, None] - at[None]) ** 2).sum(2).argmin(1)
        at = np.stack([px[near == i].mean(0) if (near == i).any() else at[i] for i in range(k)])
    tones = []
    for i in range(k):
        q = px[near == i]
        if len(q) < 12:
            continue
        cov = np.cov(q.T) + np.eye(3) * 1.6e-4
        tones.append((q.mean(0).astype(np.float32), np.linalg.inv(cov).astype(np.float32), len(q) / len(px)))
    return tones


def _far(rgb: np.ndarray, tones) -> tuple[np.ndarray, np.ndarray]:
    """For each colour: how many steps to the nearest of these tones, and how dense they are there."""
    near, dense = np.full(rgb.shape[:2], 1e6, np.float32), np.zeros(rgb.shape[:2], np.float32)
    for mean, inv, share in tones:
        d = rgb - mean
        q = np.einsum("ijk,ijk->ij", d @ inv, d)
        near = np.minimum(near, q)
        dense += share * np.sqrt(max(float(np.linalg.det(inv)), 1e-12)) / 15.75 * np.exp(-0.5 * np.minimum(q, 60))
    return np.sqrt(np.maximum(near, 0)), dense


def _own_colour(rgb: np.ndarray, alpha: np.ndarray, rounds: int = 12) -> np.ndarray:
    """The person's own colour under every pixel, first for whole patches, then for smaller and smaller ones."""
    import cv2  # noqa: PLC0415
    H, W = alpha.shape
    sizes = [(H, W)]
    while min(sizes[-1]) > 8:
        sizes.append((max(1, sizes[-1][0] // 2), max(1, sizes[-1][1] // 2)))
    F = B = None
    for n, (h, w) in enumerate(reversed(sizes)):
        fit = lambda x: cv2.resize(x, (w, h), interpolation=cv2.INTER_AREA)  # noqa: E731, B023
        I, a = fit(rgb), fit(alpha)
        if F is None:
            F, B = I.copy(), I.copy()
        else:
            F, B = (cv2.resize(q, (w, h), interpolation=cv2.INTER_LINEAR) for q in (F, B))
        pa = np.pad(a, 1, mode="edge")
        sides = [(0, 1), (2, 1), (1, 0), (1, 2)]
        near = [pa[y:y + h, x:x + w] for y, x in sides]
        ws = [1e-3 + 0.5 * np.abs(a - q) for q in near]
        total = sum(ws)
        a1 = a[..., None]
        # Two unknown colours per pixel: a small system with the same matrix for all three channels.
        m11, m12, m22 = a * a + total, a * (1 - a), (1 - a) ** 2 + total
        det = np.maximum(m11 * m22 - m12 * m12, 1e-9)
        for _ in range(rounds * 3 if n == 0 else 4 if min(h, w) > 260 else rounds):
            fs, bs = (np.pad(q, ((1, 1), (1, 1), (0, 0)), mode="edge") for q in (F, B))
            sf = sum(k[..., None] * fs[y:y + h, x:x + w] for k, (y, x) in zip(ws, sides))
            sb = sum(k[..., None] * bs[y:y + h, x:x + w] for k, (y, x) in zip(ws, sides))
            r1, r2 = a1 * I + sf, (1 - a1) * I + sb
            F = np.clip((m22[..., None] * r1 - m12[..., None] * r2) / det[..., None], 0, 1)
            B = np.clip((m11[..., None] * r2 - m12[..., None] * r1) / det[..., None], 0, 1)
    return F


def _one(rgb: np.ndarray, a0: np.ndarray, face: tuple[float, float, float, float]):
    """Opacity and colour around one head. `face` is (x, y, w, h) in pixels of this crop."""
    import cv2  # noqa: PLC0415
    fx, fy, fw, fh = face
    H, W = a0.shape
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    cx, cy = fx + fw / 2, fy + fh / 2
    solid = (a0 > 0.5).astype(np.uint8)
    # The edge of the photo is no edge of the person.
    pad = cv2.copyMakeBorder(solid, 2, 2, 2, 2, cv2.BORDER_REPLICATE)
    inside = cv2.distanceTransform(pad, cv2.DIST_L2, 5)[2:-2, 2:-2]
    outside = cv2.distanceTransform(1 - pad, cv2.DIST_L2, 5)[2:-2, 2:-2]

    core = ((xx - cx) / (fw * 0.47)) ** 2 + ((yy - cy - fh * 0.03) / (fh * 0.60)) ** 2 < 1
    skin_px = rgb[(((xx - cx) / (fw * 0.33)) ** 2 + ((yy - cy - fh * 0.05) / (fh * 0.30)) ** 2 < 1) & (inside > 0)]
    seeds = (inside > fh * 0.13) & (yy < fy + fh * 0.10) & (np.abs(xx - cx) < fw * 0.72) & ~core
    if int(seeds.sum()) < 120 or len(skin_px) < 60:
        return None
    skin = _tones(skin_px, 3)
    hair_px = rgb[seeds]
    other = _far(hair_px[None], skin)[0][0] > 2.2
    if other.mean() <= 0.35:
        # A high forehead: the hair is what is no skin closer to the edge.
        edge_px = rgb[(inside > max(2.0, fh * 0.04)) & (yy < fy + fh * 0.32) & (np.abs(xx - cx) < fw * 0.85) & ~core]
        off = _far(edge_px[None], skin)[0][0] > 2.2 if len(edge_px) else np.zeros(0, bool)
        if int(off.sum()) >= 120:
            hair_px, other = edge_px[off], np.ones(int(off.sum()), bool)
    hair = _tones(hair_px[other] if other.mean() > 0.35 else hair_px, 4)
    (like_hair, hair_here), (like_skin, _) = _far(rgb, hair), _far(rgb, skin)

    # Around the head to the jaw, and further down wherever this hair goes on.
    head = (yy < fy + fh * 0.86) & (np.abs(xx - cx) < fw * 1.75)
    hairy = _blur(((like_hair < 3.0) & (like_skin > like_hair) & (inside > 0)).astype(np.float32), max(2.0, fh * 0.05))
    long = (yy >= fy + fh * 0.60) & (hairy > 0.45)
    # A coat in the colour of the hair goes on to the edge of the photo. Hair ends.
    n, parts = cv2.connectedComponents(long.astype(np.uint8))
    for i in range(1, n):
        if (parts[-1] == i).any() or (parts[:, 0] == i).any() or (parts[:, -1] == i).any():
            long &= parts != i
    long = cv2.dilate(long.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * round(fh * 0.12) + 1,) * 2)) > 0
    zone = head | long
    skin_here = (like_skin < 2.6) & (like_skin < like_hair) & (inside > max(2.0, fh * 0.018))
    skin_here = cv2.morphologyEx(skin_here.astype(np.uint8), cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))) > 0
    deep, far = fh * 0.30, fh * 0.17
    by_hair = cv2.dilate((hairy > 0.22).astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * round(fh * 0.13) + 1,) * 2)) > 0
    band = zone & (((inside > 0) & (inside < deep) & by_hair & ~core & ~skin_here) | ((inside == 0) & (outside < far)))
    if int(band.sum()) < 200:
        return None

    # The old room right behind the hair, near and further off.
    room = ((outside > max(3.0, fh * 0.045)) & (a0 < 0.05)).astype(np.float32)
    if int(room.sum()) < 200:
        return None
    near_room = _spread(rgb, room, (fh * 0.05, fh * 0.12, fh * 0.32))
    spread2 = np.maximum(_spread((rgb - near_room) ** 2, room, (fh * 0.05, fh * 0.12, fh * 0.32)), 6e-4)
    like_room = np.sqrt((((rgb - near_room) ** 2) / spread2).sum(2))
    room_here = np.exp(-0.5 * np.minimum(like_room, 11) ** 2) / (15.75 * np.sqrt(spread2.prod(2)))
    # A share between the two, and how much to trust it. A person has more colours
    # than we have seen, so inside the outline an unknown one is theirs, and the
    # further in, the more it takes to say it is not.
    depth = np.clip(inside / deep, 0, 1)
    theirs = np.where(inside > 0, 4 + 60 * depth * depth, 0.02)
    want = (hair_here + theirs) / (hair_here + room_here + theirs)
    sure = np.abs(want - 0.5) * 2 * np.clip(np.log10(1 + hair_here + room_here) / 1.5, 0, 1)
    # Outside the old outline, only a clear strand of hair may come back.
    sure = np.where((inside == 0) & (want > 0.5), sure * 0.5, sure)
    weight = np.where(band, 0.004 + 0.10 * sure, 0).astype(np.float32)
    # Can the two be told apart here? Asked where the answer is known: how much of
    # the room further out looks like this hair, how much of the hair further in like the room.
    def mixed(where, wrong):
        w = where.astype(np.float32)
        return _blur(w * wrong, fh * 0.22) / np.maximum(_blur(w, fh * 0.22), 1e-4)
    ring = (outside > fh * 0.20) & (outside < fh * 0.85) & (a0 < 0.05)
    deeper = (inside > fh * 0.10) & (inside < fh * 0.45) & ~core & ~skin_here & zone
    trust_in = np.clip(1.5 - mixed(deeper, like_room < np.minimum(like_hair, 3.2)) * 9, 0, 1)
    trust_out = np.clip(1.25 - mixed(ring, like_hair < np.minimum(like_room, 3.2)) * 26, 0, 1)
    trust = np.where(inside > 0, trust_in, trust_in * trust_out) * trust_in
    trust = cv2.GaussianBlur(trust.astype(np.float32), (0, 0), max(1.5, fh * 0.03))

    known = ~band
    alpha = np.where(band, np.where(sure > 0.25, want, a0), a0).astype(np.float32)
    alpha = np.where(known & zone, np.where(inside > 0, np.maximum(a0, (inside > 1.5).astype(np.float32)), np.minimum(a0, 1.0)), alpha).astype(np.float32)
    for r, eps, steps in ((max(3, round(fh * 0.045)), 1e-4, 26), (max(2, round(fh * 0.014)), 2e-5, 34)):
        alpha = _solve(_Guide(rgb, r, eps), alpha, known, want.astype(np.float32), weight, steps)
    out = np.where(band, np.clip((alpha - 0.045) / 0.91, 0, 1), a0)
    # Ease into the untouched cut-out at the edge of the zone.
    ease = cv2.GaussianBlur(zone.astype(np.float32), (0, 0), max(1.5, fh * 0.02))
    ease = np.clip(ease * 2 - 1, 0, 1)
    out = a0 * (1 - ease * trust) + out * ease * trust
    # A strand is thin, and the further out the clearer it has to be. A soft patch is the old room.
    wide = cv2.morphologyEx(out.astype(np.float32), cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * max(1, round(fh * 0.014)) + 1,) * 2))
    away = 0.34 * np.clip(outside / far, 0, 1)
    thin = np.clip((out - wide * np.clip(outside / (fh * 0.05), 0, 1) - away) / (1 - away), 0, 1)
    out = np.where(inside == 0, np.maximum(thin, np.minimum(a0, out)), out)
    # It also hangs on the head. What floats by itself belongs to the old room.
    n, parts, stats, _ = cv2.connectedComponentsWithStats((np.maximum(out, a0) > 0.10).astype(np.uint8), connectivity=8)
    if n > 1:
        loose = (parts != 1 + int(stats[1:, cv2.CC_STAT_AREA].argmax())) & (inside == 0)
        out = np.where(loose, np.minimum(out, a0), out)
    colour = _own_colour(rgb, np.where(band, out, a0).astype(np.float32))
    return out, colour, ease


def loose(rgb_u8: np.ndarray, alpha_u8: np.ndarray, faces: list) -> np.ndarray:
    """Strands that fly further out than the cut-out reaches, as a mask over the photo.

    Whoever paints the room behind this person has to paint these over too, or
    they stay hanging in the air when the person walks away. Only before a calm
    room: in front of leaves or books a strand looks like everything else."""
    import cv2  # noqa: PLC0415
    H, W = alpha_u8.shape
    out = np.zeros((H, W), np.uint8)
    disc = lambda r: cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * max(1, round(r)) + 1,) * 2)  # noqa: E731
    for box in sorted(faces, key=lambda b: -b[3])[:4]:
        fx, fy, fw, fh = box[0] * W, box[1] * H, box[2] * W, box[3] * H
        if fh < 36:
            continue
        x0, x1 = int(max(0, fx + fw / 2 - fh * 2.2)), int(min(W, fx + fw / 2 + fh * 2.2))
        y0, y1 = int(max(0, fy - fh * 1.25)), int(min(H, fy + fh * 2.4))
        k = min(1.0, FACE_PX / fh)
        size = (max(8, round((x1 - x0) * k)), max(8, round((y1 - y0) * k)))
        rgb = cv2.resize(rgb_u8[y0:y1, x0:x1], size, interpolation=cv2.INTER_AREA)
        a = cv2.resize(alpha_u8[y0:y1, x0:x1], size, interpolation=cv2.INTER_AREA)
        f = fh * k
        gone = cv2.distanceTransform((a < 24).astype(np.uint8), cv2.DIST_L2, 5)
        fine = np.zeros(a.shape, np.uint8)
        for c in cv2.split(rgb):
            fine = np.maximum(fine, np.maximum(cv2.morphologyEx(c, cv2.MORPH_TOPHAT, disc(f * 0.022)), cv2.morphologyEx(c, cv2.MORPH_BLACKHAT, disc(f * 0.022))))
        fine = (fine > 14).astype(np.uint8)
        # How busy the room is by itself, a little further away from the head.
        ring = ((gone > f * 0.55) & (gone < f * 1.2)).astype(np.float32)
        busy = _blur(ring * fine, f * 0.35) / np.maximum(_blur(ring, f * 0.35), 1e-3)
        band = (gone > 0) & (gone < f * 0.55) & (busy < 0.10)
        yy, xx = np.mgrid[0:a.shape[0], 0:a.shape[1]].astype(np.float32)
        head = (yy < (fy - y0) * k + f * 0.95) & (np.abs(xx - (fx + fw / 2 - x0) * k) < fw * k * 1.3)
        joined = cv2.dilate(((fine > 0) & band | (gone < np.where(head, f * 0.05, 1.5))).astype(np.uint8), disc(f * 0.012))
        _, parts = cv2.connectedComponents(joined)
        held = np.isin(parts, np.unique(parts[(a > 128)])) & (parts > 0) & (joined > 0) & (gone > 0)
        held = cv2.dilate(held.astype(np.uint8), disc(f * 0.02)) * 255
        out[y0:y1, x0:x1] = np.maximum(out[y0:y1, x0:x1], cv2.resize(held, (x1 - x0, y1 - y0), interpolation=cv2.INTER_LINEAR))
    return out


def refine(rgb_u8: np.ndarray, alpha_u8: np.ndarray, faces: list, clean_u8: np.ndarray | None = None) -> tuple[np.ndarray, np.ndarray]:
    """`rgb_u8` is the photo, `alpha_u8` its cut-out, `faces` boxes (x, y, w, h) as
    shares of the photo, `clean_u8` the cut-out's colours so far. Returns colours, opacity."""
    import cv2  # noqa: PLC0415
    H, W = alpha_u8.shape
    out_rgb = (rgb_u8 if clean_u8 is None else clean_u8).astype(np.float32) / 255
    out_a = alpha_u8.astype(np.float32) / 255
    photo = rgb_u8.astype(np.float32) / 255
    for box in sorted(faces, key=lambda b: -b[3])[:4]:
        fx, fy, fw, fh = box[0] * W, box[1] * H, box[2] * W, box[3] * H
        if fh < 36:
            continue
        x0, x1 = int(max(0, fx + fw / 2 - fh * 1.75)), int(min(W, fx + fw / 2 + fh * 1.75))
        y0, y1 = int(max(0, fy - fh * 1.25)), int(min(H, fy + fh * 2.6))
        if x1 - x0 < 32 or y1 - y0 < 32:
            continue
        k = min(1.0, FACE_PX / fh)
        size = (max(8, round((x1 - x0) * k)), max(8, round((y1 - y0) * k)))
        shrink = lambda q: cv2.resize(q, size, interpolation=cv2.INTER_AREA) if k < 1 else q  # noqa: E731, B023
        crop, a0 = photo[y0:y1, x0:x1], out_a[y0:y1, x0:x1]
        got = _one(shrink(crop), shrink(a0), ((fx - x0) * k, (fy - y0) * k, fw * k, fh * k))
        if got is None:
            continue
        a, colour, ease = got
        if k < 1:
            # Solved small, laid over the full photo along its own lines.
            guide = _Guide(shrink(crop), max(2, round(fh * k * 0.014)), 2e-5)
            la, lb = guide.lines(a.astype(np.float32))
            grow = lambda q: cv2.resize(q, (x1 - x0, y1 - y0), interpolation=cv2.INTER_LINEAR)  # noqa: E731, B023
            a = np.clip(np.einsum("ijk,ijk->ij", grow(la), crop) + grow(lb), 0, 1)
            colour, ease = grow(colour), grow(ease)
            a = a0 * (1 - ease) + a * ease
        see = np.clip((1 - a) * 1.6, 0, 1) * ease
        out_rgb[y0:y1, x0:x1] = out_rgb[y0:y1, x0:x1] * (1 - see[..., None]) + colour * see[..., None]
        out_a[y0:y1, x0:x1] = a
    return (np.clip(out_rgb, 0, 1) * 255).round().astype(np.uint8), (np.clip(out_a, 0, 1) * 255).round().astype(np.uint8)
