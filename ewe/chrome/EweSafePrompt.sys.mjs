/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * "Save this login to Safe?" (RFC-013 §6.7; ewe-browser's SafePromptCard):
 * one small panel per window, at the top right of the tab that captured the
 * login, shown only while that tab is selected. It holds a prompt id, the
 * host and the username — the password stays in ewe-web-core until the
 * user answers. Save / Update / Unlock and save / Not now / Never for this
 * site; a click counts only after 500 ms and a pointer move (clickjacking).
 *
 * It also keeps each tab's draft: a password Safe made for a sign-up
 * (EweSafeList's "Use a strong password"), held by ewe-web-core. The form
 * being sent drops it (its own capture asks); the page being left, or its
 * tab closed, without that turns the draft into this prompt.
 */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  EweCore: "resource://ewe/EweCore.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
});

const XHTML = "http://www.w3.org/1999/xhtml";
const CLICK_GUARD_MS = 500;
const PROMPT_LIFE_MS = 60_000;
// a page's own capture travels with the navigation it causes: it gets this
// long to drop the draft before the draft asks by itself
const DRAFT_GRACE_MS = 600;
const NEVER_PREF = "ewe.safe.neverSave";
const prompts = new WeakMap();

export function neverHosts() {
  try {
    return JSON.parse(Services.prefs.getStringPref(NEVER_PREF, "[]"));
  } catch {
    return [];
  }
}

function addNever(host) {
  const list = neverHosts().filter(h => h !== host);
  list.push(host);
  Services.prefs.setStringPref(NEVER_PREF, JSON.stringify(list.slice(-500)));
}

function el(doc, tag, attrs = {}, kids = []) {
  const e = doc.createElementNS(XHTML, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== null && v !== undefined && v !== false) {
      e.setAttribute(k, v === true ? "" : v);
    }
  }
  for (const k of kids) {
    e.append(k);
  }
  return e;
}

class SafePrompt {
  constructor(win) {
    this.win = win;
    this.cur = null; // { browser, prompt, origin, shownAt, moved, timer }
    this.drafts = new WeakMap(); // browser -> { draftId, origin }
    const doc = win.document;
    const panel = doc.createXULElement("panel");
    panel.id = "ewe-safe-prompt";
    panel.setAttribute("noautofocus", "true");
    panel.setAttribute("noautohide", "true");
    panel.setAttribute("level", "parent");
    this.box = el(doc, "div", { class: "ewe-safe-prompt", role: "dialog" });
    panel.append(this.box);
    panel.addEventListener("mousemove", () => this.cur && (this.cur.moved = true));
    this.box.addEventListener("click", e => this.#click(e));
    doc.getElementById("mainPopupSet").append(panel);
    this.panel = panel;
    win.gBrowser.tabContainer.addEventListener("TabSelect", () => this.#follow());
    // a page with a draft is left (not a same-document change): ask
    win.gBrowser.addTabsProgressListener({
      onLocationChange: (browser, webProgress, request, location, flags) => {
        if (!webProgress?.isTopLevel || flags & Ci.nsIWebProgressListener.LOCATION_CHANGE_SAME_DOCUMENT) {
          return;
        }
        if (this.drafts.has(browser)) {
          lazy.setTimeout(() => this.#flushDraft(browser), DRAFT_GRACE_MS);
        }
      },
    });
    win.gBrowser.tabContainer.addEventListener("TabClose", e => {
      const browser = e.target.linkedBrowser;
      if (browser && this.drafts.has(browser)) {
        this.#flushDraft(browser, true);
      }
    });
  }

  /* ---- drafts (a password Safe made for a sign-up) ------------------ */

  trackDraft(browser, draftId, origin) {
    const old = this.drafts.get(browser);
    if (old && old.draftId !== draftId) {
      lazy.EweCore.request("safe.draft_drop", { draftId: old.draftId }).catch(() => {});
    }
    this.drafts.set(browser, { draftId, origin });
  }

  draftUsername(browser, origin, username, keep) {
    const d = this.drafts.get(browser);
    if (!d || d.origin !== origin) {
      return;
    }
    if (!keep) {
      this.dropDraft(browser, origin);
      return;
    }
    lazy.EweCore.request("safe.draft", { draftId: d.draftId, origin, username }).catch(() => {});
  }

  dropDraft(browser, origin = null) {
    const d = this.drafts.get(browser);
    if (!d || (origin && d.origin !== origin)) {
      return;
    }
    this.drafts.delete(browser);
    lazy.EweCore.request("safe.draft_drop", { draftId: d.draftId }).catch(() => {});
  }

  /** The draft's tab left the page (or closed) with the password unsent. */
  async #flushDraft(browser, closed = false) {
    const d = this.drafts.get(browser);
    if (!d) {
      return;
    }
    this.drafts.delete(browser);
    let prompt;
    try {
      prompt = await lazy.EweCore.request("safe.draft_capture", { draftId: d.draftId, origin: d.origin });
    } catch {
      return;
    }
    if (!prompt?.promptId) {
      return;
    }
    const { EweSafe } = ChromeUtils.importESModule("resource://ewe/actors/EweSafeParent.sys.mjs");
    EweSafe.lastPrompt = prompt;
    // its own tab when it is still there, else the one in view
    const target = !closed && browser.isConnected ? browser : this.win.gBrowser.selectedBrowser;
    this.show(target, prompt, d.origin);
  }

  show(browser, prompt, origin) {
    this.#clearTimer();
    this.cur = { browser, prompt, origin, shownAt: 0, moved: false, timer: null };
    this.cur.timer = lazy.setTimeout(() => this.hide(), PROMPT_LIFE_MS);
    this.#render();
    this.#follow();
  }

  hide() {
    this.#clearTimer();
    this.cur = null;
    if (this.panel.state !== "closed") {
      this.panel.hidePopup();
    }
  }

  #clearTimer() {
    if (this.cur?.timer) {
      lazy.clearTimeout(this.cur.timer);
    }
  }

  /** Shown only while its tab is the selected one. */
  #follow() {
    const c = this.cur;
    if (!c) {
      return;
    }
    if (this.win.gBrowser.selectedBrowser !== c.browser) {
      if (this.panel.state !== "closed") {
        this.panel.hidePopup();
      }
      return;
    }
    if (this.panel.state === "closed") {
      c.shownAt = Date.now();
      c.moved = false;
      const width = 360;
      this.panel.openPopup(c.browser, { position: "overlap", x: Math.max(0, c.browser.clientWidth - width - 12), y: 12 });
    }
  }

