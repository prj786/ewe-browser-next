/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The sidebar of the redesign (owner's "Sidebar Browser" spec, 2026-12-03;
 * brief: ~/.cache/ewe-browser-next/design/brief.md; owner, same day: closer
 * to a colourful sidebar browser): top row (sidebar toggle, Back / Forward /
 * Reload), the address as a pill with the site's name, the workspace's name,
 * the "Clear" line and "New Tab" row above today's tabs, a bottom row with
 * the library menu and one dot per workspace, the undo toast, the keys and
 * their hints under the command bar. Firefox's own vertical tabs are the tab
 * rows and its pinned tabs the shared site grid.
 *
 * Every colour and size is an ewe token (ewe.css); motion longer than the
 * tokens go is in MOTION below, and reduced motion makes it all instant.
 */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
});

const XHTML = "http://www.w3.org/1999/xhtml";
const SVG = "http://www.w3.org/2000/svg";

// the spec's timings above --dur-slow (no ewe token); one place to retune
const MOTION = {
  spring: "cubic-bezier(.34,1.36,.64,1)",
  easeOut: "cubic-bezier(.2,.8,.2,1)",
  content: 360, // workspace content slides in 28 px and fades in
  page: 320, // page content rises 10 px and fades in
};

// Lucide-style outline glyphs (24 grid, stroke from CSS): one look everywhere
const GLYPH = {
  sidebar: "M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z M9 3v18",
  back: "M19 12H5 M12 19l-7-7 7-7",
  forward: "M5 12h14 M12 5l7 7-7 7",
  reload: "M21 12a9 9 0 1 1-3-6.7L21 8 M21 3v5h-5",
  library: "M3 4h18v4H3z M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8 M10 12h4",
  plus: "M12 5v14 M5 12h14",
};

