/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Peek: Alt-click a link and it opens in a popup view over the page you are
 * on (owner, 2026-12-03; what Zen calls Glance and Arc called Peek). Look,
 * then close it (Esc, or a click beside it), keep it as a tab, or put it
 * side by side with the page it came from.
 *
 * A peek is a real tab, so everything works in it (Safe, sign-ins, find,
 * history, add-ons). It belongs to the tab it was opened from:
 *   - it has no row in the sidebar; the row of its page stands for both
 *   - while it is in view, its page stays painted under it, dimmed
 *   - go to another tab and come back, and the peek is still there
 *   - close the page and its peek closes with it
 *
 * Firefox does nothing on a plain Alt-click of a link, and its click handler
 * tells listeners about every modified link click: that is the hook
 * (ClickHandlerParent.addContentClickListener). No page script, no patch.
 */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  ClickHandlerParent: "resource:///actors/ClickHandlerParent.sys.mjs",
  E10SUtils: "resource://gre/modules/E10SUtils.sys.mjs",
  EweSidebar: "resource://ewe/EweSidebar.sys.mjs",
});

const XHTML = "http://www.w3.org/1999/xhtml";
const SVG = "http://www.w3.org/2000/svg";

// Lucide's outline glyphs (24 grid, stroke from CSS), the design system's set
const GLYPH = {
  close: "M18 6 6 18 M6 6l12 12",
  expand: "M15 3h6v6 M9 21H3v-6 M21 3l-7 7 M3 21l7-7",
  split: "M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z M12 3v18",
};

function toolButton(doc, name, label, run) {
  const b = doc.createElementNS(XHTML, "button");
  b.className = `ewe-btn ewe-peek-${name}`;
  b.title = label;
  b.setAttribute("aria-label", label);
  const svg = doc.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "ewe-glyph");
  svg.setAttribute("aria-hidden", "true");
  const path = doc.createElementNS(SVG, "path");
  path.setAttribute("d", GLYPH[name]);
  svg.append(path);
  b.append(svg);
  b.addEventListener("click", run);
  return b;
}

function panelOf(win, tab) {
  return tab?.linkedPanel ? win.document.getElementById(tab.linkedPanel) : null;
}

function alive(tab) {
  return !!tab && tab.isConnected && !tab.closing;
}

