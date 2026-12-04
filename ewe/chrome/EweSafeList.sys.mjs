/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Safe's inline list (RFC-013 §6.7; ewe-browser's SafeSuggest): one popup
 * panel per window, anchored under the field the page script reported. It
 * never takes focus (`noautofocus`): typing stays in the page, and the page
 * script sends the arrow keys, Enter and Escape here while the list is open.
 *
 * Rows: the logins that fit the frame's origin (from ewe-web-core:
 * summaries only), then Unlock Safe / Open Safe. Picking a login asks the
 * core for the secret (the core checks again that the login fits the
 * origin) and sends it to that frame only, after checking the frame still
 * has the origin the list was built for.
 *
 * On a new-password field (a sign-up, a password change) the list offers
 * "Use a strong password": Safe makes one, it fills every new-password field
 * of the form, and ewe-web-core keeps it as the page's draft until the form
 * is sent (then the save prompt asks) or the page is left without sending
 * it (EweSafePrompt asks then, so a password Safe made is never lost).
 *
 * A sign-in form on a page (trigger "page", EweSafeChild) opens the list by
 * itself, under its username field, when Safe has a login for the site —
 * or, Safe being locked, when it had one the last time it was open (the
 * site's high-value mark, EweSafeParent). Nothing opens for a site Safe
 * knows nothing about.
 *
 * Against clickjacking (as in ewe-browser): a click counts only after the
 * list has stood still 500 ms and the pointer has moved over it since.
 */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  EweCore: "resource://ewe/EweCore.sys.mjs",
  EweSafePrompt: "resource://ewe/EweSafePrompt.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
});

const XHTML = "http://www.w3.org/1999/xhtml";
const CLICK_GUARD_MS = 500;
const BLUR_CLOSE_MS = 200;
const lists = new WeakMap();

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

