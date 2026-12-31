# Images Beta

The **Images Beta** tab is a canvas-first local creative studio for Apple Silicon. Every generation, cutout, text title, photo collage, and Pin-to-Layer edit lives in one non-destructive multi-layer project — across **every** modern image model — and hands off to **Animate → Video** with sound in one click.

Press **`?`** (or click **? Guide** in the top canvas toolbar) anytime inside Images Beta for the interactive visual guide and shortcut cheat sheet.

## Workspace overview {#studio-layout}

Images Beta is organized into three calm zones plus a top Project Bar:

1. **Top Project Bar** — Click **Projects** to search, filter (`All`, `Starred`, `Multi-layer`), sort, or switch between up to 2,000 saved layered projects. Rename the current project inline, click **+ New Project** for a blank canvas, use **Fork** to branch a version inside the same project or clone it into a brand-new standalone project, or click **Save Version** for a checkpoint that stays exactly as it is: whatever you change afterwards is the next version. Every layer move and edit auto-saves cleanly.
2. **Left Rail (References & Layers)** — Manage your layer stack (drag-resizable rail), toggle visibility (`H`) or lock (`L`), adjust opacity & blend mode, add **+ Text** or **+ Photo**, attach reference photos, or pull stills from **Cast**, **Recent**, and extracted **Palette** swatches.
3. **Center Interactive Canvas** — Smooth zoom (scroll wheel, `0` Fit, `1` 100%), pan (`Space + drag`), floating top tool pill (`Move`, `Mask`, `Magic Eraser`, `Auto-Select`, `Pin Edit`, `Expand`, `Compare`, `? Guide`), the bar under the picture (`Cut Out`, `Compare`, `Remove BG`, `2× HD`, `4K HD`, `Animate`, `Save`, `PSD`), and the bottom Prompt & Model capsule.
4. **Right Rail (Versions & Takes)** — Non-destructive **History & Forks** tree where every node remembers its full editable layer stack (click any earlier version to restore or branch), plus your **Takes** contact strip (`G` for full Contact Sheet lightbox).

## Selecting, moving & arranging layers {#layers-move}

Switch to **Move (`V`)** (the default tool):

- **Alpha-aware click selection** — Clicking on transparent pixels around a cutout (like a character or lifted Pin layer) passes straight through to the layer underneath. Selection handles tightly hug the visible pixels of each cutout and show the layer's name tag.
- **On-Canvas Spin / Rotate Handle** — Grab the circular rotate handle floating above any selected image or text layer to spin it live on the canvas with a real-time degree HUD. Hold **`⇧`** (`Shift`) to snap in 15° steps, feel the magnetic snap at 0° / ±90° / ±180°, or **double-click** the handle to reset back to `0°`.
- **Figma Smart Alignment Guides** — Dragging a layer snaps cleanly to the canvas center and sibling layer edges with magenta-cyan alignment guides (hold **`⌥`** / `Alt` while dragging to bypass snap).
- **Click a layer** — A small bar opens beside it with **Remove BG** (or **Edit Text**), **Duplicate (`⌘D`)**, **Bring Forward / Send Backward (`⌘]` / `⌘[`)**, **Flip Horizontal**, **⋯ More** and **Delete (`⌫`)**.
- **Right-click / `⋯` Context Menu** — Right-click anywhere on the canvas or on a layer row in the left rail (or click **`⋯`** on the floating bar) to access every layer option. When multiple layers overlap at your cursor, a **Select layer here** section lists every layer underneath so you can pick even a tiny buried photo in one click. You can also **`⌥ + Click`** (`Alt+Click`) to cycle through overlapping layers directly on the canvas.
- **Multi-select (multiple frames/layers)** — Hold **`⇧ + Click`** (`Shift+Click`) on the canvas or in the Layers list to select multiple layers at once, then drag, nudge with Arrow keys, duplicate (`⌘D`), or delete (`⌫`) them together.
- **Adjust & Rotate (`Match Scene`)** — Open **Adjust & Rotate ▸** in the left layer inspector to non-destructively rotate any image layer (`-180°` to `+180°`) and fine-tune **Exposure**, **Contrast**, **Color**, and **Warmth** — or click **Match Scene** to auto-match a pasted cutout's brightness and color temperature to the background behind it.
- **Full Composite Save, 4K SeedVR2 & Layered Photoshop (`.psd`) Export** — Click **Save** for a full-resolution PNG composite, **4K SeedVR2** for detail-restoring 4K upscaling, or **PSD** to export a true multi-layer Adobe Photoshop `.psd` file with every layer, position, opacity, visibility and blend mode intact.
- **Full Undo / Redo** — Press **↶ ↷** above the picture, or **`⌘Z`** and **`⇧⌘Z`**, to take back or bring back layer moves, resizes, rotations, tone tweaks, deletes, flips, reorders, and mask strokes (40-step history).

