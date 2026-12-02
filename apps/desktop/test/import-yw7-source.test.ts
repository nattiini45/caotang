/** The yWriter import on the shared preview (#291): calendar-date anchoring and scene declarations. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { pinFormatLocale } from '../src/i18n/locale.js';
import { activateEnglish } from '../src/i18n/runtime.js';
import { NO_OVERRIDES, initialSettings, type PreviewNode, type PreviewSettings } from '../src/import-preview/model.js';
import { createReaderSession } from '../src/import-preview/reader-session.js';
import type { ReaderOpen, ReaderRead } from '../src/import-preview/reader-protocol.js';
import { yw7LossText, yw7PreviewSource } from '../src/import-preview/yw7-source.js';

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

const PROJECT = `<?xml version="1.0" encoding="utf-8"?>
<YWRITER7>
<PROJECT><Title>Dated book</Title><AuthorName>A. Writer</AuthorName></PROJECT>
<CHARACTERS><CHARACTER><ID>1</ID><Title>Mara</Title></CHARACTER></CHARACTERS>
<LOCATIONS><LOCATION><ID>1</ID><Title>Harbour</Title></LOCATION></LOCATIONS>
<ITEMS><ITEM><ID>1</ID><Title>Compass</Title></ITEM></ITEMS>
<SCENES>
<SCENE><ID>1</ID><Title>First</Title><SceneContent>One.</SceneContent><SpecificDateTime>2020-03-01 20:00</SpecificDateTime><Characters><CharID>1</CharID></Characters><Locations><LocID>1</LocID></Locations><Items><ItemID>1</ItemID></Items></SCENE>
<SCENE><ID>2</ID><Title>Second</Title><SceneContent>Two.</SceneContent><SpecificDateTime>2020-03-03 08:00</SpecificDateTime></SCENE>
</SCENES>
<CHAPTERS><CHAPTER><ID>1</ID><Title>Chapter</Title><Scenes><ScID>1</ScID><ScID>2</ScID></Scenes></CHAPTER></CHAPTERS>
</YWRITER7>`;

const open = async () => {
  const source = yw7PreviewSource('dated.yw7', new TextEncoder().encode(PROJECT));
  await source.load?.(() => {}, new AbortController().signal);
  return source;
};
const prepare = async (source: Awaited<ReturnType<typeof open>>, chips: Record<string, string> = {}): Promise<PreviewSettings> => {
  const initial = initialSettings(source.chips(), source.options());
  const settings = { chips: { ...initial.chips, ...chips }, options: { ...initial.options } };
  await source.prepare?.(settings, new AbortController().signal);
  return settings;
};
const flatten = (nodes: readonly PreviewNode[]): PreviewNode[] => nodes.flatMap((node) => [node, ...flatten(node.children ?? [])]);
const scene = (source: Awaited<ReturnType<typeof open>>, settings: PreviewSettings, title: string): PreviewNode | undefined =>
  flatten(source.plan(settings, NO_OVERRIDES).tree).find((node) => node.title === title);

describe('yWriter loss wording', () => {
  it('leaves the count to the dialog instead of repeating it', () => {
    expect(yw7LossText({ code: 'markup-underline', count: 1 })).toBe('underlined passage that kept its words but not its underline');
    expect(yw7LossText({ code: 'markup-tag', count: 4 })).toBe('unknown yWriter markup tags that kept their words but not their formatting');
    expect(yw7LossText({ code: 'field', subject: 'truncated-notes', title: 'Mara', detail: 'notes', value: '50000' })).toBe('The notes of “Mara” are too long; text after 50000 characters is left out.');
  });
});

describe('the yWriter preview', () => {
  it('re-anchors specific dates against the earliest dated scene by default', async () => {
    const source = await open();
    const settings = await prepare(source);
    const chip = source.chips().find((item) => item.id === 'yw7-day-zero');
    expect(chip?.value).toBe('earliest');
    expect(chip?.options).toHaveLength(3);
    expect(scene(source, settings, 'First')?.sceneMeta?.dayOffset).toBe(0);
    expect(scene(source, settings, 'Second')?.sceneMeta?.dayOffset).toBe(2);
  });

  it('uses the dated scene the writer chooses as day zero', async () => {
    const source = await open();
    const settings = await prepare(source, { 'yw7-day-zero': 'scene:2' });
    expect(scene(source, settings, 'First')?.sceneMeta?.dayOffset).toBe(-2);
    expect(scene(source, settings, 'Second')?.sceneMeta?.dayOffset).toBe(0);
  });

  it('maps characters and items to expected presence, locations to attachments, and project metadata', async () => {
    const source = await open();
    const settings = await prepare(source);
    const meta = scene(source, settings, 'First')?.sceneMeta;
    expect(meta?.pov).toBe('Mara');
    expect(meta?.expectedPresent).toEqual(['Mara', 'Compass']);
    expect(meta?.locations).toEqual(['Harbour']);
    expect(scene(source, settings, 'First')?.notes).not.toContain('POV:');
    expect(scene(source, settings, 'First')?.notes).not.toContain('Present:');
    expect(source.metadata?.()).toEqual({ title: 'Dated book', author: 'A. Writer' });
    expect(source.scanExtra?.().map((item) => item.text).join('\n')).toContain('First');
    expect(source.codexRows?.().find((row) => row.name === 'Compass')?.type).toBe('object');
  });


  it('pages the day-zero choices so a scene beyond the first thirty can anchor the import', async () => {
    const scenes = Array.from({ length: 35 }, (_, index) => `<SCENE><ID>${index + 1}</ID><Title>Day ${index + 1}</Title><SceneContent>Text.</SceneContent><SpecificDateTime>2020-${String(Math.floor(index / 28) + 1).padStart(2, '0')}-${String((index % 28) + 1).padStart(2, '0')} 08:00</SpecificDateTime></SCENE>`).join('');
    const refs = Array.from({ length: 35 }, (_, index) => `<ScID>${index + 1}</ScID>`).join('');
    const xml = `<?xml version="1.0"?><YWRITER7><SCENES>${scenes}</SCENES><CHAPTERS><CHAPTER><ID>1</ID><Title>Chapter</Title><Scenes>${refs}</Scenes></CHAPTER></CHAPTERS></YWRITER7>`;
    const source = yw7PreviewSource('many-dates.yw7', new TextEncoder().encode(xml));
    await source.load?.(() => {}, new AbortController().signal);
    await prepare(source);
    const firstPage = source.chips().find((item) => item.id === 'yw7-day-zero');
    expect(firstPage?.options.some((option) => option.value === 'scene:35')).toBe(false);
    expect(source.chips().some((item) => item.id === 'yw7-day-zero-page')).toBe(true);
    const settings = await prepare(source, { 'yw7-day-zero-page': '1' });
    const secondPage = source.chips().find((item) => item.id === 'yw7-day-zero');
    expect(secondPage?.options.some((option) => option.value === 'scene:35')).toBe(true);
    const chosen = await prepare(source, { 'yw7-day-zero-page': '1', 'yw7-day-zero': 'scene:35' });
    expect(scene(source, chosen, 'Day 1')?.sceneMeta?.dayOffset).toBe(-37);
    expect(scene(source, chosen, 'Day 35')?.sceneMeta?.dayOffset).toBe(0);
    expect(settings.chips['yw7-day-zero-page']).toBe('1');
  });

  it('follows the day-zero page chosen in the dialog without a second Worker read', async () => {
    const scenes = Array.from({ length: 35 }, (_, index) => `<SCENE><ID>${index + 1}</ID><Title>Day ${index + 1}</Title><SceneContent>Text.</SceneContent><SpecificDateTime>2020-01-${String(index + 1).padStart(2, '0')} 08:00</SpecificDateTime></SCENE>`).join('');
    const refs = Array.from({ length: 35 }, (_, index) => `<ScID>${index + 1}</ScID>`).join('');
    const xml = `<?xml version="1.0"?><YWRITER7><SCENES>${scenes}</SCENES><CHAPTERS><CHAPTER><ID>1</ID><Title>Chapter</Title><Scenes>${refs}</Scenes></CHAPTER></CHAPTERS></YWRITER7>`;
    const source = yw7PreviewSource('many-dates.yw7', new TextEncoder().encode(xml));
    await source.load?.(() => {}, new AbortController().signal);
    const initial = await prepare(source);
    const paged = { chips: { ...initial.chips, 'yw7-day-zero-page': '1' }, options: initial.options };
    source.plan(paged, NO_OVERRIDES);
    expect(source.chips().find((item) => item.id === 'yw7-day-zero-page')?.value).toBe('1');
  });

  it('does not let an empty scene claim the next scene’s first block', async () => {
    const xml = `<?xml version="1.0"?><YWRITER7><SCENES><SCENE><ID>1</ID><Title>Empty</Title><SceneContent></SceneContent></SCENE><SCENE><ID>2</ID><Title>Next</Title><SceneContent>Text.</SceneContent></SCENE></SCENES><CHAPTERS><CHAPTER><ID>1</ID><Title>Chapter</Title><Scenes><ScID>1</ScID><ScID>2</ScID></Scenes></CHAPTER></CHAPTERS></YWRITER7>`;
    const source = yw7PreviewSource('empty.yw7', new TextEncoder().encode(xml));
    await source.load?.(() => {}, new AbortController().signal);
    const settings = await prepare(source);
    const empty = scene(source, settings, 'Empty');
    const next = scene(source, settings, 'Next');
    expect(empty?.endBlock).toBeLessThan(empty?.startBlock ?? 0);
    expect(next?.startBlock).toBe(0);
  });
});
