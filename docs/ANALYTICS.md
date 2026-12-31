# Anonymous usage analytics

Phosphene sends a small number of anonymous counts so that bugs in the field
get noticed. This page is the complete specification: every event, every
field, every value. If the panel ever sends something that isn't listed here,
that's a bug — please open an issue.

**In one line:** counts and hardware classes, never content. No prompts, no
filenames, no paths, no images, no video, no audio, no seeds, no LoRA or
character names.

---

## The short version

| | |
|---|---|
| **What identifies you** | One random UUID, generated on your Mac, tied to nothing |
| **How often** | Once ever when the install is new, once per panel start, plus once per finished render, and Phosphene Bench results only when you press Submit ([`bench_result`](#bench_result)). One daily Remote pairing count. Also the actions below, including agent decisions when used. No heartbeats |
| **Where it goes** | PostHog (`us.i.posthog.com`), or a self-hosted endpoint you choose |
| **Location** | None sent. Country and city are *derived* from the address your computer connects from, and kept — [details](#location) |
| **How to turn it off** | Settings → *Anonymous usage analytics* → **Turn off**, or `PHOSPHENE_ANALYTICS_DISABLED=1` |
| **Default** | ON, and the shipped build carries a working key — see below |
| **What you can inspect** | `state/usage-log.jsonl` — a plain-text copy of everything the panel sends |
| **Effect on renders** | None. Background thread, 2 s timeout, all failures ignored |

**The build you install ships a project key.** Phosphene is distributed as
source — you `git clone` it through Pinokio — so a key left empty in the
repository would never reach anyone and these counts would not exist. What is
committed, in `mlx_ltx_panel.py` as `ANALYTICS_KEY_DEFAULT`, is a PostHog
**project key** (`phc_…`): write-only and client-side by design. It can send
events. It cannot read one back, list anything, or change the project. Reading
the data needs a separate *personal* key, which is **not** in this repository.
Shipping a client key in the source is what PostHog documents these keys for —
so the thing worth checking is not that a key exists, it's what the panel does
with it, which is the rest of this page.

**A fresh clone therefore does send.** Clone it, run it, and it sends exactly
the events listed below and nothing else. The first time it ever runs, it says
so — one line, in the panel log, before you have read anything:

> `Phosphene sends anonymous usage counts (version, hardware class, render
> stats, error signatures - never your prompts or media). Disable in Settings.`

**Turning it off is the toggle, not the key.** Settings → *Anonymous usage
analytics* → **Turn off** stops the network calls *and* the local log;
`PHOSPHENE_ANALYTICS_DISABLED=1` does the same and beats the setting. Emptying
the project-key field does **not** silence the panel: that field is an override
for forks and self-hosters, and an empty override falls back to the shipped
key. Use the toggle.

---

## How to turn it off

**Settings → Anonymous usage analytics → Turn off.** One click; no confirm
step. Turning it off stops the network calls *and* stops writing the local
log — `_analytics_capture()` returns before it builds a payload, so there is
nothing left to send or mirror.

Before the panel has ever written a settings file — or if you'd rather set it
in your environment — use:

```sh
PHOSPHENE_ANALYTICS_DISABLED=1
```

That env var wins over the setting, always.

**Clearing the project key is not an off switch.** It is an override field: an
empty override resolves back to the key this build ships with. The two things
above are the off switches, and they are the only two.

---

## What identifies you

A single random **UUID4**, generated the first time an event is captured and
stored as `analytics_install_id` in `state/panel_settings.json`.

It is **not derived from anything**: not your hardware serial, not the MAC
address, not the username, not the hostname, not the install path. Delete the
key (or the file) and this install becomes a brand-new anonymous install with
no way to correlate it to the old one. The panel shows you the exact value in
Settings.

---

## Location

The panel sends no location field of any kind — no country, no city, no region,
no timezone, no coordinates, no locale. It never has, and the guard suite fails
the build if one ever appears in a payload.

**That is not the whole story, and this page states the rest plainly.** A
receiver can *derive* a location from the address a request arrives from, and
PostHog does that by default. **Since 2026-09-19 — the first build after
v4.15.0 — Phosphene lets it.** Every event is therefore stored with:

| Derived by the receiver | Example |
|---|---|
| `$geoip_country_code`, `$geoip_country_name` | `DE`, `Germany` |
| `$geoip_city_name`, `$geoip_subdivision_1_name` | `Hamburg`, `Hamburg` |
| `$geoip_postal_code` | `20095` |
| `$geoip_latitude`, `$geoip_longitude` | the city's centre, not your building |
| `$geoip_time_zone` | `Europe/Berlin` |

**Why.** Phosphene is a Mac app that renders video locally, and the fleet view
exists to answer "which build is broken, and on what hardware". *Where* turns
out to belong to that question: a failure that is really a regional mirror, a
Hugging Face route, or a locale-dependent path shows up as noise without it.
The maintainer chose to keep it. This page's job is to tell you, not to talk
you into it.

**What is NOT stored: the address itself.** The receiving project has *Discard
client IP data* turned on, which runs the GeoIP step first and then drops the
address — so the country and city above are kept and the IP that produced them
is not. Being honest about the shape of that promise: it is a setting on the
receiving project, not a field inside a request body, so it is something this
source tree can *state* and cannot *prove to you*. What the source tree can
prove is the other half — that the panel itself sends nothing, and reads no
locale, timezone or coordinate off your Mac to send. That is what the tests
pin.

**A person is still not built.** `$process_person_profile: false` rides on every
event, so none of this accumulates into a person record. It is a property of an
event, next to a random install id.

> **Correction, 2026-09-18 — the history, which is not tidy.** An audit of the
> receiving project found **1,304 stored events carrying a derived location**
> across **85 installs**, from builds that shipped *before* the suppression flags
> existed (chiefly 2026-08-09 → 2026-08-15, plus a reverted 2025-05 build).
> Between **2026-08-12 and v4.15.0** the panel did suppress derivation, on every
> event, with two properties: `$geoip_disable: true`, and `$ip: "0.0.0.0"` to
> occupy the property PostHog would otherwise fill from the socket. Those flags
> are **gone as of 2026-09-19**, deliberately and with this page rewritten in the
> same commit — which is the only way a promise like this is worth anything. The
> older rows were left in place. Three postures in thirteen months is the real
> record, so it is written down instead of smoothed over.

**If you don't want any of it**, there are three off switches and they are the
same ones as for every other event on this page: the Settings toggle,
`PHOSPHENE_ANALYTICS_DISABLED=1`, or `PHOSPHENE_ANALYTICS_HOST` pointed at a
receiver you run. Turning analytics off means no request is made at all, which
is the only thing that makes a connecting address a non-question — nothing
inside a request body ever could, for this panel or for any other program on
your Mac.

---

## Super properties (5.0.3)

Phosphene runs in two places: through Pinokio, and as the Phosphene Mac app. Both
run the same Studio, so an event on its own could not say which. From 5.0.3 every
event below also carries these, unless the event already names the field itself:

| Property | Values | Why |
|---|---|---|
| `distribution` | `mac-app` or `pinokio` | A bug in the app is not a bug in Pinokio, and the other way round |
| `edition` | `free` or `pro` | Pro runs a different render path |
| `app_version`, `app_build` | e.g. `1.0.3`, `27`; Mac app only | The app and the Studio update separately |
| `studio_version` | e.g. `5.0.3` | The Studio build that sent it (same as `version`) |
| `os_version`, `chip_family`, `ram_gb` | `26.4`, `M4 Max`, `64` | The coarse machine class, so any event can be split by hardware |
| `install_source`, `install_via` | e.g. `chatgpt.com` + `site-match`, `pinokio` + `pinokio-list`, `unknown` + `no-match`, `before-tracking` + `before-tracking`; only once resolved (5.0.30) | Where this install first came from, fixed once per install. See [Install source](#install-source-5030) below |

All are closed words, version numbers or whole numbers. No path, no name, no
prompt. The Mac app also sends its own few events (`mac_*`, below) with the same
rules and the same off switch. The Settings toggle and
`PHOSPHENE_ANALYTICS_DISABLED=1` switch both off. When the Mac app minted this
Mac's random id before the Studio first ran, the Studio keeps that same id
(`PHOSPHENE_ANALYTICS_INSTALL_ID`), so one install is one id.

### Install source (5.0.30)

Two words that say where an install first came from, resolved **once** per install,
saved in `state/panel_settings.json` and never changed afterwards:

- `install_source`: a short lower-case slug (`^[a-z0-9_.~-]{1,40}$`; anything else is
  dropped, never sent). The website's first touch when the licence server matched this
  install to a download from the site (`chatgpt.com`, `google.com`, `reddit.com`,
  `direct`...: the site's own `utm_source`, else the referring site, else `direct`);
  `pinokio` for a Studio install in Pinokio with no site download to match; `unknown`
  for a Mac app install with no single matching download; `before-tracking` for an
  install that existed before this version.
- `install_via`: `site-match`, `pinokio-list`, `no-match` or `before-tracking`.

How it is found, in order: the saved pair; the Mac app's hand-over
(`PHOSPHENE_INSTALL_SOURCE`, `PHOSPHENE_INSTALL_VIA`, adopted only when nothing is saved
yet; the app found it itself); an install that had already reported `app_installed` is
`before-tracking`; otherwise a **new Pinokio install** makes one request to
`https://phosphene.video/api/v1/install/match` whose body is only
`{"kind": "pinokio", "app_version": "<version>"}`. The server compares the address the
request came from (salted and hashed, rotated daily, kept 7 days) with the downloads from
the website in the last 6 hours and answers with one match or none. Two or more
candidates are no match. A real answer is final; when there was no answer at all
(offline), the request is tried once more on the next launch. The Studio under the Mac
app never makes this request.

Besides riding on every event, the two words go on the Get Pro and pricing links the
Studio opens (`is=<install_source>&iv=<install_via>`, next to the `utm_*` tags), and on a
licence activation (`install_source`, `install_via` form fields), so a sale can be traced
to the channel that brought the install, never to a person. With analytics off, none of
this happens: no request, nothing resolved, nothing on links or activation.

### The Mac app's own events (`mac_*`)

Sent by the app itself, not the Studio, to the same place, only while analytics is
on. Properties: the super properties above (without the Studio-only ones) plus:

| Event | When | Extra properties |
|---|---|---|
| `mac_launch` | each time the app opens | `first_launch` (true on the first ever open) |
| `mac_setup` | setup, before the Studio exists: the plan and the install; and (app 5.0.11+) the background download of the video model after the Studio opens | `step` (`plan`, `install` or `models`), `outcome` (`started`, `ok`, `failed`), on a failure `error_class` (closed words such as `disk_full`, `network`, `download_failed`, `timeout`) and `error_signature` (one line, 120 characters, paths / URLs / e-mails / keys / ids / your user name removed), `seconds_bucket` |
| `mac_engine` | the app starting the Studio | `step` is `studio`, `outcome` (`ok`, `failed`, `exited` when it quit by itself), `error_class`, `error_signature`, `exit_status`, `seconds_bucket` |
| `mac_update` | Sparkle, the app's updater | `stage` `check` with `outcome` `found` or `failed` (with `error_domain` and `error_code`, numbers only, never the message; at most once per cause per six hours), or `stage` `installed` with `outcome` `ok`, `from_version`, `to_version` (noticed the next time the new app opens) |
| `mac_crash` | the app did not quit cleanly last time | `outcome` is `crashed` |
| `mac_pro` | (app 5.0.24; widened to onboarding and support) the app's own Pro window (top bar Pro chip, the Phosphene Pro menu item) and every in-app Get Pro / See plans button | `action` (`open`, `get`, `restore`, `key`, `close`); `where` (`topbar`, `menu`, `automation` on `open`; `pro_view`, `onboarding`, `support_window` on `get`); on `get`, `plan` (`monthly`, `yearly`, `founding`). `key` means a licence key was submitted; the key never leaves the Mac. Same closed words as the Studio's `pro_click`, below |

A copy of every `mac_*` event is written, as sent, to `mac-usage-log.jsonl` in the app's
`state` folder (the key is not in it). Success steps are reported once per launch; nothing
repeats on a timer.

---

## Events

Seven events. That's the whole list. (An eighth is described at the end
because people expect it — it is documented as the thing we deliberately don't
send.)

### `app_installed`

Once per install, **ever** — fired on the first boot that an install id
reports, immediately before its first `app_boot`.

| Field | Type | Example | Notes |
|---|---|---|---|
| `version` | string | `"3.7.0"` | Which release a new install actually landed on |
| `chip_family` | string | `"M4 Max"` | Same hardware *class* as on `app_boot` |
| `ram_gb` | int | `64` | Unified memory, rounded to whole GB |

Plus the super properties, `install_source` / `install_via` included: the first boot
resolves them before sending this event (waiting at most about 6 seconds for the match).

**Why it exists:** it is the denominator. Without it, "new installs over time"
has to be reverse-engineered from first-sightings of unique install ids, which
is both fiddly and worse for you — it is the shape of question that tempts
someone to start profiling ids. One counter answers it instead.

**Once-ever, and how:** a boolean `analytics_install_reported` is written to
`state/panel_settings.json` the moment the event is captured, and it is checked
before every subsequent boot. Rebooting the panel never re-counts. Deleting
your install id (or the settings file) makes a genuinely new install, which
reports its own `app_installed` once — that is the same "no way to correlate it
to the old one" property described above, not a loophole in it.

### `app_boot`

Once per panel start.

| Field | Type | Example | Notes |
|---|---|---|---|
| `version` | string | `"3.4.1"` | Contents of the repo `VERSION` file |
| `os_version` | string | `"26.4"` | macOS major.minor. Patch level deliberately dropped |
| `chip_family` | string | `"M4 Max"` | Parsed from the CPU brand string. A hardware *class*, identical across every machine of that model. `"unknown"` or `"non-apple-silicon"` when unparseable |
| `ram_gb` | int | `64` | Unified memory, rounded to whole GB |
| `cap_tier` | string | `"q8"` | `q4` or `q8` — which capability surface the UI is showing. A statement about this Mac's RAM folded down to what the generation can serve, NOT about which weights are on disk |
| `model_version` | string | `"ltx25"` | Which LTX generation this install serves (`ltx23` / `ltx25`). Added in v4.0 as a NEW field rather than by redefining `cap_tier`, so the existing capability series stays comparable across the 2.5 cutover |
| `packs` | object | `{"h3":true,"sharp":false,"q8":true,"qwen":false}` | Booleans only: is each optional pack installed |
| `h3_chain_supported` | bool | `false` | Whether the installed H3 runner supports window chaining (10 s / 15 s tiers) |
| `pro_install_state` | object | `{"hp1":"installed","ltx_speedup":"installing"}` | Pro edition only (absent on Free): flat map of Pro speed-up lane id (`hp1`, `ltx_speedup`, `hp3`, `h3_drafts`, `h3_flex_turbo`, `h3_tristep`, `h3_v13`, `crisper_detail`) to closed-vocabulary state (`installed`, `installing`, `waiting_disk`, `not_installed`, `not_applicable`, `contract_mismatch`, `contract_unknown`, `error`). No paths, filenames, disk sizes, or personal data |

### `render_completed`

Once per job that finishes successfully — every engine and every mode,
including image and training jobs.

| Field | Type | Example | Notes |
|---|---|---|---|
| `engine` | string | `"ltx"` | `ltx`, `h3`, `music`, `speech`, an image engine (`flux3`, `mflux/<family>`), or `image` for an image job that failed before its engine was chosen (before 4.19.16 failed image jobs said `ltx`) |
| `mode` | string | `"i2v"` | `t2v`, `i2v`, `extend`, `keyframe`, `a2v`, `restore`, `ingredients`, `control`, `upscale`, `image`, `train`, `music`, `speech` (a Speech job sends only the counts every render sends: never the script, the voice, a character name or the clip) |
| `tier` | string | `"standard"` | LTX quality (`quick`/`balanced`/`standard`/`high`) or the H3 composite cell (`standard_5s`, `high_10s`, …) |
| `duration_bucket` | string | `"5-15m"` | Legacy 5-value bucket, kept one more release for dashboard continuity, then removed in favour of `wall_sec_bucket` |
| `wall_sec_bucket` | int | `480` | The lower edge of a log-spaced ladder (`15, 30, 45, 60, 90, 120, 180, 240, 300, 420, 600, 900, 1200, 1800, 2400, 3600, 5400`). Sharp enough to see a performance regression, far too coarse to be a timing fingerprint. Absent when the wall clock is unknown |
| `resolution` | string | `"1216x704"` | Output dimensions, or `"unknown"` |
| `canvas_class` | string | `"720p"` | Coarse megapixel class: `<=480p`, `576p`, `720p`, `1080p`, `native+` |
| `frames` | int | `121` | Frame count |
| `version` | string | `"4.0.6"` | Same value `app_boot` sends. Repeated here so "failure rate by version" is a one-click breakdown instead of a join |
| `chip_family` | string | `"M4 Max"` | Hardware **class**, identical across every machine of that model — same value `app_boot` sends |
| `ram_gb` | int | `64` | Hardware class — same value `app_boot` sends |
| `os_version` | string | `"macOS 15"` | Coarse — same value `app_boot` sends |
| `steps` | int | `8` | Sampler depth the job ran — separates a real regression from a user on 30 steps |
| `accel` | string | `"off"` | `off` / `boost` / `turbo` |
| `temporal_mode` | string | `"native"` | `native` or `fps12_interp24` (Long Clip Boost) |
| `upscale` | string | `"fit_720p"` | `off` / `fit_720p` / `fit_1080p` / `x2` |
| `upscale_method` | string | `"lanczos"` | `lanczos` or `pipersr` |
| `schedule_preset` | string | `"default"` | `default` or `fast` — the LTX-2.5 draft schedule's adoption |
| `chain_windows` | int | `2` | H3 chained-window count (1 = single pass) |
| `chain_prompts_used` | bool | `false` | Did the per-window shot list carry any text |
| `lora_count` | int | `1` | **Count only. Which adapters is deliberately never sent** |
| `lora_kinds` | string | `"style"` | Closed vocabulary: `none` / `style` / `character` / `mixed` |
| `character_used` | bool | `true` | A cast character drove this render |
| `audio_mode` | string | `"joint"` | `joint` / `none` (external audio replaces the generated track) / `a2v_dub` / `h3_native` |
| `h3_sampler` | string | `"v13"` | 4.19.11 — H3 renders only: which sampler ran. **Closed vocabulary**: `best` (the full sampler), `fast`, `turbo`, `v13` (lightx2v v1.3 on Best at High), `flex` (Pika H3 Flex, its six-step re-noise sampler), `flex_turbo` (H3 Flex Turbo; Free since 5.1, formerly Pro in 5.0), `hp1` (Hailuo H3 Pro profile hp1), `fast_draft` / `ultra_draft` (Hailuo H3 fast drafts; Free since 5.1, formerly Pro in 5.0), `remake_high` / `remake_exact` / `remake_fast` (Hailuo H3 Remake). Keeps the timing lanes apart, which `steps` alone cannot |
| `mem_mode` | string | `"lowmem"` | 5.0.56 — Hailuo H3 clips and MiniMax-H3-Image pictures: which memory path ran. **Closed vocabulary**: `resident` (the whole model in memory), `lowmem` (the streamed low-memory path), `lowmem_min` / `lowmem_lightref` (the picture runner's lighter settings; `lightref` copies edit references smaller), `unknown` (a low-memory plan was asked for and the runner left no record). Absent for other engines |
| `clean_sound` | string | `"dropped_ram"` | 5.0.56 — H3 renders only: Clean up sound `on`, `off`, or `dropped_ram` (asked for, but this Mac's memory could not hold it, so the clip kept its own sound) |
| `length_capped_from` | string | `"15s"` | 5.0.56 — H3 renders only, present only when the Studio shortened the clip because of this Mac's memory: the length that was asked for (`10s` or `15s`); `tier` is what rendered |
| `image_tier` | string | `"draft"` | 5.0.56 — MiniMax-H3-Image only: `draft` (4 MP), `standard` (8 MP), `high` (16 MP), `ultra` (24 MP, Pro), or `unknown` |
| `ref_count` | int | `2` | 5.0.56 — MiniMax-H3-Image only: how many reference pictures the edit had (0-16, the count only) |
| `first_render` | bool | `true` | Present once per install, on its first successful render ever — the activation funnel without a join |
| `gpu_steps` | string | `"short"` | 4.17.5 — present only when the render ran in **short GPU steps** (one Metal op per command buffer), the path a macOS GPU-watchdog kill switches a setting to. Closed vocabulary: `short`. Absent = default steps. Answers "does the short path stop the watchdog loop" |
| `watchdog_retry` | bool | `true` | 4.17.5 — present only when a GPU-watchdog kill was re-run inside the same job (once, on short steps). On `render_completed` it means the retry saved the render |
| `watchdog_phase` | string | `"load"` | 4.17.5 — present only when macOS's GPU watchdog stopped this job (on `render_completed`, the run that was then re-run): which phase the GPU was in, from the helper's own step lines. **Closed vocabulary**: `encode` (Gemma prompt encoding), `load` (the transformer loading), `denoise`, `decode` |
| `gpu_abort_retry` | bool | `true` | 4.19.6 — present only when a GPU abort that was not the watchdog (crash_line `gpu_internal` / `gpu_victim` / `gpu_other`) stopped prompt encoding and the job was re-run once in a fresh engine process after a pause. 5.0.23 — also set, together with `watchdog_retry`, when a GPU-watchdog kill in prompt encoding had no mitigation left to try (short steps and the shorter encode were already on) and got that same paused re-run. On `render_completed` it means the re-run saved the render |
| `helper_warm` | bool | `false` | 4.19.6 — LTX renders that ran in the warm engine process: `true` when the (last) run started in a process that had already finished a render, `false` when it started fresh. Absent for engines that do not use it. Tells whether prompt-encoding GPU aborts follow a warm process |
| `mem_pressure` | int | `1` | 4.19.16 — LTX and (5.0.79+) Hailuo H3 renders: macOS's memory pressure level when the render started (`1` normal, `2` warning, `4` critical). Absent when unread. Tells memory pressure apart from the render itself in small-Mac kills and refusals |
| `mem_avail_gb` | int | `8` | 4.19.16 — LTX and (5.0.79+) Hailuo H3 renders: the memory the kernel reported available when the render started, as the lower edge of `0, 2, 4, 6, 8, 12, 16, 24, 32, 64` GB. Absent when unread |
| `render_start_available_gib` | float or null | `14.2` | 9 Dec 2026: Available memory in GiB rounded to one decimal place, sampled immediately before the first model allocation (LTX, Hailuo H3, Image, Music, Speech), refreshed on each automatic retry attempt, after any memory hold, and at admission refusals. Always present on `render_completed`, `render_failed`, and `render_refused` (`null` by default when no valid reading was taken, never `0`). Uses the single versioned definition named in `render_start_memory_source` (`macos_memorystatus_v1`: `hw.memsize * kern.memorystatus_level / 100 / 2^30`, direct in-process read only, never mixed with `vm_stat` and never spawns a process) |
| `render_start_memory_pressure_level` | string or null | `"normal"` | 9 Dec 2026: Coarse macOS memory pressure category sampled alongside `render_start_available_gib` from `kern.memorystatus_vm_pressure_level`. Closed vocabulary: `normal` (1), `warn` (2), `critical` (4), or `null` when unknown, unreadable, or before sampling. Always present on `render_completed`, `render_failed`, and `render_refused` |
| `render_start_memory_source` | string or null | `"macos_memorystatus_v1"` | 9 Dec 2026: Short version string naming the exact definition used for `render_start_available_gib` and `render_start_memory_pressure_level`. Closed vocabulary: `macos_memorystatus_v1` (or `null` when no valid reading was taken, on non-macOS, or when the direct reader is unavailable). Always present on `render_completed`, `render_failed`, and `render_refused`. Keeps future definition changes cleanly separated in aggregates |
| `peak_mem_gib` | int | `18` | 8 Dec 2026 — Whole-GiB, MLX allocator peak (not total system memory), rounded to the nearest 1 GiB (minimum 1), on `render_completed` and `render_failed`. Read only from metrics an engine already emits (LTX helper MLX peak, Hailuo H3 runner `metrics.json`, MiniMax-H3-Image, cold/batch P-H3-Image, H3 Restyle, Ming-Image metrics, FLUX 3 worker receipt, Speech `done` event, Music sidecar); decimal-GB engine outputs are converted to GiB before rounding. No extra sampling thread or measurement cost; absent when the engine does not measure it, on warm P-H3-Image worker requests (no per-request reset), or when a run fails before emitting a peak (LTX failures report completed phases only; Speech and Music emit after exit; H3 retries report the last attempt). Never accepts request-provided parameters or `memory_plan` estimates |
| `min_avail_gib` | int | `4` | 8 Dec 2026 — Lowest available system memory (GiB) seen during the render, rounded to the nearest 1 GiB (`0` or higher), on `render_completed` and `render_failed` when the engine already samples it (Music memory guard sidecar). No extra sampling thread; absent when not sampled during the render |
| `mem_override` | bool | `true` | 29 Nov 2026 — Hailuo H3 only, present only when the person pressed **Try anyway** on a "not enough free memory" refusal, so the run started although the memory check said other apps held the memory. Whether these finish (`render_completed`) or fail (`render_failed`, e.g. `metal_oom`) is what decides whether the check itself can be loosened |
| `source` | string | `"storyboard"` | v4.9.7 — which surface queued the job. **Closed vocabulary**: `form`, `batch`, `storyboard`, `characters`, `image_studio`, `retry`, `api`, `chain` (an Upscale ×2 queued automatically behind an H3 draft), `bench` (a Phosphene Bench step, see [`bench_result`](#bench_result)), `unknown`. Makes "how much of the rendering is Storyboard" a one-click breakdown |
| `via` | string | `"remote"` | 9 Dec 2026 — present as `"remote"` on `render_completed` and `render_failed` only when the render was queued from Phosphene Remote (else absent; omitted on `render_refused`). Splits normal fleet render health by Remote vs Mac without sending phone IDs |
| `pro_speedup` | bool | `true` | Pro edition `render_completed` for engines with a runtime execution receipt (`ltx` video and Re-voice, `h3` text/image/remake renders, `ming` image renders, and `ph3image` image renders; absent on Free renders, on failed or refused renders, and on engines without a runtime speed-up receipt): whether a Pro speed-up actually ran (`true`) or it rendered at Free speed / feature-only (`false`). For a multi-image Ming-Image batch, `true` if any successful candidate in the batch used Faster Ming-Image. Used to spot silent fallbacks to Free speed quickly |
| `pro_fast_draft` | bool | `false` | Pro edition `render_completed` for receipt-backed engines: whether a Pro Fast draft actually ran (`true` or `false`; reports actual execution, never the form switch alone) |
| `pro_profile` | string | `"pro"` | Pro edition `render_completed` for receipt-backed engines: coarse label for the Pro profile that ran. **Closed allowlist**: `pro` (LTX Pro speed-up), `pro_fast_draft` (LTX Pro Fast draft), `ming_faster` (Faster Ming-Image — including a mixed batch where at least one successful candidate used it), `h3_high_i2v` (Pro Hailuo H3 High picture-to-video), `h3_pro_d1` (Pro H3 fast blocks), `h3_pro_stacked` (Pro H3 stacked acceleration), `hp1` (Hailuo H3 Pro profile hp1), `h3_references` (Pro H3 References), `ph3image_fast` (Pro P-H3-Image Fast), `revoice` (Pro Re-voice), or `none` (rendered at Free speed). Anything outside this list is dropped — never free text, prompts, paths, or IDs (the 5.0 slugs `h3_flex_turbo`, `h3_fast_draft`, `h3_ultra_draft`, `h3_remake_exact`, `h3_remake_fast` moved to Free in 5.1 and report `pro_speedup: false, pro_profile: "none"`) |
| `h3_profile_reason` | string | `"not_installed"` | 8 Dec 2026 — Pro edition `render_completed` for Hailuo H3 renders that ran the ordinary path (absent when `hp1`, `hp2`, `hp3`, `hp4` or another Pro speed-up ran, absent on Free renders, absent on failed or refused renders, and silenced by analytics opt-out): the existing admission reason code explaining why the ordinary path ran. **Closed allowlist** (`m5_receipts.H3_PROFILE_REASONS`): `not_installed`, `not_available_yet`, `engine_outdated`, `pro_setup`, `ram`, `memory_avail`, `pressure_level`, `memory_unknown`, `low_memory`, `opted_out`, `speed_best`, `speed_turbo`, `speed_flex`, `speed_flex_turbo`, `speed_not_flex_turbo`, `speed_conflict`, `steps_pin`, `user_lora`, `references`, `reference_image`, `mode`, `cell`, `length`, `geometry`, `pack_incompatible`, `size_mismatch`, `notice_missing`, `missing_notice`, `notice_mismatch`, `not_file`, `sha256_mismatch`, `stale_cache`, `verify_failed`, `launch_failed`, `fallback`, `out_of_memory`, `other`. Server-stamped only (never read from request parameters); anything outside this list is dropped — never free text, prompts, paths, or IDs |
| `pro_speedup_skip_reason` | string | `"memory"` | 9 Dec 2026 — Pro edition `render_completed` for LTX video renders where the Pro speed-up did not run (absent / null on Free renders, absent when `pro_speedup` ran, absent on non-LTX engines, absent on failed or refused renders, and silenced by analytics opt-out): why the Pro speed-up did not run on this clip. **Closed allowlist** (`pro_speedup.SKIP_REASONS`): `switched_off`, `shape`, `quality`, `character_or_styles`, `not_ready`, `engine_contract`, `memory`, `other`. Server-stamped only (never read from request parameters); anything outside this list is dropped — never free text, prompts, paths, or IDs |
| `pro_install_state` | object | `{"hp1":"installed","ltx_speedup":"installed"}` | 9 Dec 2026 — Pro edition `render_completed` (absent on Free renders, absent on failed or refused renders, and silenced by analytics opt-out): closed-vocabulary install state per Pro speed-up lane (`installed`, `installing`, `waiting_disk`, `not_installed`, `not_applicable`, `contract_mismatch`, `contract_unknown`, `error`). Server-stamped only; no paths or personal data |

### `render_failed`

Same as `render_completed` (minus `first_render` and the Pro speed-up fields), plus:

| Field | Type | Example | Notes |
|---|---|---|---|
| `error_class` | string | `"metal_watchdog"` | **A closed 19-value taxonomy** (`refused`, `oom_jetsam`, `metal_watchdog`, `metal_oom`, `native_crash`, `helper_start_timeout`, `helper_exit`, `model_missing`, `model_corrupt`, `download_failed`, `venv_broken`, `bad_params`, `input_missing`, `file_missing`, `disk_full`, `export_failed`, `timeout`, `cancelled_race`, `other`). Classification runs on the original error text locally; **only the class leaves the machine.** `refused` is in the taxonomy but never rides on a `render_failed` event — it is the value that routes the event to `render_refused` instead, below |
| `oom` | bool | `true` | 8 Dec 2026 — Present as `true` on `render_failed` only when failure evidence is explicit (`error_class` is `metal_oom`, `crash_line` is `gpu_oom`, or a failed training job reported `train_error: "oom"`). Omitted on ambiguous kills (plain SIGKILL / `oom_jetsam`, `helper_exit`), non-OOM failures, `render_completed`, and `render_refused`; the existing `error_class` taxonomy is unchanged |
| `error_fingerprint` | string | `"a3f09c21e7b4"` | Only when `error_class` is `other`: 12 hex chars of the SHA-256 of the already-scrubbed first line. Lets "the same unknown error, 17 times, all on M1 Max" be counted without transmitting the text — the readable line stays in your own `state/usage-log.jsonl` |
| `error_signature` | string | `"RuntimeError: helper exited before first frame"` | **The only free-text field the panel sends**, see the scrubbing rules below. Kept for ONE transition release alongside `error_class`, then removed |
| `crash_line` | string | `"gpu_timeout"` | 4.19.2 — only when the LTX render helper died from a signal (SIGABRT, SIGSEGV, …): the **class** of the last native error line it printed, never the line. **Closed vocabulary**: `gpu_timeout`, `gpu_interactivity` (the two GPU-watchdog names), `gpu_hang`, `gpu_page_fault`, `gpu_oom`, `gpu_victim`, `gpu_internal`, `gpu_submissions_ignored`, `gpu_invalid_resource`, `gpu_not_permitted`, `gpu_device_removed` (4.19.4 - the remaining IOGPU/Metal command-buffer error names, split out of `gpu_other`), `gpu_other` (any other Metal command-buffer error), `resource_limit`, `cxx_exception`, `assertion`, `none` (no such line reached the panel). Why: until 4.19.2 the generic SIGABRT sentence quoted the watchdog line as an example, so every unexplained abort was counted as `metal_watchdog` (24 of 4.19.1's 37); those now count as `native_crash`, and this says what they were |
| `crash_phase` | string | `"start"` | 4.19.2 — same condition as `crash_line`: how far the helper got, from its own step lines. **Closed vocabulary**: `encode`, `load`, `denoise`, `decode` (as `watchdog_phase`), `start` (before its first step line) |
| `train_error` | string | `"oom"` | 4.19.1 — only on a failed **training** job (`mode: train`): why it stopped. **Closed vocabulary**: `oom` (MLX/Metal could not allocate, or macOS killed the trainer with SIGKILL), `missing_file` (incl. the LTX-2.3 training weights not downloaded: the trainer now checks them first and stops within seconds), `caption_check` (the captions carry another trigger), `disk_full`, `import_error` (the venv is missing a package), `nan_loss` (the loss stopped being a number for 10 steps in a row; the trainer now stops there), `other`. The trainer classifies its own exception by TYPE first and then by MLX's fixed allocation-failure fragments (`lora_lab/failure.py`), sends the word in its `error` event, and the panel forwards it only if it is on this list. Never a path, caption, trigger or message: those stay in the Logs tab and `<dataset>/train.log`. Before 4.19.1 every one of these reached the fleet as `helper_exit` + "training exited with code 1"; that sentence and its `error_class` stayed until 4.19.17, when the card started showing the trainer's own sentence (so `error_class` for a training failure now follows that sentence, and `error_signature` is the fixed line described under `train_stage`). Read training failures by `train_error` + `train_stage`, not `error_class` |
| `train_stage` | string | `"preprocess"` | 4.19.17 — only on a failed **training** job, next to `train_error`: where the trainer stopped. **Closed vocabulary** (`lora_lab/failure.py` `TRAIN_STAGES`): `models`, `caption`, `config`, `ingest`, `crop`, `preprocess`, `train`, `publish`, `sidecar`, `validate`, `verify`, `unknown` (the trainer died before it said; then `train_error` is read from the last traceback line's exception TYPE). From 4.19.17 a training failure's `error_signature` is the fixed line `training stopped: <train_error> (stage <train_stage>)` built from these two words, because the card now shows the trainer's own sentence (which can quote a trigger or file name) and that text never leaves the Mac. A run that died with no word and no traceback still sends "training exited with code N" |

Cancelled jobs are **not** reported — a user cancelling is not a signal about
the software.

Neither are **refusals** — those get their own event, next.

> **⚠️ A SERIES CHANGES SHAPE FROM v4.6.1 — `model_missing` gains, `other`
> loses.** Four render faults that mean *"your Hailuo H3 clone is older than
> this panel"* (its runner has no `--lora`, no `--first-frame`, or no
> `--chain-windows`) used to classify as `other`, because each raise site wrote
> its own sentence and no needle matched any of them. They are not unknowns:
> they are one well-understood fault with one remedy — re-run **Install Hailuo
> H3**, which keeps every weight already on disk. On the owner's ruling
> (2026-08-23) they now classify as **`model_missing`**, matched on the shared
> phrase `H3_RUNNER_BEHIND` (`the installed Hailuo H3 runner is behind this
> panel`) so a fifth flag added later is classified without another edit.
>
> Consequences for anyone reading the fleet: a step up in `model_missing` and a
> step down in `other` at that release is **this change, not a regression**, and
> the affected `error_fingerprint` values stop being emitted entirely (a
> fingerprint rides only on `other`). Do not compare `model_missing` across the
> boundary without saying which side you are on.

> **⚠️ A SECOND SERIES CHANGES SHAPE FROM v4.6.1 — `input_missing` gains, and
> it was previously EMPTY.** Its needles were `does not exist` / `no longer
> exists`, and **no raise site in this codebase has ever said either** — every
> one of them says *not found*. So the class matched nothing at all, and the
> widest-spread real failure in the fleet (`image not found: <path>` — 35 events
> across 22 people in 14 days) sat in `other`. It now matches, on the
> colon-anchored `not found:` plus `no longer on disk`.
>
> The same change fixed a **misclassification driven by the user's own
> filesystem**: classification runs on the raw error text *including the path*,
> and `download_failed` matches the bare word `download`, so a missing reference
> image living in `~/Downloads` was counted as a failed fetch. `input_missing`
> is now asked before the loose half of `download_failed` (a single needle,
> `repo not found`, is hoisted above it so a hub lookup stays a fetch fault).
>
> So at that release expect: `input_missing` to go from ~zero to a real number,
> `other` to drop again, and a small, permanent drop in `download_failed`. All
> three are this change.

### `feature_used` (v4.9.7)

The surfaces render events cannot see. One event per action, no free text.

| prop | type | example | why |
|---|---|---|---|
| `feature` | string | `"storyboard_plan"` | **Closed vocabulary**: `images_beta` (5.2.18: one press of an Images Beta tool, sent by the page; `detail` is one of `open` (the Images tab opened, once per page load), `select`, `cut_out`, `split_layers`, `extract`, `erase`, `magic_erase`, `upscale`, `generate`, `add` (pins), `expand`, `retry`, `text`, `save`, `animate`, `community`, `export_psd`; the 3D Director of Phosphene Pro has a closed list of its own buttons, sent the same way; never the picture, prompt, path or model), `storyboard_plan`, `storyboard_export`, `editor_open`, `editor_export`, `civitai_download`, `sample_character`, `train_start`, `enhance_prompt`, `train_refused`, `first_clip` (18 Nov 2026: the first-run starter card's one-click first video; `detail` is `shown` once it has stayed on screen for two seconds, `pressed`, `dismissed` (its X), `done`, sent by the server when the starter's render finishes, `h3_next` (6 Dec 2026: Try Hailuo H3 pressed on the first video's ready card) or `h3_toast` (Try it pressed on the one-time "Hailuo H3 is ready" toast); each at most once per install, and nothing is spent or sent with analytics off), `h3_write` (5.0.78: H3's Write it for me produced a prompt; `detail` is the clip length such as `5s`, never the prompt), `enhance_prompt` is sent by the server when an Enhance succeeds, with the mode (`t2v`, `i2v`, `a2v`) as `detail` (from 2026-10-19; before that nothing sent it, so earlier zeros mean unmeasured, not unused). `share` (the clip toolbar's Share: a caption with the Phosphene link copied and the file selected in Finder; only that the button was used is sent, never which clip). Unknown names are dropped locally, never sent. `train_start` fires only past `/train/start`'s RAM refusal (SYS-41) — a refused click counts as `train_refused` with `detail: "ram"` instead, or (4.19.17+) `detail: "models"` when the LTX-2.3 training weights are not downloaded |
| `detail` | string | `"nle"` | Optional, lowercase `[a-z0-9_.-]` only, ≤32 chars — a sub-choice within the feature |
| `version` | string | `"4.9.7"` | As on `app_boot` |

### `app_updated` (v4.9.7)

Sent once at the first boot after the running version changed. Answers "did people move to the new release" without a per-install join across `app_boot` rows.

| prop | type | example | why |
|---|---|---|---|
| `from_version` | string | `"4.9.5"` | The version the previous boot ran (kept locally in settings) |
| `to_version` | string | `"4.9.7"` | The version now running |

### `update_prompt` (v4.9.7)

How the update pop-up and banner are answered — the only way to know whether the "please update" surfaces work.

| prop | type | example | why |
|---|---|---|---|
| `action` | string | `"later"` | **Closed vocabulary**: `shown`, `update_now`, `later` (the pop-up), `banner_update`, `banner_later` (the banner), `restart_needed` (the "Restart to finish update" pill, once per page load) |
| `version` | string | `"4.9.5"` | The version that was prompted |

### `install_step` (v4.16.0)

The dark half of the funnel. In the 14 days to 2026-09-19, **577 installs
reported in and only 44.5% of them ever rendered** — 278 booted once and were
never seen again. Between `app_installed` and the first `render_*` the panel
said nothing, so *"they tried and it was broken"* and *"they looked and left"*
were the same shape in the data. These events tell those apart.

**`first_use` (growth pass, 2026-10-19).** Pinokio auto-runs Start the moment
the install finishes, so `first_boot` can fire with nobody at the screen. In
the 2026-09-20 → 10-11 cohorts, 20% of new installs booted once and never
rendered, and three in four of those sent nothing but the boot events. The
page now reports one `first_use` the first time anyone clicks or presses a key
on it (a hover or scroll does not count), which separates "nobody ever looked"
from "looked and left". Nothing about what was clicked is sent.

**At most one event per step per install, ever** — with one deliberate
exception: `engine_env` reports again when its answer *changes* (outcome, or
from 4.17.5 the `cause` of a failure), because a broken environment that gets
repaired is the most useful transition on this event. This is not a heartbeat and the panel still has none.

| prop | type | example | why |
|---|---|---|---|
| `step` | string | `"engine_env"` | **Closed vocabulary**: `first_boot` (the panel came up), `engine_env` (its Python environment can run a render), `weights_check` (the base model is on disk), `first_queue` (a job reached the worker — someone pressed Render), `first_use` (someone clicked or typed on the panel page for the first time — reported by the page, the only step it may report; always `ok`) |
| `outcome` | string | `"failed"` | **Closed vocabulary**: `started`, `ok`, `failed`, `skipped` |
| `error_class` | string | `"venv_broken"` | Only on `failed`, and only from the same closed taxonomy `render_failed` uses |
| `cause` | string | `"network"` | 4.17.5 — on a failed `engine_env`, and from 5.0.101 on a failed `weights_check`: WHY, one word. On `weights_check` it is one of three: `disk` (the base model's folder is not there: the download never finished or the models folder points at a path that does not exist; here it does NOT mean a full disk), `other` (the folder is there but holds no model files: a partial download), `unknown` (the folder could not be read). On `engine_env`: **Closed vocabulary**: `network` (a package server could not be reached), `timeout` (downloads timed out), `disk` (disk full), `uv_error` (the package tool could not resolve or build), `python_missing` (the venv's Python does not run), `installing` (Pinokio's Install was still writing the venv when the panel looked - reported again when it finishes), `mismatch` (4.19.4 - the packages are all there but transformers refuses the version of one of its own dependencies, e.g. tokenizers 0.23.3 under transformers <5.13; read from the venv's files by the panel, Repair engine fixes it), `other`, `unknown` (no installer record: an install that stopped before the engine step, or one older than 4.17.5). Read from the installer's own record (`ltx-2-mlx/env/.phosphene_engine_result.json`, written by `scripts/pinokio/ltx_engine_env.sh` in these words via `install_cause.sh`) - never from its output text |
| `version` | string | `"4.16.0"` | The build that reported it |
| `ram_gb` | int | `16` | SYS-16: lets `first_queue` (this event) be sliced the same way `render_completed`'s `first_render` already is — the reviewer's finding was that activation is LOWEST on the machines that struggle most (36 GB 53%, 8 GB 57%, 16 GB 63%), and answering "first_queue vs first_render, per tier" needed this on both events, not a join against `app_boot` by install_id |

**What this event deliberately does not carry**, and why: no path, no file
name, no URL, no host, no byte count, and — unlike `render_failed` — **no
`error_signature` and no `error_fingerprint`**. An install-time error line is
the likeliest place in the whole product for a username-bearing path to
survive scrubbing, and the class on its own answers the question the event
exists to ask.

### `update_outcome` (v4.16.0)

Whether pressing **Update** actually produced a new version. 139 people
pressed it in 14 days; 116 ran something new afterwards and **23 did not**, and
nothing in the data could say whether the pull failed or the app never
restarted. `app_updated` cannot answer it by construction — a failed update
emits nothing at all.

The panel records the version you pressed Update *on* (one string, in local
settings) and reads it on the next boot: a different version means it landed,
the same version means it didn't. The marker is cleared when it is read.
4.17.5: the marker also carries the build's SHA (`4.17.4@<sha>`), so a new
build under the same VERSION counts as landed; and an in-panel Update whose
pull moved nothing ("Already up to date") clears the marker instead of asking
for a restart - the two false `restart_pending` failures on 4.17.4 were people
pressing Update on the build they already ran.

| prop | type | example | why |
|---|---|---|---|
| `stage` | string | `"restart_pending"` | **Closed vocabulary**: `running_new` (a new version is running), `restart_pending` (same version came back) |
| `outcome` | string | `"failed"` | **Closed vocabulary**: `ok`, `failed` |
| `from_version` | string | `"4.15.0"` | The version Update was pressed on |
| `version` | string | `"4.15.0"` | The version now running |

### `separator_install` (v4.17.4)

Whether the Lip-sync voice separator (demucs, "Listen to the voice only")
actually installed, by which path, and if not, why. On 4.17.3 a 16 GB Mac
updated with the panel's own Update (a pull plus a restart, which never runs
the post-update step that installs it): its queued voice-only jobs were
refused at once and nothing in the data said the separator was missing. The
installer now records its outcome next to the weights; the panel reports
that record once at the next boot, and reports its own installs (at start-up,
for a waiting job, or from the form's Install button) when they finish.

| prop | type | example | why |
|---|---|---|---|
| `outcome` | string | `"failed"` | **Closed vocabulary**: `ok`, `failed` |
| `via` | string | `"update"` | **Closed vocabulary**: `install` (install.js), `update` (the Pinokio Update), `panel_boot` (the panel found it missing at start-up), `panel_job` (a voice-only job needed it), `panel_form` (the Lip-sync form's Install / Try again) |
| `error_class` | string | `"pip_failed"` | Only on `failed`. **Closed vocabulary**: `no_venv`, `pip_failed`, `import_failed`, `weights_failed` (the package works, the 80 MB model did not download - it downloads on first use), `timeout`, `spawn_failed`, `other` |
| `cause` | string | `"network"` | 4.17.5 — only on `failed`, when the installer recorded why: the same closed words as `install_step.cause` (`network`, `timeout`, `disk`, `uv_error`, `python_missing`, `other`). `a2v_stems_deps.sh` now retries a network/timeout package failure 3 times and the model download 4 times (resuming) before it reports one |
| `ready` | bool | `true` | Whether a voice-only render can run now |
| `weights` | bool | `false` | Whether the separator's model is on disk |
| `version` | string | `"4.17.4"` | The build that reported it |
| `ram_gb` | int | `16` | Same machine class as `install_step` |

No installer output, no path, no host, no byte count: the class is read from
a record the installer writes in closed words, never parsed out of pip's text.

### `broadcast_seen` (v4.9.7)

One event when a developer broadcast (`BROADCAST.json`) is acknowledged. No text — which message is derivable from the date.

### `queue_paused_breaker` (v4.9.7)

The queue paused itself after three identical failures in a row - or, from
5.0.14 (4.19.19), after ONE when the render helper could not start because a package in
the engine will not import (`helper failed to start: ... ImportError`): a
broken install no retry renders through. Those fire with `n_failed: 1` and
`error_class: "helper_start_timeout"`.

| prop | type | example | why |
|---|---|---|---|
| `n_failed` | int | `3` | The streak length when it fired |
| `queued` | int | `12` | Jobs left waiting |
| `error_class` | string | `"model_missing"` | The same closed taxonomy as `render_failed` |

The browser reports `update_prompt`, `broadcast_seen`, `pro_click` (its `where`, `action`, `plan` and `bar` words only), `support_click` (its `where` and `bar` words only), the `feature_used` values `editor_open`, `editor_export`, `enhance_prompt`, `share` and `images_beta` (its closed `detail` words only), and the single `install_step` value `first_use` through **one** route, `POST /analytics/ui`, which allowlists every (event, value) pair and answers 400 to anything else. Everything else is emitted server-side.

### `render_refused`

Once per job the panel **declined on purpose**. Same fields as
`render_failed`, except that the three error fields are replaced by one:

| Field | Type | Example | Notes |
|---|---|---|---|
| `refusal` | string | `"ingredients_generation"` | **A closed vocabulary** — `ingredients_generation`, `hardware_tier`, `h3_ram` (5.0.20+ also the H3 runner's own "This Mac cannot make this clip:" admission sentence, exit 76), `h3_mode`, `h3_lora_slots`, `stale_engine` (v4.9+: a 2.5 render refused because the vendored engine predates the Gemma 4 tower — remedy is a second Update click). `image_ram` (v4.9.3+: the Image Studio memory guard — the engine holds more weights than this Mac can hold, or too little is free right now). `pack_missing` (v4.9.3+: High / Keyframes / Extend chosen on a Mac that has not downloaded the Q8 add-on — remedy is Settings → Models). `vocal_separator` (4.17.x+: Lip-sync with "Listen to the voice only" on an install whose vocal separation is missing — remedy is the form's own Install button). `licence_required` (4.19.8+: a model whose licence asks for an "I accept" - Hailuo H3, Ideogram 4, YuE2, FLUX.1 Krea [dev], Bria FIBO - before it was accepted on this Mac; remedy is the licence screen, once). `speech_ram`, `speech_installing`, `speech_consent` (Audio → Speech: a Mac under the 16 GB floor, a line queued while Speech installs, a cloned voice without the voice-owner confirmation). `pack_incomplete` (4.19.16+: an LTX render on a pack that is not completely on disk and is not downloading, named file by file; remedy is Repair. Before 4.19.16 these were `render_failed`; a pack that is still downloading now waits instead). `memory_low` (4.19.16+: a Mac with 24 GB or less whose prompt encoding macOS stopped in the last 30 minutes, still short of memory after a 90 s wait; remedy is quitting other apps. 5.0.20+: also Hailuo H3 on the low-memory plan when the runner says other apps hold the memory it needs, still so after a 5-minute wait, and the runner's own exit-77 sentence; before that these were `render_failed`, "This Mac can make this clip, but other apps are using the memory right now"). `train_models` (4.19.17+: a training run whose LTX-2.3 weights - the base pack or the full-precision dev transformer - are not on this Mac; refused at Start, at Retry and before the trainer spawns, with the Train tab's Download all. Before 4.19.17 these were `render_failed` with `train_error: missing_file`, one Mac 22 times in an hour). `lora_mismatch` (4.19.17+: an Image render with a FLUX.2 LoRA made for another FLUX.2 size - a [klein] 9B or [dev] adapter on the [klein] 4B that Auto and Klein-Edit run - stopped before the engine starts; remedy is un-picking it. Before 4.19.17 these were `render_failed` with mflux's `[matmul] Last dimension of first input`). `image_refs` (4.19.17+: an Image render with more reference images than its engine takes - 3, FLUX 3 10 - reaching the worker; /queue/add refuses it first. Before 4.19.17 these were `render_failed`, "This engine supports at most 3 reference images."). `image_disk` (4.19.17+: an Image engine whose first download does not fit on the disk that holds the image models - the model's real download size, less what an interrupted download left, plus 2 GB; remedy is freeing space. Before 4.19.17 these were `render_failed`, "pre-flight: only N GB free on the HF cache volume", against a flat 10 GB). `input_unreadable` (5.0.14+ / 4.19.19+: a Control or Colorize source clip that is on disk but cannot be read as a video - incomplete, damaged, no video track - refused before any model loads and at /queue/add, with the reason. Before that these were `render_failed` with a bare `ffprobe failed:` from the engine). `h3_text_encoder` (Hailuo H3 small pack: a clip with a picture - first frame, a reference, Extend, Add sound or a chained 10/15 s clip - while the pack's picture policy is full-encoder and the 28.2 GB H3 text encoder is not on this Mac; refused at /queue/add and before the runner starts, with a one-click download). Which guard said no. No free text, no fingerprint: the message is our own copy, so there is nothing to scrub and nothing unknown to count |

#### The rule — a refusal is not a failure

This is the distinction the two event names exist to keep apart, and it is
the one thing on this page most likely to get quietly re-merged by someone
adding a chart:

> **`render_failed`** — the engine tried and something went wrong. A bug, a
> crash, a missing file, an out-of-memory. Every one of these is a defect
> report.
>
> **`render_refused`** — the panel understood the request perfectly and
> declined it, because *this install* cannot serve that capability: the wrong
> hardware tier, the wrong engine, or the wrong model generation. Nothing
> broke. No GPU time was spent. The message names the way out.

**Therefore: `render_refused` is not in the failure rate, is not in the render
count, and is not in the engine mix — neither numerator nor denominator.** A
refusal did not render, so counting it as a render (successful *or* failed)
makes both numbers lie.

The capture boundary checks known refusal signatures as well as the worker's
typed refusal. This applies to both asynchronous and synchronous capture,
before the local log or network delivery, and removes fault fields from a
refusal event. Ingredients on an incompatible generation is refused before
generation setup. Existing events on the server are not rewritten by this fix.

An image subprocess exiting with SIGABRT is a `native_crash` unless its log
explicitly reports an allocation failure, in which case it is `metal_oom`.
A download progress line alone does not establish either a network fault or
an out-of-memory fault.

**Why a separate event rather than an `error_class` value.** Both were built
and the event won. A class value keeps one event and one funnel, but it makes
every query that touches failures carry an `error_class != 'refused'`
exclusion — in this file, in `_USAGE_FLEET_QUERIES`, and in every PostHog
insight anyone writes afterwards. One forgotten exclusion silently restores
the exact bug this replaced. A separate event name is right by default: a
query that asks about `render_failed` gets failures, always, without anyone
having to remember anything.

**What it is actually for.** A refusal is a *product* signal, not an
engineering one. The right reading of a tall `refusal` bar is "the UI offered
a control that can never work on that install" — the fix is upstream, in the
form, not in the engine. That is precisely how this event came to exist: on
2026-08-23 the largest single `render_failed` signature in the whole fleet
turned out to be the Ingredients-on-2.5 refusal — 65 events from 16 different
people, all of them clicking a button that could not possibly succeed. The
guard was right; offering the button was not. Both were fixed in the same
change.

**2026-08-28 — the `h3_ram` slug's WORDING moved; the series did not.** That
refusal used to say "Hailuo H3 needs about 64 GB of unified memory", a number
neither of the product's two floors has ever been (60 on the bf16 lane, 46 on
the Q8 DiT lane). It now says one of three things, one per RAM band — see
`h3_ram_verdict()`. The slug, the event and the series are unchanged, and
`_ANALYTICS_REFUSAL_REASONS` gained needles for the two new sentences **while
keeping the retired one**, so a replayed pre-2026-08-28 usage log still
classifies as `refused` instead of falling back into `other`. Nothing raises
the old sentence any more. Counts across the cutover stay comparable; a rise
in `h3_ram` after it is a real change in who is being refused, not a rewording
artefact.

**A refusal still shows as an error in your own panel.** The job lands in
history with a red card and the refusal text, because nothing was produced
and that is honest. The queue does not gain a fourth status. The split is in
what gets *counted*, which is what was wrong.

#### How `error_signature` is scrubbed

In this order:

1. **First line only.** Tracebacks and multi-line detail are discarded.
2. **Exact content redaction.** This job's prompt, negative prompt, music lyrics, music style, image
   path, audio path, output path, character name and training-job id are
   removed by exact substring match → `<redacted>`. This is the defense that
   matters: the realistic leak is an exception that quotes your prompt back.
3. **Path stripping.** Anything shaped like an absolute path — `/Users/…`,
   `~/…`, `/private/var/…`, `/Volumes/…`, or any run of two or more path
   segments — becomes `<path>`.
4. **Truncation to 120 characters.**

Strings shorter than 6 characters are not redacted, so a terse prompt can't
blank out ordinary words in an error message.

### `pack_state_change`

Fired at boot when an optional pack's installed state differs from the
previous boot. At most four per boot; usually zero.

| Field | Type | Example |
|---|---|---|
| `pack` | string | `"h3"` — one of `h3`, `sharp`, `q8`, `qwen` |
| `from` | bool | `true` |
| `to` | bool | `false` |

A `true → false` transition means a pack that *was* installed is no longer
detectable — a broken install, not a user choice. This is the whole reason
this event exists: nothing else in the panel notices that today.

### `model_download` (5.0.42)

Fired once when a model pack download started from the Studio finishes or gives up. It says
which kind of place served the files, so a fall-back to our own server (which costs us
bandwidth) is visible. GitHub is asked first; Hugging Face and our server are backups.

| Field | Type | Example |
|---|---|---|
| `pack` | string | `"q8_25"`: a key from required_files.json, `"code"`, `"engine"`, `"h3"` or `"uv"` (the Mac app's setup downloads), else `"other"` |
| `outcome` | string | `"ok"` or `"failed"` |
| `source` | string | `"github"`, `"hf"`, `"own"`, `"mixed"` or `"none"` |
| `from_github` / `from_hf` / `from_own` | int | files served by each kind of place |

The Mac app's first setup downloads before the Studio runs: its setup notes the same counts
in a local file (`state/download_sources.jsonl`) and the Studio sends them once when it
starts, then deletes the file. With analytics off nothing is sent.

No address, no file name, no path, nothing about you.

### `download_step` (29 Nov 2026)

`model_download` only says how a download ended. People who quit while a model was still
downloading sent nothing, so the wait before a first video could not be seen. `download_step`
sends each download's beats: it started, it passed 25 / 50 / 75 %, and how it ended.

Lanes: every model pack the Studio downloads (Settings -> Models, the first-run chooser, the
background downloads after install, a repair), Hailuo H3 (the in-app download), the music
engine, Speech and the quick picture model (FLUX.2). The Mac app's own first-setup download is
reported by the app (`mac_setup`), not here. MiniMax-H3-Image is not covered yet.

| Field | Type | Example |
|---|---|---|
| `pack` | string | `"ltx25_q4"`: a key from required_files.json, `"h3"`, `"music"`, `"voice"`, `"flux2"` or `"flux3"` (5.0.98: FLUX.3 [klein] from the first download page), else `"other"` |
| `step` | string | `started`, `p25`, `p50`, `p75`, `finished`, `failed` or `gave_up` |
| `size` | string | what the whole download weighs: `<1`, `1-5`, `5-20`, `20-50`, `50+` GB, or `unknown` |
| `resumed` | bool | it carried on from files already on disk; a resumed download does not send again the milestones it had already passed |
| `repair` | bool | present only on a repair (only the missing or damaged files) |
| `minutes` | string | on `p25`..`p75`, `finished`, `failed` and `gave_up`: time since it started, `<1`, `1-5`, `5-15`, `15-30`, `30-60`, `60-120`, `120+` |
| `reached` | int | on `failed` and `gave_up`: the last milestone passed, `0`, `25`, `50` or `75` |
| `how` | string | on `gave_up` only: `cancel` (Stop or Pause was pressed, sent at once) or `quit` (Phosphene closed, crashed or the Mac restarted mid-download; sent on the next start) |

The downloads in progress are listed in `state/download_inflight.json` (pack word, start time,
milestone) so a quit can be reported on the next start; the file is removed when nothing is
downloading. A download handed over to another fetcher (the Mac app writing the same pack)
sends no end beat. With analytics off nothing is sent, and the file holds nothing else.

### `model_choices_shown` (29 Nov 2026)

Sent when the first-run model chooser opens (not Model Center), once per install for each
different way it offered Hailuo H3, never per tick. It answers "was H3 offered" next to
`model_choices` ("was it chosen").

| Field | Type | Example |
|---|---|---|
| `choice_schema` | int | `1` |
| `h3_offered` | bool | the H3 card could be ticked now (fits this Mac's memory and disk, and is not installed) |
| `h3_fit` | string | `ok`, `tight`, `too_big`, or `absent` |
| `h3_why` | string | when tight or too big: `memory` or `disk`; else empty |
| `h3_recommended` | bool | the chooser pre-ticked H3 |
| `h3_installed` | bool | H3 is already usable |
| `video_no_space` | bool | 16 Dec 2026: no video model fitted the free space on the drive the models are on now, so the chooser showed how much to free instead of a pre-ticked model (a second event with `false` follows when they free space and check again; a Mac app user may still pick another drive). `h3_recommended` is `false` while this is `true` (nothing is pre-ticked) |

`model_choices` (below) also carries `h3_offered` and `h3_recommended` from 29 Nov 2026, and `choice_fast_first` from 6 Dec 2026 (true when LTX-2.5 and Hailuo H3 were both chosen on a Mac under 48 GB and LTX-2.5 downloads first).

### `star_prompt`

Fired when someone answers the one-time GitHub star ask — at most once per
install, and only on a deliberate click. Nothing fires when the ask is
ignored or dismissed.

| Field | Type | Example |
|---|---|---|
| `via` | string | `"link"` — one of `link` (opened the repo) or `already` (said they had already starred) from the update banner and the header star; or, from the one-time card after the third finished render (2 Nov 2026; the fifth until 12 Nov 2026), `card_shown`, `card_star` (opened GitHub), `card_star_inapp` (starred in place with one click, through the Mac's own signed-in GitHub CLI; 4 Nov 2026), `card_waitlist` (the quiet Pro link under the star button, 5.0 line only; since 30 Nov 2026 it reads "Support Phosphene with Pro" and opens the Pro window, door `star_card`) `card_not_now` (the close button or Escape) or `card_review` (opened Phosphene Remote's write-a-review page in the App Store from the review line; 12 Nov 2026). A card retired unseen because GitHub says that account already starred sends nothing |
| `variant` | string | `"github"` — card values only (12 Nov 2026): `github` (the star card) or `remote` (the one review line shown instead on a Mac that has paired Phosphene Remote, known only from whether `state/remote/devices.json` lists a confirmed phone). Fixed when the card is shown. No device name, id or count |

The banner's two values are coerced in their handler: anything else becomes
`link`. The card's values come from `POST /star-prompt`, which refuses
anything else with 400 and sends each at most once per install: `card_shown`
when the card goes up, then one answer. The card is the one exception to
"nothing fires when the ask is ignored": `card_shown` is what makes its
answer rate measurable. No account, no username, no repo state — the panel cannot see whether
a star was actually given, and does not ask GitHub. `via` exists only to keep
"a click we caused" separate from "a click that told us we did not need to
ask", which is the whole question the ask was added to answer.

### `bench_result`

**Only on a click.** Sent when someone presses *Submit to the leaderboard* in
Phosphene Bench (Settings → Phosphene Bench) and confirms. Never sent by a run
on its own, never sent while analytics is off (the button says so instead), and
never sent for an incomplete run. One event per run: a submit sends **every**
complete run of the current suite stored on the Mac that has not been sent
before (`state/bench/`, `submitted.json` records which), so the leaderboard can
take each install's median rather than its best run. The panel delivers these on the click itself and marks a run as sent only when the receiver accepted it, so an offline click leaves the run for the next one.

Unlike `render_completed`, times here are exact seconds, not buckets: the person
asked for them to be published. Everything is still a hardware class or a
measurement; no prompt (the suite's prompts are fixed and are not sent anyway),
no seed, no path, no file name, no clip.

| Field | Type | Example |
|---|---|---|
| `schema` | string | `"phosphene-bench/1"` |
| `suite_id`, `suite_fp` | string | `"PB1"`, `"170df0bdfe5a"` — the frozen suite and the hash of its settings |
| `run_id` | string | `"9185f62deeec4ab4"` — random per run, so a re-sent run is counted once |
| `run_index`, `runs_total` | int | `2`, `3` — this run's place in the submit batch |
| `version`, `edition`, `distribution` | string | `"4.19.12"`, `"free"`, `"pinokio"` |
| `chip_family` | string | `"M4 Max"` |
| `gpu_cores`, `cpu_p`, `cpu_e` | int | `40`, `12`, `4` |
| `ram_gb` | int | `64` |
| `model_id` | string | `"Mac16,9"` — the model identifier, a hardware class shared by every Mac of that model |
| `os_version` | string | `"26.4"` (major.minor) |
| `power` | string | `"ac"`, `"battery"` or `"unknown"` |
| `low_power` | bool | `false` |
| `thermal_worst` | string | `"nominal"`, `"fair"`, `"serious"`, `"critical"` or `"unknown"` |
| `warmup_sec` | float | `42.0` — the untimed engine warm-up |
| `complete`, `eligible` | bool | `true`, `true` |
| `st_<step>` | string | `"done"`, `"failed"`, `"skipped"` or `"cancelled"` |
| `s_<step>` | float or null | `139.4` — wall seconds, the same job timer as `render_completed` |
| `mem_<step>`, `add_<step>` | float or null | `36.0`, `18.0` — GB of the Mac's memory in use at the step's peak, and how much the step added |
| `cv_<step>` | string | `"1024×576"` — the canvas that ran |

`<step>` is one of `ltx_quick_5s`, `ltx_balanced_5s`, `image_klein`,
`h3_draft_5s`. The full local record (the JSON file the Bench saves) has a few
more fields — macOS build, swap, the engine's own memory peak — that are **not**
sent. The public page (phosphene.video/bench) shows per chip and memory size
the median of each install's median, and how many installs; never an install
id. The renders a Bench run makes are ordinary renders and send their own
`render_completed` with `source: "bench"`.

### Agent counts

These events use the same switch, local log, random installation ID, timestamps and super properties described above.
With analytics off or on a marked test rig, there are no agent counts or rating question.
Each event is one occurrence. All six shared fields and the fields on its row are required.
Each value must match one of the listed words exactly. Extra fields invalidate the event.

* `build_tag` is the instruction revision. New work uses `a32`. Decisions about older work retain `a31`, `a30`, `a29`, `a27`, `a25`, `a23`, `a21`, `a20`, `a17`, `a15`, `a13`, `a11`, `a9`, `a7` or `a4`. `brief_kind` is `stock` or `edited`.
* `agent_kind` is `app`, `api`, `local` or `unknown`. `model_class` is `cloud`, `local`, `custom` or `unknown`.
* `run_style` is `vibe` or `plan`. `pass_kind` is `draft` or `final`.

| Event | When | Additional fields and allowed values |
|---|---|---|
| `agent_plan` | New plan, explicit edit, accepted job or removal before start | origin (agent, person), route (waiting, immediate), step (proposed, changed, started, dropped), revision (none, person, agent, both), actor (agent, person, system) |
| `agent_tool` | Completed operation | family (picture, clip, sound, board, plan, look), result (ok, refused, failed) |
| `agent_problem` | Unsuccessful operation, render or chat error | source (tool, render, chat), result (refused, failed), reason (memory, input, unavailable, dependency, lost, other) |
| `agent_shot` | First use of a shot in a cut, changed words or replacement picture requested | step (first, again, reworded, picture_redo), actor (agent, person) |
| `agent_retake` | Another clip requested in the same pass | actor (agent, person) |
| `agent_check` | Picture assessment or replacement requested after a flag | step (clear, flagged, redo) |
| `agent_quality` | Timed options offered on screen or final plans made | step (offered, accepted), choice (none, quick, sharper, largest), actor (person, agent) |
| `agent_schedule` | Scheduled start booked or resolved | step (waiting, sent, cancelled, changed, missed, blocked, interrupted) |
| `agent_cut` | First board cut per project and first move from drafts to all final | stage (draft, mixed, final, converted), elapsed (under10m, 10to59m, 1to5h, 6hplus, unknown) since first message, unknown on conversion |
| `agent_rating` | Question issued once per project, answered or dismissed | vote (shown, up, down, dismissed) |
| `agent_reason` | Optional selection after a negative rating | reason (story, characters, instructions, slow, other) |

The agent counts never include chat, instructions, names, prompts, seeds, files, media, exact model,
account, error text, scheduled time or project identifiers. The conversation goes to the agent you choose.
The rating has no text field. Inspect the `agent_` lines in `state/usage-log.jsonl` to see the local copy.

### `engine_selected` — not implemented, on purpose

The obvious way to count engine-picker usage is a ping per click. That adds a
network request to an interaction that currently has none, and it would be by
far the chattiest event in the system. The same question is answered for free
by the `engine` field on every render event plus the `packs.h3` field on
`app_boot`, so the picker is measured by what people actually render rather
than what they click. If clicks-without-renders ever become the question,
that's the point to add it.

---

## What is never sent

Not "we try not to send" — these are dropped by name before any payload is
built, and there's a test asserting it:

> `prompt`, `negative_prompt`, `override_prompt`, `caption`, `image`,
> `image_path`, `images`, `audio`, `audio_path`, `video`, `output`,
> `output_path`, `raw_output`, `native_output`, `path`, `paths`, `file`,
> `filename`, `files`, `dir`, `directory`, `root`, `first_frame`,
> `last_frame`, `refs`, `reference`, `seed_image`, `lora`, `loras`,
> `lora_path`, `lora_paths`, `character`, `trigger`, `trigger_words`,
> `hostname`, `username`, `user`, `email`, `home`, `command`, `cmd`, `argv`,
> `env`, `token`, `key`, `api_key`

No media file ever leaves the machine under any circumstance — there is no
code path that reads a rendered file for analytics purposes.

---

## The local log

Every captured event is appended to **`state/usage-log.jsonl`** *before* the
network is touched, and independently of whether the send then succeeds. One
JSON object per line:

```json
{"event":"render_completed","props":{"engine":"ltx","mode":"t2v","tier":"standard","duration_bucket":"2-5m","wall_sec_bucket":180,"resolution":"1216x704","canvas_class":"720p","frames":121,"version":"4.0.6","chip_family":"M4 Max","ram_gb":64,"os_version":"macOS 15","steps":8,"accel":"off","temporal_mode":"native","upscale":"fit_720p","upscale_method":"lanczos","schedule_preset":"default","chain_windows":1,"chain_prompts_used":false,"lora_count":0,"lora_kinds":"none","character_used":false,"audio_mode":"joint"},"install_id":"…","ts":1754400000.0,"at":"2026-08-05 17:40:00","utc":"2026-08-05T14:40:00Z"}
```

Two reasons it exists: it's the "this machine" data source for the Usage
section of the stats dashboard, and it means you never have to take this
document's word for anything — you can read exactly what the panel sent, line
for line, after the fact.

The file is capped at **5 MB**; at the cap the oldest half is dropped. It's
gitignored (both via `state/` and by basename) and never leaves your Mac.

---

## Owner setup — activating this

Both key fields live in **Settings → Anonymous usage analytics → Maintainer /
self-hosting keys**, and are stored in `state/panel_settings.json` (mode
`0600`). One of the two keys is committed and one must never be — that
asymmetry is the whole design.

### 1. The capture key — PostHog **Project API key** (shipped)

PostHog → *Project settings* → *Project API key* (starts `phc_…`). Write-only:
it can send events and do nothing else, which is why it is safe to hold on disk
and safe to commit. **Phosphene's own project key is already in the source** as
`ANALYTICS_KEY_DEFAULT`, and it is what a stock install reports with.

Paste a different one into **PostHog project key (capture)** to point a fork at
its own project. That field *overrides* the shipped key; clearing it falls back
to the shipped key rather than switching capture off. To send nothing, use the
toggle or `PHOSPHENE_ANALYTICS_DISABLED=1`.

Env override: `PHOSPHENE_ANALYTICS_KEY`.

### 2. The read key — PostHog **Personal API key** (never committed)

PostHog → *Personal settings* → *Personal API keys* → create one with **read**
scope on the project (starts `phx_…`).

Paste it into **PostHog personal API key (fleet view)**. This unlocks the
fleet numbers in the Usage section at <http://127.0.0.1:8199/stats>. It is
never used for sending, only for querying.

Env override: `PHOSPHENE_ANALYTICS_QUERY_KEY`.

### Self-hosting

| Variable | Default | Purpose |
|---|---|---|
| `PHOSPHENE_ANALYTICS_HOST` | `https://us.i.posthog.com` | Ingestion endpoint. Must accept a PostHog-shaped single-event `POST /i/v0/e/` |
| `PHOSPHENE_ANALYTICS_API_HOST` | `https://us.posthog.com` | Query API host for the fleet view |
| `PHOSPHENE_ANALYTICS_PROJECT` | `@current` | PostHog project id used in the query URL |
| `PHOSPHENE_ANALYTICS_DISABLED` | *(unset)* | `1` disables everything, overriding the setting |
| `PHOSPHENE_TEST_RIG` | *(unset)* | `1` sends events as normal but tags every one with `test_rig: true` (SYS-41). For the owner's own dev machine, a release-gate run, or a clean-room test install — anything that sends REAL telemetry on purpose (unlike an agent review worktree, which sets `PHOSPHENE_ANALYTICS_DISABLED=1` and sends nothing) but is not a real user. A fleet query excludes these with `WHERE NOT properties.test_rig`, instead of a hand-derived "which rows are probably the owner" heuristic. |

---

## The dashboard — `/stats` → Usage

The maintainer dashboard at <http://127.0.0.1:8199/stats> (127.0.0.1-only,
like every other panel endpoint) has a **Usage** section fed by
`GET /stats/usage`. Two tiers, one renderer:

- **`this mac`** — aggregated from `state/usage-log.jsonl`. Always available,
  needs no keys, works offline. Labelled *"this machine only — add a PostHog
  query key in Settings for fleet data"*.
- **`fleet`** — aggregated by PostHog across every install that has pinged.
  Requires the personal API key. Cached to `state/usage-fleet.json` for **6
  hours**; the section's *refresh* button bypasses the cache.

It shows: weekly active installs, renders this week, H3 share, error rate,
refusals this week, the top 5 error signatures of the last 7 days, the top
refusals of the last 7 days (with how many *distinct people* hit each — 65
refusals from 16 people is a product bug, 65 from one person is a bookmark),
version / chip / memory distributions, and a **pack-regression alert** that
turns red when any pack went `true → false` in the last week. Refusals sit in
their own tile and their own column, never inside the error rate.

The fleet view runs eleven read-only aggregate HogQL `SELECT`s against `events`.
Each is independent — one failing leaves that panel empty rather than
collapsing the view. If every query fails, the section falls back to local
data with a visible warning.

---

## Design notes

**Why default ON.** An opt-in version of this shipped on 2026-05-21 and was
reverted the next day (`da1d6f5`). It was off by default, which meant it would
have told us nothing even if it had stayed. The trade this version makes
instead: default ON *with a key that really ships*, paid for by a far smaller
payload, a one-line disclosure in the boot log the first time it runs, a
one-click off switch that stops the local log too, and a plain-text copy on
your own disk of every event that leaves.

**A correction, recorded rather than quietly fixed.** Until 2026-08-12 this
page said the public repo shipped no key and that a fresh clone sent nothing.
That stopped being true on 2026-08-09 (`acfbdc7`), when the project key was
committed on purpose — and the page kept saying it for three days. Nothing
extra was ever collected; the page was simply wrong about the default, which
for a page whose entire job is being checkable is the worse kind of wrong.
Adding an event or a field is a documentation change first: if `ANALYTICS.md`
and the dry-run suite aren't in the same commit, the commit is incomplete.

**Why it can't break a render.** `_analytics_capture()` builds the payload,
starts a daemon thread and returns. Delivery has a 2-second timeout and a bare
`except: pass` around the entire path. Nothing is retried and nothing is
queued — a dropped event is strictly preferable to state that outlives the
render it describes. Remote pairing counts use a background daily heartbeat, described below.

**Where it's wired.** Two call sites, both in `mlx_ltx_panel.py`:
`_analytics_boot()` in `__main__` (never at import time, so `import
mlx_ltx_panel` from a script sends nothing), and `_analytics_render_event()`
in `worker_loop`'s `finally` — the single point every job from every engine
passes through, so a future engine is counted for free.

---

## Verifying it yourself

```sh
# The dry-run suite: no network, no panel, isolated temp state dir.
python3 scripts/test_analytics_dryrun.py
```

56 tests covering: the shipped key is a write-only `phc_` project key and is
really the one that goes on the wire, the toggle and the env kill-switch each
produce zero sockets *and* zero log lines, the exact field set of every event,
every event name the panel can fire is documented on this page, the
refusal/fault fork (a refusal is `render_refused` and never a `render_failed`
carrying `error_class: refused`; a real crash is untouched; refusals stay out
of the local error rate), prompt/path
non-leakage (including a prompt quoted inside an exception), forbidden-key
dropping, the receiver directives riding on *every* event type, no `$ip` and no
`$geoip_*` key leaving the panel (either would empty the country column or
invent one) and the whole `$` namespace being unreachable from a call site,
bucketing, log rotation and the local
aggregates.

To watch it live, tail the local log while you render:

```sh
tail -f state/usage-log.jsonl
```

## Fleet dashboard tiles (HogQL)

The queries behind the **Phosphene Fleet** dashboard's tiles, kept here so the board can be rebuilt (PostHog → New insight → SQL → paste → Add to dashboard). Each is a one-click breakdown; none joins across installs.

**Activation — installs vs first renders per day (14d)**

```sql
select toDate(timestamp) as day, countIf(event='app_installed') as installs, countIf(event='render_completed' and toString(properties.first_render)='true') as first_renders
from events where timestamp > now() - interval 14 day group by day order by day
```

**Versions in use — active installs by version (7d)**

```sql
select properties.version as version, count(distinct distinct_id) as installs
from events where timestamp > now() - interval 7 day and event='app_boot' group by version order by installs desc
```

**Failure rate by version (7d)**

```sql
select properties.version as version, countIf(event='render_completed') as ok, countIf(event='render_failed') as failed, round(100*failed/greatest(ok+failed,1),1) as fail_pct
from events where timestamp > now() - interval 7 day group by version having ok+failed >= 10 order by version
```

**Why renders fail — error class (7d)**

```sql
select properties.error_class as class, count() as events, count(distinct distinct_id) as installs
from events where event='render_failed' and timestamp > now() - interval 7 day group by class order by events desc
```

**Where we said no — refusals (7d)**

```sql
select properties.refusal as reason, count() as events, count(distinct distinct_id) as installs
from events where event='render_refused' and timestamp > now() - interval 7 day group by reason order by events desc
```

**Where renders come from — source (7d)**

```sql
select properties.source as source, count() as renders, count(distinct distinct_id) as installs
from events where event in ('render_completed','render_failed') and timestamp > now() - interval 7 day group by source order by renders desc
```

**Feature use (7d)**

```sql
select properties.feature as feature, count() as uses, count(distinct distinct_id) as installs
from events where event='feature_used' and timestamp > now() - interval 7 day group by feature order by uses desc
```

**Update prompt — how people answer it (7d)**

```sql
select properties.action as action, count() as events, count(distinct distinct_id) as installs
from events where event='update_prompt' and timestamp > now() - interval 7 day group by action order by events desc
```

**Updates landed per day (14d)**

```sql
select toDate(timestamp) as day, count(distinct distinct_id) as installs_updated
from events where event='app_updated' and timestamp > now() - interval 14 day group by day order by day
```

**Hardware mix of active installs (7d)**

```sql
select multiIf(toFloat(properties.ram_gb) <= 16, '≤16 GB', toFloat(properties.ram_gb) <= 24, '24 GB', toFloat(properties.ram_gb) <= 36, '32–36 GB', toFloat(properties.ram_gb) <= 64, '48–64 GB', '96 GB+') as ram, count(distinct distinct_id) as installs
from events where event='app_boot' and timestamp > now() - interval 7 day group by ram order by installs desc
```

**Renders per active install (7d)**

```sql
select bucket, count() as installs from (select distinct_id, multiIf(c=0,'0', c<=2,'1–2', c<=10,'3–10', c<=50,'11–50','50+') as bucket from (select distinct_id, countIf(event='render_completed') as c from events where timestamp > now() - interval 7 day group by distinct_id)) group by bucket order by bucket
```

**Queue breaker fires (14d)**

```sql
select toDate(timestamp) as day, count() as fires, count(distinct distinct_id) as installs
from events where event='queue_paused_breaker' and timestamp > now() - interval 14 day group by day order by day
```

### `pro_lane_failed`

(11 Dec 2026, issue #153.) A Pro add-on's one-time install ended without the add-on. Today only
the LTX speed-up (`_ps.ltx_speed('prepare')` returning `ok: false`); a user's own stop is not sent.
Before this a Founding member in China saw the speed-up never install while the fleet heard nothing.
The Studio log also gets one "Pro speed-up install failed (<error>)" line, so the support report's
`recent_errors` shows it. Closed fields only, no paths, URLs, host names or byte counts:

| prop | type | values | why |
|---|---|---|---|
| `lane` | string | `ltx_speedup` | Which add-on |
| `error` | string | `disk`, `check`, `stopped`, `unavailable`, `network`, `timeout`, `http`, `other` | Why: `check` = the file's size or SHA-256 did not match; `network` = the server was never reached |
| `hf_blocked` | bool or null | | This session had already decided huggingface.co is unreachable (the China mirror rule), null when it had not probed |
| `version` | string | | The Studio version |
| `ram_gb` | int | | Rounded RAM |

### `pro_click`

(5.0.7, owner 8 Nov 2026; widened in 5.0.24, owner 14 Nov 2026: "I want to know how many people
are opening it".) Someone opened the Pro window, pressed **Get Pro** or a plan, or used a button
inside the Pro window. Closed fields only:

| prop | type | values | why |
|---|---|---|---|
| `where` | string | `topbar`, `remote_hint`, `remote_panel`, `pro_modal`, `star_card`, `speedup_line`, `fast_draft_line`, `pro_hint`, `vertical_hint`, `feature_gate`, `settings`, `whats_new`, `whats_new_speed`, `how_take`, `your_pro`, `china_renew`, `ming_speed`, `models_tag`, `models_row`, `grade_page`, `door_grade`, `door_cinema`, `door_agent` | The surface. On `action: open` it is the door the window was opened from: `topbar` (the header Pro button), `remote_hint` (Remote Control's "Open Pro settings"), `your_pro` (Your Pro's "Your licence" button), `feature_gate` (a locked Pro feature, e.g. AI fill or a Pro engine answering 402), `models_tag` (30 Nov 2026: a Pro add-on's "Pro" tag on the Models page; the window opens at that feature), `models_row` (the same row's "See what Pro adds", where it used to say Pro is not switched on). Inside the window it is `pro_modal`. Every `/pricing/` entrance reports `action: get`: `remote_panel`, `star_card`, `pro_hint` (post-render Pro speed-up line; also carries `lane`; legacy `fast_draft_line` kept accepted), `vertical_hint` (Make it vertical), `whats_new`, `whats_new_speed`, `how_take`, `your_pro` and `china_renew` |
| `action` | string | `open`, `get`, `restore`, `key`, `close`, `expand`, `licence`, `activated` | `open`: the Pro window opened (once per opening). `get`: a Get Pro / See Pro / plan link was pressed. 5.0.24, Pro window only: `restore` (the Restore Pro link), `key` (a licence key was submitted; the key itself never leaves the Mac, and nothing says whether it worked), `close` (the window closed by its X, Close, Escape or a click outside). Short window (29 Nov 2026), `where: pro_modal`: `expand` (See everything Pro does was pressed; the long part opened), `licence` (the top bar's "I have a licence" link), `activated` (a submitted key turned Pro on; carries `from`) |
| `lane` | string | closed `pro_moment.LANE_IDS` (see `pro_hint` below) | Only on `where: pro_hint` with `action: get`: which measured post-render speed-up lane led to the click |
| `from` | string | `row`, `topbar`, `entry`, `paste` | 29 Nov 2026. Only on `action: activated`: how the key reached the field. `row` typed into the licence row under the plans, `topbar` after the "I have a licence" link, `entry` the window opened straight on the licence row (a licence door or a stopped key), `paste` a key pasted anywhere in the window. Together with `open` (its `where` is the door, `settings` = Settings → Pro) and `expand` these answer "does anyone read the long part" |
| `plan` | string | `monthly`, `yearly`, `founding`, `founding_cny`, `year_cny_wechat` | 5.0.24. Only on `action: get`: on `where: pro_modal` from the window's plan buttons (the footer See all plans link carries none), and (18 Nov 2026) on `where: whats_new` from What's new's two offer links (`monthly`, `founding` until 5.3.0; since 5.4.0, 31 Dec 2026, `yearly` and `founding`, in Chinese `year_cny_wechat` and `founding_cny`, so a `monthly` press there comes from an older Studio). `founding_cny` and `year_cny_wechat` (28 Nov 2026): the yuan plans the window sells when the Studio is in Chinese. Since 28 Nov 2026 a plan button's press is counted by the Studio's `POST /pro/checkout`, which opens that plan's Whop checkout directly |
| `where` (Studio top bar) | string | `topbar`, `topbar_member` | Selected One line layout (Panel #1218): the Studio Pro control keeps `topbar` (its door id is `topbar` too, staging/pro-attribution/NAMES.md); in the Mac app it opens the app's own Pro window, which also counts `mac_pro` with `where: studio_topbar`. `topbar_member` is the same control pressed by someone who has Pro (opens Your Pro) |
| `bar` | string | `v1` | With `topbar` / `topbar_member`: the selected One line layout |

**The Pro window's checkout note (28 Nov 2026).** A plan button in the Pro window opens the Whop checkout
directly. Before it opens, the Studio sends the website's own checkout note to `https://phosphene.video/api/v1/whop/funnel`
(`stage: checkout_started`, the plan, a fresh random journey id, `mint: true`), exactly as the pricing page's buy
buttons do, so a sale can be joined to the button that led to it. Its `attribution` holds only `utm_source=app`,
`utm_medium` (`mac-app` / `pinokio`), `utm_campaign=get-pro`, `utm_content=pro-modal`, `placement=pro_modal.<plan>`
and, once resolved, `install_source` / `install_via`. With analytics off the note still asks for the checkout but
carries `attribution: {}` and the link opens without utm tags. No install id, licence, address or name. Off with the
version check (`PHOSPHENE_DISABLE_VERSION_CHECK=1`): no note, the plain plan link opens.

**What the Pro window reads (28 Nov 2026).** `GET /pro/window` reads two public files from phosphene.video,
`/data/pro-speed.json` (Free and Pro times per Mac class) and `/stats.json` (the render total), at most every 12 hours,
plus the star count the star card already reads. Plain GETs that send nothing about the Mac; off with the version check.

Nothing else; the usual super properties (edition, chip family, RAM) ride along. Same opt-out
as every event. Every plan button opens the same page with the same tags as before
(`utm_campaign=get-pro`, `utm_content=pro-modal`), so the site funnel reads them as one door.

### `version_rollback`

(Owner, 28 Nov 2026: "somebody was in mid-work, and they cannot go back to the previous version".)
Settings > Updates > **Earlier versions** (`version_rollback.py`). One event when someone switches the
Studio to another release from the last 10 days, and one when they press **Update to latest** while
rolled back. It tells us which release hurts people: many switches away from 5.0.x means 5.0.x broke
something. Closed fields and version labels only:

| prop | type | values | why |
|---|---|---|---|
| `from_version` | string | `"5.0.90"` | The release they left (a version label, at most 16 characters) |
| `to_version` | string | `"5.0.89"` | The release they chose; on `direction: latest`, the newest release they go back to |
| `direction` | string | `back`, `forward`, `latest` | `back`/`forward`: a chosen release older/newer than the running one; `latest`: Update to latest pressed while rolled back |
| `install` | string | `pinokio`, `mac-app` | Where the switch happens (the Studio moves its own checkout, or hands the tag to the app) |
| `outcome` | string | `ok`, `handed_to_app`, `pressed`, `not_found`, `not_released`, `already_there`, `update_running`, `git_failed` | `ok`: the Pinokio checkout moved; `handed_to_app`: the Mac app got the tag (the app reports the rest); `pressed`: Update to latest; the others are the closed reasons a switch did not happen |

No path, no git output, no commit id, no file name. Same opt-out as every event.

The Mac app (5.0.91+ app build with the rollback) sends the same event name from its own side once the
switch really happens or is refused: `install: mac-app`, `direction` `back` or `latest`, versions only.

### `support_click`

The Support control of the Studio top bar was pressed.
In the Mac app it opens the app's Support window; in Pinokio (from 29 Nov 2026) the Studio's own
Contact support form (the page without that form falls back to phosphene.video/contact/ with
`utm_campaign=support` and `utm_content=topbar-support-v1`).

Support diagnostics are **not analytics**: they are the fixed facts a support message carries
(`support_diagnostics.py`, on by default behind the form's "Include diagnostics" box, shown in
full by "See what's sent"). They leave the Mac only with a message the person sends, they are not
gated by the analytics switch, and the analytics switch is not gated by them. They do carry the
same random install ID, so Support can look the Mac up in the fleet.

| prop | type | values | why |
|---|---|---|---|
| `where` | string | `topbar_support` | The Support control in the bar |
| `bar` | string | `v1` | The selected One line layout |

### `pro_hint`

(5.0.7; rebuilt around Fast draft in 5.0.20; generalized across every measured Pro speed-up in 5.2.13.)
The one quiet "Pro would have made this clip in about 50 s instead of 98 s..." line on the bottom strip
and finished row after an eligible Free render. `action` is `shown` (fired only once the line is genuinely
visible on screen), `dismissed` or `opened` (once each per line). `lane` names the measured speed-up lane
from `pro_moment.LANE_IDS`: `ltx_small_mac_720_5s`, `ltx_small_mac_5s`, `ltx_faster_768_10s`, `ltx_standard_720_5s`,
`ltx_fast_draft_5s`, `ltx_faster_5s`, `h3_flex_turbo_high_5s`, `h3_high_fast_5s`, `h3_high_i2v_5s`,
`ming_design_4mp`, `ming_design_1mp`, `h3_image_repeat`, or `ph3_image_fast`. `mac_class` is `streamed`
(24 GB or less, the model streams from disk) or `resident` (32 GB and more). No times, no prompt, no file.
The line appears only where Pro would really have run that render faster on this Mac using measured numbers
(and saving at least 20 s); never twice in one run of the app, at least two days apart, never on the render
the star card asks about, and it ends after three dismissals. Clicking **See Pro** opens the localized
pricing page (no plan since 5.4.0, so the page opens on its Yearly card; `plan=monthly` until 5.3.0:
`/pricing/?utm_source=app&utm_campaign=get-pro&utm_content=pro-hint-<lane>&pro_door=pro_hint.<lane>#plans`)
and also reports `pro_click` with `where: "pro_hint"`, `action: "get"`, and `lane`. Read it as views
(`shown`) against clicks (`opened` / `pro_click`) and against Pro sales.


### Image partial results and training causes

An image completion may carry `image_partial: true`, `images_finished`,
`images_requested`, and `image_last_line`. The last line contains only literal
recognized diagnostic fragments from `image_diagnostics.LAST_LINE_PHRASES`;
unknown prose is withheld. No prompts, file names or paths are sent.
Image stall failure signatures place the same filtered last-line detail first.
Training `train_error` additionally allows permission, network, timeout,
invalid_data, shape_mismatch, metal_error, io_error, type_error, assertion,
and process_exit. Training continues to send only closed category/stage words.

Re-voice uses the existing render events with `mode=revoice`. Phrase detection
(`revoice_detect`) is preparation and emits no render event. Phrase text in
local alignment errors, including one-word lines, is redacted before any error
signature leaves the Studio. No transcripts or voice selections are sent.


## New-Mac guarded H3 trial: M5/M6 and M4 Max (candidate, 26 November 2026)

`render_completed`, `render_failed` and the existing refusal path carry three
bounded arrays. They obey the existing analytics switch and owner/test exclusions.
No prompt, file, seed, identity or additional hardware detail is collected.

| Property | Meaning |
| --- | --- |
| `m5_accel` | Sorted, unique speed-up IDs whose compiled call returned a graph for this job. Empty on other chips, unsupported requests, offline controls, and unused items. A later asynchronous GPU failure retains these IDs. It means the accelerated path was dispatched, not that the GPU completed successfully. |
| `m5_accel_attempted` | IDs entered before compilation/dispatch, including a synchronous refusal or fatal process failure. Use this cohort for failure-rate denominators. |
| `m5_accel_fallback` | IDs whose synchronous compile/dispatch raised and resumed the original operation. They remain disabled for the rest of that process. |

The entire closed vocabulary is `h3_m5_a1`, `h3_m5_b1` (M5/M6), `h3_m4_c1` (M4 Max), `h3_pro_d1`, `h3_pro_sa1`, and `h3_pro_vd12`.
The signed private H3 video adapter emits fixed receipts; the Studio consumes them before
user-facing logs and sanitizes them again in `_analytics_clean_props`. Request
parameters cannot label a render. These lists accumulate across windows/retries
in one job: an item that ran earlier is not erased by a later remote disable.

Eligibility: the current chip-family parser, followed by an exact per-item family
allowlist (`h3_m5_a1`/`h3_m5_b1`: M5/M6; `h3_m4_c1`: M4 Max with 36 GB or more, on
the resident path only), macOS 26.2+, and a valid Pro pass. Jobs the private Pro
engine (Faster H3) admits keep that route; the trial wraps only jobs that would
otherwise run on the Free engine. The adapter wraps the current Free H3 video runner only
when its complete source fingerprint matches the current public H3 pin (`26010372`, SHA-256 `37da4227...`). Text and
picture to video keep their existing arguments, weights, low-memory planning,
sampler and output settings, including on 16–24 GB Macs. Other chips, engines,
H3 image workers and unknown engine revisions keep their existing route. Each item requires a fresh true flag from
`GET https://phosphene.video/api/v1/render-controls`; missing/malformed/stale/offline
policy is off. Checks occur at most 60 seconds apart at operation boundaries;
already submitted GPU work is not interrupted.

Before/after comparisons use the 14 days immediately before the actual release,
matched by chip, RAM, engine, mode, tier, resolution, frames, sampler, edition,
steps, existing acceleration and helper warm state. Time remains the existing
`wall_sec_bucket` plus `wall_sec_fine` on M5/M6 and M4 Max H3 renders. Compare outcomes in the
attempted-item cohort, including failed and fallback jobs. Co-enabled items do
not establish independent causation. A 1.3x whole-render claim requires measured
matched evidence; this candidate has none yet.

### New Mac trial timing (candidate)

Only H3 renders on M5/M6 families and M4 Max add `m5_trial_schema: 1` and, when known,
`wall_sec_fine` rounded to the nearest five seconds (minimum 5, maximum 86400).
This includes the disabled arm, completed and failed renders. Invalid or missing
wall clocks are omitted; M1–M3, M4 and M4 Pro, and other engines are unchanged. Ordinary analytics
consent and sanitization still apply. No prompt, file, licence or identity fields
are added. Compare the same app version, OS and workload after collecting a
switched-off baseline on this build. Old timing buckets cannot prove a small gain.

### Model choices (16 Nov 2026, candidate)

`model_choices` is emitted by `POST /models/choices` after validation and
licence acceptance, when the choice is saved. It uses the existing analytics
consent switch and normal install/distribution context. No event on opening,
failed validation, unknown card IDs, insufficient space or rejected licences.

Closed event-specific vocabulary:

| Property | Values |
| --- | --- |
| `choice_schema` | integer `1` |
| `choice_action` | `continue`, `skip` |
| `choice_ltx` | boolean |
| `choice_flux2` | boolean |
| `choice_flux3` | boolean (5.0.98: FLUX.3 [klein] on the first download page) |
| `choice_z_image` | boolean (14 Dec 2026: Z-Image-Turbo 4-bit on the first download page for 8 GB Macs) |
| `choice_h3` | boolean |
| `choice_pictures` | boolean |
| `choice_music` | boolean |
| `choice_voice` | boolean |
| `h3_offered` | boolean (29 Nov 2026: the H3 card could be ticked) |
| `h3_recommended` | boolean (29 Nov 2026: the chooser pre-ticked H3) |
| `choice_fast_first` | boolean (6 Dec 2026: LTX-2.5 and Hailuo H3 both chosen; LTX-2.5 downloads before H3, after any small picture model) |

### The windows of the Pro studios (29 December 2026)

Grade and the 3D Director each have one window for somebody without Pro. It opens only when its button is
pressed. Two events, for all of them together:

- `pro_door_open`: the window opened, once per opening.
- `pro_door_cta`: its **Get Pro** was pressed.

Both carry only this:

| prop | type | values |
|---|---|---|
| `feature` | string | `grade`, `cinema`, `agent` |
| `ram_class` | string | closed Mac memory bucket, as in `first_start_card` below |
| `version` | string | the Studio's version |

The same press also sends `pro_click` with `where: door_<feature>`, `action: get`, so that count stays every Get Pro press in
the app. Do not add the two together. The link opens `/pricing/` with `from=door-<feature>`, `utm_campaign=door-<feature>` and
`pro_door=door-<feature>`; with statistics off it carries none of them and no event is sent. A member never sees the window, so
is never counted. `grade_open` (a `feature_used` value) is a member opening Grade itself. A studio that is not out yet
(`pro_doors.json`) shows no button and sends nothing.

### First-start cards and refusal choices (14 December 2026)

Two closed-vocabulary events track the picture-first onboarding cards and one-click refusal recovery choices across Mac memory classes. Both respect the same analytics opt-out and carry standard Studio super properties. No prompt, filename, path, or free text is accepted. The page may only send `shown` and `pressed`; `done` is emitted by the server only when a matching render completes.

- `first_start_card`: tracks picture-first and starter cards.
  - `card`: `dl_first_picture`, `first_picture`, `first_clip`, `chooser_add_h3`
  - `action`: `shown`, `pressed`, `done` (`done` is server-only)
  - `model`: optional closed slug (`flux3`, `z_image`, `flux2`, `ltx`, `h3`)
  - `ram_class`: closed Mac memory bucket (`8`, `16`, `18`, `24`, `32`, `36`, `48`, `64+`, `unknown`)
- `refusal_choice`: tracks turning memory refusals into one-click choices.
  - `kind`: `image_ram_auto`, `image_ram_switch`, `h3_memory_low_ltx`, `h3_memory_low_draft3s`
  - `action`: `shown`, `pressed`, `done` (`done` is server-only)
  - `model`: optional closed slug (`z_image`, `flux3`, `flux2`, `ltx`, `h3`)
  - `ram_class`: closed Mac memory bucket (`8`, `16`, `18`, `24`, `32`, `36`, `48`, `64+`, `unknown`)

Renders started from the picture-ready download card or the picture starter card also tag `render_completed.source` as `dl_first_picture` or `first_picture` (closed values alongside `first_clip`).

These are checked cards, not successful downloads. Picture dependencies do not
turn `choice_h3` on unless that card was also checked. Skip records all false.
Repeated explicit submissions are separate choice events; use the latest per
install for a selection funnel. Existing download/completion events still
measure success. Paths, disk names, free-space values, prompts and arbitrary
client properties are never accepted into this event.

Hailuo H3 Remake (mode `remake`) refusals before rendering use the closed `h3_remake` reason, and its renders carry `h3_sampler` `remake_high`, `remake_exact` or `remake_fast`. Source media and consent stay out of analytics.


## Remote usage and health (22 November / 9 December 2026)

The existing Settings analytics switch and environment kill switch govern these
Studio events, including their local log. They travel in the same envelope as
every other Studio event — carrying the same random Studio install number
(`distinct_id`), standard Studio super properties, and receiver-derived
location described in [Location](#location) — and add no phone identity,
pairing identifier, device name, prompt, filename or raw exception text.

- `remote_action`: one successful authenticated phone operation, with `action`
  (`generate`, `cancel`, `stop`, `revoice`, `media_download`) and `engine_class`
  (`ltx`, `h3`, `qwen`, `flux`, `flux2`, `flux3`, `ideogram`, `zimage`, `yue`,
  `yue2`, `speech`, `oneshot`, `image`, `music`, `other`). Unknown classes become
  `other`. Image form IDs are folded to `image`. Duplicate render responses are
  excluded. Download counts use only the first chunk, never filenames or IDs.
- `remote_paired`: at most once per UTC day while Studio runs, including across
  restarts: `paired` (boolean), `phones_bucket` (`0`, `1`, `2-3`, `4+`). Counts
  confirmed pairings, not currently online phones. Disabled analytics does not
  write the daily marker. Delivery is best effort with no retry.
- `remote_pair`: Mac-side pairing outcome, with `outcome` (`approved`, `denied`,
  `expired`) and `stage` (`confirm` for Allow/Deny or pending-confirmation
  timeout; `qr` for an expired QR pairing window, deduplicated once per QR).
- `remote_issue`: Mac-side Remote health faults (closed classes and reason codes
  only, never raw exception text):
  - `kind: "relay"` — outbound relay connect/auth/poll failure, with `reason`
    (`unavailable`, `licence`, `auth`, `http`, `timeout`, `dns`, `tls`,
    `network`, `other`). Rate-limited to at most once per 5 minutes per reason.
  - `kind: "protocol"` — phone/Mac protocol mismatch or malformed envelope, with
    `reason` (`version_mismatch`, `unknown_op`, `unexpected_field`,
    `bad_message`), plus `op` (closed operation name) when applicable and coarse
    integers `mac_proto` / `phone_proto` (0–999) on `version_mismatch`.
    Rate-limited to at most once per minute per `(reason, op)`.
  - `kind: "rpc"` — authenticated RPC failure by fixed reason code, with `op`
    (`hello`, `ticket`, `options`, `status`, `submit`, `forms`, `make`, `photo`,
    `cancel`, `stop`, `revoice`, `outputs`, `thumb`, `file`, `preview`, `other`)
    and `reason` (`bad`, `expired`, `removed`, `disk`, `busy`, `slow`,
    `licence`, `pro`, `refused`, `gone`, `thumb`, `mac`, `other`). Normal
    `preview` polls with `none` (no live preview yet) are excluded. File
    (`file`) failures are counted at most once per file request (chunk 0 or the
    first failing chunk), and repeated RPC failures share a per-operation
    cooldown of 60 seconds.
- `via: "remote"` on `render_completed` and `render_failed`: present only when a
  finished render was queued from Phosphene Remote (absent on Mac-queued renders
  and on `render_refused`).

All Studio Remote events get the existing common Studio context and receiver
privacy directives. The hook is `panel/remote_analytics.py`, installed on Pro
Remote's authenticated `Gateway` and `RelayClient` before boot (and on Pinokio
when Pro parts load live); LAN `/r/rpc` and relay operations converge there.
Request-path hooks perform only a nonblocking handoff into a bounded queue
(dropping observations when full rather than delaying Remote requests), drained
sequentially by a single background worker that also runs the daily heartbeat.
`/remote/*` are Mac admin controls and are not counted as phone actions.
No request/response schema or existing action behavior changes. Missing Pro
still permits a daily zero pairing count. Polls (`hello`, `status`, `outputs`,
`preview`, `thumb`, `forms`, `options`, `ticket`) and photo upload chunks are not
user actions and are excluded from `remote_action`. Old phones cannot
distinguish queue views, playback, cache hits or Save to Photos on the Studio:
those require the new phone telemetry. A first-chunk download retry can count
again; this is a request count, not a unique playback count.

### Remote iOS client (0.8+)

The authoritative phone event schema lives in the Remote app repository's
`REMOTE_APPSTORE.md` (`0.8` event table) and is summarized on
`https://phosphene.video/privacy/`. In plain words, the 0.8 phone app sends:

- a separate random per-install UUID (never linked to a Mac install number,
  Apple ID, IDFA, IDFV, or pairing identifier), app version, iOS major version,
  device family (`iPhone`/`iPad`), and adaptive layout mode, with GeoIP
  suppressed (`$geoip_disable: true`, `$ip: 0.0.0.0`) and person profiles
  disabled;
- foreground session opens (including a boolean unclean-exit estimate, with no
  crash logs or stack traces) and backgrounded session length, layout-change,
  and reconnect counts;
- explicit phone-side user actions (including coarse clip load-time and
  post-render wait buckets on clip open/load attempts), pairing funnel stages,
  connection/reconnect events and throttled connection failures, phone-submitted
  render outcomes with coarse failure classes, review prompt/rating link taps
  (taps only — never whether an App Store review was submitted), and throttled
  coarse app-issue codes. No prompts, clips, filenames, or free-text errors are
  sent.

On the phone, events are stored locally before sending, deleted on HTTP 2xx, and
retried on the next foreground open if delivery failed, capped at 50 events and
7 days (dropping oldest first). Turning off **Anonymous usage analytics** on
Welcome or in Settings stops sends immediately, cancels in-flight requests, and
clears pending local events. Debug and test builds send nothing.

Phone action counts represent phone-side attempts; successful Mac operations
(`remote_action`) remain a separate series and are never summed with phone
attempts.
