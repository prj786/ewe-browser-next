/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Workspaces: named sets of tabs in one window, each with a colour from
 * ewe's theme. Firefox's pinned tabs are the site grid every workspace
 * shares; every other tab belongs to one workspace, kept on the tab
 * (`ewe-ws`, also in SessionStore) and on the window (the list).
 *
 * A remote workspace browses from another of the owner's computers (ewe
 * Share, RFC-009): its tabs are in that computer's container, whose requests
 * leave only through `ewe-remote tunnel` (EweRemote.sys.mjs). A tab's
 * container decides where it belongs: a remote container's tab is only ever
 * in its computer's workspace, a local tab never in a remote one (a link
 * from another app while a remote workspace is in view opens in the last
 * local workspace). New tabs made while a remote workspace is in view are
 * made in its container.
 */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  EweCore: "resource://ewe/EweCore.sys.mjs",
  EweRemote: "resource://ewe/EweRemote.sys.mjs",
  EweSidebar: "resource://ewe/EweSidebar.sys.mjs",
});

const WS_KEY = "ewe-workspaces";
const TAB_WS_KEY = "ewe-ws";

// Workspace colours are theme tokens (owner, 2026-12-03: every colour from
// ewe Settings and the global theme). The keys are what a saved workspace
// stores; the order is the order new workspaces take them, far hues first.
export const WS_COLORS = {
  ewellow: "var(--accent)",
  sky: "var(--info)",
  mint: "var(--success)",
  coral: "var(--danger)",
  violet: "color-mix(in oklab, var(--info), var(--danger))",
  amber: "var(--warning)",
  rose: "color-mix(in oklab, var(--danger), var(--info) 30%)",
  slate: "var(--text-muted)",
};

/* ---------------------------------------------------------------- model */

export function wsState(win) {
  if (!win.eweWorkspaces) {
    let saved = null;
    try {
      saved = JSON.parse(win.SessionStore.getCustomWindowValue(win, WS_KEY) || "null");
    } catch {}
    win.eweWorkspaces = saved?.list?.length
      ? saved
      : { list: [{ id: "home", name: "Home", color: "ewellow" }], active: "home" };
    // a window always has a local workspace (where links from other apps go)
    if (!win.eweWorkspaces.list.some(w => !w.remote)) {
      win.eweWorkspaces.list.unshift({ id: "home", name: "Home", color: "ewellow" });
    }
  }
  return win.eweWorkspaces;
}

function saveWs(win) {
  win.SessionStore.setCustomWindowValue(win, WS_KEY, JSON.stringify(wsState(win)));
}

function wsById(win, id) {
  return wsState(win).list.find(w => w.id === id) ?? null;
}

export function activeWs(win) {
  const s = wsState(win);
  return wsById(win, s.active) ?? s.list[0];
}

/** Where local tabs go while a remote workspace is in view: the last local
 * workspace used, else the first. */
function localWs(win) {
  const s = wsState(win);
  const last = wsById(win, s.lastLocal);
  return last && !last.remote ? last : s.list.find(w => !w.remote);
}

function ucidOf(tab) {
  return tab.userContextId ?? (Number(tab.getAttribute("usercontextid")) || 0);
}

/** The workspace a tab is in. Its container has the last word. */
export function tabWs(win, tab) {
  const s = wsState(win);
  const id = tab.getAttribute(TAB_WS_KEY) || win.SessionStore.getCustomTabValue(tab, TAB_WS_KEY) || s.list[0].id;
  const computer = lazy.EweRemote.computerOf(ucidOf(tab));
  const ws = wsById(win, id);
  if (computer) {
    if (ws?.remote?.id === computer) {
      return ws.id;
    }
    return s.list.find(w => w.remote?.id === computer)?.id ?? id;
  }
  if (!ws || ws.remote) {
    return localWs(win).id;
  }
  return ws.id;
}

