"""Pinned weight manifests, licence constants, and canvas geometry for Ideogram 4.6 Dev."""
from __future__ import annotations

import math

try:
    from scripts import hf_source
except ImportError:  # standalone engine with scripts/ on sys.path
    import hf_source

MODEL_NAME = "Ideogram 4.6 Dev"
UPSTREAM_GITHUB = "https://github.com/ideogram-oss/ideogram4.6"
UPSTREAM_CODE_COMMIT = "41d339d945eccbbd50c0044b204895c411607fe3"

OFFICIAL_BF16_REPO = "ideogram-ai/Ideogram-4.6-dev"
OFFICIAL_BF16_REVISION = '48eb1ca3d883642d8c2ca6fc6b869a68329a3f84'

OFFICIAL_FP8_REPO = "ideogram-ai/Ideogram-4.6-dev-fp8"
OFFICIAL_FP8_REVISION = '8264cb2a5d9ddda4bb54286b5bd9832905026204'

COMMUNITY_MLX4_REPO = "Ouinche/Ideogram-4.6-dev-MLX-4bit"
COMMUNITY_MLX4_REVISION = '11dc4468b60da7dc339d8696c8ddfe59da70c441'

# Default fetch source: ungated community MLX 4-bit build (15.43 GB, direct BF16->Q4 g64,
# carries LICENSE + verbatim NOTICE, fits 16 GB Macs, no HF account required).
# Official gated FP8 (21.19 GB) stays as the second source; BF16 (37.97 GB) optional.
DEFAULT_SOURCE = "mlx4"
WEIGHTS_REPO = COMMUNITY_MLX4_REPO
WEIGHTS_REVISION = COMMUNITY_MLX4_REVISION

LICENSE_KEY = "ideogram46"
LICENSE_NAME = "Ideogram Non-Commercial Model Agreement"
LICENSE_VERSION = "2026-12-09"
LICENSE_URL = (
    "https://github.com/ideogram-oss/ideogram4.6/blob/main/"
    "model_licenses/LICENSE-IDEOGRAM-4-6-NON-COMMERCIAL"
)
AUP_URL = "https://ideogram.ai/legal/usage-policy"

NOTICE_TEXT = (
    "Ideogram 4.6 is provided under and subject to the Ideogram Non-Commercial "
    "Model Agreement available at "
    "https://github.com/ideogram-oss/ideogram4.6/blob/main/model_licenses/LICENSE-IDEOGRAM-4-6-NON-COMMERCIAL. "
    "All rights reserved. Copyright © Ideogram, Inc."
)

CREDIT = (
    "Ideogram 4.6 Dev by Ideogram, Inc. "
    "(Ideogram Non-Commercial Model Agreement; downloaded directly from Hugging Face, never re-hosted)."
)

# Sampler preset V4_6_TURBO_12 (official default, CFG-free single transformer pass)
DEFAULT_PRESET = "V4_6_TURBO_12"
DEFAULT_STEPS = 12
DEFAULT_MU = 1.25
DEFAULT_STD = 2.25
DEFAULT_ALPHA = 0.25
KNOWN_RESOLUTION = (512, 512)
LOGSNR_MIN = -15.0
LOGSNR_MAX = 18.0

# Geometry limits (from upstream Ideogram4_6PipelineConfig)
AE_SCALE_FACTOR = 8
OUTPUT_PATCH_SIZE = 2
REF_PATCH_SIZE = 4
OUTPUT_GRID_PX = AE_SCALE_FACTOR * OUTPUT_PATCH_SIZE   # 16 px
REF_GRID_PX = AE_SCALE_FACTOR * REF_PATCH_SIZE         # 32 px
MIN_IMAGE_SIDE = 256
MAX_IMAGE_SIDE = 8192
MAX_IMAGE_PIXELS = 4096 * 4096                         # 16 MP
MAX_ASPECT_RATIO = 6.0
MAX_TEXT_TOKENS = 2048
MAX_REF_TOKENS = 20480
MAX_REF_PIXELS = 4096 * 4096

