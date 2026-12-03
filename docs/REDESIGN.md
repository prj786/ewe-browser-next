# The redesign — "Sidebar Browser"

The owner's design (2026-12-03, a design spec and a wireframe, both
claude.ai artifacts) gave the layout: every tab in a left sidebar, the page a
raised card beside it. Its look took three rounds the same day:

1. the spec's colourless wireframe — "so ugly";
2. a coloured frame per workspace ("closer to Arc in its prime") — "still
   kinda weird and not natural";
3. **the ewe way** — "we are following ewe design and theming … a little
   bold text and barely noticeable shadows … natural, minimalistic". This is
   what is built.

The owner then asked for four adjustments (same day): the close button's
hover clear of the tab's edge, Ctrl T over the page in view and like ewe's
launcher (Super+D), animations as fast as ewe Settings', and the sidebar
fully out of sight in compact. They are in what follows.

This file says how it is built, what is done, and what is next. Branch
`feat/redesign`.

## The rules

**Every colour and size comes from ewe** — ewe Settings and the global theme,
through the theme tokens the sidebar process watches. A theme or accent
change in ewe Settings reaches the browser live.

**Every part is a design-system component** (`ewe/design/system/components`),
not a new invention: the window is the App shell, the buttons are ghost Icon
buttons, the command bar is the Launcher, the toast is the Toast, menus are
the Menu, the keys are Kbd, the find field is the Text field.

**It moves the way ewe Settings does**: `--dur-base` with `--ease-out` for
anything that comes or goes (a fade and a 4 px slide), `--dur-fast` for a
change of colour. Durations are read from the live tokens, in the CSS and in
`motion()` in `EweSidebar.sys.mjs`, so the animation speed set in ewe
Settings applies and reduced motion makes it all instant.

The only literals in `ewe/chrome` are the sidebar width (264 px, a local
token), the grid's four columns, the launcher's place (20 % down, as in
`Launcher.qml`), three amounts (the glow's 8 %, the Scrollbar thumb's 60 %,
the 45 % of the workspace marks you are not in) and the toast's 5 seconds.

## The look

- **The frame is `surface-base`**, flat, like every ewe app. The workspace's
  colour is ewe's own slight glow on it (the `gradient-glow` recipe: 8 % of
  the colour fading to nothing, from the top-left corner), the dot by the
  workspace's name, and its mark in the bottom row. Workspace colours are
  theme tokens: accent, info, success, danger, warning, mixes of them,
  text-muted. A switch fades from one to the next (`@property --ewe-ws-color`,
  `--dur-slow`).
- **Two materials on the frame, nothing else.**
  - *Quiet*: a see-through fill (`glass-hover`, stronger `glass-pressed`) —
    the address, the site tiles, every hover.
  - *Raised*: `surface-selected`, a 1 px `glass-border` hairline and
    `shadow-sm` — the selected tab and the selected site tile.
- **The page is the App shell's pane**: `surface-raised`, `rounded`, the
  hairline, `shadow-float`, 8 px (`window-gap`) from every edge and from the
  sidebar. Things that float (command bar, toast, menus, Safe's panels,
  Firefox's prompts) are `surface-overlay` or `surface-raised` with a
  `border-subtle` edge and `shadow-float`.
- **A little weight carries the hierarchy**: the workspace's name is
  semibold; the selected tab, the site's name in the address and the titles
  of the command bar's rows are medium; the rest is regular. Tabs that are
  not selected are `text-secondary`, helpers are `text-muted`.
- **One icon column, one text column.** The sidebar toggle, the address's
  glyph, the workspace dot, the + of New tab and every favicon stand on one
  vertical line; the address, the workspace's name, "New tab" and every tab
  title start on another. The test measures both.
- **Workspaces are marks at the bottom** of the sidebar, each in its colour;
  the one you are in is the wider mark (like the bar's workspace underline).
  The library menu (bookmarks, history, downloads, settings) is on the left
  and + on the right.
- **No shortcut list in the sidebar.** The keys are in the buttons' tooltips;
  the command bar's footer says what the keyboard does there (Move, Open,
  Close), as the launcher's does.

## What each part is built from

| Part | Built from |
|---|---|
| Frame | `body` background: `surface-base` under the workspace glow |
| Top row | ewe's own (`#ewe-top`): sidebar toggle; Split view, Back, Forward, Reload (ghost Icon buttons, md) |
| Address | ewe's own field (`#ewe-address`): a glyph (lock on a secure site, globe on any other page, search glass on a blank one) and the site's name; while typing, the full address in a sunken box whose edge is `focus-ring` |
| Site grid (shared) | Firefox's pinned tabs, 4 across, `control-xl` tall |
| Workspace head, New tab | ewe's own (`#ewe-rows`): dot, name, "Clear" (shows with the pointer over the tabs; a 5 s Undo toast with its timer line) |
| Tab rows | Firefox's vertical tabs, restyled: `control-lg` pills, 4 px apart; the close button 4 px inside the pill on every side |
| Bottom row | ewe's own (`#ewe-bottom`): the ewe account (an Avatar with the first letter), library, workspace marks, + |
| Command bar (Ctrl T, the New tab row) | Firefox's URL bar as ewe's launcher (Super+D, `ewe/dotfiles/quickshell/Launcher.qml`), over the page in view: a `surface-raised` panel `panel-lg` wide, a fifth of the way down, no scrim; a 56 px search row with the glass and Esc; a line; 48 px rows with a 32 px icon tile, a name and a caption, Enter on the picked row; a footer on `surface-base` (Move, Open, Close), also under the bare field. No tab is made until something is picked: `browser.urlbar.openintab` opens it in a new one (a blank tab is reused). Esc clears what was typed, then closes; Ctrl T again closes too. Before typing it lists top sites |
| Split view (Ctrl ⇧ S) | Firefox's own split view; the page becomes two panes, each raised like the page, the selected one with a `border-strong` edge; the pair is one quiet pill in the sidebar. The key opens Firefox's tab picker as the second pane; pressed again it goes back to one page (`docs/FEATURES.md`) |
| Peek (Alt-click a link) | a real tab drawn as a raised card over its page, the page dimmed by `scrim` under it; three Icon buttons (lg) beside its top corner; no row of its own in the sidebar (`docs/FEATURES.md`) |
| Firefox's own pages (Settings, Add-ons, …) | Firefox's pages, their design tokens filled from ewe's by a generated user style sheet; the side list is the design system's nav (`docs/FEATURES.md`) |
| Compact (Ctrl B) | the page slides over the sidebar and keeps its 8 px on the left; the sidebar under it is hidden (`visibility`, after its fade), so nothing shows through the gap; the left edge brings it back, and so does Ctrl L, for as long as the address is being typed; `ewe.sidebar.compactReveal` = `slide` (default) or `resize` |
| Menus, tab preview, find bar | Firefox's own, filled from ewe through its tokens (161's names: `--toolbar-background-color`, `--panel-*`, `--popup-*`, `--button-border-radius`, …) |
| Firefox's prompts (location, camera, add-on installs) | Firefox's own panel; with no toolbar to hang from, it drops from the address's glyph (`PopupNotifications._getVisibleAnchorElement`) |
| Safe's list and save prompt | ewe's own content in Firefox's panel surface; the design system's Buttons, the main one on the right |

