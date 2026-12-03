/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * ewe Web's chrome (RFC-013 §6): loaded once per app, it decorates every
 * browser window with the ewe look (ewe.css + live tokens), the rail head
 * (back, forward, reload, the address), the bottom bar with workspaces, and
 * keeps the link to ewe-web-core, the Rust sidecar.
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
  EweSidebar: "resource://ewe/EweSidebar.sys.mjs",
  EwePages: "resource://ewe/EwePages.sys.mjs",
  EwePeek: "resource://ewe/EwePeek.sys.mjs",
  EweHome: "resource://ewe/EweHome.sys.mjs",
  EweDownloads: "resource://ewe/EweDownloads.sys.mjs",
});

const SHEET = "resource://ewe/ewe.css";
const XHTML = "http://www.w3.org/1999/xhtml";
const WS_KEY = "ewe-workspaces";
const TAB_WS_KEY = "ewe-ws";

// shared/workspaces.ts WORKSPACE_COLORS, in the same order
// Workspace colours are theme tokens (owner, 2026-12-03: every colour from
// ewe Settings and the global theme). The keys are what a saved workspace
// stores; the order is the order new workspaces take them, far hues first.
const WS_COLORS = {
  ewellow: "var(--accent)",
  sky: "var(--info)",
  mint: "var(--success)",
  coral: "var(--danger)",
  violet: "color-mix(in oklab, var(--info), var(--danger))",
  amber: "var(--warning)",
  rose: "color-mix(in oklab, var(--danger), var(--info) 30%)",
  slate: "var(--text-muted)",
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
  // who is signed in to ewe: { name, email, server }, or null (ewe Sync's own
  // file, read and watched by the sidecar)
  account: null,
  nextId: 1,
  pending: new Map(),
  restarts: 0,

  path() {
    const pref = Services.prefs.getStringPref("ewe.core.path", "");
    if (pref) {
      return pref;
    }
    const file = Services.dirsvc.get("GreD", Ci.nsIFile);
    file.append("ewe-web-core");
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
      console.error("ewe: ewe-web-core did not start", e);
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
    if (msg.event === "theme") {
      this.theme = msg.theme;
      for (const win of Services.wm.getEnumerator("navigator:browser")) {
        applyTheme(win);
      }
      return;
    }
    if (msg.event === "account") {
      this.account = msg.account ?? null;
      lazy.EwePages.setAccount(this.account, () => manageAccount());
      for (const win of Services.wm.getEnumerator("navigator:browser")) {
        if (win.eweDecorated) {
          lazy.EweSidebar.renderAccount(win, API);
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
    lazy.EwePages.refresh(win, null);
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
  // Firefox's own pages (Settings, Add-ons, …) and websites' light or dark
  lazy.EwePages.refresh(win, t.variant);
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
    // Firefox's pinned tabs are the site grid shared by every workspace
    // (owner's design, 2026-12-03), so they are never hidden here.
    if (tab.pinned) {
      continue;
    }
    if (tabWs(win, tab) === id) {
      gBrowser.showTab(tab);
    } else {
      gBrowser.hideTab(tab, "ewe-workspace");
    }
  }
  const ws = state.list.find(w => w.id === id);
  lazy.EweSidebar.setFloor(win, WS_COLORS[ws.color] ?? WS_COLORS.ewellow);
  saveWs(win);
  lazy.EweSidebar.renderSwitch(win, API);
  const order = state.list.findIndex(w => w.id === id);
  if (win.eweLastWs !== undefined && win.eweLastWs !== order) {
    lazy.EweSidebar.slideContent(win, order > win.eweLastWs ? 1 : -1);
  }
  win.eweLastWs = order;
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

/** Tabs follow their workspace: new ones join the active one; picking a tab
 * of another workspace (all-tabs menu, a link) switches to it. */
function wireWorkspaces(win) {
  const gBrowser = win.gBrowser;
  gBrowser.tabContainer.addEventListener("TabOpen", e => {
    if (!e.target.hasAttribute(TAB_WS_KEY)) {
      setTabWs(win, e.target, wsState(win).active);
    }
  });
  gBrowser.tabContainer.addEventListener("TabSelect", e => {
    const id = tabWs(win, e.target);
    if (id !== wsState(win).active && !e.target.pinned) {
      activateWs(win, id);
    }
  });
  for (const tab of gBrowser.tabs) {
    if (!tab.hasAttribute(TAB_WS_KEY)) {
      tab.setAttribute(TAB_WS_KEY, tabWs(win, tab));
    }
  }
  activateWs(win, wsState(win).active);
}

/** The ewe account is managed in ewe Sync: open it there. */
function manageAccount() {
  core.request("account.manage").catch(e => console.error("ewe: ewe Sync did not open", e));
}

/** Ctrl B / the toggle: docked ↔ compact (the card slides over the sidebar).
 * In fullscreen there is one layout, the page on the whole screen: there the
 * key brings the sidebar over the page, and takes it away again. */
function toggleCompact(win) {
  const root = win.document.documentElement;
  if (root.hasAttribute("inFullscreen")) {
    if (root.hasAttribute("ewe-reveal")) {
      root.removeAttribute("ewe-reveal");
    } else {
      // "pinned": it stays until the key, Esc or a press on the page
      root.setAttribute("ewe-reveal", "pinned");
    }
    return;
  }
  // how the sidebar comes back in compact: "slide" (the card slides aside,
  // the default) or "resize" (the card narrows)
  const mode = Services.prefs.getStringPref("ewe.sidebar.compactReveal", "slide");
  root.setAttribute("ewe-compact-reveal", mode === "resize" ? "resize" : "slide");
  root.toggleAttribute("ewe-compact");
  root.removeAttribute("ewe-reveal");
}

/** Ctrl Shift S: side by side (Firefox's own split view). A peek goes beside
 * the page it came from; a tab that is in a pair leaves it; any other tab
 * gets Firefox's tab picker as its second pane (pick an open tab there, or
 * type an address). Pinned sites stay whole: Firefox does not split them. */
function splitView(win) {
  const g = win.gBrowser;
  const tab = g.selectedTab;
  if (lazy.EwePeek.current(win)) {
    lazy.EwePeek.split(win);
  } else if (tab.splitview) {
    tab.splitview.unsplitTabs("keyboard_shortcut");
  } else if (!tab.pinned) {
    win.BrowserCommands.addTabSplitView();
  }
}

/** The command bar's Shift Enter: what is picked opens beside the page in
 * view. `open` opens it the usual way (a new tab); when that tab appears it
 * is paired with the one that was in view. */
function openBeside(win, open) {
  const g = win.gBrowser;
  const page = g.selectedTab;
  const pair = e => {
    const tab = e.target;
    if (page.isConnected && !page.pinned && !page.splitview && !lazy.EwePeek.isPeek(page)) {
      g.addTabSplitView([page, tab], { insertBefore: page });
      g.selectedTab = tab;
    }
  };
  g.tabContainer.addEventListener("TabOpen", pair, { once: true });
  try {
    open();
  } finally {
    // nothing opened (a blank tab took the page): no pair is waiting
    lazy.setTimeout(() => g.tabContainer.removeEventListener("TabOpen", pair), 0);
  }
}

// what the sidebar may ask of the workspace model
const API = {
  state: win => wsState(win),
  activate: (win, id) => activateWs(win, id),
  tabWs: (win, tab) => tabWs(win, tab),
  colour: ws => WS_COLORS[ws.color] ?? WS_COLORS.ewellow,
  newWorkspace: win => newWs(win),
  toggleCompact: win => toggleCompact(win),
  splitView: win => splitView(win),
  openBeside: (win, open) => openBeside(win, open),
  account: () => core.account,
  manageAccount: () => manageAccount(),
};

/* ---------------------------------------------------------------- launcher */

// Firefox's sidebar launcher draws its tool buttons (bookmarks, history, AI
// chat, …) inside its shadow root, out of reach of ewe.css. ewe's tools live
// in the bottom bar, so the launcher gets one adopted sheet that hides them.
// The wrapper takes the sidebar's whole width (Firefox sizes it from its own
// pinned-tab maths, which left 7 px on one side and 8 on the other).
const LAUNCHER_CSS = `
  .buttons-wrapper, #sidebar-tools-and-extensions-splitter { display: none !important; }
  .wrapper { background: transparent !important; width: 100% !important; }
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
    lazy.EweSidebar.buildSidebar(win, API);
    wireWorkspaces(win);
  } catch (e) {
    console.error("ewe: sidebar", e);
  }
  try {
    lazy.EwePeek.decorate(win);
  } catch (e) {
    console.error("ewe: peek", e);
  }
  try {
    lazy.EweDownloads.decorate(win);
  } catch (e) {
    console.error("ewe: downloads", e);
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
    // … and so the command bar does not offer "Manage passwords" (its
    // about:logins page is that manager)
    try {
      const dir = "moz-src:///browser/components/urlbar/";
      const { QuickActionsLoaderDefault } = ChromeUtils.importESModule(dir + "QuickActionsLoaderDefault.sys.mjs");
      const { ActionsProviderQuickActions } = ChromeUtils.importESModule(dir + "ActionsProviderQuickActions.sys.mjs");
      QuickActionsLoaderDefault.ensureLoaded()
        .then(() => ActionsProviderQuickActions.removeAction("logins"))
        .catch(e => console.error("ewe: quick actions", e));
    } catch (e) {
      console.error("ewe: quick actions", e);
    }
    ChromeUtils.registerWindowActor("EweSafe", {
      parent: { esModuleURI: "resource://ewe/actors/EweSafeParent.sys.mjs" },
      child: {
        esModuleURI: "resource://ewe/actors/EweSafeChild.sys.mjs",
        // The page script (ported from ewe-browser) starts in a frame when a
        // person first presses, types or focuses something there: all it does
        // is listen to those. Until then a frame has no actor and no script,
        // so the many frames nobody touches (ads, embeds) cost a page load
        // nothing. The listeners here sit before the window on an event's
        // way down, so the script's own, added now, still get this event.
        events: {
          pointerdown: { capture: true },
          keydown: { capture: true },
          focusin: { capture: true },
        },
      },
      allFrames: true,
      matches: ["http://*/*", "https://*/*"],
      messageManagerGroups: ["browsers"],
      // Firefox runs actors in web content processes only when they say the
      // parent trusts nothing from the child: EweSafeParent takes the origin
      // from the window global and ignores what the page sends.
      safeForUntrustedWebProcess: true,
    });
    // Alt-click a link: a peek (the popup view)
    try {
      lazy.EwePeek.init();
    } catch (e) {
      console.error("ewe: peek", e);
    }
    // about:home and about:newtab: ewe's page (a field, the sites you visit)
    lazy.EweHome.init();
    // downloads: ewe's panel, and the record the dock reads
    try {
      lazy.EweDownloads.init();
    } catch (e) {
      console.error("ewe: downloads", e);
    }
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