# Named canvas buckets (all multiples of 16, within 256..8192 and <= 16 MP)
CANVAS_TIERS: dict[str, dict[str, tuple[int, int]]] = {
    "standard": {
        "1:1":  (1024, 1024),
        "16:9": (1344, 768),
        "9:16": (768, 1344),
        "4:3":  (1152, 864),
        "3:4":  (864, 1152),
        "3:2":  (1248, 832),
        "2:3":  (832, 1248),
        "21:9": (1536, 640),
        "2:1":  (1440, 720),
        "1:2":  (720, 1440),
        "4:1":  (2048, 512),
        "1:4":  (512, 2048),
        "6:1":  (2496, 416),
        "1:6":  (416, 2496),
        "16:9s": (768, 432),
        "1:1s":  (512, 512),
        "9:16s": (432, 768),
    },
    "high": {
        "1:1":  (1536, 1536),
        "16:9": (1920, 1088),
        "9:16": (1088, 1920),
        "4:3":  (1664, 1248),
        "3:4":  (1248, 1664),
        "3:2":  (1792, 1184),
        "2:3":  (1184, 1792),
        "21:9": (2048, 896),
        "2:1":  (2048, 1024),
        "1:2":  (1024, 2048),
        "4:1":  (2816, 704),
        "1:4":  (704, 2816),
        "6:1":  (3456, 576),
        "1:6":  (576, 3456),
        "16:9s": (1344, 768),
        "1:1s":  (1024, 1024),
        "9:16s": (768, 1344),
    },
    "ultra": {
        "1:1":  (4096, 4096),
        "16:9": (3840, 2160),
        "9:16": (2160, 3840),
        "4:3":  (3584, 2688),
        "3:4":  (2688, 3584),
        "3:2":  (3840, 2560),
        "2:3":  (2560, 3840),
        "21:9": (4096, 1760),
        "2:1":  (4096, 2048),
        "1:2":  (2048, 4096),
        "4:1":  (6144, 1536),
        "1:4":  (1536, 6144),
        "6:1":  (7680, 1280),
        "1:6":  (1280, 7680),
        "16:9s": (2560, 1440),
        "1:1s":  (2048, 2048),
        "9:16s": (1440, 2560),
    },
}

