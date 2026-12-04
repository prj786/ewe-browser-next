# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.
"""A small Marionette client: start a Gecko browser headless (or on a given
Wayland display) with a throwaway profile, run script in its chrome (the
window around the pages) or content, take screenshots.

Marionette is Firefox's own remote-control protocol (the one geckodriver
speaks). Messages are `<length>:<json>`; a command is
`[0, id, name, params]`, a reply `[1, id, error, result]`.

    from marionette import Browser
    with Browser(binary, headless=True, prefs={...}) as b:
        b.chrome("return document.title")
        b.screenshot("shot.png")
"""

import base64
import json
import os
import shutil
import socket
import subprocess
import tempfile
import time

BASE_PREFS = {
    "marionette.port": 0,  # replaced by a free port
    "browser.shell.checkDefaultBrowser": False,
    "browser.startup.homepage_override.mstone": "ignore",
    "browser.aboutwelcome.enabled": False,
    "datareporting.policy.dataSubmissionEnabled": False,
    "toolkit.telemetry.reportingpolicy.firstRun": False,
    "browser.tabs.warnOnClose": False,
    "browser.warnOnQuit": False,
    "app.update.disabledForTesting": True,
}


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def pref_line(name, value):
    return f"user_pref({json.dumps(name)}, {json.dumps(value)});\n"


class Browser:
    def __init__(self, binary, headless=True, prefs=None, size=(1440, 900), env=None, args=(), profile=None):
        self.binary = binary
        self.headless = headless
        self.size = size
        self.port = free_port()
        self.own_profile = profile is None
        self.profile = profile or tempfile.mkdtemp(prefix="ewe-mn-")
        all_prefs = dict(BASE_PREFS, **(prefs or {}))
        all_prefs["marionette.port"] = self.port
        with open(os.path.join(self.profile, "user.js"), "a") as f:
            for k, v in all_prefs.items():
                f.write(pref_line(k, v))
        # chrome-context scripts need the explicit opt-in (test profiles only)
        self.env = dict(os.environ, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS="1", **(env or {}))
        # nobody is signed in to ewe unless a test says who: the sidecar reads
        # this instead of the person's own ~/.config/ewe/cloud.json, so no
        # test shows (or shoots) a real name
        self.env.setdefault("EWE_ACCOUNT_FILE", os.path.join(self.profile, "no-ewe-account.json"))
        # no ewe Remote unless a test brings its own stand-in: the person's
        # real ewe-remote is never run (it opens real SSH tunnels), and the
        # + button stays a plain "new workspace" in the other tests
        self.env.setdefault("EWE_REMOTE_BIN", os.path.join(self.profile, "no-ewe-remote"))
        self.args = list(args)
        self.proc = None
        self.sock = None
        self.next_id = 0

    # -- process ---------------------------------------------------------
    def __enter__(self):
        cmd = [self.binary, "--marionette", "--no-remote", "--profile", self.profile,
               f"--window-size={self.size[0]},{self.size[1]}", *self.args]
        if self.headless:
            cmd.insert(1, "--headless")
        # EWE_TEST_LOG=<file>: the browser's own output (with the pref
        # devtools.console.stdout.chrome, its console too) goes there
        log = os.environ.get("EWE_TEST_LOG")
        out = open(log, "ab") if log else subprocess.DEVNULL
        self.proc = subprocess.Popen(cmd, env=self.env, stdout=out, stderr=out if log else subprocess.PIPE)
        deadline = time.time() + 90
        while True:
            try:
                self.sock = socket.create_connection(("127.0.0.1", self.port), timeout=120)
                break
            except OSError:
                if self.proc.poll() is not None:
                    raise RuntimeError("browser exited: " + self.proc.stderr.read().decode()[-2000:])
                if time.time() > deadline:
                    raise RuntimeError("no Marionette port")
                time.sleep(0.25)
        self._read()  # handshake
        self.send("WebDriver:NewSession", {"capabilities": {"alwaysMatch": {"acceptInsecureCerts": True}}})
        return self

    def __exit__(self, *exc):
        try:
            self.send("Marionette:Quit", {"flags": ["eForceQuit"]})
        except Exception:
            pass
        if self.proc:
            try:
                self.proc.wait(timeout=20)
            except subprocess.TimeoutExpired:
                self.proc.kill()
        if self.own_profile:
            shutil.rmtree(self.profile, ignore_errors=True)

    # -- wire ------------------------------------------------------------
    def _read(self):
        buf = b""
        while b":" not in buf:
            buf += self.sock.recv(1)
        n, rest = buf.split(b":", 1)
        n = int(n)
        while len(rest) < n:
            rest += self.sock.recv(n - len(rest))
        return json.loads(rest)

    def send(self, name, params=None):
        self.next_id += 1
        msg = json.dumps([0, self.next_id, name, params or {}]).encode()
        self.sock.sendall(str(len(msg)).encode() + b":" + msg)
        while True:
            reply = self._read()
            if reply[0] == 1 and reply[1] == self.next_id:
                if reply[2]:
                    raise RuntimeError(f"{name}: {reply[2].get('error')}: {reply[2].get('message')}")
                res = reply[3]
                return res.get("value", res) if isinstance(res, dict) else res

    # -- helpers ---------------------------------------------------------
    def context(self, which):
        self.send("Marionette:SetContext", {"value": which})

    def chrome(self, script, *args):
        """Run script in the browser window's chrome (privileged)."""
        self.context("chrome")
        return self.send("WebDriver:ExecuteScript", {"script": script, "args": list(args)})

    def chrome_async(self, script, *args, timeout=30000):
        self.context("chrome")
        return self.send("WebDriver:ExecuteAsyncScript",
                         {"script": script, "args": list(args), "scriptTimeout": timeout})

    def content(self, script, *args):
        self.context("content")
        return self.send("WebDriver:ExecuteScript", {"script": script, "args": list(args)})

    def navigate(self, url):
        self.context("content")
        self.send("WebDriver:Navigate", {"url": url})

    def screenshot(self, path):
        """The whole browser window, chrome included."""
        self.context("chrome")
        data = self.send("WebDriver:TakeScreenshot", {"full": False, "hash": False})
        with open(path, "wb") as f:
            f.write(base64.b64decode(data))
        return path
