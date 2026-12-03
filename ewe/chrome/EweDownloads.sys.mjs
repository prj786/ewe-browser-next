/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * ewe Web's downloads (owner, 2026-12-03: "its own download view which will
 * work with dock").
 *
 * In the window: a button in the sidebar's bottom row while there are
 * downloads to show — a ring round it while one runs, a short glow when one
 * lands — and a panel in ewe's floating grammar (the Safe prompt's, the
 * command bar's): each download with its icon, name, progress and what can
 * be done to it (pause, resume, cancel, retry, open, show in its folder),
 * the Downloads folder and Clear at the top, Firefox's full list
 * (about:downloads) at the foot. Firefox's own downloads panel hangs from a
 * toolbar button ewe does not have: when Firefox would open it (a download
 * starts), ewe's opens instead, or a toast says so when the sidebar is out
 * of sight (compact, fullscreen).
 *
 * For the dock: `$XDG_CONFIG_HOME/ewe-web/downloads.json`, the format the
 * Electron ewe Browser writes for the dock's Downloads button —
 * {version: 1, entries: [{id, url, filename, path, mime, received, total,
 * speed, status, started, ended}]}, newest first, times in ms, status one of
 * progressing | paused | completed | cancelled | interrupted — written
 * atomically, at most once a second while anything runs. Private windows'
 * downloads never go in it. Finished downloads of earlier sessions stay in
 * it (Firefox forgets them from its list at a restart; the dock shows a
 * day's), up to 200, until Clear.
 */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  Downloads: "resource://gre/modules/Downloads.sys.mjs",
  FileUtils: "resource://gre/modules/FileUtils.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  EweSidebar: "resource://ewe/EweSidebar.sys.mjs",
});

const XHTML = "http://www.w3.org/1999/xhtml";
const SVG = "http://www.w3.org/2000/svg";
const WRITE_EVERY_MS = 1000;
const MAX_ENTRIES = 200;
const LANDED_MS = 2000;
const STATUSES = new Set(["progressing", "paused", "completed", "cancelled", "interrupted"]);

// Lucide's outline glyphs, as the sidebar draws them
const GLYPH = {
  download: "M12 15V3 M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4 M7 10l5 5 5-5",
  folder: "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z",
  pause: "M14 4h4v16h-4z M6 4h4v16H6z",
  play: "M6 3l14 9-14 9V3z",
  x: "M18 6 6 18 M6 6l12 12",
  retry: "M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8 M21 3v5h-5",
};

/* ------------------------------------------------------------ state */

const lists = { public: null, private: null };
const live = { public: [], private: [] };
const endedAt = new WeakMap(); // Download → when it stopped (Firefox keeps no end time)
const idOf = new WeakMap(); // Download → its stable id
let retained = new Map(); // id → entry: finished downloads of earlier sessions
let started = false;

