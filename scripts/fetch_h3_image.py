"""Run the installed H3 converter with Studio's verified, resumable transport."""
import runpy
import sys
from pathlib import Path
from urllib.parse import quote

if __package__:
    from . import hf_source
else:
    import hf_source

# The engine pins only byte counts for these small files. Pin their contents
# too, since ModelScope's master can change independently of the HF commit.
_TEXT_SHA256 = {
    "LICENSE": "edfab8ece9d0ccd39106c4fe44105ce599b27ca7dd22601b736a8e9219cb4d26",
    "model_index.json": "b3d478fb7d5fcb432d377cae77fd125b876eb4cbc9834c86e6fb8f5d2613af68",
    "pdd_config.json": "cbc0cf1fbb7a7f9525987db453c1bf8218b95ebc686c9c5b74cbb5bbc4852e0b",
    "vae/config.json": "7fcc21bec549804ff0a04d8246e7f90e679d4f8d4b0a27a252bbd18c30e3e4bb",
    "transformer/config.json": "67ceb1d7752942ee984405c26c1187ff58c073b698839ea0ca289e34b8dc61a9",
    "transformer/model.safetensors.index.json": "067f163d406bc30980a618e87318c2de1dc4bfa6fcbc26c420988c77074467fb",
}


def fetch(repo, revision, rel, dest, size, sha):
    source = hf_source.base()
    if sha is None:
        sha = _TEXT_SHA256[rel]
        if source == hf_source.MODELSCOPE and rel == "LICENSE" and size == 18200:
            # MiniMax's ModelScope license links to /console/license instead of /license.
            size, sha = 18208, "0ec3bb5e6d9e885fa2aaf15e84689e50fd51f42b53fa24d3a64ed9d8c76d423b"
    if dest.is_file() and dest.stat().st_size == size and hf_source.file_digest(dest) == sha:
        return dest
    url = hf_source.file_url(source, repo, revision, quote(rel))
    hf_source.fetch_verified(url, dest, size, sha, part=dest.with_name(dest.name + ".part"))
    return dest


def main():
    # Only this child process sees the replacement. The installed engine still
    # controls license acceptance, shard order, conversion and source cleanup.
    # run_path on a file omits the script directory that Python normally
    # provides for sibling imports such as fetch_ph3_image.
    script = Path(sys.argv[1]).resolve()
    sys.path.insert(0, str(script.parent))
    try:
        engine = runpy.run_path(str(script))
    finally:
        sys.path.remove(str(script.parent))
    engine["base"].fetch = fetch
    return engine["main"](sys.argv[2:])


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        sys.exit(f"H3 Image download failed: {exc}")
