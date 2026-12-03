# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.
"""The redesign (owner's "Sidebar Browser" spec, 2026-12-03), driven with real
key presses, headless, with a throwaway profile and its own token file.

    python3 tests/redesign.py <browser binary> <out dir> [dark|light]

Checks, with a screenshot of each state:
  - pinned tabs form the shared site grid (4 across, shown in every workspace)
  - Alt 2 / Alt 1 switch workspaces; the switch highlight follows
  - Ctrl T opens the command bar on a new tab (design's placeholder)
  - Ctrl L focuses the sidebar's address field
  - Ctrl Shift S puts the tab and the next one into split view
  - Ctrl B → compact; the left edge reveals the sidebar; Ctrl B → docked
  - Clear closes today's tabs and Undo brings them back
Prints one JSON object; "verdict" holds the pass/fail per check.
"""

import json
import os
import shutil
import sys
import tempfile
import time

sys.path.insert(0, os.path.dirname(__file__))
from marionette import Browser  # noqa: E402

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SPIKE = os.path.expanduser("~/.cache/ewe-browser-next/spike")
CORE = os.path.join(REPO, "rust/target/release/ewe-browser-core")
ALT, CTRL, SHIFT, ESC = "", "", "", ""
PAGE = ("data:text/html;charset=utf-8,<title>{t}</title><body style='font:16px sans-serif;"
        "padding:40px'><h1>{t}</h1></body>")
EWE = "const E = ChromeUtils.importESModule('resource://ewe/EweBrowser.sys.mjs').EweBrowser;"


