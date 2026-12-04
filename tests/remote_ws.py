# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.
"""Remote workspaces (ewe Share, RFC-009): a workspace that browses from
another of your computers. Headless, a throwaway profile, a stand-in
`ewe-remote` (EWE_REMOTE_BIN) and the loopback servers of the Phase 0 spike
(tests/spike_remote.py): a SOCKS5 server for the tunnel, the "far side's
internet", and a trap that every direct lookup lands on.

    python3 tests/remote_ws.py <browser binary> <out dir> [dark|light]

Checks, with screenshots:
  - the + button: a menu with New workspace and "Browse from another
    computer": the paired computer that shares, one that does not (greyed,
    "not sharing"); this computer is not offered
  - picking it: a workspace named after it, in view, its mark a ring, the
    line "Browsing from work-pc" once ewe-remote's tunnel is up
  - its tabs are in the computer's own container; a new tab made there
    (Ctrl T, the command bar, a script's addTab) is too, and loads through
    the tunnel, its host name sent as a name; nothing reaches the trap and
    no remote name is looked up here
  - a link from another app while it is in view opens in the local
    workspace, directly
  - back in Home: its tabs hidden, a new tab there is local
  - the tunnel dies: the failed page asks ewe-remote again (a new port) and
    loads through it
  - ewe-remote refuses: "Can’t reach work-pc" with Try again; nothing
    goes direct
  - after a restart the container is bound before any page loads (fail
    closed), and the workspaces are still there
  - `ewe-web --ewe-remote-workspace work-pc` (ewe's Remote page) opens it
Prints one JSON object; "verdict" holds the pass/fail per check.
"""

import json
import os
import shutil
import stat
import sys
import tempfile
import time
from http.server import ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(__file__))
from marionette import Browser  # noqa: E402
import spike_remote as spike  # noqa: E402

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SPIKE = os.path.expanduser("~/.cache/ewe-browser-next/spike")
CORE = os.path.join(REPO, "rust/target/release/ewe-web-core")
WORK = "a1b2c3d4e5f60718"
NAS = "c0ffee00c0ffee00"
THIS = "e33b23ac59acb608"

# ewe-remote, as ewe ships it: JSON on stdout, exit 0; its answers come from
# files the test writes (the tunnel's port, a refusal), its argv is logged
FAKE = r'''#!/usr/bin/env python3
import json, os, sys
d = os.environ["FAKE_REMOTE_DIR"]
with open(os.path.join(d, "log"), "a") as f:
    f.write(" ".join(sys.argv[1:]) + "\n")
if sys.argv[1:2] == ["status"]:
    print(json.dumps({"ok": True, "this": {"id": "%(this)s", "name": "laptop"}, "computers": [
        {"id": "%(this)s", "name": "laptop", "sharing": False, "online": True, "paired": True},
        {"id": "%(work)s", "name": "work-pc", "sharing": True, "online": True, "paired": True},
        {"id": "%(nas)s", "name": "nas", "sharing": False, "online": True, "paired": True}]}))
elif sys.argv[1:2] == ["tunnel"]:
    if os.path.exists(os.path.join(d, "fail")):
        print(json.dumps({"ok": False, "error": "unreachable", "message": "work-pc is not answering"}))
    else:
        port = open(os.path.join(d, "port")).read().strip()
        print(json.dumps({"ok": True, "id": sys.argv[2], "socks": "127.0.0.1:" + port}))
else:
    print(json.dumps({"ok": False, "error": "usage"}))
''' % {"this": THIS, "work": WORK, "nas": NAS}

STATE = """
const { EweRemote } = ChromeUtils.importESModule('resource://ewe/EweRemote.sys.mjs');
const E = ChromeUtils.importESModule('resource://ewe/EweBrowser.sys.mjs').EweBrowser;
const s = E.workspaces(window), sel = gBrowser.selectedTab;
const line = document.getElementById('ewe-ws-remote');
return {
  list: s.list.map(w => ({ name: w.name, remote: w.remote?.id ?? null })),
  active: s.list.find(w => w.id === s.active)?.name,
  title: document.getElementById('ewe-ws-title')?.textContent,
  line: line && !line.hidden ? line.textContent : null,
  phase: line?.getAttribute('phase') ?? null,
  marks: [...document.querySelectorAll('#ewe-bottom .ewe-ws-dot')].map(d => d.hasAttribute('remote')),
  selected: { ucid: sel.userContextId, computer: EweRemote.computerOf(sel.userContextId), url: sel.linkedBrowser.currentURI.spec,
              title: sel.linkedBrowser.contentTitle, doc: sel.linkedBrowser.documentURI?.spec.slice(0, 40) },
  visible: gBrowser.visibleTabs.filter(t => !t.pinned).map(t => t.userContextId),
};
"""

