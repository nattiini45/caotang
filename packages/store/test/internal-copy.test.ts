/**
 * Who a copy is for — `write.ts` `WriteOptions.copyFor`: a `user` copy refuses a declined, non-UTF-8 file it cannot hold;
 * an `internal` copy (the desktop's safety bundle, which a failed adopt restores) mirrors what the state holds.
 */

import { describe, expect, it } from 'vitest';
import {
  MemoryArtifactFs,
  exportProjectZip,
  readProject,
  writeProject,
  type ProjectState,
} from '../src/index.js';
import { projectWith } from '../src/testing.js';
import { savedFolder } from './project-folder-fixture.js';

const T0 = new Date('2026-10-20T09:00:00.000Z');
const T1 = new Date('2026-10-20T09:30:00.000Z');

/** Bytes no UTF-8 decoder accepts. */
const NOT_TEXT = new Uint8Array([0xff, 0xfe, 0x41, 0x00]);

const CHAPTER = 'n_CHAPTR0001';
const HELD = 'n_HED0000001';
const STRAY_CODEX = 'codex/c_VANSHED002.md';
const SCREENPLAY = 'n_SCRPT00001';

function project(): ProjectState {
  return projectWith({
    title: 'Keeper',
    now: T0,
    nodes: [
      { title: 'Chapter 1', id: CHAPTER },
      { parentId: CHAPTER, title: 'Held', body: 'The ferry was late.', id: HELD },
    ],
  });
}

/** The same book with a screenplay, whose own file is `.fountain` beside the older `.md` name (paths.ts `bodyNamesOf`). */
function screenplayProject(): ProjectState {
  return projectWith({
    title: 'Keeper',
    now: T0,
    nodes: [
      { title: 'Chapter 1', id: CHAPTER },
      { parentId: CHAPTER, title: 'Script', body: 'INT. FERRY - DAY', type: 'document', kind: 'screenplay', id: SCREENPLAY },
    ],
  });
}

/**
 * {@link project} saved, then `unreadable` overwritten with bytes that are not text. A refusal test breaks one file only,
 * or the document refusal (step 1) would mask the codex one (step 2c): both say "not UTF-8".
 */
async function folderWith(...unreadable: string[]): Promise<MemoryArtifactFs> {
  const fs = await savedFolder(project(), T0);
  for (const path of unreadable) await fs.writeBytesAtomic(path, NOT_TEXT);
  return fs;
}

const folderWithUnreadableCodex = (): Promise<MemoryArtifactFs> => folderWith(STRAY_CODEX);
const folderWithUnreadableFiles = (): Promise<MemoryArtifactFs> => folderWith(STRAY_CODEX, `docs/${HELD}.md`);

/** The screenplay's own file gone and its older `.md` unreadable: the load falls back to the `.md` and declines it. */
async function folderWithHeldScreenplay(): Promise<MemoryArtifactFs> {
  const fs = await savedFolder(screenplayProject(), T0);
  await fs.remove(`docs/${SCREENPLAY}.fountain`);
  await fs.writeBytesAtomic(`docs/${SCREENPLAY}.md`, NOT_TEXT);
  return fs;
}

describe('a copy the writer takes home refuses a file it cannot hold', () => {
  it('refuses a codex file the load declined, because its bytes are not text', async () => {
    const fs = await folderWithUnreadableCodex();
    const loaded = await readProject(fs, { now: T1 });
    expect([...loaded.state.declinedCodexFiles]).toEqual(['c_VANSHED002.md']);

    await expect(writeProject(new MemoryArtifactFs(), loaded.state, { now: T1 })).rejects.toThrow(
      /codex file .* is not UTF-8/,
    );
  });

  it('refuses a document the load held, because it will not write an empty one in its place', async () => {
    const fs = await folderWith(`docs/${HELD}.md`);
    const loaded = await readProject(fs, { now: T1 });
    expect(loaded.state.declinedDocFiles.has(`${HELD}.md`)).toBe(true);

    await expect(writeProject(new MemoryArtifactFs(), loaded.state, { now: T1 })).rejects.toThrow(
      /document .* is not UTF-8/,
    );
  });

  it('is what a bundle is, so a bundle of such a project refuses as well', async () => {
    const fs = await folderWithUnreadableCodex();
    const loaded = await readProject(fs, { now: T1 });

    await expect(exportProjectZip(loaded.state, { now: T1 })).rejects.toThrow(/codex file .* is not UTF-8/);
  });
});

