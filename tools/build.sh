#!/usr/bin/env bash
# Build inside the container (Arch's own build dependencies; nothing on the
# host). Usage: tools/build.sh [flavour] [mach args...]   flavour = mozconfig/<name>, default dev.
# Logs and /usr/bin/time numbers go to $ROOT/logs/build-<flavour>-<stamp>.log.
set -euo pipefail
. "$(dirname "$0")/lib.sh"
flavour=${1:-dev}; shift || true
[ -f "$REPO/mozconfig/$flavour" ] || { echo "no mozconfig/$flavour" >&2; exit 1; }
[ -d "$SRC" ] || "$REPO/tools/prepare.sh"
mkdir -p "$ROOT"/{logs,home,mozbuild,sccache}
sed "s|@ROOT@|$ROOT|g; s|@SRC@|$SRC|g" "$REPO/mozconfig/$flavour" > "$SRC/.mozconfig"
logf=$ROOT/logs/build-$flavour-$(date +%Y%m%d-%H%M%S).log
args=("$@"); [ ${#args[@]} -gt 0 ] || args=(build)
log "mach ${args[*]} ($flavour) → $logf"
if [ "${EWE_IN_CONTAINER:-}" = 1 ]; then
  # CI, or already inside the build image: no podman around it
  cd "$SRC"
  HOME="$ROOT/home" MOZBUILD_STATE_PATH="$ROOT/mozbuild" SCCACHE_DIR="$ROOT/sccache" \
    SCCACHE_CACHE_SIZE=${SCCACHE_CACHE_SIZE:-8G} MACH_BUILD_PYTHON_NATIVE_PACKAGE_SOURCE=pip MOZ_NOSPAM=1 \
    /usr/bin/time -v ./mach "${args[@]}" 2>&1 | tee "$logf"
  exit "${PIPESTATUS[0]}"
fi
podman run --rm --userns=keep-id --pids-limit=-1 --ulimit nofile=8192:8192 \
  -v "$ROOT:$ROOT" -w "$SRC" \
  -e HOME="$ROOT/home" -e MOZBUILD_STATE_PATH="$ROOT/mozbuild" \
  -e SCCACHE_DIR="$ROOT/sccache" -e SCCACHE_CACHE_SIZE=40G \
  -e MACH_BUILD_PYTHON_NATIVE_PACKAGE_SOURCE=pip -e MOZ_NOSPAM=1 \
  "$IMAGE" /usr/bin/time -v ./mach "${args[@]}" 2>&1 | tee "$logf"
