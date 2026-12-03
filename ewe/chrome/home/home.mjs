/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * ewe Web's home page (about:home, about:newtab; EweHome.sys.mjs). It runs
 * in the parent process with chrome privileges, like Settings, so it asks
 * Firefox directly: the most visited sites from Places (the same query and
 * the same blocked list as Firefox's own new tab), suggestions from the
 * default search engine (Firefox's own controller, so Settings → Search
 * decides whether there are any).
 *
 * Everything it shows comes from pages you visited: titles and addresses
 * are only ever text (textContent, attributes), never markup.
 */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  NewTabUtils: "resource://gre/modules/NewTabUtils.sys.mjs",
  BrowserUtils: "resource://gre/modules/BrowserUtils.sys.mjs",
  PlacesUtils: "resource://gre/modules/PlacesUtils.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  SearchService: "moz-src:///toolkit/components/search/SearchService.sys.mjs",
  SearchSuggestionController: "moz-src:///toolkit/components/search/SearchSuggestionController.sys.mjs",
  EwePeek: "resource://ewe/EwePeek.sys.mjs",
});

const SVG = "http://www.w3.org/2000/svg";
const SITES = 8;
const SUGGESTIONS = 6;
// Settings → Home: "Web Search" and "Shortcuts" (activity stream's own prefs)
const PREF_SEARCH = "browser.newtabpage.activity-stream.showSearch";
const PREF_SITES = "browser.newtabpage.activity-stream.feeds.topsites";
const PREF_SUGGEST = "browser.search.suggest.enabled";

const $ = id => document.getElementById(id);
// Firefox 161 has no Services.search: the service is a module of its own
const engine = () => (isPrivate() ? lazy.SearchService.getDefaultPrivate() : lazy.SearchService.getDefault());
const chromeWin = () => window.browsingContext.topChromeWindow;
const isPrivate = () => lazy.PrivateBrowsingUtils.isContentWindowPrivate(window);

/* ------------------------------------------------------------ opening */

/** Where a click opens it: this tab, or a new one (middle click, Ctrl). */
function where(event) {
  return event ? lazy.BrowserUtils.whereToOpenLink(event, false, true) : "current";
}

function openURL(url, event) {
  const w = chromeWin();
  // Alt-click: a peek over this page, as on any link (EwePeek)
  if (event?.altKey && !event.ctrlKey && !event.shiftKey && !event.metaKey) {
    const tab = w.gBrowser.getTabForBrowser(window.browsingContext.embedderElement);
    if (tab) {
      lazy.EwePeek.open(w, tab, url);
      return;
    }
  }
  w.openTrustedLinkIn(url, where(event));
}

/** What was typed: an address, or a search with the default engine. */
async function go(text, event, asSearch = false) {
  const value = text.trim();
  if (!value) {
    return;
  }
  let url = null;
  if (!asSearch) {
    try {
      const info = Services.uriFixup.getFixupURIInfo(value, Ci.nsIURIFixup.FIXUP_FLAG_FIX_SCHEME_TYPOS);
      if (info.preferredURI && !info.keywordAsSent) {
        url = info.preferredURI.spec;
      }
    } catch {}
  }
  if (!url) {
    url = (await engine()).getSubmission(value).uri.spec;
  }
  openURL(url, event);
}

/* ------------------------------------------------------------ search */

let controller = null;
let shown = []; // the suggestions in the list
let picked = -1; // the row the arrow keys are on
let typed = ""; // what the person typed, while the arrows move

function glyph(d) {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "glyph");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG, "path");
  path.setAttribute("d", d);
  svg.append(path);
  return svg;
}
const SEARCH_GLYPH = "M3 11a8 8 0 1 0 16 0 8 8 0 1 0-16 0 M21 21l-4.34-4.34";

function closeSuggestions() {
  shown = [];
  picked = -1;
  $("suggest").hidden = true;
  $("suggest").replaceChildren();
  $("q").setAttribute("aria-expanded", "false");
  $("q").removeAttribute("aria-activedescendant");
}

