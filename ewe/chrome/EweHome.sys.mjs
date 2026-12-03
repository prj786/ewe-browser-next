/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * ewe Web's home page: about:home and about:newtab are ewe's own page
 * (owner, 2026-12-03: "one simple with search bar and most visited
 * webpages"), home/home.html. Firefox's page (activity stream) is not shown.
 *
 * How, with no patch:
 *   - ewe's chrome folder becomes the chrome package `ewe`
 *     (chrome://ewe/content/… = <app>/ewe-chrome/home/…), registered at
 *     start-up the way Firefox registers an add-on's chrome.
 *   - Firefox's own about:home / about:newtab module (one object for both)
 *     keeps everything Firefox's newtab code asks of it, and gets two methods
 *     of ours: newChannel loads ewe's page, getURIFlags says "load me in the
 *     parent", like Settings. So the address stays about:home (Firefox still
 *     treats the tab as blank: the command bar reuses it, the address field
 *     is empty), and the page is privileged: it reads the most visited sites
 *     and the search engine directly, with no actor in between.
 *
 * Settings → Home still decides: "Web Search" shows or hides the field,
 * "Shortcuts" the sites (the two prefs activity stream reads).
 */

const PAGE = "chrome://ewe/content/home.html";
const ABOUT = "@mozilla.org/network/protocol/about;1?what=newtab";

let done = false;

/** chrome://ewe/content/ = the home/ folder next to this file. */
function registerChrome() {
  const res = Services.io.getProtocolHandler("resource").QueryInterface(Ci.nsIResProtocolHandler);
  const base = res.resolveURI(Services.io.newURI("resource://ewe/"));
  const manifest = Services.io.newURI("chrome.manifest", null, Services.io.newURI(base));
  const aom = Cc["@mozilla.org/addons/addon-manager-startup;1"].getService(Ci.amIAddonManagerStartup);
  // the handle keeps the registration alive: hold it for the app's life
  EweHome.chromeHandle = aom.registerChrome(manifest, [["content", "ewe", "home/"]]);
}

function takeOverAbout() {
  const module = Cc[ABOUT].getService(Ci.nsIAboutModule).wrappedJSObject;
  if (!module) {
    throw new Error("Firefox's about:newtab module is not a JS object");
  }
  module.newChannel = function (uri, loadInfo) {
    const channel = Services.io.newChannelFromURIWithLoadInfo(Services.io.newURI(PAGE), loadInfo);
    channel.originalURI = uri;
    return channel;
  };
  // no URI_MUST_LOAD_IN_CHILD: the parent process, as Settings is
  module.getURIFlags = () => Ci.nsIAboutModule.ALLOW_SCRIPT | Ci.nsIAboutModule.IS_SECURE_CHROME_UI;
  module.getChromeURI = () => Services.io.newURI(PAGE);
}

export const EweHome = {
  PAGE,
  chromeHandle: null,

  init() {
    if (done) {
      return;
    }
    done = true;
    // Firefox's page is not shown, so nothing of it is prepared ahead: no
    // preloaded tab (it would be made for Firefox's page's process), no
    // start-up cache of it
    const defaults = Services.prefs.getDefaultBranch("");
    defaults.setBoolPref("browser.newtab.preload", false);
    defaults.setBoolPref("browser.startup.homepage.abouthome_cache.enabled", false);
    try {
      registerChrome();
      takeOverAbout();
    } catch (e) {
      console.error("ewe: the home page stays Firefox's", e);
    }
  },
};
