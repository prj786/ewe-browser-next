#!/usr/bin/env bash
# Put ewe's chrome into a browser folder: a dev build's dist/bin, the
# package's app folder (tools/package.sh), or an unpacked stock Firefox;
# never a system install. The chrome is COPIED
# into <app>/ewe-chrome: Firefox's content sandbox reads only the browser's
# own folder, so page-side actors cannot load from the repo (that was the
# "Failed to load resource://ewe/actors/EweSafeChild.sys.mjs" in tools/try.sh).
# Usage: tools/spike/install.sh <app dir>
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); repo=$(cd "$here/../.." && pwd)
app=${1:?usage: install.sh <firefox app dir>}
[ -x "$app/firefox" ] || [ -x "$app/ewe-web" ] || { echo "not a Firefox app dir: $app" >&2; exit 1; }
"$repo/tools/page.sh" >/dev/null   # bundle the page scripts into ewe/chrome/page
rm -rf "$app/ewe-chrome"
cp -r "$repo/ewe/chrome" "$app/ewe-chrome"
# app defaults load AFTER Firefox's own firefox.js (Arch puts its vendor.js
# here too); in defaults/pref/ firefox.js would override them
# (ewe-browser.js: the same file under the name it had before ewe Web)
rm -f "$app/defaults/pref/ewe-browser.js" "$app/browser/defaults/preferences/ewe-browser.js"
install -Dm644 "$repo/ewe/prefs/ewe-web.js" "$app/browser/defaults/preferences/ewe-web.js"
install -Dm644 "$repo/ewe/prefs/policies.json" "$app/distribution/policies.json"
install -m644 "$here/autoconfig.js" "$app/defaults/pref/autoconfig.js"
install -m644 "$here/ewe.cfg" "$app/ewe.cfg"   # finds ewe-chrome beside the browser itself
echo "ewe chrome + prefs in $app"