# the far side's page (the spike's origin) is "remote page", "fetched …" once its script ran
LOADED = lambda s: (s["selected"]["title"] or "") in ("remote page", "fetched origin")  # noqa: E731


def main():
    binary, out = sys.argv[1], sys.argv[2]
    variant = sys.argv[3] if len(sys.argv) > 3 else "dark"
    os.makedirs(out, exist_ok=True)
    tmp = tempfile.mkdtemp(prefix="ewe-remote-ws-")
    tokens = os.path.join(tmp, "theme-tokens.json")
    shutil.copy(os.path.join(SPIKE, f"tokens-{variant}.json"), tokens)
    fake_dir = os.path.join(tmp, "fake")
    os.makedirs(fake_dir)
    fake = os.path.join(fake_dir, "ewe-remote")
    with open(fake, "w") as f:
        f.write(FAKE)
    os.chmod(fake, os.stat(fake).st_mode | stat.S_IEXEC)
    log = os.path.join(fake_dir, "log")

    def tunnels():
        if not os.path.exists(log):
            return []
        return [ln for ln in open(log).read().splitlines() if ln.startswith("tunnel")]

    # the spike's three servers: trap (every direct lookup), origin, SOCKS
    trap = ThreadingHTTPServer(("127.0.0.1", 0), None)
    trap_port = trap.server_address[1]
    trap.RequestHandlerClass = spike.make_handler("trap", trap_port)
    origin = ThreadingHTTPServer(("127.0.0.1", 0), spike.make_handler("origin", trap_port))
    origin_port = spike.serve(origin)
    spike.serve(trap)
    socks = spike.Socks5(("127.0.0.1", 0), spike.make_socks(origin_port))
    socks_port = spike.serve(socks)
    with open(os.path.join(fake_dir, "port"), "w") as f:
        f.write(str(socks_port))

    profile = os.path.join(tmp, "profile")
    os.makedirs(profile)
    prefs = {"ewe.core.path": CORE, "network.dns.native-is-localhost": True,
             "browser.contentblocking.category": "standard", "browser.startup.page": 3}
    env = {"EWE_THEME_TOKENS": tokens, "EWE_REMOTE_BIN": fake, "FAKE_REMOTE_DIR": fake_dir,
           "EWE_ACCOUNT_FILE": os.path.join(tmp, "no-account.json")}
    url = lambda host: f"http://{host}.remote.test:{trap_port}/page"  # noqa: E731
    res, ok = {}, {}
    ucid = None

    def hits(kind):
        with spike.LOCK:
            return [e for e in spike.EVENTS if e["kind"] == kind]

    try:
        with Browser(binary, headless=True, prefs=prefs, env=env, profile=profile) as b:
            b.context("chrome")

            def js(script, *args):
                return b.chrome(script, *args)

            def state():
                return js(STATE)

            def shot(name):
                js("document.documentElement.removeAttribute('remotecontrol');")
                b.screenshot(os.path.join(out, f"{name}-{variant}.png"))

            def wait(cond, secs=10):
                end = time.time() + secs
                while time.time() < end:
                    s = state()
                    if cond(s):
                        return s
                    time.sleep(0.25)
                return state()

            def new_tab(u):
                js("gBrowser.selectedTab = gBrowser.addTab(arguments[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });", u)

            time.sleep(3)
            # 1. the + button's menu
            js("document.querySelector('#ewe-bottom .ewe-ws-add').click();")
            time.sleep(2)
            menu = res["menu"] = js("const m = document.getElementById('ewe-new-ws-menu');"
                                    "return m ? [...m.children].map(i => i.localName === 'menuseparator' ? '—' :"
                                    " [i.getAttribute('label'), i.getAttribute('acceltext') || '', i.getAttribute('disabled') === 'true']) : null;")
            ok["plus_offers_computers"] = bool(menu) and menu[0] == ["New workspace", "", False] \
                and ["work-pc", "", False] in menu and ["nas", "not sharing", True] in menu \
                and not any(isinstance(r, list) and r[0] == "laptop" for r in menu)

            # 2. pick work-pc
            js("const m = document.getElementById('ewe-new-ws-menu');"
               "[...m.children].find(i => i.getAttribute('label') === 'work-pc').doCommand(); m.hidePopup();")
            s2 = res["picked"] = wait(lambda s: s["phase"] == "ready")
            ucid = s2["selected"]["ucid"]
            shot("1-remote-workspace")
            ok["remote_workspace_in_view"] = s2["active"] == "work-pc" and s2["title"] == "work-pc" \
                and s2["line"] == "Browsing from work-pc" and s2["marks"] == [False, True] \
                and s2["selected"]["computer"] == WORK and ucid > 0 and len(tunnels()) >= 1

            # 3. new tabs there (a script's addTab; the command bar's way):
            #    in the container, through the tunnel, names as names
            new_tab(url("site"))
            s3 = res["remote_page"] = wait(LOADED)
            js("openTrustedLinkIn(arguments[0], 'tab');", url("cmdbar"))
            time.sleep(4)
            s3b = res["command_bar_page"] = state()
            socks_hosts = sorted({f'{e["host"]} (atyp {e["atyp"]})' for e in hits("socks")})
            res["socks_hosts"] = socks_hosts
            ok["new_tabs_browse_from_it"] = LOADED(s3) and s3["selected"]["computer"] == WORK and s3b["selected"]["computer"] == WORK \
                and any(h.startswith("site.remote.test") for h in socks_hosts) \
                and any(h.startswith("cmdbar.remote.test") for h in socks_hosts) \
                and all("atyp 3" in h for h in socks_hosts) and not hits("trap")
            shot("2-remote-page")

            # 4. a link from another app: the local workspace, directly
            js("""window.browserDOMWindow.openURI(Services.io.newURI(arguments[0]), null,
                    Ci.nsIBrowserDOMWindow.OPEN_NEWTAB, Ci.nsIBrowserDOMWindow.OPEN_EXTERNAL,
                    Services.scriptSecurityManager.getSystemPrincipal());""", url("direct"))
            s4 = res["external_link"] = wait(lambda s: s["active"] == "Home" and "direct" in s["selected"]["url"])
            time.sleep(2)
            ok["links_from_apps_stay_local"] = s4["active"] == "Home" and s4["selected"]["ucid"] == 0 \
                and any(e["host"].startswith("direct.remote.test") for e in hits("trap"))

            # 5. Home: the remote tabs hidden, a new tab there is local
            new_tab("about:blank")
            time.sleep(1)
            s5 = res["home"] = state()
            ok["home_is_local"] = s5["active"] == "Home" and s5["selected"]["ucid"] == 0 and all(u == 0 for u in s5["visible"])

            # 6. the tunnel dies: the next remote page asks for a new one
            socks2 = spike.Socks5(("127.0.0.1", 0), spike.make_socks(origin_port))
            socks2_port = spike.serve(socks2)
            with open(os.path.join(fake_dir, "port"), "w") as f:
                f.write(str(socks2_port))
            socks.shutdown()
            socks.server_close()
            before = len(tunnels())
            trap_before = len(hits("trap"))
            js("const E = ChromeUtils.importESModule('resource://ewe/EweBrowser.sys.mjs').EweBrowser;"
               "const w = E.workspaces(window).list.find(w => w.remote); E.activate(window, w.id);")
            time.sleep(1)
            new_tab(url("after-death"))
            s6 = res["tunnel_died"] = wait(LOADED, 20)
            ok["dead_tunnel_reopened"] = len(tunnels()) > before and s6["phase"] == "ready" and LOADED(s6) \
                and s6["selected"]["computer"] == WORK and len(hits("trap")) == trap_before

            # 7. ewe-remote refuses: the line says so, nothing goes direct
            open(os.path.join(fake_dir, "fail"), "w").close()
            socks2.shutdown()
            socks2.server_close()
            new_tab(url("refused"))
            s7 = res["refused"] = wait(lambda s: s["phase"] == "failed", 20)
            shot("3-cannot-connect")
            retry = res["retry_button"] = js("return document.querySelector('#ewe-ws-remote button')?.textContent ?? null;")
            ok["refusal_said_fail_closed"] = (s7["line"] or "").startswith("Can’t reach work-pc") \
                and retry == "Try again" and len(hits("trap")) == trap_before
            res["local_dns"] = b.chrome_async("""
              const done = arguments[arguments.length - 1];
              const d = Cc['@mozilla.org/network/dashboard;1'].getService(Ci.nsIDashboard);
              d.requestDNSInfo(r => done((r.entries || []).map(e => e.hostname).filter(h => /remote\\.test/.test(h))));""")
            ok["no_remote_names_looked_up_here"] = all(h.startswith("direct.") for h in res["local_dns"])

        # 8. a restart: bound before any page (fail closed), the workspace kept;
        #    ewe-remote hands back a tunnel that does not answer (socks2 is
        #    gone): the workspace says so after one more try, no loop
        os.remove(os.path.join(fake_dir, "fail"))
        calls_before = len(tunnels())
        with Browser(binary, headless=True, prefs=prefs, env=env, profile=profile) as b:
            b.context("chrome")
            time.sleep(4)
            again = res["restart"] = b.chrome("""
              const { EweRemote } = ChromeUtils.importESModule('resource://ewe/EweRemote.sys.mjs');
              const E = ChromeUtils.importESModule('resource://ewe/EweBrowser.sys.mjs').EweBrowser;
              return { bound: EweRemote.computerOf(arguments[0]), pref: Services.prefs.getStringPref('ewe.remote.containers', ''),
                       list: E.workspaces(window).list.map(w => w.remote?.id ?? w.name),
                       names: E.workspaces(window).list.map(w => w.name) };""", ucid)
            # (and the workspaces themselves came back: 0.1.0 lost them all on a restart)
            ok["bound_after_restart"] = again["bound"] == WORK and WORK in again["list"] and again["names"] == ["Home", "work-pc"]
            b.chrome("const E = ChromeUtils.importESModule('resource://ewe/EweBrowser.sys.mjs').EweBrowser;"
                     "const w = E.workspaces(window).list.find(w => w.remote); E.activate(window, w.id);"
                     "gBrowser.selectedTab = gBrowser.addTab(arguments[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });",
                     url("again"))
            time.sleep(8)
            res["restart_tunnel_calls"] = len(tunnels()) - calls_before
            res["restart_line"] = b.chrome("const l = document.getElementById('ewe-ws-remote'); return l.hidden ? null : [l.getAttribute('phase'), l.textContent];")
            ok["dead_tunnel_no_loop"] = res["restart_tunnel_calls"] <= 3 and (res["restart_line"] or [None])[0] == "failed"
        # 9. ewe's Remote page ("Browse from"): ewe-web --ewe-remote-workspace
        #    <name>, on a first launch, with a fresh profile
        with Browser(binary, headless=True, prefs=prefs, env=env, args=["--ewe-remote-workspace", "work-pc"]) as b:
            b.context("chrome")
            time.sleep(6)
            cl = res["command_line"] = b.chrome("""const E = ChromeUtils.importESModule('resource://ewe/EweBrowser.sys.mjs').EweBrowser;
              const s = E.workspaces(window); const a = s.list.find(w => w.id === s.active);
              return { active: a?.name, remote: a?.remote?.id ?? null, windows: [...Services.wm.getEnumerator('navigator:browser')].length };""")
            ok["command_line_opens_it"] = cl["active"] == "work-pc" and cl["remote"] == WORK and cl["windows"] == 1
    except Exception as e:  # keep what was seen so far
        res["error"] = str(e)[:800]
    finally:
        for srv in (trap, origin):
            srv.shutdown()
        res["tunnel_calls"] = len(tunnels())
        shutil.rmtree(tmp, ignore_errors=True)
    res["verdict"] = ok
    print(json.dumps(res, indent=1))


if __name__ == "__main__":
    main()
