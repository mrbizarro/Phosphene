"""Install only the pinned image tool artifacts, including on cache repair."""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import tempfile
import threading
import urllib.request
from dataclasses import dataclass
from pathlib import Path

_INSTALL = threading.RLock()
_APP = Path(__file__).resolve().parent.parent


def tools_dir(root=None) -> Path:
    override = os.environ.get("PHOSPHENE_IMAGE_TOOLS_DIR", "").strip()
    if override:
        return Path(override)
    base = Path(root or os.environ.get("LTX_STUDIO_ROOT") or _APP)
    return Path(os.environ.get("LTX_MODELS_DIR") or base / "mlx_models") / "image_tools"


def _fetch(url, target, verify, limit):
    target.parent.mkdir(parents=True, exist_ok=True)
    req = urllib.request.Request(url, headers={"User-Agent": "Phosphene-Image-Studio/2.0"})
    with tempfile.NamedTemporaryFile(dir=target.parent, suffix=".part", delete=False) as tmp:
        part = Path(tmp.name)
    try:
        with urllib.request.urlopen(req, timeout=180) as src, part.open("wb") as out:
            while chunk := src.read(512 * 1024):
                if out.tell() + len(chunk) > limit:
                    raise ValueError(f"{target.name} is larger than expected.")
                out.write(chunk)
        if not verify(part):
            raise ValueError(f"{target.name} did not pass verification. Please download it again.")
        part.replace(target)
    finally:
        part.unlink(missing_ok=True)


@dataclass(frozen=True)
class Weight:
    filename: str
    url: str
    size: int
    sha256: str

    def verified(self, path):
        if path.is_symlink() or not path.is_file() or path.stat().st_size != self.size:
            return False
        digest = hashlib.sha256()
        with path.open("rb") as src:
            while chunk := src.read(1024 * 1024):
                digest.update(chunk)
        return digest.hexdigest() == self.sha256

    def path(self, root=None):
        """Also find a verified pre-update file, even on first status check."""
        dest = tools_dir(root) / self.filename
        with _INSTALL:
            if not dest.exists():
                for base in (Path(root or _APP), _APP):
                    old = base / "mlx_models" / "image_tools" / self.filename
                    if old.resolve() != dest.resolve() and self.verified(old):
                        dest.parent.mkdir(parents=True, exist_ok=True)
                        # Cross-volume moves can involve a copy. Publish only when complete.
                        with tempfile.TemporaryDirectory(dir=dest.parent) as staging:
                            part = Path(staging) / "move.part"
                            shutil.move(str(old), part)
                            part.replace(dest)
                        break
            return dest

    def ensure(self, root=None):
        with _INSTALL:
            dest = self.path(root)
            if not self.verified(dest):
                dest.unlink(missing_ok=True)
                _fetch(self.url, dest, self.verified, self.size)
            return dest


SAM_REVISION = "ee5bba1d82bb8749febdf90f45e84b687142ba03"
SAM_REPO = "facebook/sam2.1-hiera-small"
_SAM_URL = f"https://huggingface.co/{SAM_REPO}/resolve/{SAM_REVISION}/"
SAM = Weight("sam21_hiera_small/model.safetensors", _SAM_URL + "model.safetensors",
             184305280, "0a4067b11ce1e23d5229203f11c718a823060d15a4b23fa2372a7d4b77cbbc60")
LAMA = Weight("big-lama.pt", "https://github.com/Sanster/models/releases/download/add_big_lama/big-lama.pt",
              205669692, "344c77bbcb158f17dd143070d1e789f38a66c04202311ae3a258ef66667a9ea9")
ESRGAN = Weight("RealESRGAN_x2plus.pth", "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.1/RealESRGAN_x2plus.pth",
                67061725, "49fafd45f8fd7aa8d31ab2a22d14d91b536c34494a5cfe31eb5d89c2fa266abb")


def ensure_sam():
    with _INSTALL:
        directory = SAM.ensure().parent
        # Only Sam2Model is used. Refresh any unpinned legacy config once.
        config = directory / "config.json"
        marker = directory / ".config-revision"
        if (not config.is_file() or config.is_symlink() or not marker.is_file()
                or marker.read_bytes() != SAM_REVISION.encode()):
            _fetch(_SAM_URL + "config.json", config,
                   lambda p: isinstance(json.loads(p.read_bytes()), dict), 2 ** 20)
            marker.unlink(missing_ok=True)
            marker.write_text(SAM_REVISION)
        return directory
