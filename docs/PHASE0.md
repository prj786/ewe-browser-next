# Phase 0 — prove it or pivot (RFC-013 §9)

The gates of RFC-013 §5, what was measured, and how. Raw outputs live in
`~/.cache/ewe-browser-next/` (logs/, spike/), never in the repo.

| Gate | Status | Evidence |
|---|---|---|
| G1 Sites | **logged-out pass ok** (19/19 load, no browser wall); signed-in check is the owner's | below |
| G2 DRM | **ok on our build**: Mozilla's GMP service serves Widevine to `ewe-browser-next`; Netflix/Spotify signed in is the owner's | below |
| G3 Speed | **passed with a decision**: start 3× faster, Speedometer 104 %, MotionMark 112 %, 4K on the GPU; memory +38–77 % → owner chose high-value-only isolation (level at 30 tabs, +30 % at 10); JetStream 0.65× accepted; the week-of-use feel check is still the owner's | below |
| G4 Look | **ok on stock Firefox and on our build**, 0 engine patches (our build still loads it through autoconfig; Phase 1 makes it a proper hook) | below |
| G5 Build | **local ok**: about 50 min for a non-PGO build on 8 cores at nice 10, peak 22 GB RAM; CI pending | below |
| G6 Rebase | waits for Firefox 162 (2026-12-08) | — |
| G7 Remote | **ok on stock Firefox and on our build**: no direct connection, no local DNS, fails closed | below |
| G8 Rust | **ok**: the sidecar does theme, Safe and the pipe; in-tree Rust measured and kept for later (cargo vet + a 13-min vendor step per change) | below |

## G1 — sites (logged out, stock Firefox 161.0.1, headless, 2026-12-03)

