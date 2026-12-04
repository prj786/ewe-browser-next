/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * ewe Web's chrome (RFC-013 §6): loaded once per app (tools/spike/ewe.cfg,
 * before any window), it decorates every browser window with the ewe look
 * (ewe.css + live tokens) and its parts, each a module of its own:
 *
 *   EweCore        the link to ewe-web-core, the Rust sidecar
 *   EweSidebar     the sidebar: rows, address, command bar, keys
 *   EweWorkspaces  workspaces, and remote ones (ewe Share) with EweRemote
 *   EweSplit       split view, by dragging a tab onto the page
 *   EwePeek        Alt-click a link: a peek over the page
 *   EweDownloads   the downloads button and panel, the dock's record
 *   EwePages       Firefox's own pages in ewe's look
 *   EweHome        about:home and about:newtab
 *   actors/EweSafe Safe in the pages (with EweSafeList, EweSafePrompt)
 *
 * Rust owns state and I/O, these modules own pixels. Nothing here edits
 * Firefox files: everything is added at window load.
 */

const lazy = {};
// SessionStore is taken from the window (`win.SessionStore`): its module
// moved to moz-src:/// in 161, and every browser window already has it.
ChromeUtils.defineESModuleGetters(lazy, {
  EweCore: "resource://ewe/EweCore.sys.mjs",
  EweSidebar: "resource://ewe/EweSidebar.sys.mjs",
  EweWorkspaces: "resource://ewe/EweWorkspaces.sys.mjs",
  EweRemote: "resource://ewe/EweRemote.sys.mjs",
  EweSplit: "resource://ewe/EweSplit.sys.mjs",
  EwePages: "resource://ewe/EwePages.sys.mjs",
  EwePeek: "resource://ewe/EwePeek.sys.mjs",
  EweHome: "resource://ewe/EweHome.sys.mjs",
  EweDownloads: "resource://ewe/EweDownloads.sys.mjs",
});

const SHEET = "resource://ewe/ewe.css";

/* ---------------------------------------------------------------- theme */

const appliedKeys = new WeakMap();

