# Driving Phosphene from an agent: the CLI and the MCP server

Phosphene is one local server (the studio) that the browser page, the Mac app and agent tools all
talk to over the same HTTP API ([`API.md`](API.md)). Two small tools sit on top of it, in `agents/`:

| | what | run it with |
|---|---|---|
| `agents/phosphene_cli.py` | the `phosphene` command: make video / images / speech / music, list jobs, wait, fetch files, status | any `python3` (3.9+, standard library only) |
| `agents/phosphene_mcp.py` | an MCP server (stdio) with the same actions, for Claude Code, Codex or any MCP client | same |

Both are thin layers over `agents/phosphene_client.py`, so they find the studio the same way and say
the same thing when it is not running.

## Connect an agent

The running studio prints the exact line for this install (its own Python and path).
Ask the CLI, which finds the studio whatever port it is on (the Mac app picks a free
one in 8930–8999 at each start; Pinokio uses 8198):

```bash
python3 agents/phosphene_cli.py mcp-config                          # finds the studio itself
cat ~/.phosphene/servers/*.json                                     # or: every running studio, with its port
curl -s http://127.0.0.1:<port>/agents/info | python3 -m json.tool  # the same answer over HTTP, see "agents"
```

Then, for example:

```bash
claude mcp add phosphene -- python3 /path/to/phosphene/agents/phosphene_mcp.py
codex  mcp add phosphene -- python3 /path/to/phosphene/agents/phosphene_mcp.py
```

In the Mac app the studio code lives under `~/Library/Application Support/Phosphene/app/<version>/`;
`/agents/info` gives the quoted path (it has a space in it).

MCP tools:
- **Core studio:** `phosphene_status`, `phosphene_make_video`, `phosphene_open_cut`, `phosphene_make_image`,
  `phosphene_make_speech`, `phosphene_make_music`, `phosphene_list_jobs`, `phosphene_wait`, `phosphene_fetch`,
  `phosphene_stop`.
- **Image Studio 2.0:** `phosphene_segment_image` (Apple Vision ANE subject/bg + SAM 2.1 multi-point +/- RGBA cutout),
  `phosphene_split_layers` (foreground RGBA layers + LaMa MPS background), `phosphene_extract_layer` (pop a masked
  object into an RGBA layer + LaMa background), `phosphene_erase_object` (LaMa MPS object removal),
  `phosphene_upscale_image` (Real-ESRGAN MPS 2x + fast fallback), `phosphene_image_tree` (branching Edit Tree
  list/get/add), `phosphene_image_metadata` (embedded PNG chunk recall), `phosphene_image_tools` (status or
  user-approved permissive local tool install: `lama`, `sam2`, `realesrgan_x2`), and
  `phosphene_community_models` (third-party Hugging Face MLX search — unendorsed, not hosted by Phosphene).
- **3D Director (part of Phosphene Pro, in beta):** `phosphene_stage` lists the tools the stage offers on this Mac, each with
  its arguments, and uses them. Without Pro it answers that the stage is part of Phosphene Pro.

Renders take minutes: a queued `make_*` tool returns a job id; `phosphene_wait` blocks up to
`timeout_sec` (default 1500 s) and can be called again. Image Studio 2.0 canvas/segmentation/layer/upscale tools
return their output paths directly.

**Tool titles and labels.** Every MCP tool has a plain title (for example "Make a video clip") and labels that say
whether it only reads or can change things (`readOnlyHint`, `destructiveHint`, `openWorldHint`), so Claude, Codex and
agent directories can show it. Two are marked destructive: `phosphene_stop` cancels the render in progress, and
`phosphene_fetch` replaces a file with the same name in the folder you give it. Only `phosphene_community_models`
sets `openWorldHint: true` (it queries the public Hugging Face Hub API). No tool deletes your files.

## The CLI

```bash
phosphene status
phosphene video "A night ferry crosses a dark harbour in light rain ..." --seconds 5 --out ./clips
phosphene video "..." --engine h3 --quality draft --seconds 10 --wait
phosphene video "..." --image still.png             # image to video (the picture is uploaded first)
phosphene image "a travel poster of a red tram" --n 2 --aspect 3:4 --out ./stills
phosphene image "A Swiss poster reading PHOSPHENE" --engine ideogram46 --aspect 3:4 --magic-prompt --wait --out ./stills
phosphene image "In image 1, change the background to dark navy" --engine ideogram46 --ref ./stills/poster.png --aspect match --draft --wait --out ./stills
phosphene image "Evening dining car" --engine ideogram46 --ref ./frame.png --mask ./mask.png --pin "48,70:burgundy velvet coat" --outpaint 128,0,128,0
phosphene image "Sunlit ceramic studio" --engine z_image_turbo --lora /path/to/style.safetensors:0.8 --wait
phosphene segment ./frame.png --mode subject --record-tree
phosphene split-layers ./frame.png
phosphene extract-layer ./frame.png --mask ./lamp_mask.png --name "Brass Lamp"
phosphene erase-object ./frame.png --mask ./mask.png --record-tree
phosphene upscale ./frame.png --scale 2 --record-tree
phosphene image-tree --id TREE_ID
phosphene image-meta ./frame.png
phosphene image-tools                                # or: --download lama|sam2|realesrgan_x2
phosphene community-models "z-image" --family z_image_turbo
phosphene stage ; phosphene stage NAME --args '{"key": "value"}'   # 3D Director (Phosphene Pro, beta)
phosphene jobs ; phosphene wait JOB --out DIR ; phosphene fetch JOB --out DIR ; phosphene stop
phosphene servers                                    # every studio answering on this Mac
```

