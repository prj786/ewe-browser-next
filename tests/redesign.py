# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.
"""The redesign (owner's "Sidebar Browser" spec, 2026-12-03; drawn the ewe way
since the third round), driven with real key presses, headless, with a
throwaway profile and its own token file.

    python3 tests/redesign.py <browser binary> <out dir> [dark|light]

Checks, with a screenshot of each state:
  - the gaps (8 px on both sides of the sidebar) and the two columns every row
    stands on (icons, text); the frame's glow, the raised selected tab, the
    address's glyph, and Firefox's prompts anchored to it
  - pinned tabs form the shared site grid (4 across, shown in every workspace)
  - Alt 2 / Alt 1 switch workspaces; the switch highlight follows
  - Ctrl T opens the command bar over the page in view, in the launcher's
    place and size; no tab is made until Enter, which opens a new one; Esc
    clears what was typed, then closes
  - Ctrl L focuses the sidebar's address field
  - Ctrl Shift S opens a second pane beside the tab (Firefox's split view with
    its tab picker; tests/peek.py checks the rest)
  - Ctrl B → compact, the sidebar out of sight; the left edge and Ctrl L
    reveal it; Ctrl B → docked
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
CORE = os.path.join(REPO, "rust/target/release/ewe-web-core")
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
    prefs = {"ewe.core.path": CORE, "browser.toolbars.bookmarks.visibility": "never",
             # as in ewe/prefs/ewe-web.js, for a binary whose install is older
             "browser.urlbar.openintab": True}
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
                # Marionette marks the window as remote-controlled (a red striped
                # field in the command bar); the shots show what a person gets
                js("document.documentElement.removeAttribute('remotecontrol');")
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
              const mid = s => { const b = r(s); return (b.left + b.right) / 2; };
              const ico = mid('#tabbrowser-tabs .tabbrowser-tab:not([pinned]) .tab-icon-image');
              return { leftPad: Math.round(tab.left), sidebarToCard: Math.round(card.left - tab.right),
                       labelVsNewTab: Math.round(lab.left - nl.left),
                       textColumn: [Math.round(r('#ewe-url').left - lab.left), Math.round(r('#ewe-ws-title').left - lab.left)],
                       iconColumn: [Math.round(mid('#ewe-site') - ico), Math.round(mid('#ewe-ws-dot') - ico)],
                       closeInset: (() => { const t = gBrowser.selectedTab, b = t.querySelector('.tab-background').getBoundingClientRect(),
                         c = t.querySelector('.tab-close-button').getBoundingClientRect();
                         return [Math.round(c.top - b.top), Math.round(b.right - c.right), Math.round(b.bottom - c.bottom)]; })() };""")
            res["look"] = js("""const cs = (s, p) => getComputedStyle(document.querySelector(s), p);
              return { glyph: document.getElementById('ewe-site').dataset.glyph,
                       glow: cs('body').backgroundImage.startsWith('radial-gradient'),
                       dot: cs('#ewe-ws-dot', '::before').backgroundColor,
                       raised: cs('#tabbrowser-tabs .tabbrowser-tab:not([pinned])[selected] .tab-background').boxShadow !== 'none',
                       quiet: cs('#tabbrowser-tabs .tabbrowser-tab:not([pinned], [selected]) .tab-background').boxShadow === 'none',
                       clearShown: cs('#ewe-clear').opacity };""")
            # Firefox's prompts (location, camera, …) drop from the address's glyph
            res["prompt_anchor"] = js("return PopupNotifications._getVisibleAnchorElement?.(null)?.id;")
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

            # Ctrl T → the command bar, over the page in view (ewe's launcher)
            n0 = js("return gBrowser.tabs.length;")
            here = js("return gBrowser.selectedBrowser.currentURI.spec;")
            keys(CTRL, "t")
            res["ctrl_t_bare"] = js("""const u = document.getElementById('urlbar');
              return { focused: gURLBar.focused, value: gURLBar.value, open: u.hasAttribute('popover-open'),
                       foot: getComputedStyle(document.getElementById('ewe-cmd-foot')).display };""")
            typed("ewe")
            time.sleep(0.6)
            res["ctrl_t"] = js("""const box = document.getElementById('urlbar-container');
              const hints = document.getElementById('ewe-cmd-hints');
              const c = box.getBoundingClientRect();
              const bg = document.querySelector('#urlbar > .urlbar-background').getBoundingClientRect();
              const row = document.querySelector('#urlbar .urlbarView-row[selected]')?.getBoundingClientRect();
              return { newTab: gBrowser.tabs.length - arguments[0], focused: gURLBar.focused,
                       value: gURLBar.value, placeholder: gURLBar.inputField.placeholder,
                       hints: hints ? hints.querySelectorAll('.hint').length : 0,
                       hintsShown: !!hints && hints.getBoundingClientRect().height > 0,
                       opacity: getComputedStyle(box).opacity,
                       panel: [Math.round(bg.width), Math.round(bg.top), Math.round(innerHeight * 0.2)],
                       rowHeight: row ? Math.round(row.height) : 0,
                       rect: [Math.round(c.x), Math.round(c.y), Math.round(c.width)] };""", n0)
            shot("4-command-bar")
            keys(ESC)
            res["esc_clears"] = js("return { focused: gURLBar.focused, value: gURLBar.value };")
            keys(ESC)
            res["esc_closes"] = js("return { focused: gURLBar.focused, tabs: gBrowser.tabs.length - arguments[0] };", n0)
            # Enter opens what was typed in a new tab; the page in view stays
            page_focus()
            keys(CTRL, "t")
            typed("about:robots")
            keys("\ue007")
            time.sleep(1.2)
            res["enter"] = js("""return { newTab: gBrowser.tabs.length - arguments[0], now: gBrowser.selectedBrowser.currentURI.spec,
              stayed: gBrowser.tabs.some(t => t.linkedBrowser.currentURI.spec === arguments[1]), focused: gURLBar.focused };""", n0, here)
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
                       sidebar: getComputedStyle(document.querySelector('sidebar-main')).visibility };""")
            shot("6-compact")
            # Ctrl L brings the sidebar back for typing; Esc sends it away again
            keys(CTRL, "l")
            res["compact_ctrl_l"] = js("""return { reveal: document.documentElement.hasAttribute('ewe-reveal'), active: document.activeElement?.id,
              sidebar: getComputedStyle(document.querySelector('sidebar-main')).visibility };""")
            keys(ESC)
            time.sleep(0.8)
            res["compact_esc"] = js("return document.documentElement.hasAttribute('ewe-reveal');")
            js("document.getElementById('ewe-edge').dispatchEvent(new MouseEvent('mouseenter'));")
            time.sleep(0.7)
            res["reveal"] = js("""const r = document.getElementById('tabbrowser-tabbox').getBoundingClientRect();
              return { on: document.documentElement.hasAttribute('ewe-reveal'), cardX: Math.round(r.x),
                       sidebar: getComputedStyle(document.querySelector('sidebar-main')).visibility };""")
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
            js("document.getElementById('ewe-clear').click();")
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
    gp, lk = res.get("gaps") or {}, res.get("look") or {}
    a1, a2 = res.get("ws_alt1") or {}, res.get("ws_alt2") or {}
    ct, cb, en = res.get("ctrl_t") or {}, res.get("ctrl_t_bare") or {}, res.get("enter") or {}
    cc = res.get("compact_ctrl_l") or {}
    cl = res.get("clear") or {}
    res["verdict"] = {
        "gaps": gp.get("leftPad") == 8 and gp.get("sidebarToCard") == 8 and gp.get("labelVsNewTab") == 0
                and gp.get("textColumn") == [0, 0] and gp.get("iconColumn") == [0, 0]
                and gp.get("closeInset") == [4, 4, 4],
        "look": lk.get("glyph") == "globe" and bool(lk.get("glow")) and bool(lk.get("raised")) and bool(lk.get("quiet"))
                and lk.get("clearShown") == "0" and lk.get("dot") not in (None, "", "rgba(0, 0, 0, 0)"),
        "prompt_anchor": res.get("prompt_anchor") == "ewe-site",
        "pinned_grid": g.get("count") == 2 and bool(g.get("sameRow")) and bool(g.get("gridAboveRows")),
        "pins_shared": res.get("pins_in_ws2") == 2,
        "alt_switches": a1.get("active") == 0 and a2.get("active") == 1,
        "floor_differs": a1.get("floor") != a2.get("floor"),
        "ctrl_l": res.get("ctrl_l") == "ewe-url",
        "ctrl_t": ct.get("newTab") == 0 and bool(ct.get("focused")) and ct.get("value") == "ewe"
                  and bool(cb.get("focused")) and cb.get("value") == "",
        # the launcher's panel: 560 wide, a fifth of the way down, 48 px rows, its footer
        "command_launcher": (ct.get("panel") or [0])[0] == 560 and abs((ct.get("panel") or [0, 0, 99])[1] - (ct.get("panel") or [0, 0, 99])[2]) <= 1
                            and ct.get("rowHeight") == 48 and ct.get("hints") == 4 and bool(ct.get("hintsShown"))
                            and (bool(cb.get("open")) or cb.get("foot") == "flex"),
        "command_esc": (res.get("esc_clears") or {}).get("focused") is True and (res.get("esc_clears") or {}).get("value") == ""
                       and (res.get("esc_closes") or {}).get("focused") is False and (res.get("esc_closes") or {}).get("tabs") == 0,
        "command_enter": en.get("newTab") == 1 and en.get("now") == "about:robots" and bool(en.get("stayed")) and en.get("focused") is False,
        "dots_follow": a1.get("dots") == 2 and a1.get("activeDot") == 0 and a2.get("activeDot") == 1
                       and a1.get("title") == "Home" and bool(a2.get("title")),
        "split": (res.get("split") or {}).get("panes") == 2,
        "compact_resize": (res.get("reveal_resize") or {}).get("mode") == "resize"
                          and (res.get("reveal_resize") or {}).get("cardX", 0) > 200
                          and (res.get("reveal_resize") or {}).get("cardRight", 0) <= (res.get("reveal_resize") or {}).get("width", 0),
        "compact": bool((res.get("compact") or {}).get("on")) and bool((res.get("reveal") or {}).get("on"))
                   and (res.get("compact") or {}).get("cardX") == 8 and (res.get("reveal") or {}).get("cardX") == 264
                   and (res.get("compact") or {}).get("sidebar") == "hidden" and (res.get("reveal") or {}).get("sidebar") == "visible"
                   and bool(cc.get("reveal")) and cc.get("active") == "ewe-url" and cc.get("sidebar") == "visible"
                   and res.get("compact_esc") is False
                   and res.get("unreveal") is False and (res.get("docked") or {}).get("on") is False,
        "clear_undo": cl.get("left") == 0 and bool(cl.get("toast")) and res.get("undo") == res.get("clear_before"),
        "no_errors": not res.get("errors"),
    }
    print(json.dumps(res, indent=1))


if __name__ == "__main__":
    main()
