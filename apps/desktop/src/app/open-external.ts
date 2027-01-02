/**
 * Opening a link from the studio (docs/architecture/mobile.md §6.4): in the Android app the address goes to the platform's
 * browser through `ExternalLink`, and the WebView never opens a tab or navigates to the address itself; in a browser and the
 * desktop shell there is no host, so the page opens the new tab exactly as it did before.
 */
import { t } from '@lingui/core/macro';

import { inMobileApp, openExternal } from '../mobile/host.js';

/** What became of a link: the platform opened it, the browser opened a new tab, or the platform refused it. */
export type LinkOutcome = 'opened' | 'opened-in-browser' | 'refused';

/**
 * Asks the host to open `url` in the Android app, or `window.open` in a browser and the desktop shell. `window.open` is
 * never called where there is a host: a WebView does not hand an address to the platform's browser by itself.
 */
export async function openLink(url: string): Promise<LinkOutcome> {
  if (inMobileApp()) return (await openExternal(url)) ? 'opened' : 'refused';
  window.open(url, '_blank', 'noopener');
  return 'opened-in-browser';
}

/**
 * The one sentence the studio shows when an address could not be opened. It lives here, beside the code that asks for the
 * opening, so every caller shares one entry in the main catalogue instead of carrying it into each lazy chunk's own.
 */
export function linkRefusalMessage(): string {
  return t`Caotang could not open that address.`;
}
