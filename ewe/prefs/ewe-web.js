// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// ewe Web's defaults (RFC-013 §6.4 rule 2: a pref before a patch).
// Installed as browser/defaults/preferences/ewe-web.js, which loads after
// Firefox's own firefox.js (in defaults/pref/ firefox.js would win). A user
// can still change any of these in about:config unless ewe locks it later.

// --- Nothing goes to Mozilla on its own -----------------------------------
// studies and remote experiments (Nimbus/Normandy)
pref("app.shield.optoutstudies.enabled", false);
pref("app.normandy.enabled", false);
pref("app.normandy.api_url", "");
pref("messaging-system.rsexperimentloader.enabled", false);
pref("nimbus.profilesdatastoreservice.enabled", false);
// Nimbus runs while ANY of rollouts, studies or Firefox Labs is on: rollouts
// here, Labs in policies.json (UserMessaging.FirefoxLabs), studies above
pref("nimbus.rollouts.enabled", false);
// telemetry and health report (not built in anyway: MOZILLA_OFFICIAL is unset)
pref("datareporting.healthreport.uploadEnabled", false);
pref("datareporting.policy.dataSubmissionEnabled", false);
pref("datareporting.usage.uploadEnabled", false);
pref("toolkit.telemetry.enabled", false);
pref("toolkit.telemetry.unified", false);
pref("toolkit.telemetry.archive.enabled", false);
pref("browser.ping-centre.telemetry", false);
pref("browser.newtabpage.activity-stream.feeds.telemetry", false);
pref("browser.newtabpage.activity-stream.telemetry", false);
pref("browser.crashReports.unsubmittedCheck.autoSubmit2", false);
// what's-new panels, onboarding, "make default" nags (ewe sets the default)
pref("browser.aboutwelcome.enabled", false);
pref("browser.startup.homepage_override.mstone", "ignore");
pref("browser.messaging-system.whatsNewPanel.enabled", false);
pref("browser.newtabpage.activity-stream.asrouter.userprefs.cfr.addons", false);
pref("browser.newtabpage.activity-stream.asrouter.userprefs.cfr.features", false);
pref("browser.shell.checkDefaultBrowser", false);

// --- No sponsored content, no Pocket ---------------------------------------
pref("browser.newtabpage.activity-stream.showSponsored", false);
pref("browser.newtabpage.activity-stream.showSponsoredTopSites", false);
pref("browser.newtabpage.activity-stream.feeds.section.topstories", false);
pref("browser.urlbar.suggest.quicksuggest.sponsored", false);
pref("browser.urlbar.suggest.quicksuggest.nonsponsored", false);
pref("browser.urlbar.quicksuggest.enabled", false);
pref("extensions.pocket.enabled", false);
pref("browser.discovery.enabled", false);
pref("extensions.getAddons.showPane", false);

// --- ewe has its own: sync (ewe-sync, rule 6), passwords (Safe), the
// assistant (Shaun) ----------------------------------------------------------
pref("identity.fxaccounts.enabled", false);
pref("signon.rememberSignons", false);
pref("signon.autofillForms", false);
pref("signon.generation.enabled", false);
pref("signon.firefoxRelay.feature", "disabled");
pref("signon.management.page.breach-alerts.enabled", false);
pref("extensions.formautofill.addresses.enabled", false);
pref("extensions.formautofill.creditCards.enabled", false);
pref("browser.ml.chat.enabled", false);
pref("browser.ml.chat.sidebar", false);
pref("browser.ml.linkPreview.enabled", false);
pref("browser.tabs.groups.smart.enabled", false);
// … so Settings has no "AI controls" pane (nothing in it is on)
pref("browser.preferences.aiControls", false);

// --- No Google keys (rule 7): Google Safe Browsing off, location from
// BeaconDB (an open, non-Google location service) --------------------------
pref("browser.safebrowsing.malware.enabled", false);
pref("browser.safebrowsing.phishing.enabled", false);
pref("browser.safebrowsing.downloads.enabled", false);
pref("browser.safebrowsing.downloads.remote.enabled", false);
pref("geo.provider.network.url", "https://api.beacondb.net/v1/geolocate");