PINNED_FILES_FP8: tuple[dict[str, object], ...] = (
    {"path": 'README.md', "bytes": 24993, "sha256": ''},
    {"path": 'magic_prompt_lora/README.md', "bytes": 1796, "sha256": ''},
    {"path": 'magic_prompt_lora/adapter_config.json', "bytes": 1309, "sha256": ''},
    {"path": 'magic_prompt_lora/' + 'adapter_' + 'model.safetensors', "bytes": 1679911936, "sha256": 'a73f2f972b45270be668b60a94346869c9f9d57936a8e33961434390faf92f26'},
    {"path": 'magic_prompt_lora/chat_template.jinja', "bytes": 5292, "sha256": ''},
    {"path": 'magic_prompt_lora/generation_config.json', "bytes": 241, "sha256": ''},
    {"path": 'magic_prompt_lora/lm_head.safetensors', "bytes": 1244659808, "sha256": '5bc71a4e4ba78a9b820717c518cca0af6e94418e1fc018c239f60a8732a3e339'},
    {"path": 'magic_prompt_lora/processor_config.json', "bytes": 1191, "sha256": ''},
    {"path": 'magic_prompt_lora/system_prompts.json', "bytes": 3589, "sha256": ''},
    {"path": 'magic_prompt_lora/tokenizer.json', "bytes": 11422650, "sha256": 'be75606093db2094d7cd20f3c2f385c212750648bd6ea4fb2bf507a6a4c55506'},
    {"path": 'magic_prompt_lora/tokenizer_config.json', "bytes": 735, "sha256": ''},
    {"path": 'model_index.json', "bytes": 419, "sha256": ''},
    {"path": 'model_licenses/LICENSE-IDEOGRAM-4-6-NON-COMMERCIAL', "bytes": 20598, "sha256": ''},
    {"path": 'scheduler/scheduler_config.json', "bytes": 487, "sha256": ''},
    {"path": 'text_encoder/config.json', "bytes": 1571, "sha256": ''},
    {"path": 'text_encoder/model-00001-of-00002.safetensors', "bytes": 4964158768, "sha256": '23ecce8f640b09052a8d640fa250236570b74181081f7e5bf2a7783d31eb4a78'},
    {"path": 'text_encoder/model-00002-of-00002.safetensors', "bytes": 3815117688, "sha256": 'ff859883de7620e8ce92a5980e3b94551cdb0e243c9ac7d8a348fe3bd337921d'},
    {"path": 'text_encoder/model.safetensors.index.json', "bytes": 97352, "sha256": ''},
    {"path": 'tokenizer/chat_template.jinja', "bytes": 5292, "sha256": ''},
    {"path": 'tokenizer/tokenizer.json', "bytes": 11422650, "sha256": 'be75606093db2094d7cd20f3c2f385c212750648bd6ea4fb2bf507a6a4c55506'},
    {"path": 'tokenizer/tokenizer_config.json', "bytes": 694, "sha256": ''},
    {"path": 'transformer/config.json', "bytes": 391, "sha256": ''},
    {"path": 'transformer/diffusion_pytorch_model-00001-of-00002.safetensors', "bytes": 4946215936, "sha256": 'c884e0212c7f6dc20b064ad742fd95f9d75e35abae9e25176a3d8e3644954767'},
    {"path": 'transformer/diffusion_pytorch_model-00002-of-00002.safetensors', "bytes": 4345982352, "sha256": 'a7bc52c8d5322e411ad56e0d6b36e08724049db40e00e201f96ec6b3ad434dfd'},
    {"path": 'transformer/diffusion_pytorch_model.safetensors.index.json', "bytes": 63466, "sha256": ''},
    {"path": 'vae/config.json', "bytes": 808, "sha256": ''},
    {"path": 'vae/diffusion_pytorch_model.safetensors', "bytes": 168121390, "sha256": 'ddb597247f1b1bf54d91d11303054fa8b05debe74018597b466fd36305d7ceaa'},
)

PINNED_FILES_BF16: tuple[dict[str, object], ...] = (
    {"path": 'README.md', "bytes": 24973, "sha256": ''},
    {"path": 'magic_prompt_lora/README.md', "bytes": 1796, "sha256": ''},
    {"path": 'magic_prompt_lora/adapter_config.json', "bytes": 1309, "sha256": ''},
    {"path": 'magic_prompt_lora/' + 'adapter_' + 'model.safetensors', "bytes": 1679911936, "sha256": 'a73f2f972b45270be668b60a94346869c9f9d57936a8e33961434390faf92f26'},
    {"path": 'magic_prompt_lora/chat_template.jinja', "bytes": 5292, "sha256": ''},
    {"path": 'magic_prompt_lora/generation_config.json', "bytes": 241, "sha256": ''},
    {"path": 'magic_prompt_lora/lm_head.safetensors', "bytes": 1244659808, "sha256": '5bc71a4e4ba78a9b820717c518cca0af6e94418e1fc018c239f60a8732a3e339'},
    {"path": 'magic_prompt_lora/processor_config.json', "bytes": 1191, "sha256": ''},
    {"path": 'magic_prompt_lora/system_prompts.json', "bytes": 3589, "sha256": ''},
    {"path": 'magic_prompt_lora/tokenizer.json', "bytes": 11422650, "sha256": 'be75606093db2094d7cd20f3c2f385c212750648bd6ea4fb2bf507a6a4c55506'},
    {"path": 'magic_prompt_lora/tokenizer_config.json', "bytes": 735, "sha256": ''},
    {"path": 'model_index.json', "bytes": 419, "sha256": ''},
    {"path": 'model_licenses/LICENSE-IDEOGRAM-4-6-NON-COMMERCIAL', "bytes": 20598, "sha256": ''},
    {"path": 'scheduler/scheduler_config.json', "bytes": 487, "sha256": ''},
    {"path": 'text_encoder/config.json', "bytes": 1535, "sha256": ''},
    {"path": 'text_encoder/model.safetensors', "bytes": 16289676216, "sha256": '25fbbf39d699700c285ea418f2d595429b4bd5274da8292331e906d9f23acbe4'},
    {"path": 'tokenizer/chat_template.jinja', "bytes": 5292, "sha256": ''},
    {"path": 'tokenizer/tokenizer.json', "bytes": 11422650, "sha256": 'be75606093db2094d7cd20f3c2f385c212750648bd6ea4fb2bf507a6a4c55506'},
    {"path": 'tokenizer/tokenizer_config.json', "bytes": 694, "sha256": ''},
    {"path": 'transformer/config.json', "bytes": 391, "sha256": ''},
    {"path": 'transformer/diffusion_pytorch_model-00001-of-00002.safetensors', "bytes": 9968337928, "sha256": '22c7b8fcf6fd7c5dbf8241bdb6ff73ef7d0f98120f1e383678f1637fccc26902'},
    {"path": 'transformer/diffusion_pytorch_model-00002-of-00002.safetensors', "bytes": 8595041952, "sha256": '1b41f0da76c6f8cd1b017d922f250ee09fe8c7cecca96082542907aca2a93d0c'},
    {"path": 'transformer/diffusion_pytorch_model.safetensors.index.json', "bytes": 49143, "sha256": ''},
    {"path": 'vae/config.json', "bytes": 808, "sha256": ''},
    {"path": 'vae/diffusion_pytorch_model.safetensors', "bytes": 168121390, "sha256": 'ddb597247f1b1bf54d91d11303054fa8b05debe74018597b466fd36305d7ceaa'},
)

