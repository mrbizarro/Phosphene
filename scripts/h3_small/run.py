#!/usr/bin/env python3
"""Run the installed Hailuo H3 runner with the small pack's text encoder.

Usage (the Studio's small-pack lane, in the H3 pack's own interpreter):

    <h3 venv python> scripts/h3_small/run.py --engine <h3 checkout> --gemma-dir <dir>
        --adapter <file> --sink <file> --pictures text-only|full-encoder
        -- <script> <script arguments...>

<script> is the engine's own scripts/generate_staged.py (imported, its module-level
MiniMaxH3TextEncoder swapped for SmallPackTextEncoder, then main() runs) or a Studio
wrapper around it (scripts/h3_refs_run.py, scripts/h3_voice_run.py; run with runpy). The
encoder is also swapped at its source module, so a wrapper's own import of the runner binds
the same class. Nothing in the engine checkout changes: the Studio keeps the pinned engine.

The small pack replaces the 28.2 GB H3 text encoder (Qwen3-VL) with the LTX-2.5 text encoder
already on the Mac (Gemma 4 12B, 4-bit) plus a 459 MB adapter that maps its hidden states onto
H3's token grid (gemma_pk_text.py). Everything else is the runner as it is: admission and
--admission-only, low-memory streaming, chains, the speed adapters, metrics, exit codes 76/77.

Pictures (first frame, a chain's carried frame, References, Face to keep): the runner hands the
encoder its pictures. `text-only` reads only the words (the picture still reaches the model
through the video rows); `full-encoder` loads the real H3 text encoder for that window, which
needs ddalcu-q8/text_encoder.safetensors on disk (the Studio refuses the render up front when
it is not, with a one-click download).

Two more engine reads assume the 28.2 GB file exists and are adjusted for this process only:
  * memory_plan.checkpoint_sizes reads its header to price the text pass. On a window the
    adapter encodes, the text pass is priced as the whole Gemma pack plus the adapter, held
    at once (it is not streamed), so the plan stays conservative: Gemma's measured peak is
    6.9 GB on the 4-bit copy, the priced weights alone are ~6.7 GiB plus the runner's own
    working margin.
  * the draft text cache keys on that file's identity; the key names the adapter and the
    Gemma pack instead, so a Qwen embedding is never served to a small-pack window (or back).
"""
from __future__ import annotations

import argparse
import importlib.util
import os
import runpy
import stat
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
PICTURE_POLICIES = ("text-only", "full-encoder")
ENCODER_FILE = "text_encoder.safetensors"


def parse(argv: list[str]) -> tuple[argparse.Namespace, list[str]]:
    if "--" not in argv:
        raise SystemExit("usage: run.py --engine DIR --gemma-dir DIR --adapter FILE --sink FILE "
                         "--pictures text-only|full-encoder -- <script> <args...>")
    cut = argv.index("--")
    ap = argparse.ArgumentParser(prog="h3_small/run.py")
    ap.add_argument("--engine", required=True, type=Path)
    ap.add_argument("--gemma-dir", type=Path, default=None)
    ap.add_argument("--adapter", type=Path, default=None)
    # Compact pack: the 4-bit H3 text encoder's folder (text_encoder.safetensors). Replaces
    # --gemma-dir/--adapter: the real encoder reads every window, pictures included.
    ap.add_argument("--encoder-dir", type=Path, default=None)
    ap.add_argument("--sink", type=Path, default=None)
    ap.add_argument("--pictures", choices=PICTURE_POLICIES, default="full-encoder")
    # A Studio overlay folder of engine modules (Remake's scripts/h3_remake_overlay): installed
    # before the swaps, so the encoder swap and the plan patches land on the overlay's modules,
    # the ones the overlaid runner really imports.
    ap.add_argument("--overlay", type=Path, default=None)
    opts = ap.parse_args(argv[:cut])
    rest = argv[cut + 1:]
    if not rest:
        raise SystemExit("run.py: nothing to run after --")
    if opts.encoder_dir is None and (opts.gemma_dir is None or opts.adapter is None):
        raise SystemExit("run.py: give --encoder-dir (Compact) or --gemma-dir and --adapter (Smallest)")
    return opts, rest


