"""Low-memory LTX rendering for 16-24 GB Macs (5.0.20).

Three exact techniques the warm helper uses on the block-streamed path
(``LTX_LOW_RAM_STREAM``, every Mac with 24 GB or less). "Exact" is measured,
not argued: each one leaves the final video and audio latents bit-identical
to the path it replaces (proven by the low-memory build's own renders).

1. **Layer-streamed prompt encode** (:func:`streamed_prompt_encode`).
   4.19.10 already split the encode in two halves (the text model, freed,
   then the connector), which took the encode peak from ~15.5 GB to ~8.6 GB.
   Each half was still loaded whole: the 6.7 GB Gemma 4 tower, then the
   6.3 GB bf16 connector. Here both are built over LAZY weights and walked
   one layer / one connector block at a time: a layer's weights are read just
   before it runs and dropped as soon as its output is materialized. Same
   modules, same primitives, same order, so the embeddings do not change;
   the encode keeps about one layer and the hidden states resident instead
   of a whole model. Each read is still done on its own, before the GPU work
   that needs it (the 4.19.17 watchdog fix, now per layer).

2. **Prompt-embedding cache** (:class:`EmbeddingCache`). A retake, a new seed
   or a queue of takes of one prompt re-ran the whole encode: ~13 GB read
   from disk and the phase where most 16 GB failures happen. The embeddings
   are a pure function of (prompt, text encoder, connector, max length), so a
   small LRU of them skips the encode, bit for bit.

3. **Runtime LoRAs on the streamed transformer** (:class:`StreamedLoras`).
   The block streamer rebinds ONE shared block's weights per index, so the
   engine could only FUSE a LoRA into streamed blocks - which on a Q4 pack
   destroys ~93 % of the delta - and refuses the exact unfused branch. Here
   the shared block's linears are wrapped once with the engine's own
   unfused adapters, and every bind loads that block's A/B next to its base
   weights. The arithmetic is the resident unfused path's, so a character or
   style LoRA renders the same on a 16 GB Mac as on a 64 GB one, at block-
   streaming memory instead of a resident 11 GB transformer.

Nothing here changes a Mac over 24 GB: the helper only calls into this
module on the streamed path (the cache aside, which is exact everywhere, and
the decode watch below).

4. **Decode watch** (:func:`install_decode_watch`, every Mac, 5.2.19). ffmpeg's
   messages go to a file instead of a pipe nobody read, the decode says where
   it is, and one that stops moving is recovered or stopped. The frames and the
   ffmpeg settings are the engine's own.
"""
from __future__ import annotations

import collections
import os
import stat
import sys
import tempfile
import threading
import time
from contextlib import contextmanager
from pathlib import Path

__all__ = [
    "EmbeddingCache",
    "EMBEDDINGS",
    "OnDemandLoraState",
    "StreamedLoras",
    "embedding_key",
    "stream_text_encoder_wanted",
    "streamed_prompt_encode",
]


def _mx():
    import mlx.core as mx
    return mx


def _materialize(*trees) -> None:
    """MLX graph evaluation of every array in ``trees`` (never Python eval)."""
    mx = _mx()
    from mlx.utils import tree_flatten
    arrays = []
    for tree in trees:
        if isinstance(tree, mx.array):
            arrays.append(tree)
        elif tree is not None:
            arrays.extend(v for _k, v in tree_flatten(tree) if isinstance(v, mx.array))
    if arrays:
        getattr(mx, "eval")(arrays)


def _cleanup() -> None:
    try:
        from ltx_core_mlx.utils.memory import aggressive_cleanup
        aggressive_cleanup()
    except Exception:
        try:
            _mx().clear_cache()
        except Exception:
            pass


# ---------------------------------------------------------------------------
# 1. Layer-streamed prompt encode
# ---------------------------------------------------------------------------


def stream_text_encoder_wanted() -> bool:
    """On unless ``LTX_STREAM_TEXT_ENCODER=0`` (the escape hatch). The helper
    asks only on the streamed path, so this never changes a big Mac."""
    return (os.environ.get("LTX_STREAM_TEXT_ENCODER") or "1").strip().lower() not in (
        "0", "false", "no", "off")


class _UseOnce:
    """Stand-in for one layer of a model that is walked exactly once.

    On call: read the layer's weights (Load nodes only, so the disk read runs
    on its own with no GPU work queued behind it - the 4.19.17 watchdog
    lesson), run the layer, materialize its output, then drop the layer so
    its weights are freed before the next one is read. Attribute reads pass
    through (the Gemma 4 walk asks each layer for its ``layer_type``).
    A second call is a bug in the caller and raises instead of silently
    computing with nothing."""

    __slots__ = ("_m", "_name", "_after", "_next")

    def __init__(self, module, name: str, after=None, read_ahead=None):
        object.__setattr__(self, "_m", module)
        object.__setattr__(self, "_name", name)
        object.__setattr__(self, "_after", after)
        object.__setattr__(self, "_next", read_ahead)

    def __call__(self, *args, **kwargs):
        module = object.__getattribute__(self, "_m")
        if module is None:
            raise RuntimeError(f"streamed {self._name} was used twice")
        _materialize(module.parameters())        # a no-op when read ahead
        # Read the NEXT layer's weights while this one computes: Load nodes
        # run on the CPU stream, and no GPU work waits on them, so the disk
        # read overlaps the compute (two layers resident, not one). On short
        # GPU steps (MLX_MAX_OPS_PER_BUFFER=1, after a watchdog kill), skip
        # read-ahead so only one block is resident and no background disk I/O
        # competes with the GPU.
        nxt = object.__getattribute__(self, "_next")
        if nxt is not None:
            object.__setattr__(self, "_next", None)
            if _read_ahead_wanted():
                _read_ahead(nxt)
        out = module(*args, **kwargs)
        _materialize(out)
        object.__setattr__(self, "_m", None)
        after = object.__getattribute__(self, "_after")
        if after is not None:
            after()
        return out

    def __getattr__(self, name):
        module = object.__getattribute__(self, "_m")
        if module is None:
            raise AttributeError(name)
        return getattr(module, name)


def _read_ahead_wanted() -> bool:
    """Overlap the next layer's disk read with compute unless short GPU steps
    are active (MLX_MAX_OPS_PER_BUFFER=1, after a macOS GPU watchdog stop)."""
    return (os.environ.get("MLX_MAX_OPS_PER_BUFFER") or "").strip() != "1"


