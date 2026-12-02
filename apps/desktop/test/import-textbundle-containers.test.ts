/**
 * The TextBundle import on the shared preview (apps/desktop/src/import-preview/textbundle-source.ts, issue #282): a Bear `.bear2bk`
 * backup lands in Research with its dates kept as note lines, its tags as keywords or as folders by the writer's choice, and an iA
 * Writer project's Content Blocks come in in index order. The commit is the one `binder.importTree` the bus accepts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COMMAND_REGISTRY } from '@caotang/bus';
import { createEmptyManifest, createProjectState } from '@caotang/store';

import { pinFormatLocale } from '../src/i18n/locale.js';
import { activateEnglish } from '../src/i18n/runtime.js';
import { PREVIEW_HELPERS } from '../src/import-preview/helpers.js';
import { NO_EDITS, NO_OVERRIDES, buildCommit, initialSettings, type CommitInput, type PreviewNode, type PreviewPlan, type PreviewSettings } from '../src/import-preview/model.js';
import { TEXTBUNDLE_CHIPS, textbundlePreviewSource, textbundleZipPreviewSource } from '../src/import-preview/textbundle-source.js';
import { createReaderSession } from '../src/import-preview/reader-session.js';
import type { ReaderOpen, ReaderRead } from '../src/import-preview/reader-protocol.js';
import { textZip } from '../../../packages/import-read/test/zip-fixtures.js';

/** The same reader session the real Worker runs, in process, so these tests exercise real reader output in Node. */
class InProcessWorker {
  private readonly handle = createReaderSession();
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: { message: string }) => void) | null = null;
  constructor(_url: unknown, _options?: unknown) {}
  postMessage(message: { id: number } & (ReaderOpen | ReaderRead)): void {
    void this.handle(message).then(
      (result) => this.onmessage?.({ data: { id: message.id, ok: true, result } }),
      (error: unknown) => this.onmessage?.({ data: { id: message.id, ok: false, error: error instanceof Error ? error.message : String(error) } }),
    );
  }
  terminate(): void {}
}

beforeEach(() => {
  activateEnglish();
  pinFormatLocale('en-US');
  vi.stubGlobal('Worker', InProcessWorker);
});
afterEach(() => {
  activateEnglish();
  pinFormatLocale(undefined);
  vi.unstubAllGlobals();
});

const bearInfo = (title: string, created: string): string =>
  JSON.stringify({ version: 2, creatorIdentifier: 'net.shinyfrog.bear', title, 'net.shinyfrog.bear': { creationDate: created, modificationDate: created } });

const BACKUP: Record<string, string> = {
  'Bear Notes/BBB.textbundle/info.json': bearInfo('The Lamp', '2024-05-02T10:00:00Z'),
  'Bear Notes/BBB.textbundle/text.md': 'She lit the lamp. #harbour/night\n',
  'Bear Notes/AAA.textbundle/info.json': bearInfo('The Landing', '2024-05-01T10:00:00Z'),
  'Bear Notes/AAA.textbundle/text.md': 'The ferry came. #sea\n',
  'Bear Notes/CCC.textbundle/info.json': bearInfo('A loose thought', '2024-05-03T10:00:00Z'),
  'Bear Notes/CCC.textbundle/text.md': 'No tags here.\n',
};

const PROJECT: Record<string, string> = {
  'Book.textbundle/info.json': JSON.stringify({ creatorIdentifier: 'pro.writer.mac', title: 'The Book' }),
  'Book.textbundle/text.md': ['/Chapter 2.md', '/data.csv', '/Chapter 1.md'].join('\n'),
  'Book.textbundle/Chapter 1.md': '# Chapter One\n\nThe ferry came.',
  'Book.textbundle/Chapter 2.md': '# Chapter Two\n\nThe letter arrived.',
  'Book.textbundle/data.csv': 'Name,Place\nAda,The Rock',
};


