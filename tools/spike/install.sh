#!/usr/bin/env bash
# Phase 0: put ewe's chrome into a browser folder (a dev build's dist/bin or
# an unpacked stock Firefox; never a system install). The chrome is COPIED
# into <app>/ewe-chrome: Firefox's content sandbox reads only the browser's
# own folder, so page-side actors cannot load from the repo (that was the
# "Failed to load resource://ewe/actors/EweSafeChild.sys.mjs" in tools/try.sh).
# Usage: tools/spike/install.sh <app dir>
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); repo=$(cd "$here/../.." && pwd)
app=${1:?usage: install.sh <firefox app dir>}
[ -x "$app/firefox" ] || [ -x "$app/ewe-browser-next" ] || { echo "not a Firefox app dir: $app" >&2; exit 1; }
"$repo/tools/page.sh" >/dev/null   # bundle the page scripts into ewe/chrome/page
rm -rf "$app/ewe-chrome"
cp -r "$repo/ewe/chrome" "$app/ewe-chrome"
# app defaults load AFTER Firefox's own firefox.js (Arch puts its vendor.js
# here too); in defaults/pref/ firefox.js would override them
rm -f "$app/defaults/pref/ewe-browser.js"
install -Dm644 "$repo/ewe/prefs/ewe-browser.js" "$app/browser/defaults/preferences/ewe-browser.js"
install -Dm644 "$repo/ewe/prefs/policies.json" "$app/distribution/policies.json"
install -m644 "$here/autoconfig.js" "$app/defaults/pref/autoconfig.js"
sed "s|@EWE_CHROME_DIR@|$app/ewe-chrome|" "$here/ewe.cfg" > "$app/ewe.cfg"
echo "ewe chrome + prefs in $app"
