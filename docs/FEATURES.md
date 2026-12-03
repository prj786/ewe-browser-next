# Reliable and useful — what was added on 2026-12-03

The owner, with the redesign in place: sites said "you are using an older
browser"; Settings did not match the browser; split view and "Alt-click as a
popup view" were wanted; pages loaded slowly. "The same approach Zen is
using" — Zen is a Firefox fork too, so its source was read for each point
(github.com/zen-browser/desktop, on Firefox 161.0.1 like this tree).

`docs/REDESIGN.md` is the look. This file is how each of these is built,
how it is tested, and what is next.

## ewe Web, its home page, its downloads, an eep app — the same evening

The owner: "add home page ewe like one simple with search bar and most
visited webpages, also its own download view which will work with dock.
after that lets release it. call it ewe web instead of browser. it should be
eep package. so i can install it here with my os". Asked, and answered: the
build without PGO for this first release (PGO + LTO next), the dock taught
to read ewe Web's downloads (dock 1.7.0, in an ewe patch release), the
repository renamed `prj786/ewe-web`.

### The name

**ewe Web.** The binary, the Wayland app id, the launcher entry and the icon
are `ewe-web`; the sidecar is `ewe-web-core`; the profile is
`<vendor>/ewe-web` (`~/.mozilla/ewe-web`). It installs beside the Electron
ewe Browser, which keeps every name of its own (and stays what `ewe`
depends on for now). Firefox's own words for itself come from the branding
(`ewe/branding/locales/en-US/brand.ftl`): Settings, the About box and the
window title say ewe Web. The build cache keeps its folder
(`~/.cache/ewe-browser-next`).

### The home page

`about:home` and `about:newtab` are ewe's page (`ewe/chrome/home/`), never
Firefox's (activity stream): a search field, and under it the sites you
visit most.

- **The field** is ewe's Text field, large. It names the default engine
  ("Search with Google or enter address"), shows the engine's suggestions as
  you type (Firefox's own controller: Settings → Search decides whether
  there are any; a private window asks nothing of form history), ↑ ↓ to
  pick one, Enter to go. An address goes there; anything else is searched.
- **The sites** are up to eight tiles, four across: the site's icon on a
  raised square, its name under it ("github", "mail.google"). Firefox's own
  query and blocked list (`NewTabUtils`), one tile per host, a little
  quicker to fill than Firefox's (two visits in a fortnight, not seven in a
  month). A click opens it here, a middle click or Ctrl in a new tab,
  Alt-click in a Peek; the × on a tile keeps that site off the page. With
  nothing visited yet the page says "Sites you visit often will show here."