PINNED_FILES_MLX4: tuple[dict[str, object], ...] = (
    {"path": 'LICENSE-IDEOGRAM-4-6-NON-COMMERCIAL', "bytes": 20588, "sha256": 'b19da443fa01f37990f08d78e9c13402f510e8a11b989fd5d8c4f3e4e2298bc1'},
    {"path": 'NOTICE', "bytes": 258, "sha256": '9b0016bd3f1175a00f5e15ae243e52efd02257354fff041b26f13e15b79a96b1'},
    {"path": 'README.md', "bytes": 5928, "sha256": '90611891911d8ab40ac37a474dfd9983e551e013007ee4e264862cfa4baefb88'},
    {"path": 'image-model/mflux_model.json', "bytes": 714, "sha256": '3012813f5aafeaeac278c177f2386e944fa191adfbb671481cc7ea3fe724529d'},
    {"path": 'image-model/model_index.json', "bytes": 419, "sha256": '7a9391f23172c46912f5a7381190adc2214c071070ab7c04cb8a8dbd5a1d3d1c'},
    {"path": 'image-model/scheduler/scheduler_config.json', "bytes": 487, "sha256": 'd7e7bcf1c640297a8e0126cdd0358365c3150b7d1a0bf9f67a1ccad6114aea3a'},
    {"path": 'image-model/text_encoder/0.safetensors', "bytes": 2138739464, "sha256": 'bf1b7b45ab7b7326e95c02254f62d593e360627b07e60356411e64a552793e19'},
    {"path": 'image-model/text_encoder/1.safetensors', "bytes": 2119029259, "sha256": '4256acc2fa638c987b20a74095ac5923a5db7d07c424de5ab45eaa29f9eda9c7'},
    {"path": 'image-model/text_encoder/config.json', "bytes": 1572, "sha256": '8aba49cd35dedb7d566c3a3f47799d12f092cddc3549f6f17c66c85fa39fc21a'},
    {"path": 'image-model/text_encoder/model.safetensors.index.json', "bytes": 51332, "sha256": '3af4d393682ed878479d87bee92734d052ef00c29a6728bca74c83510f0b83b3'},
    {"path": 'image-model/tokenizer/chat_template.jinja', "bytes": 5292, "sha256": '3636d0f0bd6bef02654cdffdc447b79cb2cef8ab02cc75267345946291a489e4'},
    {"path": 'image-model/tokenizer/tokenizer.json', "bytes": 11422650, "sha256": 'be75606093db2094d7cd20f3c2f385c212750648bd6ea4fb2bf507a6a4c55506'},
    {"path": 'image-model/tokenizer/tokenizer_config.json', "bytes": 693, "sha256": '928c3c44a7d2168cede835051a5f630c22b9ef4c6f6bd672d2ba8677af2343b3'},
    {"path": 'image-model/transformer/0.safetensors', "bytes": 2146107461, "sha256": 'c25f2eb1ef6a60e6db5e95160ebf593c1a7ed2dff809dac8fee7e2ec8c6bbc01'},
    {"path": 'image-model/transformer/1.safetensors', "bytes": 2145684567, "sha256": '60e3bf122bce45ebbbfc0478461344cb3bb6aaa3918f058fa47289cf28cdffcd'},
    {"path": 'image-model/transformer/2.safetensors', "bytes": 931181237, "sha256": 'ae137c5dbf1a81497a48dd29c7d35a452696b8f9d7caffec5e498f6bfd88cc27'},
    {"path": 'image-model/transformer/config.json', "bytes": 391, "sha256": 'ec2b29939ff55053e00c460fd966575230d39ebc109a8d37d3d4be2ee784f065'},
    {"path": 'image-model/transformer/model.safetensors.index.json', "bytes": 49376, "sha256": '91cefe5713cdc4addd37e52f3db6da8856f8c645e01720d4c1d218dfa5106667'},
    {"path": 'image-model/vae/0.safetensors', "bytes": 165107966, "sha256": 'c5c727296cface4c3e443be5118e66b3c86c9ccfc49e2c413a30a32e8231a71e'},
    {"path": 'image-model/vae/config.json', "bytes": 808, "sha256": '4835cc89ed8330dcfbbee14b9a991ad473bea45fda423600cb41bcb710ea4061'},
    {"path": 'image-model/vae/model.safetensors.index.json', "bytes": 17547, "sha256": 'e396f8330c32db97a3b0379ba4642387dd45c669546d4221375f36e57bb7116e'},
    {"path": 'magic-prompt/chat_template.jinja', "bytes": 5292, "sha256": '3636d0f0bd6bef02654cdffdc447b79cb2cef8ab02cc75267345946291a489e4'},
    {"path": 'magic-prompt/config.json', "bytes": 1882, "sha256": '1e47d26b808efa99a510ab067516d881b500c7add6fefd21c1b87c52c891ab4c'},
    {"path": 'magic-prompt/generation_config.json', "bytes": 241, "sha256": 'e91b1b3b4218564247f8e446a130b1ffa5d8a8a998855d25a81d228be3046888'},
    {"path": 'magic-prompt/model-00001-of-00003.safetensors', "bytes": 2125851329, "sha256": '9cfd8d2cbe9153baf449c7b86d86350b1b0d7354c6e5beb1818c4cc42525b251'},
    {"path": 'magic-prompt/model-00002-of-00003.safetensors', "bytes": 2142642618, "sha256": 'f13097fd2dd21a6ce4777bd064c28b395fd59e93a4fbbb48ebadfc13fd80d468'},
    {"path": 'magic-prompt/model-00003-of-00003.safetensors', "bytes": 1492170124, "sha256": '54bd94097378a523eb4f468abaf9317e04933a84bb73f21a361c9350e66aeda4'},
    {"path": 'magic-prompt/model.safetensors.index.json', "bytes": 116630, "sha256": 'c47208087aa5cd82c149face05c4abeb695f3c1950a91764a47b796e8b527823'},
    {"path": 'magic-prompt/preprocessor_config.json', "bytes": 442, "sha256": '338637dc66dd7ccb26e82dbbfc86a44ed9da4d476a90b012c5a2bbba08bc15ad'},
    {"path": 'magic-prompt/processor_config.json', "bytes": 1191, "sha256": 'd89ef49ce9cd37fbf510158e13c1ef063d9286411c1ec9049932dbe0487143b1'},
    {"path": 'magic-prompt/system_prompts.json', "bytes": 3589, "sha256": '470b1f690dbc569fe71ac3362267ba0eafbe6030bbde608d097586c0eac8fe71'},
    {"path": 'magic-prompt/tokenizer.json', "bytes": 11422650, "sha256": 'be75606093db2094d7cd20f3c2f385c212750648bd6ea4fb2bf507a6a4c55506'},
    {"path": 'magic-prompt/tokenizer_config.json', "bytes": 735, "sha256": '79a246d4ee3e09970c14b4b66a422db5f6df15837dcd78870c43bac5df3261de'},
    {"path": 'magic-prompt/video_preprocessor_config.json', "bytes": 549, "sha256": '4bec2f4d9add65940046ea3b9763280e895e90d771a994474828c47042851dfc'},
)

