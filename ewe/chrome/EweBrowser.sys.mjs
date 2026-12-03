/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * ewe Browser's chrome (RFC-013 §6): loaded once per app, it decorates every
 * browser window with the ewe look (ewe.css + live tokens), the rail head
 * (back, forward, reload, the address), the bottom bar with workspaces, and
 * keeps the link to ewe-browser-core, the Rust sidecar.
 *
 * Rust owns state and I/O, this file owns pixels. Nothing here edits Firefox
 * files: everything is added at window load.
 */

const lazy = {};
// SessionStore is taken from the window (`win.SessionStore`): its module
// moved to moz-src:/// in 161, and every browser window already has it.
ChromeUtils.defineESModuleGetters(lazy, {
  Subprocess: "resource://gre/modules/Subprocess.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

const SHEET = "resource://ewe/ewe.css";
const XHTML = "http://www.w3.org/1999/xhtml";
const WS_KEY = "ewe-workspaces";
const TAB_WS_KEY = "ewe-ws";

// shared/workspaces.ts WORKSPACE_COLORS, in the same order
const WS_COLORS = {
  ewellow: "#eeb407",
  amber: "#f9a870",
  coral: "#ff7a6b",
  rose: "#f28bb4",
  violet: "#b48cff",
  sky: "#76c7ff",
  mint: "#69d6aa",
  slate: "#a8a49d",
};

const ICON = {
  back: "chrome://browser/skin/back.svg",
  forward: "chrome://browser/skin/forward.svg",
  reload: "chrome://global/skin/icons/reload.svg",
  lock: "chrome://global/skin/icons/security.svg",
  globe: "chrome://global/skin/icons/defaultFavicon.svg",
  plus: "chrome://global/skin/icons/plus.svg",
  bookmarks: "chrome://browser/skin/bookmark-hollow.svg",
  history: "chrome://browser/skin/history.svg",
  downloads: "chrome://browser/skin/downloads/downloads.svg",
  settings: "chrome://global/skin/icons/settings.svg",
};

/* ---------------------------------------------------------------- core */

// The sidecar: one per app, spoken to in JSON lines (rust/crates/core).
const core = {
  proc: null,
  theme: null,
  nextId: 1,
  pending: new Map(),
  restarts: 0,

  path() {
    const pref = Services.prefs.getStringPref("ewe.core.path", "");
    if (pref) {
      return pref;
    }
    const file = Services.dirsvc.get("GreD", Ci.nsIFile);
    file.append("ewe-browser-core");
    return file.path;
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
      console.error("ewe: ewe-browser-core did not start", e);
      return;
    }
    this.proc = proc;
    this.onStart?.();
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
      reject(new Error("ewe-browser-core stopped"));
    }
    this.pending.clear();
    // §6.9: the browser keeps browsing; the core comes back with back-off
    if (!Services.startup.shuttingDown && this.restarts < 5) {
      lazy.setTimeout(() => this.start(), 1000 * 2 ** this.restarts++);
    }
  },

  request(op, args = {}) {
    if (!this.proc) {
      return Promise.reject(new Error("ewe-browser-core is not running"));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.proc.stdin.write(JSON.stringify({ id, op, args }) + "\n");
    });
  },

  onMessage(msg) {
    if (msg.event === "theme") {
      this.theme = msg.theme;
      for (const win of Services.wm.getEnumerator("navigator:browser")) {
        applyTheme(win);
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

/* ---------------------------------------------------------------- theme */

const appliedKeys = new WeakMap();

function applyTheme(win) {
  const root = win.document.documentElement;
  const old = appliedKeys.get(win) ?? [];
  for (const key of old) {
    root.style.removeProperty(key);
  }
  const t = core.theme;
  if (!t) {
    appliedKeys.set(win, []);
    root.removeAttribute("ewe-variant");
    return;
  }
  // `base` (shape, size, fonts, motion) always; `vars` (colours) while the
  // browser follows ewe, which in Phase 0 is always.
  const all = { ...t.base, ...t.vars };
  for (const [key, value] of Object.entries(all)) {
    root.style.setProperty(key, value);
  }
  root.style.colorScheme = t.variant;
  root.setAttribute("ewe-variant", t.variant);
  appliedKeys.set(win, [...Object.keys(all), "color-scheme"]);
}

/* ---------------------------------------------------------------- DOM */

function el(doc, tag, attrs = {}, children = []) {
  const e = doc.createElementNS(XHTML, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "on") {
      for (const [ev, fn] of Object.entries(v)) {
        e.addEventListener(ev, fn);
      }
    } else if (v !== false && v !== null && v !== undefined) {
      e.setAttribute(k, v === true ? "" : v);
    }
  }
  for (const c of children) {
    e.append(c);
  }
  return e;
}

function iconButton(doc, id, icon, title, onClick) {
  return el(doc, "button", { id, class: "ewe-iconbtn", title, on: { click: onClick } }, [
    el(doc, "img", { src: icon, alt: "" }),
  ]);
}

/* ---------------------------------------------------------------- rail head */

function buildRailHead(win) {
  const doc = win.document;
  const gBrowser = win.gBrowser;
  const nav = el(doc, "div", { id: "ewe-rail-nav" }, [
    iconButton(doc, "ewe-back", ICON.back, "Back", () => gBrowser.goBack()),
    iconButton(doc, "ewe-forward", ICON.forward, "Forward", () => gBrowser.goForward()),
    iconButton(doc, "ewe-reload", ICON.reload, "Reload", () => gBrowser.reload()),
  ]);
  const address = el(doc, "button", {
    id: "ewe-address",
    title: "Edit the address (Ctrl+L)",
    on: { click: () => win.gURLBar.select() },
  });
  const head = el(doc, "div", { id: "ewe-rail-head" }, [nav, address]);
  const tabs = doc.getElementById("vertical-tabs");
  tabs.before(head);
  const slot = tabs.getAttribute("slot");
  if (slot) {
    head.setAttribute("slot", slot);
  }

  const update = () => {
    const browser = gBrowser.selectedBrowser;
    doc.getElementById("ewe-back").toggleAttribute("disabled", !browser.canGoBack);
    doc.getElementById("ewe-forward").toggleAttribute("disabled", !browser.canGoForward);
    const uri = browser.currentURI;
    let host = "";
    let path = "";
    let secure = false;
    try {
      if (uri.schemeIs("http") || uri.schemeIs("https")) {
        host = uri.host.replace(/^www\./, "");
        path = uri.pathQueryRef === "/" ? "" : uri.pathQueryRef;
        secure = uri.schemeIs("https");
      } else if (!["about:blank", "about:newtab", "about:home"].includes(uri.spec)) {
        host = uri.spec;
      }
    } catch {
      host = uri.spec;
    }
    address.replaceChildren(
      el(doc, "img", { src: secure ? ICON.lock : ICON.globe, alt: "" }),
      el(doc, "span", { class: "host" }, [host || "Search or enter address"]),
      el(doc, "span", { class: "path" }, [path]),
    );
  };
  gBrowser.addProgressListener({
    QueryInterface: ChromeUtils.generateQI(["nsIWebProgressListener", "nsISupportsWeakReference"]),
    onLocationChange: update,
  });
  gBrowser.tabContainer.addEventListener("TabSelect", update);
  update();
}

/* ---------------------------------------------------------------- workspaces */

function wsState(win) {
  if (!win.eweWorkspaces) {
    let saved = null;
    try {
      saved = JSON.parse(win.SessionStore.getCustomWindowValue(win, WS_KEY) || "null");
    } catch {}
    win.eweWorkspaces = saved?.list?.length
      ? saved
      : { list: [{ id: "home", name: "Home", color: "ewellow" }], active: "home" };
  }
  return win.eweWorkspaces;
}

function saveWs(win) {
  win.SessionStore.setCustomWindowValue(win, WS_KEY, JSON.stringify(wsState(win)));
}

function tabWs(win, tab) {
  return (
    tab.getAttribute(TAB_WS_KEY) ||
    win.SessionStore.getCustomTabValue(tab, TAB_WS_KEY) ||
    wsState(win).list[0].id
  );
}

function setTabWs(win, tab, id) {
  tab.setAttribute(TAB_WS_KEY, id);
  win.SessionStore.setCustomTabValue(tab, TAB_WS_KEY, id);
}

function activateWs(win, id) {
  const gBrowser = win.gBrowser;
  const state = wsState(win);
  if (!state.list.some(w => w.id === id)) {
    return;
  }
  state.active = id;
  const mine = gBrowser.tabs.filter(t => tabWs(win, t) === id);
  if (!mine.includes(gBrowser.selectedTab)) {
    const target = mine.find(t => !t.pinned) ?? mine[0];
    if (target) {
      gBrowser.selectedTab = target;
    } else {
      const tab = gBrowser.addTrustedTab("about:home");
      setTabWs(win, tab, id);
      gBrowser.selectedTab = tab;
    }
  }
  for (const tab of gBrowser.tabs) {
    // Pinned tabs belong to their workspace too (owner, 2026-12-03); stock
    // Firefox ignores hideTab() on a pinned tab, patch 0001 lets this
    // caller ("ewe-workspace") hide it.
    if (tabWs(win, tab) === id) {
      gBrowser.showTab(tab);
    } else {
      gBrowser.hideTab(tab, "ewe-workspace");
    }
  }
  const ws = state.list.find(w => w.id === id);
  win.document.documentElement.style.setProperty(
    "--ewe-ws-color",
    WS_COLORS[ws.color] ?? WS_COLORS.ewellow
  );
  saveWs(win);
  renderChips(win);
}

function newWs(win) {
  const state = wsState(win);
  const used = state.list.map(w => w.color);
  const order = Object.keys(WS_COLORS);
  const color = order.find(c => !used.includes(c)) ?? order[state.list.length % order.length];
  let n = state.list.length + 1;
  while (state.list.some(w => w.name === `Workspace ${n}`)) {
    n++;
  }
  const id = Services.uuid.generateUUID().toString().slice(1, 9);
  state.list.push({ id, name: `Workspace ${n}`, color });
  activateWs(win, id);
}

function renderChips(win) {
  const doc = win.document;
  const box = doc.getElementById("ewe-workspaces");
  if (!box) {
    return;
  }
  const state = wsState(win);
  const counts = new Map();
  for (const tab of win.gBrowser.tabs) {
    const id = tabWs(win, tab);
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  box.replaceChildren(
    ...state.list.map(ws =>
      el(
        doc,
        "button",
        {
          class: "ewe-chip",
          "data-ws": ws.id,
          active: ws.id === state.active,
          title: `${ws.name} · ${counts.get(ws.id) ?? 0} tabs`,
          style: `--ws-color: ${WS_COLORS[ws.color] ?? WS_COLORS.ewellow}`,
          on: { click: () => activateWs(win, ws.id) },
        },
        [el(doc, "span", { class: "dot" }), ws.name]
      )
    ),
    iconButton(doc, "ewe-ws-new", ICON.plus, "New workspace", () => newWs(win))
  );
}

function buildBottomBar(win) {
  const doc = win.document;
  const sidebar = view => () => win.SidebarController?.toggle(view);
  const bar = el(doc, "div", { id: "ewe-bottom-bar" }, [
    el(doc, "div", { id: "ewe-workspaces" }),
    el(doc, "div", { id: "ewe-tools" }, [
      iconButton(doc, "ewe-tool-bookmarks", ICON.bookmarks, "Bookmarks", sidebar("viewBookmarksSidebar")),
      iconButton(doc, "ewe-tool-downloads", ICON.downloads, "Downloads", () =>
        win.DownloadsPanel?.showDownloadsHistory?.()
      ),
      iconButton(doc, "ewe-tool-history", ICON.history, "History", sidebar("viewHistorySidebar")),
      iconButton(doc, "ewe-tool-settings", ICON.settings, "Settings", () => win.openPreferences()),
    ]),
  ]);
  doc.getElementById("browser").after(bar);

  const gBrowser = win.gBrowser;
  gBrowser.tabContainer.addEventListener("TabOpen", e => {
    if (!e.target.hasAttribute(TAB_WS_KEY)) {
      setTabWs(win, e.target, wsState(win).active);
    }
    renderChips(win);
  });
  gBrowser.tabContainer.addEventListener("TabClose", () =>
    lazy.setTimeout(() => renderChips(win), 0)
  );
  gBrowser.tabContainer.addEventListener("TabSelect", e => {
    const id = tabWs(win, e.target);
    if (id !== wsState(win).active) {
      activateWs(win, id); // selected from elsewhere (all-tabs menu, a link)
    }
  });
  for (const tab of gBrowser.tabs) {
    if (!tab.hasAttribute(TAB_WS_KEY)) {
      tab.setAttribute(TAB_WS_KEY, tabWs(win, tab));
    }
  }
  activateWs(win, wsState(win).active);
}

/* ---------------------------------------------------------------- launcher */

// Firefox's sidebar launcher draws its tool buttons (bookmarks, history, AI
// chat, …) inside its shadow root, out of reach of ewe.css. ewe's tools live
// in the bottom bar, so the launcher gets one adopted sheet that hides them.
const LAUNCHER_CSS = `
  .buttons-wrapper, #sidebar-tools-and-extensions-splitter { display: none !important; }
  .wrapper { background: transparent !important; }
`;

function styleLauncher(win) {
  const main = win.document.querySelector("sidebar-main");
  const root = main?.shadowRoot;
  if (!root) {
    return;
  }
  const sheet = new win.CSSStyleSheet();
  sheet.replaceSync(LAUNCHER_CSS);
  root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
}

/* ---------------------------------------------------------------- keys */

// Ctrl+Shift+L: Safe's list for the focused field (or the page's first
// login field), as in ewe-browser. A <key> in the window's keyset, so it
// works while the page has focus.
function openSafe(win) {
  const bc =
    Services.focus.focusedContentBrowsingContext ?? win.gBrowser.selectedBrowser.browsingContext;
  try {
    bc?.currentWindowGlobal?.getActor("EweSafe").sendAsyncMessage("EweSafe:Open", { op: "key" });
  } catch {
    // not an http(s) page: no Safe here
  }
}

function addKeys(win) {
  const doc = win.document;
  const keyset = doc.getElementById("mainKeyset");
  const key = doc.createXULElement("key");
  key.id = "ewe-key-safe";
  key.setAttribute("modifiers", "accel,shift");
  key.setAttribute("key", "L");
  key.addEventListener("command", () => openSafe(win));
  keyset.append(key);
}

/* ---------------------------------------------------------------- windows */

function decorate(win) {
  if (
    win.eweDecorated ||
    win.document.documentElement.getAttribute("windowtype") !== "navigator:browser"
  ) {
    return;
  }
  win.eweDecorated = true;
  win.windowUtils.loadSheetUsingURIString(SHEET, win.windowUtils.AUTHOR_SHEET);
  applyTheme(win);
  styleLauncher(win);
  addKeys(win);
  try {
    buildRailHead(win);
  } catch (e) {
    console.error("ewe: rail head", e);
  }
  try {
    buildBottomBar(win);
  } catch (e) {
    console.error("ewe: bottom bar", e);
  }
}

export const EweBrowser = {
  core,
  started: false,

  init() {
    if (this.started) {
      return;
    }
    this.started = true;
    // vertical tabs are the rail; the rest of the defaults live in ewe/prefs
    const defaults = Services.prefs.getDefaultBranch("");
    defaults.setBoolPref("sidebar.revamp", true);
    defaults.setBoolPref("sidebar.verticalTabs", true);
    // ewe pins from the tab menu; Firefox's "drag tabs here" card goes
    defaults.setBoolPref("sidebar.verticalTabs.dragToPinPromo.dismissed", true);
    // Memory (G3, owner 2026-12-03): isolate only high-value sites in their
    // own processes (Safe says which: actors/EweSafeParent.sys.mjs), at most
    // 4 shared web processes. Level with Electron at 30 tabs instead of +38 %.
    defaults.setIntPref("fission.webContentIsolationStrategy", 2);
    defaults.setIntPref("dom.ipc.processCount", 4);
    core.onStart = () =>
      ChromeUtils.importESModule("resource://ewe/actors/EweSafeParent.sys.mjs")
        .EweSafe.syncHighValue()
        .catch(e => console.error("ewe: high-value sites", e));
    // Safe is the only password manager (decision 40): Firefox's own is off
    for (const pref of [
      "signon.rememberSignons",
      "signon.autofillForms",
      "signon.generation.enabled",
      "signon.firefoxRelay.feature",
      "extensions.formautofill.addresses.enabled",
      "extensions.formautofill.creditCards.enabled",
    ]) {
      if (defaults.getPrefType(pref) === Ci.nsIPrefBranch.PREF_STRING) {
        defaults.setStringPref(pref, "disabled");
      } else {
        defaults.setBoolPref(pref, false);
      }
    }
    ChromeUtils.registerWindowActor("EweSafe", {
      parent: { esModuleURI: "resource://ewe/actors/EweSafeParent.sys.mjs" },
      child: {
        // the page script (ported from ewe-browser) starts as the document does
        esModuleURI: "resource://ewe/actors/EweSafeChild.sys.mjs",
        // the event Firefox's own actors use for "document is starting"
        // (an actor's `observers` only take topics whose subject is a window)
        events: { DOMDocElementInserted: { capture: true }, DOMContentLoaded: {} },
      },
      allFrames: true,
      matches: ["http://*/*", "https://*/*"],
      messageManagerGroups: ["browsers"],
      // Firefox runs actors in web content processes only when they say the
      // parent trusts nothing from the child: EweSafeParent takes the origin
      // from the window global and ignores what the page sends.
      safeForUntrustedWebProcess: true,
    });
    Services.obs.addObserver(win => decorate(win), "browser-delayed-startup-finished");
    for (const win of Services.wm.getEnumerator("navigator:browser")) {
      if (win.gBrowserInit?.delayedStartupFinished) {
        decorate(win);
      }
    }
    core.start();
  },

  /** For tests: the workspace model of a window. */
  workspaces(win) {
    return wsState(win);
  },
  activate: activateWs,
  newWorkspace: newWs,
};
