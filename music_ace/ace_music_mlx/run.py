import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import signal
import sys
from contextlib import ExitStack, contextmanager
from tempfile import TemporaryDirectory
from time import perf_counter

from . import CREDIT, MODEL, REVISION


def report(message):
    print("[music]", message, flush=True)


class Parser(argparse.ArgumentParser):
    def error(self, message):
        report("error " + message)
        self.exit(2)


def arguments(argv):
    parser = Parser(description=f"Compose a song locally with {CREDIT}")
    parser.add_argument("--version", action="version", version=f"0.1 {CREDIT}")
    parser.add_argument("--models", type=Path, required=True)
    parser.add_argument("--caption", required=True)
    parser.add_argument("--lyrics-file", type=Path)
    parser.add_argument("--duration", type=float)
    parser.add_argument("--seed", type=int)
    parser.add_argument("--abc", action="store_true")
    parser.add_argument("--loop-depth", type=int, choices=[1, 2, 3], default=2)
    parser.add_argument("--bits", type=int, choices=[4, 8, 16], default=4)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--metrics", type=Path)
    parser.add_argument("--dump", type=Path)
    parser.add_argument("--verify", choices=("cached", "full"), default="cached",
                        help="Reuse verified file identities or rehash the entire checkpoint")
    parser.add_argument("--memory-gb", type=float, default=os.getenv("LTX_MLX_MEMORY_LIMIT_GIB") or None,
                        help="MLX memory limit in GiB")
    parser.add_argument("--wired-gb", type=float, default=os.getenv("LTX_MLX_WIRED_LIMIT_GIB") or None,
                        help="MLX wired memory limit in GiB")
    args = parser.parse_args(argv)
    for value in (args.memory_gb, args.wired_gb):
        if value is not None and (not math.isfinite(value) or value < 0):
            parser.error("Memory limits must be finite nonnegative GiB")
    args.caption = args.caption.strip()
    args.lyrics = args.lyrics_file.read_text(encoding="utf-8").strip() if args.lyrics_file else ""
    if not args.caption or len(args.caption) + len(args.lyrics) > 4096:
        parser.error("Provide a caption and keep caption plus lyrics within 4096 characters")
    if args.duration is not None and not .08 <= args.duration <= 600:
        parser.error("Duration must be between 0.08 and 600 seconds")
    if args.seed is None:
        args.seed = int.from_bytes(os.urandom(4), "little")
    if not 0 <= args.seed < 2**32:
        parser.error("Seed must be an unsigned 32-bit integer")
    if not args.models.is_dir() or args.out.suffix.lower() != ".wav":
        parser.error("Provide a model directory and a .wav output path")
    return args


def identity(stat):
    return [stat.st_size, stat.st_mtime_ns, stat.st_ino, stat.st_dev, stat.st_ctime_ns]


def asset_hashes(directory, verify="cached"):
    manifest = Path(__file__).with_name("assets.sha256").read_bytes()
    root = str(directory.resolve())
    key = hashlib.sha256(root.encode()).hexdigest()
    cache = Path(__file__).resolve().parents[1] / "out" / "verified" / (key + ".json")
    header = dict(revision=REVISION, manifest=hashlib.sha256(manifest).hexdigest(), root=root)
    previous = {}
    if verify == "cached":
        try:
            saved = json.loads(cache.read_text())
            if isinstance(saved, dict) and saved.get("header") == header and isinstance(saved.get("files"), dict):
                previous = saved["files"]
        except (OSError, ValueError):
            pass
    result, files = {}, {}
    for row in manifest.decode().splitlines():
        expected, name = row.split()
        path = directory / name
        stamp = identity(path.stat())
        if previous.get(name) != stamp:
            with path.open("rb") as source:
                digest = hashlib.file_digest(source, "sha256").hexdigest()
                if identity(os.fstat(source.fileno())) != stamp or identity(path.stat()) != stamp:
                    raise ValueError(f"{name} changed during verification")
            if digest != expected:
                raise ValueError(f"{name} differs from the pinned revision")
        files[name] = stamp
        result[name] = expected
    if files != previous:
        # Save only complete successes. Read-only installations can still render.
        try:
            cache.parent.mkdir(parents=True, exist_ok=True)
            with TemporaryDirectory(dir=cache.parent) as folder:
                tmp = Path(folder) / "verified.json"
                write_json(tmp, dict(header=header, files=files))
                tmp.replace(cache)
        except OSError:
            pass
    return result