SOURCES: dict[str, dict[str, object]] = {
    "fp8": {
        "repo": OFFICIAL_FP8_REPO,
        "revision": OFFICIAL_FP8_REVISION,
        "gated": True,
        "files": PINNED_FILES_FP8,
        "total_bytes": 21187243402,
    },
    "bf16": {
        "repo": OFFICIAL_BF16_REPO,
        "revision": OFFICIAL_BF16_REVISION,
        "gated": True,
        "files": PINNED_FILES_BF16,
        "total_bytes": 37968713023,
    },
    "mlx4": {
        "repo": COMMUNITY_MLX4_REPO,
        "revision": COMMUNITY_MLX4_REVISION,
        "gated": False,
        "files": PINNED_FILES_MLX4,
        "total_bytes": 15429645281,
    },
}

TOTAL_BYTES = int(SOURCES[DEFAULT_SOURCE]["total_bytes"])
DOWNLOAD_GB = round(TOTAL_BYTES / 1e9, 2)
DISK_NEED_GB = max(16.0, round(DOWNLOAD_GB + 0.6, 1))


def file_url(source_key: str, rel_path: str) -> str:
    src = SOURCES[source_key]
    return hf_source.official_url(src["repo"], src["revision"], rel_path)


def check_image_size(name: str, width: int, height: int) -> None:
    if (
        min(width, height) < MIN_IMAGE_SIDE
        or max(width, height) > MAX_IMAGE_SIDE
        or width * height > MAX_IMAGE_PIXELS
        or max(width, height) > MAX_ASPECT_RATIO * min(width, height)
    ):
        raise ValueError(
            f"{name} is {width}x{height}, outside Ideogram 4.6 limits: "
            f"sides {MIN_IMAGE_SIDE}..{MAX_IMAGE_SIDE}, area <= {MAX_IMAGE_PIXELS} px (16 MP), "
            f"aspect ratio <= {MAX_ASPECT_RATIO:g}:1."
        )