export const EwePeek = {
  started: false,

  /** Once per app. */
  init() {
    if (this.started) {
      return;
    }
    this.started = true;
    lazy.ClickHandlerParent.addContentClickListener(this);
  },

  /** Firefox's click handler: every link click with a modifier or the middle button. */
  onContentClick(browser, data) {
    if (!data?.href || data.button !== 0 || !data.altKey || data.ctrlKey || data.shiftKey || data.metaKey) {
      return;
    }
    const win = browser?.ownerDocument?.defaultView;
    const tab = win?.gBrowser?.getTabForBrowser(browser);
    if (!tab || !win.ewePeekWired) {
      return;
    }
    // the same parameters Firefox gives a link it opens in a new tab
    const params = {
      charset: browser.characterSet,
      referrerInfo: lazy.E10SUtils.deserializeReferrerInfo(data.referrerInfo),
      isContentWindowPrivate: data.isContentWindowPrivate,
      originPrincipal: data.originPrincipal,
      originStoragePrincipal: data.originStoragePrincipal,
      triggeringPrincipal: data.triggeringPrincipal,
      policyContainer: data.policyContainer ? lazy.E10SUtils.deserializePolicyContainer(data.policyContainer) : null,
      frameID: data.frameID,
      openerBrowser: browser,
      hasValidUserGestureActivation: true,
      triggeringRemoteType: browser.remoteType,
      allowInheritPrincipal: true,
    };
    if (data.originAttributes?.userContextId) {
      params.userContextId = data.originAttributes.userContextId;
    }
    if (tab.ewePeekParent) {
      // Alt-click inside a peek: the peek goes there
      win.openLinkIn(data.href, "current", { ...params, targetBrowser: browser });
      return;
    }
    this.open(win, tab, data.href, params);
  },

  /** Per window: the tab events, Esc, the click beside a peek, the page menu's row. */
  decorate(win) {
    if (win.ewePeekWired) {
      return;
    }
    win.ewePeekWired = true;
    const doc = win.document;
    const g = win.gBrowser;

    g.tabContainer.addEventListener("TabSelect", e => {
      const tab = e.target;
      const prev = e.detail?.previousTab;
      if (alive(tab.ewePeek)) {
        // the row of a page that has a peek: the peek is what is in view
        g.selectedTab = tab.ewePeek;
        return;
      }
      if (prev?.ewePeekParent && prev !== tab) {
        this.hide(win, prev);
      }
      if (tab.ewePeekParent) {
        this.show(win, tab);
      }
    });
    g.tabContainer.addEventListener("TabClose", e => {
      const tab = e.target;
      if (tab.ewePeekParent) {
        // closed by Firefox's own means (Ctrl W): back to its page
        const page = tab.ewePeekParent;
        const inView = tab.selected;
        this.unlink(win, tab);
        if (inView && alive(page)) {
          g.selectedTab = page;
        }
      } else if (tab.ewePeek) {
        const peek = tab.ewePeek;
        this.unlink(win, peek);
        if (alive(peek)) {
          g.removeTab(peek, { animate: false });
        }
      }
    });

    // a click beside the peek (on the dimmed page) closes it
    g.tabpanels.addEventListener("mousedown", e => {
      const peek = g.selectedTab;
      if (e.button === 0 && peek.ewePeekParent && !panelOf(win, peek)?.contains(e.target)) {
        this.close(win, peek);
      }
    });

    // Esc, when the page in the peek did not take it (a <key> gets a key
    // only then). First in the keyset and off until a peek is in view, so it
    // comes before Firefox's own Esc (stop loading) only then.
    const key = doc.createXULElement("key");
    key.id = "ewe-key-peek-close";
    key.setAttribute("keycode", "VK_ESCAPE");
    key.setAttribute("disabled", "true");
    key.addEventListener("command", () => this.close(win));
    doc.getElementById("mainKeyset").prepend(key);

    // the page menu: "Open Link in Peek", under Firefox's "Open Link in Split View"
    const menu = doc.getElementById("contentAreaContextMenu");
    const after = doc.getElementById("context-openlinkinsplitview") ?? doc.getElementById("context-openlinkintab");
    if (menu && after) {
      const item = doc.createXULElement("menuitem");
      item.id = "ewe-context-peek";
      item.setAttribute("label", "Open Link in Peek");
      item.setAttribute("accesskey", "k");
      item.addEventListener("command", () => this.openFromMenu(win));
      after.after(item);
      menu.addEventListener("popupshowing", e => {
        if (e.target === menu) {
          // shown for what Firefox would open in a tab
          item.hidden = doc.getElementById("context-openlinkintab")?.hidden ?? true;
        }
      });
    }
  },

  /** The page menu's row: the link under the pointer, as Firefox's own rows open it. */
  openFromMenu(win) {
    const cm = win.gContextMenu;
    const page = win.gBrowser.getTabForBrowser(cm?.browser);
    if (!cm?.linkURL || !page) {
      return;
    }
    this.open(win, page.ewePeekParent ?? page, cm.linkURL, cm._openLinkInParameters({
      userContextId: page.userContextId ?? 0,
      ...cm._getGlobalHistoryOptions(),
    }));
  },

  /** Open `url` in a peek over `page` (a tab). One peek per page: a new one takes its place. */
  open(win, page, url, params = {}) {
    const g = win.gBrowser;
    if (alive(page.ewePeek)) {
      const old = page.ewePeek;
      this.unlink(win, old);
      g.removeTab(old, { animate: false });
    }
    win.openLinkIn(url, "tab", {
      ...params,
      inBackground: false,
      relatedToCurrent: true,
      resolveOnNewTabCreated: browser => {
        const peek = g.getTabForBrowser(browser);
        if (!peek || !alive(page)) {
          return;
        }
        peek.ewePeekParent = page;
        page.ewePeek = peek;
        peek.setAttribute("ewe-peek", "true");
        page.setAttribute("ewe-peek-parent", "true");
        peek.ewePeekFresh = true; // it comes in once
        if (peek.selected) {
          this.show(win, peek);
        } else {
          g.selectedTab = peek;
        }
      },
    });
  },

  /** The peek comes into view over its page. */
  show(win, peek) {
    const page = peek.ewePeekParent;
    const g = win.gBrowser;
    const over = panelOf(win, peek);
    if (!alive(page) || !over) {
      this.unlink(win, peek);
      return;
    }
    const root = win.document.documentElement;
    // closing the peek goes back to its page
    peek.owner = page;
    // its page stays painted under it (Firefox keeps a browser painting for
    // print preview the same way)
    g.activateBrowserForPrintPreview(page.linkedBrowser);
    panelOf(win, page)?.classList.add("ewe-peek-under");
    over.classList.add("ewe-peek-panel");
    this.tools(win, over, peek);
    page.setAttribute("ewe-peek-open", "true");
    root.setAttribute("ewe-peek", "true");
    win.document.getElementById("ewe-key-peek-close")?.removeAttribute("disabled");
    if (peek.ewePeekFresh) {
      peek.ewePeekFresh = false;
      this.comeIn(win, over);
    }
  },

  /** Out of view (another tab was picked); the peek stays with its page. */
  hide(win, peek) {
    const page = peek.ewePeekParent;
    const g = win.gBrowser;
    const root = win.document.documentElement;
    panelOf(win, peek)?.classList.remove("ewe-peek-panel");
    if (page) {
      panelOf(win, page)?.classList.remove("ewe-peek-under");
      page.removeAttribute("ewe-peek-open");
      const browser = page.linkedBrowser;
      if (browser && g._printPreviewBrowsers.delete(browser)) {
        browser.docShellIsActive = g.shouldActivateDocShell(browser);
      }
    }
    if (!g.selectedTab?.ewePeekParent || g.selectedTab === peek) {
      root.removeAttribute("ewe-peek");
      win.document.getElementById("ewe-key-peek-close")?.setAttribute("disabled", "true");
    }
  },

  /** The peek and its page let go of each other: the peek is a tab like any other. */
  unlink(win, peek) {
    const page = peek.ewePeekParent;
    this.hide(win, peek);
    panelOf(win, peek)?.querySelector(":scope > .ewe-peek-tools")?.remove();
    peek.removeAttribute("ewe-peek");
    delete peek.ewePeekParent;
    delete peek.ewePeekFresh;
    if (page) {
      page.removeAttribute("ewe-peek-parent");
      delete page.ewePeek;
    }
  },

  /** The peek in view, or null. */
  current(win) {
    const tab = win.gBrowser.selectedTab;
    return tab?.ewePeekParent ? tab : null;
  },

  isPeek(tab) {
    return !!tab?.ewePeekParent;
  },

  /** Close the peek; its page is in view again. */
  close(win, peek = this.current(win)) {
    if (!peek) {
      return;
    }
    const g = win.gBrowser;
    const page = peek.ewePeekParent;
    const inView = peek.selected;
    this.unlink(win, peek);
    if (inView && alive(page)) {
      g.selectedTab = page;
    }
    g.removeTab(peek, { animate: false });
  },

  /** Keep the peek: it becomes a tab of its own, next to its page. */
  expand(win, peek = this.current(win)) {
    if (!peek) {
      return;
    }
    this.unlink(win, peek);
    win.gBrowser.selectedTab = peek;
    lazy.EweSidebar.riseContent(win);
  },

  /** The peek and its page, side by side (Firefox's split view). */
  split(win, peek = this.current(win)) {
    if (!peek) {
      return;
    }
    const g = win.gBrowser;
    const page = peek.ewePeekParent;
    this.unlink(win, peek);
    if (alive(page) && !page.pinned && !page.splitview) {
      g.addTabSplitView([page, peek], { insertBefore: page });
    }
    g.selectedTab = peek;
  },

  /** Its three controls, beside its top corner. */
  tools(win, panel, peek) {
    if (panel.querySelector(":scope > .ewe-peek-tools")) {
      return;
    }
    const doc = win.document;
    const box = doc.createElementNS(XHTML, "div");
    box.className = "ewe-peek-tools";
    box.setAttribute("role", "toolbar");
    box.setAttribute("aria-label", "Peek");
    box.append(
      toolButton(doc, "close", "Close (Esc)", () => this.close(win, peek)),
      toolButton(doc, "expand", "Open as a tab", () => this.expand(win, peek)),
      toolButton(doc, "split", "Open side by side (Ctrl Shift S)", () => this.split(win, peek))
    );
    // a press on a control is not a click beside the peek
    box.addEventListener("mousedown", e => e.stopPropagation());
    panel.append(box);
  },

  /** ewe's motion: a fade and a 4 px rise, from the live tokens. */
  comeIn(win, panel) {
    if (lazy.EweSidebar.reducedMotion(win)) {
      return;
    }
    const m = lazy.EweSidebar.motion(win);
    panel.animate(
      [{ transform: `translateY(${m.step}px) scale(0.985)`, opacity: 0 }, { transform: "none", opacity: 1 }],
      { duration: m.duration, easing: m.easing }
    );
  },
};
