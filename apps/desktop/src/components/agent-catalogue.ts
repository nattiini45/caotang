/**
 * The agent panel's own message catalogue ([i18n.md §3.3](../../../../docs/architecture/i18n.md)). The panel is a lazy chunk
 * (`Workspace.tsx` loads `AgentPanel.tsx` with the controller), and the strings only it and its sections use are extracted into
 * `locales/<locale>/chunks/agent.po` rather than the entry catalogue (`chunk-catalogues.json` names its files). English is a
 * static import, so it travels inside the chunk; every other catalogue is loaded on demand, the pseudo ones only in development and tests.
 */
import { messages as en } from '../i18n/locales/en/chunks/agent.po';
import { registerChunkCatalogue } from '../i18n/runtime.js';

/** Settles when the panel's messages for the active language are in place; the panel waits for it before its first render. */
export const agentCatalogueReady: Promise<void> = registerChunkCatalogue({
  name: 'agent',
  en,
  load: {
    de: async () => (await import('../i18n/locales/de/chunks/agent.po')).messages,
    ...(import.meta.env.DEV
      ? {
          'pseudo-LOCALE': async () => (await import('../i18n/locales/pseudo-LOCALE/chunks/agent.po')).messages,
          'pseudo-RTL': async () => (await import('../i18n/locales/pseudo-RTL/chunks/agent.po')).messages,
        }
      : {}),
  },
});
