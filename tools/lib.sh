# Shared by every tool. Build state lives outside the repo (never synced, never
# committed): $EWE_BUILD_ROOT, default ~/.cache/ewe-browser-next.
REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
ROOT=${EWE_BUILD_ROOT:-$HOME/.cache/ewe-browser-next}
upstream() { sed -n "s/^$1 *= *\"\(.*\)\"/\1/p" "$REPO/upstream.toml"; }
VERSION=$(upstream version)
SHA256=$(upstream sha256)
FPR=$(upstream gpg_fingerprint)
TARBALL=$ROOT/dl/firefox-$VERSION.source.tar.xz
SRC=$ROOT/src/firefox-$VERSION
IMAGE=localhost/ewe-browser-build:latest
log() { printf '\033[1m==>\033[0m %s\n' "$*" >&2; }