function renderSuggestions(term, list) {
  const ul = $("suggest");
  shown = list;
  picked = -1;
  if (!list.length) {
    closeSuggestions();
    return;
  }
  ul.replaceChildren(...list.map((value, i) => {
    const li = document.createElement("li");
    li.id = `s${i}`;
    li.setAttribute("role", "option");
    li.setAttribute("aria-selected", "false");
    li.append(glyph(SEARCH_GLYPH));
    // the part that was typed is quieter; the rest is what the engine adds
    const text = document.createElement("span");
    if (value.toLowerCase().startsWith(term.toLowerCase())) {
      const t = document.createElement("span");
      t.className = "typed";
      t.textContent = value.slice(0, term.length);
      text.append(t, value.slice(term.length));
    } else {
      text.textContent = value;
    }
    li.append(text);
    li.addEventListener("mousedown", e => e.preventDefault()); // the field keeps focus
    li.addEventListener("click", e => {
      $("q").value = value;
      closeSuggestions();
      go(value, e, true);
    });
    return li;
  }));
  ul.hidden = false;
  $("q").setAttribute("aria-expanded", "true");
}

async function suggest(term) {
  if (!term.trim() || !Services.prefs.getBoolPref(PREF_SUGGEST, true)) {
    closeSuggestions();
    return;
  }
  controller ??= new lazy.SearchSuggestionController();
  let result;
  try {
    const priv = isPrivate();
    result = await controller.fetch({
      searchString: term,
      inPrivateBrowsing: priv,
      engine: await engine(),
      maxLocalResults: priv ? 0 : 2,
      maxRemoteResults: SUGGESTIONS,
    });
  } catch {
    return; // stopped by a newer fetch, or no network: nothing to show
  }
  if (!result || $("q").value !== term) {
    return;
  }
  const seen = new Set();
  const list = [];
  for (const entry of [...(result.local ?? []), ...(result.remote ?? [])]) {
    const value = entry?.value;
    if (value && !seen.has(value.toLowerCase()) && value.toLowerCase() !== term.trim().toLowerCase()) {
      seen.add(value.toLowerCase());
      list.push(value);
    }
  }
  renderSuggestions(term, list.slice(0, SUGGESTIONS));
}

function pick(i) {
  const rows = [...$("suggest").children];
  rows.forEach((li, k) => li.setAttribute("aria-selected", k === i ? "true" : "false"));
  picked = i;
  if (i >= 0) {
    $("q").value = shown[i];
    $("q").setAttribute("aria-activedescendant", rows[i].id);
  } else {
    $("q").value = typed;
    $("q").removeAttribute("aria-activedescendant");
  }
}

function wireSearch() {
  const q = $("q");
  q.addEventListener("input", () => {
    typed = q.value;
    suggest(q.value);
  });
  q.addEventListener("keydown", e => {
    if (e.isComposing) {
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!shown.length) {
        return;
      }
      e.preventDefault();
      // -1 is the field itself (what was typed), then the rows, round again
      const n = shown.length;
      let next = picked + (e.key === "ArrowDown" ? 1 : -1);
      if (next >= n) {
        next = -1;
      } else if (next < -1) {
        next = n - 1;
      }
      pick(next);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const fromList = picked >= 0;
      const value = q.value;
      closeSuggestions();
      go(value, e, fromList);
    } else if (e.key === "Escape") {
      if (shown.length) {
        e.preventDefault();
        pick(-1);
        closeSuggestions();
      } else if (q.value) {
        e.preventDefault();
        q.value = "";
      }
    }
  });
  q.addEventListener("blur", () => closeSuggestions());
  $("search").addEventListener("submit", e => e.preventDefault());
}

/** "Search with DuckDuckGo or enter address": the engine the field uses. */
async function placeholder() {
  try {
    $("q").placeholder = `Search with ${(await engine()).name} or enter address`;
  } catch {}
}