class SafeList {
  constructor(win) {
    this.win = win;
    this.req = null; // { actor, origin, kind, field, rect, menu, rows, filtered, selected, ticket }
    this.ticket = 0;
    this.blurTimer = null;
    this.shownAt = 0;
    this.moved = false;
    const doc = win.document;
    const panel = doc.createXULElement("panel");
    panel.id = "ewe-safe-list";
    panel.setAttribute("noautofocus", "true");
    panel.setAttribute("consumeoutsideclicks", "false");
    panel.setAttribute("norolluponanchor", "true");
    panel.setAttribute("level", "parent");
    panel.classList.add("ewe-safe-panel");
    this.box = el(doc, "div", { class: "ewe-safe-list", role: "listbox" });
    panel.append(this.box);
    panel.addEventListener("popuphidden", () => this.#hidden());
    panel.addEventListener("mousemove", () => (this.moved = true));
    this.box.addEventListener("click", e => this.#click(e));
    doc.getElementById("mainPopupSet").append(panel);
    this.panel = panel;
  }

  /* ---- what the page script reports -------------------------------- */

  async open(actor, origin, req) {
    this.#cancelBlur();
    const ticket = ++this.ticket;
    const kind = req.kind;
    if (req.trigger === "page") {
      // only over the page in view, and never over a list someone asked for
      const browser = actor.browser();
      if (!browser || this.win.gBrowser.selectedBrowser !== browser || (this.req && this.req.trigger !== "page")) {
        return;
      }
    }
    let menu;
    try {
      menu = await lazy.EweCore.request("safe.menu", { origin, kind });
    } catch {
      menu = { state: "unavailable", logins: [] };
    }
    if (ticket !== this.ticket || actor.origin() !== origin) {
      return; // a newer open, or the frame navigated meanwhile
    }
    const { EweSafe } = ChromeUtils.importESModule("resource://ewe/actors/EweSafeParent.sys.mjs");
    const rows = this.#rows(menu, req.trigger, kind, EweSafe.knownSite(origin));
    EweSafe.lastOffer = { origin, kind, field: req.field, state: menu.state, logins: menu.logins };
    if (!rows.length) {
      this.close(actor);
      return;
    }
    const head = req.trigger === "page" ? `Sign in to ${displayHost(origin)} with Safe` : null;
    this.req = { actor, origin, kind, trigger: req.trigger, head, field: req.field, rect: req.rect, menu, rows, filtered: rows, selected: -1, ticket };
    this.#render();
    this.#show();
  }

  move(actor, rect) {
    if (this.req?.actor !== actor) {
      return;
    }
    this.req.rect = rect;
    if (this.panel.state === "open") {
      this.#show();
    }
  }

  key(actor, key) {
    const r = this.req;
    if (r?.actor !== actor) {
      return;
    }
    const n = r.filtered.length;
    if (key === "Escape") {
      this.close(actor);
      return;
    } else if (key === "ArrowDown" && n) {
      r.selected = (r.selected + 1) % n;
      this.#render();
    } else if (key === "ArrowUp" && n) {
      r.selected = r.selected <= 0 ? n - 1 : r.selected - 1;
      this.#render();
    } else if (key === "Enter" && r.selected >= 0) {
      this.#activate(r.filtered[r.selected]);
      return;
    }
    this.#tell();
  }

  filter(actor, text) {
    const r = this.req;
    if (r?.actor !== actor) {
      return;
    }
    const q = text.trim().toLowerCase();
    if (r.kind === "new-password") {
      return; // typing a password of one's own: the offer stays until it is left
    }
    r.filtered = !q
      ? r.rows
      : r.rows.filter(row => row.type !== "login" || `${row.login.title} ${row.login.username}`.toLowerCase().includes(q));
    if (!r.filtered.some(row => row.type === "login")) {
      r.filtered = [];
    }
    r.selected = -1;
    if (r.filtered.length) {
      this.#render();
      this.#show();
    } else {
      this.panel.hidePopup();
      this.#tell(false);
    }
  }

  blur(actor) {
    if (this.req?.actor !== actor) {
      return;
    }
    this.#cancelBlur();
    this.blurTimer = lazy.setTimeout(() => this.close(actor), BLUR_CLOSE_MS);
  }

  focus(actor) {
    if (this.req?.actor === actor) {
      this.#cancelBlur();
    }
  }

  close(actor) {
    if (actor && this.req && this.req.actor !== actor) {
      return;
    }
    this.#cancelBlur();
    const r = this.req;
    this.req = null;
    this.ticket++;
    if (this.panel.state !== "closed") {
      this.panel.hidePopup();
    }
    this.#send(r?.actor ?? actor, { open: false, visible: false, selected: false });
  }

  forget(actor) {
    if (this.req?.actor === actor) {
      this.close(actor);
    }
  }

  /* ---- rows ----------------------------------------------------------- */

  #rows(menu, trigger, kind, known) {
    const rows = [];
    const generate = { type: "generate", label: "Use a strong password", sub: "Safe keeps it for this site" };
    if (kind === "new-password") {
      if (menu.state === "ready" || menu.state === "empty") {
        rows.push(generate, { type: "app", label: "Open Safe" });
      } else if (menu.state === "locked") {
        rows.push(generate, { type: "unlock", label: "Unlock Safe" });
      } else if (trigger === "key") {
        rows.push({ type: "note", label: menu.state === "not-set-up" ? "Safe is not set up yet" : "Safe is not running" });
      }
      return rows;
    }
    if (trigger === "page") {
      // by itself only with something to offer: this site's logins
      if (menu.state === "ready") {
        rows.push(...menu.logins.map(login => ({ type: "login", login })));
      } else if (menu.state === "locked" && known) {
        rows.push({ type: "unlock", label: "Unlock Safe" });
      }
      return rows;
    }
    if (menu.state === "ready") {
      for (const login of menu.logins) {
        rows.push({ type: "login", login });
      }
      rows.push({ type: "app", label: "Open Safe" });
    } else if (menu.state === "locked") {
      rows.push({ type: "unlock", label: "Unlock Safe" });
    } else if (trigger === "key") {
      // only when asked for (Ctrl+Shift+L): say why the list is empty
      const note = {
        empty: "No logins for this site",
        "not-set-up": "Safe is not set up yet",
        unavailable: "Safe is not running",
      }[menu.state];
      if (note) {
        rows.push({ type: "note", label: note });
      }
      if (menu.state !== "unavailable") {
        rows.push({ type: "app", label: "Open Safe" });
      }
    }
    return rows;
  }

  #render() {
    const r = this.req;
    const doc = this.win.document;
    this.box.replaceChildren(
      ...(r.head ? [el(doc, "div", { class: "ewe-safe-head", "aria-hidden": "true" }, [r.head])] : []),
      ...r.filtered.map((row, i) => {
        const selected = i === r.selected;
        if (row.type === "login") {
          return el(doc, "div", { class: "ewe-safe-row login", role: "option", "data-i": i, selected, "aria-selected": selected ? "true" : "false" }, [
            el(doc, "span", { class: "title" }, [row.login.title || row.login.username || "Login"]),
            el(doc, "span", { class: "user" }, [row.login.username || ""]),
          ]);
        }
        if (row.sub) {
          return el(doc, "div", { class: `ewe-safe-row ${row.type}`, role: "option", "data-i": i, selected, "aria-selected": selected ? "true" : "false" }, [
            el(doc, "span", { class: "title" }, [row.label]),
            el(doc, "span", { class: "user" }, [row.sub]),
          ]);
        }
        return el(doc, "div", { class: `ewe-safe-row ${row.type}`, role: row.type === "note" ? "note" : "option", "data-i": i, selected }, [row.label]);
      })
    );
  }

