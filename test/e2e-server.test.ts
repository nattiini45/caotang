import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { resolveConfig } from 'vite';
import { afterEach, describe, expect, it, vi } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));
const app = join(root, 'apps/desktop');

/** The workspace modules the app's source imports at run time (type-only imports and the font packages' asset URLs aside). */
function importedByTheApp(): string[] {
  const sources = readdirSync(join(app, 'src'), { recursive: true, encoding: 'utf8' }).filter((file) => /\.tsx?$/.test(file));
  const found = sources.flatMap((file) => {
    const text = readFileSync(join(app, 'src', file), 'utf8');
    return [...text.matchAll(/^(?:import|export)\s+(?!type\b)[^;'"]*?from\s+'(@caotang\/[^'?]+)'|\bimport\('(@caotang\/[^'?]+)'\)/gm)].map((match) => match[1] ?? match[2]!);
  });
  return [...new Set(found)].filter((id) => !id.startsWith('@caotang/font-')).sort();
}

const served = async () => (await resolveConfig({ configFile: join(app, 'vite.config.ts'), logLevel: 'silent' }, 'serve'));

afterEach(() => { vi.unstubAllEnvs(); });

describe('the end-to-end dev server', () => {
  it('pre-bundles every workspace module the app imports, so none is served as source beside its bundled copy', async () => {
    vi.stubEnv('CAOTANG_E2E_SERVER', '1');
    const included = new Set((await served()).optimizeDeps.include);
    const imported = importedByTheApp();
    expect(imported).toContain('@caotang/store');
    expect(imported.filter((id) => !included.has(id))).toEqual([]);
  }, 30_000);

  it('leaves the workspace packages as source for pnpm dev, so an edit there reloads', async () => {
    vi.stubEnv('CAOTANG_E2E_SERVER', '');
    expect((await served()).optimizeDeps.include?.filter((id) => id.startsWith('@caotang/'))).toEqual([]);
  }, 30_000);
});
