/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Safe, page side (RFC-013 §6.7). Runs in the content process for an
 * http(s) frame once a person presses, types or focuses something in it, or
 * once the frame shows a password field (the actor's events,
 * EweBrowser.sys.mjs), and starts the Safe page script
 * — ewe-browser's preload/safe, ported unchanged (ewe/page, bundled to
 * page/safe-page.js) — in a sandbox that sees the page through Xrays, the
 * way Firefox runs extension content scripts (and the way Electron's
 * isolated world did). The script only listens for those same events, so
 * starting on the first one loses nothing, and frames nobody touches never
 * pay for it.
 *
 * The page script speaks the same protocol as in Electron: `__eweIpc.invoke`
 * becomes a query to EweSafeParent, and the parent's messages come back as
 * `__eweIpc.on` events. Nothing here decides anything: the parent does.
 */

const PAGE_SCRIPT = "resource://ewe/page/safe-page.js";
const QUERIES = new Set(["ewe:safe-page", "ewe:safe-passkey"]);
const LOGIN_EVENTS = new Set(["DOMFormHasPassword", "DOMInputPasswordAdded", "DOMPossibleUsernameInputAdded"]);

export class EweSafeChild extends JSWindowActorChild {
  #sandbox = null;
  #listeners = new Map();

  handleEvent(event) {
    if (!event.isTrusted) {
      return;
    }
    // the first trusted press, key or focus in this frame; later ones find
    // the script there
    this.#inject();
    // Gecko's own "this page has a password field / a username-first
    // sign-in" (chrome-only events, sent whatever Firefox's own password
    // manager is doing): the script looks for a sign-in form and offers
    // Safe's logins for it, once per page
    if (LOGIN_EVENTS.has(event.type)) {
      try {
        this.#sandbox?.__eweSafeScan?.();
      } catch (e) {
        console.error("ewe Safe: scan", e);
      }
    }
  }

  #inject() {
    if (this.#sandbox) {
      return;
    }
    const win = this.contentWindow;
    const protocol = win?.location?.protocol;
    if (protocol !== "http:" && protocol !== "https:") {
      return;
    }
    const sb = Cu.Sandbox(win.document.nodePrincipal, {
      sandboxPrototype: win,
      wantXrays: true,
      sameZoneAs: win,
      sandboxName: "ewe Safe page script",
    });
    this.#sandbox = sb;
    const ipc = Cu.createObjectIn(sb, { defineAs: "__eweIpc" });
    Cu.exportFunction((channel, data) => this.#invoke(sb, channel, data), ipc, {
      defineAs: "invoke",
    });
    Cu.exportFunction(
      (channel, listener) => {
        const list = this.#listeners.get(channel) ?? [];
        list.push(listener);
        this.#listeners.set(channel, list);
      },
      ipc,
      { defineAs: "on" }
    );
    // passkeys run in the page's own world: next slice (S3)
    Cu.exportFunction(() => {}, ipc, { defineAs: "mainWorld" });
    try {
      Services.scriptloader.loadSubScript(PAGE_SCRIPT, sb);
    } catch (e) {
      console.error("ewe Safe: page script", e);
    }
  }

  #invoke(sb, channel, data) {
    return new sb.Promise((resolve, reject) => {
      if (!QUERIES.has(channel)) {
        reject(new sb.Error("unknown channel"));
        return;
      }
      // plain data only crosses: the page script's objects never reach the parent
      const plain = data === undefined ? null : JSON.parse(JSON.stringify(data));
      this.sendQuery(channel, plain).then(
        reply => resolve(Cu.cloneInto(reply ?? null, sb)),
        e => reject(new sb.Error(String(e?.message ?? e)))
      );
    });
  }

  receiveMessage(msg) {
    if (msg.name === "EweSafe:Open") {
      this.#inject();
      try {
        this.#sandbox?.__eweSafeOpen?.(msg.data?.op ?? "key");
      } catch (e) {
        console.error("ewe Safe: open", e);
      }
      return;
    }
    const sb = this.#sandbox;
    for (const listener of this.#listeners.get(msg.name) ?? []) {
      try {
        listener(null, Cu.cloneInto(msg.data ?? null, sb));
      } catch (e) {
        console.error("ewe Safe: listener", e);
      }
    }
  }

  didDestroy() {
    if (this.#sandbox) {
      Cu.nukeSandbox(this.#sandbox);
      this.#sandbox = null;
    }
    this.#listeners.clear();
  }
}
