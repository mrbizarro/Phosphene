# Phosphene Image Studio 2.0 — User & Feature Guide

Image Studio 2.0 turns Phosphene's **Images** tab into a canvas-first local creative studio for Apple Silicon — combining universal multi-layer compositing, 1-click subject separation, SAM 2.1 click-anything selection, Pin-to-Layer quick edits, Brush Mask inpaint/erase, Drag-Edge outpaint, non-destructive branching Projects, and 1-click **Animate → Video** handoff.

Everything runs **100% locally on your Mac** with zero cloud subscriptions or telemetry.

---

## 1. Workspace Layout

- **Top Project Bar**:
  - **Projects (`N`)** — Opens the visual Projects Gallery with instant search (titles, prompts, layer names), filters (`All`, `★ Starred`, `Multi-layer`), sort (`Recently edited`, `Newest`, `Name A–Z`), Grid & Compact List views, lazy thumbnails, and retention up to 2,000 projects.
  - **Inline Project Title** — Click to rename at any time; displays live layer count & auto-save status.
  - **+ New Project** — Starts a clean canvas without overwriting existing projects.
  - **Fork** — Choose **Fork Version** (branches inside the current project's History tree) or **Fork as New Project** (clones the current layered canvas into a standalone project).
  - **Save Version** — Captures an explicit version checkpoint with all live layers preserved.
- **Left Rail (References & Layers)** — Drag the right border to resize (`220–440 px`). Manage layers, visibility (`H`), lock (`L`), opacity, blend modes, text formatting, attached references, Cast, Recent Uploads, and auto-extracted Color Palette swatches.
- **Center Interactive Canvas**:
  - Zoom with scroll wheel (`0` Fit · `1` 100%) and pan with `Space + drag`.
  - **Top Floating Tool Pill**: `Move (V)` · `Mask (B)` · `Auto-Select (A)` · `Pin Edit (P)` · `Expand (C)` · `Compare (\)` · `Fit · 100%` · `? Guide`.
  - **1-Click Finishing Bar**: `Cut Out Subject` · `Before / After` · `Remove BG` · `Upscale 2×` · `4K (Pro)` · `Animate → Video` · `Save`.
  - **Floating Prompt & Model Capsule**: Natural-language prompt (`Enter` or `⌘↵` to submit), job-based Model Picker (Official + Community/Unofficial HF MLX Browser), Aspect, Quality (`Draft / Standard / High`), Count, LoRAs, Snapback status, and the quiet `Advanced` popover.
- **Right Rail (Versions & Takes)** — Drag the left border to resize (`220–400 px`). Click any version node in **History & Forks** to restore its exact layer stack, or browse **Takes** (`G` opens full Contact Sheet).

---

## 2. Layers, Alpha Hit-Testing & Menus (`V`)

- **Pixel-Accurate Selection**: Clicking on transparent areas of an RGBA cutout passes straight through to layers underneath. Bounding handles tightly hug the visible pixels of each cutout and display a live layer name tag.
- **Left-Click Floating Quick-Bar**: Selecting any movable layer opens a floating toolbar right next to it with `✂ Cut Out` / `Edit Text`, `Duplicate (⌘D)`, `↑ / ↓ Order`, `⇄ Flip Horizontal`, `⋯ More`, and `✕ Delete (⌫)`.
- **Right-Click / `⋯` Context Menu**: Right-click on the canvas or any layer row (or click `⋯` on the Quick-Bar) to open the full menu. When layers overlap under your cursor, **Select layer here** lists every layer at that point so you can pick buried or smaller layers in one click.
- **Multi-Select**: Hold `⇧ + Click` on the canvas or in the Layers rail to select multiple layers together — move, nudge, duplicate, or delete them as a group. Hold `⌥ + Click` (`Alt+Click`) to cycle through overlapping layers directly.
- **Adjust & Rotate (`Match Scene`)**: Open **Adjust & Rotate ▸** in the left layer inspector to non-destructively rotate any image layer (`-180°`..`+180°`) and tune **Exposure**, **Contrast**, **Color**, and **Warmth**, or click **Match Scene** to auto-match a pasted cutout's brightness and warmth to the background behind it.
- **Full-Resolution Composite Save**: Clicking **Save** on the bottom Finishing Bar exports the complete multi-layer composition (all visible layers, rotations, tone adjustments, alpha transparency, and text) at full native resolution.
- **Undo / Redo**: Full 40-step `⌘Z` / `⇧⌘Z` history across layer moves, resizes, rotations, tone tweaks, deletes, flips, duplicates, locks, visibility changes, and mask strokes.

---

## 3. 1-Click Cut Out Subject & Split Layers

Click **Cut Out Subject** on the bottom Finishing Bar (or **Split** in the Layers rail / context menu):
1. Separates the foreground subject(s) with Apple Vision Neural Engine matting + color decontamination.
2. Reconstructs the background cleanly behind the subject using local Apache-2.0 **LaMa MPS** (optional 1-click **HD Clean BG** upgrades the backdrop further).
3. Switches straight to **Move (`V`)** with the subject selected and ready to drag, resize, flip, or delete.

---

## 4. Auto-Select Anything (`A` — SAM 2.1 MPS)

A natural pin-based selection workflow powered by Meta's Apache-2.0 **SAM 2.1** + Apple Vision ANE:
1. **Click to add `+` pins**: Click any object (hat, lamp, chair). Missed a piece or want the whole person? Just click again on the face, shirt, or sleeve — every left-click adds another green `+` pin and cleanly grows your selection!
2. **Refine or select whole character**:
   - **Click Mode**: `+ Add Pin` *(default)* · `− Remove` *(or Right-click / `⌥+Click`)* · `New` (fresh object). Click any pin dot (or press `⌘Z`) to remove that pin.
   - **✨ Whole Subject**: Instantly selects the entire person/subject in 1 click — and you can STILL drop `+` or `−` pins right on top of `Whole Subject` to add missed details or carve out a hat/prop.
3. **Act immediately**:
   - **`Delete` / `Backspace` (or `Erase ⌫`)**: Actually deletes/erases the selected object with local LaMa neural fill (`⌘Z` undoes!).
   - **`✂ Cut & Move`**: Lifts the selected object onto its own movable RGBA layer + fills the background cleanly + switches straight to Move (`V`).
   - **`Inpaint`** · **`Cutout PNG`** · **`Invert`** · **`Clear (Esc)`**.

---

## 5. Reference Images (`+ Ref`) & Pin-to-Layer Quick Edits (`P`)

- **Prompt Capsule `+ Ref` & Empty State `+ Attach reference…`**: Click **`+ Ref`** next to the Model picker (or drag any photo straight onto the Prompt Capsule) to attach reference photos from **Cast**, **Recent**, or your Mac. Attached references appear as numbered chips directly inside the Prompt Capsule; click any chip to insert `ref 1` into your prompt (automatically translated to `picture 2` when editing an open canvas, or `picture 1` from a blank canvas).
- **Per-Pin Reference (`Pin + Ref`)**: Drop a **Pin (`P`)** anywhere on the canvas, click **`+ Attach Ref (Character / Object)`** right inside the Pin popover to pick a Cast character or upload a photo, and press **Apply (`⌘↵`)**. Phosphene renders that exact character into the pinned spot with SuperRes detail and lifts them onto their own movable RGBA layer automatically.

Drop a Pin anywhere on the canvas, choose **S / M / L** target size, optionally attach a reference photo, describe what to add or change, and press Generate:
- **Automatic Movable Layer**: New additions are lifted cleanly onto their own solid RGBA layer above your untouched background (and below floating text overlays).
- **Auto-SuperRes Detail**: Tied directly to the bottom **Quality** pill:
  - `Draft`: fast native ROI crop (6 steps).
  - `Standard` *(default)*: auto-supersamples faces, people, animals, text, and small pins to `832 px` at full 12 steps (`704 px` / 9 steps for simple props).
  - `High`: full `1024 px` SuperRes at 12 steps for crisp small background faces and fine detail.

---

## 6. Brush Mask (`B`), Erase, Expand (`C`) & Finishing

- **Mask (`B`) & Eraser (`E`)**: Paint with live diameter & feather preview. Hit **Erase Object** for LaMa removal, **Extract Layer** (with SAM 2.1 Smart Snap), or type a prompt to inpaint with **Universal Snapback + CIE-Lab Color Calibration** (zero drift on untouched pixels).
- **Expand (`C`)**: Drag edge handles or click `→ 16:9`, `→ 9:16`, or `+25% All` to outpaint seamlessly.
- **Upscale 2×**: Fast local Real-ESRGAN MPS upscaling (BSD-3, Free).
- **Animate → Video**: Sends your active canvas composition straight into Phosphene Video with sound.
- **PNG Metadata Recall**: Drop any Phosphene PNG onto the canvas to reload its prompt, seed, and settings or add it as a layer.

---

## 7. Keyboard Shortcuts

| Category | Shortcut | Action |
|---|---|---|
| **Tools** | `V` / `A` / `B` / `E` / `P` / `C` | Move · Auto-Select · Brush · Eraser · Pin Edit · Expand |
| **Tools** | `T` | Add Text Layer |
| **Layers** | `⌫` / `Delete` | Delete selected layer(s) or clear active mask / pin |
| **Layers** | `⌘Z` / `⇧⌘Z` | Undo / Redo (layers & brush strokes) |
| **Layers** | `⌘D` | Duplicate selected layer(s) |
| **Layers** | `Arrows` / `⇧+Arrows` | Nudge selected layer(s) 2 px / 12 px |
| **Layers** | `⌘]` / `⌘[` | Bring Forward / Send Backward (`⇧` for Front / Back) |
| **Layers** | `H` / `L` | Hide / Show · Lock / Unlock selected layer |
| **Selection** | `⇧+Click` / `⌥+Click` | Move: Multi-select / Cycle layers underneath · Auto-Select: Add / Exclude |
| **Menus** | `Right-Click` (or `⋯`) | Full Layer & Canvas Context Menu (with *Select layer here*) |
| **View** | `\` (hold) | Peek Original (Before / After) |
| **View** | `Space + Drag` / `0` / `1` | Pan canvas · Fit · 100% Zoom |
| **View** | `[` / `]` / `G` | Toggle Left / Right rails · Contact Sheet |
| **General** | `⌘C` / `⌘V` / `⌘↵` / `Esc` / `?` | Copy / Paste Canvas · Generate · Deselect · Interactive Guide |

---

## 8. Attribution

The 1-click **Split Layers** workflow (separating foreground subjects onto movable RGBA layers plus a cleanly reconstructed background on Apple Silicon) was inspired by [@cocktailpeanut](https://github.com/cocktailpeanut) (Pinokio)'s Mac layer-separation demos, and is implemented natively in Phosphene with Apple Vision ANE, Apache-2.0 LaMa MPS, and Apache-2.0 SAM 2.1.