On `--engine h3`, `--quality` defaults to `draft` and `--seconds` to 5. A quality or length this studio
does not list in `/agents/info` is refused (exit `1`, with the ones it offers) rather than rendered as
some other clip; the MCP `phosphene_make_video` tool does the same.

On `--engine ideogram46` (Ideogram 4.6 Dev, Free), pass `--size standard|high|ultra` (default `standard`, 1 MP),
`--draft` for 8-step Quick draft (~1/3 faster), `--magic-prompt` / `--no-magic-prompt`, and repeatable `--ref PATH`
(up to 4 pictures; pass the previous output as `--ref` for multi-turn edit chains with Snapback on by default).
For Image Studio 2.0 universal canvas edits, `image` and `phosphene_make_image` also accept `--mask` / `mask_path`
(brush/auto-select inpainting), repeatable `--pin X,Y:instruction` / `pins` (Click-to-Pin localized edits),
`--outpaint L,T,R,B` / `outpaint`, `--no-snapback` / `snapback`, `color_calibrate`, `mask_feather`,
repeatable `--lora PATH[:SCALE]` / `loras` (mflux engines such as `--engine z_image_turbo`), `--tree-id` /
`--parent-id`, and `--community-repo` + `--community-ack` (third-party Hugging Face MLX repos; unendorsed).
Ideogram 4.6 Dev returns HTTP 451 until the person accepts its licence once in Phosphene, and a
clear error pointing to `POST /image/ideogram46/install` when its ~15.4 GB weights are not downloaded yet.

`--json` on any command gives machine-readable output. Exit codes: `0` ok, `1` the studio refused
or the job failed (its sentence is printed), `2` bad arguments, `3` Phosphene is not running.
(`phosphene` here is `python3 agents/phosphene_cli.py`; alias it as you like.)

## How a tool finds the studio

The studio's port depends on where it runs: **8198** in Pinokio, **8199** for the dev profile, a free
port in **8930–8999** in the Mac app (`PanelProcess.freePort`), anything with `LTX_PORT`. So:

1. `PHOSPHENE_URL`, when set, is used and nothing else.
2. Every studio writes `~/.phosphene/servers/<port>.json` once its listener is bound and removes it
   when it stops (`agent_discovery.py`). A record is trusted only if its pid is alive and the URL
   answers `GET /agents/info` with `"app": "phosphene"`. Newest first.
   `PHOSPHENE_DISCOVERY_DIR` moves the folder; `PHOSPHENE_DISCOVERY=0` turns announcing off.
3. With no record (an older studio): 8198, 8199, then 8930–8999.

Nothing answering: *"Phosphene is not running on this Mac. Start it first: open the Phosphene app,
or press Start on Phosphene in Pinokio."* (CLI exit 3; an MCP tool error, never a crash).

## Free, Pro and licences

The tools add no route and decide nothing. Every request is a request the page itself makes
(`/queue/add`, `/speech/generate`, `/upload`, `/status`, `/file`), so the studio applies the same checks:
what this Mac can run, model licences (HTTP 451 until the person accepts), and what Free and Pro
include. A form cannot carry a Pro speed profile into a job (`make_job` builds `params` from an
allow-list; `test_agent_tools.py` pins it). There is deliberately **no tool that accepts a model
licence**: accepting on someone's behalf is accepting for them, so the person does it once in
Phosphene.

## GET /agents/info

```jsonc
{"app": "phosphene", "api": 1, "url": "http://127.0.0.1:8198", "port": 8198, "pid": 123,
 "version": "5.0.0", "distribution": "pinokio" | "mac-app", "edition": "free" | "pro", "profile": "production",
 "pro": {"active": false, ...},                       // GET /pro/status
 "engines": {"ltx": {"available": true, "qualities": [...]},
             "h3": {"available": false, "qualities": [...], "lengths": ["3s", "5s", "10s", "15s", ...]},
             "speech": {...}, "music": {...}, "image": {...}},
 "outputs_dir": "...",
 "agents": {"cli": "...", "mcp": "...", "python": "...", "mcp_config": {...}, "claude_code": "...", "codex": "..."}}
```

Cheap (no disk walk), safe to poll. Tests: `test_agent_tools.py`.
