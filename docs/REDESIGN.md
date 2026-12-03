# The redesign — "Sidebar Browser"

The owner's design (2026-12-03, a design spec and a wireframe, both
claude.ai artifacts), then the same day: "closer to Arc in its prime" — a
colourful, light, calm sidebar browser. This file says how it is built here,
what is done, and what is next. Branch `feat/redesign`.

## The rule

**Every colour and size comes from ewe** — ewe Settings and the global theme,
through the theme tokens the sidebar process watches. The design's own values
only told us which role each surface plays; the build uses the tokens for
those roles, so a theme or accent change in ewe Settings reaches the browser
live.

The only literals in `ewe/chrome` are the sidebar width (264 px, a local
token), the gradient mix amounts, and the motions longer than ewe's slowest
token (`MOTION` in `EweSidebar.sys.mjs`, the 450 ms frame fade, the compact
slide). Reduced motion makes all of it instant.

## The look (owner, 2026-12-03, second round)

- **A coloured frame per workspace.** The window frame is a soft diagonal
  gradient of the workspace's colour over `--surface-base` (34 → 14 % in
  light, 30 → 12 % in dark). Workspace colours are theme tokens: accent,
  info, success, danger, warning, mixes of them, text-muted. A switch fades
  the frame from one colour to the next (`@property --ewe-ws-color`).
- **Light pills on the frame.** The address, the pinned tiles and the
  selected tab are `--surface-raised` (light: half see-through, selected
  solid with `--shadow-sm`; dark: `--glass-hover` / `--glass-pressed`).
- **The page is a raised card**: `--surface-raised`, `--rounded`, a 1 px
  `--glass-border` ring, `--shadow-float`, 8 px from every edge.
- **Workspaces are dots at the bottom** of the sidebar, each in its colour,
  with the library menu (bookmarks, history, downloads, settings) on the left
  and + on the right. The workspace's name heads its tabs.
- **No shortcut list in the sidebar.** The keys show as hints under the
  command bar's results and in the buttons' tooltips.

## What each part is built from

| Design | Built from |
|---|---|
| Frame | `:root` / `#browser` background: the workspace gradient |
| Top row | ewe's own (`#ewe-top`): sidebar toggle; Back, Forward, Reload |
| Address | ewe's own field (`#ewe-url`): the site's name; the full address while editing |
| Pinned site grid (shared) | Firefox's pinned tabs, 4 across, `--control-2xl` tall |
| Name, Clear line, New Tab row | ewe's own (`#ewe-rows`); Clear shows on hover, with a 5 s Undo |
| Tab rows | Firefox's vertical tabs, restyled (36 px pills) |
| Bottom row | ewe's own (`#ewe-bottom`): library, workspace dots, + |
| Command bar (Ctrl T) | Firefox's URL bar centred over `--scrim`, no chip or ring, key hints below |
| Split view (Ctrl ⇧ S) | Firefox's own split view; panes are cards, the pair one pill in the sidebar |
| Compact (Ctrl B) | the card slides over the sidebar; the left edge brings it back; `ewe.sidebar.compactReveal` = `slide` (default) or `resize` |

## Keys (ewe's win over Firefox's — owner, 2026-12-03)

Alt 1–9 workspace · Ctrl T command bar · Ctrl L (and Alt D) address ·
Ctrl ⇧ S split view · Ctrl B compact. Firefox's own bindings for these are
turned off; its bookmarks and history are in the library menu.

## Test

    tools/spike/install.sh ~/.cache/ewe-browser-next/obj-dev/dist/bin
    python3 tests/redesign.py <binary> <out dir> dark|light

13 checks with real key presses, headless, its own theme file; screenshots of
every state; it also measures the gaps (8 px each side, labels aligned).
Safe's tests (`safe_fill.py`, `safe_save.py`) still pass on the new chrome.
To use it on the desktop: `tools/try.sh`.

## Next

- Command bar: the "Open tabs / Actions / Search" groups; Shift ↵ opens in
  split.
- Per-workspace pinned rows and folders (Firefox tab groups, restyled).
- A new-tab page in the same look (today: a blank page).
- Sidebar width by drag (220–340); workspace rename / colour / delete.