  #render(message = null) {
    const c = this.cur;
    const doc = this.win.document;
    const p = c.prompt;
    const who = [p.username, p.host].filter(Boolean).join(" · ");
    let title, buttons;
    if (message) {
      title = message;
      buttons = [];
    } else if (p.locked) {
      title = "Safe is locked. Unlock it to save.";
      buttons = [["unlock", "Unlock and save", true], ["dismiss", "Not now"]];
    } else if (p.mode === "update") {
      title = "Update the password in Safe?";
      buttons = [["update", "Update", true], ["dismiss", "Not now"]];
    } else {
      title = "Save this login to Safe?";
      buttons = [["save", "Save", true], ["dismiss", "Not now"], ["never", "Never for this site"]];
    }
    this.box.replaceChildren(
      el(doc, "div", { class: "title" }, [title]),
      ...(message ? [] : [el(doc, "div", { class: "who" }, [who])]),
      el(doc, "div", { class: "buttons" }, buttons.map(([action, label, primary]) =>
        el(doc, "button", { class: primary ? "primary" : "", "data-action": action }, [label])
      ))
    );
  }

  async #click(event) {
    const button = event.target.closest?.("button[data-action]");
    const c = this.cur;
    if (!button || !c) {
      return;
    }
    if (Date.now() - c.shownAt < CLICK_GUARD_MS || !c.moved) {
      return; // clickjacking guard
    }
    const action = button.dataset.action;
    if (action === "never") {
      addNever(c.prompt.host);
    }
    let reply;
    try {
      reply = await lazy.EweCore.request("safe.settle", { promptId: c.prompt.promptId, action });
    } catch (e) {
      reply = { ok: false, message: String(e.message || e) };
    }
    if (this.cur !== c) {
      return;
    }
    if (action === "unlock" && reply?.ok && reply.next?.promptId) {
      c.prompt = reply.next; // unlocked: now Save or Update
      this.#render();
      return;
    }
    if (action === "unlock" && reply?.ok && reply.next?.mode === "none") {
      this.#flash("This login is already in Safe");
      return;
    }
    if ((action === "save" || action === "update") && reply?.message) {
      this.#flash(reply.message);
      return;
    }
    this.hide();
  }

  #flash(message) {
    this.#render(message);
    lazy.setTimeout(() => this.hide(), 1500);
  }
}

export const EweSafePrompt = {
  for(win) {
    let p = prompts.get(win);
    if (!p) {
      p = new SafePrompt(win);
      prompts.set(win, p);
    }
    return p;
  },
  neverHosts,
};
