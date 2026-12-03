#!/usr/bin/env bash
# Phase 0: put the spike loader into an unpacked stock Firefox (never a
# system install). Usage: tools/spike/install.sh <firefox app dir>
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); repo=$(cd "$here/../.." && pwd)
app=${1:?usage: install.sh <firefox app dir>}
[ -x "$app/firefox" ] || [ -x "$app/ewe-browser-next" ] || { echo "not a Firefox app dir: $app" >&2; exit 1; }
install -m644 "$here/autoconfig.js" "$app/defaults/pref/autoconfig.js"
sed "s|@EWE_CHROME_DIR@|$repo/ewe/chrome|" "$here/ewe.cfg" > "$app/ewe.cfg"
echo "spike loader in $app"
