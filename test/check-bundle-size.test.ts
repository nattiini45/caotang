/**
 * The bundle-size gate (tools/check-bundle-size.mjs), on fake sizes: what it accepts, and each way it fails. The real numbers are
 * the script's BUDGET, set from a build, and CI runs the script on the build itself.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BUDGET,
  MOBILE_BUDGET,
  analyse,
  budgetFor,
  chunkName,
  initialFilesOf,
  initialStylesOf,
  readBuild,
  renderReport,
  type Budget,
  type Chunk,
} from '../tools/check-bundle-size.mjs';

const kB = (n: number): number => n * 1000;

const budget: Budget = {
  chunkLimit: kB(500),
  allow: { 'fontkit.es': kB(750), app: kB(640) },
  initialGzip: kB(700),
  totalJs: kB(5000),
};

function chunk(file: string, rawKb: number, gzipKb = rawKb / 3): Chunk {
  return { file, bytes: kB(rawKb), gzip: kB(gzipKb) };
}

/** A build that passes: an entry, one allow-listed app chunk, fontkit lazy, and a few small lazy chunks. */
const GOOD: readonly Chunk[] = [
  chunk('index-aVYiHL54.js', 400),
  chunk('app-9gel3XQa.js', 600),
  chunk('fontkit.es-B1-xruQ9.js', 711),
  chunk('wire-QBW0gQ5L.js', 313),
  chunk('es-DAMQN0Qa.js', 382),
];
const INITIAL = ['index-aVYiHL54.js', 'app-9gel3XQa.js'];

describe('chunkName', () => {
  it('drops the extension and the 8-character hash, whatever characters the hash holds', () => {
    expect(chunkName('index-aVYiHL54.js')).toBe('index');
    expect(chunkName('fontkit.es-B1-xruQ9.js')).toBe('fontkit.es');
    expect(chunkName('NotoSansMonoCJKsc-Regular-ChO2Pj-J.js')).toBe('NotoSansMonoCJKsc-Regular');
    expect(chunkName('vendor-react-BF-f0fsR.js')).toBe('vendor-react');
    expect(chunkName('pdf.worker.min-CjEcRF4W.mjs')).toBe('pdf.worker.min');
  });

  it('leaves a name without a hash as it is', () => {
    expect(chunkName('main.js')).toBe('main');
  });
});

describe('initialFilesOf', () => {
  const html = `<!doctype html><html><head>
    <script type="module" crossorigin src="/app/assets/index-aVYiHL54.js"></script>
    <link rel="modulepreload" crossorigin href="/app/assets/vendor-react-BF-f0fsR.js">
    <link rel="stylesheet" crossorigin href="/app/assets/index-DVvcK7w0.css">
    <link rel="modulepreload" href="/app/assets/width-D_Ch_kz3.js">
  </head><body><div id="root"></div></body></html>`;

  it('lists the module script and the modulepreload links, and not the stylesheet', () => {
    expect(initialFilesOf(html)).toEqual(['index-aVYiHL54.js', 'vendor-react-BF-f0fsR.js', 'width-D_Ch_kz3.js']);
  });

  it('reads a tag whose attributes come in another order, and skips a comment that names a script', () => {
    const other =
      '<!-- <script src="/assets/x-AAAAAAAA.js"> --><link href="/assets/a-BBBBBBBB.js" rel="modulepreload"><script src="/assets/b-CCCCCCCC.js" type="module"></script>';
    expect(initialFilesOf(other)).toEqual(['a-BBBBBBBB.js', 'b-CCCCCCCC.js']);
  });
});