const MIXED: Record<string, string> = {
  'Group/AAA.textbundle/info.json': JSON.stringify({ title: 'First note' }),
  'Group/AAA.textbundle/text.md': 'The first note.',
  'Group/Script.textbundle/info.json': JSON.stringify({ type: 'net.pointlesslyinsane.fountain', title: 'The Script' }),
  'Group/Script.textbundle/text.fountain': 'INT. HOUSE - DAY\n\nAlice waves.',
  'Group/ZZZ.textbundle/info.json': JSON.stringify({ title: 'Last note' }),
  'Group/ZZZ.textbundle/text.md': 'The last note.',
};

const filesOf = (files: Record<string, string>): { path: string; size: number; bytes: Uint8Array }[] =>
  Object.entries(files).map(([path, text]) => {
    const bytes = new TextEncoder().encode(text);
    return { path, size: bytes.length, bytes };
  });

async function open(files: Record<string, string>, fileName = 'notes.bear2bk') {
  const source = textbundlePreviewSource(fileName, filesOf(files));
  await source.load?.(() => {}, new AbortController().signal);
  return source;
}

function commitOf(plan: PreviewPlan): ReturnType<typeof buildCommit> {
  const input: CommitInput = {
    plan,
    edits: NO_EDITS,
    destination: 'manuscript',
    mapping: {},
    statuses: [],
    labels: [],
    statusAnswers: {},
    labelAnswers: {},
    codexRows: [],
    codexAnswers: {},
    codexHeld: [],
    pictures: [],
  };
  return buildCommit(input, PREVIEW_HELPERS);
}

const project = () => createProjectState(createEmptyManifest('Fixture', new Date('2026-11-01T10:00:00Z')), { now: new Date('2026-11-01T10:00:00Z') });

const withChip = (base: PreviewSettings, value: string): PreviewSettings => ({ ...base, chips: { ...base.chips, [TEXTBUNDLE_CHIPS.tags]: value } });

