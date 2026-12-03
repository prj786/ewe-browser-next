// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// ewe Browser's defaults (RFC-013 §6.4 rule 2: a pref before a patch).
// Installed as browser/defaults/preferences/ewe-browser.js, which loads after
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
pref("sidebar.revamp", true);
pref("sidebar.verticalTabs", true);
pref("sidebar.verticalTabs.dragToPinPromo.dismissed", true);
pref("browser.toolbars.bookmarks.visibility", "never");

// --- Memory (G3, owner 2026-12-03): only high-value sites get their own
// process (Safe says which), at most 4 shared web processes ------------------
pref("fission.webContentIsolationStrategy", 2);
pref("dom.ipc.processCount", 4);

// --- Remote workspaces (RFC-009): never leak around the tunnel -------------
pref("network.proxy.failover_direct", false);
pref("network.proxy.allow_hijacking_localhost", true);
pref("network.dns.disablePrefetch", true);
pref("media.peerconnection.ice.proxy_only_if_behind_proxy", true);

// --- The redesign (owner, 2026-12-03) ---------------------------------------
// split view (Ctrl Shift S) and the command bar's Actions (Firefox quick actions)
pref("browser.tabs.splitView.enabled", true);
pref("browser.urlbar.quickactions.enabled", true);
pref("browser.urlbar.suggest.quickactions", true);
pref("browser.urlbar.quickactions.showInZeroPrefix", true);
pref("browser.tabs.groups.enabled", true);
// compact mode (Ctrl B): how the sidebar comes back — "slide" or "resize"
pref("ewe.sidebar.compactReveal", "slide");
