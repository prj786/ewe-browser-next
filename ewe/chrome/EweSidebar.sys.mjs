/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The sidebar of the redesign (owner's "Sidebar Browser" spec, 2026-12-03;
 * brief: ~/.cache/ewe-browser-next/design/brief.md; drawn the ewe way since
 * the third round): top row (sidebar toggle, Back / Forward / Reload), the
 * address as a quiet field with the site's name, the workspace's dot and
 * name with "Clear" beside it, the "New tab" row above today's tabs, a
 * bottom row with the library menu and one mark per workspace, the undo
 * toast, the keys and their hints under the command bar. Firefox's own
 * vertical tabs are the tab rows and its pinned tabs the shared site grid.
 *
 * Every colour, size and duration is an ewe token (ewe.css, `motion` below);
 * reduced motion makes it all instant.
 */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  // Firefox 161 has no Services.search: the service is a module of its own
  SearchService: "moz-src:///toolkit/components/search/SearchService.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
});

const XHTML = "http://www.w3.org/1999/xhtml";
const SVG = "http://www.w3.org/2000/svg";

/**
 * ewe's motion, as ewe Settings and the other apps move: `--dur-base` with
 * `--ease-out`, a fade and a 4 px (`--space-xs`) slide. Read from the live
 * tokens, so the animation speed set in ewe Settings applies here too.
 */
export function motion(win) {
  const cs = win.getComputedStyle(win.document.documentElement);
  return {
    duration: parseFloat(cs.getPropertyValue("--dur-base")) || 200,
    easing: cs.getPropertyValue("--ease-out").trim() || "ease-out",
    step: parseFloat(cs.getPropertyValue("--space-xs")) || 4,
  };
}

// Lucide's outline glyphs (24 grid, stroke from CSS), the design system's set
const GLYPH = {
  sidebar: "M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z M9 3v18",
  back: "M19 12H5 M12 19l-7-7 7-7",
  forward: "M5 12h14 M12 5l7 7-7 7",
  reload: "M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8 M21 3v5h-5",
  library: "M16 6l4 14 M12 6v14 M8 8v12 M4 4v16",
  plus: "M12 5v14 M5 12h14",
  // the address's state: a secure site, any other page, nothing loaded
  lock: "M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2z M7 11V7a5 5 0 0 1 10 0v4",
  globe: "M2 12a10 10 0 1 0 20 0 10 10 0 1 0-20 0 M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20 M2 12h20",
  search: "M3 11a8 8 0 1 0 16 0 8 8 0 1 0-16 0 M21 21l-4.34-4.34",
  // a person (the ewe account, signed out); another computer (ewe Share)
  monitor: "M4 3h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z M8 21h8 M12 17v4",
  user: "M18 20a6 6 0 0 0-12 0 M12 14a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M2 12a10 10 0 1 0 20 0 10 10 0 1 0-20 0",
};

// the command bar's footer: what the keyboard does, as in ewe's launcher
// (Super+D). The other keys are in the buttons' tooltips.
export const HINTS = [
  [["↑", "↓"], "Move"],
  [["Enter"], "Open"],
  [["Shift", "Enter"], "Side by side"],
  [["Esc"], "Close"],
];

function hints(doc, id) {
  return el(doc, "div", { id, class: "ewe-cmd-foot", "aria-hidden": "true" },
    HINTS.map(([keys, label]) => el(doc, "span", { class: "hint" }, [...keys.map(k => el(doc, "kbd", {}, [k])), label])));
}

function el(doc, tag, attrs = {}, kids = []) {
  const e = doc.createElementNS(XHTML, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "on") {
      for (const [ev, fn] of Object.entries(v)) {
        e.addEventListener(ev, fn);
      }
    } else if (v !== null && v !== undefined && v !== false) {
      e.setAttribute(k, v === true ? "" : v);
    }
  }
  for (const k of kids) {
    e.append(k);
  }
  return e;
}

function glyph(doc, name) {
  const svg = doc.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "ewe-glyph");
  svg.setAttribute("aria-hidden", "true");
  const path = doc.createElementNS(SVG, "path");
  path.setAttribute("d", GLYPH[name]);
  svg.append(path);
  return svg;
}

