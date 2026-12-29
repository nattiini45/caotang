/**
 * The seeded 300k-word fixture generator (#395): determinism, the totals the issue names, and
 * that the app's own store opens the generated folder.
 *
 * The fixture is written to a temporary folder twice and compared byte for byte; the second
 * seed differs. The totals are read from the opened project with the store's own words rule
 * (`countBody`), not from the generator's own summary, and the screenplay and Ink container are
 * checked with the screenplay paginator and the Ink compile gate.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { NodeArtifactFs } from '../packages/artifact-fs-node/src/index.js';
import { countBody, folderRole, partFolderIds, readProject, type ProjectState } from '../packages/store/src/index.js';
import { estimatePageCount, parseFountain } from '../packages/screenplay/src/index.js';
import { compileInk } from '../packages/dialogue/src/index.js';
import {
  FIXTURE_CODEX_ENTRIES,
  FIXTURE_LARGEST_SCENE_WORDS,
  FIXTURE_MARKER_FILE,
  FIXTURE_SCENES,
  FIXTURE_SCENES_BY_SCRIPT,
  FIXTURE_SCREENPLAY_PAGES,
  FIXTURE_TOTAL_WORDS,
  FIXTURE_WORDS_BY_SCRIPT,
  generateFixture,
  writeFixture,
  type FixtureScript,
} from '../tools/perf/make-fixture.js';

/** Every file under `root` as a POSIX-relative path → raw bytes, in sorted path order. */
function readTree(root: string, rel = ''): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  const entries = readdirSync(join(root, rel), { withFileTypes: true }).sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
  for (const entry of entries) {
    const relPath = rel === '' ? entry.name : `${rel}/${entry.name}`;
    const abs = join(root, relPath);
    if (entry.isDirectory()) {
      for (const [path, bytes] of readTree(root, relPath)) out.set(path, bytes);
    } else {
      out.set(relPath, readFileSync(abs));
    }
  }
  return out;
}

/** Which of the fixture's four script classes a generated prose scene belongs to, from its text alone. */
function scriptOf(body: string): FixtureScript {
  if (/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(body) || body.includes('*') || body.includes('`') || /^> /m.test(body) || /^- /m.test(body)) {
    return 'markup';
  }
  if (/\p{scx=Han}/u.test(body)) return 'chinese';
  if (/[\u0590-\u05FF\u0600-\u06FF]/.test(body)) return 'rtl';
  return 'latin';
}

let dirA = '';
let dirB = '';
let dirOther = '';
let stateA: ProjectState;
let noticesA: Awaited<ReturnType<typeof readProject>>['notices'];

beforeAll(async () => {
  dirA = mkdtempSync(join(tmpdir(), 'caotang-perf-a-'));
  dirB = mkdtempSync(join(tmpdir(), 'caotang-perf-b-'));
  dirOther = mkdtempSync(join(tmpdir(), 'caotang-perf-other-'));
  writeFixture(dirA, 395);
  writeFixture(dirB, 395);
  writeFixture(dirOther, 396);
  const loaded = await readProject(new NodeArtifactFs(dirA));
  stateA = loaded.state;
  noticesA = loaded.notices;
});

afterAll(() => {
  rmSync(dirA, { recursive: true, force: true });
  rmSync(dirB, { recursive: true, force: true });
  rmSync(dirOther, { recursive: true, force: true });
});

