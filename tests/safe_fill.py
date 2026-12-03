# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.
"""Safe slice 1 (logins): the inline list and the fill, end to end, against a
fake Safe daemon (never the owner's Safe).

    python3 tests/safe_fill.py <browser binary>

The page script is ewe-browser's preload/safe, ported unchanged; the list is
EweSafeList; the secret comes through ewe-browser-core. Checks:
  - a click into the password field opens the list with this site's logins
    only (not another site's);
  - ArrowDown + Enter in the field fill the first row's username and password;
  - exactly one `reveal`, for the picked login and field;
  - a locked Safe shows "Unlock Safe" instead of logins.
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
STATE = {"locked": False}
SECRETS = {"top-1": "correct horse battery", "top-2": "second secret"}


def fake_safe(path, logins):
    srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    srv.bind(path)
    srv.listen(8)

    def client(c):
        f = c.makefile("rwb")
        for line in f:
            req = json.loads(line)
            verb, args = req.get("verb"), req.get("args") or {}
            CALLS.append({"verb": verb, "args": {k: v for k, v in args.items() if k != "password"}})
            if verb == "status":
                rep = {"ok": True, "set_up": True, "locked": STATE["locked"], "items": len(logins)}
            elif STATE["locked"]:
                rep = {"ok": False, "error": "locked", "message": "Safe is locked."}
            elif verb == "list":
                rep = {"ok": True, "items": logins}
            elif verb == "reveal" and args.get("id") in SECRETS:
                rep = {"ok": True, "value": SECRETS[args["id"]]}
            else:
                rep = {"ok": False, "error": "bad-request"}
            rep.update({"v": 1, "id": req["id"]})
            f.write((json.dumps(rep) + "\n").encode())
            f.flush()
        c.close()

    def loop():
        while True:
            c, _ = srv.accept()
            threading.Thread(target=client, args=(c,), daemon=True).start()

    threading.Thread(target=loop, daemon=True).start()


def page_server():
    class H(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def do_GET(self):
            body = (b"<!doctype html><title>sign in</title><form action=/next>"
                    b"<input id=u name=user autocomplete=username>"
                    b"<input id=p name=pw type=password autocomplete=current-password>"
                    b"<button>Sign in</button></form>")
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
    tmp = tempfile.mkdtemp(prefix="ewe-fill-")
    sock = os.path.join(tmp, "safe.sock")
    port = page_server()
    origin = f"http://127.0.0.1:{port}"
    fake_safe(sock, [
        {"id": "top-1", "kind": "login", "title": "Sign-in test", "username": "sam", "urls": [origin + "/"]},
        {"id": "top-2", "kind": "login", "title": "Second account", "username": "kim", "urls": [origin + "/"]},
        {"id": "other", "kind": "login", "title": "Elsewhere", "username": "x", "urls": ["https://example.com/"]},
    ])
    prefs = {"ewe.core.path": os.path.join(REPO, "rust/target/release/ewe-browser-core")}
    res = {}
    with Browser(binary, headless=True, prefs=prefs, env={"EWE_SAFE_SOCKET": sock}) as b:
        time.sleep(2)
        b.navigate(origin + "/")
        time.sleep(1)

        def elem(css):
            e = b.send("WebDriver:FindElement", {"using": "css selector", "value": css})
            return list(e.values())[0]

        def panel():
            return b.chrome("""const p = document.getElementById('ewe-safe-list');
              return p ? { state: p.state, rows: [...p.querySelectorAll('.ewe-safe-row')].map(r => r.textContent.trim()) } : null;""")

        def wait_panel(state, timeout=6):
            end = time.time() + timeout
            while time.time() < end:
                p = panel()
                if p and p["state"] == state:
                    return p
                time.sleep(0.2)
            return panel()

        def real_click(css):
            # WebDriver pointer actions: pointerdown/mousedown/focus/pointerup,
            # like a real mouse (Marionette's ElementClick sends no pointerdown,
            # and the page script only opens the list after a real press)
            b.context("content")
            ref = b.send("WebDriver:FindElement", {"using": "css selector", "value": css})
            b.send("WebDriver:PerformActions", {"actions": [{"type": "pointer", "id": "mouse",
                "parameters": {"pointerType": "mouse"}, "actions": [
                    {"type": "pointerMove", "origin": ref, "x": 0, "y": 0},
                    {"type": "pointerDown", "button": 0}, {"type": "pointerUp", "button": 0}]}]})
            b.send("WebDriver:ReleaseActions", {})

        real_click("#p")
        res["list"] = wait_panel("open")
        b.context("content")
        b.send("WebDriver:ElementSendKeys", {"id": elem("#p"), "text": ""})  # ArrowDown
        time.sleep(0.4)
        b.send("WebDriver:ElementSendKeys", {"id": elem("#p"), "text": ""})  # Enter
        time.sleep(1.5)
        res["filled"] = b.content("return { u: document.getElementById('u').value, p: document.getElementById('p').value };")
        res["after_fill"] = panel()
        # locked: the list offers Unlock Safe
        STATE["locked"] = True
        b.navigate(origin + "/?again")
        time.sleep(1)
        real_click("#p")
        res["locked_list"] = wait_panel("open")
    reveals = [c for c in CALLS if c["verb"] == "reveal"]
    res["reveals"] = reveals
    rows = (res.get("list") or {}).get("rows", [])
    res["verdict"] = {
        "list_opens_on_click": (res.get("list") or {}).get("state") == "open",
        "only_this_sites_logins": any("Sign-in test" in r for r in rows) and not any("Elsewhere" in r for r in rows),
        # logins of the same host sort by username (as in ewe-browser): kim, then sam
        "first_row_is_kim": rows[:1] == ["Second accountkim"],
        "filled": res.get("filled") == {"u": "kim", "p": SECRETS["top-2"]},
        "one_reveal_for_the_pick": reveals == [{"verb": "reveal", "args": {"id": "top-2", "field": "password"}}],
        "closed_after_fill": (res.get("after_fill") or {}).get("state") == "closed",
        "locked_offers_unlock": any("Unlock Safe" in r for r in (res.get("locked_list") or {}).get("rows", [])),
    }
    print(json.dumps(res, indent=1))


if __name__ == "__main__":
    main()
