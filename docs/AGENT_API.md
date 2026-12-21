# Phosphene Agent Image API — Image Studio 2.0, Ideogram 4.6 Dev & Ideogram 4

A clean JSON surface that lets an LLM agent (Claude, Codex, anything that speaks HTTP) **compose, edit, segment, split layers, erase objects, upscale, and version images** locally on Apple Silicon:

- **Ideogram 4.6 Dev (`"engine": "ideogram46"`, recommended):** Free, local MLX, 16 GB+ Mac. Send a plain-language `prompt` OR a `scene` + `boxes` layout; pass previous outputs in `refs` to run multi-turn edit chains with Universal Snapback; toggle `magic_prompt`, `draft` (8 steps Quick draft), `size` (`standard` | `high` | `ultra`), `pins`, `mask_path`, `outpaint`, `color_calibrate`, `validate_only`, and `wait`.
- **Z-Image-Turbo (`"engine": "z_image_turbo"`):** Apache-2.0, fast 9-step 4-bit MLX text-to-image (~5.9 GB) with optional style `loras`.
- **Ideogram 4 (`"engine": "ideogram4"`, default when `engine` is omitted):** legacy layout-only mode (`scene` + `boxes`).
- **Image Studio 2.0 endpoints:** `/image/generate` (universal canvas edits), `/image/segment`, `/image/split_layers`, `/image/extract_layer`, `/image/inpaint_fast`, `/image/upscale`, `/image/tree`, `/image/metadata`, `/image/tools/status`, `/image/tools/download`, and `/image/community_models`.

This complements the general [`docs/API.md`](API.md). The same panel process serves both.

