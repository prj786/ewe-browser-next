/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Safe, parent side (RFC-013 §6.7). The origin is the frame's own document
 * principal, read here in the parent: whatever the page claims is ignored.
 * Asks ewe-browser-core for the logins that fit (summaries, never secrets)
 * and keeps them for the list the window draws. Phase 0 keeps the last offer
 * for tests (`EweSafe.lastOffer`).
 */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  EweBrowser: "resource://ewe/EweBrowser.sys.mjs",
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

export const EweSafe = {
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
};

export class EweSafeParent extends JSWindowActorParent {
  async receiveMessage(msg) {
    if (msg.name !== "EweSafe:Logins") {
      return null;
    }
    const principal = this.manager.documentPrincipal;
    if (!principal || !(principal.schemeIs("http") || principal.schemeIs("https"))) {
      return { count: 0 };
    }
    const origin = principal.originNoSuffix;
    // a real click into a login field: this site is about to be logged in to
    markHighValue(origin, "highValueIsLoggedIn");
    let result;
    try {
      result = await lazy.EweBrowser.core.request("safe.logins", { origin });
    } catch (e) {
      result = { ok: false, error: String(e.message || e), logins: [] };
    }
    EweSafe.lastOffer = {
      origin,
      field: msg.data?.kind,
      ok: !!result.ok,
      error: result.error ?? null,
      logins: result.logins ?? [],
      userContextId: this.manager.browsingContext?.originAttributes?.userContextId ?? 0,
    };
    return { count: EweSafe.lastOffer.logins.length };
  }
}
