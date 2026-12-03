/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Firefox's own pages (Settings, Add-ons, about:config, error pages, the
 * split view's tab picker, …) follow ewe, like the window around them.
 *
 * They were Firefox's: white or Firefox-grey with a purple accent, whatever
 * ewe's theme was, and Settings offered things ewe Web does not have
 * (a Mozilla account, Firefox's password manager, AI controls, …).
 *
 * Two user style sheets, registered with Firefox's style-sheet service so
 * they reach every process:
 *   - a generated one: ewe's tokens as they are right now (`--ewe-*`), and
 *     Firefox's design tokens filled from them. Made again when ewe's theme
 *     changes, so these pages change live with the rest.
 *   - pages.css: what Settings hides, and the few rules tokens cannot say.
 * Both are scoped to Firefox's own `about:` pages. Never web pages, never
 * `about:blank` or `about:srcdoc` (pages make those), never reader view
 * (it has its own colours).
 *
 * Web pages get ewe's light or dark through `ui.systemUsesDarkTheme`: to the
 * engine, ewe's variant IS the system's. Settings → Appearance → "Website
 * appearance" still lets a person choose otherwise.
 */

const TOKENS_URL = "resource://ewe/tokens.css";
const STATIC_SHEET = "resource://ewe/pages.css";
// Firefox's own pages; the three a web page can make or that have their own
// colours stay out. And the panels Firefox opens beside the sidebar (History,
// Bookmarks): they are documents of their own.
export const SCOPE =
  'regexp("about:(?!blank|srcdoc|reader).*"), url-prefix("chrome://browser/content/sidebar/")';

// Firefox's design tokens (161's names) ← ewe's. Its derived tokens (primary
// buttons, links, cards, inputs, …) are built from these with var(), so they follow.
const MAP = {
  "color-accent-primary": "accent",
  "color-accent-primary-hover": "accent-hover",
  "color-accent-primary-active": "accent-pressed",
  "text-color-accent-primary-selected": "on-accent",
  "button-text-color-primary": "on-accent",
  // the page is the App shell's pane (surface-raised, like the card it is
  // in); what sits on it is one step up
  "background-color-canvas": "surface-raised",
  "background-color-box": "surface-overlay",
  "background-color-box-info": "surface-sunken",
  "background-color-list-item-hover": "surface-hover",
  "table-row-background-color-alternate": "surface-overlay",
  "text-color": "text-primary",
  "text-color-deemphasized": "text-muted",
  "text-color-disabled": "text-disabled",
  "text-color-error": "danger",
  "link-color": "accent-text",
  "link-color-hover": "accent-text",
  "link-color-active": "accent-text",
  "link-color-visited": "accent-text",
  "border-color": "border-subtle",
  "border-color-card": "border-subtle",
  "border-color-deemphasized": "border-subtle",
  "border-color-interactive": "border-strong",
  // a field is sunken, as ewe's Text field is
  "input-background-color": "surface-sunken",
  "focus-outline-color": "focus-ring",
  "focus-outline-width": "focus-width",
  "background-color-critical": "danger-subtle",
  "background-color-information": "info-subtle",
  "background-color-success": "success-subtle",
  "background-color-warning": "warning-subtle",
  "icon-color-critical": "danger",
  "icon-color-information": "info",
  "icon-color-success": "success",
  "icon-color-warning": "warning",
  "border-radius-xsmall": "slight",
  "border-radius-small": "secondary",
  "border-radius-medium": "primary",
  "border-radius-large": "rounded",
  "button-border-radius": "primary",
  "font-size-root": "font-size-md",
};

const sss = Cc["@mozilla.org/content/style-sheet-service;1"].getService(Ci.nsIStyleSheetService);

let names = null; // the custom properties tokens.css defines
let liveSheet = null; // the generated sheet's URI
let liveText = "";
let staticDone = false;

function tokenNames() {
  if (!names) {
    const text = Cu.readUTF8URI(Services.io.newURI(TOKENS_URL));
    names = [...new Set([...text.matchAll(/^\s*--([a-z0-9-]+)\s*:/gm)].map(m => m[1]))];
  }
  return names;
}

// Settings' first pane, "Account and sync": Mozilla's account is not offered
// (pages.css), ewe's is shown. Who is signed in comes from ewe Sync through
// the sidecar; the row opens ewe Sync, where the account is managed (rule 6:
// nothing else has an account or a sync button). Built from the page's own
// elements, so it looks like the cards under it; put right after the pane's
// heading, outside the part of the pane Firefox redraws.
let account = null;
let manageAccount = () => {};
const accountCards = new Set(); // WeakRef<Element>

function accountText() {
  if (!account) {
    return "Nobody is signed in to ewe on this computer. Sign in with ewe Sync.";
  }
  let where = "";
  try {
    where = account.server ? new URL(account.server).host : "";
  } catch {}
  const who = [account.name, account.email].filter(Boolean).join(" · ");
  return `Signed in as ${who}${where ? ` on ${where}` : ""}. The account is managed in ewe Sync.`;
}

function fillAccountCard(card) {
  card.querySelector("moz-fieldset")?.setAttribute("description", accountText());
  card.querySelector("moz-box-button")?.setAttribute("label", account ? "Manage in ewe Sync" : "Sign in with ewe Sync");
}

function addAccountCard(doc) {
  const place = () => {
    if (doc.getElementById("ewe-account-card")) {
      return true;
    }
    const head = doc.querySelector('setting-pane[data-category="paneSync"] moz-page-header');
    if (!head) {
      return false;
    }
    const card = doc.createElement("div");
    card.id = "ewe-account-card";
    const mozCard = doc.createElement("moz-card");
    const set = doc.createElement("moz-fieldset");
    set.setAttribute("label", "ewe account");
    set.setAttribute("headinglevel", "3");
    const row = doc.createElement("moz-box-button");
    row.id = "ewe-account-manage";
    row.addEventListener("click", () => manageAccount());
    set.append(row);
    mozCard.append(set);
    card.append(mozCard);
    fillAccountCard(card);
    head.after(card);
    accountCards.add(Cu.getWeakReference(card));
    return true;
  };
  if (!place()) {
    // the pane is drawn when it is first shown
    const mo = new doc.defaultView.MutationObserver(() => place() && mo.disconnect());
    mo.observe(doc.documentElement, { subtree: true, childList: true });
  }
}

// Settings → Home and startup calls the home page "Firefox Home (Default)"
// (a toolkit string, not the branding's). It is ewe's page (EweHome.sys.mjs):
// the two menus' first choice says so. The options are drawn when the pane
// is first shown, and Fluent would put its words back while the l10n id
// stays, so the id goes and the label is ours.
const HOME_LABEL = "ewe Home (Default)";

function relabelHome(doc) {
  const fix = () => {
    for (const option of doc.querySelectorAll('[data-l10n-id="home-mode-choice-default-fx"]')) {
      doc.l10n?.setAttributes(option, "");
      option.removeAttribute("data-l10n-id");
      option.setAttribute("label", HOME_LABEL);
      if (option.localName !== "moz-option") {
        option.textContent = HOME_LABEL;
      }
    }
  };
  fix();
  const mo = new doc.defaultView.MutationObserver(fix);
  mo.observe(doc.documentElement, { subtree: true, childList: true });
  doc.defaultView.addEventListener("unload", () => mo.disconnect(), { once: true });
}

// The split view's tab picker (about:opentabs) keeps a purple wash of its own
// on the strip its search field sticks to, inside its element's shadow tree,
// where no style sheet of ours reaches: it gets one more sheet, adopted there
// once the element has drawn (before that, it would replace ours).
const PICKER_CSS = `
  .sticky-header {
    background: linear-gradient(to bottom, var(--ewe-surface-raised) 0 95%, transparent 100%) !important;
  }
`;

async function washPicker(doc) {
  const win = doc.defaultView;
  await win.customElements.whenDefined("splitview-opentabs");
  const host = doc.querySelector("splitview-opentabs");
  await host?.updateComplete;
  const root = host?.shadowRoot;
  if (!root) {
    return;
  }
  const sheet = new win.CSSStyleSheet();
  sheet.replaceSync(PICKER_CSS);
  root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
}

// The panels beside the sidebar (History, Bookmarks, …) are one element with
// a shadow tree each. Their empty states are Firefox's fox: the picture goes,
// the words stay.
const PANEL_CSS = `
  fxview-empty-state::part(image-container) {
    display: none !important;
  }
`;

async function quietPanel(doc) {
  const win = doc.defaultView;
  const host = doc.body?.firstElementChild;
  if (!host?.localName.includes("-")) {
    return;
  }
  await win.customElements.whenDefined(host.localName);
  await host.updateComplete;
  if (!host.shadowRoot) {
    return;
  }
  const sheet = new win.CSSStyleSheet();
  sheet.replaceSync(PANEL_CSS);
  host.shadowRoot.adoptedStyleSheets = [...host.shadowRoot.adoptedStyleSheets, sheet];
}

// Firefox's privileged pages load in this process: each document is
// announced here as it becomes interactive.
const pageObserver = {
  observe(doc) {
    try {
      const uri = doc?.documentURI ?? "";
      if (uri.startsWith("about:preferences") || uri.startsWith("about:settings")) {
        addAccountCard(doc);
        relabelHome(doc);
      } else if (uri.startsWith("about:opentabs")) {
        washPicker(doc).catch(e => console.error("ewe: the tab picker keeps its wash", e));
      } else if (uri.startsWith("chrome://browser/content/sidebar/")) {
        quietPanel(doc).catch(e => console.error("ewe: a sidebar panel keeps its picture", e));
      }
    } catch (e) {
      console.error("ewe: a Firefox page keeps its own look", e);
    }
  },
};

/** The generated sheet, from the tokens a browser window has right now. */
function build(win, variant) {
  const cs = win.getComputedStyle(win.document.documentElement);
  const lines = [];
  for (const name of tokenNames()) {
    const value = cs.getPropertyValue(`--${name}`).trim();
    if (value) {
      lines.push(`--ewe-${name}: ${value};`);
    }
  }
  for (const [theirs, ours] of Object.entries(MAP)) {
    lines.push(`--${theirs}: var(--ewe-${ours}) !important;`);
  }
  if (variant) {
    // light-dark() in a token, and Firefox's own form controls, take this
    lines.push(`color-scheme: ${variant} !important;`);
  }
  return `@-moz-document ${SCOPE} {\n:root {\n${lines.join("\n")}\n}\n}\n`;
}

export const EwePages = {
  /**
   * @param {Window} win      a browser window that has ewe's tokens applied
   * @param {?string} variant "dark", "light", or null while ewe's theme is unknown
   */
  refresh(win, variant) {
    try {
      if (!staticDone) {
        staticDone = true;
        const uri = Services.io.newURI(STATIC_SHEET);
        if (!sss.sheetRegistered(uri, sss.USER_SHEET)) {
          sss.loadAndRegisterSheet(uri, sss.USER_SHEET);
        }
        Services.obs.addObserver(pageObserver, "chrome-document-interactive");
        Services.obs.addObserver(pageObserver, "content-document-interactive");
      }
      // to the engine, ewe's variant is the system's: websites and Firefox's
      // pages get the same light or dark as the desktop
      const defaults = Services.prefs.getDefaultBranch("");
      if (variant === "dark" || variant === "light") {
        defaults.setIntPref("ui.systemUsesDarkTheme", variant === "dark" ? 1 : 0);
      }
      const text = build(win, variant);
      if (text === liveText) {
        return;
      }
      const uri = Services.io.newURI("data:text/css;charset=utf-8," + encodeURIComponent(text));
      sss.loadAndRegisterSheet(uri, sss.USER_SHEET);
      if (liveSheet && sss.sheetRegistered(liveSheet, sss.USER_SHEET)) {
        sss.unregisterSheet(liveSheet, sss.USER_SHEET);
      }
      liveSheet = uri;
      liveText = text;
    } catch (e) {
      console.error("ewe: Firefox's pages keep their own look", e);
    }
  },

  /**
   * Who is signed in to ewe (or null), and what opens ewe Sync. Settings pages
   * that are open follow.
   */
  setAccount(who, manage) {
    account = who ?? null;
    manageAccount = manage ?? manageAccount;
    for (const ref of [...accountCards]) {
      const card = ref.get();
      if (card?.isConnected) {
        fillAccountCard(card);
      } else {
        accountCards.delete(ref);
      }
    }
  },

  /** For tests: the generated sheet as text. */
  get text() {
    return liveText;
  },
};
