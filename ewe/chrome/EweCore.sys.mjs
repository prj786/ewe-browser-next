/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The link to ewe-web-core, the Rust sidecar (RFC-013 §6.2): one per app,
 * spoken to in JSON lines. Requests get a promise; events (`theme`,
 * `account`, …) go to whoever listens for them with `on`.
 *
 * Rust owns state and I/O; the chrome modules own pixels.
 */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  Subprocess: "resource://gre/modules/Subprocess.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

export const EweCore = {
  proc: null,
  // the last value of each event, for whoever starts listening late
  theme: null,
  // who is signed in to ewe: { name, email, server }, or null (ewe Sync's own
  // file, read and watched by the sidecar)
  account: null,
  nextId: 1,
  pending: new Map(),
  listeners: new Map(), // event name -> [fn]
  restarts: 0,
  /** called each time the sidecar (re)starts */
  onStart: null,

  path() {
    const pref = Services.prefs.getStringPref("ewe.core.path", "");
    if (pref) {
      return pref;
    }
    const file = Services.dirsvc.get("GreD", Ci.nsIFile);
    file.append("ewe-web-core");
    return file.path;
  },

  /** Listen for an event of the sidecar's (`msg` is the whole line). */
  on(event, fn) {
    const list = this.listeners.get(event) ?? [];
    list.push(fn);
    this.listeners.set(event, list);
  },

  async start() {
    let proc;
    try {
      proc = await lazy.Subprocess.call({
        command: this.path(),
        arguments: [],
        stderr: "stdout",
      });
    } catch (e) {
      console.error("ewe: ewe-web-core did not start", e);
      return;
    }
    this.proc = proc;
    try {
      this.onStart?.();
    } catch (e) {
      console.error("ewe: core start hook", e);
    }
    let buf = "";
    for (;;) {
      const chunk = await proc.stdout.readString();
      if (!chunk) {
        break;
      }
      buf += chunk;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (line.startsWith("{")) {
          try {
            this.onMessage(JSON.parse(line));
          } catch (e) {
            console.error("ewe: bad line from the core", e);
          }
        }
      }
    }
    this.proc = null;
    for (const { reject } of this.pending.values()) {
      reject(new Error("ewe-web-core stopped"));
    }
    this.pending.clear();
    // §6.9: the browser keeps browsing; the core comes back with back-off
    if (!Services.startup.shuttingDown && this.restarts < 5) {
      lazy.setTimeout(() => this.start(), 1000 * 2 ** this.restarts++);
    }
  },

  request(op, args = {}) {
    if (!this.proc) {
      return Promise.reject(new Error("ewe-web-core is not running"));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.proc.stdin.write(JSON.stringify({ id, op, args }) + "\n");
    });
  },

  onMessage(msg) {
    if (msg.event) {
      if (msg.event === "theme") {
        this.theme = msg.theme;
      } else if (msg.event === "account") {
        this.account = msg.account ?? null;
      }
      for (const fn of this.listeners.get(msg.event) ?? []) {
        try {
          fn(msg);
        } catch (e) {
          console.error(`ewe: ${msg.event} listener`, e);
        }
      }
      return;
    }
    const waiting = this.pending.get(msg.id);
    if (waiting) {
      this.pending.delete(msg.id);
      if (msg.ok) {
        waiting.resolve(msg.result);
      } else {
        waiting.reject(new Error(msg.error));
      }
    }
  },
};