## Cut people out of a photo {#cut-out-subject}

Press **✂ Cut Out** under the picture (or **Split** in the Layers rail).

- **Everybody gets a layer of their own**, with every strand of hair, their hat or crown, and what they hold. People at the edge of the photo, in the background, seen from behind, or standing small in a wide photo are found too. Their mirror image on ice or a wet floor goes with them.
- **What was behind them is filled in at once**, softly, by a small helper on your Mac. For a sharper place, click **HD Clean BG** in the left layer inspector.
- You are in **Move (`V`)** right away: drag them, make them larger or smaller, flip or delete them.

[[studio:cinema]]
## 3D Director (Phosphene Pro, beta) {#cinema-stage}

With Phosphene Pro, one photo becomes a room you can look around in, and the people in it turn, walk and look where you want. You place the camera like on a film set, and turn a shot into a clip. It is new and complex, so it is a beta, and it is made for Macs with 24 GB of memory or more. See [3D Director](#docs/cinema-stage).
[[/studio:cinema]]

## Auto-Select anything (SAM 2.1) {#auto-select}

Switch to **Auto-Select (`A`)** to select *any* object in the picture — a lamp, chair, cup, jacket, goose, or person — using Meta's Apache-2.0 **SAM 2.1** locally on Apple Silicon:

1. **Click to add `+` pins** — Click any object directly on the canvas (like a hat or lamp). Missed a piece, or want the rest of a person? Just **click again** on his face, shirt, or cuff — every left-click adds another green **`+` pin** and grows your selection cleanly!
2. **Refine or grab the whole person in 1 click** —
   - **`✨ Whole Subject`** — Instantly selects the entire main person/subject in one click. You can STILL drop `+` or `−` pins right on top of `Whole Subject` to add missed tips or carve out a hat/prop without losing your selection.
   - **Right-click** (or **`⌥ + Click`** / **`− Remove`**) — Drops a red **`−` pin** to exclude an unwanted area.
   - **Click any pin dot** (or press **`⌘Z`**) — Removes that pin immediately.
   - **Clear (`Esc`)** — Clears the highlight without modifying the image.
3. **Act on your selection** —
   - **`Delete` / `Backspace` (or `Erase ⌫`)** — Actually **deletes/erases** the selected object from the image with local LaMa neural fill (press `⌘Z` to undo!).
   - **`✂ Cut & Move`** — Lifts the selected object onto its own movable RGBA layer, fills the hole behind it cleanly with LaMa, and switches straight to Move (`V`) so you can drag it immediately.
   - **`Inpaint`** — Keeps the mask active and focuses the prompt box so you can describe what should replace it.
   - **`Cutout PNG`** — Saves the selection as a true transparent RGBA PNG.

## Reference images & Pin + Ref (`+ Ref`) {#studio-references}

Attach character, outfit, prop, or location photos directly from the bottom Prompt Capsule or the Empty State:

- **From the Prompt Capsule** — Click **`+ Ref`** (next to the Model picker) or drag any photo directly onto the Prompt Capsule to attach it from **Cast**, **Recent**, or your Mac. On a blank canvas, click **`+ Attach reference…`** right under the headline.
- **Zero mental math (`ref 1` → exact picture index)** — Attached references appear as numbered chips directly above the prompt box (`Ref 1`, or `Ref 1 · Pic 2` when editing an open canvas). Click any chip to insert `ref 1` into your prompt — Phosphene translates `ref 1` / `@ref 1` automatically into the exact picture slot for Ideogram 4.6, FLUX 3 Klein, and Reference Edit (Qwen).
- **Per-Pin Reference (`Pin + Ref`)** — Drop a **Pin (`P`)** on any exact spot in a scene (like an empty chair or doorway) and click **`+ Attach Ref (Character / Object)`** right inside the Pin card to pick a Cast member or upload a photo. Phosphene places that exact character at the pinned spot — matching the scene's lighting, scale, and shadows — and lifts them onto their own movable RGBA layer automatically.

## Pin-to-Layer quick edits (`P`) {#pin-edit}

Drop a Pin without brushing a mask:

1. Press **`P`** (or click **Pin Edit**) and click anywhere on the canvas.
2. Pick the target size ring (**S**, **M**, or **L**), describe what to add or change (for example, *"a photorealistic goose wearing a tiny bow tie"* or *"make this jacket red leather"*), and press **Generate (`⌘↵`)**.
3. **Automatic movable layer** — Additions are generated cleanly in context, blended with CIE-Lab color calibration, and automatically lifted onto their own movable RGBA layer above your untouched background so you can reposition or delete them anytime.
4. **Auto-SuperRes detail via Quality pill** — Small background pins (especially faces, people, animals, or text) automatically supersample according to the bottom **Quality** pill:
   - **Draft**: fast native crop (6 steps) for quick placement tests.
   - **Standard** *(default)*: auto-supersamples faces/people/small pins to `832 px` at full 12 steps (`704 px` / 9 steps for simple props).
   - **High**: full `1024 px` SuperRes at 12 steps for crisp background faces and fine detail.

## Brush Mask, Erase & Expand Frame {#mask-expand}

- **1-Stroke Magic Eraser (`X`)** — Press **`X`** (or click **Magic Eraser** in the top canvas toolbar), paint a single stroke over any stray wire, blemish, person, or prop on the active layer, and lift your mouse — local Apache-2.0 LaMa neural inpaint removes it automatically in under a second (`⌘Z` to undo).
- **Mask (`B`) & Eraser (`E`)** — Paint directly over any area with adjustable **Size** and **Feather**. Click **Erase Object** for instant local LaMa removal, **Extract Layer** to smart-snap & lift the painted object onto its own layer, or write a prompt and press **Generate (`⌘↵`)** to inpaint with Universal Snapback & CIE-Lab color calibration so untouched pixels never drift. The picture keeps its size, and something new that is larger than the spot you painted, such as a boat, comes whole.
- **Shape** — An opened picture brings its own shape, and a change keeps it, also for an upright photo. Pick another one with the shape button next to the model (**16:9**, **4:5**, **1:1** and so on) to have the whole picture drawn anew in that shape.
- **Expand (`C`)** — Drag any of the four edge handles (or click **→ 16:9**, **→ 21:9**, **→ 9:16**, **+25% All**) and press **Generate** to draw the place on beyond the original frame. No words are needed; write some only for something special in the new part. Only the place is drawn: whatever stands on it as a layer stays where it is.
- **Before / After (`\`)** — Click **Before / After** for an interactive split wipe, or **hold `\`** anytime to peek at the original image.
- **PNG Metadata Recall** — Drop any Phosphene-generated PNG onto the canvas to either recall its original prompt, model, and seed, or add it directly as a new layer.

## Community / Unofficial MLX Models {#community-models}

Inside the bottom **Model** picker, switch to the **Community (HF)** tab to search third-party MLX image models on Hugging Face. After acknowledging the third-party non-endorsement notice, you can test unofficial community MLX ports directly inside the same Images Beta canvas.

## Images Beta keyboard shortcuts {#studio-shortcuts}

[[shortcuts:image-studio]]

---

## Choosing an official model {#engines}

Below is the reference for every official built-in image model (pick by creative job inside the bottom **Model** picker):

| Model | Use it for | Versions (under the prompt) |
|---|---|---|
| **FLUX.2 [klein]** | pictures from words, edits from your photos; a ~4.3 GB first download. The default | one |
| **FLUX 3 Klein** | sharper pictures from words or references | Q8, Q6, Q4, each at Standard or Base Quality |
| **Reference Edit** | changing a picture you give it: a background, an outfit, several references combined | Fast (4 steps, about 1:20), Standard (8 steps, about 2:05, no LoRA), Quality (40 steps, about 3:50, for final renders) |
| **Ideogram 4** | text in the image, placed where you want it, with an optional reference | one |
| **Ideogram 4.6 Dev** | pictures from words with clean, exact text, edits that keep the rest of the picture, up to 4 pictures combined, the Canvas; Free | Standard (1 MP), High (2 MP), 4K (up to 16 MP) |
| **P-H3-Image** | big photographs, film frames and posters from text, words spelled right; about 2.5 min at 4 MP | Draft, Standard, High |
| **MiniMax-H3-Image** | detailed pictures from a long, descriptive prompt, 4 to 16 megapixels, and edits of your pictures; preview | Draft (4 MP), Standard (8 MP), High (16 MP) |
| **Ming-Image 0.2 Design** | web UI layouts, posters, sharp typography, picture editing and transparent RGBA PNGs; MIT licence; preview | Standard (1 MP), High (4 MP) |

The model's versions sit in **Version**, under the prompt; a model with one version just names it there. Phosphene remembers the version you last used for each model.

The pill next to **Version** says whether that version is downloaded. A version that needs more memory than this Mac has is greyed out and labelled *needs a N GB Mac*; a model none of whose versions fit is dimmed in the **Model** menu with the memory it needs.

On Macs with 16 GB of memory or less, **Auto** uses FLUX.2 [klein] 4B at 4-bit for a render without references if the engine chosen in Settings needs a bigger Mac; your Settings stay the same. Renders with reference images keep the Settings engine because Klein does not use references. If that engine cannot fit, remove the references so Auto can use Klein, or choose a lighter engine in Settings.

## Reference images {#references}

Reference Edit needs at least one picture: drop it into **Primary**, and up to two more into the **Multi-ref** slots (or click one from *Recent uploads*). With two or more, name them in the prompt — *the jacket from reference 1 and the street from reference 2*.

Then set **Aspect** (16:9 1280×720 by default, down to smaller, faster sizes), **Candidates (n)** — 1 to 8 images per run — and **Seed**, and press **Generate** ([[sc:prompt.generate]] from the prompt).

## Ideogram 4 — words on the picture {#ideogram}

The first render shows Ideogram 4's licence screen (non-commercial use only). After you accept, it downloads about 28 GB, once.

- **Simple** — a plain prompt. **Layout** — the visual canvas (below).
- **Render**: **Design** (illustration, graphic) or **Photographic** (camera realism).
- **Quality**: Default (20 steps), Turbo (12, faster), Quality (48, slower). **⚡ Fast mode** is lighter on memory for M1/M2 and smaller Macs.
- **Use reference** appears when a reference is loaded: Ideogram redraws it from a description rather than copying pixels. Leave it off and the reference is ignored — the panel warns you.
- **Image palette** sets up to 16 colours.

### The Layout canvas {#layout}

1. Choose **Layout**. Drag on the frame to draw a box, or use **Insert text** / **Insert object**. **Examples…** loads a poster, logo, label or meme layout.
2. With a box selected, set its **Region** (Text or Object), the **Text (literal words)** to render, an optional description, a **Style**, **Align** and **Color**.
3. Boxes snap to thirds, the centre and each other while **Snap** is on.

Keys on the canvas, with a box selected:

[[shortcuts:canvas]]

A Layout render needs at least one box.

## FLUX 3 Klein

Choose **FLUX 3 Klein** under **Model** and **FLUX 3 Q8 / Standard** in **Version** to make an image from text, or add reference images to edit them. Describe the complete scene you want. Standard uses 16 steps. **Base Quality** uses a separate model at 50 steps and takes longer.

Q8 is the recommended quality. Q6 uses less memory; Q4 supports 24 GB Macs with a small image size and one reference. 32 GB or more is recommended. The first run downloads about 9.9 GB for Q8, 7.6 GB for Q6 or 5.3 GB for Q4, plus the image engine. Stop cancels setup or rendering; a later run resumes downloads. After that, an image takes about 50 seconds on an M4 Max with 64 GB.

The model uses the FLUX Kommunity License, separate from the app's MIT licence. Read and accept it on first use. Commercial output generation is permitted for users below USD 5 million gross annualized revenue including affiliates, subject to the full terms. Review images before sharing them and make any legally required AI disclosures.

Your images appear in the gallery. Choose **Animate** to send one to image-to-video. FLUX.1 and Qwen LoRAs cannot be used with this model.

## P-H3-Image — large images from text, on MiniMax H3 {#p-h3-image}

P-H3-Image is Pruna AI's image model, built on MiniMax H3, the same model behind Hailuo H3 video. It makes one picture from a text prompt in 8 steps, with nothing to tune. It is strongest at photographs, film frames, crowds and posters whose quoted words must be spelled exactly. Hands and very small faces in the background can still go wrong. It does not use reference images yet: anything in the slots is ignored.

Choose **P-H3-Image** under **Model**, then a size in **Version**:

| Choice | Size | Time on an M4 Max, 64 GB |
|---|---|---|
| **P-H3-Image** (Standard) | 4 megapixels, e.g. 2368×1760 | about 2.5 min |
| **P-H3-Image Draft** | 2 megapixels | about 1.3 min |
| **P-H3-Image High** | 8 megapixels, e.g. 3360×2496 | about 5 min |

**Aspect** sets the shape; the size comes from the choice. It needs about 26 GB of free memory, so a Mac with 48 GB or more.

**First use.** It runs on the Hailuo H3 video pack, so install Hailuo H3 first. Then the chip next to **Version** reads *download ~18 GB*: click it. Phosphene shows the MiniMax H3 licence, then downloads P-H3-Image's own parts (adapter, text encoder, image decoder) once, from Pruna's repository at a pinned version, and checks every file. It needs about 24 GB free on the disk while it prepares, and keeps about 15 GB. The chip says *ready* when it is done. If it reads *update the H3 runner*, update Hailuo H3 first (your weights stay).

*P-H3-Image by Pruna AI, based on MiniMax-H3 by MiniMax, under the MiniMax H3 Community License; its text encoder is based on Qwen3-VL-4B (Apache-2.0). Powered by MiniMax H3. Fetched from Pruna's repository, never re-hosted; the only change made on your Mac is re-arranging the image decoder's tensors for the MLX runner (renamed and re-fused, values unchanged), noted inside the file. MiniMax H3 is licensed under the MiniMax H3 Community License Agreement, Copyright (c) 2026 MiniMax. All Rights Reserved.*

## MiniMax-H3-Image — MiniMax's own image model {#minimax-h3-image}

MiniMax-H3-Image is the image model of the H3 family, made by MiniMax. It makes one picture from a text prompt in 6 steps, with nothing to tune: no guidance setting and no negative prompt. It follows a long, detailed English description of the whole picture best (who, where, light, lens, any quoted words), so write the prompt as a paragraph rather than a list of tags. It is a preview. It also edits pictures you give it: see [Edit a picture](#minimax-h3-image-edit) below.

Choose **MiniMax-H3-Image** under **Model**, then a size in **Version**:

| Choice | Size |
|---|---|
| **Draft** | 4 megapixels, e.g. 2048×2048 |
| **Standard** | 8 megapixels |
| **High** | 16 megapixels, the size it works best at |

**Aspect** sets the shape; the size comes from the choice. A request below 4 megapixels is made on a 4 megapixel canvas and scaled back down, so it costs the same as Draft. The time for each choice is shown in the **Version** list; those are estimates until they have been measured on your Mac, and they follow your own renders after two. It needs a Mac with plenty of memory; Phosphene tells you if yours is too small.

**First use.** It shares the text encoder of the Hailuo H3 video pack, so install Hailuo H3 first. Then the chip next to **Version** reads *download ~66 GB*: click it. Phosphene shows the MiniMax-H3-Image licence, then downloads the original files from MiniMaxAI at a pinned version, checks every file, and converts them on your Mac one piece at a time. It needs about 30 GB free on the disk while it prepares, and keeps about 21 GB. The chip says *ready* when it is done. If it reads *update the H3 runner*, update Hailuo H3 first (your weights stay).

### Edit a picture with MiniMax-H3-Image {#minimax-h3-image-edit}

Drop a picture into **Picture 1** and say what to change: *"Make the clay in Picture 1 bright blue. Keep the hands, the light and the framing the same."* Picture 1 is the one that changes. Say what should stay as well as what should change; the model follows long, plain sentences best.

- **More pictures.** When Picture 1 is filled, another slot appears, up to **Picture 6**. Name them in the prompt: *"Put the hat from Picture 2 on the man in Picture 1."*
- **Shape.** While editing, **Aspect** starts on **Same as picture**: the result keeps the shape of Picture 1. Pick any other shape to reframe it; the model fills the new area.
- **Edit this picture.** On any finished picture, **More**, then **Edit this picture**, opens it here as Picture 1, so you can keep changing it.
- **Time.** Each picture adds to every step. One picture at Draft took about 5 minutes on an M4 Max with 64 GB (text alone takes about 2); the estimate next to **Version** counts your pictures.

Editing is free: one picture, several pictures combined, and changing the shape while editing.

*Powered by MiniMax-H3-Image (MiniMax). Fetched from MiniMaxAI, never re-hosted; the only change made on your Mac is quantising the model to 8 bit and precomputing its timestep tables for the MLX runner, noted inside the files. MiniMax-H3-Image is licensed under the MiniMax-H3-Image Community License Agreement, Copyright (c) 2026 MiniMax. All Rights Reserved.*

## Restyle a picture on Hailuo H3 {#restyle}

Restyle keeps what is in your picture and changes how it is drawn. Choose **Restyle a picture (on MiniMax H3)** under **Model**, drop the photo or drawing into the **Picture to restyle** slot, and name the style in the prompt together with what is in the picture: "A clay figurine of a horse, soft studio light.", "A flat vector icon of a snowy cathedral, teal and orange.", "Retro 16-bit pixel art of a lighthouse at dusk." The result keeps the shape of your picture, at about 1 megapixel, and takes about 2 minutes (measured on an M4 Max 64 GB, 27.6 GB peak; the pre-flight says whether your Mac fits). Bold styles work best: clay, flat vector, pixel art, felt. Soft paintings (watercolour, oil) are hit and miss. Free for everyone, since 5.0.27.

**First use.** It runs on the Hailuo H3 video pack and decodes its pictures with P-H3-Image, so install Hailuo H3 and P-H3-Image first (the chip offers that download). Then the chip next to **Version** reads *download ~300 MB*: click it. Phosphene shows the MiniMax H3 licence, then fetches the Restyle adapter once from Hugging Face at a pinned version and checks it. If it reads *update the H3 runner*, update Hailuo H3 first (your weights stay).

*The Restyle adapter is a community add-on for MiniMax H3 (Apache-2.0), fetched from its Hugging Face repository at a pinned revision, never re-hosted; the only change made on your Mac is re-arranging its tensors for the MLX runner. Powered by MiniMax H3. MiniMax H3 is licensed under the MiniMax H3 Community License Agreement, Copyright (c) 2026 MiniMax. All Rights Reserved.*

## Ming-Image 0.2 Design — posters, UI layouts, editing & transparent RGBA {#ming-design}

Ming-Image 0.2 Design is inclusionAI's open-weight (MIT License) visual-design generation and editing model. It excels at text-heavy layouts, web UI mockups, posters, e-commerce hero visuals, picture editing and isolated subjects with native transparent RGBA PNG output. It renders in 12 steps with nothing to tune (no guidance slider or negative prompt).

- **Text to image:** Choose **Standard** (1 MP) or **High** (4 MP), pick any **Aspect**, and optionally click **Design layout** under the prompt to turn a short idea into a structured layout prompt using Phosphene's local Gemma 3 writer (no external service).
- **Edit a picture:** Drop one photo, poster or graphic into **Picture 1** and describe what to change (change text, add an object, edit a face, restyle, or adjust a scene). **Aspect** defaults to **Same as picture 1** (snapped to the 1 MP edit canvas). Multi-reference stacking is intentionally off for this checkpoint; it takes one picture at a time.
- **Transparent background (RGBA PNG):** Works for text-to-image generation, saving a true 4-channel PNG ready to layer over any background. Turning an existing opaque photo into a transparent cutout does not work reliably on this checkpoint (it awaits the separate Layer checkpoint).

Choose **Ming-Image 0.2 Design** under **Model**, then a size in **Version**:

| Choice | Size (1:1 / 16:9 / 2:3) | Measured time (M4 Max, 64 GB) | Memory |
|---|---|---|---|
| **Standard** | 1 megapixel (1024×1024, 1280×720, 832×1248, 1536×640) | about 70 s text / 2 min edit | 16 GB+ (streams layers automatically on 16 GB Macs) |
| **High** | 4 megapixels (2048×2048, 2560×1440, 1664×2496, 3072×1280) | about 5 minutes (text) | 24 GB+ |

**Faster Ming-Image 0.2 Design (Pro).** With Pro, turn on **Faster** next to **Version** when **Standard** is picked: Standard (1 MP) pictures render about twice as fast with the same sharp, readable text. Measured on an M4 Max with 64 GB: about 43 seconds instead of 96 on dense text layouts. For Macs with 24 GB or more, when enough memory is free (otherwise the picture renders at the usual speed); **High** (4 MP) and picture edits run at the usual speed.

**First use.** Click the download chip next to **Version** (*download ~34 GB*). Phosphene fetches the 18 pinned MLX files plus the vision encoder and VAE encoder slices (verified by SHA-256) directly from Hugging Face (or the China mirror when Hugging Face is unreachable), keeping about 33.9 GB on disk.

*Ming-Image-0.2-Design by inclusionAI (Ant Group), MLX weight conversion by amarck (MIT License; vision tower, connector and VAE derived from Qwen2.5-ViT, Qwen2-1.5B and Qwen-Image VAE, Apache-2.0). Downloaded directly from Hugging Face at pinned revisions, never re-hosted.*

## Making and editing pictures with Ideogram 4.6 {#ideogram46}

Ideogram 4.6 Dev is Ideogram's open-weight model for making and editing pictures, new in 5.2.4 and Free for everyone. It makes pictures from words with clean, exact text on posters, labels and signs, edits your photos while keeping the rest of the picture the same, and combines up to 4 pictures. Any shape works, from very tall (1:6) to very wide (6:1), up to 4K.

- **First use.** Choose **Ideogram 4.6 Dev** under **Model** and click **Download Ideogram 4.6** (or the download chip next to **Version**). Accept the Ideogram Non-Commercial Model Agreement once. Phosphene checks that about 16 GB is free on the disk, then downloads about 15.4 GB once from Hugging Face at a pinned version and checks every file. You do not need a Hugging Face account, and a stopped download picks up where it left off. Then type a prompt, or click **Try an example**, and press **Generate**.
- **Magic Prompt.** Write what you want in plain words. Magic Prompt is on by default: it turns a short idea into a fuller prompt, on your Mac. Click **Preview & edit prompt** to read and change it before the render, or untick it. To put words in an exact place, click **Advanced: place text exactly** and draw boxes on the frame.
- **Quick draft.** Tick **Quick draft** for faster tries (8 steps instead of 12): about 57 seconds instead of about 1 min 24 s at Standard on an M4 Max with 64 GB. Leave it off for the final picture.
- **Edit a picture.** Drop 1 to 4 pictures into the picture slots, or click **Edit this picture** on a finished picture, and call them picture 1, picture 2 and so on in the prompt: say what to take from each one, a face, clothes or a place. **Keep the rest of picture 1 exactly the same** is on by default for edits, so only the part you ask for changes, round after round. **Edit chain history** takes you back to any earlier round. You can crop any picture before you use it, in the slots and on the Canvas.
- **The Canvas.** Drag pictures and words onto a frame, arrange them, then press **Generate** to make one finished picture.

| Size | Example sizes | Time on an M4 Max, 64 GB | Smallest Mac the app allows |
|---|---|---|---|
| **Standard** (1 MP, the default) | 1024×1024, 1344×768 | about 1 min 24 s (Quick draft about 57 s) | 16 GB |
| **High** (2 MP) | 1536×1536, 1920×1088 | about 3 min 33 s (Quick draft about 2 min 22 s) | 16 GB |
| **4K** (up to 16 MP) | 3840×2160 | about 21 min 30 s (Quick draft about 14 min) | 24 GB |

On the same Mac, an edit with one picture takes about 2 minutes and an edit with four pictures about 4 minutes; Magic Prompt adds about 11 to 20 seconds. The app allows Standard and High from 16 GB and 4K from 24 GB, but these sizes have not yet been confirmed on a real 16 GB or 24 GB Mac. Magic Prompt that reads your pictures (in edits and on the Canvas) needs 24 GB or more; on smaller Macs, edits and the Canvas still run, with Magic Prompt off. Standard is always the default; Phosphene never starts at 4K.

**Free for everyone.** Ideogram 4.6 Dev and all of its speed-ups are Free in Phosphene. The model itself comes under the Ideogram Non-Commercial Model Agreement (9 Dec 2026): free for non-commercial use, and for commercial use while your combined yearly revenue is under US$1,000,000. It may not be offered as a hosted service.

*Ideogram 4.6 is provided under and subject to the Ideogram Non-Commercial Model Agreement available at https://github.com/ideogram-oss/ideogram4.6/blob/main/model_licenses/LICENSE-IDEOGRAM-4-6-NON-COMMERCIAL. All rights reserved. Copyright © Ideogram, Inc. Downloaded directly from Hugging Face at pinned revisions, never re-hosted.*
