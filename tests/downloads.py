# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.
"""ewe Web's downloads (EweDownloads.sys.mjs): the button, its panel, and the
record the dock reads. Headless, a throwaway profile, its own theme file,
its own Downloads folder and record file, a local server that sends files
slowly enough to watch.

    python3 tests/downloads.py <browser binary> <out dir> [dark|light]

Checks, with screenshots (the panel is a popup, which a headless screenshot
does not catch: a copy of its content is drawn into the window for them):
  - no button until there is a download; then it shows in the bottom row
    where the blank was (the workspace marks keep their place), with a ring
    while one runs
  - Firefox's "a download started" opens ewe's panel (not Firefox's, which
    hangs from a toolbar ewe does not have); Firefox's own button is never
    drawn
  - the panel lists each download: name, progress, speed; pause and resume,
    cancel and retry; a finished one has its size and "show in folder"
  - the record for the dock: $EWE_DOWNLOADS_FILE (the real one is
    ~/.config/ewe-web/downloads.json), the Electron browser's format, newest
    first, completed with its whole size and an end time
  - Clear empties the panel and the record; a private window's download is
    never in the record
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

sys.path.insert(0, os.path.dirname(__file__))
from marionette import Browser  # noqa: E402

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SPIKE = os.path.expanduser("~/.cache/ewe-browser-next/spike")
CORE = os.path.join(REPO, "rust/target/release/ewe-web-core")
FIELDS = {"id", "url", "filename", "path", "mime", "received", "total", "speed", "status", "started", "ended"}

STATE = """
const x = document.getElementById('ewe-dl'), p = document.getElementById('ewe-dl-panel');
const r = e => { const b = e.getBoundingClientRect(); return [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)]; };
const bottom = document.getElementById('ewe-bottom');
return { shown: !x.hidden, busy: x.hasAttribute('busy'), indeterminate: x.hasAttribute('indeterminate'),
  done: x.style.getPropertyValue('--ewe-dl-done'), landed: x.hasAttribute('landed'), panel: p.state,
  row: [...bottom.children].filter(e => getComputedStyle(e).display !== 'none').map(e => (e.id || e.className).replace('ewe-btn ', '')),
  button: r(x), marks: r(bottom.querySelector('.ewe-ws-dots')),
  firefoxButton: (() => { const f = document.getElementById('downloads-button'); return f ? getComputedStyle(f).display : 'gone'; })(),
  rows: [...p.querySelectorAll('.row')].map(e => ({ state: e.dataset.state, name: e.querySelector('.name').textContent,
    meta: e.querySelector('.meta').textContent, acts: [...e.querySelectorAll('.acts button')].map(b => b.title) })) };
"""
CLONE = """
document.getElementById('shot-panel')?.remove();
const box = document.querySelector('#ewe-dl-panel .ewe-dl').cloneNode(true);
const wrap = document.createElementNS('http://www.w3.org/1999/xhtml', 'div');
wrap.id = 'shot-panel';
const b = document.getElementById('ewe-dl').getBoundingClientRect();
wrap.style.cssText = `position:fixed; left:${b.left}px; bottom:${innerHeight - b.top + 4}px; z-index:99;
  background: var(--surface-overlay); border-radius: var(--rounded); box-shadow: 0 0 0 1px var(--glass-border), var(--shadow-float);`;