// shown under the command bar's results (owner: no list in the sidebar)
export const HINTS = [
  ["↑↓", "navigate"],
  ["↵", "open"],
  ["Alt 1–9", "workspace"],
  ["Ctrl L", "address"],
  ["Ctrl ⇧ S", "split view"],
  ["Ctrl B", "sidebar"],
];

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
 *        newWorkspace(win), toggleCompact(win), splitNext(win) }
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
  const address = el(doc, "div", { id: "ewe-address", title: "Address (Ctrl L)" }, [url]);

  // 4. the workspace's name, the "Clear" line and the "New Tab" row
  const title = el(doc, "div", { id: "ewe-ws-title" });
  const clear = el(doc, "div", { id: "ewe-clear" }, [
    el(doc, "span", { class: "line" }),
    el(doc, "button", { class: "ewe-text-btn", title: "Close today's tabs", on: { click: () => clearToday(win, api) } }, ["Clear"]),
  ]);
  const newTab = el(doc, "button", { id: "ewe-newtab", class: "ewe-row", title: "New tab (Ctrl T)", on: { click: () => commandBar(win) } }, [
    glyph(doc, "plus"),
    el(doc, "span", {}, ["New Tab"]),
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
  const bottom = el(doc, "div", { id: "ewe-bottom" }, [
    button(doc, "ewe-more", "Library: bookmarks, history, downloads, settings", "library", e => openMore(win, e.currentTarget)),
    dots,
    button(doc, "ewe-ws-add", "New workspace", "plus", () => api.newWorkspace(win)),
  ]);

  const head = el(doc, "div", { id: "ewe-sidebar-head" }, [top, address]);
  for (const node of [head, bottom]) {
    if (slot) {
      node.setAttribute("slot", slot);
    }
  }
  tabs.before(head);
  tabs.after(bottom);
  // the name, Clear and New Tab sit between the site grid and today's tabs,
  // inside Firefox's tab strip (its code never walks the strip's children)
  const rows = el(doc, "div", { id: "ewe-rows" }, [title, clear, newTab]);
  doc.getElementById("tabbrowser-arrowscrollbox").before(rows);

  // the keys, as hints under the command bar's results
  const view = doc.querySelector("#urlbar .urlbarView");
  if (view) {
    view.append(el(doc, "div", { id: "ewe-cmd-hints", "aria-hidden": "true" },
      HINTS.map(([keys, label]) => el(doc, "span", { class: "hint" }, [el(doc, "kbd", {}, [keys]), label]))));
  }

  // the undo toast lives on the card
  const toast = el(doc, "div", { id: "ewe-toast", role: "status", hidden: true });
  doc.getElementById("tabbrowser-tabbox").append(toast);

  // the address follows the selected tab
  gBrowser.addProgressListener({
    QueryInterface: ChromeUtils.generateQI(["nsIWebProgressListener", "nsISupportsWeakReference"]),
    onLocationChange: () => updateAddress(win),
  });
  gBrowser.tabContainer.addEventListener("TabSelect", () => updateAddress(win));
  updateAddress(win);
  addKeys(win, api);
  wireCompact(win);
}

/* ---------------------------------------------------------------- compact */

/** Compact: the pointer at the window's left edge reveals the sidebar; it
 * hides again 300 ms after the pointer leaves it, or on Esc. */
function wireCompact(win) {
  const doc = win.document;
  const root = doc.documentElement;
  const sidebar = doc.querySelector("sidebar-main");
  const edge = el(doc, "div", { id: "ewe-edge", "aria-label": "Reveal sidebar" });
  doc.getElementById("browser").append(edge);
  let timer = null;
  const reveal = () => {
    lazy.clearTimeout(timer);
    if (root.hasAttribute("ewe-compact")) {
      root.setAttribute("ewe-reveal", "true");
    }
  };
  const hideSoon = () => {
    lazy.clearTimeout(timer);
    timer = lazy.setTimeout(() => root.removeAttribute("ewe-reveal"), 300);
  };
  edge.addEventListener("mouseenter", reveal);
  sidebar?.addEventListener("mouseenter", () => lazy.clearTimeout(timer));
  sidebar?.addEventListener("mouseleave", hideSoon);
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

/** The bottom row's dots (one per workspace, in its colour) and the name. */
export function renderSwitch(win, api) {
  const doc = win.document;
  const dots = doc.querySelector("#ewe-bottom .ewe-ws-dots");
  if (!dots) {
    return;
  }
  const s = api.state(win);
  const i = Math.max(0, s.list.findIndex(w => w.id === s.active));
  dots.replaceChildren(...s.list.map((w, k) =>
    el(doc, "button", {
      class: "ewe-ws-dot",
      role: "tab",
      "aria-selected": k === i ? "true" : "false",
      "aria-label": `${w.name} workspace`,
      title: `${w.name} (Alt ${k + 1})`,
      tabindex: k === i ? "0" : "-1",
      active: k === i,
      style: `--dot: ${api.colour(w)}`,
      on: { click: () => api.activate(win, w.id) },
    }, [el(doc, "span", { class: "dot" })])
  ));
  const title = doc.getElementById("ewe-ws-title");
  if (title) {
    title.textContent = s.list[i]?.name ?? "";
  }
}

/** The frame takes the workspace's colour (owner, 2026-12-03); it fades. */
export function setFloor(win, colour) {
  win.document.documentElement.style.setProperty("--ewe-ws-color", colour);
}

/** Workspace content slides in from the side it comes from, and fades in. */
export function slideContent(win, direction) {
  if (reducedMotion(win)) {
    return;
  }
  const doc = win.document;
  for (const id of ["tabbrowser-arrowscrollbox", "ewe-rows"]) {
    doc.getElementById(id)?.animate(
      [{ transform: `translateX(${direction * 28}px)`, opacity: 0 }, { transform: "none", opacity: 1 }],
      { duration: MOTION.content, easing: MOTION.easeOut }
    );
  }
  riseContent(win);
}

/** Page content rises 10 px and fades in (workspace switch, tab pick). */
export function riseContent(win) {
  if (reducedMotion(win)) {
    return;
  }
  win.document.getElementById("tabbrowser-tabpanels")?.animate(
    [{ transform: "translateY(10px)", opacity: 0 }, { transform: "none", opacity: 1 }],
    { duration: MOTION.page, easing: MOTION.easeOut }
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

function updateAddress(win, force = false) {
  const doc = win.document;
  const url = doc.getElementById("ewe-url");
  if (!url || (!force && doc.activeElement === url)) {
    return;
  }
  const browser = win.gBrowser.selectedBrowser;
  const uri = browser.currentURI;
  const blank = !uri || ["about:blank", "about:newtab", "about:home"].includes(uri.spec);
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
    const engine = await Services.search.getDefault();
    uri = engine.getSubmission(value).uri;
  }
  win.gBrowser.selectedBrowser.fixupAndLoadURIString(uri.spec, {
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
}

/* ---------------------------------------------------------------- rows */

/** Ctrl T and the New Tab row: a new tab, with the command bar open on it. */
export function commandBar(win) {
  win.gBrowser.selectedTab = win.gBrowser.addTrustedTab("about:blank");
  const input = win.gURLBar.inputField;
  if (input) {
    input.removeAttribute("data-l10n-id");
    input.placeholder = "Search tabs, history or enter a URL";
  }
  win.gURLBar.select();
}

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
  const btn = el(doc, "button", { class: "ewe-text-btn", on: { click: () => { toast.hidden = true; run(); } } }, [action]);
  toast.replaceChildren(el(doc, "span", {}, [text]), btn);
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
      ["Downloads", () => win.DownloadsPanel?.showDownloadsHistory?.()],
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
    k.setAttribute("key", key);
    k.addEventListener("command", run);
    keyset.append(k);
  };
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
  const address = () => doc.getElementById("ewe-url")?.focus();
  add("ewe-key-address", "accel", "L", address);
  add("ewe-key-address2", "alt", "D", address);
  add("ewe-key-compact", "accel", "B", () => api.toggleCompact(win));
  add("ewe-key-split", "accel,shift", "S", () => api.splitNext(win));
}

/** What EweBrowser.sys.mjs uses (its lazy getter reads this name). */
export const EweSidebar = { buildSidebar, renderSwitch, setFloor, slideContent, riseContent, commandBar, reducedMotion, HINTS };