function button(doc, cls, label, name, onClick) {
  return el(doc, "button", { class: `ewe-btn ${cls}`, title: label, "aria-label": label, on: { click: onClick } }, [
    glyph(doc, name),
  ]);
}

export function reducedMotion(win) {
  const root = win.document.documentElement;
  return (
    win.matchMedia("(prefers-reduced-motion: reduce)").matches ||
    win.getComputedStyle(root).getPropertyValue("--dur-fast").trim() === "1ms"
  );
}

/* ---------------------------------------------------------------- build */

/**
 * api: { state(win), activate(win, id), tabWs(win, tab), colour(ws),
 *        newWorkspace(win), closeWorkspace(win, id), remoteChoices(opts),
 *        newRemoteWorkspace(win, computer), tunnelState(id), retryRemote(win),
 *        toggleCompact(win), splitView(win), openBeside(win, open),
 *        account(), manageAccount() }
 */
export function buildSidebar(win, api) {
  const doc = win.document;
  const gBrowser = win.gBrowser;
  const tabs = doc.getElementById("vertical-tabs");
  const slot = tabs.getAttribute("slot");

  // 1. top row: the sidebar toggle, then the page controls
  const top = el(doc, "div", { id: "ewe-top" }, [
    button(doc, "ewe-toggle", "Hide sidebar (Ctrl B)", "sidebar", () => api.toggleCompact(win)),
    el(doc, "span", { class: "ewe-spacer" }),
    // split view is a drag now: a tab onto the page (EweSplit.sys.mjs)
    button(doc, "ewe-back", "Back (Alt ←)", "back", () => gBrowser.goBack()),
    button(doc, "ewe-forward", "Forward (Alt →)", "forward", () => gBrowser.goForward()),
    button(doc, "ewe-reload", "Reload (Ctrl R)", "reload", () => gBrowser.reload()),
  ]);

  // 2. the address: the site's name; the full address while editing
  const url = el(doc, "input", { id: "ewe-url", type: "text", "aria-label": "Address (Ctrl L)", spellcheck: "false", autocomplete: "off" });
  url.addEventListener("focus", () => {
    url.value = url.dataset.full ?? "";
    url.select();
  });
  url.addEventListener("keydown", e => {
    if (e.key === "Enter") {
      e.preventDefault();
      go(win, url.value);
      gBrowser.selectedBrowser.focus();
    } else if (e.key === "Escape") {
      e.preventDefault();
      gBrowser.selectedBrowser.focus();
    }
  });
  url.addEventListener("blur", () => updateAddress(win, true));
  // its state glyph (lock, globe or search) stands on the tabs' icon column
  const site = el(doc, "span", { id: "ewe-site", "aria-hidden": "true" }, [glyph(doc, "search")]);
  const address = el(doc, "div", { id: "ewe-address", title: "Address (Ctrl L)" }, [site, url]);
  // Firefox's prompts (location, camera, add-on installs) hung from icons in
  // the toolbar; with no toolbar they drop from the address's glyph. An
  // anchor outside the toolbar (an extension's own) is kept.
  try {
    win.PopupNotifications._getVisibleAnchorElement = anchor =>
      anchor && !anchor.closest("#navigator-toolbox") && anchor.checkVisibility() ? anchor : site;
  } catch (e) {
    console.error("ewe: prompts keep Firefox's own anchor", e);
  }

  // 4. the workspace's dot and name with "Clear" beside it, the "New tab" row
  const title = el(doc, "div", { id: "ewe-ws-title" });
  const clear = el(doc, "button", { id: "ewe-clear", class: "ewe-text-btn", title: "Close today's tabs", on: { click: () => clearToday(win, api) } }, ["Clear"]);
  const wsHead = el(doc, "div", { id: "ewe-ws-head" }, [el(doc, "span", { id: "ewe-ws-dot", "aria-hidden": "true" }), title, clear]);
  // a remote workspace says where it browses from, and how that is going
  const remoteLine = el(doc, "div", { id: "ewe-ws-remote", role: "status", hidden: true });
  const newTab = el(doc, "button", { id: "ewe-newtab", class: "ewe-row", title: "New tab (Ctrl T)", on: { click: () => commandBar(win) } }, [
    glyph(doc, "plus"),
    el(doc, "span", {}, ["New tab"]),
  ]);

  // 5. bottom row: the library menu, one dot per workspace, a new one
  const dots = el(doc, "div", { class: "ewe-ws-dots", role: "tablist", "aria-label": "Workspaces" });
  dots.addEventListener("keydown", e => {
    const s = api.state(win);
    const i = s.list.findIndex(w => w.id === s.active);
    if (e.key === "ArrowRight" && i < s.list.length - 1) {
      api.activate(win, s.list[i + 1].id);
    } else if (e.key === "ArrowLeft" && i > 0) {
      api.activate(win, s.list[i - 1].id);
    }
  });
  // the ewe account and the library on the left, a new workspace on the
  // right; a blank the width of a button keeps the marks in the middle
  const bottom = el(doc, "div", { id: "ewe-bottom" }, [
    button(doc, "ewe-account", "ewe account", "user", e => openAccount(win, e.currentTarget, api)),
    button(doc, "ewe-more", "Library: bookmarks, history, downloads, settings", "library", e => openMore(win, e.currentTarget)),
    dots,
    el(doc, "span", { class: "ewe-btn-space", "aria-hidden": "true" }),
    button(doc, "ewe-ws-add", "New workspace", "plus", e => openNewWorkspace(win, e.currentTarget, api)),
  ]);

  const head = el(doc, "div", { id: "ewe-sidebar-head" }, [top, address]);
  for (const node of [head, bottom]) {
    if (slot) {
      node.setAttribute("slot", slot);
    }
  }
  tabs.before(head);
  tabs.after(bottom);
  // the workspace's head and New tab sit between the site grid and today's
  // tabs, inside Firefox's tab strip (its code never walks the strip's children)
  const rows = el(doc, "div", { id: "ewe-rows" }, [wsHead, remoteLine, newTab]);
  doc.getElementById("tabbrowser-arrowscrollbox").before(rows);

  // the command bar's footer, twice: under the rows (inside Firefox's view,
  // which is only there while it has rows) and under the bare field
  doc.querySelector("#urlbar .urlbarView")?.append(hints(doc, "ewe-cmd-hints"));
  doc.getElementById("urlbar")?.append(hints(doc, "ewe-cmd-foot"));
  wireCommandBar(win, api);

  // the undo toast lives on the page
  const toast = el(doc, "div", { id: "ewe-toast", role: "status", hidden: true });
  doc.getElementById("tabbrowser-tabbox").append(toast);

  // the address follows the selected tab, its glyph the connection
  gBrowser.addProgressListener({
    QueryInterface: ChromeUtils.generateQI(["nsIWebProgressListener", "nsISupportsWeakReference"]),
    onLocationChange: () => updateAddress(win),
    onSecurityChange: () => updateAddress(win),
  });
  gBrowser.tabContainer.addEventListener("TabSelect", () => updateAddress(win));
  updateAddress(win);
  renderAccount(win, api);
  addKeys(win, api);
  wireCompact(win);
}

