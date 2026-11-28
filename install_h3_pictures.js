// Phosphene — Hailuo H3 for PICTURES only (MiniMax-H3-Image). Idempotent.
//
// MiniMax-H3-Image renders on the Hailuo H3 engine and its venv, and reads the
// SHARED H3 text encoder (ddalcu-q8 text files + the upstream text config,
// ~28 GB) plus its own pack (fetched later from the Image Studio's download
// chip: 12 original shards from MiniMaxAI, converted here, ~24 GB kept). It
// never opens the 41 GB video source, the compact video engine or the video and
// sound decoders, yet until 17 Nov 2026 the only way in was install_h3.js, the
// whole video install. This script installs exactly what pictures need:
//
//   engine  - the same clone, pin, venv and package set as install_h3.js (the
//             steps below are copied verbatim; test_h3_pictures_menu.py fails
//             when the two drift apart);
//   text    - h3_fetch_text (scripts/pinokio/h3_roots.sh): h3_app_fetch.py
//             --components h3_text, pinned, checksummed, resumable at the byte.
//             download_selected.py has no file filter, so it is not used here.
//
// Nothing of the video model is downloaded. Adding video later is the sidebar's
// "Add Hailuo H3 video" entry (install_h3.js), which sees the text encoder and
// fetches only the missing video files into the same folder - one copy.
//
// Sizes: install_components.json, install type h3_pictures.
const H3_BRANCH = "codex/h3-engine-v2"
const RH3 = ". scripts/pinokio/h3_roots.sh && h3_enter && "

module.exports = {
  requires: { bundle: "ai" },
  run: [
    {
      method: "notify",
      params: {
        html: "<b>Installing Hailuo H3 for pictures only (MiniMax-H3-Image).</b><br>This sets up the Hailuo H3 engine and downloads its shared text encoder (~28 GB). The picture model itself (~69 GB download, ~24 GB kept after converting) is fetched from the Image Studio's download chip afterwards. No video files are downloaded; you can add Hailuo H3 video later without fetching the text encoder again. MiniMax H3 Community License: accept it in Phosphene first (click Hailuo H3 in the engine switcher); it does not cover the EU, the UK, South Korea or the US. Resumable if interrupted."
      }
    },
    // ---- Licence first: the text encoder is a MiniMax H3 Model Derivative ---
    {
      method: "shell.run",
      params: {
        message: [
          "bash scripts/pinokio/h3_licence_gate.sh"
        ]
      }
    },
    // ---- Hardware preflight (same floor as install_h3.js) --------------------
    {
      method: "shell.run",
      params: {
        message: [
          "bash scripts/pinokio/h3_preflight.sh",
          "echo 'free disk space:'",
          "df -h ."
        ]
      }
    },
    // ---- Engine: clone, pin, venv, packages (verbatim from install_h3.js) -----
    {
      method: "shell.run",
      params: {
        message: [
          ". scripts/pinokio/h3_roots.sh && { [ -d \"$H3_CHECKOUT/.git\" ] || GIT_TERMINAL_PROMPT=0 git clone --branch " + H3_BRANCH + " https://github.com/mrbizarro/minimax-h3-mlx.git \"$H3_CHECKOUT\" || git clone --branch " + H3_BRANCH + " https://phosphene.video/git/minimax-h3-mlx.git \"$H3_CHECKOUT\"; }"
        ]
      }
    },
    {
      method: "shell.run",
      params: {
        message: [
          RH3 + "bash \"$APP_ROOT/scripts/pinokio/h3_checkout.sh\" \"$(pwd)\"",
          RH3 + "git rev-parse --short HEAD"
        ]
      }
    },
    {
      method: "shell.run",
      params: {
        message: [
          RH3 + "bash \"$APP_ROOT/scripts/pinokio/h3_venv.sh\""
        ]
      }
    },
    {
      method: "shell.run",
      params: {
        message: [
          RH3 + "bash \"$APP_ROOT/scripts/pinokio/h3_deps.sh\" \"$(pwd)\"",
          RH3 + ".venv/bin/python -c \"import mlx.core as mx, numpy, PIL; print('H3 deps OK')\""
        ]
      }
    },
    // ---- The shared text encoder only (~28 GB) -------------------------------
    // Prints "FATAL error:" when it fails (h3_fetch_text / h3_app_fetch.py).
    {
      method: "shell.run",
      params: {
        message: [
          RH3 + "h3_fetch_text"
        ]
      }
    },
    {
      method: "notify",
      params: {
        html: "<b>Hailuo H3 engine and text encoder ready.</b><br>Open the panel, go to Images, pick MiniMax-H3-Image under Version and click its download chip: the picture model downloads once from MiniMaxAI and is converted on this Mac. Restart the panel if it was already running."
      }
    }
  ]
}
