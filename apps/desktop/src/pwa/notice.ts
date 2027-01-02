/**
 * The update notice of the installable web app: a banner that says a newer build can be fetched and offers Reload, which
 * reloads the page onto the new service worker's shell, or Dismiss. Plain DOM, because the app's React root may be showing
 * anything; it reuses the storage banner's own row and classes. Its words are three catalogued messages: Reload and
 * Dismiss reuse the existing entries, and the version sentence is a catalogue entry of its own in the app's .po files.
 */
import { t } from '@lingui/core/macro';
import { subscribeLanguage } from '../i18n/language.js';

let openNotice: HTMLElement | null = null;
let openLabels: { readonly line: HTMLElement; readonly reload: HTMLElement; readonly dismiss: HTMLElement } | null = null;
let unsubscribeLanguage: (() => void) | null = null;

export interface UpdateNoticeOptions {
  /** The document to put the banner in; the page's own unless a test passes another. */
  readonly document?: Document;
  /** What Reload does: reload the page onto the new shell. */
  readonly reload: () => void;
}

/** Shows the notice once; a second call while it is open returns the open banner. */
export function showUpdateNotice(options: UpdateNoticeOptions): HTMLElement {
  const doc = options.document ?? document;
  if (openNotice !== null && openNotice.isConnected) return openNotice;
  const banner = doc.createElement('aside');
  banner.className = 'storage-banner pwa-update-notice';
  banner.setAttribute('role', 'status');
  banner.dataset['testid'] = 'pwa-update-notice';
  const line = doc.createElement('p');
  const actions = doc.createElement('div');
  actions.className = 'storage-banner-actions';
  const reload = doc.createElement('button');
  reload.type = 'button';
  reload.classList.add('button', 'is-primary');
  reload.addEventListener('click', () => {
    closeNotice();
    options.reload();
  });
  const dismiss = doc.createElement('button');
  dismiss.type = 'button';
  dismiss.classList.add('button', 'is-quiet');
  dismiss.addEventListener('click', closeNotice);
  actions.append(reload, dismiss);
  banner.append(line, actions);
  doc.body.append(banner);
  openNotice = banner;
  openLabels = { line, reload, dismiss };
  paint();
  // The stored language can load after the notice appears, and a writer can switch it while the notice is open; the
  // three words follow the catalogue the rest of the interface is showing.
  unsubscribeLanguage = subscribeLanguage(paint);
  return banner;
}

/** Writes the notice's three words in whichever catalogue is active now. */
function paint(): void {
  if (openLabels === null) return;
  openLabels.line.textContent = t`A newer version of Caotang is ready. Reload the page to fetch it again.`;
  openLabels.reload.textContent = t`Reload`;
  openLabels.dismiss.textContent = t`Dismiss`;
}

function closeNotice(): void {
  unsubscribeLanguage?.();
  unsubscribeLanguage = null;
  openLabels = null;
  openNotice?.remove();
  openNotice = null;
}
