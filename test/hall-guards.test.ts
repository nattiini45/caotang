/**
 * The hall guard ([halls.md §3, §6](../../docs/architecture/halls.md), #432): a hall is data the app fetches, never a module the build carries,
 * and it orders things without ever taking one away.
 *
 * The schema side is here as a source read rather than a build read, because the assertions that need `dist/` belong to the bundle gate:
 * this file holds the two that hold whatever the build produced — the definitions are files nothing imports, and every view, kind and format
 * a hall might order is still offered after the reordering.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { orderViews, ORNAMENT_VIEWS } from '../apps/desktop/src/components/shell/modern/views.js';
import { orderNewKinds } from '../apps/desktop/src/app/new-menu.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const HALLS = join(ROOT, 'apps/desktop/public/halls');
const SOURCE = join(ROOT, 'apps/desktop/src');

/** Every file under a folder, by path, skipping nothing: a definition the build inlined could sit anywhere. */
function filesUnder(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) filesUnder(path, out);
    else out.push(path);
  }
  return out;
}

describe('hall definitions are assets, never modules', () => {
  it('ships every definition as a fetched file beside the app’s page', () => {
    const names = readdirSync(HALLS).sort();
    expect(names).toEqual(['creative.json', 'index.json', 'professional.json', 'study.json']);
    for (const name of names) {
      const parsed = JSON.parse(readFileSync(join(HALLS, name), 'utf8')) as Record<string, unknown>;
      expect(parsed['hallVersion'] ?? 1).toBe(1);
    }
  });

  it('has no module that imports a definition, which is what would inline one into a chunk', () => {
    // A static or dynamic `import` of a `.json` under `public/` is the failure: Vite copies `public/` verbatim and never runs it through
    // `assetsInlineLimit`, so a file nothing imports cannot become a `data:` URL or a module the first load carries (halls.md §3).
    const offenders = filesUnder(SOURCE)
      .filter((path) => /\.(ts|tsx)$/.test(path))
      .filter((path) => /(?:import|from)\s*\(?\s*['"][^'"]*\/halls\/[^'"]*\.json['"]/.test(readFileSync(path, 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('reads a definition through a fetch of the halls folder, and that is the only place the URL is built', () => {
    const model = readFileSync(join(SOURCE, 'app/hall-model.ts'), 'utf8');
    expect(model).toContain("const HALL_FOLDER = 'halls/';");
    expect(model).toContain('await fetch(hallUrl(id))');
  });
});

describe('a hall orders, it never hides', () => {
  it('keeps every view in the ornament whatever order a hall asks for', () => {
    const hinted = orderViews(['codex', 'write']);
    expect(hinted.slice(0, 2)).toEqual(['codex', 'write']);
    expect([...hinted].sort()).toEqual([...ORNAMENT_VIEWS].sort());
    // A name the build does not have, and a repeat, change nothing about what is offered.
    expect([...orderViews(['nonsense', 'codex', 'codex'])].sort()).toEqual([...ORNAMENT_VIEWS].sort());
    expect(new Set(orderViews(['nonsense', 'codex', 'codex'])).size).toBe(ORNAMENT_VIEWS.length);
  });

  it('keeps every New kind whatever order a hall asks for', () => {
    const base = orderNewKinds();
    const hinted = orderNewKinds(['scene', 'chapter']);
    expect(hinted.slice(0, 2)).toEqual(['scene', 'chapter']);
    expect([...hinted].sort()).toEqual([...base].sort());
  });
});