def _read_ahead(module) -> None:
    mx = _mx()
    from mlx.utils import tree_flatten
    try:
        arrays = [v for _k, v in tree_flatten(module.parameters()) if isinstance(v, mx.array)]
        if arrays:
            mx.async_eval(arrays)
    except Exception:
        pass   # read ahead is an optimisation; the layer reads its own weights anyway


def _free() -> None:
    """Per-layer release. No gc pass (the walk holds no cycles, and a full
    collection per layer costs seconds over 65 layers): dropping the last
    reference frees the arrays, and this returns the buffers to the system."""
    try:
        _mx().clear_cache()
    except Exception:
        pass


def _stream_list(items, label: str, first_after=None) -> None:
    """Replace each module in ``items`` (a list) by a use-once stand-in that
    reads the following module ahead."""
    raw = list(items)
    for i, module in enumerate(raw):
        after = first_after if (i == 0 and first_after is not None) else _free
        items[i] = _UseOnce(module, f"{label} {i}", after,
                            read_ahead=raw[i + 1] if i + 1 < len(raw) else None)


def _lazy_gemma4_language_model(gemma_path: str):
    """A GemmaLanguageModel whose Gemma 4 tower holds LAZY weights.

    The engine's ``load_gemma4_tower`` minus its final ``mx.eval``: the same
    config, sanitizer, pack quantization and strict load, so the tower is the
    same module with the same arrays - nothing is read from disk until a layer
    runs. Returns None for a Gemma 3 pack (LTX-2.3), which keeps the 4.19.10
    split encode."""
    from ltx_core_mlx.text_encoders.gemma.encoders import base_encoder as be
    from ltx_core_mlx.text_encoders.gemma import gemma4_pack as gp
    from ltx_core_mlx.text_encoders.gemma.gemma4 import (
        Gemma4TextConfig,
        Gemma4TextTower,
        sanitize_weights,
    )
    from ltx_core_mlx.text_encoders.gemma.loader import detect_text_encoder, resolve_text_tower

    te = be.GemmaLanguageModel()
    te._architecture = resolve_text_tower(detect_text_encoder(gemma_path))
    if not te.is_gemma4:
        return None
    raw = gp.read_config(gemma_path)
    cfg = Gemma4TextConfig.from_dict(raw)
    tower = Gemma4TextTower(cfg)
    weights = sanitize_weights(gp.load_shard_weights(gemma_path), cfg)
    gp.apply_pack_quantization(tower, weights, raw)
    tower.load_weights(list(weights.items()), strict=True)
    del weights
    te._model = tower
    te._tokenizer = be._load_tokenizer(gemma_path)
    te._model_path = gemma_path
    te._phos_lazy = True
    return te


def _stream_tower_layers(tower) -> None:
    # H74 (fleet, 5.0.84 after H72): embed_tokens (~504 MB) and optional
    # per-layer input modules stayed lazy while layer 0 queued layer 1's
    # read-ahead and a Metal command buffer behind them, causing gpu_timeout
    # even on short GPU steps and 256-token fallback. Wrapping them in
    # _UseOnce reads each weight set on the CPU stream alone before GPU use
    # and drops the embedding table before layer 0 loads.
    for attr in ("embed_tokens", "embed_tokens_per_layer",
                 "per_layer_model_projection", "per_layer_projection_norm"):
        if attr in tower and not isinstance(tower[attr], _UseOnce):
            tower[attr] = _UseOnce(tower[attr], attr, _free)
    layers = tower.layers
    released = {"embed": False}

    def drop_embedding():
        # Drop the now-empty embed_tokens stand-in once layer 0 finishes.
        if not released["embed"]:
            released["embed"] = True
            try:
                tower.pop("embed_tokens", None)
            except Exception:
                pass
            _free()

    _stream_list(layers, "text layer", first_after=drop_embedding)


class _OneSideAtATime:
    """The connector's text projection, one output at a time.

    ``TextEmbeddingProjection`` holds two big linears - video (1.54 GB, one
    tensor) and audio (0.77 GB) - and computes video, then audio. This runs
    the same two products with the same scale (``sqrt(dim / embedding_dim)``,
    the engine's formula) in the same order, but reads each weight just
    before its product and frees it right after, so both are never resident
    together."""

    def __init__(self, projection):
        self._p = projection

    def __call__(self, hidden_states):
        import math
        p = self._p
        if p is None:
            raise RuntimeError("streamed text projection was used twice")
        outs = []
        for name in ("video_aggregate_embed", "audio_aggregate_embed"):
            linear = p[name]
            _materialize(linear.parameters())
            scale = math.sqrt(linear.weight.shape[0] / p.embedding_dim)
            from ltx_watchdog import project
            y = project(linear, hidden_states * scale)
            _materialize(y)
            outs.append(y)
            p.pop(name, None)
            del linear
            _free()
        self._p = None
        return outs[0], outs[1]


def _lazy_connector(model_dir):
    from ltx_core_mlx.text_encoders.gemma.feature_extractor import GemmaFeaturesExtractorV2
    from ltx_core_mlx.utils.weights import load_split_safetensors

    fx = GemmaFeaturesExtractorV2()
    weights = load_split_safetensors(Path(model_dir) / "connector.safetensors", prefix="connector.")
    fx.connector.load_weights(list(weights.items()))
    del weights
    c = fx.connector
    # nn.Module is a dict: assign the stand-ins as items so attribute reads
    # (which look in the dict first) find them.
    c["text_embedding_projection"] = _OneSideAtATime(c["text_embedding_projection"])
    for side in ("video_embeddings_connector", "audio_embeddings_connector"):
        # H74: learnable_registers (~1 MB) stayed lazy until block 0 ran,
        # behind block 1's ~402 MB read-ahead on MLX's CPU stream.
        _materialize(c[side].learnable_registers)
        _stream_list(c[side].transformer_1d_blocks, f"{side} block")
    return fx


def _debug_peak(what: str) -> None:
    if not os.environ.get("LTX_LOWRAM_DEBUG"):
        return
    mx = _mx()
    print(f"[lowram-debug] {what}: MLX peak {mx.get_peak_memory() / 1e9:.2f} GB",
          file=sys.stderr, flush=True)
    mx.reset_peak_memory()


