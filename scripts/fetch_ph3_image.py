"""Run the installed P-H3-Image converter with Studio's verified, resumable transport."""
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
    "LICENSE": "59b99642b95ea21630e311198ddbfffbfe05aadba0c2f5d884cbdf4efcc90f44",
    "LICENSE-APACHE": "bbedc3fda3305820b977265f01b8619d87570a6739de3a5582c3464840f1e57a",
    "NOTICE": "ddbc153ae7c62e5fac13c4fef6c607d0cefa7456f44bf837137320ebe4453950",
    "modular_model_index.json": "6dc2f1240440c559b48c61ffa81145629e809e3805795df76fcaa7c366b6d1b2",
    "processor/chat_template.jinja": "3636d0f0bd6bef02654cdffdc447b79cb2cef8ab02cc75267345946291a489e4",
    "processor/processor_config.json": "bfbc24af59a3e73a9cd0653b8d4ae758dfaec4e3e6c15dfb1c6c8ee8d5683c85",
    "processor/tokenizer_config.json": "7ce86d685d3fb775073b9b1c0f576dd89b7943194c771dd2573cc10e5cae4a48",
    "scheduler/scheduler_config.json": "2bf04b0952ec7f09798fb667b52f14df4f50deb634736a242aa8c0171744dfa9",
    "text_connector/config.json": "049ee1fdd1075577e07430e89b8023940af070617569855a1934fd8f0288d356",
    "text_encoder/config.json": "fb960b026d9f0c2045f88388bf066936bbf3d814c20f7177b15bc639597f3b12",
    "text_encoder/generation_config.json": "ed09b2ab1dc591582a43712420abff7e36efd7020132a02a2dd6957c817031e8",
    "text_encoder/model.safetensors.index.json": "80b079b82833257f10da556e5d1a0351248ff6d11e4579debea9a0f489e77450",
    "tokenizer/chat_template.jinja": "3636d0f0bd6bef02654cdffdc447b79cb2cef8ab02cc75267345946291a489e4",
    "tokenizer/tokenizer_config.json": "7ce86d685d3fb775073b9b1c0f576dd89b7943194c771dd2573cc10e5cae4a48",
    "vae/config.json": "63d82611cd65279518d52b42b38eef80580cb7bac0c04b3afbba41b37d597ca7",
    "prompt_upsampler/config.json": "f594a94d3a8a91f4d856e8ba4951bc22b84621d4ad293a32f9a85248bda1c7ca",
    "prompt_upsampler/generation_config.json": "e1b6129cc934dbc0a6e8f5fbc279e69cbc50d116a92ceb843db9caa68d40ffd0",
    "prompt_upsampler/model.safetensors.index.json": "941305ff9f77551e145a6cea976ef456cd5cb208cbece99f168376c752fcf96c",
    "prompt_upsampler_processor/chat_template.jinja": "a4aee8afcf2e0711942cf848899be66016f8d14a889ff9ede07bca099c28f715",
    "prompt_upsampler_processor/processor_config.json": "bfbc24af59a3e73a9cd0653b8d4ae758dfaec4e3e6c15dfb1c6c8ee8d5683c85",
    "prompt_upsampler_processor/tokenizer_config.json": "7ff0211d20c398343cab1300beeb9e038ece910498ff279ecda9e3e5fd41026b",
}


def fetch(repo, revision, rel, dest, size, sha):
    source = hf_source.base()
    if sha is None:
        sha = _TEXT_SHA256[rel]
        # ModelScope uses the P-Image-OSS name in these two files only.
        # Both licenses match the pinned Hugging Face revision byte for byte.
        if source == hf_source.MODELSCOPE:
            if rel == "NOTICE" and size == 696:
                size, sha = 699, "fee13d287f06102f160dcdc84a61a0dccc90c6b8c67228884873e30af89b91a9"
            elif rel == "modular_model_index.json" and size == 3525:
                size, sha = 3535, "67659c18ea89286da18aa95619b0d88ee33c2c197097c4b09ffd708423659bd8"
    if dest.is_file() and dest.stat().st_size == size and hf_source.file_digest(dest) == sha:
        return dest
    url = hf_source.file_url(source, repo, revision, quote(rel))
    hf_source.fetch_verified(url, dest, size, sha, part=dest.with_name(dest.name + ".part"))
    return dest


def main():
    # Only this child process sees the replacement. The installed engine still
    # controls license acceptance, shard order, conversion and source cleanup.
    script = Path(sys.argv[1]).resolve()
    sys.path.insert(0, str(script.parent))
    try:
        engine = runpy.run_path(str(script))
    finally:
        sys.path.remove(str(script.parent))
    # run_path returns a copy. Patch the namespace actually used by main.
    engine["main"].__globals__["fetch"] = fetch
    return engine["main"](sys.argv[2:])


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        sys.exit(f"P-H3-Image download failed: {exc}")
