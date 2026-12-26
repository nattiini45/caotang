/**
 * The Vite and Vitest plugin that serves the derived interface data: the language picker's completion figures (from the
 * committed `.po` catalogues) and the help-link table (from the English and translated guides). Nothing is committed or
 * written to disk, so two open pull requests never collide on a generated file, and every dev server, production build
 * and test run computes the values from the files that are actually present. A failure to read them throws from `load`,
 * which fails the build or test rather than serving empty numbers.
 */
import { existsSync } from 'node:fs';
import { join, relative } from 'node:path';

import { deriveGuideStatus, ENGLISH_GUIDE_PATH, GUIDES_ROOT } from './guide-sections.mjs';
import { deriveStats, LOCALES_ROOT } from './i18n-stats.mjs';

/** The virtual module that exports the picker's statistics. */
export const I18N_STATS_ID = 'virtual:caotang/i18n-stats';

/** The virtual module that exports the app's current-section help-link table. */
export const GUIDE_STATUS_ID = 'virtual:caotang/guide-status';

const STATS_MODULE = `\0${I18N_STATS_ID}`;
const GUIDE_MODULE = `\0${GUIDE_STATUS_ID}`;

/** True when a changed file can change either derived document. */
export function isDerivedInput(file, repoRoot) {
  const rel = relative(repoRoot, file).replaceAll('\\', '/');
  return rel === ENGLISH_GUIDE_PATH || /^docs\/i18n\/[^/]+\/USER-GUIDE\.md$/.test(rel) || /^apps\/desktop\/src\/i18n\/locales\/[^/]+\/(?:messages|chunks\/[^/]+)\.po$/.test(rel);
}

/** Invalidates the derived modules and reloads the page for a changed input file; false when nothing needed refreshing. */
export function refreshDerivedInputs(server, repoRoot, file) {
  if (!isDerivedInput(file, repoRoot)) return false;
  const modules = [...server.moduleGraph.idToModuleMap.values()].filter((module) => module.id === STATS_MODULE || module.id === GUIDE_MODULE);
  if (modules.length === 0) return false;
  for (const module of modules) server.moduleGraph.invalidateModule(module);
  server.ws.send({ type: 'full-reload' });
  return true;
}

/** The module source for a resolved derived id, or null for any other module. Throws when the data cannot be derived. */
export function derivedModule(id, repoRoot) {
  if (id === STATS_MODULE) return `export default ${deriveStats(repoRoot).json};`;
  if (id === GUIDE_MODULE) return `export default ${JSON.stringify(deriveGuideStatus(repoRoot), null, 2)};\n`;
  return null;
}

export function derivedI18nPlugin({ repoRoot }) {
  return {
    name: 'caotang-derived-i18n',
    enforce: 'pre',
    resolveId(id) {
      if (id === I18N_STATS_ID) return STATS_MODULE;
      if (id === GUIDE_STATUS_ID) return GUIDE_MODULE;
      return null;
    },
    load(id) {
      return derivedModule(id, repoRoot);
    },
    configureServer(server) {
      for (const path of [ENGLISH_GUIDE_PATH, GUIDES_ROOT, LOCALES_ROOT]) {
        const absolute = join(repoRoot, path);
        if (existsSync(absolute)) server.watcher.add(absolute);
      }
      const refresh = (file) => {
        refreshDerivedInputs(server, repoRoot, file);
      };
      server.watcher.on('change', refresh);
      server.watcher.on('add', refresh);
      server.watcher.on('unlink', refresh);
    },
  };
}