/* ---------------------------------------------------------------- account */

/** The account button: the first letter of who is signed in to ewe, or a
 * person's outline when nobody is. */
export function renderAccount(win, api) {
  const doc = win.document;
  const btn = doc.querySelector("#ewe-bottom .ewe-account");
  if (!btn) {
    return;
  }
  const who = api.account();
  const first = who?.name ? Array.from(who.name.trim())[0]?.toUpperCase() : null;
  btn.replaceChildren(first ? el(doc, "span", { class: "ewe-avatar", "aria-hidden": "true" }, [first]) : glyph(doc, "user"));
  const label = who ? `ewe account: ${who.name}` : "ewe account: not signed in";
  btn.title = label;
  btn.setAttribute("aria-label", label);
}

/** Its menu: who it is, and ewe Sync to manage it (the account and sync are
 * ewe Sync's: nothing here signs in or syncs). */
function openAccount(win, anchor, api) {
  const doc = win.document;
  doc.getElementById("ewe-account-menu")?.remove();
  const menu = doc.createXULElement("menupopup");
  menu.id = "ewe-account-menu";
  const row = (label, run) => {
    const item = doc.createXULElement("menuitem");
    item.setAttribute("label", label);
    if (run) {
      item.addEventListener("command", run);
    } else {
      item.setAttribute("disabled", "true");
      item.className = "ewe-menu-note";
    }
    menu.append(item);
  };
  const who = api.account();
  if (who) {
    let where = "";
    try {
      where = who.server ? new URL(who.server).host : "";
    } catch {}
    row(who.name);
    const more = [who.email, where].filter(Boolean).join(" · ");
    if (more) {
      row(more);
    }
    menu.append(doc.createXULElement("menuseparator"));
    row("Manage in ewe Sync", () => api.manageAccount());
  } else {
    row("Not signed in to ewe");
    menu.append(doc.createXULElement("menuseparator"));
    row("Sign in with ewe Sync", () => api.manageAccount());
  }
  doc.getElementById("mainPopupSet").append(menu);
  menu.openPopup(anchor, "before_start");
}

