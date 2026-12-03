# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.
"""The window's own behaviour: fullscreen, dragging a tab, the panels beside
the sidebar, the split button, the ewe account. Headless, a throwaway
profile, its own theme file, a made-up ewe account and a stand-in ewe Sync.

    python3 tests/window.py <browser binary> <out dir> [dark|light]

Checks, with screenshots:
  - fullscreen: the page has the whole screen and keeps its size while the
    sidebar comes over it (the left edge, Ctrl B) and goes; the same from a
    compact window; back out, the window is as it was
  - a page's own fullscreen (a video's) shows the page only
  - the command bar still opens in fullscreen
  - dragging a tab: Firefox places it where it was (a list tab and a pinned
    site), so it stays under the pointer
  - History opens as a pane in ewe's look, with no "Import" promo
  - the split button: beside the page controls, lit while the page is half of
    a pair, back to one page when pressed again
  - the ewe account: the button shows who is signed in, its menu opens ewe
    Sync, Settings has the same card, and signing out in ewe Sync shows here
Prints one JSON object; "verdict" holds the pass/fail per check.
"""

import json
import os
import shutil
import stat
import sys
import tempfile
import time

sys.path.insert(0, os.path.dirname(__file__))
from marionette import Browser  # noqa: E402

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SPIKE = os.path.expanduser("~/.cache/ewe-browser-next/spike")
CORE = os.path.join(REPO, "rust/target/release/ewe-web-core")
CTRL, SHIFT, ESC = "", "", ""
PAGE = ("data:text/html;charset=utf-8,<title>{t}</title><body style='margin:0;font:16px sans-serif;background:%23cde'>"
        "<div id='w' style='padding:40px'><h1>{t}</h1></div></body>")
ACCOUNT = {"server": "https://cloud.example.org", "user": "ana", "login_name": "ana",
           "display_name": "Ana Example", "email": "ana@example.org", "logged_in_at": "2026-11-01T10:00:00Z"}

STATE = """
const root = document.documentElement, r = e => { if (!e) return null; const b = e.getBoundingClientRect(); return [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)]; };
const sm = document.querySelector('sidebar-main'), cs = sm ? getComputedStyle(sm) : null;
return { full: root.hasAttribute('inFullscreen'), dom: root.hasAttribute('inDOMFullscreen'), reveal: root.getAttribute('ewe-reveal'),
  compact: root.hasAttribute('ewe-compact'), win: [innerWidth, innerHeight], page: r(gBrowser.selectedBrowser),
  sidebar: r(sm), sidebarShown: !!cs && cs.visibility === 'visible' && cs.opacity !== '0', sidebarSolid: !!cs && cs.backgroundImage !== 'none',
  edge: getComputedStyle(document.getElementById('ewe-edge')).display, radius: getComputedStyle(document.getElementById('tabbrowser-tabbox')).borderTopLeftRadius };
"""
DRAG = """
// what Firefox does to a tab when a drag of it starts, with its own code
const tabs = gBrowser.tabContainer, dd = tabs.tabDragAndDrop, out = {};
const r = e => { const b = e.getBoundingClientRect(); return [Math.round(b.x), Math.round(b.y)]; };
for (const [name, tab] of [['list', gBrowser.tabs.filter(t => !t.pinned)[1]], ['pinned', gBrowser.tabs.find(t => t.pinned)]]) {
  const before = r(tab);
  tab._dragData = { movingTabs: [tab], movingTabsSet: new Set([tab]), expandGroupOnDrop: false };
  tabs.setAttribute('movingtab', '');
  try {
    dd._updateTabStylesOnDrag(tab, 'move');
    const after = r(tab);
    out[name] = { before, after, lifted: getComputedStyle(tab).position === 'absolute' };
  } finally {
    try { dd._resetTabsAfterDrop(tab); } catch (e) {}
    try { dd.finishAnimateTabMove(); } catch (e) {}
    tab.removeAttribute('dragtarget'); tab.style.top = tab.style.left = tab.style.width = tab.style.maxWidth = '';
    tabs.removeAttribute('movingtab'); tabs.pinnedTabsContainer.removeAttribute('dragActive');
    delete tab._dragData;
  }
}
return out;
"""


