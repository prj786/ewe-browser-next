# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.
"""Gate G3 (RFC-013 §5): the same measurements for every browser, on this
laptop, each in a throwaway profile.

    python3 tests/bench/run.py [--browsers a,b] [--only start,memory,speedometer,jetstream,motionmark,video] [--dry]

Needs the laptop on AC and nobody using it: the browsers open on an empty
workspace that is ON SCREEN (Hyprland does not render hidden workspaces, so
benchmarks there would stall), then the screen goes back. Writes
~/.cache/ewe-browser-next/bench/results-<stamp>.json.

  start     launch → the first page's load event (run 1 = new profile,
            runs 2-5 = same profile)
  memory    PSS of the whole process tree, 45 s after opening 1 / 10 / 30
            real pages (tests/bench/tabs.txt)
  suites    Speedometer 3.1, JetStream 3, MotionMark, served locally
  video     a 4K VP9 clip for 20 s: dropped frames, CPU of the tree
"""

import argparse
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, os.path.dirname(__file__))
import server  # noqa: E402

CACHE = os.path.expanduser("~/.cache/ewe-browser-next")
FF = f"{CACHE}/stock/firefox-root/usr/lib/firefox/firefox"
CR = f"{CACHE}/stock/chromium-root/usr/lib/chromium/chromium"
GK = f"{CACHE}/obj-dev/dist/bin/ewe-browser-next"
EL = "/usr/lib/ewe-browser/ewe-browser"

FF_PREFS = {
    "browser.shell.checkDefaultBrowser": False,
    "browser.startup.homepage_override.mstone": "ignore",
    "browser.aboutwelcome.enabled": False,
    "datareporting.policy.dataSubmissionEnabled": False,
    "toolkit.telemetry.reportingpolicy.firstRun": False,
    "browser.sessionstore.resume_from_crash": False,
    "browser.tabs.warnOnClose": False,
    "browser.startup.page": 0,
}


def gecko_args(profile, urls):
    with open(os.path.join(profile, "user.js"), "w") as f:
        for k, v in FF_PREFS.items():
            f.write(f"user_pref({json.dumps(k)}, {json.dumps(v)});\n")
    return ["--no-remote", "--profile", profile, *urls]


BROWSERS = {
    "ewe-electron": {"bin": EL, "args": lambda p, u: u, "env": lambda p: {"EWE_USER_DATA": p}},
    "firefox": {"bin": FF, "args": gecko_args, "env": lambda p: {}},
    "chromium": {"bin": CR, "env": lambda p: {}, "args": lambda p, u: [
        f"--user-data-dir={p}", "--no-first-run", "--no-default-browser-check",
        "--password-store=basic", "--disable-features=Translate", *u]},
    "ewe-gecko-dev": {"bin": GK, "args": gecko_args, "env": lambda p: {}},
}


def hypr(code):
    subprocess.run(["hyprctl", "dispatch", code], capture_output=True)


def tree(pid):
    kids = {}
    for d in os.listdir("/proc"):
        if d.isdigit():
            try:
                ppid = int(open(f"/proc/{d}/stat").read().rsplit(")", 1)[1].split()[1])
                kids.setdefault(ppid, []).append(int(d))
            except (OSError, ValueError, IndexError):
                pass
    out, todo = [], [pid]
    while todo:
        p = todo.pop()
        out.append(p)
        todo.extend(kids.get(p, []))
    return out


def pss_mb(pid):
    total = 0
    for p in tree(pid):
        try:
            for line in open(f"/proc/{p}/smaps_rollup"):
                if line.startswith("Pss:"):
                    total += int(line.split()[1])
        except OSError:
            pass
    return round(total / 1024)


def cpu_ticks(pid):
    t = 0
    for p in tree(pid):
        try:
            f = open(f"/proc/{p}/stat").read().rsplit(")", 1)[1].split()
            t += int(f[11]) + int(f[12])
        except (OSError, IndexError):
            pass
    return t


HEADLESS = False  # --headless: a mechanics check only; the numbers do not count


