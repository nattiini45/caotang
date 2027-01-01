/**
 * The update notice of the installable web app: a banner that says a newer build can be fetched and offers Reload, which
 * reloads the page onto the new service worker's shell, or Dismiss. Plain DOM, because the app's React root may be showing
 * anything; it reuses the storage banner's own row and classes. Its words are three catalogued messages: Reload and
 * Dismiss reuse the existing entries, and the version sentence is a catalogue entry of its own in the app's .po files.
 */
import { t } from '@lingui/core/macro';

let openNotice: HTMLElement | null = null;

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
  line.textContent = t`A newer version of Caotang is ready. Reload the page to fetch it again.`;
  const actions = doc.createElement('div');
  actions.className = 'storage-banner-actions';
  const reload = doc.createElement('button');
  reload.type = 'button';
  reload.classList.add('button', 'is-primary');
  reload.textContent = t`Reload`;
  reload.addEventListener('click', () => {
    closeNotice();
    options.reload();
  });
  const dismiss = doc.createElement('button');
  dismiss.type = 'button';
  dismiss.classList.add('button', 'is-quiet');
  dismiss.textContent = t`Dismiss`;
  dismiss.addEventListener('click', closeNotice);
  actions.append(reload, dismiss);
  banner.append(line, actions);
  doc.body.append(banner);
  openNotice = banner;
  return banner;
}

function closeNotice(): void {
  openNotice?.remove();
  openNotice = null;
}
