# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.
"""ewe Web's home page (about:home, about:newtab: ewe/chrome/home/,
EweHome.sys.mjs). Headless, a throwaway profile, its own theme file, a local
site to visit.

    python3 tests/home.py <browser binary> <out dir> [dark|light]

Checks, with screenshots:
  - about:home and about:newtab are ewe's page, loaded in the parent process
    (like Settings), and the address stays theirs: the sidebar's field is
    empty, Firefox counts the tab as blank
  - the page takes ewe's live tokens (the pane, the field), and follows a
    theme change while it is open
  - the field names the default search engine; typing gives the engine's
    suggestions (a local engine that answers); Enter on an address goes
    there, Enter on words searches
  - the sites you visit most are tiles (name, icon, address); a click opens
    one; removing one keeps it off the page
  - with nothing visited the page says so; Settings → Home's "Shortcuts" and
    "Web Search" hide the tiles and the field
  - Firefox's own new tab is never shown (no activity-stream document)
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
import urllib.parse

sys.path.insert(0, os.path.dirname(__file__))
from marionette import Browser  # noqa: E402

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SPIKE = os.path.expanduser("~/.cache/ewe-browser-next/spike")
CORE = os.path.join(REPO, "rust/target/release/ewe-web-core")

PAGE_STATE = """
const br = gBrowser.selectedBrowser, d = br.contentDocument, w = d?.defaultView;
const cs = w && w.getComputedStyle(d.documentElement), q = d?.getElementById('q');
const probe = v => { const e = document.createElementNS('http://www.w3.org/1999/xhtml', 'div'); e.style.color = `var(${v})`;
  document.documentElement.append(e); const c = getComputedStyle(e).color; e.remove(); return c; };
return { uri: br.currentURI.spec, remote: br.isRemoteBrowser, title: d?.title, blank: gBrowser.isBlankBrowser?.(br) ?? null,
  emptyTab: gBrowser.selectedTab.hasAttribute('busy') ? null : true,
  field: !!q && !d.getElementById('search').hidden, placeholder: q?.placeholder,
  tiles: [...(d?.querySelectorAll('.tile') ?? [])].map(t => ({ name: t.querySelector('.name').textContent,
    href: t.querySelector('a').getAttribute('href'), icon: t.querySelector('img').getAttribute('src') })),
  sitesShown: d ? !d.getElementById('sites').hidden : false, emptyLine: d ? !d.getElementById('empty').hidden : false,
  bg: cs?.backgroundColor, fieldBg: q && w.getComputedStyle(q).backgroundColor,
  windowPane: probe('--surface-raised'), windowSunken: probe('--surface-sunken'),
  address: document.getElementById('ewe-url').value,
  activityStream: !!d?.querySelector('#root, .activity-stream, body.activity-stream') };
