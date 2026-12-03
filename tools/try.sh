#!/usr/bin/env bash
# Phase 0: open the dev build on this desktop for a hands-on check (G1 signed
# in, Netflix/Spotify for G2). Its own profile in ~/.cache/ewe-browser-next/try-profile
# (kept between runs, so sign-ins stay); nothing touches other browsers.
#   tools/try.sh [url...]
set -euo pipefail
. "$(dirname "$0")/lib.sh"
bin=$ROOT/obj-dev/dist/bin
[ -x "$bin/ewe-browser-next" ] || { echo "no build yet: tools/build.sh dev" >&2; exit 1; }
"$REPO/tools/spike/install.sh" "$bin" >/dev/null
install -m755 "$REPO/rust/target/release/ewe-browser-core" "$bin/ewe-browser-core"
profile=$ROOT/try-profile
mkdir -p "$profile"
# -purgecaches: the profile's script cache keeps compiled chrome modules until
# the build ID changes, so a new ewe/chrome with the same build would run the
# old JavaScript under the new CSS (seen 2026-12-03: the old sidebar, unstyled).
exec "$bin/ewe-browser-next" --no-remote --profile "$profile" -purgecaches "$@"
