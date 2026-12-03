#!/usr/bin/env bash
# Download the pinned Firefox source and check it: sha256 from upstream.toml
# and Mozilla's release signature. Re-running with a good file does nothing.
set -euo pipefail
. "$(dirname "$0")/lib.sh"
base=https://archive.mozilla.org/pub/firefox/releases/$VERSION/source/firefox-$VERSION.source.tar.xz
mkdir -p "$ROOT/dl"
[ -s "$TARBALL" ] || { log "downloading Firefox $VERSION"; curl -fL --retry 3 -o "$TARBALL.part" "$base"; mv "$TARBALL.part" "$TARBALL"; }
[ -s "$TARBALL.asc" ] || curl -fsSL --retry 3 -o "$TARBALL.asc" "$base.asc"
log "checking sha256"
echo "$SHA256  $TARBALL" | sha256sum -c --quiet -
log "checking Mozilla's signature"
ring=$(mktemp -d); trap 'rm -rf "$ring"' EXIT
gpg --homedir "$ring" --quiet --import "$REPO/tools/keys/mozilla-release.asc" 2>/dev/null
# VALIDSIG names the signing subkey first and the primary key last: check the last.
gpg --homedir "$ring" --status-fd 1 --verify "$TARBALL.asc" "$TARBALL" 2>/dev/null \
  | grep -q "^\[GNUPG:\] VALIDSIG .* $FPR\$" || { echo "bad signature" >&2; exit 1; }
log "Firefox $VERSION ok"
