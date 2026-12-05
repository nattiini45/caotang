/**
 * Issue #1053: a URL's `pathname` is not a filesystem path. On Windows the pathname of a URL built from `import.meta.url` is
 * `/D:/a/...`, which Node resolves to `D:\D:\a\...`, so a test that reads fixtures that way passes on Linux and macOS and
 * fails only on the Windows leg. `fileURLToPath` from `node:url` is the portable conversion, and this test fails on any
 * source file that reads `.pathname` off a URL built from `import.meta.url`.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = resolve(__dirname, '..');
const SKIP = new Set(['node_modules', 'dist', '.git', 'playwright-report', 'test-results', 'coverage']);

/** Every TypeScript and JavaScript source file in the repo, as a path from the repo root and its text. */
function sources(dir: string = repoRoot): { path: string; text: string }[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (SKIP.has(entry.name)) return [];
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return sources(full);
    if (!/\.(?:[cm]?ts|tsx|[cm]?js)$/.test(entry.name)) return [];
    return [{ path: relative(repoRoot, full).replaceAll('\\', '/'), text: readFileSync(full, 'utf8') }];
  });
}

const URL_PATHNAME = /import\.meta\.url\s*\)\s*\.pathname\b/;

describe('module URLs become paths through fileURLToPath (#1053)', () => {
  const files = sources();

  it('reads the repo, so a moved tree does not pass this test by finding nothing', () => {
    expect(files.some((file) => file.path === 'packages/import-scrivener/test/scrivener.test.ts')).toBe(true);
  });

  it('no file reads .pathname off an import.meta.url URL', () => {
    expect(files.filter((file) => URL_PATHNAME.test(file.text)).map((file) => file.path)).toEqual([]);
  });

  it('the check catches the form that broke the Windows leg', () => {
    const broken = ['new URL(', "'./fixtures/x', import.meta.url)", '.pathname'].join('');
    expect(URL_PATHNAME.test(broken)).toBe(true);
    expect(URL_PATHNAME.test("fileURLToPath(new URL('./fixtures/x', import.meta.url))")).toBe(false);
  });
});