## Keys (ewe's win over Firefox's — owner, 2026-12-03)

Alt 1–9 workspace · Ctrl T command bar (⇧ ↵ in it: open beside the page) ·
Ctrl L (and Alt D) address · Ctrl ⇧ S split view · Ctrl B compact ·
Alt-click a link: Peek (Esc closes it). Firefox's own bindings for these are
turned off; its bookmarks and history are in the library menu.

## Test

    tools/spike/install.sh ~/.cache/ewe-browser-next/obj-dev/dist/bin
    python3 tests/redesign.py <binary> <out dir> dark|light

18 checks with real key presses, headless, its own theme file; screenshots of
every state. It measures the gaps (8 px on both sides of the sidebar), the
icon and text columns, the close button's inset, the glow, the raised
selected tab, the address's glyph, where Firefox's prompts anchor, the
launcher's size and place, that Ctrl T makes no tab and Enter makes one, Esc's
two steps, and that compact hides the sidebar. Safe's tests (`safe_fill.py`,
`safe_save.py`) still pass on the new chrome. To use it on the desktop:
`tools/try.sh`.

Popups (menus, tooltips, Safe's panels, prompts) are their own windows and
are not in a headless screenshot. To look at them without touching the
desktop, run the browser in a headless `cage` and shoot with `grim`:
`WLR_BACKENDS=headless WLR_RENDERER=pixman XDG_RUNTIME_DIR=<a private dir>
cage -- <binary> --marionette …`.

## Gotchas found in the third round

- Firefox 161 renamed its tokens (`--toolbox-bgcolor` → `--toolbox-background-color`,
  `--toolbar-bgcolor` → `--toolbar-background-color`, `--panel-background` →
  `--panel-background-color`, …). The old names are dead: the body and the
  find bar kept Firefox's own colours until the map used the new ones.
- The tab strip is a flex column with its own 8 px gap, and `sidebar-main`'s
  wrapper takes its width from pinned-tab maths (7 px on one side, 8 on the
  other): both are overridden.
- The URL bar's panel sizes come from root-level variables
  (`--urlbar-background-overhang-open`, `--urlbarview-row-gutter`): set on
  `#urlbar` they change the rows but not the panel, so they are set on the
  root.
- A long workspace name widened the whole strip (the site grid lost a
  column): `#ewe-rows` has `contain: inline-size`.
- Tab text on hover has its own token (`--tab-text-color-hover`): without it
  a hovered tab's title was white on a light theme.
- Tooltips of chrome controls are native anonymous content: an author sheet
  cannot style them, they follow the GTK theme (which ewe sets).
- Marionette marks the window `remotecontrol` (a red striped field in the
  command bar): the test removes the attribute before its shots.
- Firefox's Esc in the URL bar puts the page's address back and keeps the
  field focused; `wireCommandBar` takes Escape in the capture phase on
  `#urlbar` instead. `gURLBar.search("")` is what opens the bar empty (it
  also runs the empty query, which lists top sites).
- A result row's name and caption are the title, the action and the URL of
  Firefox's row: the no-wrap box is `display: contents`, the title takes a
  full line of a wrapping flex row, and the action is shown on every row
  (Firefox shows it on the picked one only, and slides it in).
- "Manage passwords" is a quick action (`logins`), removed in
  `EweBrowser.init` after `QuickActionsLoaderDefault.ensureLoaded()`.

## Next

- Command bar: the "Open tabs / Actions / Search" groups.
- Per-workspace pinned rows and folders (Firefox tab groups, restyled).
- A new-tab page in the same look (today: a blank page).
- Sidebar width by drag (220–340); workspace rename / colour / delete.
- Tooltips as the design system's Tooltip (needs an agent sheet).
