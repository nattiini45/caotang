/** The Plottr import on the shared preview (#290): beat hierarchy, scene cards, threads, codex rows, notes and pictures. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { activateEnglish } from '../src/i18n/runtime.js';
import { pinFormatLocale } from '../src/i18n/locale.js';
import { NO_EDITS, buildCommit, initialSettings, type PreviewSettings } from '../src/import-preview/model.js';
import { PREVIEW_HELPERS } from '../src/import-preview/helpers.js';
import { createReaderSession } from '../src/import-preview/reader-session.js';
import type { ReaderOpen, ReaderRead } from '../src/import-preview/reader-protocol.js';
import { plottrPreviewSource } from '../src/import-preview/plottr-source.js';

class InProcessWorker {
  private readonly handle = createReaderSession();
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: { message: string }) => void) | null = null;
  postMessage(message: { id: number } & (ReaderOpen | ReaderRead)): void {
    void this.handle(message).then(
      (result) => this.onmessage?.({ data: { id: message.id, ok: true, result } }),
      (error: unknown) => this.onmessage?.({ data: { id: message.id, ok: false, error: error instanceof Error ? error.message : String(error) } }),
    );
  }
  terminate(): void {}
}

beforeEach(() => { activateEnglish(); pinFormatLocale('en-US'); vi.stubGlobal('Worker', InProcessWorker); });
afterEach(() => { activateEnglish(); pinFormatLocale(undefined); vi.unstubAllGlobals(); });

const fixture = (name: string): Uint8Array => new Uint8Array(readFileSync(resolve(__dirname, '../../../packages/import-plottr/test/fixtures', name)));
async function openBytes(name: string, bytes: Uint8Array) {
  const opened = plottrPreviewSource(name, bytes);
  expect(opened.ok).toBe(true);
  if (!opened.ok) throw new Error('not opened');
  await opened.source.load?.(() => {}, new AbortController().signal);
  return opened.source;
}
async function open(name = 'simple-story.pltr') {
  return openBytes(name, fixture(name));
}
const settings = (source: Awaited<ReturnType<typeof open>>): PreviewSettings => initialSettings(source.chips(), source.options());

describe('plottrPreviewSource', () => {
  it('turns flat beats and cards into chapters and synopsis-only scenes', async () => {
    const source = await open();
    const plan = source.plan(settings(source), { noSplit: [], sceneAt: [], chapterAt: [] });
    expect(plan.tree[0]?.title).toBe('Act 1');
    expect(plan.tree[0]?.children?.map((node) => node.title)).toEqual(['The Beginning', 'Discovery']);
    const scene = plan.tree[0]?.children?.[0];
    expect(scene?.synopsis).toContain('Opening scene.');
    expect(scene?.body).toBe('');
    expect(plan.counts.scenes).toBe(5);
  });

  it('maps Hamlet people, places, notes, tags, plotlines, scene participants and pictures', async () => {
    const source = await open('hamlet.pltr');
    const plan = source.plan(settings(source), { noSplit: [], sceneAt: [], chapterAt: [] });
    expect(plan.tree.map((node) => node.title)).toContain('Act 5');
    const scene = plan.tree.flatMap((node) => node.children ?? []).find((node) => node.title.includes('duel'));
    expect(scene?.sceneMeta?.expectedPresent).toContain('Hamlet');
    expect(scene?.sceneMeta?.locations).toContain('Elsinore Castle');
    expect(scene?.sceneMeta?.threads?.[0]?.id).toBeTruthy();
    expect(scene?.keywords).toContain('THEME: Mortality');
    expect(source.codexRows?.().some((row) => row.name === 'Hamlet' && row.type === 'character')).toBe(true);
    expect(source.codexRows?.().some((row) => row.name === 'Elsinore Castle' && row.type === 'location')).toBe(true);
    expect(plan.tree.some((node) => node.place === 'research' && node.title === 'Character Chart')).toBe(true);
    expect(source.pictures?.().length).toBeGreaterThan(0);
  });

  it('offers the books of a series and keeps another book\'s cards out of the chosen book', async () => {
    const file = {
      series: { name: 'Series' },
      books: { allIds: [1, 2], 1: { title: 'First' }, 2: { title: 'Second' } },
      beats: {
        1: { index: { 10: { id: 10, title: 'First act', position: 0 } }, children: { null: [10], 10: [] } },
        2: { index: { 20: { id: 20, title: 'Second act', position: 0 } }, children: { null: [20], 20: [] } },
      },
      lines: [{ id: 1, bookId: 1, title: 'First plot' }, { id: 2, bookId: 2, title: 'Second plot' }],
      cards: [
        { id: 1, beatId: 10, lineId: 1, title: 'First card', description: 'one' },
        { id: 2, beatId: 20, lineId: 2, title: 'Second card', description: 'two' },
      ],
    };
    const source = await openBytes('series.pltr', new TextEncoder().encode(JSON.stringify(file)));
    expect(source.chips()[0]?.options.map((option) => option.label)).toEqual(['First', 'Second']);
    const firstPlan = source.plan(settings(source), { noSplit: [], sceneAt: [], chapterAt: [] });
    expect(firstPlan.tree.map((node) => node.title)).toEqual(['First act']);
    const secondSettings = settings(source);
    secondSettings.chips['plottr-book'] = '2';
    const secondPlan = source.plan(secondSettings, { noSplit: [], sceneAt: [], chapterAt: [] });
    expect(secondPlan.tree.map((node) => node.title)).toEqual(['Second act']);
    expect(secondPlan.tree[0]?.children?.map((node) => node.title)).toEqual(['Second card']);
  });

  it('merges cards across plotlines in line order and keeps stacked cards consecutive', async () => {
    const file = {
      series: { name: 'Series' },
      books: { allIds: [1], 1: { title: 'Book' } },
      beats: [{ id: 1, title: 'Act', position: 0 }],
      lines: [{ id: 1, bookId: 1, title: 'One' }, { id: 2, bookId: 1, title: 'Two' }],
      cards: [
        { id: 1, beatId: 1, lineId: 1, title: 'Later plotline event', positionWithinLine: 1, positionInChapter: 0 },
        { id: 2, beatId: 1, lineId: 2, title: 'First stacked card', positionWithinLine: 0, positionInChapter: 0 },
        { id: 3, beatId: 1, lineId: 1, title: 'Second stacked card', positionWithinLine: 0, positionInChapter: 1 },
      ],
    };
    const source = await openBytes('order.pltr', new TextEncoder().encode(JSON.stringify(file)));
    const plan = source.plan(settings(source), { noSplit: [], sceneAt: [], chapterAt: [] });
    expect(plan.tree[0]?.children?.map((node) => node.title)).toEqual(['First stacked card', 'Second stacked card', 'Later plotline event']);
  });

  it('leaves unsupported images out with a named loss instead of aborting the outline', async () => {
    const raw = JSON.parse(new TextDecoder().decode(fixture('simple-story.pltr'))) as Record<string, unknown>;
    raw['images'] = { 1: { id: 1, name: 'Motion', data: 'data:image/gif;base64,R0lGODdhAQABAIAAAP///////ywAAAAAAQABAAACAkQBADs=' } };
    raw['characters'] = [{ id: 1, name: 'Ada', imageId: 1 }];
    const source = await openBytes('gif.pltr', new TextEncoder().encode(JSON.stringify(raw)));
    const plan = source.plan(settings(source), { noSplit: [], sceneAt: [], chapterAt: [] });
    expect(source.pictures?.()).toEqual([]);
    expect(plan.losses.map((loss) => loss.message).join('\n')).toContain('Unsupported embedded images were left out');
    expect(source.codexRows?.().find((row) => row.name === 'Ada')?.visualRefs).toBeUndefined();
    raw['images'] = { 1: { id: 1, name: 'Vector', data: 'data:image/svg+xml;base64,PHN2Zy8+' } };
    const svgSource = await openBytes('svg.pltr', new TextEncoder().encode(JSON.stringify(raw)));
    expect(svgSource.pictures?.()).toEqual([]);
  });

  it('turning images off removes picture markdown and codex visual references', async () => {
    const raw = JSON.parse(new TextDecoder().decode(fixture('simple-story.pltr'))) as Record<string, unknown>;
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    raw['images'] = { 1: { id: 1, name: 'Portrait', data: `data:image/png;base64,${png}` } };
    raw['characters'] = [{ id: 1, name: 'Ada', description: 'Navigator', imageId: 1 }];
    const source = await openBytes('no-pictures.pltr', new TextEncoder().encode(JSON.stringify(raw)));
    const initial = settings(source);
    initial.options['pictures'] = false;
    source.plan(initial, { noSplit: [], sceneAt: [], chapterAt: [] });
    const row = source.codexRows?.().find((item) => item.name === 'Ada');
    expect(row?.visualRefs).toBeUndefined();
    expect(row?.page?.body).not.toContain('import:plottr-image');
  });

  it('commits through the shared importTree shape in one plan', async () => {
    const source = await open();
    const initial = settings(source);
    const plan = source.plan(initial, { noSplit: [], sceneAt: [], chapterAt: [] });
    const commit = buildCommit({ plan, edits: NO_EDITS, destination: 'manuscript', mapping: {}, statuses: [], labels: [], statusAnswers: {}, labelAnswers: {}, codexRows: source.codexRows?.() ?? [], codexAnswers: {}, codexHeld: [], pictures: source.pictures?.() ?? [] }, PREVIEW_HELPERS);
    expect(commit.params.nodes.filter((node) => node.type === 'document')).toHaveLength(5);
    expect(commit.params.nodes[1]?.sceneMeta?.threads?.length).toBeGreaterThan(0);
    const hamlet = plottrPreviewSource('hamlet.pltr', fixture('hamlet.pltr'));
    if (hamlet.ok) {
      await hamlet.source.load?.(() => {}, new AbortController().signal);
      const hamletRow = hamlet.source.codexRows?.().find((row) => row.name === 'Hamlet');
    expect(hamletRow?.visualRefs?.length).toBe(1);
    expect(hamletRow?.keywords).toContain('Main');
    expect(hamletRow?.description).toContain('Prince of Denmark');
    expect(hamletRow?.attachmentNodes?.length).toBeGreaterThan(0);
    }
  });

  it('adds linked research notes as extra codex attachments', async () => {
    const source = await open('hamlet.pltr');
    const initial = settings(source);
    const plan = source.plan(initial, { noSplit: [], sceneAt: [], chapterAt: [] });
    const rows = source.codexRows?.() ?? [];
    const commit = buildCommit({ plan, edits: NO_EDITS, destination: 'manuscript', mapping: {}, statuses: [], labels: [], statusAnswers: {}, labelAnswers: {}, codexRows: rows, codexAnswers: {}, codexHeld: [], pictures: source.pictures?.() ?? [] }, PREVIEW_HELPERS);
    const hamlet = commit.params.codex?.entries.find((entry) => entry.name === 'Hamlet');
    expect(hamlet?.alsoAttach?.length).toBeGreaterThan(0);
    expect(hamlet?.alsoAttach?.every((at) => commit.params.nodes[at]?.place === 'research')).toBe(true);
  });

  it('keeps unresolved series-level orphan cards out of one chosen book and names them', async () => {
    const file = {
      series: { name: 'Series' },
      books: { allIds: [1, 2], 1: { title: 'First' }, 2: { title: 'Second' } },
      beats: {
        1: { index: { 10: { id: 10, title: 'First act', position: 0 } }, children: { null: [10], 10: [] } },
        2: { index: { 20: { id: 20, title: 'Second act', position: 0 } }, children: { null: [20], 20: [] } },
      },
      cards: [{ id: 1, title: 'Series card', description: 'unplaced' }],
    };
    const source = await openBytes('orphan-series.pltr', new TextEncoder().encode(JSON.stringify(file)));
    const plan = source.plan(settings(source), { noSplit: [], sceneAt: [], chapterAt: [] });
    expect(plan.tree.map((node) => node.title)).toEqual(['First act']);
    expect(plan.losses.map((loss) => loss.message).join('\n')).toContain('Series-level cards with no book were not imported');
  });

  it('keeps picture refs unique when raw Plottr image ids differ only outside the ref alphabet', async () => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const file = {
      series: { name: 'Series' }, beats: [], cards: [],
      images: {
        1: { id: 'a/b', name: 'One', data: `data:image/png;base64,${png}` },
        2: { id: 'a?b', name: 'Two', data: `data:image/png;base64,${png}` },
      },
    };
    const source = await openBytes('colliding-images.pltr', new TextEncoder().encode(JSON.stringify(file)));
    const refs = source.pictures?.().map((picture) => picture.ref) ?? [];
    expect(new Set(refs).size).toBe(2);
  });

  it('keeps at most the shared 500-picture import batch cap and names the omission', async () => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const images: Record<string, unknown> = {};
    for (let id = 1; id <= 501; id += 1) images[id] = { id, name: `Image ${id}`, data: `data:image/png;base64,${png}` };
    const source = await openBytes('many-images.pltr', new TextEncoder().encode(JSON.stringify({ series: { name: 'Series' }, beats: [], cards: [], images })));
    const plan = source.plan(settings(source), { noSplit: [], sceneAt: [], chapterAt: [] });
    expect(source.pictures?.()).toHaveLength(500);
    expect(plan.losses.map((loss) => loss.message).join('\n')).toContain('500 pictures');
  });

  it('counts nested beats in the chapter count', async () => {
    const file = {
      series: { name: 'Series' },
      books: { allIds: [1], 1: { title: 'Book' } },
      beats: { 1: { index: { 1: { id: 1, title: 'Act', position: 0 }, 2: { id: 2, title: 'Nested chapter', position: 0 } }, children: { null: [1], 1: [2], 2: [] } } },
      cards: [],
    };
    const source = await openBytes('nested-beats.pltr', new TextEncoder().encode(JSON.stringify(file)));
    const plan = source.plan(settings(source), { noSplit: [], sceneAt: [], chapterAt: [] });
    expect(plan.counts.chapters).toBe(2);
  });

  it('refuses a preview tree that cannot fit the shared node cap instead of offering an impossible import', async () => {
    const cards = Array.from({ length: 5001 }, (_, id) => ({ id, beatId: 1, title: `Card ${id}`, description: '' }));
    const file = { series: { name: 'Series' }, books: { allIds: [1], 1: { title: 'Book' } }, beats: [{ id: 1, title: 'Act', position: 0 }], cards };
    const source = await openBytes('too-many-nodes.pltr', new TextEncoder().encode(JSON.stringify(file)));
    const plan = source.plan(settings(source), { noSplit: [], sceneAt: [], chapterAt: [] });
    expect(plan.tree).toEqual([]);
    expect(plan.losses.map((loss) => loss.message).join('\n')).toContain('5,000');
    expect(plan.refusal).toContain('5,000');
  });

  it('names a case-variant plotline it cannot preserve as a distinct thread', async () => {
    const file = {
      series: { name: 'Series' },
      books: { allIds: [1], 1: { title: 'Book' } },
      beats: [{ id: 1, title: 'Act', position: 0 }],
      lines: [{ id: 1, bookId: 1, title: 'The Lamp' }, { id: 2, bookId: 1, title: 'the lamp' }],
      cards: [
        { id: 1, beatId: 1, lineId: 1, title: 'Setup', positionWithinLine: 0 },
        { id: 2, beatId: 1, lineId: 2, title: 'Use', positionWithinLine: 1 },
      ],
    };
    const source = await openBytes('case-lines.pltr', new TextEncoder().encode(JSON.stringify(file)));
    const plan = source.plan(settings(source), { noSplit: [], sceneAt: [], chapterAt: [] });
    expect(plan.losses.map((loss) => loss.message).join('\n')).toContain('the lamp');
    const threads = plan.tree[0]?.children?.flatMap((node) => node.sceneMeta?.threads ?? []).map((thread) => thread.id) ?? [];
    expect(new Set(threads.map((id) => id.toLowerCase())).size).toBe(threads.length);
  });


  it('leaves out a supported picture whose encoded reference cannot fit the shared ref limit', async () => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const id = `image-${'x'.repeat(200)}`;
    const file = { series: { name: 'Series' }, beats: [], cards: [], images: { 1: { id, name: 'Long', data: `data:image/png;base64,${png}` } } };
    const source = await openBytes('long-image-id.pltr', new TextEncoder().encode(JSON.stringify(file)));
    const plan = source.plan(settings(source), { noSplit: [], sceneAt: [], chapterAt: [] });
    expect(source.pictures?.()).toEqual([]);
    expect(plan.losses.map((loss) => loss.message).join('\n')).toContain('references');
  });

});