"""


def main():
    binary, out = sys.argv[1], sys.argv[2]
    variant = sys.argv[3] if len(sys.argv) > 3 else "dark"
    other = "light" if variant == "dark" else "dark"
    os.makedirs(out, exist_ok=True)
    tmp = tempfile.mkdtemp(prefix="ewe-home-")
    tokens = os.path.join(tmp, "theme-tokens.json")
    shutil.copy(os.path.join(SPIKE, f"tokens-{variant}.json"), tokens)
    asked = []

    class Site(http.server.BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def do_GET(self):
            u = urllib.parse.urlparse(self.path)
            q = urllib.parse.parse_qs(u.query)
            if u.path == "/suggest":
                # an OpenSearch suggestion answer: [term, [suggestions]]
                term = q.get("q", [""])[0]
                asked.append(term)
                body = json.dumps([term, [term + " recipes", term + " near me", term + " meaning"]]).encode()
                ctype = "application/x-suggestions+json"
            elif u.path == "/search":
                body = f"<title>Results for {q.get('q', [''])[0]}</title><h1>results</h1>".encode()
                ctype = "text/html"
            else:
                name = u.path.strip("/") or "home"
                body = f"<title>Site {name}</title><h1>{name}</h1>".encode()
                ctype = "text/html"
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Site)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_address[1]}"
    res, ok = {}, {}
    prefs = {"ewe.core.path": CORE, "browser.search.suggest.enabled": True, "browser.urlbar.suggest.searches": True}
    try:
        with Browser(binary, headless=True, prefs=prefs, env={"EWE_THEME_TOKENS": tokens}) as b:

            def js(script, *args):
                return b.chrome(script, *args)

            def js_async(script, *args):
                return b.chrome_async("const done = arguments[arguments.length - 1];\n" + script, *args)

            def load(url):
                js("gBrowser.selectedBrowser.loadURI(Services.io.newURI(arguments[0]), "
                   "{ triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });", url)
                for _ in range(40):
                    time.sleep(0.25)
                    if js("return gBrowser.selectedBrowser.currentURI.spec") == url and \
                            js("return gBrowser.selectedBrowser.contentDocument?.readyState") == "complete":
                        break
                time.sleep(0.8)

            def shot(name):
                js("document.documentElement.removeAttribute('remotecontrol');")
                time.sleep(0.4)
                b.screenshot(os.path.join(out, f"{name}.png"))

            def state():
                return js(PAGE_STATE)

            for _ in range(60):
                if js("return !!document.getElementById('ewe-top') && document.documentElement.getAttribute('ewe-variant')"):
                    break
                time.sleep(0.5)

            # a local engine as the default: its suggestions answer here
            res["engine"] = js_async("""(async () => {
              const { SearchService } = ChromeUtils.importESModule("moz-src:///toolkit/components/search/SearchService.sys.mjs");
              await SearchService.init();
              const e = await SearchService.addUserEngine({ name: "Local", url: arguments[0] + "/search?q={searchTerms}",
                suggestUrl: arguments[0] + "/suggest?q={searchTerms}" });
              await SearchService.setDefault(e, SearchService.CHANGE_REASON.UNKNOWN);
              done((await SearchService.getDefault()).name);
            })().catch(e => done("error: " + e));""", base)

            # 1. nothing visited yet: the field, and a line where the sites go
            load("about:home")
            s = res["fresh"] = state()
            ok["home_is_ewes"] = s["uri"] == "about:home" and s["title"] == "New tab" and s["field"] and not s["activityStream"]
            ok["in_parent_process"] = s["remote"] is False
            ok["address_stays_blank"] = s["address"] == ""
            ok["empty_says_so"] = s["emptyLine"] and not s["sitesShown"]
            ok["names_the_engine"] = s["placeholder"] == f"Search with {res['engine']} or enter address"
            ok["ewe_tokens"] = s["bg"] == s["windowPane"] and s["fieldBg"] == s["windowSunken"]
            shot(f"1-home-empty-{variant}")

            # 2. visit some sites: they become tiles, most visited first
            res["visits"] = js_async("""(async () => {
              const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
              const now = Date.now(), places = [];
              // three hosts (Firefox shows one tile per host); only the first
              // is served (a click on it must load), the rest are history
              const port = new URL(arguments[0]).port;
              const sites = [[`http://127.0.0.1:${port}/mail`, 9], [`http://localhost:${port}/news`, 7], [`http://127.0.0.2:${port}/code`, 5]];
              for (const [url, n] of sites) {
                places.push({ url, title: "Site " + url,
                  visits: Array.from({ length: n }, (_, i) => ({ date: new Date(now - (i + 1) * 3600e3),
                    transition: PlacesUtils.history.TRANSITIONS.TYPED })) });
              }
              await PlacesUtils.history.insertMany(places);
              await Cc["@mozilla.org/places/frecency-recalculator;1"].getService(Ci.nsIObserver)
                .wrappedJSObject.recalculateAnyOutdatedFrecencies();
              done(places.length);
            })().catch(e => done("error: " + e));""", base)
            load("about:newtab")
            s = res["visited"] = state()
            names = [t["name"] for t in s["tiles"]]
            ok["newtab_is_ewes_too"] = s["uri"] == "about:newtab" and s["field"] and s["remote"] is False
            # onePerDomain: one tile for the one host, the most visited page of it
            ok["most_visited_tiles"] = s["sitesShown"] and not s["emptyLine"] and names == ["127.0.0.1", "localhost", "127.0.0.2"] \
                and all(t["icon"] == "page-icon:" + t["href"] for t in s["tiles"])
            shot(f"2-home-sites-{variant}")

            # 3. a tile opens its site in this tab
            first = s["tiles"][0]["href"] if s["tiles"] else None
            js("gBrowser.selectedBrowser.contentDocument.querySelector('.tile a').click();")
            for _ in range(30):
                time.sleep(0.25)
                if js("return gBrowser.selectedBrowser.currentURI.spec") == first:
                    break
            ok["tile_opens_site"] = first is not None and js("return gBrowser.selectedBrowser.currentURI.spec") == first

            # 4. removing a tile keeps it off the page
            load("about:home")
            before = len(state()["tiles"])
            js("gBrowser.selectedBrowser.contentDocument.querySelector('.tile .remove').click();")
            time.sleep(1.0)
            after = state()
            res["removed"] = {"before": before, "after": len(after["tiles"])}
            ok["remove_tile"] = before >= 1 and len(after["tiles"]) == before - 1
            load("about:home")
            ok["removed_stays_removed"] = len(state()["tiles"]) == before - 1

            # 5. suggestions from the engine, Enter on one searches it
            js("""const d = gBrowser.selectedBrowser.contentDocument, q = d.getElementById('q');
                  q.focus(); q.value = 'pho'; q.dispatchEvent(new d.defaultView.InputEvent('input', { bubbles: true }));""")
            rows = []
            for _ in range(30):
                time.sleep(0.2)
                rows = js("return [...gBrowser.selectedBrowser.contentDocument.querySelectorAll('#suggest li')].map(l => l.textContent)")
                if rows:
                    break
            res["suggestions"] = rows
            ok["suggestions"] = rows[:3] == ["pho recipes", "pho near me", "pho meaning"] and "pho" in asked
            shot(f"3-home-suggest-{variant}")
            js("""const d = gBrowser.selectedBrowser.contentDocument, q = d.getElementById('q'), w = d.defaultView;
                  q.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
                  q.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));""")
            for _ in range(30):
                time.sleep(0.25)
                if "/search?q=" in js("return gBrowser.selectedBrowser.currentURI.spec"):
                    break
            res["searched"] = js("return gBrowser.selectedBrowser.currentURI.spec")
            ok["search_a_suggestion"] = res["searched"] == base + "/search?q=pho+recipes"

            # 6. Enter on an address goes there; on words, searches
            for typed, want in ((base + "/typed", base + "/typed"), ("two words", base + "/search?q=two+words")):
                load("about:home")
                js("""const d = gBrowser.selectedBrowser.contentDocument, q = d.getElementById('q'), w = d.defaultView;
                      q.value = arguments[0]; q.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));""", typed)
                for _ in range(30):
                    time.sleep(0.25)
                    if js("return gBrowser.selectedBrowser.currentURI.spec") == want:
                        break
                ok[f"enter_{'address' if typed.startswith('http') else 'words'}"] = \
                    js("return gBrowser.selectedBrowser.currentURI.spec") == want

            # 7. Settings → Home decides: no Shortcuts, no Web Search
            load("about:home")
            js("Services.prefs.setBoolPref('browser.newtabpage.activity-stream.feeds.topsites', false);"
               "Services.prefs.setBoolPref('browser.newtabpage.activity-stream.showSearch', false);")
            time.sleep(0.8)
            s = state()
            ok["settings_hide_both"] = not s["field"] and not s["sitesShown"] and not s["emptyLine"]
            js("Services.prefs.clearUserPref('browser.newtabpage.activity-stream.feeds.topsites');"
               "Services.prefs.clearUserPref('browser.newtabpage.activity-stream.showSearch');")
            time.sleep(0.8)
            ok["settings_show_again"] = state()["field"]

            # 8. ewe's theme changes while it is open: the page follows
            shutil.copy(os.path.join(SPIKE, f"tokens-{other}.json"), tokens + ".new")
            os.replace(tokens + ".new", tokens)
            for _ in range(40):
                if js("return document.documentElement.getAttribute('ewe-variant')") == other:
                    break
                time.sleep(0.25)
            time.sleep(1.0)
            s2 = res["after_change"] = state()
            ok["follows_theme_live"] = s2["bg"] == s2["windowPane"] and s2["bg"] != s["bg"]
            shot(f"4-home-{other}")
    finally:
        server.shutdown()
        shutil.rmtree(tmp, ignore_errors=True)
    res["verdict"] = ok
    res["pass"] = all(ok.values())
    print(json.dumps(res, indent=1))
    sys.exit(0 if res["pass"] else 1)


if __name__ == "__main__":
    main()
