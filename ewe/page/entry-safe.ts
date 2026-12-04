/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The Safe page script: ewe-browser's preload/safe, bundled by tools/page.sh
// into ewe/chrome/page/safe-page.js and run in every http(s) frame by the
// EweSafe actor, in a sandbox that sees the page through Xrays (the same
// isolation as Electron's isolated world).
import { installSafe, openSafeAt, scanForLogin } from './safe/content'

installSafe()
// Ctrl+Shift+L and the page menu: the actor calls this
;(globalThis as Record<string, unknown>).__eweSafeOpen = (op: 'fill' | 'generate' | 'key'): void => {
  let el: Element | null = document.activeElement
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement
  openSafeAt(el, op)
}
// a sign-in form appeared (the actor heard the browser's password-field
// events): offer Safe's logins once
;(globalThis as Record<string, unknown>).__eweSafeScan = (): void => {
  scanForLogin()
}
