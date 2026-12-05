/**
 * The project details dialog's own message catalogue ([i18n.md §3.3](../../../../docs/architecture/i18n.md)). The dialog is a lazy chunk
 * (`Workspace.tsx` loads `ProjectPanel.tsx` on first open), and the strings only it and its hall card use are extracted into
 * `locales/<locale>/chunks/project-panel.po` rather than the entry catalogue (`chunk-catalogues.json` names its files). English is a
 * static import, so it travels inside the chunk; every other catalogue is loaded on demand, the pseudo ones only in development and tests.
 */
import { messages as en } from '../i18n/locales/en/chunks/project-panel.po';
import { registerChunkCatalogue } from '../i18n/runtime.js';

/** Settles when the dialog's messages for the active language are in place; the panel waits for it before its first render. */
export const projectPanelCatalogueReady: Promise<void> = registerChunkCatalogue({
  name: 'project-panel',
  en,
  load: {
    de: async () => (await import('../i18n/locales/de/chunks/project-panel.po')).messages,
    ...(import.meta.env.DEV
      ? {
          'pseudo-LOCALE': async () => (await import('../i18n/locales/pseudo-LOCALE/chunks/project-panel.po')).messages,
          'pseudo-RTL': async () => (await import('../i18n/locales/pseudo-RTL/chunks/project-panel.po')).messages,
        }
      : {}),
  },
});