def streamed_prompt_encode(pe, prompt: str, max_length: int, log=None):
    """Encode ``prompt`` for PromptEncoder ``pe`` one layer at a time.

    Returns ``(video, audio)`` embeddings, or None when the pack is not one
    this streams (Gemma 3): the caller then keeps the 4.19.10 split encode.
    Leaves ``pe`` holding neither model."""
    import time as _time
    t0 = _time.monotonic()
    te = getattr(pe, "_text_encoder", None)
    if te is None or not getattr(te, "_phos_lazy", False) or getattr(te, "_phos_used", False):
        pe._text_encoder = None
        _cleanup()
        te = _lazy_gemma4_language_model(pe.gemma_model_id)
        if te is None:
            return None
    te._phos_used = True
    pe._feature_extractor = None
    _stream_tower_layers(te._model)
    hidden, mask = te.encode_all_layers(prompt, max_length=max_length)
    _materialize(hidden, mask)
    pe._text_encoder = None
    del te
    _cleanup()
    _debug_peak("text model")
    fx = _lazy_connector(pe.model_dir)
    video, audio = fx(hidden, attention_mask=mask)
    _materialize(video, audio)
    del fx, hidden, mask
    _cleanup()
    _debug_peak("connector")
    if log is not None:
        log(f"[text-encoder] prompt encoded layer by layer in "
            f"{_time.monotonic() - t0:.1f} s (low-memory encode)")
    return video, audio


def lazy_text_encoder_for_load(pe):
    """For ``PromptEncoder.load`` on the streamed path: the tokenizer is
    there for callers that read it (Prompt Relay), and no weight is read."""
    if getattr(pe, "_text_encoder", None) is not None:
        return True
    te = _lazy_gemma4_language_model(pe.gemma_model_id)
    if te is None:
        return False
    pe._text_encoder = te
    return True


# ---------------------------------------------------------------------------
# 1b. Time-chunked VAE decode (exact)
# ---------------------------------------------------------------------------
#
# The LTX video decoder is non-causal 3D convolutions, per-voxel PixelNorm and
# SiLU. Its single-pass peak is a handful of full-size activations held at the
# last, largest stage (0.67 GB each at 768x448 x 121): 7.2 GB for a 5 s clip,
# 13.4 GB for 10 s. Here every residual block, and every other stride-1 conv,
# computes its output a few frames at a time, each chunk from exactly the input
# frames it depends on (a one-frame halo per conv, the engine's own replicate
# padding at the true clip edges). Same primitives on the same values: the
# decoded frames are bit-identical (sha 531250a7... at 5 s, bfed2599... at 10 s),
# at 3.4 GB and 6.3 GB, for +1.8 s and +4 s. The causal VAE encoder is not
# touched (causal convs keep the engine's path).

DECODE_CHUNK_FRAMES = 8
_DECODE_PATCH = {"on": False}


def _time_window(x, s, e, p):
    """x[:, s-p : e+p] along time, replicate-padded only at the true edges."""
    mx = _mx()
    T = x.shape[1]
    lo, hi = max(s - p, 0), min(e + p, T)
    parts = []
    if s - p < 0:
        parts.append(mx.repeat(x[:, :1], p - s, axis=1))
    parts.append(x[:, lo:hi])
    if e + p > T:
        parts.append(mx.repeat(x[:, -1:], e + p - T, axis=1))
    return mx.concatenate(parts, axis=1) if len(parts) > 1 else parts[0]


def _spatial_pad(block, x):
    """Conv3dBlock's spatial padding, exactly as the engine applies it."""
    mx = _mx()
    sp_h, sp_w = block.spatial_padding
    if sp_h > 0 or sp_w > 0:
        if block.spatial_padding_mode == "reflect":
            if sp_h > 0:
                x = mx.concatenate([x[:, :, 1:1 + sp_h], x, x[:, :, -(1 + sp_h):-1]], axis=2)
            if sp_w > 0:
                x = mx.concatenate([x[:, :, :, 1:1 + sp_w], x, x[:, :, :, -(1 + sp_w):-1]], axis=3)
        else:
            x = mx.pad(x, [(0, 0), (0, 0), (sp_h, sp_h), (sp_w, sp_w), (0, 0)])
    return x


def install_chunked_decode(chunk_frames: int = DECODE_CHUNK_FRAMES) -> bool:
    """Patch the decoder's Conv3dBlock / ResBlock3d to run in time chunks.
    Idempotent; returns False on an engine whose decoder does not have the
    shape this was proven on (the engine path is left alone)."""
    if _DECODE_PATCH["on"]:
        return True
    try:
        import mlx.nn as nn
        from ltx_core_mlx.model.video_vae import convolution as C, resnet as R
        from ltx_core_mlx.model.video_vae.normalization import pixel_norm
    except Exception:
        return False
    mx = _mx()
    N = int(chunk_frames)
    orig_conv, orig_res = C.Conv3dBlock.__call__, R.ResBlock3d.__call__
    def plain(block):
        return (not block.causal and block.stride[0] == 1 and block.kernel_size[0] % 2 == 1)

    def conv(self, x):
        T = x.shape[1]
        if T <= N or not plain(self):
            return orig_conv(self, x)
        p = (self.kernel_size[0] - 1) // 2
        outs = []
        for s in range(0, T, N):
            y = self.conv(_spatial_pad(self, _time_window(x, s, min(T, s + N), p)))
            _materialize(y)
            decode_beat()
            outs.append(y)
        return mx.concatenate(outs, axis=1)

    def res(self, x):
        T = x.shape[1]
        c1, c2 = self.conv1, self.conv2
        if T <= N or not (plain(c1) and plain(c2) and c1.kernel_size[0] == 3 and c2.kernel_size[0] == 3):
            return orig_res(self, x)
        outs = []
        for s in range(0, T, N):
            e = min(T, s + N)
            lo, hi = max(s - 1, 0), min(e + 1, T)        # the conv1 outputs conv2 needs
            h1 = c1.conv(_spatial_pad(c1, nn.silu(pixel_norm(_time_window(x, lo, hi, 1)))))
            g = nn.silu(pixel_norm(h1))
            parts = ([g[:, :1]] if s == 0 else []) + [g] + ([g[:, -1:]] if e == T else [])
            g = mx.concatenate(parts, axis=1) if len(parts) > 1 else g
            y = c2.conv(_spatial_pad(c2, g)) + x[:, s:e]
            _materialize(y)
            decode_beat()
            outs.append(y)
        return mx.concatenate(outs, axis=1)

    C.Conv3dBlock.__call__ = conv
    R.ResBlock3d.__call__ = res
    _DECODE_PATCH["on"] = True
    return True


def chunked_decode_wanted() -> bool:
    return (os.environ.get("LTX_CHUNKED_DECODE") or "1").strip().lower() not in (
        "0", "false", "no", "off")