describe('a Bear backup in the preview', () => {
  it('proposes every note as a chapter, oldest first, and sends them to Research', async () => {
    const source = await open(BACKUP);
    const settings = initialSettings(source.chips(), source.options());
    const plan = source.plan(settings, NO_OVERRIDES);
    expect(plan.tree.map((node) => node.title)).toEqual(['The Landing', 'The Lamp', 'A loose thought']);
    expect(plan.tree.every((node) => node.place === 'research')).toBe(true);
    expect(source.fixedDestination?.(settings)).toBe('research');

    const commit = commitOf(plan);
    // Only top-level nodes carry `place`; a node inside a folder is already under it (the bus refuses place beside a parent).
    const top = commit.params.nodes.filter((node) => node.parent === undefined);
    expect(top).toHaveLength(3);
    expect(top.every((node) => node.place === 'research')).toBe(true);
    expect(commit.params.nodes.filter((node) => node.parent !== undefined).every((node) => node.place === undefined)).toBe(true);
    expect(COMMAND_REGISTRY['binder.importTree'].descriptor.validate({ ...commit.params, pictures: [] }, project() as never).ok).toBe(true);
  });

  it('threads the .bear2bk file name into a one-note backup’s classification', async () => {
    const zip = textZip({
      'Notes/Only.textbundle/info.json': bearInfo('Only note', '2024-05-01T10:00:00Z'),
      'Notes/Only.textbundle/text.md': 'The only note. #sea\n',
    });
    const source = textbundleZipPreviewSource('one.bear2bk', zip);
    await source.load?.(() => {}, new AbortController().signal);
    const settings = initialSettings(source.chips(), source.options());
    const plan = source.plan(settings, NO_OVERRIDES);
    expect(plan.tree.length).toBeGreaterThan(0);
    expect(plan.tree.every((node) => node.place === 'research')).toBe(true);
    expect(source.fixedDestination?.(settings)).toBe('research');
    const notes = plan.tree.flatMap((node) => [node.notes ?? '', ...(node.children ?? []).map((child) => child.notes ?? '')]).join('\n');
    expect(notes).toContain('Created May 1, 2024');
  });

  it('keeps each note’s dates as a note line and says the project has no date field', async () => {
    const source = await open(BACKUP);
    const settings = initialSettings(source.chips(), source.options());
    const plan = source.plan(settings, NO_OVERRIDES);
    const notes = plan.tree.flatMap((node) => [node.notes ?? '', ...(node.children ?? []).map((child) => child.notes ?? '')]).join('\n');
    expect(notes).toContain('Created May 1, 2024');
    expect(notes).toContain('Modified May 1, 2024');
    const report = (source.report?.(plan) ?? []).flatMap((section) => section.lines).join(' ');
    expect(report).toContain('3 notes kept their Bear dates as note lines');
  });

  it('writes each note’s date line once, not on every scene of the note', async () => {
    const source = await open({
      ...BACKUP,
      'Bear Notes/AAA.textbundle/text.md': 'The ferry came. #sea\n\n* * *\n\nThe tide turned.\n',
    });
    const settings = initialSettings(source.chips(), source.options());
    const plan = source.plan(settings, NO_OVERRIDES);
    const notes: string[] = [];
    const walk = (nodes: readonly PreviewNode[]): void => {
      for (const node of nodes) {
        if (node.notes !== undefined) notes.push(node.notes);
        walk(node.children ?? []);
      }
    };
    walk(plan.tree);
    const created = notes.join('\n').match(/Created May 1, 2024/g) ?? [];
    expect(created).toHaveLength(1);
  });

  it('offers the tag choice, keeps keywords by default, and sorts into tag folders when asked', async () => {
    const source = await open(BACKUP);
    const chip = source.chips().find((entry) => entry.id === TEXTBUNDLE_CHIPS.tags);
    expect(chip?.options.map((option) => option.value)).toEqual(['keywords', 'folders']);
    const settings = initialSettings(source.chips(), source.options());
    expect(settings.chips[TEXTBUNDLE_CHIPS.tags]).toBe('keywords');

    const folders = withChip(settings, 'folders');
    // A plan choice, not a read choice: the document is already read for it.
    expect(source.prepared?.(folders)).toBe(true);
    const plan = source.plan(folders, NO_OVERRIDES);
    expect(plan.tree.map((node) => node.title)).toEqual(['sea', 'harbour', 'A loose thought']);
    expect(plan.tree[1]?.children?.map((node) => node.title)).toEqual(['night']);
    expect(plan.tree[1]?.children?.[0]?.children?.map((node) => node.title)).toEqual(['The Lamp']);
    // Sorted by tag, the notes go into the manuscript rather than Research.
    expect(plan.tree.every((node) => node.place === undefined)).toBe(true);
    expect(source.fixedDestination?.(folders)).toBeUndefined();
    const commit = commitOf(plan);
    expect(commit.params.nodes.some((node) => node.place === 'research')).toBe(false);
    expect(COMMAND_REGISTRY['binder.importTree'].descriptor.validate({ ...commit.params, pictures: [] }, project() as never).ok).toBe(true);
  });

  it('a tag folder spans the notes it holds', async () => {
    const source = await open(BACKUP);
    const settings = withChip(initialSettings(source.chips(), source.options()), 'folders');
    const plan = source.plan(settings, NO_OVERRIDES);
    const sea = plan.tree[0]!;
    const note = sea.children![0]!;
    expect(sea.startBlock).toBe(note.startBlock);
    expect(sea.endBlock).toBe(note.endBlock);
    expect(sea.words).toBe(note.words);
  });
});

