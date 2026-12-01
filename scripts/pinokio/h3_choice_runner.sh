#!/usr/bin/env bash
# Explicit in-Studio H3 install for Pinokio. Keep the normal git checkout so
# Pinokio's existing Update/Repair scripts can maintain it afterwards.
# Weights are downloaded by the caller's shared, resumable installer.
set -euo pipefail
cd "$1"
source scripts/pinokio/h3_roots.sh
if [ ! -d "$H3_CHECKOUT/.git" ]; then
  if [ -e "$H3_CHECKOUT" ]; then
    echo 'FATAL error: the Hailuo H3 engine folder is not a managed checkout. Use Repair from Pinokio.'
    exit 1
  fi
  # GitHub first, our own server (same commits) as the backup (owner, 17 Nov 2026);
  # no credential prompt, so a hidden GitHub repo moves on at once.
  GIT_TERMINAL_PROMPT=0 git clone --no-checkout https://github.com/mrbizarro/minimax-h3-mlx.git "$H3_CHECKOUT" \
    || GIT_TERMINAL_PROMPT=0 git clone --no-checkout https://phosphene.video/git/minimax-h3-mlx.git "$H3_CHECKOUT"
fi
bash "$APP_ROOT/scripts/pinokio/h3_checkout.sh" "$H3_CHECKOUT"
cd "$H3_CHECKOUT"
bash "$APP_ROOT/scripts/pinokio/h3_venv.sh"
bash "$APP_ROOT/scripts/pinokio/h3_deps.sh" "$H3_CHECKOUT"
# The Studio's download step (mlx_ltx_panel._h3_app_install_thread) treats the runner as done
# only on this word, the same contract as h3_app_runner.sh. Without it every in-Studio H3
# download on Pinokio stopped at "Setting up the Hailuo H3 engine failed: it ended with '0'"
# after a successful setup (5.0.94 to 5.0.99). set -e: a failed step never reaches it.
echo "@@result h3 built"
