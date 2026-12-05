# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.
"""Dragging in the sidebar: pairs, groups and pins (EweSplit.sys.mjs, ewe.css
2c and 2m), headless, with a throwaway profile and local pages.

    python3 tests/tab_drag.py <browser binary> <out dir> [dark|light]

A headless browser has no drag session of the system's, so each drag is the
DOM events a real one sends (as in tests/split_drag.py), with three things a
real drag has: screen coordinates on every event (Firefox places the rows and
decides on tearing off by them), the pressed row kept :active (a held button
does that; without it the rows glide and their positions lag), and a drop
that only happens where the last dragover was taken — a drag let go where
nothing took it ends with no effect, and Firefox tears the tab off into a
new window. Firefox's tab strip also ends any drag it sees no system
session for after a second (drag-and-drop.js, the stale-drag check), so each
drag is one script, over well within that, and its screenshot is taken in
the middle of it (drawSnapshot, as Marionette's own).

Checks, with screenshots:
  - pair_half_to_page_pairs: a half of a pair dragged onto another page goes
    beside it (Firefox carries the whole pair; only the pressed half leaves
    it); the other half stays in the list; no new window
  - pair_on_own_page_stays: a half of the pair in view let go over the page:
    the pair as it was, no new window, nothing left behind
  - group_label_on_page_stays: a group's label let go over the page: the group
    as it was, open; no new window
  - group_by_drop_shows_cue: a tab held over the middle of another: that one is
    marked in the group's colour (Firefox's "make a group" mark, which ewe's
    rows hid), and the held tab's edge too; dropped, the two are one group
  - collapsed_group_takes_tab: a tab held over a closed group's label and
    dropped joins the group
  - pin_indicator_keeps_rows_still: a tab dragged to the top with no pinned
    sites: "Drop tab here to pin" shows over the top of the sidebar (where the
    site grid goes) and the rows stay put — no more than the dragged tab's own
    slot, which Firefox opens at the top; dropped there, the tab is pinned
Prints one JSON object; "verdict" holds the pass/fail per check.
"""

import base64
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

# the drag, as DOM events (chrome scope); run inside an async function
DRAG = """
const TAB = 'application/x-moz-tabbrowser-tab';
const root = document.documentElement;
const strip = document.getElementById('tabbrowser-tabs');
const zone = document.getElementById('ewe-split-drop');
const nameOf = t => t.linkedBrowser.currentURI.spec.split('/').pop().replace('.html', '');
const tabOf = n => gBrowser.tabs.find(t => nameOf(t) === n);
const rect = el => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const fire = (target, type, dt, x, y) => {
  const e = new DragEvent(type, { bubbles: true, cancelable: true, view: window, dataTransfer: dt, clientX: x, clientY: y,
                                  screenX: x + window.mozInnerScreenX, screenY: y + window.mozInnerScreenY });
  target.dispatchEvent(e);
  return e.defaultPrevented;
};
// the press (Firefox selects a tab on it), then dragstart; the button stays down
const start = el => {
  const r = el.getBoundingClientRect();
  el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window, button: 0, detail: 1, clientX: r.x + 10, clientY: r.y + 10 }));
  const dt = new DataTransfer();
  dt.mozSetDataAt(TAB, el, 0);
  fire(el, 'dragstart', dt, r.x + 10, r.y + 10);
  try { InspectorUtils.addPseudoClassLock(el, ':active'); } catch {}
  return dt;
};
// a move: to whatever is under the point (a row of the strip, or the page)
const moveTo = (dt, x, y) => fire(document.elementFromPoint(x, y), 'dragover', dt, x, y);
// let go: there is a drop only where the last dragover was taken; where
// nothing took it, the drag ends with no effect (Firefox: tear it off)
const release = (el, dt, x, y) => {
  const target = document.elementFromPoint(x, y);
  const taken = fire(target, 'dragover', dt, x, y);
  if (taken) {
    fire(target, 'drop', dt, x, y);
  } else {
    dt.dropEffect = 'none';
  }
  try { InspectorUtils.clearPseudoClassLocks(el); } catch {}
  fire(el, 'dragend', dt, x, y);
  return { target: target.localName + (target.id ? '#' + target.id : ''), taken, effect: dt.dropEffect };
};
// the middle of the right half of the page
const overPage = () => {
  const r = document.getElementById('tabbrowser-tabbox').getBoundingClientRect();
  return [r.x + r.width * 0.75, r.y + r.height / 2];
};
// the window as it is now, inside the drag (Marionette's own way, in chrome)
const snap = async () => {
  root.removeAttribute('remotecontrol');
  const bmp = await window.browsingContext.currentWindowGlobal.drawSnapshot(
    new DOMRect(0, 0, window.innerWidth, window.innerHeight), window.devicePixelRatio, 'rgb(255,255,255)', { drawView: true });
  const c = document.createElementNS('http://www.w3.org/1999/xhtml', 'canvas');
  c.width = bmp.width; c.height = bmp.height;
  c.getContext('2d').drawImage(bmp, 0, 0);
  return c.toDataURL('image/png');
};
const state = () => {
  const order = [];
  for (const el of strip.dragAndDropElements) {
    if (el.localName === 'tab') order.push(nameOf(el) + (el.pinned ? '*' : ''));
    else if (el.classList?.contains('tab-group-label')) order.push('G:' + el.group.label);
    else if (el.localName === 'tab-split-view-wrapper') order.push(el.tabs.map(nameOf).join('|'));
  }
  const sel = gBrowser.selectedTab;
  return {
    selected: nameOf(sel),
    pair: sel.splitview ? sel.splitview.tabs.map(nameOf) : null,
    order,
    tabs: gBrowser.tabs.map(t => nameOf(t) + (t.pinned ? '*' : '')),
    groups: gBrowser.tabGroups.map(g => ({ label: g.label, tabs: g.tabs.map(nameOf), collapsed: g.collapsed })),
    windows: [...Services.wm.getEnumerator('navigator:browser')].length,
    drag: root.getAttribute('ewe-tab-drag'),
    moving: strip.hasAttribute('movingtab'),
  };
};
"""