def _load_package():
    """This folder as a package (gemma_pk_text imports .gemma4_tower), WITHOUT putting the
    Studio's root or scripts/ on sys.path, where their modules could shadow the engine's."""
    name = "phosphene_h3_small"
    if name in sys.modules:
        return sys.modules[name]
    spec = importlib.util.spec_from_file_location(name, HERE / "__init__.py",
                                                  submodule_search_locations=[str(HERE)])
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


def _fingerprint(path) -> dict | None:
    try:
        p = Path(path).resolve()
        st = p.stat()
        return {"path": str(p), "size": st.st_size, "mtime_ns": st.st_mtime_ns}
    except (OSError, TypeError):
        return None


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


def gemma_resident_gib(gemma_dir: Path, adapter: Path) -> float:
    """Bytes the adapter path holds at once: every Gemma weight file plus the adapter."""
    total = 0
    for f in Path(gemma_dir).glob("*.safetensors"):
        if _is_macos_metadata_file(f):
            continue
        try:
            total += f.stat().st_size
        except OSError:
            pass
    try:
        total += Path(adapter).stat().st_size
    except OSError:
        pass
    return total / (1024 ** 3)


def make_encoder_class(real_cls, opts):
    """SmallPackTextEncoder: MiniMaxH3TextEncoder's constructor signature and `.encode()`."""
    pictures = opts.pictures

    class SmallPackTextEncoder:
        uses_gemma = True

        def __init__(self, model_dir, dtype=None, load_vision=False, verbose=False,
                     config_path=None, stream=False, **kw):
            self.stream_stats = None
            self._real = None
            self._gemma = None
            if load_vision and pictures == "full-encoder":
                if not (Path(model_dir) / ENCODER_FILE).is_file():
                    raise RuntimeError(
                        "This clip has a picture, and on the small pack a picture needs the full "
                        f"Hailuo H3 text encoder ({Path(model_dir) / ENCODER_FILE}), which is "
                        "not on this Mac. Download it once from the refusal card, or render "
                        "without the picture.")
                print("[h3-small] picture in this window: full H3 text encoder", flush=True)
                self.uses_gemma = False
                self._real = real_cls(model_dir, dtype=dtype, load_vision=load_vision,
                                      verbose=verbose, config_path=config_path, stream=stream, **kw)
                self.stream_stats = getattr(self._real, "stream_stats", None)
                return
            if load_vision:
                print("[h3-small] picture in this window: words read by the small pack, the "
                      "picture reaches the model through the video rows", flush=True)
            from phosphene_h3_small.gemma_pk_text import GemmaPKTextEncoder
            self._gemma = GemmaPKTextEncoder(opts.gemma_dir, opts.adapter,
                                             Path(model_dir) / "tokenizer.json",
                                             sink_path=opts.sink, verbose=bool(verbose))

        def encode(self, prompt, images=None, *a, **kw):
            if self._real is not None:
                out = self._real.encode(prompt, images, *a, **kw)
                self.stream_stats = getattr(self._real, "stream_stats", None)
                return out
            return self._gemma.encode(prompt, None)

        def encode_segments(self, segments):
            """Remake's text-only presentation: every segment tokenised on its own."""
            if self._real is not None:
                out = self._real.encode_segments(segments)
                self.stream_stats = getattr(self._real, "stream_stats", None)
                return out
            return self._gemma.encode_segments(segments)

    return SmallPackTextEncoder


def window_uses_gemma(args, opts) -> bool:
    """Whether the adapter (not the 28.2 GB encoder) reads this run's text, for pricing: with
    the full-encoder policy a run that carries any picture prices the real encoder."""
    if opts.pictures == "text-only":
        return True
    pictures = any(getattr(args, k, None) for k in ("first_frame", "last_frame", "keyframe",
                                                    "reference", "extend_from", "video_to_audio"))
    return not pictures and int(getattr(args, "chain_windows", 1) or 1) <= 1


