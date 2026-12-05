/**
 * The chooser's own message catalogue ([i18n.md §3.3](../../../docs/architecture/i18n.md)): the hall chips' words and the sentence that
 * says nothing is removed are only the chooser's, so they live beside its chunk and not in the entry.
 */
import { messages as en } from '../i18n/locales/en/chunks/hall-chooser.po';
import { registerChunkCatalogue } from '../i18n/runtime.js';

export const chooserCatalogueReady: Promise<void> = registerChunkCatalogue({
  name: 'hall-chooser',
  en,
  load: {
    de: async () => (await import('../i18n/locales/de/chunks/hall-chooser.po')).messages,
    ...(import.meta.env.DEV
      ? {
          'pseudo-LOCALE': async () => (await import('../i18n/locales/pseudo-LOCALE/chunks/hall-chooser.po')).messages,
          'pseudo-RTL': async () => (await import('../i18n/locales/pseudo-RTL/chunks/hall-chooser.po')).messages,
        }
      : {}),
  },
});
