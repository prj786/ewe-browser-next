# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.
"""Phase 0 look spike (RFC-013 gate G4): the ewe chrome on a Gecko browser.

    python3 tests/spike_look.py <browser binary> <out dir>

Runs headless with a throwaway profile and its own token file, so the
machine's theme and profile are never touched. Checks, then screenshots:
  - the window is decorated (rail head, bottom bar, the core's theme applied)
  - a theme rewrite by rename (how ewe-conf writes) reaches the window
  - workspaces hide and show tabs
  - the URL bar opens as the palette
Prints one JSON object with the results and the time each step took.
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

PAGE = ("data:text/html;charset=utf-8,<title>{t}</title><body style='font:16px sans-serif;"
        "padding:40px;background:{bg}'><h1>{t}</h1><p>A page for the look spike.</p></body>")


def wait(fn, timeout=20.0, step=0.1):
    end = time.time() + timeout
    while time.time() < end:
        v = fn()
        if v:
            return v
        time.sleep(step)
    return None


def main():
    binary, out = sys.argv[1], sys.argv[2]
    os.makedirs(out, exist_ok=True)
    tmp = tempfile.mkdtemp(prefix="ewe-look-")
    tokens = os.path.join(tmp, "theme-tokens.json")
    shutil.copy(os.path.join(SPIKE, "tokens-dark.json"), tokens)
    res = {"binary": binary}
    prefs = {
        "ewe.core.path": CORE,
        "browser.toolbars.bookmarks.visibility": "never",
        "sidebar.revamp": True,
        "sidebar.verticalTabs": True,
    }
    try:
        with Browser(binary, headless=True, prefs=prefs, env={"EWE_THEME_TOKENS": tokens}) as b:
            t0 = time.time()
            ok = wait(lambda: b.chrome(
                "return !!document.getElementById('ewe-bottom-bar') && "
                "document.documentElement.getAttribute('ewe-variant')"), 30)
            res["decorated"] = ok
            res["decorate_s"] = round(time.time() - t0, 2)

            b.navigate(PAGE.format(t="ewe look spike", bg="%23fafafa"))
            for title in ("Second tab", "Third tab"):
                b.chrome("gBrowser.selectedTab = gBrowser.addTrustedTab(arguments[0]);",
                         PAGE.format(t=title, bg="%23ffffff"))
            b.chrome("gBrowser.selectedTab = gBrowser.tabs[0];")
            time.sleep(1.0)
            res["layout"] = b.chrome("""
              const r = id => { const e = document.getElementById(id) || document.querySelector(id);
                if (!e) return null; const b = e.getBoundingClientRect();
                return [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)]; };
              return { rail: r('sidebar-main'), head: r('ewe-rail-head'), page: r('tabbrowser-tabbox'),
                       bar: r('ewe-bottom-bar'), toolbox: r('navigator-toolbox'),
                       surface: getComputedStyle(document.documentElement).getPropertyValue('--surface-base').trim() };""")
            b.screenshot(os.path.join(out, "1-dark.png"))

            # live theme: an atomic rename, as ewe-conf does
            t0 = time.time()
            nxt = tokens + ".new"
            shutil.copy(os.path.join(SPIKE, "tokens-light.json"), nxt)
            os.rename(nxt, tokens)
            res["live_theme"] = wait(lambda: b.chrome(
                "return document.documentElement.getAttribute('ewe-variant') === 'light'"), 10)
            res["live_theme_ms"] = round((time.time() - t0) * 1000)
            time.sleep(0.5)
            b.screenshot(os.path.join(out, "2-light.png"))

            # workspaces
            b.chrome("""const m = ChromeUtils.importESModule('resource://ewe/EweBrowser.sys.mjs').EweBrowser;
                        m.newWorkspace(window);""")
            time.sleep(1.0)
            res["workspace_new"] = b.chrome("""
              const m = ChromeUtils.importESModule('resource://ewe/EweBrowser.sys.mjs').EweBrowser;
              const s = m.workspaces(window);
              return { count: s.list.length, active: s.list.find(w => w.id === s.active).name,
                       visible: gBrowser.visibleTabs.length, all: gBrowser.tabs.length };""")
            b.screenshot(os.path.join(out, "3-workspace-2.png"))
            b.chrome("""const m = ChromeUtils.importESModule('resource://ewe/EweBrowser.sys.mjs').EweBrowser;
                        m.activate(window, m.workspaces(window).list[0].id);""")
            time.sleep(0.5)
            res["workspace_back"] = b.chrome(
                "return { visible: gBrowser.visibleTabs.length, all: gBrowser.tabs.length };")

            # the palette
            b.chrome("gURLBar.select();")
            time.sleep(0.3)
            b.chrome("gURLBar.value = 'ewe'; gURLBar.startQuery?.();")
            time.sleep(1.0)
            res["palette"] = b.chrome("""
              const c = document.getElementById('urlbar-container'); const r = c.getBoundingClientRect();
              return { focused: gURLBar.focused, opacity: getComputedStyle(c).opacity,
                       rect: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)] };""")
            b.screenshot(os.path.join(out, "4-palette.png"))
            b.chrome("gURLBar.blur(); gURLBar.handleRevert?.();")

            res["core"] = b.chrome_async("""
              const done = arguments[arguments.length - 1];
              const m = ChromeUtils.importESModule('resource://ewe/EweBrowser.sys.mjs').EweBrowser;
              m.core.request('hello').then(r => done(r), e => done('error: ' + e.message));""")
            res["errors"] = b.chrome("""
              return Services.console.getMessageArray()
                .map(m => m.message || String(m))
                .filter(s => /ewe/i.test(s) && !/spike_look/.test(s)).slice(-10);""")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    print(json.dumps(res, indent=1))


if __name__ == "__main__":
    main()
