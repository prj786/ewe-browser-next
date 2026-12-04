#!/usr/bin/env bash
# ewe Web's release files: the pacman package for ewe's repository [ewe]
# (owner, 2026-12-04: the default browser, `ewe` depends on it), and for any
# other Arch an AppImage with the eep card that names it (RFC-010).
#
#   tools/package.sh [flavour]          flavour = mozconfig/<name>, default dev
#
# 1. `mach package` (in the build container): Firefox's own app folder
# 2. that folder + ewe: the chrome, prefs and policies (tools/spike/install.sh),
#    the sidecar (ewe-web-core); everything stripped of debug symbols
# 3. an AppDir around it: AppRun, the launcher entry, the icons
# 4. the AppImage: AppImage's own type2 runtime (pinned below, its sha256
#    checked) + the AppDir as a zstd squashfs. eep unpacks it once with
#    --appimage-extract and runs it from the tree; nothing needs FUSE.
# 5. the card, ewe-web.eep (eep's docs/CARD.md, source = "appimage"; the
#    file's name is free, the card's `name` is what eep shows): the
#    release's address, the GitHub repository eep asks for updates, the
#    file's sha256 and size, the icon. Drop it into /Applications, or
#    `eep add` it, and eep installs ewe Web.
#
# 6. the pacman package (packaging/arch/PKGBUILD, makepkg on the AppDir)
#
# Out: $ROOT/package/ewe-web-<version>-x86_64.AppImage, ewe-web.eep,
# ewe-web-<pkgver>-1-x86_64.pkg.tar.zst, SHA256SUMS. VERSION is ewe Web's own
# (X.Y.Z-beta); the Gecko version is upstream.toml's.
set -euo pipefail
. "$(dirname "$0")/lib.sh"
flavour=${1:-dev}
APP=ewe-web
NAME="ewe Web"
REPO_SLUG=${EWE_WEB_REPO:-prj786/ewe-web}
EWE_VERSION=$(tr -d ' \n' < "$REPO/VERSION")
TAG=v$EWE_VERSION
FILE=$APP-$EWE_VERSION-x86_64.AppImage
URL=https://github.com/$REPO_SLUG/releases/download/$TAG/$FILE
# AppImage's type2 runtime, release 20251108 (github.com/AppImage/type2-runtime)
RUNTIME_URL=https://github.com/AppImage/type2-runtime/releases/download/20251108/runtime-x86_64
RUNTIME_SHA256=2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d

obj=$ROOT/obj-$flavour
work=$ROOT/package/work
out=$ROOT/package
appdir=$work/AppDir
lib=$appdir/usr/lib/$APP

# 1. Firefox's app folder
log "mach package ($flavour)"
"$REPO/tools/build.sh" "$flavour" package >/dev/null
tarball=$(ls -t "$obj"/dist/$APP-*.tar.* | head -1)
[ -f "$tarball" ] || { echo "mach package left no tarball in $obj/dist" >&2; exit 1; }
log "app folder from $(basename "$tarball")"

# 2. + ewe
rm -rf "$work"; mkdir -p "$appdir/usr/lib" "$out"
tar -xf "$tarball" -C "$appdir/usr/lib"
[ -x "$lib/$APP" ] || { echo "no $APP binary in $tarball" >&2; exit 1; }
"$REPO/tools/spike/install.sh" "$lib" >/dev/null
(cd "$REPO/rust" && cargo build --release --quiet)
install -m755 "$REPO/rust/target/release/ewe-web-core" "$lib/ewe-web-core"
# A new build ID for every package: Firefox keeps compiled chrome scripts in
# the profile (startupCache) until the build ID changes, so a release made
# from the same engine build would run the old release's ewe chrome under
# the new CSS (seen with tools/try.sh, 2026-12-03). A changed ID purges it.
sed -i "s/^BuildID=.*/BuildID=$(date -u +%Y%m%d%H%M%S)/" "$lib/application.ini"