describe('analyse', () => {
  it('passes a build inside every limit', () => {
    const report = analyse(GOOD, INITIAL, budget);
    expect(report.problems).toEqual([]);
    expect(report.initialGzip).toBeCloseTo(kB(400 / 3) + kB(600 / 3), 3);
    expect(report.totalJs).toBe(kB(400 + 600 + 711 + 313 + 382));
    expect(report.rows.filter((row) => row.initial).map((row) => row.name).sort()).toEqual(['app', 'index']);
  });

  it('fails a chunk over the limit that is not on the allow-list', () => {
    const report = analyse([...GOOD, chunk('docx-AAAAAAAA.js', 501)], INITIAL, budget);
    expect(report.problems).toEqual([expect.stringContaining('docx-AAAAAAAA.js is 501.0 kB')]);
    expect(report.problems[0]).toContain('not on the allow-list');
  });

  it('accepts a chunk of exactly the limit', () => {
    expect(analyse([...GOOD, chunk('docx-AAAAAAAA.js', 500)], INITIAL, budget).problems).toEqual([]);
  });

  it('fails fontkit over 750 kB, and an allow-listed chunk over its own cap', () => {
    const fontkit = analyse([chunk('index-aVYiHL54.js', 400), chunk('app-9gel3XQa.js', 600), chunk('fontkit.es-B1-xruQ9.js', 751)], INITIAL, budget);
    expect(fontkit.problems).toEqual([expect.stringContaining('fontkit.es-B1-xruQ9.js is 751.0 kB, over its allow-list cap of 750.0 kB')]);
    const app = analyse([chunk('index-aVYiHL54.js', 400), chunk('app-9gel3XQa.js', 641), chunk('fontkit.es-B1-xruQ9.js', 711)], INITIAL, budget);
    expect(app.problems).toEqual([expect.stringContaining('app-9gel3XQa.js is 641.0 kB, over its allow-list cap of 640.0 kB')]);
  });

  it('fails an allow-list entry that no longer needs to be there', () => {
    const small = [chunk('index-aVYiHL54.js', 400), chunk('app-9gel3XQa.js', 480), chunk('fontkit.es-B1-xruQ9.js', 711)];
    expect(analyse(small, INITIAL, budget).problems).toEqual([expect.stringContaining('"app" is on the allow-list but its chunk is 480.0 kB')]);
    const gone = [chunk('index-aVYiHL54.js', 400), chunk('fontkit.es-B1-xruQ9.js', 711)];
    expect(analyse(gone, ['index-aVYiHL54.js'], budget).problems).toEqual([expect.stringContaining('"app" is on the allow-list but no chunk has that name')]);
  });

  it('fails a first load over its gzip budget, and says by how much', () => {
    const report = analyse([chunk('index-aVYiHL54.js', 400, 400), chunk('app-9gel3XQa.js', 600, 301), chunk('fontkit.es-B1-xruQ9.js', 711)], INITIAL, budget);
    expect(report.problems).toEqual([expect.stringContaining('first load is 701.0 kB gzip, over the 700.0 kB budget')]);
  });

  it('counts only the chunks index.html loads as the first load', () => {
    const report = analyse([...GOOD, chunk('wire-QBW0gQ5L.js', 313, 900)], INITIAL, budget);
    expect(report.problems).toEqual([]);
  });

  it('fails all JS over its ceiling', () => {
    const extra = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => chunk(`${id}-AAAAAAAA.js`, 499));
    const report = analyse([...GOOD, ...extra], INITIAL, budget);
    expect(report.problems).toEqual([expect.stringContaining('all JS is 5400.0 kB, over the 5000.0 kB ceiling')]);
  });

  it('fails a first-load file that is not in the build', () => {
    const report = analyse(GOOD, [...INITIAL, 'missing-AAAAAAAA.js'], budget);
    expect(report.problems).toEqual([expect.stringContaining('index.html loads missing-AAAAAAAA.js, which is not in the build')]);
  });
});

