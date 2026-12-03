# Patch queue

`tools/prepare.sh` applies `*.patch` here in name order onto the checked
Firefox tarball. One concern per patch; a pref or a build setting is tried
first (RFC-013 §6.4).

| Patch | What | Why it cannot be a pref or a build setting |
|---|---|---|
| `0001-firefox-in-ua.patch` | The user agent ends in `Firefox/161.0`, as Firefox's own does, not in `ewe-browser-next/161.0.1`. | Sites that look for "Firefox" took the browser for an unknown, older one, and addons.mozilla.org offered "Download Firefox". The setting (`MOZ_APP_UA_NAME`) is taken from a project's `moz.configure` only; a mozconfig cannot give it. The same one-line change as LibreWolf's `firefox-in-ua.patch`, which Zen carries too. |

To add one to a tree that is already built: write it against
`~/.cache/ewe-browser-next/src/firefox-<version>`, `patch -Np1 -i` it there,
and run `tools/build.sh dev` (only what the patch touches is built again;
0001 took four minutes). A fresh `tools/prepare.sh` gives the same tree.