/* ---------------------------------------------------------------- compact */

/** Compact: the sidebar is out of sight under the page. The pointer at the
 * window's left edge (or Ctrl L) reveals it; it hides again 300 ms after the
 * pointer leaves it, or on Esc — but never while the address is being typed.
 *
 * Fullscreen (F11, or the desktop's own) is the same, whatever the window was
 * before: the page has the whole screen and the sidebar comes over it, so the
 * page never changes size. Firefox's own fullscreen hiding is off
 * (`browser.fullscreen.autohide`): it moved the sidebar in and out of the
 * layout, and the page was laid out again each time. A video's or a page's
 * own fullscreen shows nothing but the page. */
function wireCompact(win) {
  const doc = win.document;
  const root = doc.documentElement;
  const sidebar = doc.querySelector("sidebar-main");
  const edge = el(doc, "div", { id: "ewe-edge", "aria-label": "Reveal sidebar" });
  doc.getElementById("browser").append(edge);
  const url = doc.getElementById("ewe-url");
  let timer = null;
  const immersive = () => root.hasAttribute("inFullscreen") && !root.hasAttribute("inDOMFullscreen");
  const reveal = () => {
    lazy.clearTimeout(timer);
    if ((root.hasAttribute("ewe-compact") || immersive()) && !root.hasAttribute("ewe-reveal")) {
      root.setAttribute("ewe-reveal", "true");
    }
  };
  const hideSoon = () => {
    lazy.clearTimeout(timer);
    timer = lazy.setTimeout(() => {
      // brought by Ctrl B in fullscreen ("pinned"), it stays
      if (doc.activeElement !== url && root.getAttribute("ewe-reveal") !== "pinned") {
        root.removeAttribute("ewe-reveal");
      }
    }, 300);
  };
  // into fullscreen or out of it: the sidebar starts out of sight, or docked
  new win.MutationObserver(() => {
    lazy.clearTimeout(timer);
    root.removeAttribute("ewe-reveal");
  }).observe(root, { attributes: true, attributeFilter: ["inFullscreen", "inDOMFullscreen"] });
  // a press on the page sends a pinned sidebar away
  doc.getElementById("tabbrowser-tabbox")?.addEventListener(
    "mousedown",
    () => {
      if (immersive() && root.hasAttribute("ewe-reveal")) {
        root.removeAttribute("ewe-reveal");
      }
    },
    true
  );
  win.eweRevealSidebar = reveal;
  edge.addEventListener("mouseenter", reveal);
  sidebar?.addEventListener("mouseenter", () => lazy.clearTimeout(timer));
  sidebar?.addEventListener("mouseleave", hideSoon);
  // the address was shown for typing (Ctrl L): done typing, it goes again
  url?.addEventListener("blur", () => {
    if (root.hasAttribute("ewe-reveal") && !sidebar?.matches(":hover")) {
      hideSoon();
    }
  });
  doc.getElementById("tabbrowser-tabbox")?.addEventListener("mouseenter", () => {
    if (root.hasAttribute("ewe-reveal")) {
      hideSoon();
    }
  });
  win.addEventListener("keydown", e => {
    if (e.key === "Escape" && root.hasAttribute("ewe-reveal")) {
      root.removeAttribute("ewe-reveal");
    }
  });
}