function fnv1a(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/** The same download gets the same id after a restart (Firefox keeps its
 * start time and address with it). */
function id(d) {
  let v = idOf.get(d);
  if (!v) {
    v = `${d.startTime?.getTime() ?? 0}-${fnv1a(d.source?.url ?? "")}-${fnv1a(d.target?.path ?? "")}`;
    idOf.set(d, v);
  }
  return v;
}

/** The dock's words for where a download is. */
function status(d) {
  if (d.succeeded) {
    return "completed";
  }
  if (d.error) {
    return "interrupted";
  }
  if (d.canceled) {
    return d.hasPartialData ? "paused" : "cancelled";
  }
  return d.stopped ? "interrupted" : "progressing";
}

const finished = s => s === "completed" || s === "cancelled" || s === "interrupted";

function fileName(path) {
  try {
    return path ? PathUtils.filename(path) : "";
  } catch {
    return "";
  }
}

function entry(d) {
  const s = status(d);
  let url = d.source?.url ?? "";
  if (url.startsWith("data:")) {
    url = "data:"; // the whole file, as text: nothing the dock needs
  }
  let received = d.currentBytes || 0;
  let total = d.hasProgress ? d.totalBytes || 0 : 0;
  if (s === "completed") {
    // Firefox's last progress count can stop short of the end: a finished
    // file is all there
    received = d.target?.size || total || received;
    total = total || received;
  }
  return {
    id: id(d),
    url: url.slice(0, 2048),
    filename: fileName(d.target?.path) || "download",
    path: d.target?.path ?? "",
    mime: d.contentType ?? "",
    received,
    total,
    speed: s === "progressing" ? Math.round(d.speed || 0) : 0,
    status: s,
    started: d.startTime?.getTime() ?? Date.now(),
    ended: finished(s) ? (endedAt.get(d) ?? null) : null,
  };
}

/* ------------------------------------------------------------ the record */

function recordPath() {
  const own = Services.env.get("EWE_DOWNLOADS_FILE");
  if (own) {
    return own;
  }
  const config = Services.env.get("XDG_CONFIG_HOME") || PathUtils.join(Services.dirsvc.get("Home", Ci.nsIFile).path, ".config");
  return PathUtils.join(config, "ewe-web", "downloads.json");
}

function validEntry(e) {
  return (
    e && typeof e === "object" && typeof e.id === "string" && typeof e.filename === "string" &&
    typeof e.path === "string" && typeof e.status === "string" && STATUSES.has(e.status) &&
    Number.isFinite(e.started)
  );
}

/** What an earlier session left: finished ones are kept; one that was still
 * running and that Firefox did not bring back stopped when that session did. */
async function loadRetained() {
  let file = null;
  try {
    file = await IOUtils.readJSON(recordPath());
  } catch {
    return;
  }
  if (file?.version !== 1 || !Array.isArray(file.entries)) {
    return;
  }
  const now = Date.now();
  const kept = new Map();
  for (const e of file.entries.slice(0, MAX_ENTRIES)) {
    if (!validEntry(e)) {
      continue;
    }
    if (finished(e.status)) {
      kept.set(e.id, { ...e, speed: 0 });
    } else {
      kept.set(e.id, { ...e, status: "interrupted", speed: 0, ended: e.ended ?? now });
    }
  }
  retained = kept;
}

let writeTimer = null;
let lastWrite = 0;
let writing = Promise.resolve();

function entries() {
  const mine = live.public.map(entry);
  const ids = new Set(mine.map(e => e.id));
  const all = mine.concat([...retained.values()].filter(e => !ids.has(e.id)));
  all.sort((a, b) => b.started - a.started);
  return all.slice(0, MAX_ENTRIES);
}

async function write() {
  lastWrite = Date.now();
  const path = recordPath();
  const body = { version: 1, entries: entries() };
  try {
    await IOUtils.makeDirectory(PathUtils.parent(path), { ignoreExisting: true, createAncestors: true });
    // atomic: the dock watches this file and must never read half of it
    await IOUtils.writeJSON(path, body, { tmpPath: path + ".tmp" });
  } catch (e) {
    console.error("ewe: the downloads record for the dock", e);
  }
}

/** At most once a second: the first change goes out at once, the rest of a
 * burst a second after the last write. */
function scheduleWrite() {
  if (writeTimer) {
    return;
  }
  const wait = Math.max(0, lastWrite + WRITE_EVERY_MS - Date.now());
  writeTimer = lazy.setTimeout(() => {
    writeTimer = null;
    writing = writing.then(write);
  }, wait);
}

/* ------------------------------------------------------------ lists */

function kindOf(win) {
  return lazy.PrivateBrowsingUtils.isWindowPrivate(win) ? "private" : "public";
}

function view(kind) {
  return {
    onDownloadAdded(d) {
      d.eweLastStatus = status(d);
      if (!live[kind].includes(d)) {
        live[kind].unshift(d);
        live[kind].sort((a, b) => (b.startTime?.getTime() ?? 0) - (a.startTime?.getTime() ?? 0));
      }
      if (finished(status(d)) && !endedAt.has(d)) {
        endedAt.set(d, retained.get(id(d))?.ended ?? Date.now());
      }
      changed(kind, d, "added");
    },
    onDownloadChanged(d) {
      const s = status(d);
      const was = d.eweLastStatus;
      d.eweLastStatus = s;
      if (finished(s) && !endedAt.has(d)) {
        endedAt.set(d, Date.now());
      } else if (!finished(s)) {
        endedAt.delete(d);
      }
      changed(kind, d, was !== "completed" && s === "completed" ? "landed" : "changed");
    },
    onDownloadRemoved(d) {
      live[kind] = live[kind].filter(x => x !== d);
      retained.delete(id(d));
      changed(kind, d, "removed");
    },
  };
}

function changed(kind, d, what) {
  if (kind === "public") {
    scheduleWrite();
  }
  for (const win of Services.wm.getEnumerator("navigator:browser")) {
    if (win.eweDownloads && kindOf(win) === kind) {
      win.eweDownloads.update(what === "landed");
    }
  }
}

async function watch(kind) {
  const list = await lazy.Downloads.getList(kind === "private" ? lazy.Downloads.PRIVATE : lazy.Downloads.PUBLIC);
  lists[kind] = list;
  await list.addView(view(kind));
}

/* ------------------------------------------------------------ words */

function size(n) {
  n = n || 0;
  if (n < 1000) {
    return `${n} B`;
  }
  const units = ["kB", "MB", "GB", "TB"];
  let i = -1;
  do {
    n /= 1000;
    i++;
  } while (n >= 1000 && i < units.length - 1);
  return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${units[i]}`;
}

function host(d) {
  try {
    return Services.io.newURI(d.source.url).host.replace(/^www\./, "");
  } catch {
    return "";
  }
}

function caption(d) {
  const s = status(d);
  const got = d.currentBytes || 0;
  const of = d.hasProgress && d.totalBytes ? ` of ${size(d.totalBytes)}` : "";
  if (s === "progressing") {
    const speed = d.speed > 0 ? ` · ${size(Math.round(d.speed))}/s` : "";
    return `${size(got)}${of}${speed}`;
  }
  if (s === "paused") {
    return `Paused · ${size(got)}${of}`;
  }
  if (s === "cancelled") {
    return "Cancelled";
  }
  if (s === "interrupted") {
    return d.error?.becauseBlocked ? "Blocked" : "Failed";
  }
  if (d.target?.exists === false) {
    return "Moved or deleted";
  }
  return [size(d.target?.size || d.totalBytes || got), host(d)].filter(Boolean).join(" · ");
}

/* ------------------------------------------------------------ DOM */

function el(doc, tag, attrs = {}, kids = []) {
  const e = doc.createElementNS(XHTML, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "on") {
      for (const [ev, fn] of Object.entries(v)) {
        e.addEventListener(ev, fn);
      }
    } else if (v !== null && v !== undefined && v !== false) {
      e.setAttribute(k, v === true ? "" : v);
    }
  }
  for (const k of kids) {
    e.append(k);
  }
  return e;
}

function glyph(doc, name) {
  const svg = doc.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "ewe-glyph");
  svg.setAttribute("aria-hidden", "true");
  const path = doc.createElementNS(SVG, "path");
  path.setAttribute("d", GLYPH[name]);
  svg.append(path);
  return svg;
}

function iconButton(doc, name, label, run) {
  return el(doc, "button", {
    class: "ewe-btn",
    title: label,
    "aria-label": label,
    on: {
      click: e => {
        e.stopPropagation();
        run();
      },
    },
  }, [glyph(doc, name)]);
}

/** The ring round the button: the share of what is running that has come. */
function ring(doc) {
  const svg = doc.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 28 28");
  svg.setAttribute("class", "ewe-dl-ring");
  svg.setAttribute("aria-hidden", "true");
  for (const cls of ["track", "bar"]) {
    const c = doc.createElementNS(SVG, "circle");
    c.setAttribute("class", cls);
    c.setAttribute("cx", "14");
    c.setAttribute("cy", "14");
    c.setAttribute("r", "13");
    c.setAttribute("pathLength", "100");
    svg.append(c);
  }
  return svg;
}

/* ------------------------------------------------------------ a window */

class WindowDownloads {
  constructor(win) {
    this.win = win;
    this.kind = kindOf(win);
    const doc = win.document;
    this.landedTimer = null;
    this.frame = 0;
    this.closeWhenEmpty = false;

    // the button: the bottom row's right side, in place of the blank that
    // balances it (the workspace marks stay in the middle)
    this.button = el(doc, "button", {
      id: "ewe-dl",
      class: "ewe-btn",
      title: "Downloads (Ctrl Shift Y)",
      "aria-label": "Downloads",
      "aria-haspopup": "dialog",
      hidden: true,
      on: { click: () => this.toggle() },
    }, [ring(doc), glyph(doc, "download")]);
    const bottom = doc.getElementById("ewe-bottom");
    const space = bottom?.querySelector(".ewe-btn-space");
    if (space) {
      space.before(this.button);
    } else {
      bottom?.append(this.button);
    }

    // the panel
    const panel = doc.createXULElement("panel");
    panel.id = "ewe-dl-panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "Downloads");
    panel.setAttribute("level", "parent");
    this.list = el(doc, "div", { class: "list", role: "list" });
    this.clearBtn = el(doc, "button", { class: "ewe-text-btn", on: { click: () => this.clear() } }, ["Clear"]);
    this.box = el(doc, "div", { class: "ewe-dl" }, [
      el(doc, "div", { class: "head" }, [
        el(doc, "span", { class: "title" }, ["Downloads"]),
        iconButton(doc, "folder", "Open the Downloads folder", () => this.openFolder()),
        this.clearBtn,
      ]),
      this.list,
      el(doc, "button", { class: "foot", on: { click: () => this.showAll() } }, ["Show all downloads"]),
    ]);
    panel.append(this.box);
    panel.addEventListener("popupshowing", () => {
      this.button.setAttribute("open", "true");
      this.render();
      // a finished file may have been moved or deleted since: Firefox looks
      for (const d of live[this.kind]) {
        if (d.succeeded) {
          d.refresh().then(() => this.update(), () => {});
        }
      }
    });
    panel.addEventListener("popuphidden", () => {
      this.closeWhenEmpty = false;
      this.button.removeAttribute("open");
      this.update();
    });
    doc.getElementById("mainPopupSet").append(panel);
    this.panel = panel;

    this.takeOverFirefox();
    this.addKey();
    this.update();
  }

  /** Firefox opens its panel when a download starts, from a toolbar button
   * ewe has no place for: ewe's opens instead. */
  takeOverFirefox() {
    const win = this.win;
    try {
      win.DownloadsPanel.showPanel = () => this.announce();
      win.DownloadsIndicatorView.showEventNotification = () => this.update(true);
    } catch (e) {
      console.error("ewe: Firefox's downloads panel keeps its own opening", e);
    }
  }

  addKey() {
    const doc = this.win.document;
    doc.getElementById("key_openDownloads")?.setAttribute("disabled", "true");
    const key = doc.createXULElement("key");
    key.id = "ewe-key-downloads";
    key.setAttribute("modifiers", "accel,shift");
    key.setAttribute("key", "Y");
    key.addEventListener("command", () => this.toggle());
    doc.getElementById("mainKeyset").append(key);
  }

  get items() {
    return live[this.kind];
  }

  /** The sidebar is where the button is: in compact or fullscreen it is out
   * of sight unless it is revealed. */
  sidebarInSight() {
    const root = this.win.document.documentElement;
    const hidden = root.hasAttribute("ewe-compact") || root.hasAttribute("inFullscreen");
    return !hidden || root.hasAttribute("ewe-reveal");
  }

  /** A download started: the panel, or a toast while the sidebar is away. */
  announce() {
    if (this.sidebarInSight()) {
      this.open();
      return;
    }
    const d = this.items[0];
    const name = d ? fileName(d.target?.path) || "a file" : "a file";
    lazy.EweSidebar.showToast?.(this.win, `Downloading ${name}`, "Show", () => {
      this.win.eweRevealSidebar?.();
      this.open();
    });
  }

  open() {
    this.button.hidden = false;
    if (this.panel.state === "open" || this.panel.state === "showing") {
      return;
    }
    this.panel.openPopup(this.button, "before_start", 0, -this.gap(), false, false);
  }

  gap() {
    const cs = this.win.getComputedStyle(this.win.document.documentElement);
    return parseFloat(cs.getPropertyValue("--space-xs")) || 4;
  }

  toggle() {
    if (this.panel.state === "open" || this.panel.state === "showing") {
      this.panel.hidePopup();
    } else {
      this.win.eweRevealSidebar?.();
      this.open();
    }
  }

  async clear() {
    retained.clear();
    // Firefox takes them off its list a moment later: when that leaves
    // nothing, the panel closes and the button goes (paint)
    this.closeWhenEmpty = true;
    try {
      await lists[this.kind]?.removeFinished();
    } catch (e) {
      console.error("ewe: clear downloads", e);
    }
    scheduleWrite();
    this.update();
  }

  async openFolder() {
    try {
      const dir = await lazy.Downloads.getPreferredDownloadsDirectory();
      new lazy.FileUtils.File(dir).launch();
    } catch (e) {
      console.error("ewe: the Downloads folder", e);
    }
    this.panel.hidePopup();
  }

  showAll() {
    this.panel.hidePopup();
    this.win.openTrustedLinkIn("about:downloads", "tab");
  }

  /** The button and, while it is open, the panel. Coalesced to a frame. */
  update(landed = false) {
    if (landed) {
      this.button.setAttribute("landed", "true");
      lazy.clearTimeout(this.landedTimer);
      this.landedTimer = lazy.setTimeout(() => this.button.removeAttribute("landed"), LANDED_MS);
    }
    if (this.frame) {
      return;
    }
    this.frame = this.win.requestAnimationFrame(() => {
      this.frame = 0;
      this.paint();
    });
  }

  paint() {
    const items = this.items;
    const running = items.filter(d => status(d) === "progressing");
    const open = this.panel.state === "open" || this.panel.state === "showing";
    if (open && this.closeWhenEmpty && !items.length) {
      this.render(); // no rows left behind for the next opening
      this.panel.hidePopup(); // popuphidden paints again, without the button
      return;
    }
    this.button.hidden = !items.length && !open;
    this.button.toggleAttribute("busy", running.length > 0);
    // the ring: what has come of everything running; unknown sizes spin
    let got = 0;
    let all = 0;
    let known = running.length > 0;
    for (const d of running) {
      if (!d.hasProgress || !d.totalBytes) {
        known = false;
        break;
      }
      got += d.currentBytes;
      all += d.totalBytes;
    }
    const pct = known && all ? Math.min(100, Math.round((100 * got) / all)) : 0;
    this.button.toggleAttribute("indeterminate", running.length > 0 && !known);
    this.button.style.setProperty("--ewe-dl-done", String(100 - pct));
    const label = running.length
      ? `Downloads: ${running.length} running${known ? `, ${pct}%` : ""}`
      : "Downloads";
    this.button.setAttribute("aria-label", label);
    if (open) {
      this.render();
    }
  }

  render() {
    const doc = this.win.document;
    const items = this.items;
    this.clearBtn.hidden = !items.some(d => finished(status(d)));
    if (!items.length) {
      this.list.replaceChildren(el(doc, "div", { class: "empty" }, ["No downloads yet"]));
      return;
    }
    // rows are kept between paints (a running one updates many times a
    // second): one per download, by id
    const old = new Map([...this.list.children].map(r => [r.dataset.id, r]));
    const rows = items.map(d => {
      const key = id(d);
      const row = old.get(key) ?? this.row(d);
      this.fill(row, d);
      return row;
    });
    this.list.replaceChildren(...rows);
  }

  row(d) {
    const doc = this.win.document;
    const icon = el(doc, "img", { class: "ficon", alt: "" });
    const name = el(doc, "div", { class: "name" });
    const fill = el(doc, "div", { class: "fill" });
    const bar = el(doc, "div", { class: "bar" }, [fill]);
    const meta = el(doc, "div", { class: "meta" });
    const acts = el(doc, "div", { class: "acts" });
    const row = el(doc, "div", { class: "row", role: "listitem", "data-id": id(d) }, [
      icon,
      el(doc, "div", { class: "text" }, [name, bar, meta]),
      acts,
    ]);
    row.addEventListener("click", () => {
      if (d.succeeded && d.target?.exists !== false) {
        d.launch().catch(e => console.error("ewe: open a download", e));
        this.panel.hidePopup();
      }
    });
    row.eweParts = { icon, name, fill, meta, acts };
    return row;
  }

  fill(row, d) {
    const doc = this.win.document;
    const s = status(d);
    const p = row.eweParts;
    const path = d.target?.path;
    const src = path ? `moz-icon://${path}?size=32${d.succeeded ? "&state=normal" : ""}` : "moz-icon://.unknown?size=32";
    if (p.icon.getAttribute("src") !== src) {
      p.icon.setAttribute("src", src);
    }
    const name = fileName(path) || "Download";
    if (p.name.textContent !== name) {
      p.name.textContent = name;
      row.title = name;
    }
    p.meta.textContent = caption(d);
    const pct = d.hasProgress && d.totalBytes ? Math.min(100, (100 * d.currentBytes) / d.totalBytes) : 0;
    p.fill.style.width = `${pct}%`;
    if (row.dataset.state !== s) {
      row.dataset.state = s;
      const missing = d.succeeded && d.target?.exists === false;
      row.toggleAttribute("openable", d.succeeded && !missing);
      const acts = [];
      if (s === "progressing") {
        if (d.tryToKeepPartialData) {
          acts.push(iconButton(doc, "pause", "Pause", () => d.cancel().catch(() => {})));
        }
        acts.push(iconButton(doc, "x", "Cancel", () => this.cancel(d)));
      } else if (s === "paused") {
        acts.push(iconButton(doc, "play", "Resume", () => d.start().catch(() => {})));
        acts.push(iconButton(doc, "x", "Cancel", () => this.cancel(d)));
      } else if (s === "completed") {
        if (!missing) {
          acts.push(iconButton(doc, "folder", "Show in folder", () => {
            d.showContainingDirectory().catch(() => {});
            this.panel.hidePopup();
          }));
        }
        acts.push(iconButton(doc, "x", "Remove from the list", () => this.remove(d)));
      } else {
        if (!d.error?.becauseBlocked) {
          acts.push(iconButton(doc, "retry", "Try again", () => d.start().catch(() => {})));
        }
        acts.push(iconButton(doc, "x", "Remove from the list", () => this.remove(d)));
      }
      p.acts.replaceChildren(...acts);
    }
  }

  async cancel(d) {
    try {
      await d.cancel();
      await d.removePartialData();
    } catch (e) {
      console.error("ewe: cancel a download", e);
    }
  }

  async remove(d) {
    try {
      await lists[this.kind]?.remove(d);
      await d.finalize(false);
    } catch (e) {
      console.error("ewe: remove a download from the list", e);
    }
  }
}

/* ------------------------------------------------------------ export */

export const EweDownloads = {
  /** Once per app: the lists, and what an earlier session left for the dock. */
  init() {
    if (started) {
      return;
    }
    started = true;
    // ewe's panel opens when a download starts (Firefox calls it; see
    // takeOverFirefox), only for the first of a batch, as Firefox's does
    loadRetained()
      .then(() => Promise.all([watch("public"), watch("private")]))
      .then(() => scheduleWrite())
      .catch(e => console.error("ewe: downloads", e));
  },

  decorate(win) {
    if (!win.eweDownloads) {
      win.eweDownloads = new WindowDownloads(win);
    }
  },

  open(win) {
    win.eweDownloads?.toggle();
  },

  /** For tests: what the dock would read now, and where. */
  record() {
    return { path: recordPath(), entries: entries() };
  },
  flush() {
    lazy.clearTimeout(writeTimer);
    writeTimer = null;
    writing = writing.then(write);
    return writing;
  },
};
