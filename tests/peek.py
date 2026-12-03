# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.
"""Peek (Alt-click a link → a popup view over the page) and split view, with
real pointer and key presses, headless, a throwaway profile and local pages.

    python3 tests/peek.py <browser binary> <out dir> [dark|light]

Checks, with a screenshot of each state:
  - Alt-click a link: one more tab, in view as a card over its page (room on
    both sides), the page still painted under a scrim; no row for it in the
    sidebar, the page's row looks selected; its three controls beside it
  - Esc closes it and the page is in view again; so does a click beside it
  - go to another tab and back: the peek is still there
  - "Open as a tab" keeps it as a tab of its own
  - "Open side by side" pairs it with its page (Firefox's split view)
  - closing the page closes its peek
  - the page menu has "Open Link in Peek"
  - Ctrl Shift S: a second pane with Firefox's tab picker, in ewe's surface;
    again: back to one
  - the command bar's Shift Enter opens beside the page in view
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
ALT, CTRL, SHIFT, ESC, ENTER = "", "", "", "", ""

# Three pages with the same two links in the same places: Marionette's page
# context stays on the first tab, so a link's place is read there (Page A)
# and holds for whichever page is in view.
PAGE = ("<title>Page {n}</title><body style='font:16px sans-serif;padding:40px;background:{bg}'><h1>Page {n}</h1>"
        "<p><a id='first' href='{first}.html'>first</a></p><p><a id='second' href='{second}.html'>second</a></p></body>")
PAGES = {
    "a.html": PAGE.format(n="A", bg="#fff", first="b", second="c"),
    "b.html": PAGE.format(n="B", bg="#dfe", first="c", second="a"),
    "c.html": PAGE.format(n="C", bg="#fed", first="a", second="b"),
}

STATE = """
const g = gBrowser, sel = g.selectedTab, root = document.documentElement;
const rect = e => { if (!e) return null; const r = e.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]; };
const panel = t => document.getElementById(t.linkedPanel);
const page = sel.ewePeekParent ?? null;
const tools = panel(sel)?.querySelector(':scope > .ewe-peek-tools');
return {
  tabs: g.tabs.length,
  title: sel.label,
  peek: !!sel.ewePeekParent,
  rootAttr: root.hasAttribute('ewe-peek'),
  panels: rect(g.tabpanels),
  card: sel.ewePeekParent ? rect(panel(sel).querySelector('.browserContainer')) : null,
  under: page ? { cls: panel(page).classList.contains('ewe-peek-under'), vis: getComputedStyle(panel(page)).visibility,
                  active: page.linkedBrowser.docShellIsActive, events: getComputedStyle(panel(page)).pointerEvents } : null,
  pageRow: page ? { open: page.hasAttribute('ewe-peek-open'),
                    raised: getComputedStyle(page.querySelector('.tab-background')).boxShadow !== 'none' } : null,
  peekRow: sel.ewePeekParent ? getComputedStyle(sel).display : null,
  tools: tools ? { n: tools.children.length, shown: getComputedStyle(tools).display, rect: rect(tools) } : null,
  scrim: getComputedStyle(g.tabpanels, '::after').content !== 'none' && getComputedStyle(g.tabpanels, '::after').backgroundColor,
  escKey: document.getElementById('ewe-key-peek-close')?.getAttribute('disabled') !== 'true',
  split: sel.splitview ? sel.splitview.tabs.map(t => t.linkedBrowser.currentURI.spec.split('/').pop()) : null,
};
"""


def main():
    binary, out = sys.argv[1], sys.argv[2]
    variant = sys.argv[3] if len(sys.argv) > 3 else "dark"
    os.makedirs(out, exist_ok=True)
    tmp = tempfile.mkdtemp(prefix="ewe-peek-")
    tokens = os.path.join(tmp, "theme-tokens.json")
    shutil.copy(os.path.join(SPIKE, f"tokens-{variant}.json"), tokens)
    site = os.path.join(tmp, "site")
    os.makedirs(site)
    for name, html in PAGES.items():
        with open(os.path.join(site, name), "w") as f:
            f.write(html)

    class Quiet(http.server.SimpleHTTPRequestHandler):
        def __init__(self, *a, **k):
            super().__init__(*a, directory=site, **k)

        def log_message(self, *a):
            pass

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Quiet)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_address[1]}/"
    res, ok = {}, {}
    prefs = {"ewe.core.path": CORE, "browser.urlbar.openintab": True}
    try:
        with Browser(binary, headless=True, prefs=prefs, env={"EWE_THEME_TOKENS": tokens}) as b:

            def js(script, *args):
                return b.chrome(script, *args)

            def state():
                return js(STATE)

            def perform(actions):
                b.send("WebDriver:PerformActions", {"actions": actions})
                b.send("WebDriver:ReleaseActions", {})
                time.sleep(0.8)

            def keys(*combo):
                b.context("chrome")
                perform([{"type": "key", "id": "kbd", "actions":
                          [{"type": "keyDown", "value": k} for k in combo] +
                          [{"type": "keyUp", "value": k} for k in reversed(combo)]}])

            def typed(text):
                b.context("chrome")
                perform([{"type": "key", "id": "kbd", "actions":
                          [a for ch in text for a in ({"type": "keyDown", "value": ch}, {"type": "keyUp", "value": ch})]}])

            def click_at(x, y, alt=False):
                """A real press at window coordinates, with Alt held if asked."""
                b.context("chrome")
                key = [{"type": "keyDown", "value": ALT}] if alt else [{"type": "pause", "duration": 0}]
                key += [{"type": "pause", "duration": 0}] * 3
                key += [{"type": "keyUp", "value": ALT}] if alt else [{"type": "pause", "duration": 0}]
                mouse = [{"type": "pause", "duration": 0},
                         {"type": "pointerMove", "x": x, "y": y, "duration": 0},
                         {"type": "pointerDown", "button": 0}, {"type": "pointerUp", "button": 0},
                         {"type": "pause", "duration": 0}]
                perform([{"type": "key", "id": "kbd", "actions": key},
                         {"type": "pointer", "id": "mouse", "parameters": {"pointerType": "mouse"}, "actions": mouse}])

            def link_point(link_id):
                """Where a link of the page in view is, in window coordinates
                (every page has its links where Page A has them)."""
                box = js("const b = gBrowser.selectedBrowser.getBoundingClientRect(); return [b.x, b.y];")
                b.context("content")
                r = b.send("WebDriver:ExecuteScript", {"script": "const r = document.getElementById(arguments[0])"
                           ".getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2];", "args": [link_id]})
                return int(box[0] + r[0]), int(box[1] + r[1])

            def alt_click(link_id):
                x, y = link_point(link_id)
                click_at(x, y, alt=True)
                time.sleep(0.8)

            def shot(name):
                js("document.documentElement.removeAttribute('remotecontrol');")
                time.sleep(0.5)
                b.screenshot(os.path.join(out, f"{name}.png"))

            def select_page_a():
                js("gBrowser.selectedTab = gBrowser.tabs.find(t => t.label === 'Page A');")
                time.sleep(0.6)

            for _ in range(60):
                if js("return !!document.getElementById('ewe-top') && document.documentElement.getAttribute('ewe-variant')"):
                    break
                time.sleep(0.5)
            b.navigate(base + "a.html")
            js("gBrowser.addTrustedTab(arguments[0]);", base + "c.html")
            time.sleep(1.0)
            before = state()

            # 1. Alt-click: a peek over the page
            alt_click("first")
            s = res["peek"] = state()
            shot("1-peek")
            p, c = s["panels"], s["card"] or [0, 0, 0, 0]
            ok["alt_click_opens"] = s["peek"] and s["tabs"] == before["tabs"] + 1 and s["title"] == "Page B"
            ok["card_over_page"] = bool(s["card"]) and c[0] - p[0] >= 48 and (p[0] + p[2]) - (c[0] + c[2]) >= 48 \
                and c[1] - p[1] >= 8 and abs((c[0] - p[0]) - ((p[0] + p[2]) - (c[0] + c[2]))) <= 2
            ok["page_stays_under"] = bool(s["under"]) and s["under"]["cls"] and s["under"]["vis"] == "visible" \
                and s["under"]["active"] and s["under"]["events"] == "none" and bool(s["scrim"])
            ok["sidebar_row"] = s["peekRow"] == "none" and bool(s["pageRow"]) and s["pageRow"]["open"] and s["pageRow"]["raised"]
            t = s["tools"] or {}
            ok["tools_beside"] = t.get("n") == 3 and t.get("shown") == "flex" and t.get("rect", [0])[0] >= c[0] + c[2]

            # 2. Esc closes; the page is in view
            js("gBrowser.selectedBrowser.focus();")
            keys(ESC)
            s = res["after_esc"] = state()
            ok["esc_closes"] = not s["peek"] and s["tabs"] == before["tabs"] and s["title"] == "Page A" and not s["rootAttr"] \
                and not s["escKey"]

            # 3. a click beside it closes it
            alt_click("first")
            s = state()
            click_at(s["panels"][0] + 12, s["panels"][1] + s["panels"][3] // 2)
            s2 = res["after_click_beside"] = state()
            ok["click_beside_closes"] = s["peek"] and not s2["peek"] and s2["tabs"] == before["tabs"] and s2["title"] == "Page A"

            # 4. another tab and back: the peek is still there
            alt_click("first")
            js("gBrowser.selectedTab = gBrowser.tabs.find(t => t.label === 'Page C');")
            time.sleep(0.6)
            away = state()
            select_page_a()
            back = res["back"] = state()
            ok["stays_with_its_page"] = not away["peek"] and not away["rootAttr"] and back["peek"] and back["title"] == "Page B"

            # 5. Alt-click inside a peek (Page B, whose first link is C): the peek goes there
            alt_click("first")
            time.sleep(0.6)
            s = state()
            ok["alt_click_in_peek"] = s["peek"] and s["title"] == "Page C" and s["tabs"] == before["tabs"] + 1

            # 6. "Open as a tab"
            x, y = js("const r = document.querySelector('.ewe-peek-panel .ewe-peek-expand').getBoundingClientRect();"
                      "return [Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)];")
            click_at(x, y)
            s = res["expanded"] = state()
            shown = js("return getComputedStyle(gBrowser.selectedTab).display;")
            ok["open_as_tab"] = not s["peek"] and s["tabs"] == before["tabs"] + 1 and shown != "none" and not s["rootAttr"]

            # 7. "Open side by side"
            select_page_a()
            alt_click("first")
            x, y = js("const r = document.querySelector('.ewe-peek-panel .ewe-peek-split').getBoundingClientRect();"
                      "return [Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)];")
            click_at(x, y)
            s = res["split_from_peek"] = state()
            shot("2-side-by-side")
            ok["side_by_side"] = not s["peek"] and s["split"] == ["a.html", "b.html"]
            js("gBrowser.selectedTab.splitview.unsplitTabs();")
            time.sleep(0.5)

            # 8. closing the page closes its peek
            select_page_a()
            n = state()["tabs"]
            alt_click("second")
            js("gBrowser.removeTab(gBrowser.selectedTab.ewePeekParent, { animate: false });")
            time.sleep(0.8)
            s = state()
            ok["page_close_takes_peek"] = s["tabs"] == n - 1 and not s["peek"] and not s["rootAttr"]

            # 9. the page menu's row
            ok["menu_row"] = js("const i = document.getElementById('ewe-context-peek');"
                                "return !!i && i.previousElementSibling?.id === 'context-openlinkinsplitview';")

            # 10. Ctrl Shift S: the tab picker beside the page; again: one page
            js("gBrowser.selectedTab = gBrowser.addTrustedTab(arguments[0]);", base + "a.html")
            time.sleep(1.0)
            js("gBrowser.selectedBrowser.focus();")
            keys(CTRL, SHIFT, "s")
            time.sleep(1.0)
            s = res["split_picker"] = state()
            shot("3-split-picker")
            ok["split_shortcut"] = bool(s["split"]) and len(s["split"]) == 2 and "about:opentabs" in s["split"]
            # the picker is a pane in ewe's surface, not Firefox's purple wash
            res["picker"] = js("""const d = gBrowser.selectedBrowser.contentDocument;
              const probe = document.createElementNS('http://www.w3.org/1999/xhtml', 'div');
              probe.style.color = 'var(--surface-raised)'; document.documentElement.append(probe);
              const pane = getComputedStyle(probe).color; probe.remove();
              const head = d?.querySelector('splitview-opentabs')?.shadowRoot?.querySelector('.sticky-header');
              return { pane, page: d ? d.defaultView.getComputedStyle(d.documentElement).backgroundColor : null,
                       strip: head ? d.defaultView.getComputedStyle(head).backgroundImage : null };""")
            ok["picker_in_ewe_look"] = res["picker"]["page"] == res["picker"]["pane"] \
                and res["picker"]["pane"] in (res["picker"]["strip"] or "")
            keys(CTRL, SHIFT, "s")
            time.sleep(0.8)
            s = state()
            ok["split_shortcut_again"] = s["split"] is None

            # 11. the command bar's Shift Enter: beside the page in view
            select_page_a()
            js("gBrowser.selectedBrowser.focus();")
            keys(CTRL, "t")
            typed(base + "c.html")
            keys(SHIFT, ENTER)
            time.sleep(1.5)
            s = res["shift_enter"] = state()
            ok["shift_enter_beside"] = s["split"] == ["a.html", "c.html"]
            shot("4-shift-enter")
    finally:
        server.shutdown()
        shutil.rmtree(tmp, ignore_errors=True)
    res["verdict"] = ok
    res["pass"] = all(ok.values())
    print(json.dumps(res, indent=1))
    sys.exit(0 if res["pass"] else 1)


if __name__ == "__main__":
    main()
