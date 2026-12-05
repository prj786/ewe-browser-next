# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.
"""A tab group's label in the sidebar (ewe.css, the tab rows), headless, with
a throwaway profile and local pages.

    python3 tests/groups.py <browser binary> <out dir> [dark|light]

The pointer is a lock on :hover (headless has no pointer), as Firefox's own
tests do. Checks, with a screenshot of each state:
  - group_hover_hugs_label: a closed group's label under the pointer lights
    up as the small box it is, not across the row (Firefox's hover box
    stretched to the sidebar's width, where a press does nothing)
  - preview_hugs_label: the same box while the group's preview (the list of
    its tabs Firefox shows beside a closed group) is open
  - expanded_label_small: an open group's label stays a small box at the
    row's start, under the pointer too
  - label_takes_the_press: the label is still what is under the pointer at
    its middle (a press there opens and closes the group)
Prints one JSON object; "verdict" holds the pass/fail per check.
"""

import http.server
import json
import os
import shutil
import sys
import tempfile
import threading
import time

sys.path.insert(0, os.path.dirname(__file__))
from marionette import Browser  # noqa: E402

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SPIKE = os.path.expanduser("~/.cache/ewe-browser-next/spike")
CORE = os.path.join(REPO, "rust/target/release/ewe-web-core")

PAGE = "<title>Page {n}</title><body style='font:16px sans-serif;padding:40px'><h1>Page {n}</h1></body>"

GEOM = """
const g = gBrowser.tabGroups[0];
const rect = el => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; };
const hl = g.querySelector('.tab-group-label-hover-highlight'), cont = g.querySelector('.tab-group-label-container'), lab = g.labelElement;
const lr = lab.getBoundingClientRect();
const hit = document.elementFromPoint(lr.x + lr.width / 2, lr.y + lr.height / 2);
return { collapsed: g.collapsed, preview: g.hasAttribute('previewpanelactive'),
         label: rect(lab), highlight: rect(hl), container: rect(cont),
         lit: getComputedStyle(hl).backgroundColor, labelBg: getComputedStyle(lab).backgroundColor,
         hit: hit === lab || lab.contains(hit) };
"""


def main():
    binary, out = sys.argv[1], sys.argv[2]
    variant = sys.argv[3] if len(sys.argv) > 3 else "dark"
    os.makedirs(out, exist_ok=True)
    tmp = tempfile.mkdtemp(prefix="ewe-groups-")
    tokens = os.path.join(tmp, "theme-tokens.json")
    shutil.copy(os.path.join(SPIKE, f"tokens-{variant}.json"), tokens)
    site = os.path.join(tmp, "site")
    os.makedirs(site)
    for n in "abcd":
        with open(os.path.join(site, n + ".html"), "w") as f:
            f.write(PAGE.format(n=n.upper()))

    class Quiet(http.server.SimpleHTTPRequestHandler):
        def __init__(self, *a, **k):
            super().__init__(*a, directory=site, **k)

        def log_message(self, *a):
            pass

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Quiet)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_address[1]}/"
    res, ok = {}, {}
    try:
        with Browser(binary, headless=True, prefs={"ewe.core.path": CORE}, env={"EWE_THEME_TOKENS": tokens}) as b:

            def js(script, *args):
                return b.chrome(script, *args)

            def shot(name):
                js("document.documentElement.removeAttribute('remotecontrol');")
                time.sleep(0.4)
                b.screenshot(os.path.join(out, f"{name}-{variant}.png"))

            b.context("chrome")
            time.sleep(2)
            js("""const sp = Services.scriptSecurityManager.getSystemPrincipal();
                  gBrowser.selectedBrowser.fixupAndLoadURIString(arguments[0] + 'a.html', { triggeringPrincipal: sp });
                  for (const n of ['b', 'c', 'd'])
                    gBrowser.addTab(arguments[0] + n + '.html', { triggeringPrincipal: sp });""", base)
            time.sleep(2.5)
            js("""const tabOf = n => gBrowser.tabs.find(t => t.linkedBrowser.currentURI.spec.endsWith(n + '.html'));
                  const g = gBrowser.addTabGroup([tabOf('b'), tabOf('c')], { insertBefore: tabOf('b'), color: 'blue', label: 'Work' });
                  gBrowser.selectedTab = tabOf('a');
                  g.collapsed = true;""")
            time.sleep(1.0)

            # 1. a closed group's label under the pointer
            res["collapsed_hover"] = c = js("InspectorUtils.addPseudoClassLock("
                                            "gBrowser.tabGroups[0].querySelector('.tab-group-label-hover-highlight'), ':hover');" + GEOM)
            shot("group-hover")
            js("InspectorUtils.clearPseudoClassLocks(gBrowser.tabGroups[0].querySelector('.tab-group-label-hover-highlight'));")
            ok["group_hover_hugs_label"] = c["collapsed"] and c["lit"] not in ("rgba(0, 0, 0, 0)", "transparent") \
                and c["highlight"]["w"] <= c["label"]["w"] + 8 and c["highlight"]["w"] < c["container"]["w"] / 2
            ok["label_takes_the_press"] = c["hit"]

            # 2. its preview open (Firefox's list of the group's tabs, beside it)
            # as the pointer resting on the label does it (the panel is made on first use)
            js("window.focus(); gBrowser.tabContainer.showTabGroupPreview(gBrowser.tabGroups[0]);")
            for _ in range(20):
                if js("return gBrowser.tabGroups[0].hasAttribute('previewpanelactive')"):
                    break
                time.sleep(0.2)
            time.sleep(0.5)
            res["preview"] = p = js(GEOM)
            shot("group-preview")
            js("gBrowser.tabContainer.previewPanel?.deactivate(null, { force: true });")
            ok["preview_hugs_label"] = p["preview"] and p["highlight"]["w"] <= p["label"]["w"] + 8 \
                and p["highlight"]["w"] < p["container"]["w"] / 2

            # 3. the group open: its label a small box at the row's start, pointer on it too
            js("gBrowser.tabGroups[0].collapsed = false;")
            time.sleep(1.0)
            res["expanded"] = e = js("InspectorUtils.addPseudoClassLock(gBrowser.tabGroups[0].labelElement, ':hover');" + GEOM)
            shot("group-expanded-hover")
            js("InspectorUtils.clearPseudoClassLocks(gBrowser.tabGroups[0].labelElement);")
            ok["expanded_label_small"] = not e["collapsed"] and e["label"]["w"] < e["container"]["w"] / 2 \
                and e["label"]["x"] - e["container"]["x"] <= 8 and e["highlight"]["w"] <= e["label"]["w"] + 8 and e["hit"]
    except Exception as e:  # keep what was seen so far
        res["error"] = str(e)[:600]
    finally:
        server.shutdown()
        shutil.rmtree(tmp, ignore_errors=True)
    res["verdict"] = ok
    res["pass"] = len(ok) == 4 and all(ok.values())
    print(json.dumps(res, indent=1))
    sys.exit(0 if res["pass"] else 1)


if __name__ == "__main__":
    main()
