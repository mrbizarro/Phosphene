# Read one gate from ram_limits.json without Python (sourced by the install scripts).
# Install scripts run before any venv exists, and on a Mac without the developer tools
# /usr/bin/python3 is a stub that opens an install dialog. So: plain sed, whole GB, and the
# legacy value when the file or the gate is missing (these scripts are fail-open by design).
# usage: ram_limit <gate id> <fallback GB>
ram_limit() {
  local here file value
  here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  file="${RAM_LIMITS_FILE:-$here/../../ram_limits.json}"
  value=$(sed -n "s/.*\"id\": \"$1\".*\"min_ram_gb\": \([0-9][0-9.]*\).*/\1/p" "$file" 2>/dev/null | head -1)
  value="${value%%.*}"
  if [[ "$value" =~ ^[0-9]+$ ]]; then echo "$value"; else echo "$2"; fi
}
