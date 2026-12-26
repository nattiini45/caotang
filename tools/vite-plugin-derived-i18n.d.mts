/** Types for tools/vite-plugin-derived-i18n.mjs, shared by the Vite and Vitest configs. */
import type { Plugin } from 'vite';

export const I18N_STATS_ID: string;
export const GUIDE_STATUS_ID: string;

/** The module source for a resolved derived id (`\0` + the virtual id), or null for any other module. Throws when the data cannot be derived. */
export function derivedModule(id: string, repoRoot: string): string | null;

/** The plugin that serves the derived i18n statistics and guide-link table as virtual modules. */
export function derivedI18nPlugin(options: { readonly repoRoot: string }): Plugin;
