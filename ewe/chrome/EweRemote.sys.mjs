/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Remote workspaces (RFC-009, RFC-013 §6.6): a workspace that browses from
 * another of the owner's computers (ewe Share). Each such computer has one
 * container (its own cookie jar), and every request of that container leaves
 * through the SOCKS tunnel `ewe-remote tunnel <id>` opens, host names
 * resolved on the far side.
 *
 * Fail closed: until a tunnel is set, or after it is dropped, the
 * container's requests go to a proxy that cannot be reached, so they fail;
 * nothing is ever sent directly. The containers that are remote are kept in
 * a pref and bound when the app starts (ewe.cfg runs this before any window
 * or restored tab), so a tab restored into a remote container can never load
 * before its binding is there. `network.proxy.failover_direct` is false.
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
// computer id -> userContextId, for every remote container ever made
const PREF = "ewe.remote.containers";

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

function saved() {
  try {
    const map = JSON.parse(Services.prefs.getStringPref(PREF, "{}"));
    return map && typeof map === "object" ? map : {};
  } catch {
    return {};
  }
}

function save(map) {
  Services.prefs.setStringPref(PREF, JSON.stringify(map));
}

/** Leak-proof defaults, once there is any remote container (RFC-013 §6.6):
 * no direct failover, the far side's localhost, no local DNS prefetch,
 * WebRTC through the proxy only when the page itself is proxied. */
function harden() {
  const d = Services.prefs.getDefaultBranch("");
  d.setBoolPref("network.proxy.failover_direct", false);
  d.setBoolPref("network.proxy.allow_hijacking_localhost", true);
  d.setBoolPref("network.dns.disablePrefetch", true);
  d.setBoolPref("media.peerconnection.ice.proxy_only_if_behind_proxy", true);
}

export const EweRemote = {
  started: false,

  /** Start the filter; bind every remote container made before (fail closed). */
  init() {
    if (this.started) {
      return;
    }
    this.started = true;
    pps.registerChannelFilter(filter, 0);
    for (const [id, ucid] of Object.entries(saved())) {
      if (Number.isInteger(ucid) && ucid > 0) {
        bindings.set(ucid, { id, port: null });
      }
    }
    if (bindings.size) {
      harden();
    }
  },

  /** The container of a computer: the one made before, or a new one. Its
   * requests fail until setTunnel. */
  containerFor(computerId, name) {
    this.init();
    const map = saved();
    let ucid = map[computerId];
    const alive = Number.isInteger(ucid) && lazy.ContextualIdentityService.getPublicIdentityFromId(ucid);
    if (!alive) {
      const identity = lazy.ContextualIdentityService.create(`via ${name}`, "briefcase", "blue");
      ucid = identity.userContextId;
      map[computerId] = ucid;
      save(map);
    }
    if (!bindings.has(ucid)) {
      bindings.set(ucid, { id: computerId, port: null });
    }
    harden();
    return ucid;
  },

  /** Phase 0's name for containerFor (tests). */
  bind(computerId, name) {
    return this.containerFor(computerId, name);
  },

  /** The computer a container browses from, or null for a local one. */
  computerOf(userContextId) {
    return bindings.get(userContextId)?.id ?? null;
  },

  isRemote(userContextId) {
    return bindings.has(userContextId);
  },

  containerOf(computerId) {
    for (const [ucid, b] of bindings) {
      if (b.id === computerId) {
        return ucid;
      }
    }
    return null;
  },

  port(userContextId) {
    return bindings.get(userContextId)?.port ?? null;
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

  /** Forget a computer: its container, cookies and binding (tests, and a
   * computer that is no longer paired). */
  unbind(userContextId) {
    const b = bindings.get(userContextId);
    bindings.delete(userContextId);
    if (b) {
      const map = saved();
      delete map[b.id];
      save(map);
    }
    lazy.ContextualIdentityService.remove(userContextId);
  },
};