# ---------------------------------------------------------------------------
# 1c. Decode watch (5.2.19)
# ---------------------------------------------------------------------------
#
# WHAT HUNG. The engine starts ffmpeg with stderr=PIPE and never reads it.
# ffmpeg (7 and later) prints a progress line there twice a second from the
# moment its output is open, whether or not frames arrive: 240 bytes a second,
# measured with the 9.0.2 the Mac app ships. A macOS pipe holds 64 KB, so about
# four minutes after the FIRST frame ffmpeg blocks on its own messages, never
# finishes the file, and the helper waits for it for ever.
# It never showed while the whole clip was decoded before the first frame was
# written: the writing takes seconds. The exact streaming decode (5.2.13, the
# low_ram_chunked cells: 1024x576 10 s, 1280x704 5 s ... on 8-24 GB Macs)
# writes a chunk, decodes the next for minutes, writes it, ... with ffmpeg open.
#
# THE FIX is `_Ffmpeg`: ffmpeg's messages go to a temporary FILE, and -nostats
# drops the progress lines. No thread to starve, and no frame or codec setting
# changes, so the clip is byte for byte the same.
#
# THE WATCH is for whatever else can stop. "Moving" is a finished GPU piece, a
# frame handed to ffmpeg, or the output file growing. The limit counts time
# WITHOUT any of those, never total time. Time the process did not run (the
# Mac asleep, the process suspended) is not counted.

DECODE_STALL_SEC = 1200          # 20 min without one finished piece or frame
DECODE_COARSE_FACTOR = 6         # 2 h where a decode is ONE GPU piece (big Macs)
DECODE_NOTE_SEC = 60             # a line in the log at least this often
DECODE_TICK_SEC = 5
_WATCH: list = []                # the running decode's watch (one at a time)

STALL_ENCODER = ("Saving the clip stopped twice: the video writer made no "
                 "progress for {m} minutes each time. Check that the disk the "
                 "clips are saved on is connected and has free space, then "
                 "press Retry.")
STALL_GPU = ("The clip was drawn, but turning it into video stopped: no progress "
             "for {m} minutes. Phosphene stopped it instead of waiting. Press "
             "Retry with the same settings.")


def decode_stall_sec() -> float:
    """The no-progress limit in seconds; 0 switches stopping off (the log
    lines stay). LTX_DECODE_STALL_SEC overrides it, never below a minute."""
    raw = (os.environ.get("LTX_DECODE_STALL_SEC") or "").strip()
    try:
        value = float(raw) if raw else float(DECODE_STALL_SEC)
    except ValueError:
        return float(DECODE_STALL_SEC)
    return 0.0 if value <= 0 else max(60.0, value)


def decode_beat() -> None:
    """One piece of the decode finished. Free when no decode is watched."""
    if _WATCH:
        _WATCH[-1].beat()


class DecodeWatch:
    """Where a decode is, and what to do when it stops moving."""

    def __init__(self, log, give_up, output_path="", limit=None, tick=DECODE_TICK_SEC,
                 clock=time.monotonic):
        self.log, self.give_up, self.output_path = log, give_up, str(output_path)
        self.limit = decode_stall_sec() if limit is None else float(limit)
        self.tick, self.clock = float(tick), clock
        self.phase, self.fine, self.ffmpeg = "sound", True, None
        self.frames = self.total = self.beats = 0
        self.ffmpeg_stopped = False
        self.ffmpeg_code = None          # how ffmpeg ended, once it has
        self._size = -1
        self._idle = self._since_note = 0.0
        self._seen = 0
        self._over = threading.Event()

    def beat(self) -> None:
        self.beats += 1

    def enter(self, phase: str) -> None:
        self.phase = phase
        self.beats += 1

    def where(self) -> str:
        if self.phase == "sound":
            return "decoding the sound"
        if self.phase == "finish":
            return f"finishing the file, all {self.frames} frames written"
        what = "writing frames" if self.phase == "write" else "decoding the pictures"
        return f"{what}, {self.frames} of {self.total} frames written"

    def check(self, dt: float) -> None:
        """One tick of `dt` seconds that this process really ran."""
        if self._over.is_set():
            return
        try:
            size = os.path.getsize(self.output_path)
        except OSError:
            size = -1
        moved = self.beats != self._seen or size != self._size
        self._seen, self._size = self.beats, size
        self._idle = 0.0 if moved else self._idle + dt
        self._since_note += dt
        if self._since_note >= DECODE_NOTE_SEC:
            self._since_note = 0.0
            self.log(f"vae-decode: {self.where()}, last step {self._idle:.0f} s ago")
        if not self.limit:
            return
        encoder = self.phase in ("write", "finish")
        limit = self.limit * (1 if encoder or self.fine else DECODE_COARSE_FACTOR)
        if self._idle < limit:
            return
        minutes = max(1, round(limit / 60))
        proc = self.ffmpeg
        if encoder and proc is not None and not self.ffmpeg_stopped:
            # The helper is waiting for ffmpeg, not for the GPU: ending ffmpeg
            # hands control back to the decode call, which starts over.
            self.ffmpeg_stopped, self._idle = True, 0.0
            self.log(f"vae-decode: no progress for {minutes} min while "
                     f"{self.where()}; closing the video writer")
            proc.kill()
            return
        self.log(f"vae-decode: no progress for {minutes} min while {self.where()}; "
                 f"stopping this render")
        self._over.set()
        self.give_up((STALL_ENCODER if encoder else STALL_GPU).format(m=minutes))

    def _run(self) -> None:
        last = self.clock()
        while not self._over.wait(self.tick):
            now = self.clock()
            dt, last = min(max(0.0, now - last), 2 * self.tick), now
            try:
                self.check(dt)
            except Exception:                              # noqa: BLE001
                pass          # a watch must never be what breaks the render

    def __enter__(self):
        _WATCH.append(self)
        threading.Thread(target=self._run, daemon=True, name="phos-decode-watch").start()
        return self

    def __exit__(self, *_exc):
        self._over.set()
        if self in _WATCH:
            _WATCH.remove(self)


class _Stdin:
    """ffmpeg's input, telling the watch when a frame is on its way."""

    def __init__(self, pipe, watch):
        self._pipe, self._watch = pipe, watch

    @property
    def closed(self):
        return self._pipe.closed

    def write(self, data):
        self._watch.enter("write")
        n = self._pipe.write(data)
        self._watch.frames += 1
        self._watch.enter("picture")
        return n

    def close(self):
        self._watch.enter("finish")
        try:
            self._pipe.close()
        except BrokenPipeError:
            if not self._watch.ffmpeg_stopped:
                raise


