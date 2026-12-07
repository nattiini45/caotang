/**
 * The Sources shelf's own message catalogue ([i18n.md §3.3](../../../../docs/architecture/i18n.md)). The shelf is a lazy centre view,
 * and the strings only it uses are extracted into `locales/<locale>/chunks/sources.po` rather than the entry catalogue. English is a
 * static import, so it travels inside the chunk; every other catalogue is loaded on demand, the pseudo ones only in development and tests.
 */
import { messages as en } from '../i18n/locales/en/chunks/sources.po';
import { registerChunkCatalogue } from '../i18n/runtime.js';

/** Settles when the shelf's messages for the active language are in place; the view waits for it before its first render. */
export const sourcesCatalogueReady: Promise<void> = registerChunkCatalogue({
  name: 'sources',
  en,
  load: {
    de: async () => (await import('../i18n/locales/de/chunks/sources.po')).messages,
    ...(import.meta.env.DEV
      ? {
          'pseudo-LOCALE': async () => (await import('../i18n/locales/pseudo-LOCALE/chunks/sources.po')).messages,
          'pseudo-RTL': async () => (await import('../i18n/locales/pseudo-RTL/chunks/sources.po')).messages,
        }
      : {}),
  },
});
