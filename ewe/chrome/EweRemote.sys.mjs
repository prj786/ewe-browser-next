/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Remote workspaces (RFC-009, RFC-013 §6.6): a workspace bound to another of
 * the owner's computers. Its tabs live in their own container (cookie jar),
 * and every request of that container leaves through the SOCKS tunnel that
 * `ewe-remote tunnel <id>` opens, host names resolved on the far side.
 *
 * Fail closed: until a tunnel is set, or after it is dropped, the
 * container's requests go to a proxy that cannot be reached, so they fail;
 * nothing is ever sent directly. `network.proxy.failover_direct` is false.
 */

// Mozilla is moving modules from resource:// to moz-src:/// (161 moved this
// one and SessionStore); try the new home first, then the old one.
function importAny(name, urls) {
  for (const url of urls) {
    try {
      return ChromeUtils.importESModule(url)[name];
    } catch {}
  }
  throw new Error(`ewe: cannot load ${name}`);
}

const lazy = {};
ChromeUtils.defineLazyGetter(lazy, "ContextualIdentityService", () =>
  importAny("ContextualIdentityService", [
    "moz-src:///toolkit/components/contextualidentity/ContextualIdentityService.sys.mjs",
    "resource://gre/modules/ContextualIdentityService.sys.mjs",
  ])
);

const pps = Cc["@mozilla.org/network/protocol-proxy-service;1"].getService(
  Ci.nsIProtocolProxyService
);

// A port nothing listens on (TCP "discard"): the fail-closed proxy.
const CLOSED_PORT = 9;

const bindings = new Map(); // userContextId -> { id, port | null }

const filter = {
  QueryInterface: ChromeUtils.generateQI(["nsIProtocolProxyChannelFilter"]),
  applyFilter(channel, defaultProxy, callback) {
    const ucid = channel.loadInfo?.originAttributes?.userContextId ?? 0;
    const binding = bindings.get(ucid);
    if (!binding) {
      callback.onProxyFilterResult(defaultProxy);
      return;
    }
    callback.onProxyFilterResult(
      pps.newProxyInfo(
        "socks",
        "127.0.0.1",
        binding.port ?? CLOSED_PORT,
        "",
        "",
        Ci.nsIProxyInfo.TRANSPARENT_PROXY_RESOLVES_HOST,
        0xffffffff,
        null
      )
    );
  },
};

export const EweRemote = {
  started: false,

  init() {
    if (this.started) {
      return;
    }
    this.started = true;
    // Defaults that keep a remote workspace from leaking (RFC-013 §6.6):
    // no direct failover, the far side's localhost, no local DNS prefetch,
    // WebRTC through the proxy only when the page itself is proxied.
    const d = Services.prefs.getDefaultBranch("");
    d.setBoolPref("network.proxy.failover_direct", false);
    d.setBoolPref("network.proxy.allow_hijacking_localhost", true);
    d.setBoolPref("network.dns.disablePrefetch", true);
    d.setBoolPref("media.peerconnection.ice.proxy_only_if_behind_proxy", true);
    pps.registerChannelFilter(filter, 0);
  },

  /** A container for a remote computer; its requests fail until setTunnel. */
  bind(computerId, name) {
    this.init();
    const identity = lazy.ContextualIdentityService.create(`via ${name}`, "briefcase", "blue");
    bindings.set(identity.userContextId, { id: computerId, port: null });
    return identity.userContextId;
  },

  setTunnel(userContextId, port) {
    const b = bindings.get(userContextId);
    if (b) {
      b.port = port;
    }
  },

  dropTunnel(userContextId) {
    this.setTunnel(userContextId, null);
  },

  unbind(userContextId) {
    bindings.delete(userContextId);
    lazy.ContextualIdentityService.remove(userContextId);
  },
};
