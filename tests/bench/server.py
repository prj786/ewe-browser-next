# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.
"""The G3 benchmark server: Speedometer, JetStream and MotionMark served from
local clones (no network noise), each index.html with tests/bench/report.js
injected; /__ewe/start for start-up timing; /__ewe/video for playback.
Results arrive on /__ewe/result (and JetStream's own /report) into a queue."""

import json
import os
import queue
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
BENCH = os.path.expanduser("~/.cache/ewe-browser-next/bench")
SUITES = {"speedometer": "Speedometer", "jetstream": "JetStream", "motionmark": "MotionMark/MotionMark"}
RESULTS = queue.Queue()

START_PAGE = b"""<!doctype html><meta charset=utf-8><title>start</title><h1>start</h1>
<script>addEventListener('load', () => fetch('/__ewe/loaded', {method: 'POST',
  body: JSON.stringify({ sinceOrigin: performance.now(), timeOrigin: performance.timeOrigin })}));</script>"""

VIDEO_PAGE = b"""<!doctype html><meta charset=utf-8><title>video</title>
<video id=v src="/__ewe/clip" autoplay muted loop style="width:100%;height:auto"></video>
<script>const v = document.getElementById('v');
setTimeout(() => { const q = v.getVideoPlaybackQuality();
  fetch('/__ewe/result', {method: 'POST', body: JSON.stringify({ suite: 'video',
    total: q.totalVideoFrames, dropped: q.droppedVideoFrames, w: v.videoWidth, h: v.videoHeight,
    playing: !v.paused, error: v.error && v.error.message }) }); }, 20000);</script>"""


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _send(self, body, ctype="text/html; charset=utf-8"):
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0)
        data = self.rfile.read(n).decode("utf-8", "replace")
        path = urlparse(self.path).path
        if path == "/__ewe/loaded":
            RESULTS.put({"suite": "start", "at": time.time(), **json.loads(data or "{}")})
        elif path in ("/__ewe/result", "/report"):
            try:
                RESULTS.put({"at": time.time(), **json.loads(data)} if path == "/__ewe/result"
                            else {"suite": "jetstream-report", "at": time.time(), "json": json.loads(data)})
            except ValueError:
                RESULTS.put({"suite": "bad", "raw": data[:200]})
        self._send(b"ok", "text/plain")

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/__ewe/start":
            return self._send(START_PAGE)
        if path == "/__ewe/video":
            return self._send(VIDEO_PAGE)
        if path == "/__ewe/report.js":
            return self._send(open(os.path.join(HERE, "report.js"), "rb").read(), "text/javascript")
        if path == "/__ewe/clip":
            self.path = "/clip.webm"
            self.directory = BENCH
            return super().do_GET()
        parts = path.strip("/").split("/", 1)
        suite = parts[0]
        if suite not in SUITES:
            self.send_error(404)
            return
        root = os.path.join(BENCH, SUITES[suite])
        rest = parts[1] if len(parts) > 1 else ""
        if rest in ("", "index.html"):
            html = open(os.path.join(root, "index.html"), "rb").read()
            tag = f'<script src="/__ewe/report.js" data-suite="{suite}"></script>'.encode()
            html = html.replace(b"</body>", tag + b"</body>") if b"</body>" in html else html + tag
            return self._send(html)
        self.directory = root
        self.path = "/" + rest
        return super().do_GET()

    def translate_path(self, path):
        # SimpleHTTPRequestHandler resolves against self.directory
        return super().translate_path(path)


def start(port=0):
    srv = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv.server_address[1]
