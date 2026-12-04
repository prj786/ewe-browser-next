/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Safe, parent side (RFC-013 §6.7). One per http(s) frame. Answers the page
 * script's protocol (ewe-browser's SafePageRequest, unchanged) and hands the
 * inline list to the window's EweSafeList. The origin is always the frame's
 * own document principal, read here: whatever the page says is ignored.
 * Safe itself is reached only through ewe-web-core.
 */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  EweCore: "resource://ewe/EweCore.sys.mjs",
  EweSafeList: "resource://ewe/EweSafeList.sys.mjs",
  EweSafePrompt: "resource://ewe/EweSafePrompt.sys.mjs",
});

// Usernames typed on a username-only step (multi-step sign-ins), kept per
// tab and host for 5 minutes and used only when a later capture has none
// (ewe-browser's SignupMemory). Never sent to a page.
const STEP_MS = 5 * 60_000;
const stepUsernames = new Map(); // `${browserId} ${host}` -> { username, at }

// Firefox's "isolate high-value sites" mode (fission.webContentIsolationStrategy
// = 2, owner 2026-12-03) learns high-value sites from its own password
// manager, which ewe turns off. Safe tells it instead: every site with a Safe
// login, and any site the user starts signing in to. Same permission names
// and the same 30-day life as Firefox's own (dom/ipc/ProcessIsolation.h).
const HIGH_VALUE_DAYS = 30;

function markHighValue(origin, type) {
  try {
    const principal = Services.scriptSecurityManager.createContentPrincipalFromOrigin(origin);
    Services.perms.addFromPrincipal(
      principal,
      type,
      Services.perms.ALLOW_ACTION,
      Services.perms.EXPIRE_TIME,
      Date.now() + HIGH_VALUE_DAYS * 86400e3
    );
    return true;
  } catch {
    return false;
  }
}

// What the page script may do (ewe-browser's SafePageState): fill, the list
// on focus (and by itself on a sign-in form), and captures for the save
// prompt; cards and addresses next.
const PAGE_STATE = { enabled: true, suggest: true, capture: true, cards: false, addresses: false };

export const EweSafe = {
  /** the last list opened (tests read it; never logged) */
  lastOffer: null,
  highValueCount: 0,

  /** Mark every site that has a Safe login (at start, and after Safe changes). */
  async syncHighValue() {
    const r = await lazy.EweCore.request("safe.sites");
    if (!r?.ok) {
      return 0;
    }
    let n = 0;
    for (const origin of r.origins) {
      n += markHighValue(origin, "highValueHasSavedLogin") ? 1 : 0;
    }
    this.highValueCount = n;
    return n;
  },

  markHighValue,

  /** Did Safe have a login for this site the last time it was open? (The
   * high-value mark syncHighValue sets: Safe locked, the list can still say
   * "Unlock Safe" on a site it knows, and stay quiet everywhere else.) */
  knownSite(origin) {
    try {
      const principal = Services.scriptSecurityManager.createContentPrincipalFromOrigin(origin);
      return Services.perms.testExactPermissionFromPrincipal(principal, "highValueHasSavedLogin") === Services.perms.ALLOW_ACTION;
    } catch {
      return false;
    }
  },
};

export class EweSafeParent extends JSWindowActorParent {
  /** The frame's origin right now, or null when it is not an http(s) page. */
  origin() {
    try {
      const principal = this.manager.documentPrincipal;
      if (principal && (principal.schemeIs("http") || principal.schemeIs("https"))) {
        return principal.originNoSuffix;
      }
    } catch {}
    return null;
  }

  /** The <browser> this frame lives in (its window: ownerDocument.defaultView;
   * `ownerGlobal` is undefined here in Firefox 161). */
  browser() {
    return this.browsingContext?.top?.embedderElement ?? null;
  }

  async receiveMessage(msg) {
    const origin = this.origin();
    if (!origin) {
      return null;
    }
    if (msg.name === "ewe:safe-passkey") {
      return { native: true }; // passkeys: next slice (S3); the page keeps its own WebAuthn
    }
    if (msg.name !== "ewe:safe-page") {
      return null;
    }
    const req = msg.data ?? {};
    const list = () => {
      const win = this.browser()?.ownerDocument?.defaultView;
      return win ? lazy.EweSafeList.for(win) : null;
    };
    switch (req.op) {
      case "state":
        return PAGE_STATE;
      case "open":
        if (req.trigger === "click" || req.trigger === "key") {
          markHighValue(origin, "highValueIsLoggedIn"); // a sign-in is starting here
        }
        await list()?.open(this, origin, req);
        return null;
      case "move":
        list()?.move(this, req.rect ?? null);
        return null;
      case "key":
        list()?.key(this, req.key);
        return null;
      case "filter":
        list()?.filter(this, String(req.text ?? ""));
        return null;
      case "blur":
        list()?.blur(this);
        return null;
      case "focus":
        list()?.focus(this);
        return null;
      case "close":
        list()?.close(this);
        return null;
      case "username": {
        const key = `${this.browsingContext.top.browserId} ${new URL(origin).host}`;
        stepUsernames.set(key, { username: String(req.username ?? "").slice(0, 1024), at: Date.now() });
        return null;
      }
      case "submit": {
        // the page's own capture beats the draft of a password Safe made
        const browser = this.browser();
        const win = browser?.ownerDocument?.defaultView;
        if (win) {
          lazy.EweSafePrompt.for(win).dropDraft(browser, origin);
        }
        await this.#capture(origin, req);
        return null;
      }
      case "draft": {
        // the username next to a password Safe made, or "the person typed
        // their own password instead" (keep false)
        const browser = this.browser();
        const win = browser?.ownerDocument?.defaultView;
        if (win) {
          lazy.EweSafePrompt.for(win).draftUsername(browser, origin, String(req.username ?? ""), req.keep !== false);
        }
        return null;
      }
      default:
        // wallet (cards, addresses) arrives with the next slice
        return null;
    }
  }

  /** A submitted login: the core decides and keeps the password; we show the prompt. */
  async #capture(origin, req) {
    const host = new URL(origin).host;
    // "Never for this site" stores the host as the prompt shows it: no port, no www
    if (lazy.EweSafePrompt.neverHosts().includes(new URL(origin).hostname.replace(/^www\./, ""))) {
      return;
    }
    let username = String(req.username ?? "");
    if (!username) {
      const step = stepUsernames.get(`${this.browsingContext.top.browserId} ${host}`);
      if (step && Date.now() - step.at < STEP_MS) {
        username = step.username;
      }
    }
    let prompt;
    try {
      prompt = await lazy.EweCore.request("safe.capture", {
        origin,
        kind: req.kind,
        username,
        password: String(req.password ?? ""),
      });
    } catch {
      return;
    }
    EweSafe.lastPrompt = prompt;
    const browser = this.browser();
    const win = browser?.ownerDocument?.defaultView;
    if (prompt?.promptId && win) {
      lazy.EweSafePrompt.for(win).show(browser, prompt, origin);
    }
  }

  didDestroy() {
    try {
      const win = this.browser()?.ownerDocument?.defaultView;
      if (win) {
        lazy.EweSafeList.for(win).forget(this);
      }
    } catch {}
  }
}
