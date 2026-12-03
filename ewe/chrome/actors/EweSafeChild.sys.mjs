/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Safe, page side (RFC-013 §6.7). Runs in the content process for every
 * http(s) frame. Phase 0: notices a trusted focus on a login field and asks
 * the parent which logins fit; the parent decides the origin and keeps the
 * answer (the page never sees it). Phase 4 ports ewe-browser's form
 * detection (preload/safe/forms.ts, wallet.ts, typed.ts) here unchanged.
 */

function isLoginField(el) {
  if (el?.localName !== "input" || el.disabled || el.readOnly) {
    return false;
  }
  const type = (el.type || "text").toLowerCase();
  if (type === "password") {
    return true;
  }
  const ac = (el.autocomplete || "").toLowerCase();
  if (/\b(username|email|webauthn)\b/.test(ac)) {
    return true;
  }
  return (type === "email" || type === "text") && !!el.form?.querySelector("input[type=password]");
}

// A script's .focus() also fires a trusted focusin in Gecko, so isTrusted is
// not enough: like ewe-browser (decision 37), the list opens only when a real
// pointer press on the field (or its label) or a real Tab came first, within
// a second.
const USER_GESTURE_MS = 1000;

export class EweSafeChild extends JSWindowActorChild {
  lastPointer = { at: 0, target: null };
  lastTab = 0;

  handleEvent(event) {
    if (!event.isTrusted) {
      return;
    }
    if (event.type === "pointerdown" || event.type === "mousedown") {
      this.lastPointer = { at: Date.now(), target: event.composedTarget ?? event.target };
      return;
    }
    if (event.type === "keydown") {
      if (event.key === "Tab") {
        this.lastTab = Date.now();
      }
      return;
    }
    if (event.type !== "focusin") {
      return;
    }
    const field = event.composedTarget ?? event.target;
    if (!isLoginField(field)) {
      return;
    }
    const now = Date.now();
    const p = this.lastPointer;
    const pointed =
      now - p.at < USER_GESTURE_MS &&
      (p.target === field || (p.target?.localName === "label" && p.target.control === field));
    if (!pointed && now - this.lastTab >= USER_GESTURE_MS) {
      return;
    }
    this.sendQuery("EweSafe:Logins", { kind: field.type === "password" ? "password" : "username" })
      .then(r => {
        this.lastCount = r?.count ?? 0;
      })
      .catch(() => {});
  }
}
