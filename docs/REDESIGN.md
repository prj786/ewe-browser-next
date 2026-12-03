# The redesign — "Sidebar Browser"

The owner's design (2026-12-03, a design spec and a wireframe, both
claude.ai artifacts). This file says how it is built here, what is done, and
what is next. Branch `feat/redesign`.

## The rule

**Every colour and size comes from ewe** — ewe Settings and the global theme,
through the theme tokens the sidebar process watches. The design's own hex
values only told us which role each surface plays (floor, card, raised row);
the build uses the tokens for those roles, so a theme or accent change in ewe
Settings reaches the browser live. Greys only, no accent — except ewe's
keyboard focus ring.

The only literals in `ewe/chrome` are the sidebar width (264 px, a local
token) and the three motions longer than ewe's slowest token (`MOTION` in
`EweSidebar.sys.mjs`). Reduced motion makes all of it instant.

## What each part is built from

| Design | Built from |
|---|---|
| Floor (sidebar + window) | `--surface-base` with a faint wash of the workspace colour (owner: tint, so workspaces read apart in dark) |
| Website card | Firefox's tab box: `--surface-raised`, `--rounded`, a 1px `--glass-border` ring, `--shadow-float`, 8 px gap |
| Top row: toggle, workspace switch, ⋯ | ewe's own (`#ewe-top`); the switch highlight slides with a spring |
| Address bar | ewe's own field (`#ewe-url`) with Back / Forward / Reload inside |
| Pinned site grid (shared) | Firefox's pinned tabs, 4 across, `--control-2xl` tall |
| Clear divider, New Tab row | ewe's own (`#ewe-rows`), between the grid and today's tabs; Clear has a 5 s Undo |
| Tab rows | Firefox's vertical tabs, restyled (`--control-lg` tall, raised when selected) |
| Shortcut list | ewe's own (`#ewe-shortcuts`), at the bottom |
| Command bar (Ctrl T) | Firefox's URL bar, centred over `--scrim` (`--panel-lg` wide) |
| Split view (Ctrl ⇧ S) | Firefox's own split view; panes are cards with neutral rings |
| Compact (Ctrl B) | the card slides over the sidebar; the left edge brings it back; `ewe.sidebar.compactReveal` = `slide` (default) or `resize` |
| ⋯ menu | Bookmarks, History, Downloads, Settings (the old bottom bar's tools) |

Workspace colours are tokens too: accent, info, success, danger, warning,
mixes of them, and text-muted. A saved workspace keeps its colour name.

## Keys (ewe's win over Firefox's — owner, 2026-12-03)

Alt 1–9 workspace · Ctrl T command bar · Ctrl L (and Alt D) address ·
Ctrl ⇧ S split view · Ctrl B compact. Firefox's own bindings for these are
turned off; its screenshot and bookmarks stay in the ⋯ menu / command bar.

## Test

    tools/spike/install.sh ~/.cache/ewe-browser-next/obj-dev/dist/bin
    python3 tests/redesign.py <binary> <out dir> dark|light

Real key presses, headless, its own theme file; screenshots of every state.
Safe's tests (`safe_fill.py`, `safe_save.py`) still pass on the new chrome.
To use it on the desktop: `tools/try.sh`.

## Next

- Command bar: the "Open tabs / Actions / Search" groups, the footer hints,
  Shift ↵ opens in split.
- Per-workspace pinned rows and folders (Firefox tab groups, restyled).
- Sidebar width by drag (220–340), workspace rename / colour / delete.