// --- Linux and ewe ---------------------------------------------------------
pref("spellchecker.dictionary_path", "/usr/share/hunspell");
pref("intl.locale.requested", "");
pref("widget.use-xdg-desktop-portal.file-picker", 1);   // ewe's own picker (RFC-011)
pref("widget.use-xdg-desktop-portal.mime-handler", 1);

// --- The window: the rail is Firefox's vertical tabs -----------------------
// Locked: ewe's sidebar is built on them, and with tabs across the top there
// is no sidebar, no address and no way back (Settings does not offer the
// switch either: ewe/chrome/pages.css).
pref("sidebar.revamp", true, locked);
pref("sidebar.verticalTabs", true, locked);
pref("sidebar.verticalTabs.dragToPinPromo.dismissed", true);
pref("browser.toolbars.bookmarks.visibility", "never");

// --- Memory (G3, owner 2026-12-03): only high-value sites get their own
// process (Safe says which), at most 4 shared web processes ------------------
pref("fission.webContentIsolationStrategy", 2);
pref("dom.ipc.processCount", 4);
// When the computer runs low on memory, put a tab to sleep (owner
// 2026-12-05: high RAM): Firefox's tab unloader, on for Windows and macOS
// and off on Linux. It frees one tab at a time, the least recently used one
// (weighed by the memory it would free), and only one not looked at for 10
// minutes — never the tab in view, one playing sound, in picture-in-picture
// or on a call; pinned sites only after every other tab. A sleeping tab
// loads again when it is opened.
pref("browser.tabs.unloadOnLowMemory", true);
// "Low" on Linux: under this share of memory free (MemAvailable of MemTotal;
// Firefox's 5 % is too late on a desktop that also runs ewe's apps)
pref("browser.low_commit_space_threshold_percent", 10);
// Back and forward keep at most 4 whole pages in memory in all, not 8
// (Firefox's figure for any computer with 1 GB or more); the others load
// again, from the cache
pref("browser.sessionhistory.max_total_viewers", 4);

// --- Remote workspaces (RFC-009): never leak around the tunnel -------------
pref("network.proxy.failover_direct", false);
pref("network.proxy.allow_hijacking_localhost", true);
pref("media.peerconnection.ice.proxy_only_if_behind_proxy", true);
// Looking names up ahead of a click (DNS prefetch) stays on, as in Firefox:
// off, every first visit to a site waits for its lookup. It would leak a
// remote workspace's names to the local resolver, so EweRemote.init() turns
// it off the moment there is a remote workspace (ewe/chrome/EweRemote.sys.mjs).

// --- Speed ------------------------------------------------------------------
// Pinned sites load when first opened, not all at start (Zen does the same):
// start-up is the tabs you were on, not every tile of the grid.
pref("browser.sessionstore.restore_pinned_tabs_on_demand", true);

// --- The redesign (owner, 2026-12-03) ---------------------------------------
// split view (Ctrl Shift S) and the command bar's Actions (Firefox quick actions)
pref("browser.tabs.splitView.enabled", true);
pref("browser.urlbar.quickactions.enabled", true);
pref("browser.urlbar.suggest.quickactions", true);
pref("browser.urlbar.quickactions.showInZeroPrefix", true);
pref("browser.tabs.groups.enabled", true);
// the command bar (Ctrl T) opens over the page in view, like ewe's launcher:
// what is picked opens in a new tab (a blank tab is reused), at most 8 rows,
// no "Firefox Suggest" headings between them
pref("browser.urlbar.openintab", true);
pref("browser.urlbar.maxRichResults", 8);
pref("browser.urlbar.groupLabels.enabled", false);
// Fullscreen is ewe's (ewe.css 2i′, EweSidebar wireCompact): the page on the
// whole screen, the sidebar over it at the left edge. Firefox's own hiding is
// off and stays off: it took the sidebar in and out of the layout, so the
// page was laid out again every time the pointer touched an edge.
pref("browser.fullscreen.autohide", false, locked);
// History's panel does not open with "Import to ewe Web" and a fox:
// import is in Settings
pref("browser.tabs.firefox-view.importHistory.dismissed", true);
// compact mode (Ctrl B): how the sidebar comes back — "slide" or "resize"
pref("ewe.sidebar.compactReveal", "slide");
