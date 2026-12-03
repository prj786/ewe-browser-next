# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.
"""How long real pages take to load, the same way for every browser build.

    python3 tests/bench/pageload.py --config stock=<firefox> --config ewe=<ewe-web>
        [--prefs ewe=prefs.json] [--reps 3] [--pages tests/bench/pages.txt] [--only cold]

Headless, so it can run while the desktop is in use (it opens no window).
Each repetition gives every config a new profile and visits every page twice:
"cold" (nothing cached) and "warm" (the second visit). Configs take turns
page by page, so a slow minute on the network hits them all alike.

Per visit, from the page's own performance timeline (milliseconds from the
start of the navigation): ttfb (first byte), fcp (first contentful paint),
lcp (largest contentful paint), dcl (DOMContentLoaded), load (the load
event); plus the number of requests the page made and the bytes they moved.

Prints a table of medians and writes every sample to
~/.cache/ewe-browser-next/bench/pageload-<stamp>.json.
"""

import argparse
import json
import os
import shutil
import statistics
import sys
import tempfile
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from marionette import Browser  # noqa: E402

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
CACHE = os.path.expanduser("~/.cache/ewe-browser-next")
CORE = os.path.join(REPO, "rust/target/release/ewe-web-core")
METRICS = ("ttfb", "fcp", "lcp", "dcl", "load")

COLLECT = """
const done = arguments[arguments.length - 1];
const n = performance.getEntriesByType('navigation')[0];
if (!n) { done(null); return; }
let lcp = null;
try {
  new PerformanceObserver(list => {
    const e = list.getEntries();
    if (e.length) lcp = e[e.length - 1].startTime;
  }).observe({ type: 'largest-contentful-paint', buffered: true });
} catch (e) {}
setTimeout(() => {
  const res = performance.getEntriesByType('resource');
  done({
    ttfb: n.responseStart, dcl: n.domContentLoadedEventEnd, load: n.loadEventEnd,
    fcp: performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? null,
    lcp, requests: res.length + 1,
    bytes: res.reduce((a, r) => a + (r.transferSize || 0), n.transferSize || 0),
  });
}, 150);
"""


def read_pages(path):
    with open(path) as f:
        return [line.strip() for line in f if line.strip() and not line.startswith("#")]


class Session:
    """One browser of one config, alive for one repetition."""

    def __init__(self, label, binary, prefs):
        self.label = label
        self.tmp = tempfile.mkdtemp(prefix=f"ewe-pl-{label}-")
        env, all_prefs = {}, {"browser.startup.page": 0, "browser.sessionstore.resume_from_crash": False}
        if os.path.basename(binary).startswith("ewe-browser"):
            # the ewe chrome wants its sidecar and a theme file (as the tests give it)
            tokens = os.path.join(self.tmp, "theme-tokens.json")
            shutil.copy(os.path.join(CACHE, "spike/tokens-dark.json"), tokens)
            env["EWE_THEME_TOKENS"] = tokens
            all_prefs["ewe.core.path"] = CORE
        all_prefs.update(prefs)
        self.browser = Browser(binary, headless=True, prefs=all_prefs, env=env)

    def __enter__(self):
        self.browser.__enter__()
        self.browser.send("WebDriver:SetTimeouts", {"pageLoad": 60000, "script": 30000})
        time.sleep(3)  # start-up work is not what is measured
        return self

    def __exit__(self, *exc):
        self.browser.__exit__(*exc)
        shutil.rmtree(self.tmp, ignore_errors=True)

    def visit(self, url):
        b = self.browser
        try:
            b.navigate(url)
        except RuntimeError as e:
            return {"error": str(e)[:120]}
        time.sleep(1.5)  # late paints settle; the timeline keeps what happened
        try:
            b.context("content")
            got = b.send("WebDriver:ExecuteAsyncScript", {"script": COLLECT, "args": []})
        except RuntimeError as e:
            return {"error": str(e)[:120]}
        return got or {"error": "no navigation entry"}


def median(values):
    values = [v for v in values if isinstance(v, (int, float)) and v > 0]
    return statistics.median(values) if values else None