/* ---------------------------------------------------------------- switch */

/** The bottom row's marks (one per workspace, in its colour; a ring for one
 * that browses from another computer), the name, and a remote workspace's
 * line. A right click on a mark offers to close that workspace. */
export function renderSwitch(win, api) {
  const doc = win.document;
  const dots = doc.querySelector("#ewe-bottom .ewe-ws-dots");
  if (!dots) {
    return;
  }
  const s = api.state(win);
  const i = Math.max(0, s.list.findIndex(w => w.id === s.active));
  dots.replaceChildren(...s.list.map((w, k) => {
    const where = w.remote ? ` · browses from ${w.remote.name}` : "";
    return el(doc, "button", {
      class: "ewe-ws-dot",
      role: "tab",
      "aria-selected": k === i ? "true" : "false",
      "aria-label": `${w.name} workspace${where}`,
      title: `${w.name}${where} (Alt ${k + 1})`,
      tabindex: k === i ? "0" : "-1",
      active: k === i,
      remote: !!w.remote,
      style: `--dot: ${api.colour(w)}`,
      on: {
        click: () => api.activate(win, w.id),
        contextmenu: e => {
          e.preventDefault();
          openWorkspaceMenu(win, e.currentTarget, w, api);
        },
      },
    }, [el(doc, "span", { class: "dot" })]);
  }));
  const ws = s.list[i];
  const title = doc.getElementById("ewe-ws-title");
  if (title) {
    title.textContent = ws?.name ?? "";
  }
  doc.documentElement.toggleAttribute("ewe-ws-remote", !!ws?.remote);
  renderRemoteLine(win, ws, api);
}

/** "Browsing from emoh", "Connecting to emoh…", or why it cannot, with
 * Try again (the tunnel is ewe-remote's; EweWorkspaces keeps its state). */
function renderRemoteLine(win, ws, api) {
  const doc = win.document;
  const line = doc.getElementById("ewe-ws-remote");
  if (!line) {
    return;
  }
  if (!ws?.remote) {
    line.hidden = true;
    line.replaceChildren();
    return;
  }
  const name = ws.remote.name;
  const t = api.tunnelState(ws.remote.id);
  const phase = t?.phase ?? "connecting";
  const text = {
    ready: `Browsing from ${name}`,
    connecting: `Connecting to ${name}…`,
    idle: `Connecting to ${name}…`,
    failed: failureText(t?.error, name),
  }[phase];
  const kids = [glyph(doc, "monitor"), el(doc, "span", { class: "text", title: phase === "failed" && t?.message ? t.message : text }, [text])];
  if (phase === "failed") {
    kids.push(el(doc, "button", { class: "ewe-text-btn", on: { click: () => api.retryRemote(win) } }, ["Try again"]));
  }
  line.replaceChildren(...kids);
  line.setAttribute("phase", phase);
  line.hidden = false;
}

/** Short enough for the sidebar; whose problem it is (ewe-browser's
 * remoteFailure). The whole message is the line's tooltip. */
function failureText(error, name) {
  if (error === "not-sharing") {
    return `${name} isn’t sharing`;
  }
  if (error === "not-paired" || error === "not-allowed") {
    return `${name} doesn’t accept this PC`;
  }
  if (error === "no-remote") {
    return "ewe Remote isn’t installed";
  }
  return `Can’t reach ${name}`;
}

/** The + button: a new workspace; with ewe Share, also one that browses
 * from another of your computers. With no other computer it just makes one. */