# a clean strip with these pages: no pairs, groups, pins or other windows
RESET = """
const [base, names] = arguments;
for (const w of Services.wm.getEnumerator('navigator:browser')) if (w !== window) w.close();
for (const p of document.querySelectorAll('panel')) if (p.state === 'open' || p.state === 'showing') p.hidePopup();
for (const t of gBrowser.tabs) t.splitview?.unsplitTabs();
for (const g of [...gBrowser.tabGroups]) g.ungroupTabs();
for (const t of gBrowser.tabs.filter(t => t.pinned)) gBrowser.unpinTab(t);
const sp = Services.scriptSecurityManager.getSystemPrincipal();
const old = [...gBrowser.tabs];
const fresh = names.map(n => gBrowser.addTab(base + n + '.html', { triggeringPrincipal: sp, skipAnimation: true }));
gBrowser.selectedTab = fresh[0];
gBrowser.removeTabs(old, { animate: false });
"""


def main():
    binary, out = sys.argv[1], sys.argv[2]
    variant = sys.argv[3] if len(sys.argv) > 3 else "dark"
    os.makedirs(out, exist_ok=True)
    tmp = tempfile.mkdtemp(prefix="ewe-tabdrag-")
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

            def drag(script):
                """One whole drag, in one script: what it returns, or { error }."""
                return b.chrome_async("(async () => {" + DRAG + script + "})().then(arguments[arguments.length - 1],"
                                      " e => arguments[arguments.length - 1]({ error: String(e) + (e.stack || '') }));")

            def save(name, data_url):
                if data_url and data_url.startswith("data:image/png;base64,"):
                    with open(os.path.join(out, f"{name}-{variant}.png"), "wb") as f:
                        f.write(base64.b64decode(data_url.split(",", 1)[1]))
                    return True
                return False

            def shot(name):
                js("document.documentElement.removeAttribute('remotecontrol');")
                b.screenshot(os.path.join(out, f"{name}-{variant}.png"))

            def reset(names, setup=""):
                js(RESET, base, names)
                want = [n + ".html" for n in names]
                for _ in range(60):
                    if js("return gBrowser.tabs.map(t => t.linkedBrowser.currentURI.spec.split('/').pop())") == want:
                        break
                    time.sleep(0.25)
                if setup:
                    js(DRAG + setup)
                time.sleep(1.0)

            b.context("chrome")
            time.sleep(2)

            # 1. B, half of A|B, onto the page C: C | B, A back in the list
            reset(["a", "b", "c", "d"], "gBrowser.addTabSplitView([tabOf('a'), tabOf('b')], { insertBefore: tabOf('a') });"
                                        "gBrowser.selectedTab = tabOf('c');")
            r = res["pair_half_to_page"] = drag("""
              const b = tabOf('b');
              const dt = start(b);
              await sleep(30);   // past EweSplit's check of what Firefox carries
              const carried = dt.mozGetDataAt(TAB, 0)?.localName, mode = root.getAttribute('ewe-tab-drag');
              const [x, y] = overPage();
              moveTo(dt, x, y - 4);
              moveTo(dt, x, y);
              await sleep(150);
              const mid = { carried, mode, side: zone.getAttribute('side'), inView: nameOf(gBrowser.selectedTab), shot: await snap() };
              const rel = release(b, dt, x, y);
              await sleep(800);
              return { mid, rel, after: state() };""")
            save("1-pair-half-over-page", r.get("mid", {}).pop("shot", None))
            shot("1-pair-half-dropped")
            a = r.get("after", {})
            ok["pair_half_to_page_pairs"] = r.get("mid", {}).get("carried") == "tab-split-view-wrapper" \
                and r["mid"]["side"] == "right" and r["mid"]["inView"] == "c" \
                and a.get("pair") == ["c", "b"] and "a" in a.get("tabs", []) and a.get("windows") == 1 and a.get("drag") is None

            # 2. B, half of the pair in view, let go over the page: nothing changes
            reset(["a", "b", "c"], "gBrowser.addTabSplitView([tabOf('a'), tabOf('b')], { insertBefore: tabOf('a') });"
                                   "gBrowser.selectedTab = tabOf('a');")
            r = res["pair_on_own_page"] = drag("""
              const b = tabOf('b');
              const dt = start(b);
              await sleep(30);
              const mode = root.getAttribute('ewe-tab-drag');
              const [x, y] = overPage();
              moveTo(dt, x, y - 4);
              moveTo(dt, x, y);
              await sleep(100);
              const mid = { mode, side: zone.getAttribute('side'), ghost: getComputedStyle(document.querySelector('.ewe-split-ghost')).display };
              const rel = release(b, dt, x, y);
              await sleep(800);
              return { mid, rel, after: state() };""")
            a = r.get("after", {})
            ok["pair_on_own_page_stays"] = r.get("mid", {}).get("mode") == "hold" and r["mid"]["side"] is None \
                and a.get("pair") == ["a", "b"] and a.get("order") == ["a|b", "c"] and a.get("windows") == 1 and a.get("drag") is None

            # 3. a group's label let go over the page: the group as it was
            reset(["a", "b", "c"], "gBrowser.addTabGroup([tabOf('a'), tabOf('b')], { insertBefore: tabOf('a'), color: 'blue', label: 'Work' });"
                                   "gBrowser.selectedTab = tabOf('c');")
            r = res["group_label_on_page"] = drag("""
              const lab = gBrowser.tabGroups[0].labelElement;
              const dt = start(lab);
              await sleep(30);
              const carried = dt.mozGetDataAt(TAB, 0)?.className, mode = root.getAttribute('ewe-tab-drag');
              const [x, y] = overPage();
              moveTo(dt, x, y - 4);
              moveTo(dt, x, y);
              await sleep(100);
              const mid = { carried, mode, side: zone.getAttribute('side'), shot: await snap() };
              const rel = release(lab, dt, x, y);
              await sleep(1000);   // the group opens again (Firefox closed it for the drag)
              return { mid, rel, after: state() };""")
            save("3-group-label-over-page", r.get("mid", {}).pop("shot", None))
            shot("3-group-label-dropped")
            a = r.get("after", {})
            ok["group_label_on_page_stays"] = "tab-group-label" in (r.get("mid", {}).get("carried") or "") and r["mid"]["mode"] == "hold" \
                and a.get("groups") == [{"label": "Work", "tabs": ["a", "b"], "collapsed": False}] \
                and a.get("order") == ["G:Work", "a", "b", "c"] and a.get("windows") == 1 and a.get("drag") is None

            # 4. B held over the middle of A: A marked in the group's colour; dropped, one group
            reset(["a", "b", "c", "d"], "gBrowser.selectedTab = tabOf('c');")
            r = res["group_by_drop"] = drag("""
              const a = tabOf('a'), b = tabOf('b');
              const dt = start(b);
              const ra = a.getBoundingClientRect();
              const x = ra.x + 60, y = ra.y + ra.height * 0.5;
              moveTo(dt, x, ra.y + ra.height * 0.9);
              moveTo(dt, x, y);
              await sleep(400);    // Firefox's createGroup delay (240 ms)
              const bg = a.querySelector('.tab-background'), cs = getComputedStyle(bg);
              const mid = { target: a.hasAttribute('dragover-groupTarget'), grouping: strip.hasAttribute('movingtab-group'),
                            bg: cs.backgroundColor, shadow: cs.boxShadow,
                            held: getComputedStyle(b.querySelector('.tab-background')).boxShadow, shot: await snap() };
              dt.dropEffect = 'move';   // the strip's dragover took it
              const rel = release(b, dt, x, y);
              await sleep(800);
              return { mid, rel, after: state() };""")
            save("4-group-cue", r.get("mid", {}).pop("shot", None))
            shot("4-grouped")
            m, a = r.get("mid", {}), r.get("after", {})
            ring = (m.get("shadow") or "none").split(" 0px")[0]   # the group's colour, as the mark's edge
            ok["group_by_drop_shows_cue"] = bool(m.get("target")) and bool(m.get("grouping")) \
                and m.get("bg") not in ("rgba(0, 0, 0, 0)", "transparent") and ring != "none" \
                and (m.get("held") or "").startswith(ring) \
                and len(a.get("groups", [])) == 1 and a["groups"][0]["tabs"] == ["a", "b"] and a.get("windows") == 1

            # 5. D held over a closed group's label and dropped: it joins the group
            reset(["a", "b", "c", "d"], "const g = gBrowser.addTabGroup([tabOf('a'), tabOf('b')], { insertBefore: tabOf('a'), color: 'blue', label: 'Work' });"
                                        "g.collapsed = true; gBrowser.selectedTab = tabOf('c');")
            r = res["collapsed_group"] = drag("""
              const d = tabOf('d'), lab = gBrowser.tabGroups[0].labelElement;
              const dt = start(d);
              const rl = lab.getBoundingClientRect();
              // up from below onto the label's lower half: over it, not past it
              // (past 80 % of it Firefox moves the tab above the group instead)
              const x = rl.x + 20, y = rl.y + rl.height * 0.9;
              moveTo(dt, x, rl.y + rl.height * 1.6);
              moveTo(dt, x, y);
              await sleep(400);    // the same delay as for a new group
              const mid = { target: lab.hasAttribute('dragover-groupTarget'), shot: await snap() };
              dt.dropEffect = 'move';
              const rel = release(d, dt, x, y);
              await sleep(800);
              return { mid, rel, after: state() };""")
            save("5-collapsed-group-target", r.get("mid", {}).pop("shot", None))
            a = r.get("after", {})
            ok["collapsed_group_takes_tab"] = bool(r.get("mid", {}).get("target")) \
                and a.get("groups") == [{"label": "Work", "tabs": ["a", "b", "d"], "collapsed": True}] and a.get("windows") == 1

            # 6. D dragged to the top, no pinned sites: the pin cue over the top, the rows still
            reset(["a", "b", "c", "d"])
            r = res["pin_indicator"] = drag("""
              const d = tabOf('d'), a = tabOf('a'), c = tabOf('c'), rows = document.getElementById('ewe-rows');
              const before = { rows: rect(rows), a: rect(a), c: rect(c) };
              const dt = start(d);
              const asb = strip.arrowScrollbox.getBoundingClientRect();
              const x = asb.x + 60, y = asb.y + 12;
              moveTo(dt, x, asb.y + 30);
              moveTo(dt, x, y);
              await sleep(650);    // Firefox's pin cue delay (500 ms)
              const pdi = document.getElementById('pinned-drop-indicator');
              const mid = { visible: pdi.hasAttribute('visible'), interactive: pdi.hasAttribute('interactive'), pdi: rect(pdi),
                            position: getComputedStyle(pdi).position, rows: rect(rows), a: rect(a), c: rect(c), before, shot: await snap() };
              dt.dropEffect = 'move';
              const rel = release(d, dt, x, y);
              await sleep(800);
              return { mid, rel, after: state() };""")
            save("6-pin-cue", r.get("mid", {}).pop("shot", None))
            shot("6-pinned")
            m, a = r.get("mid", {}), r.get("after", {})
            bf = m.get("before", {})
            ok["pin_indicator_keeps_rows_still"] = bool(m.get("visible")) and m.get("position") == "absolute" \
                and m.get("rows", {}).get("y") == bf.get("rows", {}).get("y") \
                and abs(m.get("c", {}).get("y", 0) - bf.get("c", {}).get("y", -999)) <= m.get("c", {}).get("h", 0) \
                and "d*" in a.get("tabs", []) and a.get("windows") == 1
    except Exception as e:  # keep what was seen so far
        res["error"] = str(e)[:600]
    finally:
        server.shutdown()
        shutil.rmtree(tmp, ignore_errors=True)
    res["verdict"] = ok
    res["pass"] = len(ok) == 6 and all(ok.values())
    print(json.dumps(res, indent=1))
    sys.exit(0 if res["pass"] else 1)


if __name__ == "__main__":
    main()
