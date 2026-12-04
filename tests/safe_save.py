# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.
"""Safe slice 2 (the save prompt), end to end against a fake Safe daemon.

    python3 tests/safe_save.py <browser binary>

Typing and the submit click are real (WebDriver keys and pointer), as the
page script captures only trusted submits. Checks:
  - a new login → "Save this login to Safe?" → Save → one `add`
    {kind, title: host, url: [origin], username, password_value};
  - the same password again → no prompt;
  - a new password for a saved username → "Update…" → Update → `edit` of
    that login;
  - "Never for this site" → no more prompts there;
  - the prompt the window sees never carries the password.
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
SECRETS = {"top-1": "old-password"}


def fake_safe(path, logins):
    srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    srv.bind(path)
    srv.listen(8)

    def client(c):
        f = c.makefile("rwb")
        for line in f:
            req = json.loads(line)
            verb, args = req.get("verb"), dict(req.get("args") or {})
            logged = {k: v for k, v in args.items() if k != "password_value"}
            if "password_value" in args:
                logged["has_password"] = bool(args["password_value"])
            CALLS.append({"verb": verb, "args": logged})
            if verb == "status":
                rep = {"ok": True, "set_up": True, "locked": False}
            elif verb == "list":
                rep = {"ok": True, "items": logins}
            elif verb == "reveal" and args.get("id") in SECRETS:
                rep = {"ok": True, "value": SECRETS[args["id"]]}
            elif verb in ("add", "edit"):
                rep = {"ok": True, "id": "new-1"}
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
            if self.path.startswith("/next"):
                body = b"<!doctype html><title>welcome</title>signed in"
            else:
                body = (b"<!doctype html><title>sign in</title><form action=/next method=get>"
                        b"<input id=u name=user autocomplete=username>"
                        b"<input id=p name=pw type=password autocomplete=current-password>"
                        b"<button id=go>Sign in</button></form>")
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
    tmp = tempfile.mkdtemp(prefix="ewe-save-")
    sock = os.path.join(tmp, "safe.sock")
    port = page_server()
    origin = f"http://127.0.0.1:{port}"
    fake_safe(sock, [{"id": "top-1", "kind": "login", "title": "Sign-in test", "username": "sam", "urls": [origin + "/"]}])
    prefs = {"ewe.core.path": os.path.join(REPO, "rust/target/release/ewe-web-core")}
    res = {}
    with Browser(binary, headless=True, prefs=prefs, env={"EWE_SAFE_SOCKET": sock}) as b:
        time.sleep(2)

        def element(css):
            # the WebDriver element reference ({"element-6066-…": id})
            b.context("content")
            return b.send("WebDriver:FindElement", {"using": "css selector", "value": css})

        def ref(css):
            return list(element(css).values())[0]

        def sign_in(user, password):
            b.navigate(origin + "/")
            time.sleep(0.8)
            b.chrome("ChromeUtils.importESModule('resource://ewe/actors/EweSafeParent.sys.mjs').EweSafe.lastPrompt = null;")
            b.context("content")
            b.send("WebDriver:ElementSendKeys", {"id": ref("#u"), "text": user})
            b.send("WebDriver:ElementSendKeys", {"id": ref("#p"), "text": password})
            go = element("#go")
            b.send("WebDriver:PerformActions", {"actions": [{"type": "pointer", "id": "mouse",
                "parameters": {"pointerType": "mouse"}, "actions": [
                    {"type": "pointerMove", "origin": go, "x": 0, "y": 0},
                    {"type": "pointerDown", "button": 0}, {"type": "pointerUp", "button": 0}]}]})
            b.send("WebDriver:ReleaseActions", {})
            time.sleep(2.5)
            return b.chrome("""const p = document.getElementById('ewe-safe-prompt');
              const last = ChromeUtils.importESModule('resource://ewe/actors/EweSafeParent.sys.mjs').EweSafe.lastPrompt;
              return { last, state: p ? p.state : null, text: p ? p.textContent : null };""")

        def answer(action):
            b.chrome("""const p = document.getElementById('ewe-safe-prompt');
              p.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));""")
            time.sleep(0.7)  # the click guard
            b.chrome("""document.querySelector('#ewe-safe-prompt button[data-action=' + arguments[0] + ']').click();""", action)
            time.sleep(1.2)

        res["new"] = sign_in("newuser", "fresh-password-1")
        answer("save")
        res["calls_after_save"] = [c for c in CALLS if c["verb"] in ("add", "edit")]
        CALLS.clear()
        res["same"] = sign_in("sam", "old-password")
        res["changed"] = sign_in("sam", "brand-new-password")
        answer("update")
        res["calls_after_update"] = [c for c in CALLS if c["verb"] in ("add", "edit")]
        res["never_prompt"] = sign_in("other", "x-password")
        answer("never")
        CALLS.clear()
        res["after_never"] = sign_in("other2", "y-password")
        res["calls_after_never"] = [c["verb"] for c in CALLS]
        res["never_pref"] = b.chrome("return Services.prefs.getStringPref('ewe.safe.neverSave', '');")
    new_last = (res["new"] or {}).get("last") or {}
    res["verdict"] = {
        "save_prompt": new_last.get("mode") == "save" and (res["new"] or {}).get("state") == "open",
        "add_called": res["calls_after_save"] == [{"verb": "add", "args": {"kind": "login", "title": "127.0.0.1",
                       "url": [origin], "username": "newuser", "has_password": True}}],
        "no_prompt_same_password": ((res["same"] or {}).get("last") or {}).get("mode") == "none",
        "update_prompt": ((res["changed"] or {}).get("last") or {}).get("mode") == "update",
        "edit_called": res["calls_after_update"] == [{"verb": "edit", "args": {"id": "top-1", "has_password": True}}],
        # (Safe still lists the site's logins on its sign-in form, by itself:
        # "never" is about saving, so no capture is decided — nothing revealed)
        "never_stops_prompts": res["after_never"]["last"] is None and "reveal" not in res["calls_after_never"],
        "prompt_has_no_password": "fresh-password-1" not in json.dumps(res["new"]),
    }
    print(json.dumps(res, indent=1))


if __name__ == "__main__":
    main()