describe('Modern: the lazy chunk, the stylesheets and Modern first load (modern-interface.md §12)', () => {
  const modernBudget: Budget = {
    ...budget,
    totalJs: kB(6000),
    lazy: { 'modern-shell': kB(70) },
    css: { entry: kB(100), entryMargin: 0.01, caps: { 'modern-shell': kB(30) } },
    modernFirstLoadDelta: kB(25),
  };
  const MODERN = chunk('modern-shell-PuIyez0W.js', 5, 2);
  const styles = (entryKb: number, modernKb: number, initial = ['index-DVvcK7w0.css']) => ({
    files: [chunk('index-DVvcK7w0.css', entryKb, entryKb / 5), chunk('modern-shell-L4IqL40g.css', modernKb, modernKb / 4)],
    initial,
  });

  it('names a stylesheet chunk without its hash, and reads the stylesheet links of index.html', () => {
    expect(chunkName('modern-shell-L4IqL40g.css')).toBe('modern-shell');
    expect(initialStylesOf('<link rel="stylesheet" crossorigin href="/app/assets/index-DVvcK7w0.css"><link rel="modulepreload" href="/a-AAAAAAAA.js">')).toEqual([
      'index-DVvcK7w0.css',
    ]);
  });

  it('passes a Modern chunk on use within its caps, and reports Modern first load over Classic’s', () => {
    const report = analyse([...GOOD, MODERN], INITIAL, modernBudget, styles(100, 12));
    expect(report.problems).toEqual([]);
    expect(report.modernFirstLoad).toBeCloseTo(report.initialGzip + kB(2) + kB(3), 3);
    expect(renderReport(report)).toMatch(/Modern first load: [\d.]+ kB gzip \(5\.0 kB over Classic's\)/);
  });

  it('fails the Modern chunk in the first load, over its cap, or missing', () => {
    expect(analyse([...GOOD, MODERN], [...INITIAL, MODERN.file], modernBudget, styles(100, 12)).problems).toEqual([
      expect.stringContaining('modern-shell-PuIyez0W.js is in the first load'),
    ]);
    expect(analyse([...GOOD, chunk('modern-shell-PuIyez0W.js', 71, 20)], INITIAL, modernBudget, styles(100, 12)).problems).toEqual([
      expect.stringContaining('over its lazy cap of 70.0 kB'),
    ]);
    expect(analyse(GOOD, INITIAL, modernBudget, styles(100, 12)).problems).toEqual([expect.stringContaining('"modern-shell" is not in the build')]);
  });

  it('fails the entry stylesheet beyond its measured size plus 1%, and Modern’s stylesheet over its cap or in the first load', () => {
    expect(analyse([...GOOD, MODERN], INITIAL, modernBudget, styles(101, 12)).problems).toEqual([]);
    expect(analyse([...GOOD, MODERN], INITIAL, modernBudget, styles(101.1, 12)).problems).toEqual([
      expect.stringContaining('the entry stylesheet is 101.1 kB'),
    ]);
    expect(analyse([...GOOD, MODERN], INITIAL, modernBudget, styles(100, 31)).problems).toEqual([expect.stringContaining('over its cap of 30.0 kB')]);
    expect(
      analyse([...GOOD, MODERN], INITIAL, modernBudget, styles(100, 12, ['index-DVvcK7w0.css', 'modern-shell-L4IqL40g.css'])).problems,
    ).toContainEqual(expect.stringContaining('modern-shell-L4IqL40g.css is linked from index.html'));
  });

  it('fails Modern first load more than 25 kB over Classic’s', () => {
    const heavy = chunk('modern-shell-PuIyez0W.js', 69, 23);
    expect(analyse([...GOOD, heavy], INITIAL, modernBudget, styles(100, 12)).problems).toEqual([
      expect.stringContaining('more than the 25.0 kB allowed'),
    ]);
  });

  it('holds Modern’s caps in the real budget: 70 kB of JS and 98.3 kB of CSS after the storage banner’s own row, within 37 kB gzip of Classic', () => {
    expect(BUDGET.lazy?.['modern-shell']).toBe(70_000);
    expect(BUDGET.lazy?.['window-manager']).toBe(67_400);
    expect(BUDGET.lazy?.['hall-chooser-lazy']).toBe(6_840);
    expect(BUDGET.lazy?.csl).toBe(55_200);
    expect(BUDGET.lazy?.['SourceShelf']).toBe(25_000);
    expect(BUDGET.css?.caps['modern-shell']).toBe(98_300);
    expect(BUDGET.css?.entryMargin).toBe(0.01);
    expect(BUDGET.modernFirstLoadDelta).toBe(37_000);
    expect(BUDGET.totalJs).toBe(11_845_000);
  });

  it('pins the approved ceilings: all JS 11,845,000 bytes, vendor-store 801,000 and package-shared 550,000 raw, and the first load 1,131,000 gzip', () => {
    expect(BUDGET.totalJs).toBe(11_845_000);
    expect(BUDGET.allow.index).toBeUndefined();
    expect(BUDGET.allow['app-shared']).toBe(812_000);
    expect(BUDGET.allow['pdf.worker.min']).toBe(1_173_000);
    expect(BUDGET.allow['package-shared']).toBe(550_000);
    expect(BUDGET.allow['vendor-store']).toBe(801_000);
    expect(BUDGET.initialGzip).toBe(1_131_000);
  });
});

describe('renderReport', () => {
  it('prints a table of chunks, largest first, with raw and gzip sizes, and says what it found', () => {
    const lines = renderReport(analyse(GOOD, INITIAL, budget)).split('\n');
    expect(lines[0]).toMatch(/^chunk\s+raw kB\s+gzip kB\s+loads$/);
    expect(lines[1]).toMatch(/^fontkit\.es-B1-xruQ9\.js\s+711\.0\s+237\.0\s+on use \(cap 750\.0\)$/);
    expect(lines.some((line) => line.startsWith('first load'))).toBe(true);
    expect(lines[lines.length - 1]).toBe('bundle size: ok');
  });

  it('lists each problem, and says the check failed', () => {
    const text = renderReport(analyse([...GOOD, chunk('docx-AAAAAAAA.js', 501)], INITIAL, budget));
    expect(text).toContain('bundle size: FAILED');
    expect(text).toContain('docx-AAAAAAAA.js is 501.0 kB');
  });
});

describe('readBuild', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('reads index.html, the JS and the stylesheets under assets, and ignores everything else there', () => {
    const dist = mkdtempSync(join(tmpdir(), 'caotang-bundle-'));
    dirs.push(dist);
    mkdirSync(join(dist, 'assets'));
    writeFileSync(join(dist, 'index.html'), '<script type="module" src="/assets/index-aVYiHL54.js"></script>');
    writeFileSync(join(dist, 'assets', 'index-aVYiHL54.js'), 'x'.repeat(2000));
    writeFileSync(join(dist, 'assets', 'index-aVYiHL54.js.map'), '{}');
    writeFileSync(join(dist, 'assets', 'pdf.worker.min-CjEcRF4W.mjs'), 'y'.repeat(3000));
    writeFileSync(join(dist, 'assets', 'index-DVvcK7w0.css'), 'a{}');
    const build = readBuild(dist);
    expect(build.initial).toEqual(['index-aVYiHL54.js']);
    expect(build.styles.files.map((file) => file.file)).toEqual(['index-DVvcK7w0.css']);
    expect(build.styles.initial).toEqual([]);
    expect(build.chunks).toHaveLength(2);
    expect(build.chunks[0]).toMatchObject({ file: 'index-aVYiHL54.js', bytes: 2000 });
    expect(build.chunks[0]?.gzip).toBeGreaterThan(0);
    expect(build.chunks[0]?.gzip).toBeLessThan(200);
    expect(build.chunks[1]).toMatchObject({ file: 'pdf.worker.min-CjEcRF4W.mjs', bytes: 3000 });
  });

  it('fails and says to build first when there is no build', () => {
    expect(() => readBuild(join(tmpdir(), 'caotang-no-such-build'))).toThrow(/pnpm build/);
  });
});

describe('BUDGET', () => {
  it('holds the two limits the owner fixed: 500 kB per chunk, and fontkit up to 750 kB', () => {
    expect(BUDGET.chunkLimit).toBe(500_000);
    expect(BUDGET.allow['fontkit.es']).toBe(750_000);
  });

  it('has a ceiling for the first load and for all JS', () => {
    expect(BUDGET.initialGzip).toBeGreaterThan(0);
    expect(BUDGET.totalJs).toBeGreaterThan(BUDGET.chunkLimit);
  });
});

describe('MOBILE_BUDGET: the mobile build (mobile.md §3.1)', () => {
  const bytes = (file: string, size: number): Chunk => ({ file, bytes: size, gzip: Math.round(size / 3) });

  /**
   * A build holding every chunk the budget names: each allow-listed chunk over the 500 kB limit and under its own cap, each lazy
   * chunk small and on use, and the entry stylesheet beside every lazy stylesheet. `package-shared` and the entry stylesheet take
   * the sizes given, which is how the first mobile build measured.
   */
  function mobileBuild(packageShared: number, entryCss: number) {
    const onUse = ['fontkit.es', 'pdf.worker.min'];
    const allow = Object.keys(BUDGET.allow).map((name) => bytes(`${name}-AAAAAAAA.js`, name === 'package-shared' ? packageShared : 520_000));
    const lazy = Object.keys(BUDGET.lazy ?? {}).map((name) => bytes(`${name}-AAAAAAAA.js`, 1_000));
    const entry = bytes('index-AAAAAAAA.js', 400_000);
    const initial = [
      'index-AAAAAAAA.js',
      ...Object.keys(BUDGET.allow)
        .filter((name) => !onUse.includes(name))
        .map((name) => `${name}-AAAAAAAA.js`),
    ];
    const styles = {
      files: [bytes('app-shared-BxR6_eKF.css', entryCss), ...Object.keys(BUDGET.css?.caps ?? {}).map((name) => bytes(`${name}-AAAAAAAA.css`, 1_000))],
      initial: ['app-shared-BxR6_eKF.css'],
    };
    return { chunks: [entry, ...allow, ...lazy], initial, styles };
  }

  it('is the web budget with two numbers of its own: package-shared and the entry stylesheet', () => {
    expect(MOBILE_BUDGET.chunkLimit).toBe(BUDGET.chunkLimit);
    expect(MOBILE_BUDGET.initialGzip).toBe(BUDGET.initialGzip);
    expect(MOBILE_BUDGET.totalJs).toBe(BUDGET.totalJs);
    expect(MOBILE_BUDGET.lazy).toEqual(BUDGET.lazy);
    expect(MOBILE_BUDGET.modernFirstLoadDelta).toBe(BUDGET.modernFirstLoadDelta);
    expect(MOBILE_BUDGET.css?.entryMargin).toBe(BUDGET.css?.entryMargin);
    expect(MOBILE_BUDGET.css?.caps).toEqual(BUDGET.css?.caps);
    expect({ ...MOBILE_BUDGET.allow, 'package-shared': BUDGET.allow['package-shared'] }).toEqual(BUDGET.allow);
    expect(MOBILE_BUDGET.allow['package-shared']).toBe(575_000);
    expect(MOBILE_BUDGET.css?.entry).toBe(108_357);
  });

  it('measures a dist-mobile directory against it, and every other build against the web budget', () => {
    expect(budgetFor(join('apps', 'desktop', 'dist-mobile'))).toBe(MOBILE_BUDGET);
    expect(budgetFor(join('apps', 'desktop', 'dist'))).toBe(BUDGET);
    expect(budgetFor(join('apps', 'desktop', 'dist-account'))).toBe(BUDGET);
  });

  it('accepts the first mobile build, which the web budget refuses', () => {
    const build = mobileBuild(568_444, 108_357);
    expect(analyse(build.chunks, build.initial, MOBILE_BUDGET, build.styles).problems).toEqual([]);
    expect(analyse(build.chunks, build.initial, BUDGET, build.styles).problems).toEqual([
      expect.stringContaining('package-shared-AAAAAAAA.js is 568.4 kB, over its allow-list cap of 543.0 kB'),
      expect.stringContaining('the entry stylesheet is 108.4 kB, over 106.6 kB measured plus 1%'),
    ]);
  });

  it('still fails a mobile build that grows past its own measurement', () => {
    const build = mobileBuild(575_001, 109_441);
    expect(analyse(build.chunks, build.initial, MOBILE_BUDGET, build.styles).problems).toEqual([
      expect.stringContaining('package-shared-AAAAAAAA.js is 575.0 kB, over its allow-list cap of 575.0 kB'),
      expect.stringContaining('the entry stylesheet is 109.4 kB, over 108.4 kB measured plus 1%'),
    ]);
  });
});