def main():
    binary, out = sys.argv[1], sys.argv[2]
    variant = sys.argv[3] if len(sys.argv) > 3 else "dark"
    os.makedirs(out, exist_ok=True)
    tmp = tempfile.mkdtemp(prefix="ewe-redesign-")
    tokens = os.path.join(tmp, "theme-tokens.json")
    shutil.copy(os.path.join(SPIKE, f"tokens-{variant}.json"), tokens)
    res = {}
    prefs = {"ewe.core.path": CORE, "browser.toolbars.bookmarks.visibility": "never"}
    try:
        with Browser(binary, headless=True, prefs=prefs, env={"EWE_THEME_TOKENS": tokens}) as b:

            def js(script, *args):
                return b.chrome(script, *args)

            def press(actions):
                b.context("chrome")
                b.send("WebDriver:PerformActions", {"actions": [{"type": "key", "id": "kbd", "actions": actions}]})
                b.send("WebDriver:ReleaseActions", {})
                time.sleep(0.6)

            def keys(*combo):
                # press in order, release in reverse: a real chord
                press([{"type": "keyDown", "value": k} for k in combo] +
                      [{"type": "keyUp", "value": k} for k in reversed(combo)])

            def typed(text):
                press([a for ch in text for a in ({"type": "keyDown", "value": ch}, {"type": "keyUp", "value": ch})])

            def shot(name):
                time.sleep(0.6)
                b.screenshot(os.path.join(out, f"{name}.png"))

            def ws():
                return js(EWE + """const s = E.workspaces(window);
                  return { active: s.list.findIndex(w => w.id === s.active), count: s.list.length,
                           visible: gBrowser.visibleTabs.length,
                           dots: document.querySelectorAll('#ewe-bottom .ewe-ws-dot').length,
                           activeDot: [...document.querySelectorAll('#ewe-bottom .ewe-ws-dot')].findIndex(d => d.hasAttribute('active')),
                           title: document.getElementById('ewe-ws-title')?.textContent,
                           floor: getComputedStyle(document.documentElement).getPropertyValue('--ewe-ws-color').trim() };""")

            def page_focus():
                js("gBrowser.selectedBrowser.focus();")

            for _ in range(60):
                if js("return !!document.getElementById('ewe-top') && "
                      "document.documentElement.getAttribute('ewe-variant')"):
                    break
                time.sleep(0.5)
            b.navigate(PAGE.format(t="Today one"))
            for t in ("Today two", "Today three"):
                js("gBrowser.selectedTab = gBrowser.addTrustedTab(arguments[0]);", PAGE.format(t=t))
            # two pinned sites for the grid
            js("""for (const t of ['Pinned A', 'Pinned B']) {
                    const tab = gBrowser.addTrustedTab(arguments[0].replace(/TITLE/g, t));
                    gBrowser.pinTab(tab); }
                  gBrowser.selectedTab = gBrowser.visibleTabs.find(t => !t.pinned);""",
               PAGE.format(t="TITLE"))
            time.sleep(1.0)
            res["gaps"] = js("""const r = s => document.querySelector(s).getBoundingClientRect();
              const tab = r('#tabbrowser-tabs .tabbrowser-tab:not([pinned])'), card = r('#tabbrowser-tabbox');
              const lab = r('#tabbrowser-tabs .tabbrowser-tab:not([pinned]) .tab-label'), nl = r('#ewe-newtab span');
              return { leftPad: Math.round(tab.left), sidebarToCard: Math.round(card.left - tab.right),
                       labelVsNewTab: Math.round(lab.left - nl.left) };""")
            res["grid"] = js("""const c = document.getElementById('pinned-tabs-container');
              const tabs = [...c.querySelectorAll('.tabbrowser-tab')].map(t => t.getBoundingClientRect());
              const rows = document.getElementById('ewe-rows').getBoundingClientRect();
              return { count: tabs.length, sameRow: tabs.length > 1 && tabs[0].y === tabs[1].y,
                       size: tabs.map(r => [Math.round(r.width), Math.round(r.height)]),
                       gridAboveRows: tabs.length > 0 && tabs[0].bottom <= rows.top };""")
            shot("1-docked")

            # workspaces by key
            js(EWE + "E.newWorkspace(window);")
            time.sleep(0.8)
            res["ws_new"] = ws()
            page_focus()
            keys(ALT, "1")
            res["ws_alt1"] = ws()
            shot("2-workspace-1")
            keys(ALT, "2")
            res["ws_alt2"] = ws()
            res["pins_in_ws2"] = js("return gBrowser.visibleTabs.filter(t => t.pinned).length;")
            shot("3-workspace-2")
            keys(ALT, "1")

            # Ctrl L → the sidebar address field
            page_focus()
            keys(CTRL, "l")
            res["ctrl_l"] = js("return document.activeElement?.id;")
            page_focus()

            # Ctrl T → the command bar
            n0 = js("return gBrowser.tabs.length;")
            keys(CTRL, "t")
            typed("ewe")
            time.sleep(0.6)
            res["ctrl_t"] = js("""const box = document.getElementById('urlbar-container');
              const hints = document.getElementById('ewe-cmd-hints');
              const c = box.getBoundingClientRect();
              return { newTab: gBrowser.tabs.length - arguments[0], focused: gURLBar.focused,
                       value: gURLBar.value, placeholder: gURLBar.inputField.placeholder,
                       hints: hints ? hints.querySelectorAll('kbd').length : 0,
                       hintsShown: !!hints && hints.getBoundingClientRect().height > 0,
                       opacity: getComputedStyle(box).opacity,
                       rect: [Math.round(c.x), Math.round(c.y), Math.round(c.width)] };""", n0)
            shot("4-command-bar")
            keys(ESC)
            keys(ESC)
            js("gBrowser.removeTab(gBrowser.selectedTab);")
            js("gBrowser.selectedTab = gBrowser.visibleTabs.find(t => !t.pinned);")

            # Ctrl Shift S → split view
            page_focus()
            keys(CTRL, SHIFT, "s")
            res["split"] = js("""const t = gBrowser.selectedTab;
              return { split: !!t.splitview, panes: t.splitview ? t.splitview.tabs.length : 0 };""")
            shot("5-split")
            js("const v = gBrowser.selectedTab.splitview; if (v) { v.unsplitTabs ? v.unsplitTabs() : gBrowser.unsplitTabs?.(v); }")
            time.sleep(0.5)

            # Ctrl B → compact, edge reveal, leave, Ctrl B → docked
            page_focus()
            keys(CTRL, "b")
            time.sleep(0.6)
            res["compact"] = js("""const r = document.getElementById('tabbrowser-tabbox').getBoundingClientRect();
              return { on: document.documentElement.hasAttribute('ewe-compact'), cardX: Math.round(r.x),
                       sidebarOpacity: getComputedStyle(document.querySelector('sidebar-main')).opacity };""")
            shot("6-compact")
            js("document.getElementById('ewe-edge').dispatchEvent(new MouseEvent('mouseenter'));")
            time.sleep(0.7)
            res["reveal"] = js("""const r = document.getElementById('tabbrowser-tabbox').getBoundingClientRect();
              return { on: document.documentElement.hasAttribute('ewe-reveal'), cardX: Math.round(r.x) };""")
            shot("7-reveal")
            js("document.querySelector('sidebar-main').dispatchEvent(new MouseEvent('mouseleave'));")
            time.sleep(0.8)
            res["unreveal"] = js("return document.documentElement.hasAttribute('ewe-reveal');")
            # the Resize setting: the card narrows instead of sliding aside
            js("Services.prefs.setStringPref('ewe.sidebar.compactReveal', 'resize');")
            page_focus()
            keys(CTRL, "b")
            keys(CTRL, "b")
            js("document.getElementById('ewe-edge').dispatchEvent(new MouseEvent('mouseenter'));")
            time.sleep(0.7)
            res["reveal_resize"] = js("""const r = document.getElementById('tabbrowser-tabbox').getBoundingClientRect();
              return { mode: document.documentElement.getAttribute('ewe-compact-reveal'), cardX: Math.round(r.x),
                       cardRight: Math.round(r.right), width: innerWidth };""")
            shot("7b-reveal-resize")
            js("document.querySelector('sidebar-main').dispatchEvent(new MouseEvent('mouseleave'));")
            time.sleep(0.8)
            js("Services.prefs.setStringPref('ewe.sidebar.compactReveal', 'slide');")
            page_focus()
            keys(CTRL, "b")
            time.sleep(0.6)
            res["docked"] = js("""const r = document.getElementById('tabbrowser-tabbox').getBoundingClientRect();
              return { on: document.documentElement.hasAttribute('ewe-compact'), cardX: Math.round(r.x) };""")

            # Clear → toast → Undo
            before = js("return gBrowser.visibleTabs.filter(t => !t.pinned).length;")
            js("document.querySelector('#ewe-clear button').click();")
            time.sleep(0.8)
            res["clear"] = js("""const t = document.getElementById('ewe-toast');
              return { left: gBrowser.visibleTabs.filter(t => !t.pinned).length, toast: !t.hidden, text: t.textContent };""")
            shot("8-cleared")
            js("document.querySelector('#ewe-toast button').click();")
            time.sleep(1.2)
            res["undo"] = js("return gBrowser.visibleTabs.filter(t => !t.pinned).length;")
            res["clear_before"] = before
            res["errors"] = js("""return Services.console.getMessageArray().map(m => m.message || String(m))
                .filter(s => /ewe/i.test(s) && !/redesign\\.py|Quirks|addons\\.xpi/.test(s)).slice(-10);""")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    g = res.get("grid") or {}
    a1, a2 = res.get("ws_alt1") or {}, res.get("ws_alt2") or {}
    ct = res.get("ctrl_t") or {}
    cl = res.get("clear") or {}
    res["verdict"] = {
        "pinned_grid": g.get("count") == 2 and bool(g.get("sameRow")) and bool(g.get("gridAboveRows")),
        "pins_shared": res.get("pins_in_ws2") == 2,
        "alt_switches": a1.get("active") == 0 and a2.get("active") == 1,
        "floor_differs": a1.get("floor") != a2.get("floor"),
        "ctrl_l": res.get("ctrl_l") == "ewe-url",
        "ctrl_t": ct.get("newTab") == 1 and bool(ct.get("focused")) and ct.get("value") == "ewe",
        "command_hints": ct.get("hints") == 6 and bool(ct.get("hintsShown")),
        "dots_follow": a1.get("dots") == 2 and a1.get("activeDot") == 0 and a2.get("activeDot") == 1
                       and a1.get("title") == "Home" and bool(a2.get("title")),
        "split": (res.get("split") or {}).get("panes") == 2,
        "compact_resize": (res.get("reveal_resize") or {}).get("mode") == "resize"
                          and (res.get("reveal_resize") or {}).get("cardX", 0) > 200
                          and (res.get("reveal_resize") or {}).get("cardRight", 0) <= (res.get("reveal_resize") or {}).get("width", 0),
        "compact": bool((res.get("compact") or {}).get("on")) and bool((res.get("reveal") or {}).get("on"))
                   and res.get("unreveal") is False and (res.get("docked") or {}).get("on") is False,
        "clear_undo": cl.get("left") == 0 and bool(cl.get("toast")) and res.get("undo") == res.get("clear_before"),
        "no_errors": not res.get("errors"),
    }
    print(json.dumps(res, indent=1))


if __name__ == "__main__":
    main()