def patch_memory_plan(memory_plan, opts) -> None:
    real = memory_plan.checkpoint_sizes
    gib = gemma_resident_gib(opts.gemma_dir, opts.adapter)
    state = {"gemma": True}

    def checkpoint_sizes(compact_root, dit_dir, loras=(), encoder_layers: int = 50):
        root = Path(compact_root)
        if not state["gemma"] and (root / ENCODER_FILE).is_file():
            return real(compact_root, dit_dir, loras, encoder_layers)
        if (root / ENCODER_FILE).is_file():
            sizes = real(compact_root, dit_dir, loras, encoder_layers)
        else:
            # Price everything but the text pass from the files that are here: the header
            # reader is only skipped for the encoder file, which this Mac does not hold.
            orig_header = memory_plan._header

            def header(path):
                if Path(path).name == ENCODER_FILE and Path(path).parent == root:
                    return {}
                return orig_header(path)
            memory_plan._header = header
            try:
                sizes = real(compact_root, dit_dir, loras, encoder_layers)
            finally:
                memory_plan._header = orig_header
        # Not streamed: the whole tower is resident in either plan, so the low-memory
        # "largest unit" equals the total.
        sizes.te_total = sizes.te_max_unit = sizes.te_max_layer = gib
        sizes.te_vision = sizes.te_max_vision_unit = 0.0
        return sizes

    real_plan = memory_plan.plan_for_request

    def plan_for_request(args, *a, **kw):
        state["gemma"] = window_uses_gemma(args, opts)
        return real_plan(args, *a, **kw)

    memory_plan.checkpoint_sizes = checkpoint_sizes
    memory_plan.plan_for_request = plan_for_request


def patch_draft_cache(draft_cache, opts) -> None:
    cls = draft_cache.DraftCache
    real = cls.text_request_key

    def text_request_key(*, prompt, seed, width, height, first_frame, compact_root, text_config):
        if first_frame is not None and opts.pictures == "full-encoder" \
                and (Path(compact_root) / ENCODER_FILE).is_file():
            return real(prompt=prompt, seed=seed, width=width, height=height,
                        first_frame=first_frame, compact_root=compact_root, text_config=text_config)
        return draft_cache._json_key("text_request", {
            "prompt": prompt, "seed": int(seed), "width": int(width), "height": int(height),
            "first_frame_sha256": draft_cache.image_digest(first_frame),
            "encoder": {"small_pack_adapter": _fingerprint(opts.adapter),
                        "gemma": sorted(filter(None, (
                            _fingerprint(f) for f in Path(opts.gemma_dir).glob("*.safetensors")
                            if not _is_macos_metadata_file(f)
                        )), key=lambda d: d["path"])},
            "text_config": _fingerprint(text_config),
        })

    cls.text_request_key = staticmethod(text_request_key)


#: Working memory of the adapter's text pass on top of its weights (hidden states, the
#: projection). MiniMax-H3-Image on a 64 GB M4 Max, 4 MP, 29 Nov 2026: the text step peaked
#: at 8.0-8.1 GB footprint against ~6.7 GiB of Gemma + adapter files.
# This launcher must not put Studio modules on the engine's import path.
GEMMA_WORK_GIB = runpy.run_path(str(HERE.parents[1] / "ram_limits.py"))["ram_limit"]("h3.gemma_work")


def patch_h3_image_plan(h3_image, opts) -> None:
    """MiniMax-H3-Image's own memory plan prices its text step as the 28 GB encoder held
    whole, or streamed one layer at a time (2 GiB). The adapter is neither: Gemma is held
    whole and never streams, so a picture whose words the adapter reads is priced at the
    Gemma pack plus its working memory, whatever streaming setting the plan tries. An edit
    under the full-encoder policy really loads the H3 encoder and keeps the engine's prices."""
    real = h3_image.estimate_peak_gib
    if getattr(real, "_phos_small", False):
        return
    gib = gemma_resident_gib(opts.gemma_dir, opts.adapter) + GEMMA_WORK_GIB

    def estimate_peak_gib(settings, megapixels, references=0):
        if references and opts.pictures == "full-encoder":
            return real(settings, megapixels, references)
        saved = (h3_image.TEXT_RESIDENT_GIB, h3_image.TEXT_STREAMED_GIB, h3_image.TEXT_VISION_EXTRA_GIB)
        h3_image.TEXT_RESIDENT_GIB = h3_image.TEXT_STREAMED_GIB = gib
        h3_image.TEXT_VISION_EXTRA_GIB = 0.0
        try:
            return real(settings, megapixels, references)
        finally:
            (h3_image.TEXT_RESIDENT_GIB, h3_image.TEXT_STREAMED_GIB,
             h3_image.TEXT_VISION_EXTRA_GIB) = saved

    estimate_peak_gib._phos_small = True
    h3_image.estimate_peak_gib = estimate_peak_gib


