#!/usr/bin/env bash
# The release build: profile-guided (PGO) and link-time optimised (LTO), the
# way Arch builds firefox and Zen builds its releases. Three steps, each in
# the build container, each with its own log in $ROOT/logs:
#
#   1 instrument   build with --enable-profile-generate, then `mach package`
#   2 train        run that build through Mozilla's training pages
#                  (build/pgo/profileserver.py) on a virtual display
#                  → $ROOT/pgo/merged.profdata and $ROOT/pgo/jarlog
#   3 optimise     clobber, build again with the profile and LTO
#
#   tools/release.sh            all three
#   tools/release.sh 2 3        only these steps (1 must have run before)
#   tools/release.sh --check    configure step 1 and stop: checks mozconfig/release
#
# It is two full builds: about two hours on 8 cores and up to 22 GB of RAM
# (thin LTO; EWE_LTO=cross,full is Arch's choice and wants more than 30 GB).
# Run it when the machine is free, as a user unit so it outlives the shell:
#   systemd-run --user --unit=ewe-browser-release -p Nice=10 tools/release.sh
# The result is $ROOT/obj-release/dist/bin, used like obj-dev's.
set -euo pipefail
. "$(dirname "$0")/lib.sh"
[ -d "$SRC" ] || "$REPO/tools/prepare.sh"
mkdir -p "$ROOT"/{logs,home,mozbuild,sccache,pgo}
LTO=${EWE_LTO:-cross,thin}
stamp=$(date +%Y%m%d-%H%M%S)

# Run a command in $SRC inside the build image (or right here in CI, which
# is already inside it): the same environment as tools/build.sh.
run() {
  local name=$1; shift
  local logf=$ROOT/logs/release-$name-$stamp.log
  log "$name → $logf"
  if [ "${EWE_IN_CONTAINER:-}" = 1 ]; then
    ( cd "$SRC" && HOME="$ROOT/home" MOZBUILD_STATE_PATH="$ROOT/mozbuild" SCCACHE_DIR="$ROOT/sccache" \
        SCCACHE_CACHE_SIZE=${SCCACHE_CACHE_SIZE:-8G} MACH_BUILD_PYTHON_NATIVE_PACKAGE_SOURCE=pip MOZ_NOSPAM=1 \
        /usr/bin/time -v "$@" ) 2>&1 | tee "$logf"
    return "${PIPESTATUS[0]}"
  fi
  podman run --rm --userns=keep-id --pids-limit=-1 --ulimit nofile=8192:8192 \
    -v "$ROOT:$ROOT" -w "$SRC" \
    -e HOME="$ROOT/home" -e MOZBUILD_STATE_PATH="$ROOT/mozbuild" \
    -e SCCACHE_DIR="$ROOT/sccache" -e SCCACHE_CACHE_SIZE=40G \
    -e MACH_BUILD_PYTHON_NATIVE_PACKAGE_SOURCE=pip -e MOZ_NOSPAM=1 \
    "$IMAGE" /usr/bin/time -v "$@" 2>&1 | tee "$logf"
  return "${PIPESTATUS[0]}"
}

# mozconfig/release plus the lines of one step
mozconfig() {
  { sed "s|@ROOT@|$ROOT|g; s|@SRC@|$SRC|g" "$REPO/mozconfig/release"; printf '%s\n' "$@"; } > "$SRC/.mozconfig"
}

instrument() {
  mozconfig "ac_add_options --enable-profile-generate=cross"
  run 1-instrument ./mach build --priority normal
  run 1-package ./mach package
}

train() {
  # the training run wants a display and a session bus; neither is the desktop's
  run 2-train env LLVM_PROFDATA=llvm-profdata JARLOG_FILE="$ROOT/pgo/jarlog" \
    dbus-run-session xvfb-run -s "-screen 0 1920x1080x24 -nolisten local" \
    ./mach python build/pgo/profileserver.py
  mv -f "$SRC/merged.profdata" "$ROOT/pgo/merged.profdata"
  [ -s "$ROOT/pgo/merged.profdata" ] && [ -s "$ROOT/pgo/jarlog" ] || { echo "the training run left no profile" >&2; exit 1; }
  log "profile: $(stat -c %s "$ROOT/pgo/merged.profdata") bytes, jar log: $(stat -c %s "$ROOT/pgo/jarlog") bytes"
}

optimise() {
  [ -s "$ROOT/pgo/merged.profdata" ] || { echo "no profile yet: run steps 1 and 2 first" >&2; exit 1; }
  mozconfig "ac_add_options --enable-lto=$LTO" \
            "ac_add_options --enable-profile-use=cross" \
            "ac_add_options --with-pgo-profile-path=$ROOT/pgo/merged.profdata" \
            "ac_add_options --with-pgo-jarlog=$ROOT/pgo/jarlog"
  run 3-clobber ./mach clobber objdir
  run 3-optimise ./mach build --priority normal
  log "release build: $ROOT/obj-release/dist/bin"
}

if [ "${1:-}" = --check ]; then
  mozconfig "ac_add_options --enable-profile-generate=cross"
  run 0-check ./mach configure
  exit
fi
steps=("$@"); [ ${#steps[@]} -gt 0 ] || steps=(1 2 3)
for step in "${steps[@]}"; do
  case $step in
    1) instrument ;;
    2) train ;;
    3) optimise ;;
    *) echo "usage: tools/release.sh [--check | 1 2 3]" >&2; exit 2 ;;
  esac
done