async function openNewWorkspace(win, anchor, api) {
  const private_ = lazy.PrivateBrowsingUtils.isWindowPrivate(win);
  const choices = private_ ? [] : await api.remoteChoices({ wait: 600 });
  if (!choices.length) {
    api.newWorkspace(win);
    return;
  }
  const doc = win.document;
  doc.getElementById("ewe-new-ws-menu")?.remove();
  const menu = doc.createXULElement("menupopup");
  menu.id = "ewe-new-ws-menu";
  const item = (label, run, { note = null, disabled = false, cls = null } = {}) => {
    const m = doc.createXULElement("menuitem");
    m.setAttribute("label", label);
    if (note) {
      m.setAttribute("acceltext", note);
    }
    if (cls) {
      m.className = cls;
    }
    if (disabled || !run) {
      m.setAttribute("disabled", "true");
    } else {
      m.addEventListener("command", run);
    }
    menu.append(m);
  };
  item("New workspace", () => api.newWorkspace(win));
  menu.append(doc.createXULElement("menuseparator"));
  item("Browse from another computer", null, { cls: "ewe-menu-note" });
  const existing = api.state(win).list;
  for (const c of choices) {
    const has = existing.some(w => w.remote?.id === c.id);
    const note = !c.usable ? "not sharing" : !c.online ? "offline" : has ? "open" : null;
    item(c.name, () => api.newRemoteWorkspace(win, c), { note, disabled: !c.usable });
  }
  doc.getElementById("mainPopupSet").append(menu);
  menu.openPopup(anchor, "before_end");
}

/** A mark's menu: close that workspace (and its tabs). The last workspace of
 * this computer stays. */
function openWorkspaceMenu(win, anchor, ws, api) {
  const doc = win.document;
  doc.getElementById("ewe-ws-menu")?.remove();
  const menu = doc.createXULElement("menupopup");
  menu.id = "ewe-ws-menu";
  const s = api.state(win);
  if (ws.remote) {
    const note = doc.createXULElement("menuitem");
    note.setAttribute("label", `Browses from ${ws.remote.name}`);
    note.setAttribute("disabled", "true");
    note.className = "ewe-menu-note";
    menu.append(note, doc.createXULElement("menuseparator"));
  }
  const close = doc.createXULElement("menuitem");
  close.setAttribute("label", "Close workspace");
  const last = !ws.remote && s.list.filter(w => !w.remote).length < 2;
  if (last) {
    close.setAttribute("disabled", "true");
  } else {
    close.addEventListener("command", () => api.closeWorkspace(win, ws.id));
  }
  menu.append(close);
  doc.getElementById("mainPopupSet").append(menu);
  menu.openPopup(anchor, "before_start");
}

/** The frame's glow and the dot by the name take the workspace's colour; it fades. */
export function setFloor(win, colour) {
  win.document.documentElement.style.setProperty("--ewe-ws-color", colour);
}

/** A workspace's tabs come in from the side it is on: ewe's fade and 4 px slide. */
export function slideContent(win, direction) {
  if (reducedMotion(win)) {
    return;
  }
  const doc = win.document;
  const m = motion(win);
  for (const id of ["tabbrowser-arrowscrollbox", "ewe-rows"]) {
    doc.getElementById(id)?.animate(
      [{ transform: `translateX(${direction * m.step}px)`, opacity: 0 }, { transform: "none", opacity: 1 }],
      { duration: m.duration, easing: m.easing }
    );
  }
  riseContent(win);
}

/** The page of the workspace comes in from below: the same fade and 4 px. */
export function riseContent(win) {
  if (reducedMotion(win)) {
    return;
  }
  const m = motion(win);
  win.document.getElementById("tabbrowser-tabpanels")?.animate(
    [{ transform: `translateY(${m.step}px)`, opacity: 0 }, { transform: "none", opacity: 1 }],
    { duration: m.duration, easing: m.easing }
  );
}

/* ---------------------------------------------------------------- address */

/** The site's name, like "github.com"; the address itself where there is none. */
function shortAddress(uri) {
  try {
    if (uri.host) {
      return uri.host.replace(/^www\./, "");
    }
  } catch {}
  return uri.spec;
}

/** The address's glyph: a lock on a secure site (what Firefox's own lock
 * means), a globe on any other page, the search glass on a blank one. */
function siteGlyph(browser, blank) {
  if (blank) {
    return "search";
  }
  let state = 0;
  try {
    state = browser.securityUI?.state ?? 0;
  } catch {}
  return state & Ci.nsIWebProgressListener.STATE_IS_SECURE ? "lock" : "globe";
}

