# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.
"""Split view by dragging a tab onto the page (EweSplit.sys.mjs), headless,
with a throwaway profile and local pages.

    python3 tests/split_drag.py <browser binary> <out dir> [dark|light]

A headless browser has no drag session of the system's, so the drag is the
same DOM events a real one sends (dragstart on the tab, dragover and drop on
the page, dragend on the tab), with a DataTransfer that carries the tab the
way Firefox's tab strip fills it — and Firefox's own tab strip handles them
too. Checks, with a screenshot of the drop zone on each side:
  - no split button any more; the drop zone is there, hidden, taking nothing
  - dragging a tab (Firefox selects it on the press): over the page, the
    page that was in view is in view again; the page takes the drag; over the right half the right
    half lights up as a raised pane labelled "Open here", over the left the
    left one
  - dropped on the right: the page in view and the tab side by side, in that
    order, the dropped one selected; no new window (Firefox's detach); the
    zone gone again
  - dropped on the left of a pair: it takes the left pane's place, the tab
    that was there is still open (back in the list)
  - no side offered for the tab in view, for the other half of the pair in
    view, or over a pinned site: the page only holds the drag (so a drop
    there puts the tab back, never tears it off into a window)
  - a pinned site dropped beside a page opens as a tab of its own; the pin stays
  - a drag that ends anywhere else leaves nothing behind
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

PAGE = "<title>Page {n}</title><body style='font:16px sans-serif;padding:40px;background:{bg}'><h1>Page {n}</h1></body>"
PAGES = {"a.html": ("A", "#fff"), "b.html": ("B", "#dfe"), "c.html": ("C", "#fed"), "d.html": ("D", "#eef")}

# the drag, as DOM events (chrome scope): Firefox's tab strip handles them as
# it handles a real one, ewe's drop zone takes them on the page
DRAG = """
const TAB = 'application/x-moz-tabbrowser-tab';
const zone = document.getElementById('ewe-split-drop');
const tabOf = n => gBrowser.tabs.find(t => t.linkedBrowser.currentURI.spec.endsWith(n + '.html'));
const fire = (target, type, dt, x, y) => {
  const e = new DragEvent(type, { bubbles: true, cancelable: true, view: window, dataTransfer: dt, clientX: x, clientY: y });
  target.dispatchEvent(e);
  return e.defaultPrevented;
};
// as a real drag: the press (Firefox selects the tab on it), then dragstart
const start = tab => {
  const r = tab.getBoundingClientRect();
  tab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window, button: 0, detail: 1, clientX: r.x + 10, clientY: r.y + 10 }));
  window.__eweOnPress = gBrowser.selectedTab === tab;
  const dt = new DataTransfer();
  dt.mozSetDataAt(TAB, tab, 0);
  fire(tab, 'dragstart', dt, r.x + 10, r.y + 10);
  return dt;
};
// a drag that ends without a drop on the page: as if let go over the tab
// strip (a synthetic dragend at 0,0 with no drop effect would be torn off
// into a window by Firefox, which a real cancelled drag is not)
const cancel = (tab, dt) => {
  dt.dropEffect = 'move';
  const r = tab.getBoundingClientRect();
  fire(tab, 'dragend', dt, r.x + 5, r.y + 5);
};
const over = (dt, side) => {
  const r = zone.getBoundingClientRect();
  const x = side === 'left' ? r.x + r.width * 0.25 : r.x + r.width * 0.75;
  return fire(zone, 'dragover', dt, x, r.y + r.height / 2);
};
"""

STATE = """
const g = gBrowser, sel = g.selectedTab, zone = document.getElementById('ewe-split-drop');
const name = t => t.linkedBrowser.currentURI.spec.split('/').pop().replace('.html', '');
return {
  selected: name(sel),
  pair: sel.splitview ? sel.splitview.tabs.map(name) : null,
  tabs: g.tabs.map(t => name(t) + (t.pinned ? '*' : '')),
  windows: [...Services.wm.getEnumerator('navigator:browser')].length,
  drag: document.documentElement.hasAttribute('ewe-tab-drag'),
  side: zone?.getAttribute('side') ?? null,
  zoneShown: zone ? getComputedStyle(zone).display : null,
};
"""


def main():
    binary, out = sys.argv[1], sys.argv[2]
    variant = sys.argv[3] if len(sys.argv) > 3 else "dark"
    os.makedirs(out, exist_ok=True)
    tmp = tempfile.mkdtemp(prefix="ewe-split-")
    tokens = os.path.join(tmp, "theme-tokens.json")
    shutil.copy(os.path.join(SPIKE, f"tokens-{variant}.json"), tokens)
    site = os.path.join(tmp, "site")
    os.makedirs(site)
    for name, (n, bg) in PAGES.items():
        with open(os.path.join(site, name), "w") as f:
            f.write(PAGE.format(n=n, bg=bg))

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

            def state():
                return js(STATE)

            def shot(name):
                js("document.documentElement.removeAttribute('remotecontrol');")
                b.screenshot(os.path.join(out, f"{name}-{variant}.png"))

            b.context("chrome")
            time.sleep(2)
            js("""const sp = Services.scriptSecurityManager.getSystemPrincipal();
                  gBrowser.selectedBrowser.fixupAndLoadURIString(arguments[0] + 'a.html', { triggeringPrincipal: sp });
                  for (const n of ['b', 'c', 'd'])
                    gBrowser.addTab(arguments[0] + n + '.html', { triggeringPrincipal: sp });""", base)
            time.sleep(3)

            # 1. no button; the zone is there and takes nothing
            idle = res["idle"] = js("const z = document.getElementById('ewe-split-drop');"
                                    "return { button: !!document.querySelector('#ewe-top .ewe-split'), zone: !!z,"
                                    " shown: z && getComputedStyle(z).display, events: z && getComputedStyle(z).pointerEvents };")
            ok["no_button_zone_idle"] = not idle["button"] and idle["zone"] and idle["shown"] == "none"

            # 2. drag B over the right half, then the left
            res["over"] = js(DRAG + """
              window.__eweDt = start(tabOf('b'));
              const dragging = document.documentElement.hasAttribute('ewe-tab-drag');
              const pressed = window.__eweOnPress;
              const right = over(window.__eweDt, 'right');
              const inView = gBrowser.selectedTab.linkedBrowser.currentURI.spec.split('/').pop();
              return { dragging, pressed, inView, right, side: zone.getAttribute('side'), events: getComputedStyle(zone).pointerEvents };""")
            time.sleep(0.5)
            ghost_r = js("const g = document.querySelector('.ewe-split-ghost').getBoundingClientRect(),"
                         " z = document.getElementById('ewe-split-drop').getBoundingClientRect();"
                         "return { left: Math.round(g.left - z.left), right: Math.round(z.right - g.right), w: Math.round(g.width), zw: Math.round(z.width),"
                         " opacity: getComputedStyle(document.querySelector('.ewe-split-ghost')).opacity,"
                         " label: document.querySelector('.ewe-split-label').textContent };")
            shot("1-drop-right")
            js(DRAG + "over(window.__eweDt, 'left');")
            time.sleep(0.5)
            ghost_l = js("const g = document.querySelector('.ewe-split-ghost').getBoundingClientRect(),"
                         " z = document.getElementById('ewe-split-drop').getBoundingClientRect();"
                         "return { left: Math.round(g.left - z.left), right: Math.round(z.right - g.right), side: document.getElementById('ewe-split-drop').getAttribute('side') };")
            shot("2-drop-left")
            res["ghost"] = {"right": ghost_r, "left": ghost_l}
            o = res["over"]
            # Firefox selected B on the press; over the page, A (the page it goes beside) is in view again
            ok["drag_shows_the_side"] = o["dragging"] and o["right"] and o["inView"] == "a.html" and o["side"] == "right" and o["events"] == "auto" \
                and ghost_r["opacity"] == "1" and ghost_r["label"] == "Open here" and ghost_r["right"] < ghost_r["left"] \
                and ghost_r["w"] < ghost_r["zw"] / 2 + 1 and ghost_l["side"] == "left" and ghost_l["left"] < ghost_l["right"]

            # 3. dropped on the right: A | B
            js(DRAG + """
              over(window.__eweDt, 'right');
              const r = zone.getBoundingClientRect();
              fire(zone, 'drop', window.__eweDt, r.x + r.width * 0.75, r.y + r.height / 2);
              fire(tabOf('b'), 'dragend', window.__eweDt, r.x + r.width * 0.75, r.y + r.height / 2);""")
            time.sleep(1.2)
            s3 = res["dropped_right"] = state()
            shot("3-pair")
            ok["drop_right_pairs"] = s3["pair"] == ["a", "b"] and s3["selected"] == "b" and s3["windows"] == 1 \
                and not s3["drag"] and s3["zoneShown"] == "none"

            # 4. C dropped on the left of the pair: C | B, A still open
            js(DRAG + """
              const dt = start(tabOf('c'));
              over(dt, 'left');
              const r = zone.getBoundingClientRect();
              fire(zone, 'drop', dt, r.x + r.width * 0.25, r.y + r.height / 2);
              fire(tabOf('c'), 'dragend', dt, 0, 0);""")
            time.sleep(1.2)
            s4 = res["replaced_left"] = state()
            ok["drop_on_pair_replaces_that_pane"] = s4["pair"] == ["c", "b"] and s4["selected"] == "c" \
                and "a" in s4["tabs"] and s4["windows"] == 1

            # 5. no side for the tab in view, nor for the other half of the pair:
            # the page holds the drag (takes it, offers nothing)
            none = res["no_zone"] = js(DRAG + """
              const held = (tab) => {
                const dt = start(tab);
                const mode = document.documentElement.getAttribute('ewe-tab-drag');
                const taken = over(dt, 'right');
                const side = zone.getAttribute('side');
                const ghost = getComputedStyle(document.querySelector('.ewe-split-ghost')).display;
                cancel(tab, dt);
                return { mode, taken, side, ghost };
              };
              return { self: held(gBrowser.selectedTab), otherHalf: held(tabOf('b')) };""")
            ok["no_zone_for_itself"] = all(none[k]["mode"] == "hold" and none[k]["taken"] and none[k]["side"] is None
                                           and none[k]["ghost"] == "none" for k in ("self", "otherHalf"))

            # 6. a pinned site dropped beside a page: a tab of its own, the pin stays
            js("gBrowser.pinTab(gBrowser.tabs.find(t => t.linkedBrowser.currentURI.spec.endsWith('d.html')));"
               "gBrowser.selectedTab = gBrowser.tabs.find(t => t.linkedBrowser.currentURI.spec.endsWith('a.html'));")
            time.sleep(0.8)
            js(DRAG + """
              const d = gBrowser.tabs.find(t => t.pinned);
              const dt = start(d);
              over(dt, 'right');
              const r = zone.getBoundingClientRect();
              fire(zone, 'drop', dt, r.x + r.width * 0.75, r.y + r.height / 2);
              fire(d, 'dragend', dt, 0, 0);""")
            time.sleep(2)
            s6 = res["pinned_beside"] = state()
            ok["pinned_site_opens_beside"] = s6["pair"] == ["a", "d"] and "d*" in s6["tabs"] and s6["windows"] == 1

            # 7. over a pinned site in view: no side, the drag only held
            pinned_view = res["pinned_view"] = js(DRAG + """
              gBrowser.selectedTab = gBrowser.tabs.find(t => t.pinned);
              const dt = start(tabOf('c'));
              const mode = document.documentElement.getAttribute('ewe-tab-drag');
              over(dt, 'left');
              const side = zone.getAttribute('side');
              cancel(tabOf('c'), dt);
              return { mode, side };""")
            ok["no_zone_over_a_pinned_site"] = pinned_view["mode"] == "hold" and pinned_view["side"] is None

            # 8. a drag that ends elsewhere leaves nothing behind
            js("gBrowser.selectedTab = gBrowser.tabs.find(t => t.linkedBrowser.currentURI.spec.endsWith('c.html'));")
            time.sleep(0.5)
            left = res["abandoned"] = js(DRAG + """
              const t = tabOf('a');  // half of another pair: it may go beside C
              const dt = start(t);
              const during = document.documentElement.hasAttribute('ewe-tab-drag');
              over(dt, 'left');
              cancel(t, dt);
              return { during, after: document.documentElement.hasAttribute('ewe-tab-drag'),
                       side: zone.getAttribute('side'), shown: getComputedStyle(zone).display };""")
            ok["abandoned_drag_clears"] = left["during"] and not left["after"] and left["side"] is None and left["shown"] == "none"
    except Exception as e:  # keep what was seen so far
        res["error"] = str(e)[:600]
    finally:
        server.shutdown()
        shutil.rmtree(tmp, ignore_errors=True)
    res["verdict"] = ok
    print(json.dumps(res, indent=1))


if __name__ == "__main__":
    main()