class _Ffmpeg:
    """`subprocess` as the engine's decode_and_stream sees it: the same ffmpeg
    command, its messages in a file instead of a pipe nobody reads."""

    def __init__(self, real, watch):
        self._real, self._watch = real, watch

    def __getattr__(self, name):
        return getattr(self._real, name)

    def Popen(self, cmd, **kw):                            # noqa: N802
        if kw.get("stderr") != self._real.PIPE:
            return self._real.Popen(cmd, **kw)
        messages = tempfile.TemporaryFile()
        kw["stderr"] = messages
        proc = self._real.Popen([cmd[0], "-nostats", *cmd[1:]], **kw)
        watch, real_wait = self._watch, proc.wait
        watch.ffmpeg = proc
        proc.stdin = _Stdin(proc.stdin, watch)

        def wait(*a, **k):
            code = watch.ffmpeg_code = real_wait(*a, **k)
            if code and not watch.ffmpeg_stopped and not messages.closed:
                messages.seek(0, os.SEEK_END)
                messages.seek(max(0, messages.tell() - 600))
                tail = " ".join(messages.read().decode("utf-8", "replace").split())
                watch.log(f"vae-decode: ffmpeg ended with code {code}: {tail}")
            messages.close()
            return code
        proc.wait = wait
        return proc


class _BeatMx:
    """`mx` as the engine's decoder sees it: the same module, and each finished
    ``mx.eval`` is a sign of life."""

    def __init__(self, real, watch):
        self._real, self._watch = real, watch

    def __getattr__(self, name):
        return getattr(self._real, name)

    def eval(self, *arrays):
        getattr(self._real, "eval")(*arrays)
        self._watch.beat()


@contextmanager
def _watched(log, give_up, output_path):
    """The running watch, or a new one for a lane that decodes on its own."""
    if _WATCH:
        yield _WATCH[-1]
        return
    with DecodeWatch(log, give_up, output_path) as watch:
        yield watch


def install_decode_watch(log, give_up) -> bool:
    """Watch every conv-VAE decode of this helper. `log(line)` writes one log
    line; `give_up(message)` ends the helper with that message when the GPU
    itself stopped answering (a stuck GPU call cannot be cancelled from inside
    the process). Idempotent."""
    import ltx_core_mlx.model.video_vae.video_vae as vv
    import ltx_pipelines_mlx.utils._orchestration as orch
    if getattr(vv.VideoDecoder.decode_and_stream, "_phosphene_watch", False):
        return True
    orig_stream, orig_save = vv.VideoDecoder.decode_and_stream, orch.decode_and_save_video

    def decode_and_stream(self, latent, output_path, **kw):
        with _watched(log, give_up, output_path) as watch:
            exact = (os.environ.get("LTX_VAE_EXACT_STREAM") or "").strip().lower() in (
                "1", "true", "yes", "on")
            watch.output_path = str(output_path)
            watch.fine = bool(exact or _DECODE_PATCH["on"])
            watch.total = int(latent.shape[2]) * 8 - 7
            saved = vv.subprocess, vv.mx
            vv.subprocess, vv.mx = _Ffmpeg(saved[0], watch), _BeatMx(saved[1], watch)
            try:
                for last_try in (False, True):
                    watch.frames, watch.ffmpeg_stopped, watch.ffmpeg_code = 0, False, None
                    watch.enter("picture")
                    try:
                        orig_stream(self, latent, output_path, **kw)
                    except BrokenPipeError:                # the writer quit early
                        if not last_try:
                            raise
                        watch.ffmpeg_code = watch.ffmpeg_code or 1
                    # The engine ignores how ffmpeg ended. After a stall that is not good
                    # enough: a second writer that failed leaves a cut-off file.
                    if not watch.ffmpeg_stopped and (not last_try or watch.ffmpeg_code == 0):
                        return
                    if last_try:
                        raise RuntimeError(STALL_ENCODER.format(
                            m=max(1, round(watch.limit / 60))))
                    log("vae-decode: decoding the same clip again with a new video writer")
            finally:
                vv.subprocess, vv.mx = saved

    def decode_and_save_video(video_decoder, audio_decoder, video_latent, audio_latent,
                              output_path, **kw):
        with _watched(log, give_up, output_path) as watch:
            # The sound is one GPU piece; the short limit only where the
            # decode is known to be cut small (the streamed path).
            watch.fine = bool(_DECODE_PATCH["on"])
            return orig_save(video_decoder, audio_decoder, video_latent, audio_latent,
                             output_path, **kw)

    decode_and_stream._phosphene_watch = True
    vv.VideoDecoder.decode_and_stream = decode_and_stream
    orch.decode_and_save_video = decode_and_save_video
    return True


# ---------------------------------------------------------------------------
# 2. Prompt-embedding cache
# ---------------------------------------------------------------------------


def _file_facts(path) -> tuple:
    try:
        st = os.stat(path)
        return (str(path), int(st.st_size), int(st.st_mtime_ns))
    except OSError:
        return (str(path), -1, -1)


