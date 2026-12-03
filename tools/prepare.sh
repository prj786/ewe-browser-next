#!/usr/bin/env bash
# Unpack the checked tarball into a fresh tree and put ours on top:
# patches/*.patch in order, then the added files (branding). Never edit
# $SRC by hand; change the repo and run this again.
set -euo pipefail
. "$(dirname "$0")/lib.sh"
"$REPO/tools/fetch.sh"
log "unpacking into $SRC"
rm -rf "$SRC"; mkdir -p "$ROOT/src"
tar -xf "$TARBALL" -C "$ROOT/src"
cd "$SRC"
shopt -s nullglob
for p in "$REPO"/patches/*.patch; do log "patch $(basename "$p")"; patch -Np1 --no-backup-if-mismatch -i "$p"; done
log "branding"
rm -rf browser/branding/ewe; cp -r "$REPO/ewe/branding" browser/branding/ewe
log "ready: $SRC"