# 3. the AppDir
install -m755 "$REPO/packaging/AppRun" "$appdir/AppRun"
sed "s/@VERSION@/$EWE_VERSION/" "$REPO/packaging/ewe-web.desktop" > "$appdir/$APP.desktop"
install -Dm644 "$REPO/ewe/branding/content/about-logo.svg" "$appdir/$APP.svg"
install -Dm644 "$REPO/ewe/branding/content/about-logo.svg" "$appdir/usr/share/icons/hicolor/scalable/apps/$APP.svg"
for size in 16 22 24 32 48 64 128 256; do
  install -Dm644 "$REPO/ewe/branding/default$size.png" "$appdir/usr/share/icons/hicolor/${size}x$size/apps/$APP.png"
done
ln -s "usr/share/icons/hicolor/256x256/apps/$APP.png" "$appdir/.DirIcon"
install -Dm644 "$appdir/$APP.desktop" "$appdir/usr/share/applications/$APP.desktop"
install -m644 "$REPO/LICENSE" "$appdir/LICENSE"

# 4. the AppImage
runtime=$ROOT/dl/appimage-runtime-x86_64-20251108
if ! echo "$RUNTIME_SHA256  $runtime" | sha256sum -c --status 2>/dev/null; then
  log "AppImage runtime"
  curl -fsSL -o "$runtime.part" "$RUNTIME_URL"
  echo "$RUNTIME_SHA256  $runtime.part" | sha256sum -c --status || { echo "the AppImage runtime's sha256 does not match" >&2; exit 1; }
  mv "$runtime.part" "$runtime"
fi
log "strip and squash (in the build container)"
# root inside the container is this user outside it (rootless podman); the
# image gets squashfs-tools from its Containerfile, an older image here
podman run --rm -v "$ROOT:$ROOT" -w "$work" "$IMAGE" sh -euc '
  command -v mksquashfs >/dev/null || pacman -Sy --noconfirm --needed squashfs-tools >/dev/null
  find AppDir/usr/lib -type f \( -name "*.so" -o -perm -u+x \) -exec sh -c "
    for f; do head -c4 \"\$f\" | grep -q ELF && strip --strip-debug \"\$f\"; done" _ {} +
  rm -f squash.img
  mksquashfs AppDir squash.img -root-owned -noappend -comp zstd -Xcompression-level 19 -b 1M -quiet
'
cat "$runtime" "$work/squash.img" > "$out/$FILE.part"
chmod 755 "$out/$FILE.part"
mv "$out/$FILE.part" "$out/$FILE"
rm -f "$work/squash.img"

# 5. the card
sha=$(sha256sum "$out/$FILE" | cut -d' ' -f1)
size=$(stat -c %s "$out/$FILE")
icon=$(base64 -w0 "$REPO/ewe/branding/content/about-logo.svg")
CARD=$APP.eep
rm -f "$out/$NAME.eep"
cat > "$out/$CARD" <<EOF
eep = 0
id = "$APP"
name = "$NAME"
kind = "gui"
source = "appimage"
version = "$EWE_VERSION"
url = "$URL"
repo = "$REPO_SLUG"
sha256 = "$sha"
size = $size
icon_type = "image/svg+xml"
icon_data = "$icon"
EOF
# 6. the pacman package: the AppDir (stripped above) as /usr/lib/ewe-web
PKGVER=${EWE_VERSION//-/}
pkgwork=$work/pkg
rm -rf "$pkgwork"; mkdir -p "$pkgwork"
sed "s/@PKGVER@/$PKGVER/" "$REPO/packaging/arch/PKGBUILD" > "$pkgwork/PKGBUILD"
log "pacman package"
(cd "$pkgwork" && EWE_APPDIR=$appdir PKGDEST=$out SRCDEST=$pkgwork BUILDDIR=$pkgwork/build \
  makepkg -f --nodeps --noconfirm --noprogressbar >/dev/null)
PKG=$APP-$PKGVER-1-x86_64.pkg.tar.zst
[ -f "$out/$PKG" ] || { echo "makepkg left no $PKG" >&2; exit 1; }
rm -rf "$pkgwork"

(cd "$out" && sha256sum "$FILE" "$CARD" "$PKG" > SHA256SUMS)
log "ewe Web $EWE_VERSION (Gecko $VERSION): $out/$PKG, $out/$FILE ($((size / 1048576)) MB), $out/$CARD"
