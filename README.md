# ewe Web

ewe's web browser: Firefox's engine and window, made into ewe's browser, for
the [ewe](https://github.com/prj786/ewe) desktop (Arch Linux, Hyprland). It
is the successor of the Electron-based
[ewe Browser](https://github.com/prj786/ewe-browser) and installs beside it.
The plan and the reasons are RFC-013 in the ewe repo
(`docs/RFC-013-browser-engine.md`).

**Status: 0.1.0-beta** (Gecko 161.0.1), an [eep](https://github.com/prj786/eep)
app. `docs/PHASE0.md` has the gates and what was measured, `docs/FEATURES.md`
what has been built since.

## Install

ewe Web is an eep app: one card, `ewe-web.eep`, attached to every
[release](https://github.com/prj786/ewe-web/releases). Put it in
`/Applications` (or open it in ewe Files and press Install, or
`eep add ewe-web.eep`): eep downloads the AppImage the card names, checks
its sha256, unpacks it once and adds ewe Web to the launcher. Updates come
from this repository's newest release (`eep updates`, `eep update`);
`eep remove ewe-web` takes it out. (eep 0.5 and later: the app is a folder
in `/Applications`, and both steps ask for an administrator's password.)

It needs what any Arch Firefox needs (nss, nspr, gtk3, ffmpeg for video:
all on an ewe system). Its profile is its own (`~/.mozilla/ewe-web`), so it
shares nothing with Firefox or the Electron ewe Browser.

## How it is built

- **Firefox, unchanged where possible.** The official release tarball,
  checked against Mozilla's signature, plus a short queue of small patches
  (`patches/`: one so far, the user agent). Everything ewe adds is new files.
- **ewe's look and features in the window** (`ewe/chrome/`): ewe's design
  tokens mapped onto Firefox's own, the sidebar with workspaces, the page as
  a card, Peek (Alt-click a link), split view, Firefox's own pages in ewe's
  look, the home page, downloads (with the dock), remote workspaces, Safe.
  `docs/REDESIGN.md` is the look, `docs/FEATURES.md` the rest.
- **ewe's logic in Rust** (`rust/`): `ewe-web-core`, a small program the
  browser starts beside itself and talks to in JSON lines — ewe's live theme,
  Safe, the ewe account, remote. Its own Cargo workspace, testable without
  building Firefox.

## Layout

```
VERSION              ewe Web's version (the Gecko version is upstream.toml's)
upstream.toml        the Firefox release and its checksum
patches/             the patch queue (one concern per patch)
ewe/branding/        name and icons (a modified Firefox may not be called Firefox)
ewe/chrome/          the window: EweBrowser.sys.mjs, EweSidebar.sys.mjs, ewe.css,
                     tokens.css, EwePeek.sys.mjs, EwePages.sys.mjs + pages.css
                     (Firefox's own pages), EweHome.sys.mjs + home/ (the home
                     page), EweDownloads.sys.mjs, EweRemote.sys.mjs, actors/ (Safe)
ewe/prefs/           ewe Web's defaults and policies
rust/                ewe-web-core (MPL-2.0)
mozconfig/           build configurations: dev, ci, release (PGO + LTO)
containers/build/    the build image: Arch's own Firefox build dependencies
packaging/           the AppImage's AppRun and launcher entry
tools/               fetch, prepare, build, package, release, try; spike/ (the chrome loader)
tests/               Marionette driver, the feature tests, sites, DRM, bench/
docs/                PHASE0.md, REDESIGN.md, FEATURES.md
```

## Build

Needs podman and about 30 GB of disk; build state lives in
`~/.cache/ewe-browser-next` (`EWE_BUILD_ROOT`), never in the repo.

```
podman build -t localhost/ewe-browser-build containers/build
tools/prepare.sh                 # download, check sha256 + Mozilla's signature, unpack, apply
tools/build.sh dev               # ./mach build in the container (about 50 min on 8 cores; minutes with sccache)
(cd rust && cargo test && cargo build --release)
tools/package.sh                 # the AppImage + ewe-web.eep in ~/.cache/ewe-browser-next/package
tools/release.sh                 # the fast build: PGO + LTO, as Arch and Zen build (two builds, about 2 h)
tools/try.sh                     # open the dev build on this desktop, its own profile
```

Run a long build as its own user service, so it outlives the terminal:
`systemd-run --user --unit=ewe-web-build tools/build.sh dev`. After an
interrupted build, delete empty object files before resuming:
`find ~/.cache/ewe-browser-next/obj-dev -name '*.o' -size 0 -delete`.

A UI change needs no build: `tools/spike/install.sh <app dir>` copies
`ewe/chrome` and the prefs into a build (`tools/try.sh` does it each start).

## Checks

```
python3 tests/home.py <binary> <out> [dark|light]       # the home page: search, suggestions, most visited
python3 tests/downloads.py <binary> <out> [dark|light]  # downloads: the button, the panel, the dock's record
python3 tests/redesign.py <binary> <out> [dark|light]   # the sidebar, the command bar, compact
python3 tests/peek.py <binary> <out> [dark|light]       # Peek and split view
python3 tests/pages.py <binary> <out> [dark|light]      # the user agent; Settings in ewe's look
python3 tests/window.py <binary> <out> [dark|light]     # fullscreen, dragging, panels, the ewe account
python3 tests/safe_fill.py <binary>; python3 tests/safe_save.py <binary>
```

Phase 0's own:

```
python3 tests/spike_look.py <binary> <out>    # the look, live theme, workspaces, palette
python3 tests/spike_safe.py <binary>          # Safe through the actors (fake Safe daemon)
python3 tests/spike_remote.py <binary>        # remote workspaces leak nothing
python3 tests/drm.py <binary>                 # Widevine
python3 tests/sites.py <binary> <out.json>    # the must-work sites, logged out
python3 tests/bench/run.py                    # speed (needs the screen; see the file)
python3 tests/bench/pageload.py --config …    # real page loads, build against build (headless)
```

`EWE_TEST_LOG=<file>` keeps the browser's own output (and, with the pref
`devtools.console.stdout.chrome`, its console) for any of them.

## Licence

MPL-2.0, the licence of Firefox itself (`LICENSE`). Firefox is a trademark of
the Mozilla Foundation; this is not Firefox and is not made by Mozilla.