def table(samples, labels, pages, which):
    """Per page, the median of each config's load time; then every metric's
    median over pages (each page counted once, by its own median)."""
    rows = [s for s in samples if s["pass"] == which and "error" not in s]
    per = {(s["config"], s["url"], m): [] for s in rows for m in METRICS + ("requests", "bytes")}
    for s in rows:
        for m in METRICS + ("requests", "bytes"):
            per[(s["config"], s["url"], m)].append(s.get(m))
    out = [f"\n{which}: load event, ms (median of the repetitions)"]
    width = max(len(p) for p in pages)
    out.append("  " + "page".ljust(width) + "".join(l.rjust(12) for l in labels))
    for p in pages:
        cells = [median(per.get((l, p, "load"), [])) for l in labels]
        out.append("  " + p.ljust(width) + "".join((f"{c:.0f}" if c else "-").rjust(12) for c in cells))
    # only pages every config loaded count in the summary
    full = [p for p in pages if all(median(per.get((l, p, "load"), [])) for l in labels)]
    out.append(f"\n{which}: median over {len(full)} pages")
    out.append("  " + "".ljust(10) + "".join(l.rjust(12) for l in labels))
    for m in METRICS + ("requests", "bytes"):
        cells = [median([median(per.get((l, p, m), [])) for p in full]) for l in labels]
        unit = (lambda c: f"{c / 1024:.0f}K") if m == "bytes" else (lambda c: f"{c:.0f}")
        out.append("  " + m.ljust(10) + "".join((unit(c) if c else "-").rjust(12) for c in cells))
    base = [median(per.get((labels[0], p, "load"), [])) for p in full]
    if base:
        out.append(f"  load against {labels[0]} (geometric mean over pages)")
        for l in labels:
            mine = [median(per.get((l, p, "load"), [])) for p in full]
            ratio = statistics.geometric_mean([a / b for a, b in zip(mine, base)])
            out.append(f"    {l}: {ratio * 100:.0f} %")
    return "\n".join(out)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--config", action="append", required=True, metavar="LABEL=BINARY")
    ap.add_argument("--prefs", action="append", default=[], metavar="LABEL=FILE.json")
    ap.add_argument("--reps", type=int, default=3)
    ap.add_argument("--pages", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "pages.txt"))
    ap.add_argument("--only", choices=("cold", "warm"))
    args = ap.parse_args()
    configs = dict(c.split("=", 1) for c in args.config)
    prefs = {label: {} for label in configs}
    for item in args.prefs:
        label, path = item.split("=", 1)
        with open(path) as f:
            prefs[label] = json.load(f)
    pages = read_pages(args.pages)
    labels = list(configs)
    samples = []
    turn = 0
    for rep in range(1, args.reps + 1):
        # start every config's browser first; pages then go config by config
        sessions = []
        try:
            for label in labels:
                s = Session(label, configs[label], prefs[label])
                s.__enter__()
                sessions.append(s)
            for which in ("cold", "warm"):
                if args.only and which != args.only:
                    continue
                for url in pages:
                    # A different config goes first on every page: whoever
                    # goes second finds the system's DNS cache and the site's
                    # CDN warm (measured: a fixed order made the first one
                    # look 47 % slower on repeat visits; rotating, 24 %).
                    turn += 1
                    order = sessions[turn % len(sessions):] + sessions[:turn % len(sessions)]
                    for s in order:
                        got = s.visit(url)
                        samples.append({"config": s.label, "rep": rep, "pass": which, "url": url, **got})
                        print(f"  rep {rep} {which} {s.label:>10} {got.get('load', got.get('error'))!s:>10.10}  {url}",
                              file=sys.stderr, flush=True)
        finally:
            for s in sessions:
                s.__exit__(None, None, None)
    stamp = time.strftime("%Y%m%d-%H%M%S")
    os.makedirs(os.path.join(CACHE, "bench"), exist_ok=True)
    out = os.path.join(CACHE, "bench", f"pageload-{stamp}.json")
    with open(out, "w") as f:
        json.dump({"when": time.strftime("%Y-%m-%dT%H:%M:%S"), "configs": configs, "prefs": prefs,
                   "samples": samples}, f, indent=1)
    for which in ("cold", "warm"):
        if not args.only or which == args.only:
            print(table(samples, labels, pages, which))
    print(f"\nsamples: {out}")


if __name__ == "__main__":
    main()
