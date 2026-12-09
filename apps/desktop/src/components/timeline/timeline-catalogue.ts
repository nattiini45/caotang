/**
 * The timeline's own message catalogue ([i18n.md §3.3](../../../../../docs/architecture/i18n.md)). The timeline is a lazy chunk
 * (`Workspace.tsx` loads `TimelineView.tsx` on first switch), and the strings only it, its Agenda and its tray use are extracted into
 * `locales/<locale>/chunks/timeline.po` rather than the entry catalogue (`chunk-catalogues.json` names its files). English is a static
 * import, so it travels inside the chunk; every other catalogue is loaded on demand, the pseudo ones only in development and tests.
 */
import { messages as en } from '../../i18n/locales/en/chunks/timeline.po';
import { registerChunkCatalogue } from '../../i18n/runtime.js';

/** Settles when the timeline's messages for the active language are in place; the workspace waits for it before the first render. */
export const timelineCatalogueReady: Promise<void> = registerChunkCatalogue({
  name: 'timeline',
  en,
  load: {
    de: async () => (await import('../../i18n/locales/de/chunks/timeline.po')).messages,
    ...(import.meta.env.DEV
      ? {
          'pseudo-LOCALE': async () => (await import('../../i18n/locales/pseudo-LOCALE/chunks/timeline.po')).messages,
          'pseudo-RTL': async () => (await import('../../i18n/locales/pseudo-RTL/chunks/timeline.po')).messages,
        }
      : {}),
  },
});