describe('TextBundle front matter in the preview', () => {
  it('carries scene metadata into the commit once, on the leaf scene', async () => {
    const source = await open({
      'Book.textbundle/info.json': '{}',
      'Book.textbundle/text.md': '---\npov: Elena\nday: 3\nprologue: true\ncustom: keep me\n---\n\n# Chapter\n\nFirst.\n\n* * *\n\nSecond.',
    }, 'Book.textbundle');
    const settings = initialSettings(source.chips(), source.options());
    const plan = source.plan(settings, NO_OVERRIDES);
    const nodes: PreviewNode[] = [];
    const walk = (entries: readonly PreviewNode[]): void => {
      for (const node of entries) {
        nodes.push(node);
        walk(node.children ?? []);
      }
    };
    walk(plan.tree);
    const withMeta = nodes.filter((node) => node.sceneMeta?.pov === 'Elena');
    expect(withMeta).toHaveLength(1);
    expect(withMeta[0]?.sceneMeta).toMatchObject({ pov: 'Elena', dayOffset: 3, storyPart: 'prologue' });
    expect(nodes.filter((node) => node.notes?.includes('custom: keep me'))).toHaveLength(1);

    const commit = commitOf(plan);
    const scenes = commit.params.nodes.filter((node) => node.type === 'document');
    expect(scenes.filter((node) => node.sceneMeta?.pov === 'Elena')).toHaveLength(1);
    expect(scenes.find((node) => node.sceneMeta?.pov === 'Elena')?.sceneMeta).toMatchObject({ dayOffset: 3, storyPart: 'prologue' });
  });
});

describe('a mixed Fountain and Markdown container in the preview', () => {
  it('keeps every note and marks the Fountain document as a screenplay', async () => {
    const source = await open(MIXED, 'mixed.textpack');
    const settings = initialSettings(source.chips(), source.options());
    const plan = source.plan(settings, NO_OVERRIDES);
    const docs: { title: string; body: string; kind: string | undefined }[] = [];
    const walk = (nodes: readonly PreviewNode[]): void => {
      for (const node of nodes) {
        if (node.body !== undefined) docs.push({ title: node.title, body: node.body, kind: node.kind });
        walk(node.children ?? []);
      }
    };
    walk(plan.tree);
    expect(docs.filter((doc) => doc.kind === 'screenplay')).toHaveLength(1);
    expect(docs.filter((doc) => doc.kind === undefined)).toHaveLength(2);
    const script = docs.find((doc) => doc.kind === 'screenplay');
    expect(script?.body).toBe('INT. HOUSE - DAY\n\nAlice waves.');
    expect(docs.map((doc) => doc.body).join('\n')).toContain('The first note.');
    expect(docs.map((doc) => doc.body).join('\n')).toContain('The last note.');
    const report = (source.report?.(plan) ?? []).flatMap((section) => section.lines);
    expect(report).toContain('1 Fountain bundle becomes a screenplay document beside the Markdown notes.');
    expect(report).toContain('2 Markdown notes become prose documents beside the screenplay.');

    const commit = commitOf(plan);
    expect(commit.params.nodes.filter((node) => node.type === 'document')).toHaveLength(3);
    expect(commit.params.nodes.filter((node) => node.kind === 'screenplay')).toHaveLength(1);
    expect(COMMAND_REGISTRY['binder.importTree'].descriptor.validate({ ...commit.params, pictures: [] }, project() as never).ok).toBe(true);
  });
});

describe('an iA Writer project in the preview', () => {
  it('shows the blocks in index order and names the CSV as an approximation', async () => {
    const source = await open(PROJECT, 'Book.textbundle');
    const settings = initialSettings(source.chips(), source.options());
    const plan = source.plan(settings, NO_OVERRIDES);
    const bodies = plan.tree.flatMap((node) => [node.body ?? '', ...(node.children ?? []).map((child) => child.body ?? '')]).join('\n');
    expect(bodies.indexOf('The letter arrived.')).toBeLessThan(bodies.indexOf('The ferry came.'));
    expect(bodies).toContain('Ada, The Rock');
    const report = (source.report?.(plan) ?? []).flatMap((section) => section.lines).join(' ');
    expect(report).toContain('2 iA Writer Content Blocks came in where the index lists them');
    expect(report).toContain('1 CSV file became paragraphs');
    // A project archive is a manuscript, not a note app's backup.
    expect(plan.tree.every((node) => node.place === undefined)).toBe(true);
    expect(source.chips().some((entry) => entry.id === TEXTBUNDLE_CHIPS.tags)).toBe(false);
  });
});