function setTabWs(win, tab, id) {
  tab.setAttribute(TAB_WS_KEY, id);
  win.SessionStore.setCustomTabValue(tab, TAB_WS_KEY, id);
}

/** A tab that just came: into the workspace its container says (a remote
 * tab with no workspace for its computer gets one). */
function adoptTab(win, tab) {
  const computer = lazy.EweRemote.computerOf(ucidOf(tab));
  if (computer && !wsState(win).list.some(w => w.remote?.id === computer)) {
    addRemoteWs(win, { id: computer, name: knownName(computer) }, { activate: false });
  }
  const had = tab.getAttribute(TAB_WS_KEY) || win.SessionStore.getCustomTabValue(tab, TAB_WS_KEY);
  // new tabs join the workspace in view, unless their container says otherwise
  if (!had) {
    tab.setAttribute(TAB_WS_KEY, activeWs(win).id);
  }
  const id = tabWs(win, tab);
  if (id !== had) {
    setTabWs(win, tab, id);
  }
}

export function activateWs(win, id) {
  const gBrowser = win.gBrowser;
  const state = wsState(win);
  const ws = wsById(win, id);
  if (!ws) {
    return;
  }
  state.active = id;
  if (!ws.remote) {
    state.lastLocal = id;
  }
  const mine = gBrowser.tabs.filter(t => tabWs(win, t) === id);
  if (!mine.includes(gBrowser.selectedTab)) {
    const target = mine.find(t => !t.pinned) ?? mine[0];
    if (target) {
      gBrowser.selectedTab = target;
    } else {
      const tab = gBrowser.addTrustedTab("about:home", ws.remote ? { userContextId: containerOf(ws) } : {});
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
  lazy.EweSidebar.setFloor(win, colour(ws));
  saveWs(win);
  render(win);
  const order = state.list.findIndex(w => w.id === id);
  if (win.eweLastWs !== undefined && win.eweLastWs !== order) {
    lazy.EweSidebar.slideContent(win, order > win.eweLastWs ? 1 : -1);
  }
  win.eweLastWs = order;
  if (ws.remote) {
    ensureTunnel(ws.remote.id);
  }
}

function nextColour(state) {
  const used = state.list.map(w => w.color);
  const order = Object.keys(WS_COLORS);
  return order.find(c => !used.includes(c)) ?? order[state.list.length % order.length];
}

export function newWs(win) {
  const state = wsState(win);
  let n = state.list.length + 1;
  while (state.list.some(w => w.name === `Workspace ${n}`)) {
    n++;
  }
  const id = Services.uuid.generateUUID().toString().slice(1, 9);
  state.list.push({ id, name: `Workspace ${n}`, color: nextColour(state) });
  activateWs(win, id);
}

/** A workspace that browses from `computer` ({id, name}); the one there is
 * when it already has one. */
export function addRemoteWs(win, computer, { activate = true } = {}) {
  const state = wsState(win);
  if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) {
    return null; // containers do not mix with private browsing
  }
  let ws = state.list.find(w => w.remote?.id === computer.id);
  if (!ws) {
    lazy.EweRemote.containerFor(computer.id, computer.name);
    ws = {
      id: Services.uuid.generateUUID().toString().slice(1, 9),
      name: computer.name,
      color: nextColour(state),
      remote: { id: computer.id, name: computer.name },
    };
    state.list.push(ws);
    saveWs(win);
  }
  if (activate) {
    activateWs(win, ws.id);
  } else {
    render(win);
  }
  return ws;
}

/** Close a workspace and its tabs. The last local workspace stays. */
export function closeWs(win, id) {
  const state = wsState(win);
  const ws = wsById(win, id);
  if (!ws || (!ws.remote && state.list.filter(w => !w.remote).length < 2)) {
    return false;
  }
  const tabs = win.gBrowser.tabs.filter(t => !t.pinned && tabWs(win, t) === id);
  const i = state.list.indexOf(ws);
  state.list.splice(i, 1);
  if (state.active === id) {
    activateWs(win, ws.remote ? localWs(win).id : state.list[Math.max(0, i - 1)].id);
  }
  if (tabs.length) {
    win.gBrowser.removeTabs(tabs, { animate: false });
  }
  saveWs(win);
  render(win);
  return true;
}

export function colour(ws) {
  return WS_COLORS[ws?.color] ?? WS_COLORS.ewellow;
}

function containerOf(ws) {
  return lazy.EweRemote.containerOf(ws.remote.id) ?? lazy.EweRemote.containerFor(ws.remote.id, ws.remote.name);
}

function render(win) {
  if (win.eweDecorated && win.eweApi) {
    lazy.EweSidebar.renderSwitch(win, win.eweApi);
  }
}

function renderAll() {
  for (const win of Services.wm.getEnumerator("navigator:browser")) {
    render(win);
  }
}

/* ---------------------------------------------------------------- remote */

// What ewe-remote says (shared by all windows, 15 s old at most), and each
// computer's tunnel: { phase: "connecting" | "ready" | "failed", error,
// message, pending, at }.
const STATUS_TTL_MS = 15_000;
const RETRY_GAP_MS = 5_000;
const remote = { status: null, at: 0, pending: null };
const tunnels = new Map();

function knownName(id) {
  return remote.status?.computers?.find(c => c.id === id)?.name ?? "another computer";
}

/** The computers this one can browse from: paired, not itself; `usable`
 * when it shares. Nothing (and no menu) when ewe Remote is not here. */
export async function remoteChoices({ maxAge = STATUS_TTL_MS, wait = 1500 } = {}) {
  if (!remote.status || Date.now() - remote.at > maxAge) {
    remote.pending ??= lazy.EweCore.request("remote.status")
      .then(s => {
        remote.status = s;
        remote.at = Date.now();
      })
      .catch(() => {})
      .finally(() => (remote.pending = null));
    // the menu does not wait long for a slow answer: it shows what it has
    await Promise.race([remote.pending, new Promise(r => lazy.setTimeout(r, wait))]);
  }
  const s = remote.status;
  if (!s?.available) {
    return [];
  }
  return s.computers
    .filter(c => c.paired && c.id !== s.thisId)
    .map(c => ({ id: c.id, name: c.name, online: c.online, usable: c.sharing }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

export function tunnelState(computerId) {
  return tunnels.get(computerId) ?? null;
}

/** Open (or reuse) the tunnel to a computer; its container's requests go
 * through it from then on. `force` when the one there stopped answering. */
export function ensureTunnel(computerId, force = false) {
  const ucid = lazy.EweRemote.containerOf(computerId);
  if (ucid === null) {
    return Promise.resolve(null);
  }
  let t = tunnels.get(computerId);
  if (!t) {
    t = { phase: "idle", error: null, message: null, pending: null, at: 0 };
    tunnels.set(computerId, t);
  }
  if (t.pending) {
    return t.pending;
  }
  // a tunnel that is set (this run) is used until it stops answering
  if (!force && lazy.EweRemote.port(ucid)) {
    if (t.phase !== "ready") {
      t.phase = "ready";
      t.at = Date.now();
      renderAll();
    }
    return Promise.resolve({ ok: true, port: lazy.EweRemote.port(ucid) });
  }
  t.phase = "connecting";
  t.at = Date.now();
  renderAll();
  t.pending = lazy.EweCore.request("remote.tunnel", { id: computerId })
    .catch(e => ({ ok: false, error: "tunnel", message: String(e?.message ?? e) }))
    .then(r => {
      t.pending = null;
      t.at = Date.now();
      if (r?.ok && Number.isInteger(r.port)) {
        lazy.EweRemote.setTunnel(ucid, r.port);
        t.phase = "ready";
        t.error = t.message = null;
        reloadFailed(ucid);
      } else {
        lazy.EweRemote.dropTunnel(ucid);
        t.phase = "failed";
        t.error = r?.error ?? "tunnel";
        t.message = r?.message ?? null;
      }
      renderAll();
      return r;
    });
  return t.pending;
}

/** The far side's tabs that could not load (no tunnel yet, or it died) load
 * again once it is there. */
function reloadFailed(ucid) {
  for (const win of Services.wm.getEnumerator("navigator:browser")) {
    for (const tab of win.gBrowser.tabs) {
      const b = tab.linkedBrowser;
      if (ucidOf(tab) === ucid && (tab.eweTunnelFailed || b?.documentURI?.spec?.startsWith("about:neterror"))) {
        tab.eweTunnelFailed = false;
        b.reload();
      }
    }
  }
}

// a remote tab that hit the proxy (no tunnel, or a dead one) asks for one
const PROXY_ERRORS = new Set(
  ["NS_ERROR_PROXY_CONNECTION_REFUSED", "NS_ERROR_UNKNOWN_PROXY_HOST", "NS_ERROR_PROXY_BAD_GATEWAY", "NS_ERROR_PROXY_GATEWAY_TIMEOUT"]
    .map(n => Cr[n])
    .filter(Boolean)
);

function watchTunnelErrors(win) {
  win.gBrowser.addTabsProgressListener({
    onStateChange(browser, webProgress, request, flags, status) {
      if (!webProgress?.isTopLevel || !(flags & Ci.nsIWebProgressListener.STATE_STOP) || !PROXY_ERRORS.has(status)) {
        return;
      }
      const tab = win.gBrowser.getTabForBrowser(browser);
      const computer = tab && lazy.EweRemote.computerOf(ucidOf(tab));
      if (!computer) {
        return;
      }
      tab.eweTunnelFailed = true;
      const t = tunnels.get(computer);
      if (t?.pending) {
        return; // being opened: its tabs load again when it is there
      }
      if (t && Date.now() - t.at < RETRY_GAP_MS) {
        // opened a moment ago and failing already (ewe-remote handed back a
        // tunnel that does not answer): say so and wait for Try again, never
        // ask again and again by itself
        if (t.phase === "ready") {
          t.phase = "failed";
          t.error = "tunnel";
          t.message = null;
          lazy.EweRemote.dropTunnel(lazy.EweRemote.containerOf(computer));
          renderAll();
        }
        return;
      }
      // a fresh failure: the tunnel died (or was never opened); open it again
      ensureTunnel(computer, t?.phase === "ready");
    },
  });
}

/** "Try again" on a remote workspace that could not connect. */
export function retryRemote(win) {
  const ws = activeWs(win);
  if (ws?.remote) {
    ensureTunnel(ws.remote.id, true);
  }
}

/* ---------------------------------------------------------------- window */

/** New tabs made while a remote workspace is in view are made in its
 * container: Ctrl T, the command bar, New tab. Links from other apps
 * (`fromExternal`), restored tabs and tabs whose container was named keep
 * the one they have. */
function wrapAddTab(win) {
  const g = win.gBrowser;
  const original = g.addTab;
  g.addTab = function (uri, params = {}) {
    try {
      const ws = activeWs(win);
      const restoring = params.bulkOrderedOpen || params.insertTab === false || params.skipLoad;
      // only when nobody said which container (the command bar, New tab,
      // Firefox's own new tabs); one asked for by name is kept, and a local
      // one then goes to a local workspace (a pinned site's link, say)
      const unsaid = params.userContextId === undefined || params.userContextId === null;
      if (ws?.remote && unsaid && !params.fromExternal && !restoring && !lazy.PrivateBrowsingUtils.isWindowPrivate(win)) {
        params = { ...params, userContextId: containerOf(ws) };
      }
    } catch (e) {
      console.error("ewe: a new tab's workspace", e);
    }
    return original.call(this, uri, params);
  };
}

/** Session restore has put back what this window had: its workspaces and
 * each tab's (SessionStore keeps both). The tabs were made before their
 * saved values came back, and the list was read before it came back too
 * (0.1.0 lost every workspace on a restart: all tabs in Home), so both are
 * read again now. A remote workspace made in the meantime (a restored tab
 * of a remote container) is kept. */
function restored(win) {
  const made = win.eweWorkspaces;
  win.eweWorkspaces = null;
  const s = wsState(win);
  for (const w of made?.list ?? []) {
    if (w.remote && !s.list.some(x => x.remote?.id === w.remote.id)) {
      s.list.push(w);
    }
  }
  for (const tab of win.gBrowser.tabs) {
    const saved = win.SessionStore.getCustomTabValue(tab, TAB_WS_KEY);
    if (saved) {
      tab.setAttribute(TAB_WS_KEY, saved);
    }
    adoptTab(win, tab);
  }
  win.eweLastWs = undefined; // no slide for this
  activateWs(win, activeWs(win).id);
}

/** Tabs follow their workspace: new ones join the one in view (or the one
 * their container says); picking a tab of another workspace (all-tabs
 * menu, a link from another app) switches to it. */
export function wireWorkspaces(win) {
  const gBrowser = win.gBrowser;
  wrapAddTab(win);
  watchTunnelErrors(win);
  gBrowser.tabContainer.addEventListener("TabOpen", e => adoptTab(win, e.target));
  win.addEventListener("SSWindowRestored", () => {
    try {
      restored(win);
    } catch (e) {
      console.error("ewe: restoring workspaces", e);
    }
  });
  gBrowser.tabContainer.addEventListener("TabSelect", e => {
    const id = tabWs(win, e.target);
    if (id !== wsState(win).active && !e.target.pinned) {
      activateWs(win, id);
    }
  });
  for (const tab of gBrowser.tabs) {
    adoptTab(win, tab);
  }
  activateWs(win, activeWs(win).id);
  // ask ewe-remote once, early, so the + menu has its answer
  if (!lazy.PrivateBrowsingUtils.isWindowPrivate(win)) {
    lazy.setTimeout(() => remoteChoices({ wait: 0 }).then(() => renderAll()), 2000);
  }
}

/* ---------------------------------------------------------------- command line */

/** `ewe-web --ewe-remote-workspace <computer>` (ewe's Remote page, "Browse
 * from"): that computer's workspace, in the window used last — made when
 * there is none. The computer is an id or a name, as ewe-remote knows it;
 * one this computer cannot browse from is refused with the reason. */
export async function openRemoteFromCommandLine(key) {
  const wanted = String(key ?? "").trim();
  const choices = await remoteChoices({ maxAge: 0, wait: 6000 });
  const lower = wanted.toLowerCase();
  const byName = choices.filter(c => c.name.toLowerCase() === lower);
  const computer = choices.find(c => c.id === wanted) ?? (byName.length === 1 ? byName[0] : null);
  const win = Services.wm.getMostRecentWindow("navigator:browser");
  if (!win) {
    return { ok: false, error: "no-window" };
  }
  if (!computer) {
    lazy.EweSidebar.showToast(win, `No computer named ${wanted} to browse from`, null, null);
    return { ok: false, error: "not-found" };
  }
  if (!computer.usable) {
    lazy.EweSidebar.showToast(win, `${computer.name} isn’t sharing`, null, null);
    return { ok: false, error: "not-sharing" };
  }
  addRemoteWs(win, computer);
  win.focus();
  return { ok: true, id: computer.id };
}

export const EweWorkspaces = {
  openRemoteFromCommandLine,
  WS_COLORS,
  wsState,
  activeWs,
  tabWs,
  activateWs,
  newWs,
  addRemoteWs,
  closeWs,
  colour,
  remoteChoices,
  tunnelState,
  ensureTunnel,
  retryRemote,
  wireWorkspaces,
};