`python3 tests/sites.py <binary> <out.json>` over `tests/sites.json` (+ the owner's `sites.local.json`): every site
loads; none shows an "unsupported browser" wall. Notes:

- Netflix: its sign-in page carries a CAPTCHA (normal logged out).
- **Disney+: "not available in your region"** — a regional block for any
  browser, so it cannot be part of G1 from here.
- Weak signal by design: headless, under Marionette (`navigator.webdriver`),
  no account. The owner signing in to each is the real check.

## G2 — DRM

Stock Firefox 161.0.1 (Arch): `python3 tests/drm.py <binary>` → Widevine CDM
4.10.3112.0 installed from Mozilla's GMP service in 29 s; a page gets
`com.widevine.alpha` and creates MediaKeys. Our build names itself
`ewe-browser-next` / distribution `org.ewe`: whether Mozilla's service serves
it is the real question. Then Netflix and Spotify signed in (owner).

**Our build (2026-12-03):** `ewe-browser-next` 161.0.1, distribution `org.ewe`,
unofficial branding, no Mozilla keys: `simpleCheckAndInstall` installed
`gmp-widevinecdm` 4.10.3112.0 (and `gmp-gmpopenh264`) in 6.9 s, and a page
gets `com.widevine.alpha` and creates MediaKeys. Mozilla's service serves a
fork; no licence deal needed on Linux.

## G3 — speed (2026-12-03 09:00, owner away, laptop on AC)

`python3 tests/bench/run.py --browsers ewe-electron,firefox,chromium,ewe-gecko-dev`:
Core Ultra 7 258V (8 cores, 30 GB), DP-1 2560×1440 @ 100 Hz scale 1, each
browser in a fresh profile on an on-screen empty workspace. Suites served
locally from their git heads (Speedometer is the `next` branch, not the 3.1
release; JetStream 3; MotionMark 1.3). One run per suite.

| | ewe Browser today (Electron 44, Chromium 152) | Firefox 161.0.1 (Arch) | Chromium 158 (Arch) | our dev build (no PGO/LTO) |
|---|---|---|---|---|
| Start → first page `load`, warm median (first run) | 2844 ms (2910) | 968 ms (1011) | 271 ms (302) | 1073 ms (1071) |
| Memory, whole tree PSS, 1 / 10 / 30 real tabs | 436 / 1269 / 4139 MB | 757 / 2241 / 5731 MB | 510 / 1420 / 3970 MB | 754 / 2479 / 6099 MB |
| Speedometer (next) | 31.2 ± 1.7 | 32.3 ± 2.1 | 29.9 ± 1.6 | 24.6 ± 1.5 |
| JetStream 3 (geomean of 77) | 302.2 | 196.9 | 295.0 | 191.0 |
| MotionMark | 2215 | 2475 | 2022 | 2092 |
| 4K VP9 30 fps, 20 s: dropped / CPU (of one core) | 0 of 600 / 16 % | 2 of 595 / 27 % | 0 of 594 / 15 % | 6 of 593 / 32 % |

Against the G3 thresholds (today's Electron build = 100 %):

- cold start no slower — **pass**: 0.97–1.07 s against 2.84 s (Electron waits
  up to 2.5 s for its component updater before the first window; the owner
  hides that with background mode).
- memory no higher — **fail**: Firefox +77 % at 10 tabs, +38 % at 30.
- Speedometer ≥ 75 % — **pass**: stock Firefox 104 %; our dev build 79 %
  (no PGO/LTO; a release build should land on stock Firefox).
- 4K video on the GPU — **pass** (27 % of one core is hardware decode;
  software 4K VP9 takes several cores).
- Not a gate, said plainly: JetStream (big JS/Wasm programs) 0.65× of the
  Chromium engines, as Phoronix measured.

Memory tuning (headless Firefox 161, same 30 pages, 45 s; relative numbers):

| setting | 10 tabs | 30 tabs |
|---|---|---|
| default (every site in its own process) | 2170 MB | 5285 MB |
| `fission.webContentIsolationStrategy = 2` (isolate only high-value sites) | 1940 (−11 %) | 4229 (−20 %) |
| + `dom.ipc.processCount = 4` | 1676 (−23 %) | 4180 (−21 %) |

With both, Firefox is level with Electron at 30 tabs and about +30 % at 10.
The trade: fewer process boundaries between sites (Spectre-class isolation
kept only for "high-value" sites).

**Decided (owner, 2026-12-03): Firefox, isolate high-value sites.**
`fission.webContentIsolationStrategy = 2` and `dom.ipc.processCount = 4` are
ewe defaults. Firefox learns high-value sites from COOP headers (works as is)
and from its own password manager (off in ewe), so Safe tells it instead:
`ewe-browser-core`'s `safe.sites` gives the origins of every Safe login and
the chrome adds Firefox's own `highValueHasSavedLogin` permission (30 days,
refreshed at each start); a real click into a login field adds
`highValueIsLoggedIn`. Checked on our build (`tests/spike_safe.py`): both
Safe sites get the permission, a site not in Safe does not, and the Safe site
then loads in its own process (`webIsolated=http://127.0.0.1`) while ordinary
sites share `web`.

## G4 — look (stock Firefox 161.0.1 + the spike loader)

`tools/spike/install.sh <app dir>` then `python3 tests/spike_look.py <binary> <out>`:

- Rail 264 px (Firefox's own vertical tabs), page card at x 264 / y 8 with the
  ewe radius, bottom bar 32 px full width, top toolbar 0 px.
- Live theme: dark → light by an atomic rename of the token file reaches the
  window in 228–339 ms (200 ms of it is the sidecar's settle time).
- Workspaces: a new workspace shows only its tab (1 of 4 visible), switching
  back shows the other 3. Pinned tabs are not per-workspace yet (Firefox never
  hides pinned tabs).
- The URL bar is the palette: hidden until focused, then 640 px centred.
- No engine patch: tokens map at Firefox's token layer (`ewe/chrome/ewe.css`),
  the launcher's own tool buttons are hidden with an adopted sheet in its
  shadow root, the pins promo by its pref.

Found on the way (selector canary material):

- `SessionStore` moved to `moz-src:///browser/components/sessionstore/` in
  161; the chrome now takes it from the window (`win.SessionStore`).
- Tab label colour comes from `--tab-text-color` / `--tab-text-color-selected`
  on `.tab-content`, not from `color`.
- `GMPInstallManager.checkAndInstall` is `simpleCheckAndInstall` in 161.
- Marionette chrome access needs `MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1`.

Still Phase 3: rail hide + edge peek, Lucide icons, extension buttons (they
lived in the hidden toolbar and the launcher), pinned tiles, toasts.

## G5 — build

Container `localhost/ewe-browser-build` (Arch's makedepends for firefox
161.0.1-1). `tools/build.sh dev` (no PGO/LTO). Found on the way:

- `MOZ_APP_PROFILE` can only be set by `browser/moz.configure` (a patch);
  until then the profile is `~/.mozilla/ewe-browser-next`.
- Podman's default pids limit (2048) kills the build (`EAGAIN` spawning
  rustc): `--pids-limit=-1`.
- A build started from an agent session dies with the session: run it as a
  transient user unit (`systemd-run --user --unit=ewe-browser-build`).
- `pyyaml==6.0.3` pip conflict at mach start-up is harmless ("faster native
  loading is disabled").
- **A killed build leaves empty object files** that make treats as done: the
  next run failed linking `libgkcodecs.so` (`aom_codec_av1_cx` undefined, 42
  zero-byte `.o`). After any interrupted build:
  `find $ROOT/obj-dev -name '*.o' -size 0 -delete`.
- Time: the runs that made the build (2:20 + 4:54 + 38:46 + 4:06 of
  compiling, the first two killed) add up to about 50 minutes at nice 10, with
  the spikes running beside it and sccache cold. Peak RSS 22 GB (the 30 GB
  laptop held; a 16 GB machine would need fewer jobs).
- The built browser says `Mozilla ewe-browser-next 161.0.1`: `Vendor` is still
  Mozilla (`browser/moz.configure` implies it) — a Phase 1 patch, with
  `MOZ_APP_PROFILE`.
- The same look, Safe, remote and DRM spikes pass on the build as on stock
  Firefox.

## G7 — remote workspaces (stock Firefox 161.0.1, 2026-12-03)

`python3 tests/spike_remote.py <binary>`: a SOCKS5 server standing in for
`ewe-remote tunnel`, an origin, and a trap that every DIRECT connection lands
on (`network.dns.native-is-localhost` + the trap's port in every URL); the
DNS check reads Firefox's own DNS cache (`nsIDashboard.requestDNSInfo`).
`ewe/chrome/EweRemote.sys.mjs`: a container per remote computer and an
`nsIProtocolProxyChannelFilter` that sends that container's channels to the
tunnel with `TRANSPARENT_PROXY_RESOLVES_HOST`, or to a closed port when there
is no tunnel. Result, all true:

- the page, its image, its `fetch` and its favicon load through the tunnel,
  names sent as names (SOCKS ATYP 3);
- `localhost` in the remote workspace is the far side's;
- the default workspace still goes direct (the trap works);
- no request from the remote container reaches the trap, and no remote host
  is in the local DNS cache (`network.dns.disablePrefetch`);
- tunnel dropped → `about:neterror?e=proxyConnectFailure`, nothing sent.

About 80 lines where Electron needed a request gate and three leak fixes
(DNS prefetch, favicons, history). Not tested yet: WebRTC
(`media.peerconnection.ice.proxy_only_if_behind_proxy` is set), downloads
and service workers in the container, the real `ewe-remote` CLI.

## Safe (owner: "ewe safe … integrations too"; RFC-013 §6.7)

`python3 tests/spike_safe.py <binary>` against a fake Safe daemon
(`EWE_SAFE_SOCKET`), never the owner's. `ewe/chrome/actors/EweSafe{Child,Parent}`
+ the sidecar's `safe.logins`. All true:

- Firefox's own password manager and form autofill are off (`signon.*`,
  `extensions.formautofill.*`);
- a click into a password field asks for logins; the parent takes the origin
  from the frame's own document principal, so a cross-origin iframe gets its
  own logins (`frame-1`), never the top page's;
- only `{id, title, username}` cross the pipe; 2 Safe calls, both `list`;
- a script's `.focus()` asks nothing.

Found on the way:

- Firefox 161 refuses a window actor in web content processes unless it is
  registered with `safeForUntrustedWebProcess: true` (the parent trusts
  nothing from the child — ours already does).
- A script's `.focus()` fires a **trusted** `focusin` in Gecko: the child
  keeps ewe-browser's rule (a real pointer press on the field or its label,
  or a real Tab, within 1 s). Marionette's click sends `mousedown` but no
  `pointerdown`, so both count.

Against a real Safe, `safe.logins` returned only `id`, `title` and
`username` per login.

## G8 — Rust

`rust/` (own workspace, MPL-2.0): `ewe-browser-core` 0.7 MB, JSON lines on
stdin/stdout. Reads the live tokens (64 colours, 72 base values), watches the
file, answers Safe's `status` through `safe-client` (counts only), errors on
unknown ops. `cargo test`: 8 passed (theme, Safe site matching incl. https-never-to-http and look-alike hosts). Started by the chrome with
`Subprocess.sys.mjs`; `hello` round trip ok inside the browser.

## Carried into Phase 1

- **Patch 0001** (`patches/0001-tabbrowser-workspace-hides-pinned-tabs.patch`,
  written and dry-run clean on 161.0.1, not yet built): `hideTab()` may hide a
  pinned tab when the caller is ewe's workspace switch, so every workspace
  has its own pinned tabs (owner's choice). Without it Firefox ignores the
  call, so the chrome code works either way. A tab sharing the camera, mic or
  screen is never hidden (Firefox's rule) — it stays visible across a
  workspace switch.
- **Stale chrome after an update (2026-12-03).** The profile's script cache
  (`startupCache/scriptCache.bin`) keeps compiled chrome modules until the
  build ID changes. New `ewe/chrome` on the same build ran the old
  JavaScript under the new CSS (the owner saw the old sidebar, unstyled).
  `tools/try.sh` now launches with `-purgecaches`; the package must never
  ship chrome changes without a new build ID (or must purge on upgrade).
- **Where the profile lives.** Today's `~/.config/ewe-browser` is the Electron
  build's, and two of its files are contracts read by other parts of ewe:
  `downloads.json` (the dock) and `sync/status.json` (ewe Sync). Proposal:
  the new browser keeps `~/.config/ewe-browser` as ewe's folder (the sidecar
  writes those contract files there) and puts the Firefox profile inside it
  (`~/.config/ewe-browser/gecko/`) with a small dir-provider patch;
  `MOZ_APP_VENDOR` stops being Mozilla in the same patch. Firefox 161's own
  default is `$XDG_CONFIG_HOME/mozilla/<app>` (its `--with-user-appdir`
  default is now `mozilla`, no dot), legacy `~/.mozilla/<app>` only when that
  folder already exists.
- **The loader hook.** Phase 0 loads `ewe/chrome` through autoconfig (a
  supported Firefox mechanism). Phase 1 packages it in the omni.ja under
  `resource://ewe/` and starts it from a startup category entry, one
  `components.conf` + one line in `browser/components/moz.build`.
- CI workflow `.github/workflows/build.yml` (G5) is written, not run: it waits
  for the public repo.

## G8 — what Rust inside Firefox would cost (2026-12-03)

A probe crate (`toolkit/components/ewe-probe`, one dependency Firefox does
not vendor: `psl`) added to `gkrust-shared`, then `./mach vendor rust`:

- **12 min 46 s**, almost all of it network: on a release tarball, cargo
  first re-fetches every git dependency Firefox pins (ANGLE, wgpu, Glean,
  neqo, audioipc, …) before it can lock anything. It then locked `psl`
  2.1.270 + `psl-types` 2.0.11 into Firefox's one `Cargo.lock`.
- **cargo vet refused**: `Missing audit for psl:2.1.270 (requires
  ['safe-to-deploy'])` (and psl-types) — "new rust crates were not
  vendored". Going on needs an audit or exemption for every new crate and
  every version bump, in `supply-chain/audits.toml` / `config.toml`
  (9,718 + 873 lines that Mozilla changes all the time: rebase conflicts).
- Inside the tree a public-suffix crate is not even needed: Firefox has its
  own eTLD service. In-tree Rust should use what Firefox vendors and nothing
  else.

So: ewe's Rust stays in `ewe-browser-core` (its own lockfile, plain
`cargo test`, no vetting against Mozilla's lists). In-tree Rust is kept for
what Gecko needs in-process (a passkey backend, later), with no new crates.
The tree was restored afterwards (the three files re-extracted from the
tarball with their original times, the probe deleted).