def make_compact_encoder_class(real_cls, encoder_dir: Path):
    """CompactTextEncoder: the real MiniMaxH3TextEncoder reading its weights from the Compact
    pack's folder (the 4-bit file) while the tokenizer and text config stay where the runner
    points (ddalcu-q8, upstream-meta). Pictures, chains and References read with it as well."""
    encoder_dir = Path(encoder_dir)

    class CompactTextEncoder(real_cls):
        uses_gemma = False
        compact_pack = True

        def _load_weights(self, model_dir, dtype, verbose):
            return super()._load_weights(encoder_dir, dtype, verbose)

        def _stream_weights(self, model_dir, verbose):
            return super()._stream_weights(encoder_dir, verbose)

    CompactTextEncoder.__name__ = "CompactTextEncoder"
    return CompactTextEncoder


def patch_memory_plan_compact(memory_plan, encoder_dir: Path) -> None:
    """The engine prices the text pass from <compact_root>/text_encoder.safetensors' header; on
    Compact that file is the 4-bit one in the pack's folder (the 28.2 GB file is usually not on
    the Mac at all). Every other header read is untouched."""
    orig = memory_plan._header
    if getattr(orig, "_phos_compact", False):
        return
    target = Path(encoder_dir) / ENCODER_FILE

    def header(path):
        if Path(path).name == ENCODER_FILE:
            return orig(target)
        return orig(path)

    header._phos_compact = True
    memory_plan._header = header


def patch_draft_cache_compact(draft_cache, encoder_dir: Path) -> None:
    """The draft text cache keys on the encoder file's identity: key on the 4-bit file, so an
    8-bit embedding is never served to a Compact window (or back)."""
    cls = draft_cache.DraftCache
    real = cls.text_request_key
    if getattr(real, "_phos_compact", False):
        return

    def text_request_key(*, prompt, seed, width, height, first_frame, compact_root, text_config):
        return real(prompt=prompt, seed=seed, width=width, height=height, first_frame=first_frame,
                    compact_root=Path(encoder_dir), text_config=text_config)

    text_request_key._phos_compact = True
    cls.text_request_key = staticmethod(text_request_key)


def install_compact(opts):
    """Compact: swap in the bit-aware loader (only when the file holds non-8-bit modules) and
    the encoder class that reads from the pack's folder."""
    phos = _load_package()
    import minimax_h3_mlx.text_encoder as te
    real_cls = te.MiniMaxH3TextEncoder
    if getattr(real_cls, "compact_pack", False):                  # installed twice
        return real_cls, real_cls.__mro__[1]
    lowbit = sys.modules.get("phosphene_h3_small.lowbit")
    if lowbit is None:
        import importlib
        lowbit = importlib.import_module("phosphene_h3_small.lowbit")
    if lowbit.needs_lowbit(Path(opts.encoder_dir) / ENCODER_FILE):
        lowbit.install(te)
    cls = make_compact_encoder_class(real_cls, opts.encoder_dir)
    te.MiniMaxH3TextEncoder = cls
    import minimax_h3_mlx.memory_plan as memory_plan
    patch_memory_plan_compact(memory_plan, opts.encoder_dir)
    import minimax_h3_mlx.draft_cache as draft_cache
    patch_draft_cache_compact(draft_cache, opts.encoder_dir)
    return cls, real_cls


class _Overlay:
    """meta-path finder: minimax_h3_mlx.<name> from the overlay folder when it holds <name>.py
    (the same rule as scripts/h3_remake_run.py's own finder)."""

    def __init__(self, directory):
        self.directory = Path(directory).resolve()

    def find_spec(self, fullname, path=None, target=None):
        if fullname.startswith("minimax_h3_mlx."):
            f = self.directory / (fullname.rsplit(".", 1)[1] + ".py")
            if f.is_file():
                return importlib.util.spec_from_file_location(fullname, f)
        return None


def install_overlay(directory) -> None:
    if any(isinstance(f, _Overlay) for f in sys.meta_path):
        return
    sys.meta_path.insert(0, _Overlay(directory))
    # The overlay's memory plan reads the Studio's RAM table (ram_limits.py at the Studio root, as
    # scripts/h3_remake_run.py arranges). Appended, never first: the engine's modules win.
    root = str(Path(directory).resolve().parents[1])
    if root not in sys.path:
        sys.path.append(root)


