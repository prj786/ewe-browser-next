# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.
"""Gate G1, logged-out pass: load every site in tests/sites.json and look for
"unsupported browser" walls. A weak signal on purpose: it cannot sign in, and
it runs headless under Marionette (navigator.webdriver is true), so a bot wall
here is not proof of a problem. The owner signing in is the real check.

    python3 tests/sites.py <browser binary> [out.json]
"""

import json
import os
import re
import sys
import time

sys.path.insert(0, os.path.dirname(__file__))
from marionette import Browser  # noqa: E402

WALL = re.compile(
    r"(browser (is )?(not|no longer|isn.t) supported|unsupported browser|"
    r"(update|upgrade) your browser|use (a )?(supported|different|newer) browser|"
    r"switch to (google )?chrome|download (google )?chrome|requires? (google )?chrome|"
    r"browser (version )?is (too )?old)", re.I)
BOT = re.compile(r"(captcha|are you a robot|unusual traffic|verify you are human|access denied)", re.I)


def main():
    binary = sys.argv[1]
    out = sys.argv[2] if len(sys.argv) > 2 else None
    here = os.path.dirname(__file__)
    sites = json.load(open(os.path.join(here, "sites.json")))
    local = os.path.join(here, "sites.local.json")  # personal, git-ignored
    if os.path.exists(local):
        sites.update({k: v for k, v in json.load(open(local)).items() if not k.startswith("_")})
    results = []
    with Browser(binary, headless=True, prefs={"media.eme.enabled": True}) as b:
        b.send("WebDriver:SetTimeouts", {"pageLoad": 45000, "script": 20000})
        for group, items in sites.items():
            if group.startswith("_"):
                continue
            for s in items:
                r = {"group": group, "name": s["name"], "url": s["url"]}
                t0 = time.time()
                try:
                    b.navigate(s["url"])
                except Exception as e:  # a slow page still counts if it rendered
                    r["load_error"] = str(e)[:160]
                time.sleep(4)
                try:
                    info = b.content("""return { url: location.href, title: document.title,
                        text: (document.body ? document.body.innerText : '').slice(0, 20000) };""")
                    r["final"] = info["url"][:120]
                    r["title"] = info["title"][:80]
                    m = WALL.search(info["text"]) or WALL.search(info["title"])
                    r["wall"] = m.group(0) if m else None
                    bm = BOT.search(info["text"])
                    r["bot"] = bm.group(0) if bm else None
                    r["text_chars"] = len(info["text"])
                except Exception as e:
                    r["error"] = str(e)[:160]
                r["seconds"] = round(time.time() - t0, 1)
                results.append(r)
                print(f'{r["group"]:9} {r["name"]:18} wall={r.get("wall")!s:28} bot={r.get("bot")!s:18} '
                      f'title={r.get("title", "")!r:.50}', flush=True)
    if out:
        json.dump(results, open(out, "w"), indent=1)


if __name__ == "__main__":
    main()
