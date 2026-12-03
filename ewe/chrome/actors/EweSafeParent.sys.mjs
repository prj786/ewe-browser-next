/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Safe, parent side (RFC-013 §6.7). One per http(s) frame. Answers the page
 * script's protocol (ewe-browser's SafePageRequest, unchanged) and hands the
 * inline list to the window's EweSafeList. The origin is always the frame's
 * own document principal, read here: whatever the page says is ignored.
 * Safe itself is reached only through ewe-browser-core.
 */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  EweBrowser: "resource://ewe/EweBrowser.sys.mjs",
  EweSafeList: "resource://ewe/EweSafeList.sys.mjs",
});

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

// What the page script may do (ewe-browser's SafePageState). Capture
// (save prompts), cards and addresses come with the next slices.
const PAGE_STATE = { enabled: true, suggest: true, capture: false, cards: false, addresses: false };

export const EweSafe = {
  /** the last list opened (tests read it; never logged) */
  lastOffer: null,
  highValueCount: 0,

  /** Mark every site that has a Safe login (at start, and after Safe changes). */
  async syncHighValue() {
    const r = await lazy.EweBrowser.core.request("safe.sites");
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
      default:
        // submit / username / draft (save prompts) and wallet (cards,
        // addresses) arrive with the next slices
        return null;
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
