# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.
"""Phase 0 remote-workspace spike (RFC-013 gate G7): nothing leaks.

    python3 tests/spike_remote.py <browser binary>

Three servers on loopback, written here:
  - SOCKS5: stands in for `ewe-remote tunnel`; logs every request (ATYP and
    host) and connects it to the origin, whatever host it names.
  - origin: the "remote computer's internet": serves the test page.
  - trap: `network.dns.native-is-localhost` makes every DIRECT lookup answer
    127.0.0.1, and every test URL names the trap's port, so any request that
    goes around the tunnel lands here.
The DNS check reads Firefox's own DNS cache: a remote host there means it was
looked up on this computer.
"""

import json
import os
import socket
import socketserver
import struct
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(__file__))
from marionette import Browser  # noqa: E402

EVENTS = []
LOCK = threading.Lock()


def event(kind, **kw):
    with LOCK:
        EVENTS.append(dict(kind=kind, t=round(time.time(), 3), **kw))


def make_handler(role, trap_port):
    class H(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def do_GET(self):
            event(role, host=self.headers.get("Host"), path=self.path)
            if self.path.startswith("/page") and role == "trap":
                # the direct sanity page: no subresources, so everything the
                # trap sees besides this page is a leak
                body, ctype = b"<!doctype html><title>trap page</title><h1 id=ok>TRAP OK</h1>", "text/html"
            elif self.path.startswith("/page"):
                body = f"""<!doctype html><title>remote page</title>
<link rel="icon" href="http://icon.remote.test:{trap_port}/favicon.ico">
<link rel="dns-prefetch" href="//prefetch.remote.test">
<link rel="preconnect" href="http://preconnect.remote.test:{trap_port}">
<h1 id="ok">{role.upper()} OK</h1>
<img src="http://img.remote.test:{trap_port}/img.png">
<script>fetch("http://api.remote.test:{trap_port}/api").then(r => r.text()).then(t => document.title = "fetched " + t)</script>
""".encode()
                ctype = "text/html; charset=utf-8"
            else:
                body, ctype = role.encode(), "text/plain"
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    return H


class Socks5(socketserver.ThreadingTCPServer):
    daemon_threads = True
    allow_reuse_address = True


def make_socks(origin_port):
    class S(socketserver.BaseRequestHandler):
        def handle(self):
            c = self.request
            n = c.recv(2)[1]
            c.recv(n)
            c.sendall(b"\x05\x00")
            ver, cmd, _, atyp = c.recv(4)
            if atyp == 3:
                ln = c.recv(1)[0]
                host = c.recv(ln).decode()
            elif atyp == 1:
                host = socket.inet_ntoa(c.recv(4))
            else:
                host = socket.inet_ntop(socket.AF_INET6, c.recv(16))
            port = struct.unpack("!H", c.recv(2))[0]
            event("socks", atyp=atyp, host=host, port=port)
            up = socket.create_connection(("127.0.0.1", origin_port))
            c.sendall(b"\x05\x00\x00\x01" + socket.inet_aton("0.0.0.0") + b"\x00\x00")

            def pipe(a, b):
                try:
                    while True:
                        d = a.recv(65536)
                        if not d:
                            break
                        b.sendall(d)
                except OSError:
                    pass
                finally:
                    try:
                        b.shutdown(socket.SHUT_WR)
                    except OSError:
                        pass

            t = threading.Thread(target=pipe, args=(up, c), daemon=True)
            t.start()
            pipe(c, up)
            t.join(5)

    return S


def serve(server):
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server.server_address[1]


def main():
    binary = sys.argv[1]
    trap = ThreadingHTTPServer(("127.0.0.1", 0), None)
    trap_port = trap.server_address[1]
    trap.RequestHandlerClass = make_handler("trap", trap_port)
    origin = ThreadingHTTPServer(("127.0.0.1", 0), make_handler("origin", trap_port))
    origin_port = serve(origin)
    serve(trap)
    socks = Socks5(("127.0.0.1", 0), make_socks(origin_port))
    socks_port = serve(socks)

    repo = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    prefs = {
        "network.dns.native-is-localhost": True,
        "browser.contentblocking.category": "standard",
        "ewe.core.path": os.path.join(repo, "rust/target/release/ewe-browser-core"),
    }
    res = {"ports": {"socks": socks_port, "origin": origin_port, "trap": trap_port}}
    remote_url = f"http://site.remote.test:{trap_port}/page"
    with Browser(binary, headless=True, prefs=prefs) as b:
        time.sleep(2)
        ucid = b.chrome("""
          const { EweRemote } = ChromeUtils.importESModule('resource://ewe/EweRemote.sys.mjs');
          const id = EweRemote.bind('work-pc', 'work-pc');
          EweRemote.setTunnel(id, arguments[0]);
          return id;""", socks_port)
        res["userContextId"] = ucid

        def open_in(url, uc):
            b.chrome("""gBrowser.selectedTab = gBrowser.addTab(arguments[0], {
                userContextId: arguments[1],
                triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });""", url, uc)

        def page():
            # the selected tab, read from the window (Marionette's content
            # context stays on the first tab)
            return b.chrome("""const br = gBrowser.selectedBrowser;
              return { title: br.contentTitle, url: br.currentURI.spec,
                       doc: br.documentURI ? br.documentURI.spec.slice(0, 80) : null };""")

        # 1. a remote tab: everything through SOCKS, names sent as names
        open_in(remote_url, ucid)
        time.sleep(5)
        res["remote_page"] = page()
        # 2. localhost in a remote workspace is the far side's
        open_in(f"http://localhost:{trap_port}/page", ucid)
        time.sleep(3)
        res["remote_localhost"] = page()
        # 3. the default workspace goes direct (sanity: the trap does work)
        open_in(f"http://direct.remote.test:{trap_port}/page", 0)
        time.sleep(4)
        res["direct_page"] = page()
        # 4. the tunnel dies: the remote tab fails, nothing goes direct
        b.chrome("""const { EweRemote } = ChromeUtils.importESModule('resource://ewe/EweRemote.sys.mjs');
                    EweRemote.dropTunnel(arguments[0]);""", ucid)
        with LOCK:
            before = len(EVENTS)
        open_in(f"http://after-drop.remote.test:{trap_port}/page", ucid)
        time.sleep(5)
        res["dropped_page"] = page()
        with LOCK:
            res["events_after_drop"] = EVENTS[before:]
        # Firefox's own DNS cache: which names were resolved on THIS computer
        res["local_dns"] = b.chrome_async("""
          const done = arguments[arguments.length - 1];
          const d = Cc['@mozilla.org/network/dashboard;1'].getService(Ci.nsIDashboard);
          d.requestDNSInfo(r => done((r.entries || []).map(e => e.hostname).filter(h => /remote\\.test|localhost/.test(h))));""")

    with LOCK:
        res["socks_hosts"] = sorted({f'{e["host"]} (atyp {e["atyp"]})' for e in EVENTS if e["kind"] == "socks"})
        res["trap_hits"] = [e["host"] + e["path"] for e in EVENTS if e["kind"] == "trap"]
    leaks = [h for h in res["trap_hits"] if not h.startswith("direct.remote.test")]
    dns_leaks = [h for h in res["local_dns"] if h != "direct.remote.test"]
    with LOCK:
        origin_hosts = sorted({e["host"].split(":")[0] for e in EVENTS if e["kind"] == "origin"})
    res["origin_hosts"] = origin_hosts
    res["verdict"] = {
        "remote_loaded": "site.remote.test" in origin_hosts,
        "remote_subresources_via_tunnel": {"img.remote.test", "api.remote.test"} <= set(origin_hosts),
        "remote_localhost_via_tunnel": "localhost" in origin_hosts,
        "names_sent_as_names": all("atyp 3" in h for h in res["socks_hosts"]),
        "direct_sanity": (res["direct_page"] or {}).get("title") == "trap page",
        "no_direct_connection_from_remote": not leaks,
        "no_local_dns_for_remote": not dns_leaks,
        "fail_closed": "neterror" in ((res["dropped_page"] or {}).get("doc") or "") and not res["events_after_drop"],
    }
    res["leaks"] = leaks + [f"dns:{h}" for h in dns_leaks]
    print(json.dumps(res, indent=1))


if __name__ == "__main__":
    main()
