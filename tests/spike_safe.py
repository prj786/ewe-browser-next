# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.
"""Phase 0 Safe spike (RFC-013 §6.7): page actor → parent → ewe-browser-core
→ Safe, with a fake Safe daemon (never the owner's).

    python3 tests/spike_safe.py <browser binary>

Checks: a trusted click into a password field asks for logins; the origin the
parent uses is the frame's own (a cross-origin iframe gets its own logins, not
the top page's); only summaries come back; Firefox's own password manager is
off.
"""

import json
import os
import socket
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(__file__))
from marionette import Browser  # noqa: E402

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CALLS = []


def fake_safe(path, logins):
    srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    srv.bind(path)
    srv.listen(8)

    def client(c):
        f = c.makefile("rwb")
        for line in f:
            req = json.loads(line)
            CALLS.append({"verb": req.get("verb"), "args": req.get("args")})
            if req.get("verb") == "status":
                rep = {"v": 1, "id": req["id"], "ok": True, "set_up": True, "locked": False}
            elif req.get("verb") == "list":
                rep = {"v": 1, "id": req["id"], "ok": True, "items": logins}
            else:
                rep = {"v": 1, "id": req["id"], "ok": False, "error": "bad-request"}
            f.write((json.dumps(rep) + "\n").encode())
            f.flush()
        c.close()

    def loop():
        while True:
            c, _ = srv.accept()
            threading.Thread(target=client, args=(c,), daemon=True).start()

    threading.Thread(target=loop, daemon=True).start()


def page_server(body_fn):
    class H(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def do_GET(self):
            body = body_fn().encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    s = ThreadingHTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=s.serve_forever, daemon=True).start()
    return s.server_address[1]


def main():
    binary = sys.argv[1]
    tmp = tempfile.mkdtemp(prefix="ewe-safe-")
    sock = os.path.join(tmp, "safe.sock")
    frame_port = page_server(lambda: "<!doctype html><form><input id=u autocomplete=username>"
                                     "<input id=p type=password></form>")
    top_port = page_server(lambda: f"""<!doctype html><title>login</title>
<form><input id=u name=user autocomplete=username><input id=p type=password name=pw></form>
<iframe id=f src="http://localhost:{frame_port}/" width=400 height=120></iframe>""")
    logins = [
        {"id": "top-1", "kind": "login", "title": "Top site", "username": "sam",
         "urls": [f"http://127.0.0.1:{top_port}/"], "has_password": True},
        {"id": "frame-1", "kind": "login", "title": "Frame site", "username": "kim",
         "urls": [f"http://localhost:{frame_port}/"], "has_password": True},
        {"id": "other", "kind": "login", "title": "Elsewhere", "username": "x",
         "urls": ["https://example.com/"], "has_password": True},
    ]
    fake_safe(sock, logins)
    prefs = {
        "ewe.core.path": os.path.join(REPO, "rust/target/release/ewe-browser-core"),
    }
    res = {}
    with Browser(binary, headless=True, prefs=prefs, env={"EWE_SAFE_SOCKET": sock}) as b:
        time.sleep(2)
        res["firefox_password_manager"] = b.chrome(
            "return { remember: Services.prefs.getBoolPref('signon.rememberSignons'), "
            "autofill: Services.prefs.getBoolPref('signon.autofillForms') };")
        # Safe's sites are marked high-value at start (isolation strategy 2)
        res["isolation"] = b.chrome("""
          const perm = o => Services.perms.testPermissionFromPrincipal(
            Services.scriptSecurityManager.createContentPrincipalFromOrigin(o), 'highValueHasSavedLogin');
          return { strategy: Services.prefs.getIntPref('fission.webContentIsolationStrategy'),
                   processCount: Services.prefs.getIntPref('dom.ipc.processCount'),
                   top: perm(arguments[0]), frame: perm(arguments[1]), unknown: perm('https://not-in-safe.example') };""",
          f"http://127.0.0.1:{top_port}", f"http://localhost:{frame_port}")
        b.navigate(f"http://127.0.0.1:{top_port}/")
        time.sleep(1)
        res["top_remote_type"] = b.chrome("return gBrowser.selectedBrowser.remoteType;")

        def click(css):
            # a real press (pointer actions): the page script opens the list
            # only after a real pointerdown or Tab, never on script focus
            ref = b.send("WebDriver:FindElement", {"using": "css selector", "value": css})
            b.send("WebDriver:PerformActions", {"actions": [{"type": "pointer", "id": "mouse",
                "parameters": {"pointerType": "mouse"}, "actions": [
                    {"type": "pointerMove", "origin": ref, "x": 0, "y": 0},
                    {"type": "pointerDown", "button": 0}, {"type": "pointerUp", "button": 0}]}]})
            b.send("WebDriver:ReleaseActions", {})

        def offer():
            return b.chrome("""return ChromeUtils.importESModule('resource://ewe/actors/EweSafeParent.sys.mjs').EweSafe.lastOffer;""")

        b.context("content")
        click("#p")
        time.sleep(1.5)
        res["top_field"] = offer()
        # script focus must not ask (only trusted focus counts)
        b.chrome("""ChromeUtils.importESModule('resource://ewe/actors/EweSafeParent.sys.mjs').EweSafe.lastOffer = null;""")
        b.content("document.getElementById('u').focus(); document.getElementById('p').focus();")
        time.sleep(1.0)
        res["script_focus"] = offer()
        # the cross-origin frame gets its own origin
        b.context("content")
        frame = b.send("WebDriver:FindElement", {"using": "css selector", "value": "#f"})
        b.send("WebDriver:SwitchToFrame", {"element": list(frame.values())[0]})
        click("#p")
        time.sleep(1.5)
        b.send("WebDriver:SwitchToParentFrame", {})
        res["frame_field"] = offer()
    res["safe_calls"] = CALLS
    t, s, f = res.get("top_field") or {}, res.get("script_focus"), res.get("frame_field") or {}
    iso = res.get("isolation") or {}
    res["verdict"] = {
        "isolation_strategy_2": iso.get("strategy") == 2,
        "safe_sites_high_value": iso.get("top") == 1 and iso.get("frame") == 1 and iso.get("unknown") == 0,
        "safe_site_isolated": str(res.get("top_remote_type", "")).startswith("webIsolated="),
        "firefox_pm_off": res["firefox_password_manager"] == {"remember": False, "autofill": False},
        "top_gets_its_logins": [x["id"] for x in t.get("logins", [])] == ["top-1"],
        "only_summaries": all(set(x) <= {"id", "title", "username"} for x in t.get("logins", [])),
        "script_focus_ignored": s is None,
        "frame_gets_its_own": f.get("origin", "").startswith("http://localhost:")
                              and [x["id"] for x in f.get("logins", [])] == ["frame-1"],
    }
    print(json.dumps(res, indent=1))


if __name__ == "__main__":
    main()
