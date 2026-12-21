# Image Studio 2.0 Local Tool Notices

Phosphene Image Studio 2.0 uses only permissive, commercially safe open-source
models and native macOS system frameworks for its official local tools.
Phosphene does not re-host third-party model weights; optional weights are
downloaded directly from their upstream Hugging Face / GitHub releases by the
user on demand.

## 1. Apple Vision Framework (macOS System Framework)
- Used on macOS 14+ via `VNGenerateForegroundInstanceMaskRequest` for instant
  on-device subject selection, background removal, and foreground instance
  splitting on Apple Silicon's Neural Engine.
- Part of macOS; no third-party model weights are bundled or downloaded.

## 2. Meta SAM 2.1 (`facebook/sam2.1-hiera-small`)
- Upstream: https://huggingface.co/facebook/sam2.1-hiera-small
- Code & weights license: **Apache-2.0** (Meta Platforms, Inc.).
- Loaded directly through Hugging Face `transformers` (`Sam2Model`) on Apple
  Silicon MPS without any AGPL/GPL wrapper packages.

## 3. Real-ESRGAN (`RealESRGAN_x2plus`)
- Upstream: https://github.com/xinntao/Real-ESRGAN
- Code & weights license: **BSD-3-Clause** (Xintao Wang et al.).
- Executed through Phosphene's original PyTorch/MPS tiled RRDBNet
  implementation (`scripts/image_upscale.py`).

## 4. LaMa (`big-lama`) Large-Mask Background Inpainting
- Upstream: https://github.com/advimman/lama (Samsung AI Center Moscow)
- Code & weights license: **Apache-2.0**.
- The downloaded file is [Sanster's TorchScript export of Samsung's big-lama](https://github.com/Sanster/models/releases/download/add_big_lama/big-lama.pt).
  Its SHA-256 is `344c77bbcb158f17dd143070d1e789f38a66c04202311ae3a258ef66667a9ea9`.
- Executed locally via PyTorch TorchScript on Apple Silicon MPS
  (`scripts/image_inpaint.py`) for Split Layers background rendering and
  1-click Erase Object.

## 5. Ming-Image-0.2-Design-Layer (`inclusionAI/Ming-Image-0.2-Design-Layer`)
- Upstream: https://huggingface.co/inclusionAI/Ming-Image-0.2-Design-Layer
- Model & weights license: **MIT License** (inclusionAI / Ant Group).
- Optional multi-layer RGBA decomposition engine compatible with Apple Silicon
  MLX.

## Acknowledgments & Workflow Inspiration
- **Split Layers workflow inspiration:** Credit to **Cocktail Peanut**
  ([@cocktailpeanut](https://github.com/cocktailpeanut), creator of Pinokio) for
  inspiring the Mac editable layer-separation workflow (splitting a single image
  into movable RGBA foreground layers and a cleanly reconstructed background).
  Phosphene's implementation is original code built natively on Apple Vision ANE,
  Apache-2.0 LaMa MPS, and Apache-2.0 SAM 2.1 MPS.

