# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.
"""To the web it is Firefox; Firefox's own pages are ewe's. Headless, a
throwaway profile, its own theme file, one local page.

    python3 tests/pages.py <browser binary> <out dir> [dark|light]

Checks, with screenshots of Settings:
  - the user agent is Firefox's own ("… Gecko/20100101 Firefox/N.0"), with
    nothing of ewe in it (patches/0001-firefox-in-ua.patch)
  - Settings takes ewe's colours (accent, pane, cards, text), ewe's font and
    ewe's light or dark; so do websites (prefers-color-scheme)
  - Settings offers nothing ewe Web does not have: no "managed by your
    organization", no Mozilla account, no password manager, no AI controls,
    no Firefox themes or tab layout, no security nag; import and backup stay,
    and the account in their pane is ewe's (tests/window.py signs one in)
  - the layout prefs are locked
  - the memory defaults are ewe's: a tab put to sleep when memory runs low
    (from 10 % free), at most 4 pages kept for back and forward
  - ewe's theme changes while it runs: Settings follows
  - a web page and about:blank get none of ewe's variables
Prints one JSON object; "verdict" holds the pass/fail per check.
"""

import http.server
import json
import os
import re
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

# gone from Settings (ewe/chrome/pages.css, the aiControls pref) …
GONE = ["#policies-container-content", "#helpButton", "#category-passwords-autofill", "#category-ai-features"] + [
    f'setting-group[groupid="{g}"]' for g in (
        "accountDisabled", "defaultBrowserSync", "defaultBrowserHome", "securityPrivacyStatus",
        "securityPrivacyWarnings", "browserTheme", "windowDensity", "browserLayout", "recommendations",
        "dataCollection", "support")]
# … and what must still be there, pane by pane
KEPT = {"paneSync": ["importBrowserData", "backup"], "panePrivacy": ["etpStatus", "cookiesAndSiteData2"],
        "paneAppearance": ["appearance"], "paneTabsBrowsing": ["tabs"], "paneAbout": ["updates"]}

LOOK = """
const cs = getComputedStyle(document.documentElement), body = getComputedStyle(document.body);
const probe = v => { const d = document.createElement('div'); d.style.color = `var(${v})`; document.body.append(d);
  const c = getComputedStyle(d).color; d.remove(); return c; };
return { accent: probe('--color-accent-primary'), canvas: probe('--background-color-canvas'), box: probe('--background-color-box'),
         text: probe('--text-color'), link: probe('--link-color'), eweAccent: cs.getPropertyValue('--ewe-accent').trim(),
         font: body.fontFamily.split(',')[0].trim().replace(/['"]/g, ''), rootSize: cs.fontSize,
         dark: matchMedia('(prefers-color-scheme: dark)').matches, scheme: cs.colorScheme };
"""
EWE = """
const cs = getComputedStyle(document.documentElement);
const probe = v => { const d = document.createElementNS('http://www.w3.org/1999/xhtml', 'div'); d.style.color = `var(${v})`;
  document.documentElement.append(d); const c = getComputedStyle(d).color; d.remove(); return c; };
return { variant: document.documentElement.getAttribute('ewe-variant'), accent: probe('--accent'), pane: probe('--surface-raised'),
         card: probe('--surface-overlay'), text: probe('--text-primary'), link: probe('--accent-text'),
         font: cs.getPropertyValue('--font-sans').split(',')[0].trim().replace(/['"]/g, ''), size: cs.getPropertyValue('--font-size-md').trim() };
"""
SHOWN = "const vis = e => !!e && !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length);"