wrap.append(box);
document.documentElement.append(wrap);
"""


def main():
    binary, out = sys.argv[1], sys.argv[2]
    variant = sys.argv[3] if len(sys.argv) > 3 else "dark"
    os.makedirs(out, exist_ok=True)
    tmp = tempfile.mkdtemp(prefix="ewe-dl-")
    tokens = os.path.join(tmp, "theme-tokens.json")
    shutil.copy(os.path.join(SPIKE, f"tokens-{variant}.json"), tokens)
    folder = os.path.join(tmp, "Downloads")
    os.makedirs(folder)
    record = os.path.join(tmp, "record", "downloads.json")
    gate = threading.Event()  # holds the slow file half way, until set

    class Files(http.server.BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def do_GET(self):
            name = self.path.strip("/").split("?")[0]
            size = {"slow.zip": 4_000_000, "private.pdf": 30_000}.get(name, 60_000)
            # resumable (an ETag and byte ranges), so Firefox can pause it
            start = 0
            rng = self.headers.get("Range", "")
            if rng.startswith("bytes=") and rng[6:].split("-")[0].isdigit():
                start = int(rng[6:].split("-")[0])
            self.send_response(206 if start else 200)
            self.send_header("Content-Type", "application/zip" if name.endswith(".zip") else "application/pdf")
            self.send_header("Content-Length", str(size - start))
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("ETag", f'"{name}-1"')
            if start:
                self.send_header("Content-Range", f"bytes {start}-{size - 1}/{size}")
            self.send_header("Content-Disposition", f'attachment; filename="{name}"')
            self.end_headers()
            chunk, sent = b"x" * 100_000, start
            try:
                while sent < size:
                    k = min(len(chunk), size - sent)
                    self.wfile.write(chunk[:k])
                    sent += k
                    if name == "slow.zip":
                        if sent >= size // 2:
                            gate.wait(30)
                        time.sleep(0.05)
            except (BrokenPipeError, ConnectionResetError):
                pass

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Files)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_address[1]}"
    prefs = {"ewe.core.path": CORE, "browser.download.dir": folder, "browser.download.folderList": 2,
             "browser.download.useDownloadDir": True, "browser.download.always_ask_before_handling_new_types": False,
             "browser.download.open_pdf_attachments_inline": False, "pdfjs.disabled": True}
    res, ok = {}, {}
    try:
        with Browser(binary, headless=True, prefs=prefs, env={"EWE_THEME_TOKENS": tokens, "EWE_DOWNLOADS_FILE": record}) as b:

            def js(script, *args):
                return b.chrome(script, *args)

            def get(url, win="window"):
                js(f"{win}.gBrowser.selectedBrowser.loadURI(Services.io.newURI(arguments[0]), "
                   "{ triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });", url)

            def flush():
                b.chrome_async("const done = arguments[arguments.length - 1];"
                               "ChromeUtils.importESModule('resource://ewe/EweDownloads.sys.mjs').EweDownloads.flush().then(() => done(1));")
                with open(record) as f:
                    return json.load(f)

            def shot(name, panel=True):
                js("document.documentElement.removeAttribute('remotecontrol');")
                if panel:
                    js(CLONE)
                time.sleep(0.4)
                b.screenshot(os.path.join(out, f"{name}.png"))
                js("document.getElementById('shot-panel')?.remove();")

            def until(cond, tries=60):
                for _ in range(tries):
                    s = js(STATE)
                    if cond(s):
                        return s
                    time.sleep(0.25)
                return js(STATE)

            for _ in range(60):
                if js("return !!document.getElementById('ewe-top') && document.documentElement.getAttribute('ewe-variant')"):
                    break
                time.sleep(0.5)
            # headless has no active window, so Firefox would only ever
            # "notify": make it the one in front, as a person's window is
            js("window.focus();")

            s = res["before"] = js(STATE)
            ok["no_button_before"] = not s["shown"] and "ewe-btn-space" in s["row"]

            # 1. a slow download: the button, its ring, ewe's panel opening by itself
            get(base + "/slow.zip")
            s = res["running"] = until(lambda s: s["busy"] and s["rows"] and int(s["done"] or 100) < 100)
            ok["button_in_row"] = s["shown"] and s["row"][-2:] == ["ewe-dl", "ewe-ws-add"] and "ewe-btn-space" not in s["row"]
            ok["marks_keep_their_place"] = s["marks"][2] == res["before"]["marks"][2] and s["button"][2] == s["button"][3]
            ok["ring_while_running"] = s["busy"] and not s["indeterminate"] and 0 < 100 - int(s["done"]) < 100
            # Firefox opens its panel for the first download of a batch in the
            # active window; headless may have none, so then it is asked the
            # way Firefox asks (DownloadsPanel.showPanel)
            res["opened_by_itself"] = s["panel"] == "open"
            if s["panel"] != "open":
                js("window.DownloadsPanel.showPanel();")
                time.sleep(0.6)
                s = js(STATE)
            ok["ewe_panel_opens_on_start"] = s["panel"] == "open"
            ok["firefox_button_never_drawn"] = s["firefoxButton"] in ("none", "gone")
            run = s["rows"][0] if s["rows"] else {}
            ok["running_row"] = run.get("name") == "slow.zip" and run.get("state") == "progressing" \
                and " of 4.0 MB" in run.get("meta", "") and run.get("acts") == ["Pause", "Cancel"]
            shot(f"1-downloads-running-{variant}")
            rec = res["record_running"] = flush()
            e = rec["entries"][0] if rec.get("entries") else {}
            ok["record_while_running"] = rec.get("version") == 1 and set(e) == FIELDS and e["status"] == "progressing" \
                and e["filename"] == "slow.zip" and e["total"] == 4_000_000 and 0 < e["received"] < 4_000_000 and e["ended"] is None

            # 2. pause, resume
            js("document.querySelector('#ewe-dl-panel .row .acts button[title=\"Pause\"]').click();")
            s = until(lambda s: s["rows"] and s["rows"][0]["state"] == "paused")
            ok["pause"] = s["rows"][0]["state"] == "paused" and s["rows"][0]["meta"].startswith("Paused") \
                and s["rows"][0]["acts"] == ["Resume", "Cancel"] and flush()["entries"][0]["status"] == "paused"
            gate.set()
            js("document.querySelector('#ewe-dl-panel .row .acts button[title=\"Resume\"]').click();")
            s = res["landed"] = until(lambda s: s["rows"] and s["rows"][0]["state"] == "completed", tries=120)
            ok["resume_and_land"] = s["rows"][0]["state"] == "completed" and not s["busy"] \
                and s["rows"][0]["acts"] == ["Show in folder", "Remove from the list"] and s["rows"][0]["meta"].startswith("4.0 MB")
            slow = os.path.join(folder, "slow.zip")
            ok["file_is_there"] = os.path.exists(slow) and os.path.getsize(slow) == 4_000_000

            # 3. a second, quick one: newest first
            get(base + "/quick.zip")
            s = until(lambda s: len(s["rows"]) == 2 and all(r["state"] == "completed" for r in s["rows"]))
            ok["newest_first"] = [r["name"] for r in s["rows"]] == ["quick.zip", "slow.zip"]
            shot(f"2-downloads-done-{variant}")
            rec = res["record_done"] = flush()
            names = [e["filename"] for e in rec["entries"]]
            done = {e["filename"]: e for e in rec["entries"]}
            ok["record_done"] = names == ["quick.zip", "slow.zip"] and all(
                e["status"] == "completed" and e["received"] == e["total"] and isinstance(e["ended"], (int, float))
                and e["ended"] >= e["started"] and e["speed"] == 0 for e in rec["entries"]) \
                and done["slow.zip"]["total"] == 4_000_000 and done["slow.zip"]["mime"] == "application/zip"

            # 4. cancel and retry
            gate.clear()
            get(base + "/slow.zip?again")
            until(lambda s: s["busy"])
            js("document.querySelector('#ewe-dl-panel .row .acts button[title=\"Cancel\"]').click();")
            s = until(lambda s: s["rows"] and s["rows"][0]["state"] == "cancelled")
            ok["cancel"] = s["rows"][0]["state"] == "cancelled" and s["rows"][0]["meta"] == "Cancelled" \
                and s["rows"][0]["acts"] == ["Try again", "Remove from the list"] and flush()["entries"][0]["status"] == "cancelled"
            gate.set()

            # 5. a private window's download is never in the record
            js("window.eweTestPrivate = OpenBrowserWindow({ private: true });")
            for _ in range(40):
                time.sleep(0.25)
                if js("return !!window.eweTestPrivate?.eweDownloads"):
                    break
            get(base + "/private.pdf", "window.eweTestPrivate")
            time.sleep(2.5)
            priv = js("return [...window.eweTestPrivate.document.querySelectorAll('#ewe-dl-panel .row .name')].map(e => e.textContent)"
                      " .concat(window.eweTestPrivate.eweDownloads.items.map(d => PathUtils.filename(d.target.path)))")
            res["private_window"] = priv
            ok["private_not_in_record"] = "private.pdf" in priv and all(e["filename"] != "private.pdf" for e in flush()["entries"])
            ok["private_not_in_main_panel"] = all(r["name"] != "private.pdf" for r in js(STATE)["rows"])
            js("window.eweTestPrivate.close();")

            # 6. Clear: the panel and the record are empty
            js("window.eweDownloads.open() ;")
            time.sleep(0.4)
            js("document.querySelector('#ewe-dl-panel .head .ewe-text-btn').click();")
            time.sleep(1.0)
            s = res["cleared"] = js(STATE)
            rec = flush()
            ok["clear"] = not s["rows"] and rec["entries"] == [] and not s["shown"]
            shot(f"3-downloads-cleared-{variant}", panel=False)
    finally:
        gate.set()
        server.shutdown()
        shutil.rmtree(tmp, ignore_errors=True)
    res["verdict"] = ok
    res["pass"] = all(ok.values())
    print(json.dumps(res, indent=1))
    sys.exit(0 if res["pass"] else 1)


if __name__ == "__main__":
    main()