function applyTheme(win) {
  const root = win.document.documentElement;
  const old = appliedKeys.get(win) ?? [];
  for (const key of old) {
    root.style.removeProperty(key);
  }
  const t = lazy.EweCore.theme;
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

/* ---------------------------------------------------------------- the sidebar's API */

/** The ewe account is managed in ewe Sync: open it there. */
function manageAccount() {
  lazy.EweCore.request("account.manage").catch(e => console.error("ewe: ewe Sync did not open", e));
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

// what the sidebar may ask of the rest
const API = {
  state: win => lazy.EweWorkspaces.wsState(win),
  activate: (win, id) => lazy.EweWorkspaces.activateWs(win, id),
  tabWs: (win, tab) => lazy.EweWorkspaces.tabWs(win, tab),
  colour: ws => lazy.EweWorkspaces.colour(ws),
  newWorkspace: win => lazy.EweWorkspaces.newWs(win),
  closeWorkspace: (win, id) => lazy.EweWorkspaces.closeWs(win, id),
  remoteChoices: opts => lazy.EweWorkspaces.remoteChoices(opts),
  newRemoteWorkspace: (win, computer) => lazy.EweWorkspaces.addRemoteWs(win, computer),
  tunnelState: id => lazy.EweWorkspaces.tunnelState(id),
  retryRemote: win => lazy.EweWorkspaces.retryRemote(win),
  toggleCompact: win => toggleCompact(win),
  splitView: win => lazy.EweSplit.splitView(win),
  openBeside: (win, open) => lazy.EweSplit.openBeside(win, open),
  account: () => lazy.EweCore.account,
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

/* ---------------------------------------------------------------- command line */

// `--ewe-remote-workspace <computer>`: ewe's Remote page asks for a remote
// workspace (RemoteState.qml's "Browse from"). A command-line handler of
// ewe's own, registered at start-up, before Firefox's (its category entry
// sorts first); a running ewe Web gets the flag from the second launch.
const CLH_CID = Components.ID("{6f0d6a8e-5a8b-4b0e-9a63-7f2c1e0de5a1}");
const CLH_CONTRACT = "@ewe.dev/web/command-line-handler;1";

const commandLine = {
  QueryInterface: ChromeUtils.generateQI(["nsICommandLineHandler", "nsIFactory"]),
  createInstance(iid) {
    return this.QueryInterface(iid);
  },
  handle(cmdLine) {
    let id = null;
    try {
      id = cmdLine.handleFlagWithParam("ewe-remote-workspace", false);
    } catch {}
    if (!id) {
      return;
    }
    // a window opens as usual on a first launch; a running ewe Web opens none
    if (cmdLine.state === Ci.nsICommandLine.STATE_REMOTE_AUTO || cmdLine.state === Ci.nsICommandLine.STATE_REMOTE_EXPLICIT) {
      cmdLine.preventDefault = true;
    }
    const go = () => lazy.EweWorkspaces.openRemoteFromCommandLine(id).catch(e => console.error("ewe: remote workspace", e));
    const win = Services.wm.getMostRecentWindow("navigator:browser");
    if (win?.eweDecorated) {
      go();
    } else {
      const ready = () => {
        Services.obs.removeObserver(ready, "browser-delayed-startup-finished");
        // after the window's own start-up (decorate runs on the same topic)
        Services.tm.dispatchToMainThread(go);
      };
      Services.obs.addObserver(ready, "browser-delayed-startup-finished");
    }
  },
  helpInfo: "  --ewe-remote-workspace <computer>  Browse from another of your computers (ewe Share)\n",
};

function registerCommandLine() {
  const registrar = Components.manager.QueryInterface(Ci.nsIComponentRegistrar);
  if (!registrar.isCIDRegistered(CLH_CID)) {
    registrar.registerFactory(CLH_CID, "ewe Web command line", CLH_CONTRACT, commandLine);
  }
  Services.catMan.addCategoryEntry("command-line-handler", "a-ewe", CLH_CONTRACT, false, true);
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
  win.eweApi = API;
  win.windowUtils.loadSheetUsingURIString(SHEET, win.windowUtils.AUTHOR_SHEET);
  applyTheme(win);
  styleLauncher(win);
  addKeys(win);
  try {
    lazy.EweSidebar.buildSidebar(win, API);
    lazy.EweWorkspaces.wireWorkspaces(win);
  } catch (e) {
    console.error("ewe: sidebar", e);
  }
  try {
    lazy.EweSplit.decorate(win);
  } catch (e) {
    console.error("ewe: split", e);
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
  /** the sidecar (EweCore); the old name, kept for tests */
  get core() {
    return lazy.EweCore;
  },
  started: false,

  init() {
    if (this.started) {
      return;
    }
    this.started = true;
    // Remote workspaces first, before any window or restored tab: a remote
    // container's requests must never find the filter missing (fail closed).
    try {
      lazy.EweRemote.init();
    } catch (e) {
      console.error("ewe: remote", e);
    }
    try {
      registerCommandLine();
    } catch (e) {
      console.error("ewe: command line", e);
    }
    // the sidecar's live events
    lazy.EweCore.on("theme", () => {
      for (const win of Services.wm.getEnumerator("navigator:browser")) {
        applyTheme(win);
      }
    });
    lazy.EweCore.on("account", () => {
      lazy.EwePages.setAccount(lazy.EweCore.account, () => manageAccount());
      for (const win of Services.wm.getEnumerator("navigator:browser")) {
        if (win.eweDecorated) {
          lazy.EweSidebar.renderAccount(win, API);
        }
      }
    });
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
    lazy.EweCore.onStart = () =>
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
        // A page with a password field (or a username-first sign-in) starts
        // it too: that is where Safe offers its logins before anyone asks
        // (DOM events Gecko sends whatever Firefox's own manager is doing).
        events: {
          pointerdown: { capture: true },
          keydown: { capture: true },
          focusin: { capture: true },
          DOMFormHasPassword: {},
          DOMInputPasswordAdded: {},
          DOMPossibleUsernameInputAdded: {},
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
    lazy.EweCore.start();
  },

  /** For tests: the workspace model of a window. */
  workspaces(win) {
    return lazy.EweWorkspaces.wsState(win);
  },
  activate(win, id) {
    return lazy.EweWorkspaces.activateWs(win, id);
  },
  newWorkspace(win) {
    return lazy.EweWorkspaces.newWs(win);
  },
};