function updateAddress(win, force = false) {
  const doc = win.document;
  const url = doc.getElementById("ewe-url");
  if (!url) {
    return;
  }
  const browser = win.gBrowser.selectedBrowser;
  const uri = browser.currentURI;
  const blank = !uri || ["about:blank", "about:newtab", "about:home"].includes(uri.spec);
  const site = doc.getElementById("ewe-site");
  const name = siteGlyph(browser, blank);
  if (site && site.dataset.glyph !== name) {
    site.dataset.glyph = name;
    site.querySelector("path")?.setAttribute("d", GLYPH[name]);
  }
  if (!force && doc.activeElement === url) {
    return;
  }
  url.dataset.full = blank ? "" : uri.spec;
  url.value = blank ? "" : shortAddress(uri);
  url.placeholder = "Search or enter address";
  doc.querySelector("#ewe-top .ewe-back")?.toggleAttribute("disabled", !browser.canGoBack);
  doc.querySelector("#ewe-top .ewe-forward")?.toggleAttribute("disabled", !browser.canGoForward);
}

/** Load what was typed: an address, or a search with the default engine. */
async function go(win, text) {
  const value = text.trim();
  if (!value) {
    return;
  }
  let uri = null;
  try {
    const info = Services.uriFixup.getFixupURIInfo(value, Ci.nsIURIFixup.FIXUP_FLAG_FIX_SCHEME_TYPOS);
    if (info.preferredURI && !info.keywordAsSent) {
      uri = info.preferredURI;
    }
  } catch {}
  if (!uri) {
    const engine = lazy.PrivateBrowsingUtils.isWindowPrivate(win)
      ? await lazy.SearchService.getDefaultPrivate()
      : await lazy.SearchService.getDefault();
    uri = engine.getSubmission(value).uri;
  }
  win.gBrowser.selectedBrowser.fixupAndLoadURIString(uri.spec, {
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
}

/* ---------------------------------------------------------------- command bar */

/** Ctrl T and the New tab row: the command bar, over the page in view (no
 * tab is made until something is picked: `browser.urlbar.openintab` then
 * opens it in a new one, or in the tab in view when that is blank). Its field
 * starts empty — the page's own address is Ctrl L's. Ctrl T again closes it. */
export function commandBar(win) {
  const bar = win.gURLBar;
  if (bar.focused) {
    win.gBrowser.selectedBrowser.focus();
    return;
  }
  const input = bar.inputField;
  if (input) {
    input.removeAttribute("data-l10n-id");
    input.placeholder = "Search tabs, history or enter a URL";
  }
  bar.search("");
}

/** The command bar's Esc, as in ewe's launcher: it clears what was typed; with
 * nothing typed it closes the bar. (Firefox's own Esc would put the page's
 * address into the field and keep it open.) Shift Enter opens what is picked
 * beside the page in view (Firefox's own Shift Enter is a new window). */
function wireCommandBar(win, api) {
  const bar = win.gURLBar;
  win.document.getElementById("urlbar")?.addEventListener(
    "keydown",
    e => {
      if (e.key === "Enter" && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && !e.isComposing) {
        e.preventDefault();
        e.stopPropagation();
        // with no event Firefox opens it its plain way: in a new tab
        api.openBeside(win, () => bar.handleCommand());
        return;
      }
      if (e.key !== "Escape" || e.isComposing) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      if (bar.inputField.value) {
        bar.search("", { focus: false });
      } else {
        bar.view?.close();
        win.gBrowser.selectedBrowser.focus();
      }
    },
    true
  );
}

/* ---------------------------------------------------------------- rows */

/** "Clear": close today's tabs of this workspace, with 5 seconds to undo. */
function clearToday(win, api) {
  const s = api.state(win);
  const today = win.gBrowser.tabs.filter(
    t => !t.pinned && !t.group && !t.hasAttribute("ewe-pin") && api.tabWs(win, t) === s.active
  );
  if (!today.length) {
    return;
  }
  const n = today.length;
  win.gBrowser.removeTabs(today, { animate: !reducedMotion(win) });
  showToast(win, `${n} tab${n === 1 ? "" : "s"} cleared`, "Undo", () => {
    for (let k = 0; k < n; k++) {
      win.SessionStore.undoCloseTab(win, 0);
    }
  });
}

let toastTimer = null;

function showToast(win, text, action, run) {
  const doc = win.document;
  const toast = doc.getElementById("ewe-toast");
  if (!toast) {
    return;
  }
  lazy.clearTimeout(toastTimer);
  const btn = action
    ? [el(doc, "button", { class: "ewe-text-btn", on: { click: () => { toast.hidden = true; run(); } } }, [action])]
    : [];
  toast.replaceChildren(el(doc, "span", {}, [text]), ...btn);
  toast.hidden = false;
  toastTimer = lazy.setTimeout(() => (toast.hidden = true), 5000);
}

/* ---------------------------------------------------------------- ⋯ menu */

function openMore(win, anchor) {
  const doc = win.document;
  let menu = doc.getElementById("ewe-more-menu");
  if (!menu) {
    menu = doc.createXULElement("menupopup");
    menu.id = "ewe-more-menu";
    const items = [
      ["Bookmarks", () => win.SidebarController?.toggle("viewBookmarksSidebar")],
      ["History", () => win.SidebarController?.toggle("viewHistorySidebar")],
      // ewe's panel, from the bottom row (EweDownloads.sys.mjs)
      ["Downloads", () => win.eweDownloads?.toggle()],
      ["Settings", () => win.openPreferences()],
    ];
    for (const [label, run] of items) {
      const item = doc.createXULElement("menuitem");
      item.setAttribute("label", label);
      item.addEventListener("command", run);
      menu.append(item);
    }
    doc.getElementById("mainPopupSet").append(menu);
  }
  menu.openPopup(anchor, "after_end");
}

/* ---------------------------------------------------------------- keys */

// Firefox keys the owner's shortcuts replace (owner, 2026-12-03: ewe's win)
const FIREFOX_KEYS = [
  "key_selectTab1", "key_selectTab2", "key_selectTab3", "key_selectTab4", "key_selectTab5",
  "key_selectTab6", "key_selectTab7", "key_selectTab8", "key_selectLastTab",
  "key_newNavigatorTab", "viewBookmarksSidebarKb", "key_screenshot",
  "focusURLBar", "focusURLBar2",
];

function addKeys(win, api) {
  const doc = win.document;
  const keyset = doc.getElementById("mainKeyset");
  for (const id of FIREFOX_KEYS) {
    doc.getElementById(id)?.setAttribute("disabled", "true");
  }
  const add = (id, modifiers, key, run) => {
    const k = doc.createXULElement("key");
    k.id = id;
    k.setAttribute("modifiers", modifiers);
    k.setAttribute(key.startsWith("VK_") ? "keycode" : "key", key);
    k.addEventListener("command", run);
    keyset.append(k);
  };
  // the next / the previous workspace (the Electron ewe Browser's keys; ewe's
  // four-finger swipe sends them to this window, hyprland.lua)
  const step = by => {
    const s = api.state(win);
    const i = s.list.findIndex(w => w.id === s.active) + by;
    if (i >= 0 && i < s.list.length) {
      api.activate(win, s.list[i].id);
    }
  };
  add("ewe-key-ws-next", "accel,alt", "VK_RIGHT", () => step(1));
  add("ewe-key-ws-prev", "accel,alt", "VK_LEFT", () => step(-1));
  for (let n = 1; n <= 9; n++) {
    add(`ewe-key-ws-${n}`, "alt", String(n), () => {
      const s = api.state(win);
      const w = n === 9 ? s.list.at(-1) : s.list[n - 1];
      if (w) {
        api.activate(win, w.id);
      }
    });
  }
  add("ewe-key-command", "accel", "T", () => commandBar(win));
  // in compact the sidebar is out of sight: it comes back for the typing
  const address = () => {
    win.eweRevealSidebar?.();
    doc.getElementById("ewe-url")?.focus();
  };
  add("ewe-key-address", "accel", "L", address);
  add("ewe-key-address2", "alt", "D", address);
  add("ewe-key-compact", "accel", "B", () => api.toggleCompact(win));
  add("ewe-key-split", "accel,shift", "S", () => api.splitView(win));
}

/** What EweBrowser.sys.mjs uses (its lazy getter reads this name). */
export const EweSidebar = { buildSidebar, renderSwitch, renderAccount, setFloor, slideContent, riseContent, commandBar, reducedMotion, motion, showToast, HINTS };
