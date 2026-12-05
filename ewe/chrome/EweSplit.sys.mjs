/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Split view: two pages side by side (Firefox 161's own split view, which
 * pairs two tabs and draws a splitter and a footer per pane).
 *
 * The way in is a drag (owner, 2026-12-04: "split view with drag and
 * dropping, not with button click"): drag a tab from the sidebar onto the
 * page, and the page shows where it would go — the left half or the right
 * half. Drop it there and the two are a pair. Dropped on a pair, it takes
 * the place of the pane under it (that tab goes back to the list). A pinned
 * site dropped on the page opens beside it as a tab of its own.
 *
 * Without the drop zones, a tab dropped on the page was torn off into a new
 * window (Firefox's "detach", for any drop away from the tab strip). So the
 * page takes EVERY drag from the tab strip — a tab, a split pair (Firefox
 * drags the whole pair when one half is pressed) or a group's label — and
 * what cannot go beside the page goes back where it was. Torn off into a
 * window is only ever a drop outside the window.
 *
 * Ctrl Shift S still splits from the keyboard (Firefox's tab picker as the
 * second pane), and Shift Enter in the command bar opens beside.
 */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  EwePeek: "resource://ewe/EwePeek.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

const XHTML = "http://www.w3.org/1999/xhtml";
const SVG = "http://www.w3.org/2000/svg";
const TAB_DROP_TYPE = "application/x-moz-tabbrowser-tab";
// Lucide's columns-2, as the sidebar's other glyphs
const SPLIT_GLYPH = "M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z M12 3v18";

/** Ctrl Shift S: side by side. A peek goes beside the page it came from; a
 * tab that is in a pair leaves it; any other tab gets Firefox's tab picker
 * as its second pane (pick an open tab there, or type an address). Pinned
 * sites stay whole: Firefox does not split them. */
export function splitView(win) {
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
export function openBeside(win, open) {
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

/* ---------------------------------------------------------------- drag */

function el(doc, tag, attrs = {}, kids = []) {
  const e = doc.createElementNS(XHTML, tag);
  for (const [k, v] of Object.entries(attrs)) {
    e.setAttribute(k, v);
  }
  for (const k of kids) {
    e.append(k);
  }
  return e;
}

function glyph(doc) {
  const svg = doc.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "ewe-glyph");
  svg.setAttribute("aria-hidden", "true");
  const path = doc.createElementNS(SVG, "path");
  path.setAttribute("d", SPLIT_GLYPH);
  svg.append(path);
  return svg;
}

/** Can `tab` go beside `page`? A tab of this window (not a pair, not a
 * group's label) other than the page itself or its other half. */
function canGoBeside(win, tab, page) {
  // (Firefox 161 has no `ownerGlobal` here: the document's window)
  if (!tab || tab.localName !== "tab" || tab.ownerDocument?.defaultView !== win || tab.closing) {
    return false;
  }
  if (!page || page.closing || tab === page || (page.splitview && page.splitview === tab.splitview)) {
    return false; // the page itself, or the other half of the pair in view
  }
  if (lazy.EwePeek.current(win) || page.pinned) {
    return false; // a peek is over the page; a pinned site stays whole
  }
  return true;
}

/** What a DataTransfer from Firefox's tab strip carries: a tab, a split pair
 * (its <tab-split-view-wrapper>) or a group's label; null for anything else. */
function itemIn(dt) {
  if (!dt?.types?.includes(TAB_DROP_TYPE)) {
    return null;
  }
  try {
    return dt.mozGetDataAt(TAB_DROP_TYPE, 0);
  } catch {
    return null;
  }
}

/** The side under the pointer: the left or the right half of the page. */
function sideAt(zone, event) {
  const r = zone.getBoundingClientRect();
  const left = event.clientX - r.left < r.width / 2;
  const rtl = zone.ownerDocument.defaultView.getComputedStyle(zone).direction === "rtl";
  return left !== rtl ? "left" : "right";
}

/** Put `tab` on `side` of `page` (a new pair, or in place of the pane on
 * that side of the pair `page` is in). */
export function dropBeside(win, tab, side, page = win.gBrowser.selectedTab) {
  const g = win.gBrowser;
  let incoming = tab;
  if (tab.pinned) {
    // a pinned site stays in the grid: its page opens beside as a tab
    const spec = tab.linkedBrowser?.currentURI?.spec ?? "about:home";
    incoming = g.addTrustedTab(spec, { userContextId: page.userContextId, inBackground: true });
  }
  incoming.splitview?.unsplitTabs("ewe_drag");
  let pair;
  if (page.splitview) {
    const [a, b] = page.splitview.tabs;
    page.splitview.unsplitTabs("ewe_drag");
    pair = side === "left" ? [incoming, b] : [a, incoming];
  } else {
    pair = side === "left" ? [incoming, page] : [page, incoming];
  }
  const anchor = pair.find(t => t !== incoming);
  const view = g.addTabSplitView(pair, { insertBefore: anchor });
  if (view) {
    g.selectedTab = incoming;
  }
  return view;
}

/** The drop zones over the page while a tab is dragged. Hidden (and taking
 * no events) at any other time. */
function wireDrop(win) {
  const doc = win.document;
  const root = doc.documentElement;
  const box = doc.getElementById("tabbrowser-tabbox");
  if (!box) {
    return;
  }
  const label = el(doc, "span", { class: "ewe-split-label" }, [glyph(doc), el(doc, "span", {}, ["Open here"])]);
  const ghost = el(doc, "div", { class: "ewe-split-ghost" }, [label]);
  const zone = el(doc, "div", { id: "ewe-split-drop", "aria-hidden": "true" }, [ghost]);
  box.append(zone);

  // the drag under way: { tab, item, page, allowed, shown } — `tab` is the
  // tab pressed (none for a group's label), `item` what Firefox carries (the
  // tab, its pair, or the label), `page` what was in view before the press
  // that started it (Firefox selects a tab when it is pressed, so by the time
  // a drag starts the dragged tab is in view), `allowed` whether the tab may
  // go beside that page; when not, the zone only holds the drag ("hold"): a
  // drop on the page puts it back instead of tearing it off into a window
  let drag = null;
  let before = null;
  const g = win.gBrowser;
  const clear = () => {
    root.removeAttribute("ewe-tab-drag");
    zone.removeAttribute("side");
  };
  const end = () => {
    clear();
    drag = null;
  };
  doc.getElementById("tabbrowser-tabs")?.addEventListener(
    "mousedown",
    e => {
      before = e.button === 0 ? g.selectedTab : null;
    },
    true
  );
  // something starts moving in the tab strip: the zones take the page's
  // pointer events (so the page underneath does not get the drag). Firefox's
  // tab strip stops dragstart where it handles it, so this listens on the way
  // down; the drag's data is Firefox's to fill, so what moves is taken from
  // the event's target and checked against the data once the event is through.
  doc.addEventListener(
    "dragstart",
    e => {
      if (!e.target.closest?.("#tabbrowser-tabs")) {
        return;
      }
      const tab = e.target.closest("tab");
      // what Firefox carries: a half of a pair drags the pair, a label its group
      const item = tab?.splitview ?? tab ?? e.target.closest(".tab-group-label");
      const page = before && before !== tab && before.isConnected ? before : g.selectedTab;
      before = null;
      if (!item) {
        return;
      }
      const allowed = !!tab && canGoBeside(win, tab, page);
      drag = { tab, item, page, allowed, shown: false };
      root.setAttribute("ewe-tab-drag", allowed ? "true" : "hold");
      const dt = e.dataTransfer;
      lazy.setTimeout(() => {
        if (drag?.item === item && itemIn(dt) !== item) {
          end(); // Firefox did not start this drag (a pair whose tabs are hidden)
        }
      }, 0);
    },
    true
  );
  zone.addEventListener("dragover", e => {
    if (!drag || itemIn(e.dataTransfer) !== drag.item) {
      return;
    }
    // whatever came from the strip may be let go over the page
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (!drag.allowed || !canGoBeside(win, drag.tab, drag.page)) {
      return; // held: no side, the page stays as it is
    }
    // over the page: the page it goes beside is the one in view
    if (g.selectedTab !== drag.page && !(drag.page.splitview && drag.page.splitview === g.selectedTab.splitview)) {
      drag.shown = g.selectedTab;
      g.selectedTab = drag.page;
    }
    const side = sideAt(zone, e);
    if (zone.getAttribute("side") !== side) {
      zone.setAttribute("side", side);
    }
  });
  zone.addEventListener("dragleave", e => {
    if (zone.contains(e.relatedTarget)) {
      return;
    }
    zone.removeAttribute("side");
    // back over the sidebar: as Firefox had it, the dragged tab in view
    if (drag?.shown && drag.shown.isConnected) {
      g.selectedTab = drag.shown;
      drag.shown = false;
    }
  });
  zone.addEventListener("drop", e => {
    const item = itemIn(e.dataTransfer);
    const side = zone.getAttribute("side") || sideAt(zone, e);
    const d = drag;
    end();
    if (!d || item !== d.item) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    // the move counts as done: Firefox's drag end keeps it in this window (a
    // held drag goes back where it was; a group's label opens its group again)
    e.dataTransfer.dropEffect = "move";
    if (!d.allowed || !canGoBeside(win, d.tab, d.page)) {
      return;
    }
    try {
      // a half of a pair: that tab leaves its pair (dropBeside unsplits it)
      dropBeside(win, d.tab, side, d.page);
    } catch (err) {
      console.error("ewe: split by drag", err);
    }
  });
  // however the drag ends (a drop anywhere, Esc, out of the window); and
  // never stuck over the page: a press means no drag is running
  doc.addEventListener("dragend", end, true);
  doc.addEventListener("drop", () => lazy.setTimeout(end, 0), true);
  win.addEventListener("mouseup", end, true);
}

export function decorate(win) {
  wireDrop(win);
}

export const EweSplit = { splitView, openBeside, dropBeside, decorate };