def main():
    binary, out = sys.argv[1], sys.argv[2]
    variant = sys.argv[3] if len(sys.argv) > 3 else "dark"
    other = "light" if variant == "dark" else "dark"
    os.makedirs(out, exist_ok=True)
    tmp = tempfile.mkdtemp(prefix="ewe-pages-")
    tokens = os.path.join(tmp, "theme-tokens.json")
    shutil.copy(os.path.join(SPIKE, f"tokens-{variant}.json"), tokens)
    site = os.path.join(tmp, "site")
    os.makedirs(site)
    with open(os.path.join(site, "index.html"), "w") as f:
        f.write("<title>A web page</title><body><h1>A web page</h1><iframe src='about:blank'></iframe></body>")

    class Quiet(http.server.SimpleHTTPRequestHandler):
        def __init__(self, *a, **k):
            super().__init__(*a, directory=site, **k)

        def log_message(self, *a):
            pass

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Quiet)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    web = f"http://127.0.0.1:{server.server_address[1]}/index.html"
    res, ok = {}, {}
    try:
        with Browser(binary, headless=True, prefs={"ewe.core.path": CORE}, env={"EWE_THEME_TOKENS": tokens}) as b:

            def js(script, *args):
                return b.chrome(script, *args)

            def page(script, *args):
                return b.content(script, *args)

            def shot(name):
                js("document.documentElement.removeAttribute('remotecontrol');")
                time.sleep(0.5)
                b.screenshot(os.path.join(out, f"{name}.png"))

            def goto(pane):
                page("(window.gotoPref || window.wrappedJSObject.gotoPref)(arguments[0])", pane)
                time.sleep(1.2)

            for _ in range(60):
                if js("return !!document.getElementById('ewe-top') && document.documentElement.getAttribute('ewe-variant')"):
                    break
                time.sleep(0.5)

            # 1. to the web it is Firefox
            b.navigate(web)
            ua = res["ua"] = page("return navigator.userAgent")
            major = js("return Services.appinfo.platformVersion.split('.')[0]")
            ok["ua_is_firefox"] = bool(re.fullmatch(rf"Mozilla/5\.0 \(X11; Linux [^)]*; rv:{major}\.0\) Gecko/20100101 Firefox/{major}\.0", ua))
            ok["ua_says_nothing_of_ewe"] = "ewe" not in ua.lower()

            # 2. a web page and the blank frame in it get none of ewe's variables …
            res["web"] = page("""const own = getComputedStyle(document.documentElement).getPropertyValue('--ewe-accent').trim();
              const blank = getComputedStyle(document.querySelector('iframe').contentDocument.documentElement).getPropertyValue('--ewe-accent').trim();
              return { own, blank, dark: matchMedia('(prefers-color-scheme: dark)').matches,
                       font: getComputedStyle(document.body).fontFamily };""")
            ok["web_pages_untouched"] = res["web"]["own"] == "" and res["web"]["blank"] == "" and "Geist" not in res["web"]["font"]
            # … but they do get ewe's light or dark
            ok["websites_follow_variant"] = res["web"]["dark"] == (variant == "dark")

            # 3. Settings looks like ewe
            b.navigate("about:preferences")
            time.sleep(2.5)
            ewe, look = js(EWE), page(LOOK)
            res["ewe"], res["settings"] = ewe, look
            ok["settings_colours"] = (look["accent"], look["canvas"], look["box"], look["text"], look["link"]) == \
                (ewe["accent"], ewe["pane"], ewe["card"], ewe["text"], ewe["link"])
            ok["settings_type"] = look["font"] == ewe["font"] and look["rootSize"] == ewe["size"]
            ok["settings_light_or_dark"] = look["dark"] == (variant == "dark") and look["scheme"] == variant
            shot(f"1-settings-{variant}")

            # 4. what ewe Web does not have is not offered; the rest is
            gone = {}
            for pane in ("paneSync", "paneHome", "panePrivacy", "paneAppearance", "paneTabsBrowsing", "panePermissionsData", "paneAbout"):
                goto(pane)
                for sel in GONE:
                    if page(SHOWN + "return vis(document.querySelector(arguments[0]));", sel):
                        gone[sel] = pane
                for group in KEPT.get(pane, []):
                    if not page(SHOWN + "return vis(document.querySelector(`setting-group[groupid=\"${arguments[0]}\"]`));", group):
                        gone[f"missing {group}"] = pane
                if pane in ("panePrivacy", "paneAbout"):
                    shot(f"2-{pane}-{variant}")
            res["wrongly_shown_or_missing"] = gone
            ok["settings_offers_what_ewe_has"] = not gone

            # 5. the account in the first pane is ewe's (nobody is signed in here)
            goto("paneSync")
            res["first_pane"] = page("""const c = document.getElementById('ewe-account-card');
              return { card: c?.querySelector('moz-fieldset')?.getAttribute('label'), row: c?.querySelector('moz-box-button')?.getAttribute('label'),
                       after: c?.previousElementSibling?.localName };""")
            ok["account_is_ewes"] = res["first_pane"] == {"card": "ewe account", "row": "Sign in with ewe Sync", "after": "moz-page-header"}

            # 6. the layout cannot be switched away
            ok["layout_locked"] = js("return Services.prefs.prefIsLocked('sidebar.verticalTabs') && Services.prefs.prefIsLocked('sidebar.revamp')"
                                     " && Services.prefs.getBoolPref('sidebar.verticalTabs')")

            # 6b. memory (owner 2026-12-05, high RAM): the defaults ewe Web ships.
            # Marionette puts its own default over some (the tab unloader: off) and
            # keeps the one it replaced, so that is the one read where it did
            res["memory_prefs"] = js("""const d = Services.prefs.getDefaultBranch('');
              let altered = new Map();
              try { altered = ChromeUtils.importESModule('chrome://remote/content/shared/RecommendedPreferences.sys.mjs')
                              .RecommendedPreferences.alteredPrefs; } catch {}
              const shipped = (n, get) => altered.has(n) ? altered.get(n) : d[get](n);
              return { unloadOnLowMemory: shipped('browser.tabs.unloadOnLowMemory', 'getBoolPref'),
                       lowPercent: shipped('browser.low_commit_space_threshold_percent', 'getIntPref'),
                       maxViewers: shipped('browser.sessionhistory.max_total_viewers', 'getIntPref') };""")
            ok["memory_prefs"] = res["memory_prefs"] == {"unloadOnLowMemory": True, "lowPercent": 10, "maxViewers": 4}

            # 7. ewe's theme changes while the browser runs: Settings follows
            shutil.copy(os.path.join(SPIKE, f"tokens-{other}.json"), tokens + ".new")
            os.replace(tokens + ".new", tokens)
            for _ in range(40):
                if js("return document.documentElement.getAttribute('ewe-variant')") == other:
                    break
                time.sleep(0.25)
            time.sleep(1.0)
            ewe2, look2 = js(EWE), page(LOOK)
            res["after_change"] = {"ewe": ewe2, "settings": look2}
            ok["follows_theme_live"] = ewe2["variant"] == other and look2["canvas"] == ewe2["pane"] and look2["accent"] == ewe2["accent"] \
                and look2["dark"] == (other == "dark") and look2["canvas"] != look["canvas"]
            shot(f"3-settings-after-change-to-{other}")
    finally:
        server.shutdown()
        shutil.rmtree(tmp, ignore_errors=True)
    res["verdict"] = ok
    res["pass"] = all(ok.values())
    print(json.dumps(res, indent=1))
    sys.exit(0 if res["pass"] else 1)


if __name__ == "__main__":
    main()