class Run:
    def __init__(self, name, urls, profile=None):
        b = BROWSERS[name]
        self.own = profile is None
        self.profile = profile or tempfile.mkdtemp(prefix=f"ewe-bench-{name}-")
        env = dict(os.environ, **b["env"](self.profile))
        extra = ["--headless"] if HEADLESS else []
        self.t0 = time.time()
        self.proc = subprocess.Popen([b["bin"], *extra, *b["args"](self.profile, urls)], env=env,
                                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                     start_new_session=True)

    def stop(self):
        try:
            os.killpg(self.proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        self.proc.wait(timeout=20)
        time.sleep(1)
        if self.own:
            shutil.rmtree(self.profile, ignore_errors=True)


def drain():
    while not server.RESULTS.empty():
        server.RESULTS.get_nowait()


def wait_for(suite, timeout):
    end = time.time() + timeout
    while time.time() < end:
        try:
            r = server.RESULTS.get(timeout=1)
        except Exception:
            continue
        if r.get("suite") in (suite, "jetstream-report" if suite == "jetstream" else None):
            return r
        if r.get("error") and r.get("suite") == suite:
            return r
    return None


def m_start(name, base):
    profile = tempfile.mkdtemp(prefix=f"ewe-bench-{name}-start-")
    times = []
    for i in range(5):
        drain()
        r = Run(name, [f"{base}/__ewe/start"], profile)
        got = wait_for("start", 60)
        times.append(round((got["at"] - r.t0) * 1000) if got else None)
        r.stop()
        time.sleep(2)
    shutil.rmtree(profile, ignore_errors=True)
    warm = sorted(t for t in times[1:] if t)
    return {"first_ms": times[0], "warm_ms": times[1:], "warm_median_ms": warm[len(warm) // 2] if warm else None}


def m_memory(name, tabs):
    out = {}
    for n in (1, 10, 30):
        r = Run(name, tabs[:n])
        time.sleep(45)
        out[f"{n}_tabs_mb"] = pss_mb(r.proc.pid)
        r.stop()
        time.sleep(3)
    return out


def m_suite(name, base, suite, url, timeout):
    drain()
    r = Run(name, [f"{base}{url}"])
    got = wait_for(suite, timeout)
    r.stop()
    return got


def m_video(name, base):
    drain()
    r = Run(name, [f"{base}/__ewe/video"])
    time.sleep(3)
    c0, t0 = cpu_ticks(r.proc.pid), time.time()
    got = wait_for("video", 60)
    c1, t1 = cpu_ticks(r.proc.pid), time.time()
    r.stop()
    hz = os.sysconf("SC_CLK_TCK")
    if got:
        got["cpu_percent_of_one_core"] = round((c1 - c0) / hz / (t1 - t0) * 100)
    return got


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--browsers", default="ewe-electron,firefox,chromium")
    ap.add_argument("--only", default="start,memory,speedometer,jetstream,motionmark,video")
    ap.add_argument("--workspace", default="9")
    ap.add_argument("--dry", action="store_true", help="one short Speedometer suite only")
    ap.add_argument("--headless", action="store_true", help="mechanics check, no windows (not Electron)")
    a = ap.parse_args()
    global HEADLESS
    HEADLESS = a.headless
    port = server.start()
    base = f"http://127.0.0.1:{port}"
    tabs = [l.strip() for l in open(os.path.join(os.path.dirname(__file__), "tabs.txt"))
            if l.strip() and not l.startswith("#")]
    machine = {
        "cpu": open("/proc/cpuinfo").read().split("model name")[1].split(":")[1].split("\n")[0].strip(),
        "monitors": subprocess.run(["hyprctl", "-j", "monitors"], capture_output=True, text=True).stdout,
        "on_ac": open("/sys/class/power_supply/AC/online").read().strip() if os.path.exists("/sys/class/power_supply/AC/online") else None,
        "date": time.strftime("%Y-%m-%d %H:%M"),
    }
    try:
        machine["monitors"] = [{k: m[k] for k in ("name", "width", "height", "refreshRate", "scale")} for m in json.loads(machine["monitors"])]
    except Exception:
        pass
    res = {"machine": machine, "browsers": {}}
    back = json.loads(subprocess.run(["hyprctl", "-j", "activeworkspace"], capture_output=True, text=True).stdout or "{}").get("id", 1)
    if not a.headless:
        hypr(f"hl.dsp.focus({{ workspace = {int(a.workspace)} }})")
    try:
        for name in a.browsers.split(","):
            if not os.path.exists(BROWSERS[name]["bin"]):
                res["browsers"][name] = {"skipped": "binary missing"}
                continue
            out = res["browsers"].setdefault(name, {})
            only = a.only.split(",")
            if a.dry:
                out["start_dry"] = m_start(name, base)
                out["speedometer_dry"] = m_suite(name, base, "speedometer",
                    "/speedometer/?startAutomatically=true&iterationCount=1&suites=TodoMVC-JavaScript-ES5", 300)
                print(name, out, flush=True)
                continue
            if "start" in only:
                out["start"] = m_start(name, base)
            if "memory" in only:
                out["memory"] = m_memory(name, tabs)
            if "speedometer" in only:
                out["speedometer"] = m_suite(name, base, "speedometer", "/speedometer/?startAutomatically=true", 900)
            if "jetstream" in only:
                out["jetstream"] = m_suite(name, base, "jetstream", "/jetstream/?startAutomatically=true&report=true", 1500)
            if "motionmark" in only:
                out["motionmark"] = m_suite(name, base, "motionmark", "/motionmark/", 900)
            if "video" in only and os.path.exists(f"{CACHE}/bench/clip.webm"):
                out["video"] = m_video(name, base)
            print(name, json.dumps(out)[:600], flush=True)
    finally:
        if not a.headless:
            hypr(f"hl.dsp.focus({{ workspace = {int(back)} }})")
    path = f"{CACHE}/bench/results-{time.strftime('%Y%m%d-%H%M')}.json"
    json.dump(res, open(path, "w"), indent=1)
    print(path)


if __name__ == "__main__":
    main()