  /* ---- showing -------------------------------------------------------- */

  #show() {
    const r = this.req;
    const browser = r?.actor.browser();
    if (!browser) {
      return;
    }
    const zoom = browser.fullZoom || 1;
    const rect = r.rect ?? { x: 0, y: 0, width: 280, height: 0 };
    const x = Math.round(rect.x * zoom);
    const y = Math.round((rect.y + rect.height) * zoom) + 4;
    this.box.style.minWidth = `${Math.max(280, Math.min(420, Math.round(rect.width * zoom)))}px`;
    if (this.panel.state === "open" || this.panel.state === "showing") {
      this.panel.moveToAnchor(browser, "overlap", x, y);
    } else {
      this.shownAt = Date.now();
      this.moved = false;
      this.panel.openPopup(browser, { position: "overlap", x, y });
    }
    this.#tell(true);
  }

  #tell(visible = this.panel.state !== "closed") {
    const r = this.req;
    if (r) {
      this.#send(r.actor, { open: true, visible, selected: r.selected >= 0 });
    }
  }

  #send(actor, state) {
    try {
      actor?.sendAsyncMessage("ewe:safe-suggest", state);
    } catch {}
  }

  #hidden() {
    // rolled up by a click elsewhere, Escape in chrome, the window losing focus
    if (this.req) {
      this.close(this.req.actor);
    }
  }

  #cancelBlur() {
    if (this.blurTimer) {
      lazy.clearTimeout(this.blurTimer);
      this.blurTimer = null;
    }
  }

  /* ---- picking --------------------------------------------------------- */

  #click(event) {
    const rowEl = event.target.closest?.(".ewe-safe-row");
    const r = this.req;
    if (!rowEl || !r) {
      return;
    }
    if (Date.now() - this.shownAt < CLICK_GUARD_MS || !this.moved) {
      return; // clickjacking guard
    }
    const row = r.filtered[Number(rowEl.dataset.i)];
    if (row) {
      this.#activate(row);
    }
  }

  /** "Use a strong password": Safe makes it, every new-password field of
   * the form gets it, and the core keeps it as this page's draft. */
  async #generate(actor, origin) {
    let reply;
    try {
      reply = await lazy.EweCore.request("safe.generate", { origin });
    } catch (e) {
      reply = { ok: false, message: String(e?.message ?? e) };
    }
    this.close(actor);
    if (!reply?.ok) {
      return;
    }
    // the frame must still show the page the password was made for
    if (actor.origin() !== origin) {
      lazy.EweCore.request("safe.draft_drop", { draftId: reply.draftId }).catch(() => {});
      return;
    }
    actor.sendAsyncMessage("ewe:safe-fill", { kind: "new-password", password: reply.password });
    const browser = actor.browser();
    if (browser) {
      lazy.EweSafePrompt.for(this.win).trackDraft(browser, reply.draftId, origin);
    }
  }

  async #activate(row) {
    const r = this.req;
    if (!r) {
      return;
    }
    const { actor, origin } = r;
    if (row.type === "app") {
      this.close(actor);
      lazy.EweCore.request("safe.open_app").catch(() => {});
      return;
    }
    if (row.type === "unlock") {
      this.close(actor);
      await lazy.EweCore.request("safe.unlock").catch(() => null);
      if (actor.origin() === origin) {
        actor.sendAsyncMessage("EweSafe:Open", { op: "key" }); // the list again, unlocked
      }
      return;
    }
    if (row.type === "generate") {
      await this.#generate(actor, origin);
      return;
    }
    if (row.type !== "login") {
      return;
    }
    const field = r.kind === "otp" ? "otp" : "password";
    let reply;
    try {
      reply = await lazy.EweCore.request("safe.reveal", { origin, id: row.login.id, field });
    } catch (e) {
      reply = { ok: false, message: String(e.message || e) };
    }
    // the frame must still show the origin the list was built for
    if (!reply?.ok || actor.origin() !== origin) {
      this.close(actor);
      return;
    }
    const fill =
      field === "otp"
        ? { kind: "otp", otp: reply.value }
        : { kind: "login", username: reply.username ?? "", password: reply.value };
    this.close(actor);
    actor.sendAsyncMessage("ewe:safe-fill", fill);
  }
}

/** The host as people say it (no `www.`). */
function displayHost(origin) {
  try {
    return new URL(origin).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

export const EweSafeList = {
  for(win) {
    let list = lists.get(win);
    if (!list) {
      list = new SafeList(win);
      lists.set(win, list);
    }
    return list;
  },
};
