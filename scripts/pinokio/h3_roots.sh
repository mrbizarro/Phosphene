# shellcheck shell=bash
# Resolve the Hailuo H3 checkout and weights roots EXACTLY as the panel does.
# SOURCE it (`. scripts/pinokio/h3_roots.sh`) from the app root; every
# install_h3.js step does, because Pinokio runs each message element in its own
# shell and nothing exported in one survives to the next.
#
# WHY IT EXISTS (Codex INST-09, 2026-09-24). The panel honours LTX_H3_ROOT and
# LTX_H3_MODELS (mlx_ltx_panel.py H3_ROOT / H3_MODELS) and so does the sidebar
# (pinokio.js h3Path) — docs/H3_ENGINE.md recommends them for sharing one 75 GB
# tree between installs. install_h3.js did not: it cloned, installed and
# downloaded into the literal default paths, so "Repair Hailuo H3" repaired a
# second checkout the panel never uses and could pull ~75 GB of duplicate
# weights, while the engine the menu had diagnosed stayed broken.
#
# Semantics match the panel: unset = the default under the app root; a
# relative value is relative to the app root (the panel's cwd); an absolute
# one is used as-is. Spaces are fine — every consumer quotes these.
#
# Exports: APP_ROOT H3_CHECKOUT H3_MODELS_ROOT H3_LAYOUT H3_FLAT LTX_H3_MODELS
#   H3_LAYOUT  where the component dirs live: <root>/models (what upstream's
#              download_selected.py --root writes) or <root> itself for the
#              flat tree the panel also accepts (_h3_model_roots()).
#   H3_FLAT    1 when an existing flat tree was found — the downloader cannot
#              write that layout, so the install leaves it alone rather than
#              duplicating it under models/.
APP_ROOT="$(pwd)"
_h3_abs() { case "$1" in /*) printf '%s' "$1" ;; *) printf '%s/%s' "$APP_ROOT" "$1" ;; esac; }
H3_CHECKOUT="$(_h3_abs "${LTX_H3_ROOT:-minimax-h3-mlx}")"
H3_MODELS_ROOT="$(_h3_abs "${LTX_H3_MODELS:-mlx_models/hailuo-h3}")"
H3_DIT_REL='deepbeep-pruned-bf16/MiniMax-H3-FL2VA-pruned_bf16.safetensors'
# A compact engine h3_build_q8.sh built AND validated (`.built_ok`, written only
# after load_dit() passed in a fresh process) with every shard its index names
# present and non-empty. It stands in for the 41 GB source once the user freed
# that space (smaller installs, 17 Nov 2026): the same test as the panel's
# _h3_q8_pack_validated() and h3_app_fetch.py q8_validated(). Plain shell on
# purpose: this file runs before any venv exists.
h3_q8_validated() {
  local d="$1" n seen=0
  [ -f "$d/config.json" ] && [ -f "$d/quant_config.json" ] && [ -f "$d/.built_ok" ] \
    && [ -f "$d/model.safetensors.index.json" ] || return 1
  for n in $(grep -o '"[^"/]*\.safetensors"' "$d/model.safetensors.index.json" | tr -d '"' | sort -u); do
    [ -s "$d/$n" ] || return 1
    seen=1
  done
  [ "$seen" = 1 ]
}
if { [ -f "$H3_MODELS_ROOT/$H3_DIT_REL" ] || h3_q8_validated "$H3_MODELS_ROOT/h3-dit-q8"; } \
   && [ ! -d "$H3_MODELS_ROOT/models" ]; then
  H3_LAYOUT="$H3_MODELS_ROOT"; H3_FLAT=1
else
  H3_LAYOUT="$H3_MODELS_ROOT/models"; H3_FLAT=0
fi
# Absolute from here on, so h3_build_q8.sh (which runs with cwd = the
# checkout) reads the same tree rather than resolving a relative value again.
LTX_H3_MODELS="$H3_MODELS_ROOT"
export APP_ROOT H3_CHECKOUT H3_MODELS_ROOT H3_LAYOUT H3_FLAT LTX_H3_MODELS
echo "H3 checkout: $H3_CHECKOUT"
echo "H3 weights:  $H3_MODELS_ROOT"

# What a FLAT tree still lacks, one relative path per line ("" = complete).
# Same three things the panel's h3_paths() requires. The downloader cannot
# write a flat tree, so an incomplete one has to be SAID, not skipped: before
# this, Install/Repair printed "not downloading" over a tree missing its VAE
# and H3 stayed unavailable no matter how often it was clicked (Codex, 4.16.0).
h3_flat_missing() {
  local c="${LTX_H3_COMPACT_DIR:-ddalcu-q8}" f
  [ -f "$H3_MODELS_ROOT/$H3_DIT_REL" ] || h3_q8_validated "$H3_MODELS_ROOT/h3-dit-q8" \
    || echo "$H3_DIT_REL"
  for f in text_encoder.safetensors video_vae.safetensors audio_vae.safetensors; do
    [ -f "$H3_MODELS_ROOT/$c/$f" ] || [ -f "$H3_MODELS_ROOT/ddalcu-q8/$f" ] || echo "$c/$f"
  done
  [ -f "$H3_MODELS_ROOT/upstream-meta/FL2VA/text_encoder/config.json" ] \
    || echo "upstream-meta/FL2VA/text_encoder/config.json"
}

# Enter the H3 checkout - the `cd` every install_h3.js step used to do inline.
# A missing folder (the clone step before it failed: no network, a full disk)
# used to end the `&&` chain in silence and the step "succeeded" having done
# nothing. Pinokio 8.2 ignores a shell.run exit code and stops a script only when
# the step's OUTPUT matches /error:/i or /errno /i, so the refusal says
# "FATAL error:" in plain words.
h3_enter() {
  cd "$H3_CHECKOUT" 2>/dev/null && return 0
  echo "FATAL error: the Hailuo H3 engine folder is missing ($H3_CHECKOUT) - its download did not finish. Check your internet connection and free disk space, then click Install again."
  return 1
}

# The install's weights step. Run from the H3 checkout (RH3 enters it).
h3_fetch_weights() {
  local m
  h3_pictures_only && { h3_fetch_video_after_pictures; return $?; }
  if [ "$H3_FLAT" != 1 ]; then
    # Source removed after a validated compact build: download_selected.py has
    # no file filter and would fetch the 41 GB source again, so the pinned,
    # checksummed Mac-app fetcher brings in (or checks) everything else instead.
    if [ ! -f "$H3_LAYOUT/$H3_DIT_REL" ] && h3_q8_validated "$H3_LAYOUT/h3-dit-q8"; then
      echo 'Compact H3 engine already built; the full-precision source is not downloaded again.'
      .venv/bin/python "$APP_ROOT/scripts/pinokio/h3_app_fetch.py" --root "$H3_MODELS_ROOT" && return 0
      echo "FATAL error: the Hailuo H3 model files did not finish downloading - the lines above say why. Click Install again: what is already downloaded is kept."
      return 1
    fi
    # 26 Dec 2026 (#2737): use our pinned, checksummed, mirror-aware fetcher instead of
    # upstream scripts/download_selected.py (whose DeepBeepMeep/MiniMax-H3 source returned 403).
    if ! .venv/bin/python "$APP_ROOT/scripts/pinokio/h3_app_fetch.py" --root "$H3_MODELS_ROOT"; then
      echo "FATAL error: the Hailuo H3 model files (~75 GB) did not finish downloading - the lines above say why (usually the internet connection or a full disk). Click Install again: what is already downloaded is kept and not fetched twice."
      return 1
    fi
    return 0
  fi
  m="$(h3_flat_missing)"
  if [ -n "$m" ]; then
    echo "FATAL error: the flat H3 weights tree at $H3_MODELS_ROOT is missing:" $m \
      "- complete it, or unset LTX_H3_MODELS so Install can download into its own folder."
    return 1
  fi
  echo 'Flat H3 weights tree complete - nothing to download.'
}

# ---- Picture-only installs (17 Nov 2026) ------------------------------------
# MiniMax-H3-Image needs the engine, its venv and the SHARED text encoder
# (ddalcu-q8 text files + upstream-meta text config), not the 41 GB video
# source or the video/audio decoders. install_h3_pictures.js fetches only that
# part through h3_app_fetch.py --components h3_text (pinned, checksummed,
# resumable at the byte; download_selected.py has no file filter). Both write
# the same layout folder (h3_app_fetch.layout() = the H3_LAYOUT rule above).

# 0 when the shared text encoder is complete under either layout root.
h3_text_present() {
  local r f ok
  for r in "$H3_MODELS_ROOT" "$H3_MODELS_ROOT/models"; do
    ok=1
    for f in text_encoder.safetensors config.json tokenizer.json tokenizer_config.json vocab.json merges.txt; do
      [ -s "$r/ddalcu-q8/$f" ] || { ok=0; break; }
    done
    [ "$ok" = 1 ] && [ -s "$r/upstream-meta/FL2VA/text_encoder/config.json" ] && return 0
  done
  return 1
}

# 0 for a picture-only tree: the text encoder is here and no video weight is.
h3_pictures_only() {
  local r
  h3_text_present || return 1
  for r in "$H3_MODELS_ROOT" "$H3_MODELS_ROOT/models"; do
    [ -e "$r/$H3_DIT_REL" ] || [ -e "$r/ddalcu-q8/video_vae.safetensors" ] \
      || [ -e "$r/ddalcu-q8/audio_vae.safetensors" ] || [ -d "$r/h3-dit-q8" ] && return 1
  done
  return 0
}

# install_h3_pictures.js's weights step: the shared text encoder only (~28 GB).
h3_fetch_text() {
  if h3_text_present; then
    echo 'H3 text encoder already on this Mac - nothing to download.'
    return 0
  fi
  if ! .venv/bin/python "$APP_ROOT/scripts/pinokio/h3_app_fetch.py" --root "$H3_MODELS_ROOT" --components h3_text; then
    echo "FATAL error: the Hailuo H3 text encoder (~28 GB) did not finish downloading - the lines above say why (usually the internet connection or a full disk). Click Install again: what is already downloaded is kept and not fetched twice."
    return 1
  fi
}

# Video after a picture-only install: the same pinned fetcher brings what is
# missing (source + decoders) and keeps the text encoder it already verified -
# one copy, never fetched twice, never a second folder.
h3_fetch_video_after_pictures() {
  echo 'H3 text encoder already here (picture-only install) - downloading only the video parts.'
  if ! .venv/bin/python "$APP_ROOT/scripts/pinokio/h3_app_fetch.py" --root "$H3_MODELS_ROOT"; then
    echo "FATAL error: the Hailuo H3 video files did not finish downloading - the lines above say why (usually the internet connection or a full disk). Click Install again: what is already downloaded is kept and not fetched twice."
    return 1
  fi
}
