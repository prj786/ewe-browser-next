#!/usr/bin/env bash
# Phase 0: open the dev build on this desktop for a hands-on check (G1 signed
# in, Netflix/Spotify for G2). Its own profile in ~/.cache/ewe-browser-next/try-profile
# (kept between runs, so sign-ins stay); nothing touches other browsers.
#   tools/try.sh [url...]
set -euo pipefail
. "$(dirname "$0")/lib.sh"
bin=$ROOT/obj-dev/dist/bin
[ -x "$bin/ewe-web" ] || { echo "no build yet: tools/build.sh dev" >&2; exit 1; }
"$REPO/tools/spike/install.sh" "$bin" >/dev/null
install -m755 "$REPO/rust/target/release/ewe-web-core" "$bin/ewe-web-core"
profile=$ROOT/try-profile
mkdir -p "$profile"
# -purgecaches: the profile's script cache keeps compiled chrome modules until
# the build ID changes, so a new ewe/chrome with the same build would run the
# old JavaScript under the new CSS (seen 2026-12-03: the old sidebar, unstyled).
# Only when something did change: purging on every launch made each start
# compile all of Firefox's own chrome again (a slow start, slow first pages).
stamp=$profile/.ewe-chrome-stamp
now=$( { find "$bin/ewe-chrome" "$bin/browser/defaults/preferences" "$bin/distribution" -type f -print0 | sort -z | xargs -0 sha256sum
         stat -c '%s %Y' "$bin/libxul.so" "$bin/ewe-web-core"; } | sha256sum | cut -d' ' -f1)
purge=()
if [ "$(cat "$stamp" 2>/dev/null)" != "$now" ]; then
  purge=(-purgecaches)
  echo "$now" > "$stamp"
fi
exec "$bin/ewe-web" --no-remote --profile "$profile" "${purge[@]}" "$@"