def memory_limits(mx, args):
    gib = 1 << 30
    limit = min(mx.get_memory_limit(), 38 * gib)
    if args.memory_gb:
        limit = min(limit, int(args.memory_gb * gib))
    mx.set_memory_limit(limit)
    wired = None
    if args.wired_gb is not None:
        wired = int(args.wired_gb * gib)
        mx.set_wired_limit(wired)
    mx.set_cache_limit(min(limit, 2 * gib))
    return dict(limit_bytes=limit, wired_limit_bytes=wired)


def render(args, dump, wav):
    import mlx.core as mx
    import numpy as np
    from .listening import export
    from .decoder import Decoder
    from .dit import Synthesizer
    from .lm import LanguageModel
    from .stages import Composer

    started = perf_counter()
    hashes = asset_hashes(args.models, args.verify)
    hash_seconds = perf_counter() - started
    memory = memory_limits(mx, args)
    stages = memory["stages"] = {}
    mx.reset_peak_memory()

    def measure(name):
        active = mx.get_active_memory()
        peak = max(mx.get_peak_memory(), active)
        stages[name] = dict(peak_bytes=peak, active_bytes=active)
        report(f"memory {name} peak={peak} active={active} bytes")
        mx.reset_peak_memory()

    t = perf_counter()
    model = LanguageModel.load(args.models / "lm", args.bits, args.loop_depth)
    composer = Composer(model, args.models / "lm")
    load_seconds = perf_counter() - t
    measure("load_lm")
    plan, abc, codes, condition, times = composer.compose(args.caption, args.lyrics, args.duration,
                                                          args.abc, args.seed, report, measure=measure)
    if dump:
        write_json(dump / "prompt_ids.json", composer.prompts)
        write_json(dump / "music_ids.json", codes)
        write_json(dump / "music_token_ids.json", [composer.first + code for code in codes])
        write_json(dump / "condition.json", condition)
        (dump / "plan.txt").write_text(plan)
        (dump / "score.abc").write_text(abc)
    generation = composer.generation
    del composer, model
    mx.clear_cache()
    times.update(verify_assets=hash_seconds, load_lm=load_seconds)
    t = perf_counter()
    synth = Synthesizer(args.models / "dit", args.bits)
    measure("load_synth")
    times["load_synth"] = perf_counter() - t
    t = perf_counter()
    latent = synth.generate(codes, condition, args.seed, measure=measure,
                            progress=lambda i, n: report(f"synth {i}/{n}"))
    mx.eval(latent)
    measure("synth")
    times["synth"] = perf_counter() - t
    if dump:
        np.save(dump / "latent.npy", np.asarray(latent))
    del synth
    mx.clear_cache()
    t = perf_counter()
    decoder = Decoder(args.models / "decoder")
    measure("load_decoder")
    times["load_decoder"] = perf_counter() - t
    t = perf_counter()
    sample_count = 0
    length = len(codes) * decoder.settings["samples_per_latent"]
    raw = dump / "pcm.npy" if dump else wav.parent / "raw.npy"
    pcm = np.lib.format.open_memmap(raw, mode="w+", dtype="float32", shape=(length, 2))
    for piece in decoder.pieces(latent, lambda i, n: report(f"decode {i}/{n}")):
        samples = np.asarray(piece)
        pcm[sample_count:sample_count + len(samples)] = samples
        sample_count += len(samples)
    if sample_count != length:
        raise ValueError("Incomplete audio")
    pcm.flush()
    measure("decode")
    times["decode"] = perf_counter() - t
    del decoder, latent, piece, samples
    mx.clear_cache()
    t = perf_counter()
    gain = export(pcm, wav)
    measure("export")
    times["export"] = perf_counter() - t
    times["total"] = perf_counter() - started
    memory["peak_bytes"] = max(row["peak_bytes"] for row in stages.values())
    data = sidecar(args, hashes, plan, abc, len(codes), times, memory["peak_bytes"])
    data.update(generation)
    data["memory"] = memory
    data["listening_gain"] = gain
    return data