describe('an internal copy mirrors what the state holds', () => {
  it('leaves a codex file the load could not read out of the copy, and names it', async () => {
    const fs = await folderWithUnreadableFiles();
    const loaded = await readProject(fs, { now: T1 });

    const target = new MemoryArtifactFs();
    const report = await writeProject(target, loaded.state, { now: T1, copyFor: 'internal' });

    expect(await target.exists(STRAY_CODEX)).toBe(false);
    expect(report.omitted).toEqual([STRAY_CODEX]);
    expect(report.emptied).toEqual([`docs/${HELD}.md`]);
  });

  it('writes the empty body a held document shows, so the copy still loads', async () => {
    const fs = await folderWithUnreadableFiles();
    const loaded = await readProject(fs, { now: T1 });

    const target = new MemoryArtifactFs();
    const report = await writeProject(target, loaded.state, { now: T1, copyFor: 'internal' });

    expect(report.emptied).toContain(`docs/${HELD}.md`);
    expect(report.omitted).not.toContain(`docs/${HELD}.md`);
    expect(await target.exists(`docs/${HELD}.md`)).toBe(true);
    // A manifest naming a document the copy does not hold would be a fatal load.
    const copied = await readProject(target, { now: T1 });
    expect(copied.report.ok).toBe(true);
    expect(copied.state.documents.get(HELD)?.body).toBe('');
  });

  it('names the file the load declined, and not the file it writes in its place', async () => {
    const fs = await folderWithHeldScreenplay();
    const loaded = await readProject(fs, { now: T1 });
    expect(loaded.state.declinedDocFiles.has(`${SCREENPLAY}.md`)).toBe(true);
    expect(loaded.state.declinedDocFiles.has(`${SCREENPLAY}.fountain`)).toBe(false);

    const target = new MemoryArtifactFs();
    const report = await writeProject(target, loaded.state, { now: T1, copyFor: 'internal' });

    // The copy writes the screenplay's own file, empty, so it loads.
    expect(report.written).toContain(`docs/${SCREENPLAY}.fountain`);
    expect(await target.exists(`docs/${SCREENPLAY}.fountain`)).toBe(true);
    const copied = await readProject(target, { now: T1 });
    expect(copied.report.ok).toBe(true);

    // That file is not the declined one, so nothing is emptied; the declined `.md` is left out, and named once.
    expect(report.emptied ?? []).toEqual([]);
    expect(report.omitted).toEqual([`docs/${SCREENPLAY}.md`]);
    expect(report.written).not.toContain(`docs/${SCREENPLAY}.md`);
    expect(await target.exists(`docs/${SCREENPLAY}.md`)).toBe(false);
  });

  it('leaves the author’s own file exactly as it is', async () => {
    const fs = await folderWithUnreadableFiles();

    await writeProject(fs, (await readProject(fs, { now: T1 })).state, { now: T1, copyFor: 'internal' });

    expect(await fs.readBytes(STRAY_CODEX)).toEqual(NOT_TEXT);
    expect(await fs.readBytes(`docs/${HELD}.md`)).toEqual(NOT_TEXT);
  });

  it('is a bundle too, so the safety bundle a failed adopt needs can be made', async () => {
    const fs = await folderWithUnreadableFiles();
    const loaded = await readProject(fs, { now: T1 });

    const bundle = await exportProjectZip(loaded.state, { now: T1, copyFor: 'internal' });

    expect(bundle.omitted).toEqual(expect.arrayContaining([STRAY_CODEX]));
    expect(bundle.entries).not.toContain(STRAY_CODEX);
  });

  it('is the writer’s choice, not the default: a user copy of the same project still refuses', async () => {
    const loaded = await readProject(await folderWithUnreadableCodex(), { now: T1 });
    await expect(exportProjectZip(loaded.state, { now: T1 })).rejects.toThrow(/codex file .* is not UTF-8/);
  });
});
