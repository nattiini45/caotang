/**
 * The Settings dialog's own message catalogue ([i18n.md §3.3](../../../../docs/architecture/i18n.md)). The dialog is a lazy
 * chunk, and the strings only it uses are extracted into `locales/<locale>/chunks/settings.po` rather than the entry catalogue
 * (`chunk-catalogues.json` names its files). English is a static import, so it travels inside the chunk; every other catalogue is
 * loaded on demand, the pseudo ones only in development and tests.
 */
import { messages as en } from '../i18n/locales/en/chunks/settings.po';
import { registerChunkCatalogue } from '../i18n/runtime.js';

/** Settles when the dialog's messages for the active language are in place; LazySettings awaits it before the first render. */
export const settingsCatalogueReady: Promise<void> = registerChunkCatalogue({
  name: 'settings',
  en,
  load: {
    de: async () => (await import('../i18n/locales/de/chunks/settings.po')).messages,
    ...(import.meta.env.DEV
      ? {
          'pseudo-LOCALE': async () => (await import('../i18n/locales/pseudo-LOCALE/chunks/settings.po')).messages,
          'pseudo-RTL': async () => (await import('../i18n/locales/pseudo-RTL/chunks/settings.po')).messages,
        }
      : {}),
  },
});