> **Also here: the Speech API** (`POST /speech/generate`, text to speech in preset or character voices) — see [Speech for agents](#speech-for-agents) at the end of this file.

## Server

- **Base URL:** `http://127.0.0.1:8199`
- **Process:** `mlx_ltx_panel.py` (repo root). Caption logic: `ideogram_caption.py`.
- **Auth:** none — loopback only.
- **Two endpoints:** `GET /image/agent/schema` (the contract) and `POST /image/agent` (validate / render).

> **Agents: read the schema first.** `GET /image/agent/schema` returns the full field-by-field spec, the caption rules, and two complete worked examples. An agent that reads only that response can compose a correct request. The summary below is for humans.

---

## The box model

Coordinates are **fractions of the frame** with a **top-left origin** — aspect-independent, so the same box lands in the same relative spot at any aspect ratio.

- `x`, `y` — the **top-left corner** of the box (0 = left / top, 1 = right / bottom).
- `w`, `h` — the box's **width / height** as a fraction of the frame.
- `(0,0)` is the top-left of the image; `(1,1)` is the bottom-right.
- Keep `x + w ≤ 1` and `y + h ≤ 1`; boxes that spill past an edge are clamped (you get a warning, not an error).

Internally each box becomes a bbox `[y_min, x_min, y_max, x_max]` of **row-first integers in 0..1000**. You never write that — the server does it.

### Request fields (`POST /image/agent`)

| Field | Type | Default | Notes |
|---|---|---|---|
| `engine` | `ideogram4` \| `ideogram46` \| `z_image_turbo` | `ideogram4` | Use `ideogram46` for Ideogram 4.6 Dev (also `ideogram46_high`, `ideogram46_ultra`) or `z_image_turbo` for Z-Image-Turbo 4-bit. |
| `prompt` | string | — | **Ideogram 4.6 Dev / Z-Image-Turbo:** plain-language prompt or edit instruction. For `ideogram46`, provide EITHER `prompt` OR `scene` + `boxes`. |
| `scene` | string | — | Overall background / setting / mood (required for `ideogram4` or layout mode). Describe the *world*, not the text. |
| `boxes` | array | — | List of placed elements (required for `ideogram4` or layout mode). May be `[]` for a pure-scene render. |
| `size` | `standard` \| `high` \| `ultra` | `standard` | **Ideogram 4.6 Dev** (alias `tier`): `standard` = 1 MP (~84 s), `high` = 2 MP (~3.5 min), `ultra` = 4K (3840×2160 ~21 min on M4 Max 64 GB, needs 24 GB+ Mac; 16 MP square open with estimated time). Never defaults to 4K. |
| `refs` | array of paths | `[]` | **Ideogram 4.6 Dev** (alias `reference_images`): 0–4 local image paths. For edit chains, pass the previous render's returned `path` as `refs[0]`. |
| `mask_path` | string | — | **Image Studio 2.0:** local grayscale mask PNG path (white=edit, black=keep) for brush/auto-select inpainting with Universal Snapback. |
| `pins` | array of `{x,y,text}` | `[]` | **Image Studio 2.0:** Click-to-Pin localized edit markers (`x`,`y` in 0–100% or 0–1 fraction). |
| `outpaint` | `{left,top,right,bottom}` | — | **Image Studio 2.0:** integer pixel margins to expand `refs[0]` outward before generating. |
| `loras` | array of `{path,scale}` | `[]` | **Image Studio 2.0:** up to 4 style LoRAs for mflux engines (e.g. `z_image_turbo`). |
| `magic_prompt` | bool | auto | **Ideogram 4.6 Dev:** local Qwen3-VL prompt expansion; the rewritten prompt is returned in `magic_prompt_text` / `rewritten_prompt`. Defaults `true` for plain prompts (when weights are present), `false` for `scene` + `boxes`. |
| `magic_prompt_text` | string | `""` | **Ideogram 4.6 Dev:** optional pre-edited Magic Prompt text to render directly. |
| `snapback` | bool | `true` | **Universal Snapback:** keeps untouched pixels exact across multi-turn edits, masked inpaints, and outpaints. |
| `color_calibrate` | bool | `true` | **Image Studio 2.0:** CIE-Lab border-ring colour calibration applied alongside Snapback. |
| `mask_feather` | number | `24.0` | **Image Studio 2.0:** soft mask edge feather radius in pixels (`0`–`120`). |
| `draft` | bool | `false` | **Ideogram 4.6 Dev:** Quick draft (8 steps instead of 12 — about a third faster, ~57 s at Standard on M4 Max 64 GB). |
| `steps` | int | `12` | **Ideogram 4.6 Dev:** explicit step count (1–50; overrides `draft`). |
| `render` | `design` \| `photo` | `design` | Layout mode: `design` = graphic/poster/vector look; `photo` = photographic. |
| `aspect` | string | `16:9` / `1:1` / `match` | Ideogram 4: `16:9`, `1:1`, `9:16`, `4:3`, `3:4`, `21:9`. Ideogram 4.6 Dev adds `match` (default when `refs` given), `3:2`, `2:3`, `2:1`, `1:2`, `4:1`, `1:4`, `6:1`, `1:6`. |
| `quality` | `turbo` \| `default` \| `quality` | `turbo` | Ideogram 4 only (`V4_TURBO_12` / `V4_DEFAULT_20` / `V4_QUALITY_48`). |
| `n` | int 1–4 | `1` | Candidate images to render. |
| `seed` | int | `-1` | Fixed seed for reproducibility; `-1` = random. For `n>1`: seed, seed+1, … |
| `validate_only` | bool | `false` | If true: don't render — return the resolved prompt/caption + warnings. |
| `wait` | bool | `true` | If true: block until the render finishes and return image paths (and `rewritten_prompt` for Ideogram 4.6). If false: enqueue and return `202` immediately. |

### Box fields

| Field | Type | Applies to | Notes |
|---|---|---|---|
| `type` | `text` \| `object` | both | `text` renders literal words; `object` renders a described thing. |
| `x`, `y`, `w`, `h` | number 0–1 | both | Top-left origin, fractions of the frame (see above). |
| `text` | string | **text (required)** | The literal words to render. Empty text boxes are dropped. |
| `desc` | string | **object (required)**, text (optional) | What to render. For text boxes, overrides the auto style/align/color description. |
| `style` | `headline` \| `subhead` \| `body` \| `caps` \| `script` \| `serif` | text | Typographic feel. Default `headline`. |
| `align` | `left` \| `center` \| `right` | text | Default `center`. |
| `color` | `#RRGGBB` | text | Any case; normalized to uppercase. Bad values fall back to `#FFFFFF`. |

### Responses

- **`validate_only:true`** → `200 { "ok": true, "caption": {…}, "issues": [warnings]}` (for `ideogram46`, also includes `engine`, `tier`, `steps`, `draft`, `magic_prompt`, `snapback`, `prompt`).
- **`wait:true`** (default) → `200 { "ok": true, "images": [{"path","url", ...}], "seconds": N, "job_id": "…", "rewritten_prompt": "…" }`. Open each `url` on this same host to view the PNG.
- **`wait:false`** → `202 { "ok": true, "queued": true, "job_id": "…", "where_results_land": "…" }`.
- **Licence not accepted** → `451 {"ok": false, "code": "licence_required", "licence": "ideogram46", ...}`. The user accepts once in Phosphene (`POST /licences/accept`).
- **Weights not downloaded** → `400 {"ok": false, "code": "pack_missing", "model": "ideogram46", "action": {"api": "POST /image/ideogram46/install", ...}}`.
- **Bad request** → `400 {"ok": false, "issues": […]}` (missing prompt/scene, object without `desc`, `n` out of range, >4 refs, unknown enum, 4K on a 16 GB Mac, …).
- **GPU busy / render in flight** → `503` (transient — retry once it frees up). A `wait:true` request otherwise simply waits its turn in the queue.
- **Timeout** → `504` after 25 minutes (45 minutes for Ideogram 4.6 4K; the job may still finish on the queue).

`issues` are human-readable. **Warnings** (off-frame clamp, heavy overlap, bad-color fallback, dropped empty text box) still render; the **fatal** subset returns `400`.

---

## Curl examples

### 1. Validate a layout without rendering (free, instant)

```bash
curl -s http://127.0.0.1:8199/image/agent \
  -H 'Content-Type: application/json' \
  -d '{
    "validate_only": true,
    "scene": "A moody vintage travel poster of a mountain lake at golden hour, warm muted palette",
    "render": "design",
    "aspect": "16:9",
    "boxes": [
      {"type":"text","x":0.08,"y":0.08,"w":0.84,"h":0.18,"text":"LAKE DISTRICT","style":"headline","align":"center","color":"#F5C518"},
      {"type":"text","x":0.30,"y":0.80,"w":0.40,"h":0.10,"text":"Est. 1951","style":"serif","align":"center","color":"#FFFFFF"},
      {"type":"object","x":0.55,"y":0.32,"w":0.35,"h":0.42,"desc":"A small wooden canoe drifting on the still lake"}
    ]
  }'
```

### 2. Render a full 16:9 poster and wait for the images

```bash
curl -s http://127.0.0.1:8199/image/agent \
  -H 'Content-Type: application/json' \
  -d '{
    "scene": "A moody vintage travel poster of a mountain lake at golden hour, warm muted palette",
    "render": "design",
    "aspect": "16:9",
    "quality": "turbo",
    "n": 1,
    "wait": true,
    "boxes": [
      {"type":"text","x":0.08,"y":0.08,"w":0.84,"h":0.18,"text":"LAKE DISTRICT","style":"headline","align":"center","color":"#F5C518"},
      {"type":"text","x":0.30,"y":0.80,"w":0.40,"h":0.10,"text":"Est. 1951","style":"serif","align":"center","color":"#FFFFFF"},
      {"type":"object","x":0.55,"y":0.32,"w":0.35,"h":0.42,"desc":"A small wooden canoe drifting on the still lake"}
    ]
  }'
# -> {"ok":true,"job_id":"...","caption":{...},"images":[{"path":".../cand_..._mflux.png","url":"/file?path=..."}],"seconds":...}
```

### 3. Submit a 9:16 label and return immediately (don't block)

```bash
curl -s http://127.0.0.1:8199/image/agent \
  -H 'Content-Type: application/json' \
  -d '{
    "scene": "A minimalist product label, soft off-white paper texture, centered composition",
    "render": "design",
    "aspect": "9:16",
    "quality": "default",
    "wait": false,
    "boxes": [
      {"type":"text","x":0.10,"y":0.42,"w":0.80,"h":0.16,"text":"COLD BREW","style":"caps","align":"center","color":"#0A0A0A"}
    ]
  }'
# -> 202 {"ok":true,"queued":true,"job_id":"...","caption":{...},"where_results_land":"..."}
```

### 4. Ideogram 4.6 Dev — plain-language poster, then multi-turn edit chain

```bash
# Turn 0: generate a poster with Ideogram 4.6 Dev (plain prompt + Magic Prompt)
RES=$(curl -s http://127.0.0.1:8199/image/agent \
  -H 'Content-Type: application/json' \
  -d '{
    "engine": "ideogram46",
    "prompt": "A Swiss modernist exhibition poster reading \"PHOSPHENE\" in bold white sans-serif over deep cobalt blue with a terracotta circle.",
    "size": "standard",
    "aspect": "3:4",
    "magic_prompt": true,
    "seed": 42,
    "wait": true
  }')
POSTER=$(echo "$RES" | python3 -c "import sys,json; print(json.load(sys.stdin)['images'][0]['path'])")

# Turn 1: edit the poster by passing the previous output as refs[0] (Snapback ON)
curl -s http://127.0.0.1:8199/image/agent \
  -H 'Content-Type: application/json' \
  -d "{
    \"engine\": \"ideogram46\",
    \"prompt\": \"In image 1, change the terracotta circle to brushed gold and add small text reading \\\"OPEN SOURCE\\\" at the bottom. Keep everything else unchanged.\",
    \"refs\": [\"$POSTER\"],
    \"aspect\": \"match\",
    \"snapback\": true,
    \"magic_prompt\": false,
    \"draft\": false,
    \"seed\": 42,
    \"wait\": true
  }"
```

### Read the contract

```bash
curl -s http://127.0.0.1:8199/image/agent/schema | python3 -m json.tool
```

---

## Image Studio 2.0 HTTP routes

All routes below accept/return JSON on the same loopback server (`GET /image/agent/schema` lists them for Agent Mode discovery):

| Route | Purpose | Key request fields |
|---|---|---|
| `POST /image/generate` | Universal Image Studio 2.0 generation & canvas edit | `prompt`, `engine_override`, `n`, `aspect`, `refs`, `mask_path`, `pins`, `outpaint`, `snapback`, `color_calibrate`, `mask_feather`, `loras`, `tree_id`, `parent_id`, `record_tree`, `community_repo`, `community_family`, `community_ack` |
| `POST /image/segment` | Apple Vision ANE subject/bg or SAM 2.1 multi-point +/- click-anything + halo-free RGBA cutout | `path`, `mode` (`subject`\|`background`\|`point`), `point` (`[x,y]`), `points` (`[{x,y,positive}]`), `feather`, `decontaminate`, `record_tree`, `tree_id`, `parent_id`, `label` |
| `POST /image/split_layers` | Multi-subject RGBA layers (Apple Vision) + LaMa MPS rendered background | `path`, `decontaminate` |
| `POST /image/extract_layer` | Pop any masked object into its own cropped RGBA layer + LaMa MPS background | `path`, `mask_path`, `name`, `decontaminate` |
| `POST /image/inpaint_fast` | 1-click LaMa MPS neural object removal | `path`, `mask_path`, `record_tree`, `tree_id`, `parent_id`, `label` |
| `POST /image/upscale` | Local 2× upscaler (Real-ESRGAN MPS + fast fallback; preserves RGBA & PNG metadata) | `path`, `scale` (`2`), `mode` (`fast`), `record_tree`, `tree_id`, `parent_id` |
| `GET /image/tree` | Read one project by `id` or a page of projects with the full `total` | `id` or `offset` and `limit` (1–500) |
| `POST /image/stop` | Stop the matching Images render | `render_id` from the request or `GET /image/progress` |
| `POST /image/tree` | Record a version or branch node in the Edit Tree | `layers` (up to 256), `path`, `label`, `op`, `tree_id`, `parent_id`, `rgba` |
| `POST /image/metadata` | Read embedded Phosphene PNG chunk or sidecar metadata | `path` |
| `GET /image/tools/status` | Local readiness of Vision ANE, MPS, LaMa, SAM 2.1, Real-ESRGAN, warm workers | — |
| `POST /image/tools/download` | User-approved install of verified permissive local tools | `tool` (`lama` \| `sam2` \| `realesrgan_x2`) |
| `GET /image/community_models` | Search independent third-party Hugging Face MLX repos (unendorsed, not hosted by Phosphene) | query params `q`, `family`, `limit` |

---

## Render-time expectations

Wall time ≈ **one-time model cold-load + n × per-image sampler time**. The *first* Ideogram render after the panel starts is slower because the weights load once.

| Engine / tier | Steps | Measured time (M4 Max 64 GB) |
|---|---|---|
| Ideogram 4.6 Dev `standard` (1 MP, default) | 12 (`draft: true` = 8) | ~84 s (~57 s Quick draft); ~118 s for 1-ref edit |
| Ideogram 4.6 Dev `high` (2 MP) | 12 (`draft: true` = 8) | ~3 min 33 s (~2 min 22 s Quick draft) |
| Ideogram 4.6 Dev `ultra` (4K, 3840×2160) | 12 (`draft: true` = 8) | ~21 min (~14 min Quick draft); 24 GB+ Mac required |
| Ideogram 4 `turbo` / `default` / `quality` | 12 / 20 / 48 | fastest / moderate / slowest |

Renders are **serialized** with the panel's other GPU work (video, training, other image jobs). A `wait:true` request waits behind any in-flight job; if you'd rather not hold the connection, use `wait:false` and poll `GET /status` for your `job_id`.

> **Note (Ideogram 4.6 Dev weights & licence):** Ideogram 4.6 Dev is **Free** (Ideogram Non-Commercial Model Agreement, Dec 9, 2026: free for non-commercial use and commercial use under US$1M annual revenue; no hosted API). Requests return **HTTP 451** until the user accepts the licence once in Phosphene, and **HTTP 400 `pack_missing`** with `POST /image/ideogram46/install` (~15.4 GB ungated MLX 4-bit, no HF account needed) until weights are downloaded.
> **Note (Ideogram 4 weights gate):** Legacy Ideogram 4 downloads ~28 GB weights on first use (451 until its licence is accepted).

---

## System-prompt snippet for an agent author

Paste this into your agent's system prompt so it drives the endpoint correctly:

```text
You can generate composed images (posters, labels, text-on-image graphics) with Phosphene's Ideogram 4 agent API at http://127.0.0.1:8199.

ALWAYS start by calling GET /image/agent/schema once — it returns the exact field schema, the rules, and two worked examples. Compose against that.

To make an image, POST JSON to /image/agent with:
  - scene: a plain-language description of the overall background/mood (required).
  - boxes: a list of placed elements (required; [] for a pure-scene image). Each box positions itself by FRACTIONS of the frame with a TOP-LEFT origin: x,y is the top-left corner and w,h the size, each in [0,1]. (0,0)=top-left, (1,1)=bottom-right. Keep x+w<=1 and y+h<=1.
      * text box:   {"type":"text","x","y","w","h","text": "<the literal words>", "style":"headline|subhead|body|caps|script|serif","align":"left|center|right","color":"#RRGGBB"}
      * object box: {"type":"object","x","y","w","h","desc":"<what to render there>"}   (desc is required for objects)
  - render: "design" (graphic/poster) or "photo". aspect: "16:9"|"1:1"|"9:16"|"4:3"|"3:4"|"21:9". quality: "turbo"|"default"|"quality". n: 1-4.

Iterate cheaply with "validate_only": true — it returns the built caption plus warnings without rendering. When the layout looks right, POST again with "wait": true to render and receive image urls. Do NOT hand-write Ideogram's internal caption JSON — the server builds it from your scene+boxes. Max 6 text boxes.
```


---

## Speech for agents

`POST /speech/generate` turns a script into a WAV — a preset voice with a delivery you describe, or a
saved character's own voice — and hands back the file path, ready for lip-sync. Field reference:
[`docs/API.md` → Speech](API.md#speech--text-to-speech-audio--speech).

- **Install once.** `GET /speech/voices` → `status.available`. If false, `POST /speech/install`
  (~6 GB, resumable) and poll `GET /status` → `speech_install.state` until `done`.
- **Presets:** `voice` is one of `ryan`, `aiden` (native English), `serena`, `vivian`, `uncle_fu`,
  `dylan`, `eric`, `ono_anna`, `sohee`. Steer the delivery with `style` (`natural`, `warm`, `excited`,
  `deadpan`, `dramatic`, `whisper`, `sad`, `angry`) or your own words in `instruct`.
- **A character's voice:** `character: "<id from GET /characters>"` plus `voice_consent: true`.
  **The consent flag is the operator's statement that the voice is theirs or used with the speaker's
  permission. Never set it on your own initiative and never use it to imitate a real person** — ask
  the person you are working for. Without it the request is refused (400).
- **Length:** ~2.8 words per second. One LTX lip-sync clip holds ~10 s, so keep a line for lip-sync
  under ~25 words, or split it.

```bash
# A preset voice, blocking until the WAV is written
curl -s -X POST http://127.0.0.1:8199/speech/generate -H 'Content-Type: application/json' \
  -d '{"text":"Ladies and gentlemen, the render is complete.","voice":"aiden","style":"dramatic"}'
# -> {"ok":true,"job_id":"…","path":"…/mlx_outputs/speech_…wav","url":"/file?path=…","audio_seconds":3.4,…}

# A character's own voice (the operator confirmed it is theirs)
curl -s -X POST http://127.0.0.1:8199/speech/generate -H 'Content-Type: application/json' \
  -d '{"text":"I did not come here to be rendered.","character":"bizarrotrn","voice_consent":true}'

# Then lip-sync it onto a face
curl -s -X POST http://127.0.0.1:8199/queue/add \
  --data-urlencode mode=a2v --data-urlencode "audio=<path from above>" \
  --data-urlencode "image=<a picture of the face>" \
  --data-urlencode "prompt=A man in a velvet tuxedo speaks to camera on a dim theatre stage"
```

Speech jobs share the panel's queue with everything else; a line takes seconds once the model is
loaded, but it waits behind a running video render.
