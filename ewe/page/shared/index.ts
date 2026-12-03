// The slice of ewe-browser's @ewe/shared that the page-side code needs. The
// channel names are the same as Electron's, so the page code is unchanged;
// in ewe Browser (Gecko) they are message names on the EweSafe actor.
export * from './safe'
export type { Rect } from './models'
export const IPC = {
  safePage: 'ewe:safe-page',
  safeFill: 'ewe:safe-fill',
  safeSuggest: 'ewe:safe-suggest',
  safePasskey: 'ewe:safe-passkey',
  safeWalletFill: 'ewe:safe-wallet-fill',
} as const
