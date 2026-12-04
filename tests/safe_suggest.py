# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.
"""Safe offering by itself, end to end against a fake Safe daemon: the list
on a sign-in form, a strong password on a sign-up, and the save that follows.

    python3 tests/safe_suggest.py <browser binary>

Two origins (127.0.0.1 has a saved login, localhost has none). Clicks and
typing are real (WebDriver pointer and keys). Checks:
  - a sign-in page of a site Safe has a login for: the list opens by itself
    under the username field, headed "Sign in to … with Safe", without
    taking the focus; picking the login fills both fields
  - a sign-in page of a site Safe knows nothing about: nothing opens
  - Safe locked: on the known site the list says "Unlock Safe" by itself;
    on the other, nothing
  - a sign-up's new-password field: "Use a strong password"; picked, Safe's
    `generate` (20 characters) fills both password fields; sent with a
    username: "Save this login to Safe?" → Save → `add` with that username
  - the same, but the page is left without sending the form: the prompt
    still comes (the draft), with the username typed
  - the person types their own password instead: the draft is dropped (what
    may be saved is theirs, never Safe's)
  - the window never sees a password in a prompt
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
SAFE = {"locked": False}
SECRETS = {"top-1": "old-password"}
GENERATED = "Gen-erated-Pass-0042!"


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
                logged["generated"] = args["password_value"] == GENERATED
            CALLS.append({"verb": verb, "args": logged})
            if verb == "status":
                rep = {"ok": True, "set_up": True, "locked": SAFE["locked"]}
            elif verb == "list":
                rep = {"ok": False, "error": "locked"} if SAFE["locked"] else {"ok": True, "items": logins}
            elif verb == "reveal" and args.get("id") in SECRETS and not SAFE["locked"]:
                rep = {"ok": True, "value": SECRETS[args["id"]]}
            elif verb == "generate":
                rep = {"ok": True, "value": GENERATED, "bits": 120}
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


PAGES = {
    "/login": b"<!doctype html><title>sign in</title><body style='font:16px sans-serif;padding:40px'>"
              b"<h1>Sign in</h1><form action=/welcome method=get>"
              b"<p><input id=u name=user autocomplete=username placeholder=Username></p>"
              b"<p><input id=p name=pw type=password autocomplete=current-password placeholder=Password></p>"
              b"<button id=go>Sign in</button></form>",
    "/signup": b"<!doctype html><title>sign up</title><body style='font:16px sans-serif;padding:40px'>"
               b"<h1>Create an account</h1><form action=/welcome method=get>"
               b"<p><input id=u name=user autocomplete=username placeholder=Username></p>"
               b"<p><input id=p1 name=pw type=password autocomplete=new-password placeholder=Password></p>"
               b"<p><input id=p2 name=pw2 type=password autocomplete=new-password placeholder='Repeat password'></p>"
               b"<button id=go>Create account</button></form>",
    "/welcome": b"<!doctype html><title>welcome</title>signed in",
    "/away": b"<!doctype html><title>away</title>somewhere else",
}


def page_server():
    class H(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def do_GET(self):
            body = PAGES.get(self.path.split("?")[0], PAGES["/away"])
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    s = ThreadingHTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=s.serve_forever, daemon=True).start()
    return s.server_address[1]


LIST = """const p = document.getElementById('ewe-safe-list');
return { state: p ? p.state : null,
         head: p?.querySelector('.ewe-safe-head')?.textContent ?? null,
         rows: p ? [...p.querySelectorAll('.ewe-safe-row')].map(r => r.className.replace('ewe-safe-row ', '') + ':' + r.textContent) : [] };"""

PROMPT = """const p = document.getElementById('ewe-safe-prompt');
const last = ChromeUtils.importESModule('resource://ewe/actors/EweSafeParent.sys.mjs').EweSafe.lastPrompt;
return { last, state: p ? p.state : null, text: p ? p.textContent : null };"""


def main():
    binary = sys.argv[1]
    tmp = tempfile.mkdtemp(prefix="ewe-suggest-")
    sock = os.path.join(tmp, "safe.sock")
    port = page_server()
    known = f"http://127.0.0.1:{port}"
    unknown = f"http://localhost:{port}"
    fake_safe(sock, [{"id": "top-1", "kind": "login", "title": "Sign-in test", "username": "sam", "urls": [known + "/"]}])
    prefs = {"ewe.core.path": os.path.join(REPO, "rust/target/release/ewe-web-core")}
    res, ok = {}, {}
    try:
        with Browser(binary, headless=True, prefs=prefs, env={"EWE_SAFE_SOCKET": sock}) as b:
            time.sleep(3)  # the core starts; Safe marks its sites (high value)

            def chrome(script, *args):
                return b.chrome(script, *args)

            def element(css):
                b.context("content")
                return b.send("WebDriver:FindElement", {"using": "css selector", "value": css})

            def ref(css):
                return list(element(css).values())[0]

            def click(css):
                el = element(css)
                b.send("WebDriver:PerformActions", {"actions": [{"type": "pointer", "id": "mouse",
                    "parameters": {"pointerType": "mouse"}, "actions": [
                        {"type": "pointerMove", "origin": el, "x": 0, "y": 0},
                        {"type": "pointerDown", "button": 0}, {"type": "pointerUp", "button": 0}]}]})
                b.send("WebDriver:ReleaseActions", {})

            def typed(css, text):
                b.context("content")
                b.send("WebDriver:ElementSendKeys", {"id": ref(css), "text": text})

            def page_js(script, *args):
                b.context("content")
                return b.send("WebDriver:ExecuteScript", {"script": script, "args": list(args)})

            def value(css):
                return page_js("return document.querySelector(arguments[0]).value;", css)

            def visit(url, wait=2.5):
                chrome("ChromeUtils.importESModule('resource://ewe/actors/EweSafeParent.sys.mjs').EweSafe.lastPrompt = null;"
                       "document.getElementById('ewe-safe-list')?.hidePopup();")
                b.navigate(url)
                time.sleep(wait)

            def pick(cls):
                chrome("document.getElementById('ewe-safe-list').dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));")
                time.sleep(0.7)  # the click guard
                chrome("document.querySelector('#ewe-safe-list .ewe-safe-row.' + arguments[0]).click();", cls)
                time.sleep(1.5)

            def answer(action):
                chrome("document.getElementById('ewe-safe-prompt').dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));")
                time.sleep(0.7)
                chrome("document.querySelector('#ewe-safe-prompt button[data-action=' + arguments[0] + ']').click();", action)
                time.sleep(1.2)

            # 1. a known site's sign-in page: the list by itself, focus untouched
            visit(known + "/login")
            l1 = res["known_login"] = chrome(LIST)
            res["known_focus"] = page_js("return document.activeElement?.localName;")
            ok["offers_logins_by_itself"] = l1["state"] == "open" and l1["head"] == "Sign in to 127.0.0.1 with Safe" \
                and any(r.startswith("login:") and "sam" in r for r in l1["rows"]) and res["known_focus"] == "body"
            if l1["state"] == "open":
                pick("login")
            res["filled"] = [value("#u"), value("#p") == "old-password"]
            ok["pick_fills"] = res["filled"] == ["sam", True]

            # 2. a site Safe knows nothing about: nothing
            visit(unknown + "/login")
            res["unknown_login"] = chrome(LIST)
            ok["quiet_on_unknown_site"] = res["unknown_login"]["state"] in (None, "closed")

            # 3. locked: Unlock Safe on the known site, nothing elsewhere
            SAFE["locked"] = True
            visit(known + "/login")
            res["locked_known"] = chrome(LIST)
            visit(unknown + "/login")
            res["locked_unknown"] = chrome(LIST)
            SAFE["locked"] = False
            ok["locked_known_site_says_unlock"] = res["locked_known"]["state"] == "open" \
                and [r.split(":")[0] for r in res["locked_known"]["rows"]] == ["unlock"] \
                and res["locked_unknown"]["state"] in (None, "closed")

            # 4. a sign-up: a strong password, then the save
            visit(unknown + "/signup", 1.5)
            click("#p1")
            time.sleep(1.5)
            l4 = res["signup_list"] = chrome(LIST)
            if l4["state"] == "open":
                pick("generate")
            res["generated_fill"] = [value("#p1") == GENERATED, value("#p2") == GENERATED]
            res["generate_calls"] = [c["args"] for c in CALLS if c["verb"] == "generate"]
            CALLS.clear()
            typed("#u", "newsam")
            click("#go")
            time.sleep(2.5)
            p4 = res["signup_prompt"] = chrome(PROMPT)
            if (p4.get("last") or {}).get("promptId"):
                answer("save")
            res["signup_add"] = [c["args"] for c in CALLS if c["verb"] == "add"]
            ok["strong_password_offered"] = l4["state"] == "open" and any(r.startswith("generate:Use a strong password") for r in l4["rows"])
            ok["strong_password_fills_both"] = res["generated_fill"] == [True, True] and res["generate_calls"] == [{"length": 20}]
            last4 = p4.get("last") or {}
            ok["signup_saved"] = last4.get("mode") == "save" and last4.get("username") == "newsam" \
                and len(res["signup_add"]) == 1 and res["signup_add"][0].get("username") == "newsam" and res["signup_add"][0].get("generated")

            # 5. the page left without sending: the draft asks
            visit(unknown + "/signup", 1.5)
            click("#p1")
            time.sleep(1.5)
            if chrome(LIST)["state"] == "open":
                pick("generate")
            typed("#u", "drafted")
            time.sleep(1)
            b.navigate(unknown + "/away")
            time.sleep(2.5)
            p5 = res["draft_prompt"] = chrome(PROMPT)
            last5 = p5.get("last") or {}
            ok["draft_asks_when_left"] = last5.get("mode") == "save" and last5.get("username") == "drafted" and p5.get("state") == "open"
            chrome("document.getElementById('ewe-safe-prompt')?.hidePopup();")

            # 6. their own password instead: no draft prompt
            visit(unknown + "/signup", 1.5)
            click("#p1")
            time.sleep(1.5)
            if chrome(LIST)["state"] == "open":
                pick("generate")
            chrome("ChromeUtils.importESModule('resource://ewe/actors/EweSafeParent.sys.mjs').EweSafe.lastPrompt = null;")
            b.context("content")
            b.send("WebDriver:ElementClear", {"id": ref("#p1")})
            typed("#p1", "my-own-pass")
            time.sleep(1)
            b.navigate(unknown + "/away")
            time.sleep(2.5)
            res["own_password"] = chrome(PROMPT)
            # the page's own capture of what they typed may ask (as for any
            # typed password left unsent); Safe's password is never the one
            CALLS.clear()
            if (res["own_password"].get("last") or {}).get("promptId"):
                answer("save")
            res["own_password_add"] = [c["args"] for c in CALLS if c["verb"] == "add"]
            ok["own_password_not_the_draft"] = all(not a.get("generated") for a in res["own_password_add"])
            shown = json.dumps({k: v for k, v in res.items() if k not in ("filled", "generated_fill")})
            ok["no_password_in_prompts"] = GENERATED not in shown and "old-password" not in shown
    except Exception as e:  # keep what was seen so far
        res["error"] = str(e)[:800]
    res["verdict"] = ok
    print(json.dumps(res, indent=1))


if __name__ == "__main__":
    main()
