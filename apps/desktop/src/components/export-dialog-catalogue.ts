/**
 * The export dialog's own message catalogue ([i18n.md §3.3](../../../../docs/architecture/i18n.md)). The dialog is a lazy chunk
 * (`Workspace.tsx` imports `ExportDialog.tsx` when the writer compiles), and the strings only it uses are extracted into
 * `locales/<locale>/chunks/export-dialog.po` rather than the entry catalogue (`chunk-catalogues.json` names its files). English is a
 * static import, so it travels inside the chunk; every other catalogue is loaded on demand, the pseudo ones only in development and tests.
 */
import { messages as en } from '../i18n/locales/en/chunks/export-dialog.po';
import { registerChunkCatalogue } from '../i18n/runtime.js';

/** Settles when the dialog's messages for the active language are in place; the panel waits for it before its first render. */
export const exportDialogCatalogueReady: Promise<void> = registerChunkCatalogue({
  name: 'export-dialog',
  en,
  load: {
    de: async () => (await import('../i18n/locales/de/chunks/export-dialog.po')).messages,
    ...(import.meta.env.DEV
      ? {
          'pseudo-LOCALE': async () => (await import('../i18n/locales/pseudo-LOCALE/chunks/export-dialog.po')).messages,
          'pseudo-RTL': async () => (await import('../i18n/locales/pseudo-RTL/chunks/export-dialog.po')).messages,
        }
      : {}),
  },
});