- **Settings → Home** still decides: "Web Search" off hides the field,
  "Shortcuts" off hides the sites (activity stream's two prefs).

How (`EweHome.sys.mjs`, no patch): ewe's chrome folder becomes the chrome
package `ewe` (`chrome://ewe/content/` = `ewe-chrome/home/`, registered at
start-up the way Firefox registers an add-on's chrome). Firefox's own
about:home / about:newtab module is kept — Firefox's newtab code asks it for
more than pages — and gets two methods of ewe's: `newChannel` loads ewe's
page, `getURIFlags` drops "load me in a child", so the page loads in the
parent process with chrome privileges, like Settings. The address stays
`about:home`: the tab counts as blank (the command bar reuses it, the
sidebar's field stays empty), and the page reads Places and the search
engine directly, with no actor in between. Its colours are the live
`--ewe-*` tokens EwePages generates for Firefox's own pages, so it follows
the theme with the window. Nothing of Firefox's page is prepared ahead any
more: no preloaded tab, no start-up cache (`browser.newtab.preload`,
`browser.startup.homepage.abouthome_cache.enabled`).

Found on the way: **Firefox 161 has no `Services.search`** (the service is a
module of its own, `SearchService.sys.mjs`). The sidebar's address field
searched through it, so since the move to 161 typing words there and
pressing Enter did nothing. Both use the module now (and a private window its
private engine).

Test: `python3 tests/home.py <binary> <out> [dark|light]` — 18 checks: both
pages are ewe's, in the parent process, with a blank address; ewe's tokens
and a live theme change; the engine's name; suggestions from a local engine
and Enter on one; Enter on an address and on words; the tiles in order, a
click, removing one; the empty line; Settings → Home hiding both.

### Downloads, and the dock

Firefox's downloads panel hangs from a toolbar button ewe does not have.
ewe Web has its own (`EweDownloads.sys.mjs`, section 2l of `ewe.css`):

- **A button in the sidebar's bottom row**, in the blank that balances it
  (the workspace marks keep their place), while there are downloads to
  show. A ring round it while one runs — the share of what is running that
  has come, a quarter going round while a size is unknown — and the glyph
  lights for a moment when one lands. Ctrl Shift Y, and Library → Downloads,
  open it too.
- **Its panel**, in the floating grammar of the Safe prompt and the command
  bar: each download with its file's icon, name, a progress bar while it
  runs, "2.1 MB of 4.0 MB · 835 kB/s", and what can be done — pause and
  resume (when the site allows), cancel, try again, show in its folder; a
  click on a finished one opens it. The Downloads folder and Clear at the
  top, "Show all downloads" (Firefox's about:downloads, in ewe's look) at
  the foot.
- **When a download starts** Firefox asks for its panel: ewe's opens
  instead — or, when the sidebar is out of sight (compact, fullscreen), a
  toast says "Downloading …" with Show. Firefox's own button is never
  drawn (it drew its progress outside the hidden toolbar, at the top of the
  window).
- **A private window** shows its own downloads only, and none of them is
  ever written down.

**The dock** reads `$XDG_CONFIG_HOME/ewe-web/downloads.json`: the format
the Electron browser writes for it (`{version: 1, entries: [{id, url,
filename, path, mime, received, total, speed, status, started, ended}]}`,
newest first, times in ms, `progressing | paused | completed | cancelled |
interrupted`), written atomically, at most once a second while anything
runs. ewe Web's own file, not the Electron browser's: the two browsers would
overwrite each other's rows. Dock 1.7.0 reads both files, merges them
newest first, and a click on a running row brings forward the browser it
runs in. Firefox forgets finished downloads at a restart; the record keeps
them (up to 200, until Clear), since the dock shows a day's.

Test: `python3 tests/downloads.py <binary> <out> [dark|light]` — 17 checks
against a local server that sends slowly and resumes: no button before;
the button's place, its ring; ewe's panel on Firefox's "a download
started"; the running row; pause, resume, landing; newest first; the record
while running and when done (whole size, an end time); cancel and try
again; a private window's download kept out; Clear. The dock's side was
checked in ewe's nested shell (`ewe-smoke`): its button and ring come from
ewe Web's record.

### An eep app

ewe Web is installed and updated by eep (RFC-010), as an AppImage
(`source = "appimage"` in eep's card format, eep 0.4+): eep runs it once with
`--appimage-extract` and starts it from the tree, so nothing needs FUSE.

`tools/package.sh` makes it: `mach package` (Firefox's app folder), ewe's
chrome, prefs and policies put in (`tools/spike/install.sh`, the same as for
a dev build: the loader now finds `ewe-chrome` beside the browser, no
absolute path), `ewe-web-core` beside the binary, everything stripped of
debug symbols, an AppDir around it (`packaging/AppRun`,
`packaging/ewe-web.desktop`, the icons), and AppImage's own type2 runtime
(release 20251108, its sha256 pinned) in front of a zstd squashfs. And the
card, `ewe Web.eep`: the release's address, `repo = "prj786/ewe-web"` (eep
asks GitHub's newest release for updates), the file's sha256 and size, the
icon. A release is a tag `v<VERSION>` with the AppImage, the card and
`SHA256SUMS` attached.

## To the web it is Firefox

The user agent was `Mozilla/5.0 (X11; Linux x86_64; rv:161.0) Gecko/20100101
ewe-browser-next/161.0.1`. No `Firefox/161.0` in it, so a site that looks for
Firefox found none: "unsupported" or "older browser" pages, and
addons.mozilla.org offering "Download Firefox" where "Add to Firefox" belongs.

Now it is Firefox's own, to the letter (checked against Arch's Firefox
161.0.1): `… Gecko/20100101 Firefox/161.0`. This is what Zen does, with
LibreWolf's `firefox-in-ua.patch`; ours is the same one-line change,
`patches/0001-firefox-in-ua.patch` (the setting, `MOZ_APP_UA_NAME`, can only
come from a project's `moz.configure`, not from a mozconfig).

Nothing else of Zen's "site compatibility" is a trick: it keeps Firefox's
defaults, ships Widevine (we do: `--enable-eme=widevine`), and moves to each
new Firefox within days (ours: `upstream.toml`, the rebase drill of RFC-013).

## Firefox's own pages are ewe's

Settings was white, Firefox-purple and in the system font under a dark, yellow
ewe window, and it offered what ewe Browser does not have.

`ewe/chrome/EwePages.sys.mjs` registers two user style sheets with Firefox's
style-sheet service (they reach every process):

- **a generated one**: ewe's tokens as they are right now (`--ewe-*`, read
  from a browser window) and Firefox's design tokens filled from them
  (`--color-accent-primary`, `--background-color-canvas`, `--text-color`,
  `--link-color`, the radii, the root font size, …). Firefox builds its
  buttons, cards, inputs and links from those, so they follow. Made again
  when ewe's theme changes: Settings changes live with the window.
- **`ewe/chrome/pages.css`**: ewe's type, the side list as the design
  system's nav (quiet hover, a solid selected row, no pill of accent), and
  what Settings hides.

Both are scoped to Firefox's own `about:` pages: `regexp("about:(?!blank|srcdoc|reader).*")`.
Never a web page, never `about:blank` or `about:srcdoc` (pages make those),
never reader view (its own colours). The page is the App shell's pane
(`surface-raised`), cards are `surface-overlay`.

**Light or dark**: `ui.systemUsesDarkTheme` follows ewe's variant, so to the
engine ewe's variant is the system's. Websites get the same light or dark as
the desktop; Settings → Appearance → Website appearance still overrides it.

**What Settings no longer offers** (each is somewhere else, or off in this build):

| Gone | Because |
|---|---|
| "Your browser is being managed by your organization" | ewe's `policies.json` only switches Mozilla's services off |
| Mozilla account, sync | the account is ewe's: see "The ewe account" below |
| "Make default" (and its fox) | ewe Settings → Default apps |
| Passwords and autofill | Safe (decision 40) |
| AI controls | nothing in it is on (`browser.preferences.aiControls`) |
| "ewe Browser recommends some security improvements" | it warned about ewe's own defaults (no Google Safe Browsing: rule 7) |
| Browser theme, density | ewe Settings themes the browser |
| Horizontal / vertical tabs | the sidebar is built on vertical tabs; the two prefs are locked |
| Recommendations, data collection, Mozilla's help and feedback | off in this build, or Mozilla's own |

Import and backup stay, under the ewe account's card, in the pane Firefox
calls "Account and sync".

The split view's tab picker (`about:opentabs`) loses its purple wash the same
way; its sticky strip is inside a shadow tree, so one sheet is adopted there.

Test: `python3 tests/pages.py <binary> <out> [dark|light]` — 11 checks: the
user agent, colours and type against ewe's, every hidden group pane by pane
(and that the kept ones are there), the ewe account's card, the locked prefs,
a theme change while it runs, and that a web page gets none of ewe's
variables.

## Peek — Alt-click a link

The link opens in a popup view over the page you are on (Zen's Glance, Arc's
Peek). Then:

- **Esc**, or a click beside it: closed, the page is as it was
- **Open as a tab**: it becomes a tab of its own, next to its page
- **Open side by side** (or Ctrl ⇧ S): the two in split view
- Alt-click inside it: the peek goes there
- the page menu has **Open Link in Peek** too

A peek is a real tab, so Safe, sign-ins, find and add-ons work in it. It
belongs to the tab it came from: no row of its own in the sidebar (its page's
row stands for both and looks selected), still there when you come back from
another tab, closed with its page. After a restart it is an ordinary tab.

How (`ewe/chrome/EwePeek.sys.mjs`, section 2g of `ewe.css`):

- Gecko never follows a left click that has a modifier; it only tells
  Firefox's click handler, which does nothing for a plain Alt (unless
  `browser.altClickSave`). `ClickHandlerParent.addContentClickListener` hands
  every such click to listeners, with the link, the referrer and the
  principals: that is the whole hook. No page script, no patch.
- The peek's panel is the selected one, inset as a card. Its page's panel is
  kept painted under it: Firefox hides every panel but the selected one
  (`-moz-subtree-hidden-only-visually`) and stops its browser, so the panel
  gets a class that shows it and the browser is kept active the way Firefox
  keeps one for print preview (`activateBrowserForPrintPreview`). A `::after`
  on the panels is the scrim; the page under it takes no pointer events, so a
  click there lands on the panels and closes the peek.
- Selecting a page that has a peek selects the peek. Esc is a `<key>` (so it
  fires only when the page did not take the key), first in the keyset and
  disabled unless a peek is in view.

## Split view

Firefox 161 has one, complete: the pair as one item in the sidebar, a
splitter to resize, each pane's footer with a menu (separate, swap, close
both), "Open Link in Split View" in the page menu, Alt-click on a **tab** to
pair it with the one in view, and a tab picker for the second pane. It was
already on; what is ewe's:

- **Ctrl ⇧ S** now opens that picker beside the page (choose an open tab, or
  type an address) instead of pairing with whatever tab came next. Pressed
  again: one page. On a peek: the peek beside its page.
- **⇧ ↵ in the command bar**: what is picked opens beside the page in view
  (Firefox's own ⇧ ↵ is a new window). The footer says so.
- The panes are ewe's raised cards (round 3), the picker ewe's pane.

Test: `python3 tests/peek.py <binary> <out> [dark|light]` — 17 checks with
real pointer and key presses: everything above for Peek, then the shortcut,
the picker's look and ⇧ ↵.

## The window: fullscreen, dragging, panels, the account

The owner's second look, the same day: fullscreen was broken ("sidebar come in
come out, website is ruining"), a dragged tab was not under the pointer,
split view could not be found, the History panel was "ruined", and "user
management, managed by ewe" was wanted (asked: the ewe account).

**Fullscreen** (F11, or the desktop's own). The page has the whole screen: no
gap, no corners, no line. The sidebar is out of sight and comes **over** the
page at the left edge of the screen, for Ctrl L, or with Ctrl B (then it
stays until Ctrl B, Esc or a press on the page). The page never changes size.
It is the one fullscreen layout, whatever the window was before; out of
fullscreen the window is docked or compact as it was. A page's own fullscreen
(a video) shows the page only.

What was wrong: Firefox's fullscreen hiding takes the sidebar out of the
layout and puts it back whenever the pointer touches an edge, so the page was
laid out again each time; and a compact window in fullscreen pushed the page
256 px off the left of the screen. Firefox's hiding is now off and locked
(`browser.fullscreen.autohide`), and fullscreen reuses compact's own reveal
(`wireCompact` in `EweSidebar.sys.mjs`, section 2i′ of `ewe.css`).

**Dragging a tab.** Firefox lifts a dragged tab out of the list
(`position: absolute`) and places it by its distance from the top of the tab
strip. With ewe's rows above the strip (the buttons, the address: 84 px) and
nothing positioned in between, that distance was taken from the top of the
window, so every dragged tab jumped 84 px up, away from the pointer. The
strip is now what the tab is placed against (`#tabbrowser-tabs { position:
relative }`). Firefox's small picture of the page is not shown while the tab
itself follows the pointer inside the strip.

**The panels beside the sidebar** (History, Bookmarks) are a pane like the
page: raised, rounded, the same gaps; what is in them takes ewe's tokens
(they are documents of their own: `chrome://browser/content/sidebar/…`, now
in the scope of EwePages). History has no "Import to ewe Browser" promo and
no fox in its empty state. In compact and in fullscreen the panel, not the
page, is what sits next to the sidebar.

**The split button.** In the sidebar's top row, before Back. Lit while the
page in view is half of a pair; pressed again it goes back to one page.

**The ewe account.** Who is signed in to ewe is shown by a button at the
bottom of the sidebar (the first letter of the name; a person's outline when
nobody is) and by a card at the top of Settings → Account and sync. Both lead
to ewe Sync (`ewe-sync --pane overview`), where the account is managed:
nothing in the browser signs in or syncs (rule 6). The sidecar reads ewe
Sync's own file (`~/.config/ewe/cloud.json`: the same file and fields as the
Electron browser's `ewe-account.ts`) and watches it, so signing in or out in
ewe Sync shows in the browser at once. `account.get`, `account.manage` and
the `account` event are the sidecar's (`rust/crates/core/src/account.rs`).

Test: `python3 tests/window.py <binary> <out> [dark|light]` — 14 checks, with
a made-up account and a stand-in ewe Sync: fullscreen from a docked and from
a compact window, the sidebar over the page, a page's own fullscreen, the
command bar in fullscreen, Firefox's own drag placing (a list tab and a
pinned site), the History pane, the split button, the account button, its
menu, the Settings card, and a sign-out while it runs. Every test now runs
with nobody signed in unless it says who (`EWE_ACCOUNT_FILE`), so none shows
a real name.

Not tried by hand: a real drag with the mouse, and fullscreen under Hyprland.
Both were checked through Firefox's own code paths, headless.

## Speed

What was measured, and what was done about it.

**The engine.** The dev build has no profile-guided optimisation and no
link-time optimisation: 24.6 on Speedometer against stock Firefox's 32.3
(`docs/PHASE0.md`). That gap is the build, and closing it is exactly what Zen
(and Arch) do: build with instrumentation, run Mozilla's training pages,
build again with the profile and LTO. `tools/release.sh` is that recipe
(`mozconfig/release`; `--check` configures it and passes). It is two full
builds, about two hours and up to 22 GB of RAM: **not run yet**.

**Page loads.** `tests/bench/pageload.py` loads real pages headless in two or
more builds, taking turns page by page (cold, then warm), and reads each
page's own timeline.

On the owner's machine, 2026-12-03. *stock* is Arch's Firefox 161.0.1 (a PGO
+ LTO build), *bare* our dev build with nothing of ewe in it, *ewe* the dev
build with ewe's chrome and prefs as of this change.

| Repeat visits: 6 pages, median of 4, the order rotating | stock | bare | ewe |
|---|---|---|---|
| load event, against stock | 100 % | 117 % | 124 % |

A repeat visit costs about a sixth more for the build (no PGO, no LTO) and a
few points more for ewe's own chrome, which is within the noise of that
network. The release build is where the time is.

First visits could not be compared that day: loads of 20 to 40 seconds came
and went **in every browser, stock Firefox included** (in one pass of 15
pages: stock 2, ewe 4; an hour earlier, stock on every run). Each time one
TLS handshake of the page never finishes and Firefox waits out its 30-second
handshake timeout before it tries again. That machine's IPv4 went through a
VPN (`ppp0`, MTU 1400) that loses packets in bursts. It follows the network,
not the browser: undoing ewe's prefs group by group changed nothing that held
up on a second run.

Two things the measuring itself taught (both now in `pageload.py`): configs
must take turns **page by page** (whoever goes second finds the system's DNS
cache and the site's CDN warm: a fixed order made the first one look 47 %
slower), and a pref "result" is not one until it repeats.

**What changed in the browser:**

- **DNS prefetch is back on.** It was off for everybody so that a remote
  workspace could not leak names; `EweRemote.init()` turns it off the moment
  there is a remote workspace, which is when it matters.
- **Safe's page script starts on the first press, key or focus in a frame**,
  not in every frame of every page. It only ever listened for those. A
  40-frame local page measured the same (256 → 251 ms, within noise), so this
  is for the memory of a script per frame, not for time. Safe's tests pass.
- **Pinned sites load when first opened** (`restore_pinned_tabs_on_demand`,
  as Zen): start-up is the tabs you were on.
- **`tools/try.sh` purges Firefox's script cache only when ewe's chrome, its
  prefs or the engine changed**, not on every launch (that made every start
  compile Firefox's own chrome again).

**Not changed, on purpose:** the four shared web processes (the owner's
memory decision of the same day: raising it buys speed with many busy tabs
and costs memory); no "speed-up" pref lists (Zen dropped nearly all of
Betterfox's; what it keeps is smooth scrolling); no content blocker shipped
(with the user agent fixed, uBlock Origin installs from addons.mozilla.org).

## Next

- Run `tools/release.sh` and benchmark the result (`tests/bench/run.py`).
- The address's glyph opens Firefox's site panel (permissions, tracking
  protection for this site): there is no way to it without the toolbar.
- Peek: keep its place across a restart; over a split pair, show both panes
  under it.
- Settings: a row that opens Safe where Passwords was; ewe Sync where the
  account was, once sync is built for this browser.
