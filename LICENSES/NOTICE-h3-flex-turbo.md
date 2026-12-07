# NOTICE — Hailuo H3 Flex Turbo add-on download source

Hailuo H3 **Faster Flex Turbo** and the **Fast · exact** / **Fast** options in
**Hailuo H3 Remake** share one third-party LoRA weight file downloaded directly
to your Mac when you install the add-on. It is a derivative of **MiniMax H3**,
and Phosphene gates its installation and use behind the **MiniMax H3 Community
License Agreement** (licence date: August 2, 2026) already shown in the app
before Hailuo H3 or its adapters can be downloaded or run. Read the full
agreement at <https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/LICENSE>
before use.

## Attribution

| | |
|---|---|
| Original base model | **MiniMax H3 (Hailuo H3)** |
| Base model licensor | **MiniMax (Nanonoble Pte. Ltd.)** |
| Upstream base source | <https://huggingface.co/MiniMaxAI/MiniMax-H3> |
| Flex Turbo LoRA publisher | **akhaliq** — <https://huggingface.co/akhaliq/Pika-H3-Flex-Turbo-LoRA> |
| Flex Turbo credit line | `H3 Flex Turbo: Pika H3 Flex Turbo LoRA by akhaliq, fusing Pika H3 Flex (Pika Labs) with LightX2V's MiniMax-H3 Turbo distill, running natively on Apple Silicon (MLX) in Phosphene. Powered by MiniMax H3. Weights: MiniMax H3 Community License.` |
| Upstream components credited on disk | **Pika Labs** (Pika H3 Flex) and **LightX2V** (MiniMax-H3 Turbo distill) — for upstream repository links, model-card notes, or individual author terms, see the publisher's page at <https://huggingface.co/akhaliq/Pika-H3-Flex-Turbo-LoRA> |
| Phosphene | <https://github.com/mrbizarro/Phosphene> |

Required upstream notice (MiniMax H3 Community License Agreement, Section III.4):

> MiniMax H3 is licensed under the MiniMax H3 Community License Agreement,
> Copyright © 2026 MiniMax. All Rights Reserved.

## What the downloaded file is used for (and what Phosphene does with it)

Phosphene does **not** host or redistribute this weight file. Your Mac fetches
it directly from its publisher on Hugging Face at a pinned revision, verifies
its exact byte size and SHA-256 checksum, and stores it locally under the
Hailuo H3 Flex adapter folder.

1. **Flex Turbo LoRA (`akhaliq/Pika-H3-Flex-Turbo-LoRA`).**
   - **File:** `pika_h3_flex_turbo_4step_fl2va_lite_r32.safetensors`
     at pinned revision `dcacd93a50f714ba1cd61c7ca2cc5f65e9a1ec60`
     (310,189,392 bytes; SHA-256
     `7c60a2ff31f7f56c1f59020c2441fa0532c7b3fd8a510fbd0f806327021f5367`; saved
     locally as `pika_h3_flex_turbo4_fl2va_lite_r32.safetensors`).
   - **Plain-English purpose:** A 4-forward LoRA add-on that runs on top of your
     installed Hailuo H3 model for **Faster Flex Turbo** 5-second clips and,
     after a local tensor layout conversion, as the shared companion adapter for
     **Hailuo H3 Remake** **Fast · exact** and **Fast**.
   - **Changes:** For Faster Flex Turbo, none — Phosphene saves the downloaded
     bytes unmodified after verifying exact size and SHA-256. For Hailuo H3
     Remake Fast / Fast · exact, `scripts/h3_remake_layout.py` writes a local
     layout-converted copy (`h3_remake_companion.safetensors`, SHA-256
     `59312a81f016a971c72704268ff865f4bcf0ca01b12b84931029ef79f8672313`) on your
     Mac from that same verified download so the Remake runner can load it
     directly; the weights are not re-hosted or redistributed.

## Terms passed on to you

- **MiniMax H3 base & Model Derivatives:** This downloaded LoRA is treated as a
  MiniMax H3 Model Derivative and is gated in Phosphene by the **MiniMax H3
  Community License Agreement** (August 2, 2026; full text at
  <https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/LICENSE>). By accepting
  that licence in the app and using Hailuo H3, Faster Flex Turbo, or Hailuo H3
  Remake, you agree to its terms and Acceptable Use Policy (Exhibit A),
  including:
  - No unauthorized impersonation, harm to minors, election disinformation,
    harassment, or military use.
  - Clearly and prominently label content as machine-generated when posting it
    publicly.
  - Do not use MiniMax H3 or its outputs to improve AI models other than
    MiniMax H3 or its Model Derivatives.
  - Report suspected misuse of H3 outputs made with Phosphene using the app's
    misuse-report link (`support@phosphene.video`).
- **Publisher-specific repository terms (`akhaliq/Pika-H3-Flex-Turbo-LoRA`):**
  Listed in Phosphene under the MiniMax H3 Community License Agreement. For any
  repository-level licence file, model-card notes, copyright holder details, or
  additional publisher terms (including any separate Pika Labs or LightX2V
  notices not carried on disk), see the publisher's page at
  <https://huggingface.co/akhaliq/Pika-H3-Flex-Turbo-LoRA>.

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

The download/checksum code (`mlx_ltx_panel.py`), the Remake integration
(`h3_remake.py`, `panel/h3_remake_jobs.py`), and the local layout converter
(`scripts/h3_remake_layout.py`) are Phosphene's own work and are covered by
Phosphene's licence. Nothing in Phosphene's licence modifies, waives, or
replaces the MiniMax H3 Community License Agreement or any publisher terms
governing the downloaded model file, which prevail in the event of any conflict.