def install(opts):
    """Apply every swap; returns (encoder class, real class). Separate from main() for tests."""
    engine = str(opts.engine.resolve())
    # Python put this script's folder first; its modules load through _load_package() only.
    sys.path[:] = [x for x in sys.path if Path(x or os.curdir).resolve() != HERE]
    if engine not in sys.path:
        sys.path.insert(0, engine)
    if getattr(opts, "overlay", None) is not None:
        install_overlay(opts.overlay)
    if getattr(opts, "encoder_dir", None) is not None:
        return install_compact(opts)
    _load_package()
    import minimax_h3_mlx.text_encoder as te
    real_cls = te.MiniMaxH3TextEncoder
    if getattr(real_cls, "uses_gemma", None) is not None:      # installed twice
        return real_cls, getattr(real_cls, "_phos_real", real_cls)
    small = make_encoder_class(real_cls, opts)
    small._phos_real = real_cls
    te.MiniMaxH3TextEncoder = small
    import minimax_h3_mlx.memory_plan as memory_plan
    patch_memory_plan(memory_plan, opts)
    import minimax_h3_mlx.draft_cache as draft_cache
    patch_draft_cache(draft_cache, opts)
    try:
        # MiniMax-H3-Image (pictures): the same encoder swap covers it, because its runner,
        # the Studio's scripts/h3_image_batch.py and anything built on that batch runner all
        # import the encoder from minimax_h3_mlx.text_encoder. Only its memory plan needs this.
        import minimax_h3_mlx.h3_image as h3_image
    except ImportError:
        h3_image = None
    if h3_image is not None and hasattr(h3_image, "estimate_peak_gib"):
        patch_h3_image_plan(h3_image, opts)
    return small, real_cls


def run_script(script: str, args: list[str], small) -> int:
    if script == "--boot-module":
        import importlib as _imp
        import re as _re
        if len(args) < 2 or not _re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", args[1]):
            raise SystemExit("run.py: --boot-module requires <dir> <module>")
        boot_dir, mod_name = args[0], args[1]
        if boot_dir not in sys.path:
            sys.path.insert(0, boot_dir)
        try:
            mod = _imp.import_module(mod_name)
        except Exception as exc:
            print(f"PRO_ULTRA_REFUSED: {exc}", file=sys.stderr, flush=True)
            return 78
        main_fn = getattr(mod, "main", None)
        if not callable(main_fn):
            print("PRO_ULTRA_REFUSED: invalid Ultra worker module", file=sys.stderr, flush=True)
            return 78
        return int(main_fn(args[2:]) or 0)
    path = Path(script).resolve()
    if path.name == "generate_staged.py" and path.parent.name == "scripts":
        spec = importlib.util.spec_from_file_location("generate_staged", path)
        mod = importlib.util.module_from_spec(spec)
        sys.modules["generate_staged"] = mod
        sys.argv = [str(path)] + args
        spec.loader.exec_module(mod)
        mod.MiniMaxH3TextEncoder = small          # the runner's own module-level name
        return int(mod.main() or 0)
    sys.argv = [str(path)] + args
    runpy.run_path(str(path), run_name="__main__")
    return 0


def main(argv=None) -> int:
    opts, rest = parse(list(sys.argv[1:] if argv is None else argv))
    if opts.encoder_dir is not None:
        if not (opts.encoder_dir / ENCODER_FILE).is_file():
            print(f"FATAL error: the Compact pack's text encoder is missing "
                  f"({opts.encoder_dir / ENCODER_FILE}).", flush=True)
            return 1
        small, _ = install(opts)
        print(f"[h3-compact] text: Compact pack ({opts.encoder_dir.name}/{ENCODER_FILE}, "
              "4-bit language layers)", flush=True)
        os.chdir(str(opts.engine))
        return run_script(rest[0], rest[1:], small)
    for label, p in (("Gemma folder", opts.gemma_dir), ("text adapter", opts.adapter)):
        if not p.exists():
            print(f"FATAL error: the small pack's {label} is missing ({p}).", flush=True)
            return 1
    small, _ = install(opts)
    print(f"[h3-small] text: small pack (Gemma 4 12B + adapter {opts.adapter.name}); "
          f"pictures: {opts.pictures}", flush=True)
    os.chdir(str(opts.engine))
    return run_script(rest[0], rest[1:], small)


if __name__ == "__main__":
    raise SystemExit(main())
