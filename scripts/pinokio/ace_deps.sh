#!/usr/bin/env bash
# Install, repair and Update all converge on this isolated Python environment.
set -eu
fatal() { echo "FATAL error: $1"; exit 1; }
here="$(cd "$(dirname "$0")" && pwd)"
[ -n "${1:-}" ] && cd "$1" || fatal 'ACE Music is missing. Run Update and try again.'
unset VIRTUAL_ENV PYTHONHOME PYTHONPATH __PYVENV_LAUNCHER__ PYTORCH_ENABLE_MPS_FALLBACK PYTORCH_MPS_FAST_MATH
export UV_HTTP_TIMEOUT="${UV_HTTP_TIMEOUT:-60}"
command -v uv >/dev/null || fatal 'The Python installer is missing. Run Update and try again.'
# Relative paths also work when the application folder contains spaces.
pins="$(mktemp .ace-pins.XXXXXX)" || fatal 'Check free space and retry setup.'
trap 'rm -f "$pins"' EXIT
cp "$here/ace_constraints.txt" "$pins" || fatal 'ACE Music package list missing. Run Update.'
if ! .venv/bin/python -c 'import sys; assert sys.version_info[:2]==(3,12)' >/dev/null 2>&1; then
  uv venv --clear --managed-python --python 3.12 .venv >/dev/null 2>&1 ||
    fatal 'Could not set up Python 3.12. Check your connection and free space, then retry.'
fi
rm -f .venv/.ace-ready .venv/.ace-ready.tmp
if ! uv pip sync --python .venv/bin/python --only-binary=:all: --require-hashes -c "$pins" "$here/../music_ace/requirements.txt" >/dev/null 2>&1; then
  # An interrupted earlier sync can leave .venv half-populated; rebuild cleanly once before failing.
  uv venv --clear --managed-python --python 3.12 .venv >/dev/null 2>&1 &&
    uv pip sync --python .venv/bin/python --only-binary=:all: --require-hashes -c "$pins" "$here/../music_ace/requirements.txt" >/dev/null 2>&1 ||
    fatal 'ACE Music packages could not be installed. Check your connection and free space, then retry.'
fi
.venv/bin/python - "$pins" <<'PY' >/dev/null 2>&1 || fatal 'ACE Music packages did not pass verification. Retry setup.'
import hashlib, os, sys
from pathlib import Path
from importlib.metadata import version
data = Path(sys.argv[1]).read_bytes()
for line in data.decode().splitlines():
    name, pin = line.split('==')
    assert version(name) == pin
import soundfile, yaml, numpy, safetensors, transformers
tmp = Path('.venv/.ace-ready.tmp')
tmp.write_text(hashlib.sha256(data).hexdigest())
os.replace(tmp, '.venv/.ace-ready')
PY
echo 'ACE Music packages ready.'