def _is_macos_metadata_file(path: Path) -> bool:
    """True only for positively identified AppleDouble (._*) or .DS_Store small regular files."""
    p = Path(path)
    name = p.name
    is_ad = name.startswith("._") and len(name) > 2
    is_ds = name == ".DS_Store"
    if not (is_ad or is_ds):
        return False
    try:
        st = os.lstat(p)
    except OSError:
        return False
    if not stat.S_ISREG(st.st_mode):
        return False
    min_size = 4 if is_ad else 8
    if st.st_size < min_size or st.st_size > 1024 * 1024:
        return False
    try:
        fd = os.open(p, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    except OSError:
        return False
    try:
        head = os.read(fd, 8)
    except OSError:
        return False
    finally:
        os.close(fd)
    if is_ad:
        return len(head) >= 4 and head[:4] == b"\x00\x05\x16\x07"
    return head == b"\x00\x00\x00\x01Bud1"


def embedding_key(prompt: str, gemma_path, model_dir, max_length: int) -> tuple:
    """Everything the embeddings depend on. The text encoder is keyed by its
    weight files, the connector by its file, so a re-downloaded or switched
    model can never be served an old prompt's embeddings."""
    gemma = Path(str(gemma_path))
    shards = tuple(
        _file_facts(p) for p in sorted(gemma.glob("*.safetensors"))
        if not _is_macos_metadata_file(p)
    ) if gemma.is_dir() else (_file_facts(gemma),)
    return (str(prompt), str(gemma_path), shards,
            _file_facts(Path(str(model_dir)) / "connector.safetensors"), int(max_length))


class EmbeddingCache:
    """A small LRU of materialized (video, audio) prompt embeddings.

    ~12 MB per entry for LTX-2.5 at max length 1024; eight entries is under
    100 MB, against ~13 GB of disk reads and the riskiest phase on a 16 GB
    Mac skipped per hit. ``LTX_EMBED_CACHE=0`` turns it off."""

    def __init__(self, max_items: int = 8):
        self.max_items = max_items
        self._d: collections.OrderedDict = collections.OrderedDict()
        self._lock = threading.Lock()
        self.hits = 0
        self.misses = 0

    @staticmethod
    def enabled() -> bool:
        return (os.environ.get("LTX_EMBED_CACHE") or "1").strip().lower() not in (
            "0", "false", "no", "off")

    def get(self, key):
        if not self.enabled():
            return None
        with self._lock:
            hit = self._d.get(key)
            if hit is None:
                self.misses += 1
                return None
            self._d.move_to_end(key)
            self.hits += 1
            return hit

    def put(self, key, video, audio) -> None:
        if not self.enabled():
            return
        _materialize(video, audio)
        with self._lock:
            self._d[key] = (video, audio)
            self._d.move_to_end(key)
            while len(self._d) > self.max_items:
                self._d.popitem(last=False)

    def clear(self) -> None:
        with self._lock:
            self._d.clear()

    def __len__(self) -> int:
        return len(self._d)


EMBEDDINGS = EmbeddingCache()


# ---------------------------------------------------------------------------
# 3. Runtime (unfused) LoRAs on the block-streamed transformer
# ---------------------------------------------------------------------------


class _ExtraWeights:
    """Hands ``BlockStreamer.bind`` a block whose ``load_weights`` also loads
    this block's LoRA A/B. The streamer's own bind (eviction, re-mmap, its
    key map) runs unchanged; only the weight list grows."""

    __slots__ = ("_block", "_extra")

    def __init__(self, block, extra):
        self._block = block
        self._extra = extra

    def load_weights(self, weights, strict=True):
        return self._block.load_weights(list(weights) + self._extra, strict=strict)

    def __getattr__(self, name):
        return getattr(self._block, name)


class _LoraBinder:
    __slots__ = ("_inner", "_owner")

    def __init__(self, inner, owner):
        self._inner = inner
        self._owner = owner

    def bind(self, block, idx, evict_previous=None, lora_sources=None):
        extra = self._owner._block_weights(idx)
        target = _ExtraWeights(block, extra) if extra else block
        return self._inner.bind(target, idx, evict_previous=evict_previous,
                                lora_sources=lora_sources)

    def __getattr__(self, name):
        return getattr(self._inner, name)


class OnDemandLoraState:
    """A renamed LoRA state dict whose arrays are built when a block binds.

    ``meta`` maps every key (already through ``LTXV_LORA_COMFY_RENAMING_MAP``)
    to ``(shape, dtype)``; ``load(keys)`` returns ``{key: mx.array}`` for those
    keys, freshly built. :class:`StreamedLoras` given one of these keeps no
    A/B in memory: each bind asks for that block's arrays and the shared
    block drops them at the next bind, exactly like the base weights the
    block streamer evicts. Why (lab ltx-pro, 13 Dec 2026): a 1.23 GB
    rank-64 add-on held whole for every block added ~1.2 GiB of Metal
    memory for the entire render on a 16 GB Mac, including the refine pass
    where it is switched off. Same bytes, same dtype narrowing, same order,
    so the output is unchanged.
    """

    __slots__ = ("meta", "_load")

    def __init__(self, meta, load):
        self.meta = {str(k): (tuple(int(d) for d in shape), dtype) for k, (shape, dtype) in dict(meta).items()}
        self._load = load

    def load(self, keys) -> dict:
        keys = list(keys)
        got = self._load(keys)
        missing = [k for k in keys if k not in got]
        if missing:
            raise KeyError(f"on-demand LoRA state did not return {missing[:3]}")
        return got


class _Ref:
    """One on-demand tensor: its key, shape, the dtype it is narrowed to and
    the rank it is zero-padded to (``rank`` axis 0 for A, 1 for B)."""

    __slots__ = ("key", "shape", "dtype", "target", "pad_to", "axis")

    def __init__(self, key, shape, dtype):
        self.key, self.shape, self.dtype = key, tuple(shape), dtype
        self.target, self.pad_to, self.axis = dtype, None, 0


def _narrowed(dtype, base, rl):
    """``runtime_loras._match_dtype``'s rule on a dtype: narrow, never widen."""
    want = rl._compute_dtype(base)
    return want if dtype.size > want.size else dtype


class StreamedLoras:
    """Unfused runtime LoRAs carried through a ``StreamingLTXModel``.

    ``specs`` are ``(state_dict, strength)`` pairs whose keys have been
    through ``LTXV_LORA_COMFY_RENAMING_MAP`` (the engine's
    ``LoraStateDictWithStrength``). Per module path the A/B are combined the
    way ``runtime_loras.attach_loras`` combines them for a resident model -
    one LoRA keeps its strength as the adapter scale, several are stacked on
    the rank axis with the strengths folded into B - so the arithmetic is the
    resident path's. Blocks a LoRA does not cover bind zero A/B of the same
    rank (an exact zero delta), so the compiled shared block never retraces.

    ``set_enabled(False)`` puts the plain linears back; ``set_enabled(True)``
    wraps them again. Non-block LoRA keys are attached
    to the resident remainder of the model with the engine's own
    ``attach_loras``.
    """

    def __init__(self, model, specs, *, block_prefix: str = "transformer_blocks."):
        from ltx_core_mlx.loader import runtime_loras as rl

        mx = _mx()
        self._rl = rl
        self.model = model
        self.applied: list[str] = []          # full module names, as attach_loras reports them
        self.skipped: list[tuple[str, str]] = []
        self.enabled = False
        self._shared = object.__getattribute__(model, "_shared_block")
        streamer = object.__getattribute__(model, "_streamer")
        if isinstance(streamer, _LoraBinder):
            raise RuntimeError("a streamed LoRA set is already attached to this model")
        self._streamer = streamer
        n_blocks = int(streamer.block_count)
        # Bind a real block first. A freshly loaded streamed model's shared
        # block still holds the constructor's float32 placeholders, and the
        # engine narrows a LoRA to the layer's compute dtype (its scales'
        # dtype) - read off a placeholder that is float32, so an fp32
        # character LoRA stayed fp32 here while the resident path ran it in
        # bf16 (measured: PSNR 54.7 dB apart instead of identical). The next
        # forward rebinds whatever block it needs, so this costs one bind.
        streamer.bind(self._shared, 0)

        merged: dict[tuple[int, str], list] = {}
        rest = []
        specs = list(specs)
        self._on_demand = None
        for state, _strength in specs:
            sd = state.sd if hasattr(state, "sd") else state
            if isinstance(sd, OnDemandLoraState):
                if len(specs) != 1:
                    raise ValueError("an on-demand LoRA state must be the only LoRA in the set")
                self._on_demand = sd
        for state, strength in specs:
            sd = state.sd if hasattr(state, "sd") else state
            non_block = {}
            if self._on_demand is not None:
                pairs = {}
                for key, (shape, dtype) in sd.meta.items():
                    if key.endswith(rl.LORA_A_SUFFIX):
                        name = key[: -len(rl.LORA_A_SUFFIX)]
                        b_key = name + rl.LORA_B_SUFFIX
                        if b_key in sd.meta:
                            pairs[name] = (_Ref(key, shape, dtype), _Ref(b_key, *sd.meta[b_key]))
                nb = [n for n in pairs if not n.startswith(block_prefix)]
                if nb:
                    got = sd.load([k for n in nb for k in (n + rl.LORA_A_SUFFIX, n + rl.LORA_B_SUFFIX)])
                    for n in nb:
                        pairs[n] = (got[n + rl.LORA_A_SUFFIX], got[n + rl.LORA_B_SUFFIX])
            else:
                pairs = rl._split_lora_pairs(sd)
            for name, (a, b) in pairs.items():
                if name.startswith(block_prefix):
                    idx_s, _, rel = name[len(block_prefix):].partition(".")
                    try:
                        idx = int(idx_s)
                    except ValueError:
                        self.skipped.append((name, "block index is not a number"))
                        continue
                    if not 0 <= idx < n_blocks:
                        self.skipped.append((name, f"block {idx} is not in the model"))
                        continue
                    merged.setdefault((idx, rel), []).append((a, b, float(strength)))
                else:
                    non_block[name + rl.LORA_A_SUFFIX] = a
                    non_block[name + rl.LORA_B_SUFFIX] = b
            if non_block:
                rest.append((non_block, float(strength)))

        rels = sorted({rel for _i, rel in merged})
        self._eager = False
        self._scales: dict[int, dict[str, float]] = {}
        self._bases: dict[str, object] = {}
        self._adapters: dict[str, object] = {}
        self._where: dict[str, tuple] = {}
        self._per_block: dict[int, list] = {}
        for rel in rels:
            resolved = rl._resolve_module(self._shared, rel)
            if resolved is None:
                for (i, r) in merged:
                    if r == rel:
                        self.skipped.append((f"{block_prefix}{i}.{rel}", "no matching module in the model tree"))
                continue
            container, key, base = resolved
            import mlx.nn as nn
            if not isinstance(base, (nn.Linear, nn.QuantizedLinear)):
                for (i, r) in merged:
                    if r == rel:
                        self.skipped.append((f"{block_prefix}{i}.{rel}",
                                             f"target is {type(base).__name__}, not a linear layer"))
                continue
            in_f = rl._logical_in_features(base)
            out_f = int(base["weight"].shape[0])
            dtype = rl._compute_dtype(base)

            combined: dict[int, tuple] = {}
            for i in range(n_blocks):
                deltas = merged.get((i, rel))
                if not deltas:
                    continue
                if any(int(a.shape[-1]) != in_f or int(b.shape[0]) != out_f for a, b, _ in deltas):
                    self.skipped.append((f"{block_prefix}{i}.{rel}", "shape mismatch"))
                    continue
                if len(deltas) == 1:
                    a, b, s = deltas[0]
                    if isinstance(a, _Ref):
                        a.target, b.target = _narrowed(a.dtype, base, rl), _narrowed(b.dtype, base, rl)
                        combined[i] = (a, b, s)
                        continue
                else:
                    dt = deltas[0][0].dtype
                    a = mx.concatenate([d[0].astype(dt) for d in deltas], axis=0)
                    b = mx.concatenate([d[1].astype(dt) * d[2] for d in deltas], axis=1)
                    s = 1.0
                a, b = rl._match_dtype(a, b, base)
                combined[i] = (a, b, s)
            if not combined:
                continue
            scales = {s for _a, _b, s in combined.values()}
            ranks = {int(a.shape[0]) for a, _b, _s in combined.values()}
            if len(scales) > 1 or len(ranks) > 1:
                # Blocks disagree (rare: two LoRAs covering different blocks
                # stack on some and not others). A compiled block bakes the
                # adapter scale in at trace time, so this set runs the shared
                # block uncompiled and sets each block's own scale as it binds
                # - the resident path's arithmetic, block by block.
                self._eager = True
            scale = next(iter(scales))
            rank = max(ranks)
            a0, b0 = next(iter(combined.values()))[:2]
            a_dt = a0.target if isinstance(a0, _Ref) else a0.dtype
            b_dt = b0.target if isinstance(b0, _Ref) else b0.dtype
            zero_a = mx.zeros((rank, in_f), dtype=a_dt)
            zero_b = mx.zeros((out_f, rank), dtype=b_dt)
            first_ab = None
            for i in range(n_blocks):
                self._scales.setdefault(i, {})[rel] = combined[i][2] if i in combined else 0.0
                if i in combined:
                    a, b, _s = combined[i]
                    r = int(a.shape[0])
                    if isinstance(a, _Ref):
                        if r < rank:
                            a.pad_to, a.axis = rank, 0
                            b.pad_to, b.axis = rank, 1
                        self.applied.append(f"{block_prefix}{i}.{rel}")
                        if first_ab is None:
                            # The adapter is built over zeros of the bind shape;
                            # every bind replaces them with the block's own A/B.
                            first_ab = (zero_a, zero_b)
                    elif r < rank:
                        a = mx.concatenate([a, mx.zeros((rank - r, in_f), dtype=a.dtype)], axis=0)
                        b = mx.concatenate([b, mx.zeros((out_f, rank - r), dtype=b.dtype)], axis=1)
                    if not isinstance(a, _Ref):
                        self.applied.append(f"{block_prefix}{i}.{rel}")
                        if first_ab is None:
                            first_ab = (a, b)
                else:
                    a, b = zero_a, zero_b
                self._per_block.setdefault(i, []).extend(
                    [(f"{rel}.lora_a", a), (f"{rel}.lora_b", b)])
            self._bases[rel] = base
            self._where[rel] = (container, key)
            # The adapter takes the PADDED A/B of the first covered block: the
            # shape every block binds. Built from the unpadded pair it had the
            # first block's own rank, and a set whose first block carries fewer
            # ranks than a later one (a second LoRA starting on a later block,
            # a file whose rank grows by block) died at its first bind with
            # "Expected shape (19, 4096) but received shape (27, 4096) for
            # parameter attn1.to_gate_logits.lora_a" (fleet, 5.0.21, 16 GB).
            self._adapters[rel] = rl._wrap(base, first_ab[0], first_ab[1], scale)

        self.rest_report = None
        if rest:
            from ltx_core_mlx.loader.primitives import LoraStateDictWithStrength, StateDict
            pairs = [LoraStateDictWithStrength(StateDict(sd=sd, size=0, dtype=set()), s)
                     for sd, s in rest]
            self.rest_report = rl.attach_loras(model.inner, pairs, verbose=False)
            self.applied.extend(m.name for m in self.rest_report.applied)
            self.skipped.extend((m.name, m.reason) for m in self.rest_report.skipped)

        object.__setattr__(model, "_streamer", _LoraBinder(streamer, self))
        self.set_enabled(True)

    @property
    def wrapped_modules(self) -> int:
        return len(self._adapters)

    def _block_weights(self, idx: int) -> list:
        if not self.enabled:
            return []
        if self._eager:
            for rel, s in self._scales.get(idx, {}).items():
                adapter = self._adapters.get(rel)
                if adapter is not None:
                    adapter.lora_scale = float(s)
        items = self._per_block.get(idx, [])
        if self._on_demand is None:
            return items
        # On demand: build this block's A/B now. Nothing keeps them but the
        # shared block, which lets go at the next bind.
        refs = [v for _n, v in items if isinstance(v, _Ref)]
        if not refs:
            return items
        mx = _mx()
        got = self._on_demand.load([r.key for r in refs])
        out = []
        for name, v in items:
            if isinstance(v, _Ref):
                arr = got[v.key]
                if tuple(arr.shape) != v.shape:
                    raise ValueError(f"on-demand LoRA {v.key}: shape {tuple(arr.shape)}, expected {v.shape}")
                if arr.dtype != v.target:
                    arr = arr.astype(v.target)
                if v.pad_to is not None:
                    r = int(arr.shape[v.axis])
                    if v.axis == 0:
                        arr = mx.concatenate([arr, mx.zeros((v.pad_to - r, arr.shape[1]), dtype=arr.dtype)], axis=0)
                    else:
                        arr = mx.concatenate([arr, mx.zeros((arr.shape[0], v.pad_to - r), dtype=arr.dtype)], axis=1)
                v = arr
            out.append((name, v))
        return out

    def set_enabled(self, on: bool) -> None:
        on = bool(on) and bool(self._adapters)
        if on == self.enabled:
            return
        mx = _mx()
        for rel, (container, key) in self._where.items():
            module = self._adapters[rel] if on else self._bases[rel]
            if isinstance(container, list):
                container[key] = module
            else:
                setattr(container, key, module)
        self.enabled = on
        # The compiled block traced the module tree it was given: recompile
        # for the new one (inputs=shared keeps per-bind weights as inputs).
        # A set whose blocks disagree runs the block uncompiled (see above).
        eager = on and (self._eager or bool(os.environ.get("LTX_LOWRAM_EAGER")))
        block = self._shared if eager else mx.compile(self._shared, inputs=self._shared)
        object.__setattr__(self.model, "_compiled_block", block)

    def detach(self) -> None:
        """Back to the plain streamed model (the binder comes off too)."""
        self.set_enabled(False)
        object.__setattr__(self.model, "_streamer", self._streamer)
        # Every LoRA array goes with it: the per-block A/B and the adapters'
        # own references (block 0's), so the decode that follows a two-stage
        # render never carries the add-on's memory.
        self._per_block = {}
        self._adapters = {}
        self._bases = {}
        self._where = {}
        self._on_demand = None
        _free()


def _engine_declared_scale(rl, path) -> float:
    """The alpha/dim scale the ENGINE applies to ``path``, so the streamed
    path matches the resident one on whatever engine is installed.

    5.0.20 called ``rl.declared_lora_scale`` unconditionally. That function
    is not in the pinned engine (scripts/pinokio/ltx_checkout.sh); it existed only
    as an uncommitted edit in one development checkout. On every user Mac
    with 24 GB or less, every LTX render with a LoRA died at
    ``module 'ltx_core_mlx.loader.runtime_loras' has no attribute
    'declared_lora_scale'`` (fleet incident fw-20261113-0901). An engine
    without the function applies the strength as given, i.e. scale 1.0, and
    so must we. A metadata read must never stop a render either.
    """
    fn = getattr(rl, "declared_lora_scale", None)
    if fn is None:
        return 1.0
    try:
        declared = float(fn(path)[0])
    except Exception:  # noqa: BLE001 - the engine says it never raises; belt and braces
        return 1.0
    return declared if declared > 0 else 1.0


def load_lora_specs(lora_paths):
    """``[(path, strength)]`` -> engine ``LoraStateDictWithStrength`` list,
    with each file's declared alpha/dim applied exactly as
    ``runtime_loras.load_and_attach_loras`` applies it."""
    from ltx_core_mlx.loader import runtime_loras as rl
    from ltx_core_mlx.loader.primitives import LoraStateDictWithStrength
    from ltx_core_mlx.loader.sd_ops import LTXV_LORA_COMFY_RENAMING_MAP
    from ltx_core_mlx.loader.sft_loader import SafetensorsStateDictLoader

    loader = SafetensorsStateDictLoader()
    specs = []
    for path, strength in lora_paths:
        declared = _engine_declared_scale(rl, path)
        specs.append(LoraStateDictWithStrength(
            state_dict=loader.load(str(Path(path)), sd_ops=LTXV_LORA_COMFY_RENAMING_MAP),
            strength=float(strength) * declared))
    return specs


def is_streaming_model(model) -> bool:
    try:
        object.__getattribute__(model, "_shared_block")
        object.__getattribute__(model, "_streamer")
        return True
    except AttributeError:
        return False


if __name__ == "__main__":  # pragma: no cover
    print(__doc__, file=sys.stderr)
