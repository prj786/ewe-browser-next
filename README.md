# ewe Browser (next)

The next ewe Browser: Firefox's engine and window, made into ewe's browser.
It replaces today's Electron-based [ewe-browser](https://github.com/prj786/ewe-browser)
for the [ewe](https://github.com/prj786/ewe) desktop (Arch Linux, Hyprland).
The plan and the reasons are RFC-013 in the ewe repo
(`docs/RFC-013-browser-engine.md`).

**Status: Phase 0 — proving it works.** Nothing here is ready to use.
`docs/PHASE0.md` has every gate and what was measured.

## How it is built

- **Firefox, unchanged where possible.** The official release tarball,
  checked against Mozilla's signature, plus a short queue of small patches
  (`patches/`, empty so far). Everything ewe adds is new files.
- **ewe's look and features in the window** (`ewe/chrome/`): ewe's design
  tokens mapped onto Firefox's own, the tab rail, the bottom bar with
  workspaces, the page as a card, remote workspaces, Safe.
- **ewe's logic in Rust** (`rust/`): `ewe-browser-core`, a small program the
  browser starts beside itself and talks to in JSON lines — ewe's live theme,
  Safe, sync, remote, the command line. Its own Cargo workspace, testable
  without building Firefox.

## Layout

```
upstream.toml        the Firefox release and its checksum
patches/             the patch queue (one concern per patch)
ewe/branding/        name and icons (a modified Firefox may not be called Firefox)
ewe/chrome/          the window: EweBrowser.sys.mjs, ewe.css, tokens.css,
                     EweRemote.sys.mjs, actors/ (Safe)
rust/                ewe-browser-core (MPL-2.0)
mozconfig/           build configurations: dev, ci
containers/build/    the build image: Arch's own Firefox build dependencies
tools/               fetch, prepare, build; spike/ (Phase 0 loader)
tests/               Marionette driver, spikes, sites, DRM, bench/
docs/                PHASE0.md
```

## Build

Needs podman and about 30 GB of disk; build state lives in
`~/.cache/ewe-browser-next` (`EWE_BUILD_ROOT`), never in the repo.

```
podman build -t localhost/ewe-browser-build containers/build
tools/prepare.sh                 # download, check sha256 + Mozilla's signature, unpack, apply
tools/build.sh dev               # ./mach build in the container (about 50 min on 8 cores)
(cd rust && cargo test && cargo build --release)
```

Run a long build as its own user service, so it outlives the terminal:
`systemd-run --user --unit=ewe-browser-build tools/build.sh dev`. After an
interrupted build, delete empty object files before resuming:
`find ~/.cache/ewe-browser-next/obj-dev -name '*.o' -size 0 -delete`.

## Phase 0 checks

```
tools/spike/install.sh <app dir>              # load ewe/chrome into a build or a stock Firefox
python3 tests/spike_look.py <binary> <out>    # the look, live theme, workspaces, palette
python3 tests/spike_safe.py <binary>          # Safe through the actors (fake Safe daemon)
python3 tests/spike_remote.py <binary>        # remote workspaces leak nothing
python3 tests/drm.py <binary>                 # Widevine
python3 tests/sites.py <binary> <out.json>    # the must-work sites, logged out
python3 tests/bench/run.py                    # speed (needs the screen; see the file)
```

## Licence

MPL-2.0, the licence of Firefox itself (`LICENSE`). Firefox is a trademark of
the Mozilla Foundation; this is not Firefox and is not made by Mozilla.