def main():
    binary, out = sys.argv[1], sys.argv[2]
    variant = sys.argv[3] if len(sys.argv) > 3 else "dark"
    os.makedirs(out, exist_ok=True)
    tmp = tempfile.mkdtemp(prefix="ewe-window-")
    tokens = os.path.join(tmp, "theme-tokens.json")
    shutil.copy(os.path.join(SPIKE, f"tokens-{variant}.json"), tokens)
    account = os.path.join(tmp, "account", "cloud.json")
    os.makedirs(os.path.dirname(account))
    with open(account, "w") as f:
        json.dump(ACCOUNT, f)
    # a stand-in for ewe Sync: it only writes down how it was called
    called = os.path.join(tmp, "ewe-sync-called")
    sync = os.path.join(tmp, "ewe-sync")
    with open(sync, "w") as f:
        f.write(f'#!/bin/sh\necho "$@" > "{called}"\n')
    os.chmod(sync, os.stat(sync).st_mode | stat.S_IXUSR)
    res, ok = {}, {}
    prefs = {"ewe.core.path": CORE, "full-screen-api.allow-trusted-requests-only": False,
             "full-screen-api.warning.timeout": 0, "browser.urlbar.openintab": True}
    env = {"EWE_THEME_TOKENS": tokens, "EWE_ACCOUNT_FILE": account, "EWE_SYNC_APP": sync}
    try:
        with Browser(binary, headless=True, prefs=prefs, env=env, size=(1366, 768)) as b:

            def js(script, *args):
                return b.chrome(script, *args)

            def state():
                return js(STATE)

            def perform(actions):
                b.context("chrome")
                b.send("WebDriver:PerformActions", {"actions": actions})
                b.send("WebDriver:ReleaseActions", {})
                time.sleep(0.8)

            def keys(*combo):
                perform([{"type": "key", "id": "kbd", "actions":
                          [{"type": "keyDown", "value": k} for k in combo] +
                          [{"type": "keyUp", "value": k} for k in reversed(combo)]}])

            def move(x, y):
                perform([{"type": "pointer", "id": "mouse", "parameters": {"pointerType": "mouse"},
                          "actions": [{"type": "pointerMove", "x": x, "y": y, "duration": 0}]}])

            def click(x, y):
                perform([{"type": "pointer", "id": "mouse", "parameters": {"pointerType": "mouse"},
                          "actions": [{"type": "pointerMove", "x": x, "y": y, "duration": 0},
                                      {"type": "pointerDown", "button": 0}, {"type": "pointerUp", "button": 0}]}])

            def centre(selector):
                return js("const r = document.querySelector(arguments[0]).getBoundingClientRect();"
                          "return [Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)];", selector)

            def shot(name):
                js("document.documentElement.removeAttribute('remotecontrol');")
                time.sleep(0.6)
                b.screenshot(os.path.join(out, f"{name}.png"))

            def page_width():
                b.context("content")
                return b.send("WebDriver:ExecuteScript", {"script": "return innerWidth;", "args": []})

            for _ in range(60):
                if js("return !!document.getElementById('ewe-top') && document.documentElement.getAttribute('ewe-variant')"):
                    break
                time.sleep(0.5)
            b.navigate(PAGE.format(t="One"))
            for t in ("Two", "Three"):
                js("gBrowser.addTrustedTab(arguments[0]);", PAGE.format(t=t))
            js("gBrowser.pinTab(gBrowser.addTrustedTab(arguments[0]));", PAGE.format(t="Pinned"))
            time.sleep(1.2)
            docked = res["docked"] = state()

            # 1. fullscreen: the page has the screen; the sidebar comes over it
            js("window.fullScreen = true;")
            time.sleep(2.0)
            full = res["fullscreen"] = state()
            w, h = full["win"]
            wide = page_width()
            shot("1-fullscreen")
            ok["fullscreen_page_has_the_screen"] = full["full"] and full["page"] == [0, 0, w, h] and not full["sidebarShown"] \
                and full["radius"] == "0px" and full["edge"] == "block"
            move(600, 400)
            move(1, 400)                      # the left edge of the screen
            over = res["fullscreen_revealed"] = state()
            # what is on top where the sidebar is: the sidebar, not the page under it
            on_top = js("return !!document.elementFromPoint(120, 400)?.closest('#sidebar-container');")
            shot("2-fullscreen-sidebar")
            ok["sidebar_comes_over_the_page"] = over["reveal"] == "true" and over["sidebarShown"] and over["sidebarSolid"] \
                and on_top and over["page"] == [0, 0, w, h] and page_width() == wide
            move(700, 400)                    # away, onto the page
            time.sleep(0.8)
            gone = state()
            ok["and_goes"] = gone["reveal"] is None and not gone["sidebarShown"] and gone["page"] == [0, 0, w, h]
            js("document.getElementById('ewe-key-compact').doCommand();")   # Ctrl B
            time.sleep(0.6)
            pinned = state()
            move(700, 400)
            time.sleep(0.8)
            stays = state()
            js("document.getElementById('ewe-key-compact').doCommand();")
            time.sleep(0.6)
            ok["ctrl_b_in_fullscreen"] = pinned["reveal"] == "pinned" and pinned["sidebarShown"] and stays["reveal"] == "pinned" \
                and state()["reveal"] is None and not pinned["compact"]
            # the command bar still opens
            js("gBrowser.selectedBrowser.focus();")
            keys(CTRL, "t")
            bar = js("const u = document.getElementById('urlbar').getBoundingClientRect(); return [gURLBar.focused, Math.round(u.width), Math.round(u.height)];")
            ok["command_bar_in_fullscreen"] = bar[0] and bar[1] > 300 and bar[2] > 30
            keys(ESC)
            keys(ESC)
            js("window.fullScreen = false;")
            time.sleep(1.5)
            back = res["back"] = state()
            ok["out_of_fullscreen_as_before"] = not back["full"] and back["page"] == docked["page"] and back["sidebarShown"] \
                and back["reveal"] is None

            # 2. from a compact window: the same fullscreen, and compact again after
            js("document.getElementById('ewe-key-compact').doCommand();")
            time.sleep(0.8)
            compact = state()
            js("window.fullScreen = true;")
            time.sleep(2.0)
            cfull = res["compact_fullscreen"] = state()
            js("window.fullScreen = false;")
            time.sleep(1.5)
            cback = state()
            js("document.getElementById('ewe-key-compact').doCommand();")
            time.sleep(0.8)
            ok["compact_to_fullscreen_and_back"] = compact["compact"] and cfull["page"] == [0, 0, w, h] and not cfull["sidebarShown"] \
                and cback["compact"] and cback["page"] == compact["page"] and not state()["compact"]

            # 3. a page's own fullscreen: the page and nothing else
            b.context("content")
            b.send("WebDriver:ExecuteScript", {"script": "document.documentElement.requestFullscreen();", "args": []})
            time.sleep(2.0)
            dom = res["page_fullscreen"] = state()
            move(1, 400)
            dom2 = state()
            b.context("content")
            b.send("WebDriver:ExecuteScript", {"script": "document.exitFullscreen();", "args": []})
            time.sleep(1.5)
            ok["page_fullscreen_is_the_page_only"] = dom["dom"] and dom["page"] == [0, 0, w, h] and dom["edge"] == "none" \
                and dom2["reveal"] is None and state()["page"] == docked["page"]

            # 4. dragging a tab: Firefox's own placing leaves it where it was
            res["drag"] = js(DRAG)
            ok["dragged_tab_stays_under_the_pointer"] = all(
                v["lifted"] and v["before"] == v["after"] for v in res["drag"].values()) and len(res["drag"]) == 2

            # 5. History: a pane in ewe's look, no import promo
            js("SidebarController.toggle('viewHistorySidebar');")
            time.sleep(2.5)
            res["history"] = js("""
              const box = document.getElementById('sidebar-box'), cs = getComputedStyle(box), d = document.getElementById('sidebar').contentDocument;
              const probe = v => { const p = document.createElementNS('http://www.w3.org/1999/xhtml', 'div'); p.style.color = `var(${v})`;
                document.documentElement.append(p); const c = getComputedStyle(p).color; p.remove(); return c; };
              const inner = v => { const p = d.createElement('div'); p.style.color = `var(${v})`; d.body.append(p);
                const c = d.defaultView.getComputedStyle(p).color; p.remove(); return c; };
              const host = d.body.firstElementChild, b = box.getBoundingClientRect(), t = document.getElementById('tabbrowser-tabbox').getBoundingClientRect();
              return { open: !box.hidden, bg: cs.backgroundColor, pane: probe('--surface-raised'), radius: cs.borderTopLeftRadius, top: Math.round(b.y),
                       gapToPage: Math.round(t.x - b.right), pageTop: Math.round(t.y),
                       accent: inner('--color-accent-primary'), eweAccent: probe('--accent'), font: d.defaultView.getComputedStyle(d.body).fontFamily.split(',')[0].replace(/['"]/g, ''),
                       promo: !!host.shadowRoot.querySelector('moz-promo'), };""")
            hist = res["history"]
            shot("3-history")
            ok["history_is_a_pane_in_ewe_look"] = hist["open"] and hist["bg"] == hist["pane"] and hist["radius"] != "0px" \
                and hist["top"] == hist["pageTop"] and hist["gapToPage"] == 8 and hist["accent"] == hist["eweAccent"] \
                and hist["font"] == "Geist" and not hist["promo"]
            js("SidebarController.hide();")
            time.sleep(0.8)

            # 6. the split button
            js("gBrowser.selectedTab = gBrowser.tabs.find(t => !t.pinned);")
            time.sleep(0.5)
            first = js("const b = document.querySelector('#ewe-top .ewe-split'), k = document.querySelector('#ewe-top .ewe-back');"
                       "return { there: !!b, beforeBack: !!b && b.nextElementSibling === k, lit: b?.hasAttribute('active'), title: b?.title };")
            click(*centre("#ewe-top .ewe-split"))
            time.sleep(1.2)
            lit = js("const b = document.querySelector('#ewe-top .ewe-split'); return { lit: b.hasAttribute('active'), title: b.title,"
                     " panes: gBrowser.selectedTab.splitview?.tabs.length ?? 0 };")
            shot("4-split-button")
            click(*centre("#ewe-top .ewe-split"))
            time.sleep(1.0)
            off = js("const b = document.querySelector('#ewe-top .ewe-split'); return { lit: b.hasAttribute('active'), panes: gBrowser.selectedTab.splitview?.tabs.length ?? 0 };")
            res["split_button"] = {"first": first, "lit": lit, "off": off}
            ok["split_button"] = first["there"] and first["beforeBack"] and not first["lit"] and lit["lit"] and lit["panes"] == 2 \
                and lit["title"].startswith("Back to one page") and not off["lit"] and off["panes"] == 0

            # 7. the ewe account
            acc = res["account"] = js("const b = document.querySelector('#ewe-bottom .ewe-account');"
                                      "return { letter: b?.querySelector('.ewe-avatar')?.textContent, title: b?.title };")
            click(*centre("#ewe-bottom .ewe-account"))
            menu = res["account_menu"] = js("return [...(document.getElementById('ewe-account-menu')?.children ?? [])].map(i => i.getAttribute('label') ?? '—');")
            shot("5-account")
            js("document.querySelector('#ewe-account-menu menuitem:last-child').doCommand(); document.getElementById('ewe-account-menu').hidePopup();")
            for _ in range(20):
                if os.path.exists(called):
                    break
                time.sleep(0.25)
            how = open(called).read().strip() if os.path.exists(called) else None
            ok["account_shown_and_managed_in_ewe_sync"] = acc == {"letter": "A", "title": "ewe account: Ana Example"} \
                and menu == ["Ana Example", "ana@example.org · cloud.example.org", "—", "Manage in ewe Sync"] and how == "--pane overview"
            b.navigate("about:preferences")
            time.sleep(2.5)
            # Marionette's page context is the first tab: bring it into view for the shot
            js("gBrowser.selectedTab = gBrowser.tabs.find(t => t.linkedBrowser.currentURI.spec.startsWith('about:preferences')) ?? gBrowser.selectedTab;")
            time.sleep(0.8)
            card = res["account_card"] = b.content("""const c = document.getElementById('ewe-account-card');
              return { there: !!c && !!(c.offsetWidth || c.offsetHeight), title: c?.querySelector('moz-fieldset')?.getAttribute('label'),
                       text: c?.querySelector('moz-fieldset')?.getAttribute('description'), row: c?.querySelector('moz-box-button')?.getAttribute('label'),
                       firstInPane: c?.previousElementSibling?.localName };""")
            shot("6-settings-account")
            ok["account_in_settings"] = card["there"] and card["title"] == "ewe account" and "Ana Example" in (card["text"] or "") \
                and "cloud.example.org" in (card["text"] or "") and card["row"] == "Manage in ewe Sync" and card["firstInPane"] == "moz-page-header"
            # signing out in ewe Sync shows here, without a restart
            os.remove(account)
            for _ in range(24):
                if "not signed in" in js("return document.querySelector('#ewe-bottom .ewe-account').title"):
                    break
                time.sleep(0.25)
            outnow = res["signed_out"] = {
                "title": js("return document.querySelector('#ewe-bottom .ewe-account').title"),
                "glyph": js("return !!document.querySelector('#ewe-bottom .ewe-account svg')"),
                "row": b.content("return document.querySelector('#ewe-account-card moz-box-button')?.getAttribute('label');")}
            ok["sign_out_shows_here"] = outnow == {"title": "ewe account: not signed in", "glyph": True, "row": "Sign in with ewe Sync"}
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    res["verdict"] = ok
    res["pass"] = all(ok.values())
    print(json.dumps(res, indent=1))
    sys.exit(0 if res["pass"] else 1)


if __name__ == "__main__":
    main()
