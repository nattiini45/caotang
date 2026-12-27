/**
 * The derived interface data (stats and guide status): served as virtual modules from the committed catalogues and
 * guides at dev, build and test time, never from a committed generated file, and a failure to derive them fails the
 * build instead of shipping empty numbers.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { deriveGuideStatus } from '../tools/guide-sections.mjs';
import { deriveStats } from '../tools/i18n-stats.mjs';
import { derivedI18nPlugin, derivedModule, GUIDE_STATUS_ID, I18N_STATS_ID, isDerivedInput, refreshDerivedInputs } from '../tools/vite-plugin-derived-i18n.mjs';

const repoRoot = resolve(__dirname, '..');

function exportedDefault(source: string | null): unknown {
  if (source === null) throw new Error('expected a module source');
  expect(source.startsWith('export default ')).toBe(true);
  return JSON.parse(source.slice('export default '.length).replace(/;\s*$/, ''));
}

describe('the derived i18n virtual modules', () => {
  it('resolves both virtual ids and serves the same data the tools derive', () => {
    const plugin = derivedI18nPlugin({ repoRoot });
    const resolveId = plugin.resolveId as unknown as (id: string) => unknown;
    expect(resolveId(I18N_STATS_ID)).toBe(`\0${I18N_STATS_ID}`);
    expect(resolveId(GUIDE_STATUS_ID)).toBe(`\0${GUIDE_STATUS_ID}`);
    expect(resolveId('some-other-module')).toBe(null);
    expect(exportedDefault(derivedModule(`\0${I18N_STATS_ID}`, repoRoot))).toEqual(deriveStats(repoRoot).stats);
    expect(exportedDefault(derivedModule(`\0${GUIDE_STATUS_ID}`, repoRoot))).toEqual(deriveGuideStatus(repoRoot));
    expect(derivedModule(`\0other`, repoRoot)).toBe(null);
  });

  it('declares the picker completion and a German current section, as before', () => {
    const stats = deriveStats(repoRoot).stats;
    expect(stats.locales.de?.completion).toBeTypeOf('number');
    expect(stats.locales.de?.total).toBeGreaterThan(0);
    const guide = deriveGuideStatus(repoRoot);
    expect(guide.locales.de?.sections.settings?.anchor).toBe('einstellungen');
  });

  it('refreshes the derived modules when an entry or chunk catalogue or a guide changes', () => {
    const invalidated: string[] = [];
    const sent: unknown[] = [];
    const server = {
      moduleGraph: {
        idToModuleMap: new Map([
          ['stats', { id: `\0${I18N_STATS_ID}` }],
          ['guide', { id: `\0${GUIDE_STATUS_ID}` }],
          ['other', { id: '/some/other/module.ts' }],
        ]),
        invalidateModule(module: { readonly id?: string | null }) {
          invalidated.push(String(module.id));
        },
      },
      ws: {
        send(payload: unknown) {
          sent.push(payload);
        },
      },
    };
    for (const file of [
      'apps/desktop/src/i18n/locales/de/messages.po',
      'apps/desktop/src/i18n/locales/de/chunks/settings.po',
      'docs/USER-GUIDE.md',
      'docs/i18n/de/USER-GUIDE.md',
    ]) {
      invalidated.length = 0;
      sent.length = 0;
      expect(isDerivedInput(join(repoRoot, file), repoRoot)).toBe(true);
      expect(refreshDerivedInputs(server, repoRoot, join(repoRoot, file))).toBe(true);
      expect(invalidated).toEqual([`\0${I18N_STATS_ID}`, `\0${GUIDE_STATUS_ID}`]);
      expect(sent).toEqual([{ type: 'full-reload' }]);
    }
    expect(isDerivedInput(join(repoRoot, 'apps/desktop/src/i18n/locales/de/other.po'), repoRoot)).toBe(false);
    expect(refreshDerivedInputs(server, repoRoot, join(repoRoot, 'README.md'))).toBe(false);
  });

  it('throws instead of serving empty numbers when the catalogues or guides cannot be read', () => {
    const empty = mkdtempSync(join(tmpdir(), 'caotang-derived-'));
    try {
      expect(() => deriveStats(empty)).toThrow(/No translation catalogues/);
      expect(() => derivedModule(`\0${I18N_STATS_ID}`, empty)).toThrow(/No translation catalogues/);
      expect(() => deriveGuideStatus(empty)).toThrow(/No English guide/);
      expect(() => derivedModule(`\0${GUIDE_STATUS_ID}`, empty)).toThrow(/No English guide/);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});
