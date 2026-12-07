# NOTICE — Hailuo H3 draft add-on download sources

Hailuo H3 **Ultra-fast draft** (`512×288`) and **Fast draft** (`640×384`) use
two third-party files downloaded directly to your Mac when you install the draft
add-on. Both files are derivatives of **MiniMax H3**, and Phosphene gates their
installation and use behind the **MiniMax H3 Community License Agreement**
(licence date: August 2, 2026) already shown in the app before Hailuo H3 or its
adapters can be downloaded or run. Read the full agreement at
<https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/LICENSE> before use.

## Attribution

| | |
|---|---|
| Original base model | **MiniMax H3 (Hailuo H3)** |
| Base model licensor | **MiniMax (Nanonoble Pte. Ltd.)** |
| Upstream base source | <https://huggingface.co/MiniMaxAI/MiniMax-H3> |
| Draft adapter publisher | **Lakonik** — <https://huggingface.co/Lakonik/pi-H3> |
| Draft adapter credit line | `pi-H3 1.5 two-step adapter by Lakonik (piFlow); powered by MiniMax H3` (legacy 1.0 installs: `pi-H3 two-step adapter by Lakonik (piFlow); powered by MiniMax H3`) |
| Time-table source publisher | **multimodalart** — <https://huggingface.co/multimodalart/MiniMax-H3-Pruned> |
| Time-table credit line | Derived from `multimodalart/MiniMax-H3-Pruned` (powered by MiniMax H3); for any publisher-specific credit text, see the publisher's page at <https://huggingface.co/multimodalart/MiniMax-H3-Pruned> |
| Phosphene | <https://github.com/mrbizarro/Phosphene> |

Required upstream notice (MiniMax H3 Community License Agreement, Section III.4):

> MiniMax H3 is licensed under the MiniMax H3 Community License Agreement,
> Copyright © 2026 MiniMax. All Rights Reserved.

## What each downloaded file is used for (and what Phosphene does with it)

Phosphene does **not** host or redistribute either file. Your Mac fetches both
directly from their publishers on Hugging Face at pinned revisions, verifies
their SHA-256 checksums, and stores them locally under `models/h3-drafts/`.

1. **Two-step draft adapter and pixel decoder (`Lakonik/pi-H3`).**
   - **File (1.5, active):** `pi_h3_1_5_2step_dwd_adapter/diffusion_pytorch_model.safetensors`
     at pinned revision `dc5e89e06d898f014f705e6b1108fa5b25f3b396`
     (3,806,541,560 bytes, saved locally as `ph-5c01ab04dd17.safetensors`).
   - **File (legacy 1.0, kept only for existing installs until upgraded):**
     `pi_h3_2step_dwd_adapter.safetensors` at pinned revision
     `4a864589b0fac3d14768f932c930c4dcf1a17b56` (3,806,541,560 bytes).
   - **Plain-English purpose:** A two-step adapter and its built-in pixel
     decoder that run on top of your installed Hailuo H3 base model to generate
     5-second Ultra-fast draft (`512×288`) and Fast draft (`640×384`) clips.
   - **Changes:** None. Phosphene saves the downloaded bytes unmodified after
     verifying exact size and SHA-256.

2. **Rank-8 time curve table (`multimodalart/MiniMax-H3-Pruned`).**
   - **File:** `transformer/diffusion_pytorch_model-00001-of-00014.safetensors`
     at pinned revision `1a0ef5e65b639e84af81d883817968532180e9c7`.
   - **Plain-English purpose:** Provides the small 32,800-byte lookup table
     (`time_embedder.table`, shape `1025 × 8`, float32) that supplies the
     timestep curve expected by the draft adapter's per-block modulation layers.
   - **Changes:** Phosphene does not download the full shard; it reads only the
     `time_embedder.table` tensor by HTTP byte range, verifies its SHA-256
     checksum, and writes that unchanged tensor into a local `.npz` file
     (`pih3_time_table.npz`).

## Terms passed on to you

- **MiniMax H3 base & Model Derivatives:** Both downloaded sources are treated
  as MiniMax H3 Model Derivatives and are gated in Phosphene by the **MiniMax H3
  Community License Agreement** (August 2, 2026; full text at
  <https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/LICENSE>). By accepting
  that licence in the app and using Hailuo H3 or its draft add-on, you agree to
  its terms and Acceptable Use Policy (Exhibit A), including:
  - No unauthorized impersonation, harm to minors, election disinformation,
    harassment, or military use.
  - Clearly and prominently label content as machine-generated when posting it
    publicly.
  - Do not use MiniMax H3 or its outputs to improve AI models other than
    MiniMax H3 or its Model Derivatives.
  - Report suspected misuse of H3 outputs made with Phosphene using the app's
    misuse-report link (`support@phosphene.video`).
- **Publisher-specific repository terms (`Lakonik/pi-H3`):** Listed in
  Phosphene under the MiniMax H3 Community License Agreement. For any additional
  publisher-specific notices, model-card notes, or terms on the repository, see
  the publisher's page at <https://huggingface.co/Lakonik/pi-H3>.
- **Publisher-specific repository terms (`multimodalart/MiniMax-H3-Pruned`):**
  Listed in Phosphene under the MiniMax H3 Community License Agreement. For any
  additional publisher-specific notices, model-card notes, or terms on the
  repository, see the publisher's page at
  <https://huggingface.co/multimodalart/MiniMax-H3-Pruned>.

## Territory and commercial revenue limits

- **Excluded Territories:** The MiniMax H3 Community License Agreement applies
  only within its **Applicable Territory** and does **not** cover use of MiniMax
  H3, its Model Derivatives, or their outputs in the **European Union, United
  Kingdom, South Korea, or United States**. Phosphene does not check your
  location. Contact MiniMax about a licence for those regions.
- **Commercial revenue threshold (Section IV.1):** If your commercial products
  and services generate more than **US $20,000,000** in yearly revenue, you must
  obtain prior written authorization from MiniMax (`api@minimax.io`).
- **UI display (Section IV.2):** Commercial products or services using MiniMax
  H3 or MiniMax H3 Works must prominently display **MiniMax H3** in the user
  interface.

## Phosphene's own contribution

The draft download/checksum code (`h3_drafts.py`), the runner wrapper
(`scripts/h3_drafts_run.py`), and the clean-room MLX adapter loader and pixel
decoder (`scripts/h3_drafts_lib/pih3_adapter.py`,
`scripts/h3_drafts_lib/dwd_head.py`) are Phosphene's own work and are covered by
Phosphene's licence. Nothing in Phosphene's licence modifies, waives, or
replaces the MiniMax H3 Community License Agreement or any publisher terms
governing the downloaded model files, which prevail in the event of any
conflict.