/* ------------------------------------------------------------ sites */

/** "github.com" → "github", "mail.google.com" → "mail.google". */
function label(url) {
  try {
    const uri = Services.io.newURI(url);
    let host = uri.host.replace(/^www\./, "");
    try {
      const suffix = Services.eTLD.getPublicSuffix(uri);
      if (suffix && host.length > suffix.length + 1 && host.endsWith("." + suffix)) {
        host = host.slice(0, -suffix.length - 1);
      }
    } catch {}
    return host || url;
  } catch {
    return url;
  }
}

function tile(link) {
  const li = document.createElement("li");
  li.className = "tile";
  const a = document.createElement("a");
  a.href = link.url;
  a.title = link.title ? `${link.title}\n${link.url}` : link.url;
  const icon = document.createElement("span");
  icon.className = "icon";
  const img = document.createElement("img");
  img.alt = "";
  img.src = `page-icon:${link.url}`;
  icon.append(img);
  const name = document.createElement("span");
  name.className = "name";
  name.textContent = label(link.url);
  a.append(icon, name);
  a.addEventListener("click", e => {
    e.preventDefault();
    openURL(link.url, e);
  });
  a.addEventListener("auxclick", e => {
    if (e.button === 1) {
      e.preventDefault();
      openURL(link.url, e);
    }
  });
  const remove = document.createElement("button");
  remove.className = "remove";
  remove.title = "Remove from this page";
  remove.setAttribute("aria-label", `Remove ${label(link.url)} from this page`);
  const x = glyph("M18 6 6 18 M6 6l12 12");
  x.removeAttribute("class");
  remove.append(x);
  remove.addEventListener("click", e => {
    e.preventDefault();
    lazy.NewTabUtils.activityStreamLinks.blockURL({ url: link.url });
    renderSites();
  });
  li.append(a, remove);
  return li;
}

let rendering = null;

async function renderSites() {
  const on = Services.prefs.getBoolPref(PREF_SITES, true);
  if (!on) {
    $("sites").hidden = true;
    $("empty").hidden = true;
    return;
  }
  const run = (rendering = {});
  let links = [];
  try {
    links = await lazy.NewTabUtils.activityStreamLinks.getTopSites({
      numItems: SITES,
      onePerDomain: true,
      includeFavicon: false,
      // two visits in the last fortnight are enough to be "a site you visit";
      // Firefox's own page waits for seven in a month
      topsiteFrecency: lazy.PlacesUtils.history.pageFrecencyThreshold(14, 2, false),
    });
  } catch (e) {
    console.error("ewe: the most visited sites", e);
  }
  if (run !== rendering) {
    return;
  }
  links = links.filter(l => /^https?:/.test(l.url)).slice(0, SITES);
  $("tiles").replaceChildren(...links.map(tile));
  $("sites").hidden = !links.length;
  // the line only on a page that is otherwise just a field
  $("empty").hidden = !!links.length;
}

/* ------------------------------------------------------------ start */

function applyPrefs() {
  $("search").hidden = !Services.prefs.getBoolPref(PREF_SEARCH, true);
  renderSites();
}

const prefObserver = { observe: () => applyPrefs() };

function start() {
  wireSearch();
  placeholder();
  applyPrefs();
  Services.prefs.addObserver(PREF_SEARCH, prefObserver);
  Services.prefs.addObserver(PREF_SITES, prefObserver);
  Services.obs.addObserver(placeholder, "browser-search-engine-modified");
  // back to this tab: what you visited since may have moved the sites
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      renderSites();
    }
  });
  window.addEventListener("unload", () => {
    Services.prefs.removeObserver(PREF_SEARCH, prefObserver);
    Services.prefs.removeObserver(PREF_SITES, prefObserver);
    Services.obs.removeObserver(placeholder, "browser-search-engine-modified");
    controller?.stop();
  }, { once: true });
  if (!$("search").hidden && document.hasFocus()) {
    $("q").focus();
  }
}

start();
