/**
 * Where the WebView may go and what the hardware back button means (docs/architecture/mobile.md §4, §6.1). The app has
 * two documents, so the list of places is short and closed: nothing here ever navigates to a remote page.
 */

/** The documents the app ships: the studio for local projects and the account document. */
export const NAV_PATHS: readonly string[] = ['/', '/index.html', '/account/index.html'];

/** The event the plugin sends when the hardware back button or the back gesture fires. */
export const BACK_EVENT = 'back';

export type NavRefusal = 'invalid-path';

export function checkNavPath(input: unknown): { readonly ok: true; readonly path: string } | { readonly ok: false; readonly code: NavRefusal } {
  if (typeof input !== 'string' || !NAV_PATHS.includes(input)) return { ok: false, code: 'invalid-path' };
  return { ok: true, path: input };
}