def _snap_scaled(width: int, height: int, scale: float) -> tuple[int, int]:
    """Scale (width, height) and snap to the reference grid, never below MIN_IMAGE_SIDE.

    The short side is rounded UP to the grid when flooring would take it under the minimum."""
    def side(v: float) -> int:
        return max(REF_GRID_PX, int(v) // REF_GRID_PX * REF_GRID_PX)
    nw, nh = side(width * scale), side(height * scale)
    if min(nw, nh) < MIN_IMAGE_SIDE:
        up = MIN_IMAGE_SIDE / float(max(1, min(width, height) * scale))
        nw = max(nw, -(-int(math.ceil(width * scale * up)) // REF_GRID_PX) * REF_GRID_PX)
        nh = max(nh, -(-int(math.ceil(height * scale * up)) // REF_GRID_PX) * REF_GRID_PX)
    return nw, nh


def snap_reference_size(width: int, height: int) -> tuple[int, int]:
    # Fleet 11 Dec 2026 (5.2.4): a 320x213 picture floored to 320x192, under the 256 px minimum, and every
    # edit of it was refused ("outside Ideogram 4.6 limits"). Small pictures are now enlarged until the
    # short side reaches MIN_IMAGE_SIDE; large ones are still shrunk to MAX_REF_PIXELS.
    w, h = max(1, int(width)), max(1, int(height))
    scale = min(1.0, math.sqrt(MAX_REF_PIXELS / float(w * h)))
    return _snap_scaled(w, h, scale)


def _ref_tokens(sizes: list[tuple[int, int]]) -> int:
    return sum((w // REF_GRID_PX) * (h // REF_GRID_PX) for w, h in sizes)


def check_reference_sizes(sizes: list[tuple[int, int]]) -> list[tuple[int, int]]:
    # Fleet 11 Dec 2026 (5.2.4): the screen takes up to 4 pictures, but each one was sized on its own
    # (up to 16 MP) and only then summed, so 2-4 ordinary photos needed 21k-35k tokens against the
    # 20480 budget and the render was refused. The pictures now share the budget: when the sum is
    # over, every picture is shrunk by the same factor until it fits.
    snapped = [snap_reference_size(w, h) for w, h in sizes]
    tokens = _ref_tokens(snapped)
    if tokens > MAX_REF_TOKENS:
        base = [(max(1, int(w)), max(1, int(h))) for w, h in sizes]
        own = [min(1.0, math.sqrt(MAX_REF_PIXELS / float(w * h))) for w, h in base]
        f = math.sqrt(MAX_REF_TOKENS / float(tokens))
        for _ in range(64):
            snapped = [_snap_scaled(w, h, s * f) for (w, h), s in zip(base, own)]
            tokens = _ref_tokens(snapped)
            if tokens <= MAX_REF_TOKENS:
                break
            f *= 0.97
    for i, ((ow, oh), (sw, sh)) in enumerate(zip(sizes, snapped)):
        check_image_size(f"reference image {i + 1} ({ow}x{oh})", sw, sh)
    if tokens > MAX_REF_TOKENS:
        raise ValueError(
            f"{len(sizes)} reference image(s) need {tokens} tokens, exceeding limit {MAX_REF_TOKENS}."
        )
    return snapped


def resolve_canvas(
    tier: str,
    aspect: str,
    width: int | None = None,
    height: int | None = None,
) -> tuple[int, int]:
    if (width is None) != (height is None):
        raise ValueError("Pass both --width and --height, or neither.")
    if width is not None and height is not None:
        w, h = int(width), int(height)
        # Snap to 16 px grid if close, otherwise validate strictly
        if w % OUTPUT_GRID_PX != 0 or h % OUTPUT_GRID_PX != 0:
            raise ValueError(f"Width and height must be multiples of {OUTPUT_GRID_PX}; got {w}x{h}.")
        check_image_size("output image", w, h)
        return w, h
    t = (tier or "standard").strip().lower()
    if t not in CANVAS_TIERS:
        raise ValueError(f"Unknown tier {tier!r} (expected one of {list(CANVAS_TIERS)}).")
    a = (aspect or "1:1").strip()
    # Fleet 11 Dec 2026: "match" (the shape of picture 1) reached here on a job with no usable picture
    # and was refused as "Unknown aspect ratio 'match'". With nothing to match, use a square.
    if a.lower() in ("match", "auto"):
        a = "1:1"
    if a in CANVAS_TIERS[t]:
        return CANVAS_TIERS[t][a]
    # Parse custom W:H aspect ratios onto the tier's target pixel area
    if ":" in a:
        parts = a.split(":", 1)
        try:
            aw, ah = float(parts[0]), float(parts[1])
            if aw > 0 and ah > 0:
                target_area = {"standard": 1024 * 1024, "high": 1536 * 1536, "ultra": 3840 * 2160}[t]
                scale = math.sqrt(target_area / (aw * ah))
                w = max(MIN_IMAGE_SIDE, int(round(aw * scale / OUTPUT_GRID_PX)) * OUTPUT_GRID_PX)
                h = max(MIN_IMAGE_SIDE, int(round(ah * scale / OUTPUT_GRID_PX)) * OUTPUT_GRID_PX)
                check_image_size("output image", w, h)
                return w, h
        except ValueError:
            pass
    raise ValueError(f"Unknown aspect ratio {aspect!r}.")