describe('the seeded perf fixture (#395)', () => {
  it('writes the same bytes for the same seed and different bytes for another seed', () => {
    const a = readTree(dirA);
    const b = readTree(dirB);
    expect([...a.keys()]).toEqual([...b.keys()]);
    expect(a.size).toBeGreaterThan(FIXTURE_SCENES + FIXTURE_CODEX_ENTRIES);
    for (const [path, bytes] of a) {
      const twin = b.get(path);
      expect(twin !== undefined && twin.equals(bytes), path).toBe(true);
    }
    const other = readTree(dirOther);
    expect(other.get('caotang.json')?.equals(a.get('caotang.json') ?? Buffer.alloc(0))).toBe(false);
    expect(other.size).toBe(a.size);
    // A second in-memory generation matches the written one.
    const memory = generateFixture(395);
    expect(memory.files.size).toBe(a.size);
    for (const [path, bytes] of a) {
      expect(Buffer.from(memory.files.get(path) ?? '', 'utf8').equals(bytes), path).toBe(true);
    }
  });

  it('opens in the app store with no notices, orphans or repaired files', async () => {
    const loaded = await readProject(new NodeArtifactFs(dirA));
    expect(loaded.notices).toEqual([]);
    expect(loaded.orphans).toEqual([]);
    expect(loaded.orphanCodex).toEqual([]);
    expect(loaded.encodingIssues).toEqual([]);
    expect(noticesA).toEqual([]);
    expect(stateA.manifest.app).toBe('caotang');
    expect(stateA.manifest.tree.some((n) => n.id === 'root')).toBe(true);
  });

  it('has 3 parts, 60 chapters and 300 prose scenes', () => {
    const tree = stateA.manifest.tree;
    const parts = [...partFolderIds(tree)];
    expect(parts).toHaveLength(3);
    for (const partId of parts) {
      const chapters = tree.filter((n) => n.parentId === partId && n.type === 'folder');
      expect(chapters).toHaveLength(20);
      for (const chapter of chapters) {
        expect(folderRole(tree, chapter.id)).toBe('chapter');
        expect(tree.filter((n) => n.parentId === chapter.id && n.type === 'document' && n.kind === undefined)).toHaveLength(5);
      }
    }
    const prose = tree.filter((n) => n.type === 'document' && n.kind === undefined);
    expect(prose).toHaveLength(FIXTURE_SCENES);
  });

  it('totals exactly 300,000 words in a 70/20/5/5 mix with one 12,000-word scene', () => {
    const tree = stateA.manifest.tree;
    expect(FIXTURE_SCENES_BY_SCRIPT).toEqual({ latin: 210, chinese: 60, rtl: 15, markup: 15 });
    expect(FIXTURE_WORDS_BY_SCRIPT).toEqual({ latin: 210_000, chinese: 60_000, rtl: 15_000, markup: 15_000 });
    const scenes = tree.filter((n) => n.type === 'document' && n.kind === undefined);
    const sceneWords: Record<FixtureScript, number> = { latin: 0, chinese: 0, rtl: 0, markup: 0 };
    const sceneCount: Record<FixtureScript, number> = { latin: 0, chinese: 0, rtl: 0, markup: 0 };
    let total = 0;
    let largest = 0;
    let largestCount = 0;
    for (const node of scenes) {
      const body = stateA.documents.get(node.id)?.body;
      expect(body, node.id).toBeDefined();
      const words = countBody(body ?? '').words;
      total += words;
      const script = scriptOf(body ?? '');
      sceneWords[script] += words;
      sceneCount[script] += 1;
      if (words > largest) {
        largest = words;
        largestCount = 1;
      } else if (words === largest) {
        largestCount += 1;
      }
    }
    expect(total).toBe(FIXTURE_TOTAL_WORDS);
    expect(largest).toBe(FIXTURE_LARGEST_SCENE_WORDS);
    expect(largestCount).toBe(1);
    expect(sceneCount).toEqual(FIXTURE_SCENES_BY_SCRIPT);
    expect(sceneWords).toEqual(FIXTURE_WORDS_BY_SCRIPT);
    // The same numbers are the issue's percentages by both scenes and words.
    for (const script of ['latin', 'chinese', 'rtl', 'markup'] as const) {
      expect(sceneCount[script] / FIXTURE_SCENES).toBeCloseTo(FIXTURE_WORDS_BY_SCRIPT[script] / FIXTURE_TOTAL_WORDS, 10);
      expect(sceneWords[script] / FIXTURE_TOTAL_WORDS).toBeCloseTo({ latin: 0.7, chinese: 0.2, rtl: 0.05, markup: 0.05 }[script], 10);
    }
  });

  it('writes a 110-page screenplay and an Ink container that compiles', () => {
    const screenplayNode = stateA.manifest.tree.find((n) => n.type === 'document' && n.kind === 'screenplay');
    expect(screenplayNode).toBeDefined();
    const screenplay = stateA.documents.get(screenplayNode?.id ?? '')?.body ?? '';
    const parsed = parseFountain(screenplay);
    expect(parsed.scenes.length).toBe(FIXTURE_SCREENPLAY_PAGES);
    expect(estimatePageCount(parsed.elements)).toBe(FIXTURE_SCREENPLAY_PAGES);

    const dialogueNode = stateA.manifest.tree.find((n) => n.type === 'dialogue');
    expect(dialogueNode).toBeDefined();
    const ink = stateA.documents.get(dialogueNode?.id ?? '')?.body ?? '';
    const compiled = compileInk(ink);
    expect(compiled.errors).toEqual([]);
    expect(compiled.ok).toBe(true);
  });

  it('holds 400 codex entries, each with its redundancy file', async () => {
    expect(stateA.manifest.codex).toHaveLength(FIXTURE_CODEX_ENTRIES);
    expect(new Set(stateA.manifest.codex?.map((entry) => entry.name.toLowerCase()))?.size).toBe(FIXTURE_CODEX_ENTRIES);
    const codexFiles = await new NodeArtifactFs(dirA).listFiles('codex');
    expect(codexFiles).toHaveLength(FIXTURE_CODEX_ENTRIES);
    for (const entry of stateA.manifest.codex ?? []) {
      expect(codexFiles).toContain(`${entry.id}.md`);
    }
  });

  it('records truthful derived word counts for every document body', () => {
    const counts = stateA.manifest.derived.wordCounts;
    expect(stateA.manifest.derived.ruleVersion).toBe(2);
    expect(Object.keys(counts)).toHaveLength(stateA.documents.size);
    for (const [id, record] of stateA.documents) {
      expect(counts[id], id).toBe(countBody(record.body).words);
    }
  });

  it('weaves codex names and aliases into every scene, with two entries in one paragraph', () => {
    const entries = stateA.manifest.codex ?? [];
    const scenes = stateA.manifest.tree.filter((n) => n.type === 'document' && n.kind === undefined);
    const mentioned = new Set<string>();
    for (const node of scenes) {
      const attached = entries.filter((entry) => entry.attachments.includes(node.id));
      expect(attached.length, node.title).toBeGreaterThanOrEqual(2);
      const body = stateA.documents.get(node.id)?.body ?? '';
      let hasName = false;
      let hasAlias = false;
      let sameParagraph = false;
      for (const paragraph of body.split('\n\n')) {
        const inParagraph = new Set<string>();
        for (const entry of attached) {
          const nameHit = paragraph.includes(entry.name);
          const aliasHit = entry.aliases.some((alias) => paragraph.includes(alias));
          if (nameHit) {
            hasName = true;
            mentioned.add(entry.id);
          }
          if (aliasHit) {
            hasAlias = true;
            mentioned.add(entry.id);
          }
          if (nameHit || aliasHit) inParagraph.add(entry.id);
        }
        if (inParagraph.size >= 2) sameParagraph = true;
      }
      expect(hasName, node.title + ' names an attached entry').toBe(true);
      expect(hasAlias, node.title + ' uses an alias').toBe(true);
      expect(sameParagraph, node.title + ' mentions two entries in one paragraph').toBe(true);
    }
    expect(mentioned.size).toBe(entries.length);
    for (const entry of entries) expect(entry.attachments.length, entry.name).toBeGreaterThan(0);
  });

  it('writes Chinese as ordinary unspaced prose', () => {
    const scenes = stateA.manifest.tree.filter((n) => n.type === 'document' && n.kind === undefined);
    let chineseScenes = 0;
    for (const node of scenes) {
      const body = stateA.documents.get(node.id)?.body ?? '';
      if (scriptOf(body) !== 'chinese') continue;
      chineseScenes += 1;
      expect(body.includes(' '), node.title + ' has no spaces inside its Chinese paragraphs').toBe(false);
      expect(body.includes('\t'), node.title + ' has no tabs').toBe(false);
    }
    expect(chineseScenes).toBe(FIXTURE_SCENES_BY_SCRIPT.chinese);
  });

  it('refuses to force-replace a folder it did not write, and replaces its own', () => {
    const foreign = mkdtempSync(join(tmpdir(), 'caotang-perf-foreign-'));
    // The replaced folder is kept beside the new one, so the fixture lives one level down and both go with the parent.
    const parent = mkdtempSync(join(tmpdir(), 'caotang-perf-owned-'));
    const owned = join(parent, 'fixture');
    try {
      writeFileSync(join(foreign, 'notes.txt'), 'keep me', 'utf8');
      expect(() => writeFixture(foreign, 395, { force: true })).toThrow(/no valid .* marker/);
      expect(readFileSync(join(foreign, 'notes.txt'), 'utf8')).toBe('keep me');
      expect(existsSync(join(foreign, FIXTURE_MARKER_FILE))).toBe(false);
      expect(existsSync(join(dirA, FIXTURE_MARKER_FILE))).toBe(true);

      writeFixture(owned, 395);
      const before = readFileSync(join(owned, 'caotang.json'), 'utf8');
      writeFixture(owned, 396, { force: true });
      const after = readFileSync(join(owned, 'caotang.json'), 'utf8');
      expect(after).not.toBe(before);
      expect(existsSync(join(owned, FIXTURE_MARKER_FILE))).toBe(true);
    } finally {
      rmSync(foreign, { recursive: true, force: true });
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it('refuses a linked marker without deleting the folder', (context) => {
    const linked = mkdtempSync(join(tmpdir(), 'caotang-perf-linked-'));
    try {
      writeFileSync(join(linked, 'notes.txt'), 'keep me', 'utf8');
      try {
        symlinkSync(join(dirA, FIXTURE_MARKER_FILE), join(linked, FIXTURE_MARKER_FILE), 'file');
      } catch (error) {
        if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM') {
          context.skip();
          return;
        }
        throw error;
      }
      expect(() => writeFixture(linked, 395, { force: true })).toThrow(/no valid .* marker/);
      expect(readFileSync(join(linked, 'notes.txt'), 'utf8')).toBe('keep me');
      expect(readdirSync(linked).sort()).toEqual([FIXTURE_MARKER_FILE, 'notes.txt']);
    } finally {
      rmSync(linked, { recursive: true, force: true });
    }
  });

  it('runs the CLI when its path comes through a symlinked checkout', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'caotang-perf-link-'));
    const perfDir = fileURLToPath(new URL('../tools/perf', import.meta.url));
    const linked = join(cwd, 'linked-perf');
    try {
      symlinkSync(perfDir, linked, process.platform === 'win32' ? 'junction' : 'dir');
      const run = spawnSync(process.execPath, [join(linked, 'make-fixture.ts'), '--help'], { cwd, encoding: 'utf8' });
      expect(run.status).toBe(0);
      expect(run.stdout).toContain('Usage:');
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it('rejects option tokens where --out or --seed needs a value', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'caotang-perf-cli-'));
    const generator = fileURLToPath(new URL('../tools/perf/make-fixture.ts', import.meta.url));
    try {
      const outMissing = spawnSync(process.execPath, [generator, '--out', '--help'], { cwd, encoding: 'utf8' });
      expect(outMissing.status).toBe(1);
      expect(outMissing.stderr).toContain('--out needs a value');
      expect(existsSync(join(cwd, '--help'))).toBe(false);

      const seedMissing = spawnSync(process.execPath, [generator, '--seed', '--force', '--out', 'fixture'], {
        cwd,
        encoding: 'utf8',
      });
      expect(seedMissing.status).toBe(1);
      expect(seedMissing.stderr).toContain('--seed needs a value');
      expect(existsSync(join(cwd, 'fixture'))).toBe(false);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