def sidecar(args, hashes, plan, abc, count, times, peak):
    options = dict(caption=args.caption, lyrics=args.lyrics, duration=args.duration, abc=args.abc,
                   bits=args.bits, loop_depth=args.loop_depth, sampler="ab3", steps=15, cfg_scale=1,
                   quantization=None if args.bits == 16 else {"mode": "affine", "group_size": 64},
                   decoder_dtype="float16", whole_song=True)
    return dict(model=MODEL, revision=REVISION, credit=CREDIT, file_sha256s=hashes, seed=args.seed,
                options=options, plan=plan, abc=abc, token_count=count, audio_seconds=count / 25,
                timings=times, peak_memory_bytes=peak)


def write_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8")


def check_wav(path, expected):
    import soundfile as sf
    with sf.SoundFile(path) as closed:
        if closed.frames != expected or closed.channels != 2 or closed.samplerate != 48000:
            raise ValueError("Incomplete or invalid closed WAV")
        closed.seek(expected - 1)
        if len(closed.read(1)) != 1:
            raise ValueError("Missing final audio frame")


@contextmanager
def defer_termination():
    pending = False

    def remember(signum, frame):
        nonlocal pending
        pending = True

    previous = signal.signal(signal.SIGTERM, remember)
    try:
        yield
    finally:
        signal.signal(signal.SIGTERM, previous)
    if pending:
        raise KeyboardInterrupt


def produce(args):
    outputs = [args.out, args.out.with_suffix(".json")]
    if args.metrics and args.metrics.resolve() != outputs[1].resolve():
        outputs.append(args.metrics)
    destinations = [p.resolve() for p in outputs + ([args.dump] if args.dump else [])]
    if len(set(destinations)) != len(destinations):
        raise ValueError("Output paths collide")
    for location in destinations:
        is_dump = args.dump and location == args.dump.resolve()
        if location.is_relative_to(args.models.resolve()):
            raise ValueError(f"Output points inside the model directory: {location}")
        if location.exists() and not (is_dump and location.is_dir()):
            raise ValueError(f"Output exists: {location}")
        if any(other in location.parents for other in destinations[:len(outputs)]):
            raise ValueError("An output file is also being used as a directory")
    if args.dump:
        for name in ("prompt_ids.json", "music_ids.json", "music_token_ids.json", "condition.json",
                     "plan.txt", "score.abc", "latent.npy", "pcm.npy"):
            path = args.dump / name
            if path.exists() or path.is_symlink() or path.resolve() in destinations:
                raise ValueError(f"Dump file already exists or collides with another output: {path}")
    with ExitStack() as stack:
        staged = {}
        for path in destinations:
            path.parent.mkdir(parents=True, exist_ok=True)
            temp = Path(stack.enter_context(TemporaryDirectory(dir=path.parent)))
            staged[path] = temp / path.name
        wav = staged[destinations[0]]
        dump = staged[args.dump.resolve()] if args.dump else None
        if dump:
            dump.mkdir()
        data = render(args, dump, wav)
        check_wav(wav, data["token_count"] * 1920)
        for path in outputs[1:]:
            write_json(staged[path.resolve()], data)
        # Publish the WAV last. Never replace a file created by another renderer.
        published = []
        own_directory = False
        def publish(source, path):
            published.append((source, path))
            os.link(source, path)

        try:
            with defer_termination():
                if dump:
                    if not args.dump.is_dir():
                        args.dump.mkdir()
                        own_directory = True
                    for part in dump.iterdir():
                        publish(part, args.dump / part.name)
                for path in [*outputs[1:], outputs[0]]:
                    publish(staged[path.resolve()], path)
        except BaseException:
            for source, target in reversed(published):
                if not target.is_symlink() and target.exists() and source.samefile(target):
                    target.unlink()
            if own_directory and not any(args.dump.iterdir()):
                args.dump.rmdir()
            raise
    report(f"done {data['audio_seconds']:.2f} {args.out}")


def stop(signum, frame):
    raise KeyboardInterrupt


def main(argv=None):
    previous = signal.signal(signal.SIGTERM, stop)
    try:
        args = arguments(argv)
        produce(args)
        return 0
    except KeyboardInterrupt:
        report("error stopped")
        return 130
    except (ValueError, OSError, UnicodeError) as error:
        report(f"error {error}")
        return 2
    except Exception as error:
        report(f"error {error}")
        return 1
    finally:
        signal.signal(signal.SIGTERM, previous)


if __name__ == "__main__":
    sys.exit(main())
