/** The Scrivener import on the shared preview (#275): nested binder structure, metadata, compile exclusions, media stubs and Trash. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { activateEnglish } from '../src/i18n/runtime.js';
import { PREVIEW_HELPERS } from '../src/import-preview/helpers.js';
import { NO_EDITS, NO_OVERRIDES, buildCommit, initialSettings, type PreviewNode } from '../src/import-preview/model.js';
import { createReaderSession } from '../src/import-preview/reader-session.js';
import type { ReaderOpen, ReaderRead } from '../src/import-preview/reader-protocol.js';
import { scrivenerPreviewSource } from '../src/import-preview/scrivener-source.js';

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
  vi.stubGlobal('Worker', InProcessWorker);
});
afterEach(() => {
  activateEnglish();
  vi.unstubAllGlobals();
});

function fixtureReq(): ReaderOpen {
  const root = 'packages/import-scrivener/test/fixtures/ScrivenerTesting.scriv';
  const files: { path: string; size: number; bytes: Uint8Array }[] = [];
  const walk = (dir: string, prefix: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isDirectory()) walk(path, rel);
      else {
        const bytes = new Uint8Array(readFileSync(path));
        files.push({ path: rel, size: bytes.length, bytes });
      }
    }
  };
  walk(root, 'ScrivenerTesting.scriv');
  return { kind: 'open', reader: 'scrivener-folder', files };
}

const flatten = (nodes: readonly PreviewNode[]): PreviewNode[] => nodes.flatMap((node) => [node, ...flatten(node.children ?? [])]);
const nodesKeywordSecond = (source: ReturnType<typeof scrivenerPreviewSource>, settings: ReturnType<typeof initialSettings>): readonly string[] => flatten(source.plan(settings, NO_OVERRIDES).tree).find((node) => node.title === 'Second')?.keywords ?? [];

describe('the Scrivener preview', () => {
  it('shows the binder tree with synopsis, notes, status, label, keywords and compile exclusion', async () => {
    const source = scrivenerPreviewSource('ScrivenerTesting.scriv', fixtureReq());
    await source.load?.(() => {}, new AbortController().signal);
    const settings = initialSettings(source.chips(), source.options());
    const plan = source.plan(settings, NO_OVERRIDES);
    const nodes = flatten(plan.tree);
    const volume = nodes.find((node) => node.title === 'Volume 1');
    const part = nodes.find((node) => node.title === 'Part One: The Salt Road');
    const chapter = nodes.find((node) => node.title === 'Chapter 1: Departure');
    const opening = nodes.find((node) => node.title === '01 - Opening');
    expect(volume?.children?.some((node) => node.id === part?.id)).toBe(true);
    expect(part?.children?.some((node) => node.id === chapter?.id)).toBe(true);
    expect(chapter?.children?.some((node) => node.id === opening?.id)).toBe(true);
    expect(chapter?.endBlock).toBeGreaterThanOrEqual(opening?.endBlock ?? 0);
    expect(opening?.role).toBe('scene');
    expect(opening?.excludeFromCompile).toBeUndefined();
    expect(opening?.synopsis).toContain('Nec dubitamus');
    expect(opening?.body).toContain('Ullamco laboris nisi ut aliquid');
    expect(opening?.words).toBe((opening?.body ?? '').split(/\s+/).filter((word) => word !== '').length);
    expect(opening?.keywords).toContain('POV: Alice');
    expect(opening?.fields).toEqual({ Status: 'First Draft', Label: 'Red' });
    expect(nodes.find((node) => node.title === "Scene that's excluded")?.excludeFromCompile).toBe(true);
    expect(nodes.find((node) => node.title === 'Research')?.place).toBe('research');
    expect(plan.losses.map((loss) => loss.message).some((message) => message.includes('compile formats'))).toBe(true);
    expect(source.termColors?.().labels?.Red).toBe('#fdb3bb');
    expect(source.scanExtra?.(settings).some((part) => part.label.includes('Synopsis') && part.text.includes('Nec dubitamus'))).toBe(true);
    expect(source.scanExtra?.(settings).some((part) => part.label.includes('Snapshot titles') && part.text.includes('Workshop draft — 2026-05-08 16:04:16 -0700'))).toBe(true);
    expect(source.importLabel?.(plan, settings)).toBe('Import 26 documents');
    expect(source.report?.(plan).flatMap((list) => list.lines).join('\n')).toContain('Scrivener placeholders are kept as text');
  });


  it('imports snapshots as Research documents by default, with off and newest-one choices', async () => {
    const source = scrivenerPreviewSource('ScrivenerTesting.scriv', fixtureReq());
    await source.load?.(() => {}, new AbortController().signal);
    const settings = initialSettings(source.chips(), source.options());
    const plan = source.plan(settings, NO_OVERRIDES);
    const nodes = flatten(plan.tree);
    const root = nodes.find((node) => node.title === 'Snapshots');
    const opening = root?.children?.find((node) => node.title === '01 - Opening');
    expect(root?.place).toBe('research');
    expect(opening?.children?.map((node) => node.title)).toEqual([
      'Workshop draft — 2026-05-08 16:04:16 -0700',
      'Before agent edits — 2026-05-08 16:06:01 -0700',
      'Third snapshot — 2026-05-08 16:06:22 -0700',
    ]);
    expect(opening?.children?.[0]?.body).toContain('Ullamco laboris nisi ut aliquid');
    expect(opening?.children?.[0]?.body).not.toContain('Changes after a snapshot');
    expect(opening?.children?.[2]?.body).toContain('More changes after a second snapshot');
    expect(source.options().find((option) => option.id === 'scrivener-snapshots')?.checked).toBe(true);
    expect(source.options().find((option) => option.id === 'scrivener-snapshots')?.detail).toBe('515 words.');
    expect(plan.losses.some((loss) => loss.message.includes('Before agent edits'))).toBe(true);
    expect(source.report?.(plan).flatMap((list) => list.lines).join('\n')).toContain('8 Scrivener snapshots');
    expect(source.importLabel?.(plan, settings)).toBe('Import 26 documents');

    const off = { ...settings, options: { ...settings.options, 'scrivener-snapshots': false } };
    const offPlan = source.plan(off, NO_OVERRIDES);
    expect(flatten(offPlan.tree).some((node) => node.title === 'Snapshots')).toBe(false);
    expect(offPlan.losses.some((loss) => loss.message.includes('Before agent edits'))).toBe(false);
    expect(source.report?.(offPlan).flatMap((list) => list.lines).join('\n')).toContain('8 snapshots stay out');

    const capped = { ...settings, chips: { ...settings.chips, 'scrivener-snapshot-cap': '1' } };
    const cappedPlan = source.plan(capped, NO_OVERRIDES);
    expect(cappedPlan.losses.some((loss) => loss.message.includes('Before agent edits'))).toBe(false);
    const cappedNodes = flatten(cappedPlan.tree);
    const cappedOpening = cappedNodes.find((node) => node.title === '01 - Opening' && node.children?.some((child) => child.title.includes('snapshot')));
    expect(cappedOpening?.children?.map((node) => node.title)).toEqual(['Third snapshot — 2026-05-08 16:06:22 -0700']);
  });


  it('keeps snapshots that belong to a folder item', async () => {
    const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
    const xml = '<ScrivenerProject Version="2.0"><Binder><BinderItem UUID="D" Type="DraftFolder"><Title>Draft</Title><Children><BinderItem UUID="F" Type="Folder"><Title>Folder scene</Title></BinderItem></Children></BinderItem></Binder></ScrivenerProject>';
    const index = '<Snapshots Version="1.0"><Snapshot><Title>Folder draft</Title><Date>2026-01-02 03:04:05 +0000</Date></Snapshot></Snapshots>';
    const rtf = '{\\rtf1\\ansi folder snapshot words\\par}';
    const files = [
      { path: 'Book.scriv/Book.scrivx', size: xml.length, bytes: encode(xml) },
      { path: 'Book.scriv/Snapshots/F.snapshots/index.xml', size: index.length, bytes: encode(index) },
      { path: 'Book.scriv/Snapshots/F.snapshots/2026-01-02-03-04-05+0000.rtf', size: rtf.length, bytes: encode(rtf) },
    ];
    const source = scrivenerPreviewSource('Book.scriv', { kind: 'open', reader: 'scrivener-folder', files });
    await source.load?.(() => {}, new AbortController().signal);
    const nodes = flatten(source.plan(initialSettings(source.chips(), source.options()), NO_OVERRIDES).tree);
    const snapshot = nodes.find((node) => node.title === 'Folder draft — 2026-01-02 03:04:05 +0000');
    expect(snapshot?.body).toBe('folder snapshot words');
  });

  it('bounds generated snapshot leaf titles to the import limit', async () => {
    const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
    const long = 'Long snapshot '.repeat(30).trim();
    const xml = '<ScrivenerProject Version="2.0"><Binder><BinderItem UUID="D" Type="DraftFolder"><Title>Draft</Title><Children><BinderItem UUID="F" Type="Folder"><Title>Folder scene</Title></BinderItem></Children></BinderItem></Binder></ScrivenerProject>';
    const index = `<Snapshots Version="1.0"><Snapshot><Title>${long}</Title><Date>2026-01-02 03:04:05 +0000</Date></Snapshot></Snapshots>`;
    const rtf = '{\\rtf1\\ansi snapshot words\\par}';
    const files = [
      { path: 'Book.scriv/Book.scrivx', size: xml.length, bytes: encode(xml) },
      { path: 'Book.scriv/Snapshots/F.snapshots/index.xml', size: index.length, bytes: encode(index) },
      { path: 'Book.scriv/Snapshots/F.snapshots/2026-01-02-03-04-05+0000.rtf', size: rtf.length, bytes: encode(rtf) },
    ];
    const source = scrivenerPreviewSource('Book.scriv', { kind: 'open', reader: 'scrivener-folder', files });
    await source.load?.(() => {}, new AbortController().signal);
    const leaf = flatten(source.plan(initialSettings(source.chips(), source.options()), NO_OVERRIDES).tree).find((node) => node.id.includes('scrivener-scrivener-snapshot-'));
    expect([...leaf?.title ?? '']).toHaveLength(200);
    expect(leaf?.title.endsWith(' — 2026-01-02 03:04:05 +0000')).toBe(true);
  });

  it('reports an included missing snapshot but not one capped out', async () => {
    const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
    const xml = '<ScrivenerProject Version="2.0"><Binder><BinderItem UUID="D" Type="DraftFolder"><Title>Draft</Title><Children><BinderItem UUID="F" Type="Folder"><Title>Folder scene</Title></BinderItem></Children></BinderItem></Binder></ScrivenerProject>';
    const index = '<Snapshots Version="1.0"><Snapshot><Title>Missing draft</Title><Date>2026-01-01 03:04:05 +0000</Date></Snapshot><Snapshot><Title>Kept draft</Title><Date>2026-01-02 03:04:05 +0000</Date></Snapshot></Snapshots>';
    const rtf = '{\\rtf1\\ansi kept snapshot words\\par}';
    const files = [
      { path: 'Book.scriv/Book.scrivx', size: xml.length, bytes: encode(xml) },
      { path: 'Book.scriv/Snapshots/F.snapshots/index.xml', size: index.length, bytes: encode(index) },
      { path: 'Book.scriv/Snapshots/F.snapshots/2026-01-02-03-04-05+0000.rtf', size: rtf.length, bytes: encode(rtf) },
    ];
    const source = scrivenerPreviewSource('Book.scriv', { kind: 'open', reader: 'scrivener-folder', files });
    await source.load?.(() => {}, new AbortController().signal);
    const settings = initialSettings(source.chips(), source.options());
    expect(source.plan(settings, NO_OVERRIDES).losses.some((loss) => loss.message.includes('Missing draft'))).toBe(true);
    const capped = { ...settings, chips: { ...settings.chips, 'scrivener-snapshot-cap': '1' } };
    const cappedPlan = source.plan(capped, NO_OVERRIDES);
    expect(cappedPlan.losses.some((loss) => loss.message.includes('Missing draft'))).toBe(false);
    expect(flatten(cappedPlan.tree).some((node) => node.title === 'Kept draft — 2026-01-02 03:04:05 +0000')).toBe(true);
  });

  it('removes image refs when the pictures choice is off', async () => {
    const png = '89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c49444154789c63f8cfc0000003010100c9fe92ef0000000049454e44ae426082';
    const xml = '<ScrivenerProject Version="2.0"><Binder><BinderItem UUID="A" Type="Text"><Title>Picture scene</Title><MetaData><IncludeInCompile>Yes</IncludeInCompile></MetaData></BinderItem></Binder></ScrivenerProject>';
    const rtf = `{\\rtf1\\ansi Before\\par {\\pict\\pngblip\\picw1\\pich1 ${png}}\\par After\\par}`;
    const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
    const files = [
      { path: 'Book.scriv/Book.scrivx', size: xml.length, bytes: encode(xml) },
      { path: 'Book.scriv/Files/Data/A/content.rtf', size: rtf.length, bytes: encode(rtf) },
    ];
    const source = scrivenerPreviewSource('Book.scriv', { kind: 'open', reader: 'scrivener-folder', files });
    await source.load?.(() => {}, new AbortController().signal);
    const settings = initialSettings(source.chips(), source.options());
    const scene = flatten(source.plan(settings, NO_OVERRIDES).tree).find((node) => node.title === 'Picture scene');
    expect(scene?.body).toContain('](import:');
    const without = { ...settings, options: { ...settings.options, pictures: false } };
    const stripped = flatten(source.plan(without, NO_OVERRIDES).tree).find((node) => node.title === 'Picture scene');
    expect(stripped?.body).not.toContain('](import:');
    expect(stripped?.body).toContain('Before');
    expect(stripped?.body).toContain('After');
  });

  it('offers every project in one input and rereads the chosen one', async () => {
    const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
    const project = (title: string): string => `<ScrivenerProject Version="2.0"><Binder><BinderItem UUID="${title}" Type="Text"><Title>${title}</Title><MetaData><IncludeInCompile>Yes</IncludeInCompile></MetaData></BinderItem></Binder></ScrivenerProject>`;
    const rtf = (text: string): string => `{\\rtf1\\ansi ${text}\\par}`;
    const files = ['One', 'Two'].flatMap((name) => {
      const xml = project(name);
      const body = rtf(`${name} text`);
      return [
        { path: `${name}.scriv/${name}.scrivx`, size: xml.length, bytes: encode(xml) },
        { path: `${name}.scriv/Files/Data/${name}/content.rtf`, size: body.length, bytes: encode(body) },
      ];
    });
    const source = scrivenerPreviewSource('two-projects.zip', { kind: 'open', reader: 'scrivener-folder', files });
    await source.load?.(() => {}, new AbortController().signal);
    const chip = source.chips().find((row) => row.id === 'scrivener-project');
    expect(chip?.options.map((option) => option.value)).toEqual(['One.scriv/One.scrivx', 'Two.scriv/Two.scrivx']);
    const settings = initialSettings(source.chips(), source.options());
    expect(flatten(source.plan(settings, NO_OVERRIDES).tree).some((node) => node.title === 'One')).toBe(true);
    const chosen = { ...settings, chips: { ...settings.chips, 'scrivener-project': 'Two.scriv/Two.scrivx' } };
    await source.prepare?.(chosen, new AbortController().signal);
    expect(source.prepared?.(chosen)).toBe(true);
    const titles = flatten(source.plan(chosen, NO_OVERRIDES).tree).map((node) => node.title);
    expect(titles).toContain('Two');
    expect(titles).not.toContain('One');
  });

  it('offers Trash metadata and keeps an empty child folder structural', async () => {
    const xml = `<ScrivenerProject Version="2.0"><LabelSettings><Labels><Label ID="1" Color="1 0 0">Red</Label></Labels></LabelSettings><StatusSettings><StatusItems><Status ID="2">Done</Status></StatusItems></StatusSettings><Binder><BinderItem UUID="D" Type="DraftFolder"><Title>Draft</Title><Children><BinderItem UUID="O" Type="Folder"><Title>Outer</Title><Children><BinderItem UUID="E" Type="Folder"><Title>Empty child</Title></BinderItem></Children></BinderItem></Children></BinderItem><BinderItem UUID="R" Type="TrashFolder"><Title>Trash</Title><Children><BinderItem UUID="X" Type="Text"><Title>Trashed scene</Title><MetaData><LabelID>1</LabelID><StatusID>2</StatusID></MetaData></BinderItem></Children></BinderItem></Binder></ScrivenerProject>`;
    const file = { path: 'Book.scriv/Book.scrivx', size: xml.length, bytes: new TextEncoder().encode(xml) };
    const source = scrivenerPreviewSource('Book.scriv', { kind: 'open', reader: 'scrivener-folder', files: [file] });
    await source.load?.(() => {}, new AbortController().signal);
    const plan = source.plan(initialSettings(source.chips(), source.options()), NO_OVERRIDES);
    expect(flatten(plan.tree).find((node) => node.title === 'Outer')?.role).toBe('part');
    expect(source.fields?.().find((field) => field.key === 'Status')?.samples).toContain('Done');
    expect(source.fields?.().find((field) => field.key === 'Label')?.samples).toContain('Red');
  });

  it('pre-maps Characters and Places folders as codex, and Research keeps the folder in the tree', async () => {
    const xml = `<ScrivenerProject Version="2.0"><Binder><BinderItem UUID="D" Type="DraftFolder"><Title>Draft</Title><Children><BinderItem UUID="S" Type="Text"><Title>Scene</Title></BinderItem></Children></BinderItem><BinderItem UUID="R" Type="ResearchFolder"><Title>Research</Title><Children><BinderItem UUID="C" Type="Folder"><Title>Characters</Title><Children><BinderItem UUID="A" Type="Text"><Title>Alice</Title></BinderItem></Children></BinderItem><BinderItem UUID="P" Type="Folder"><Title>Places</Title><Children><BinderItem UUID="L" Type="Text"><Title>Harbour</Title></BinderItem></Children></BinderItem><BinderItem UUID="I" Type="Folder"><Title>Items</Title><Children><BinderItem UUID="O" Type="Text"><Title>Compass</Title></BinderItem></Children></BinderItem></Children></BinderItem></Binder></ScrivenerProject>`;
    const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
    const longText = `Alice ${'lorem ipsum '.repeat(180)}end`;
    const longRtf = `{\\rtf1\\ansi ${longText}\\par}`;
    const aliceBytes = new Uint8Array(new TextEncoder().encode(longRtf));
    const harbourBytes = new Uint8Array(readFileSync('packages/import-scrivener/test/fixtures/ScrivenerTesting.scriv/Files/Data/BE948F87-BDA3-4551-8E08-AC248FE89301/content.rtf'));
    const files = [
      { path: 'Book.scriv/Book.scrivx', size: xml.length, bytes: encode(xml) },
      { path: 'Book.scriv/Files/Data/A/content.rtf', size: aliceBytes.length, bytes: aliceBytes },
      { path: 'Book.scriv/Files/Data/L/content.rtf', size: harbourBytes.length, bytes: harbourBytes },
    ];
    const source = scrivenerPreviewSource('Book.scriv', { kind: 'open', reader: 'scrivener-folder', files });
    await source.load?.(() => {}, new AbortController().signal);
    const settings = initialSettings(source.chips(), source.options());
    const chips = source.chips();
    const characters = chips.find((chip) => chip.label.includes('Characters'));
    const places = chips.find((chip) => chip.label.includes('Places'));
    expect(characters?.value).toBe('character');
    expect(places?.value).toBe('place');
    const plan = source.plan(settings, NO_OVERRIDES);
    expect(flatten(plan.tree).some((node) => node.title === 'Characters')).toBe(false);
    expect(flatten(plan.tree).some((node) => node.title === 'Places')).toBe(false);
    const rows = source.codexRows?.(settings) ?? [];
    expect(rows.find((row) => row.name === 'Alice')?.type).toBe('character');
    expect(rows.find((row) => row.name === 'Harbour')?.type).toBe('location');
    expect(rows.find((row) => row.name === 'Compass')?.type).toBe('object');
    expect(source.importLabel?.(plan, settings)).toBe('Import 4 documents');
    const alice = rows.find((row) => row.name === 'Alice');
    expect(alice?.page?.body).toContain('Alice lorem');
    expect([...(alice?.description ?? '')].length).toBe(2_000);
    expect(alice?.description).toMatch(/…$/);
    const commit = buildCommit({ plan, edits: NO_EDITS, destination: 'manuscript', mapping: {}, statuses: [], labels: [], statusAnswers: {}, labelAnswers: {}, codexRows: rows, codexAnswers: {}, codexHeld: [], pictures: [] }, PREVIEW_HELPERS);
    expect(commit.params.codex?.pages).toHaveLength(3);
    expect(commit.params.codex?.entries.map((entry) => [entry.name, entry.type])).toEqual([['Alice', 'character'], ['Harbour', 'location'], ['Compass', 'object']]);
    const crowded = { ...(rows[0] as NonNullable<(typeof rows)[number]>), keywords: [...Array.from({ length: 32 }, (_, index) => `k${index}`), 'collection:Rewrite', 'collection:To Do'] };
    const capped = buildCommit({ plan, edits: NO_EDITS, destination: 'manuscript', mapping: {}, statuses: [], labels: [], statusAnswers: {}, labelAnswers: {}, codexRows: [crowded], codexAnswers: {}, codexHeld: [], pictures: [] }, PREVIEW_HELPERS);
    expect(capped.params.codex?.entries[0]?.keywords).toHaveLength(32);
    expect(capped.notices.join('\n')).toContain('2 keywords left out.');
    const asResearch = { ...settings, chips: { ...settings.chips, [characters?.id ?? '']: 'research' } };
    expect(flatten(source.plan(asResearch, NO_OVERRIDES).tree).some((node) => node.title === 'Characters')).toBe(true);
    expect((source.codexRows?.(asResearch) ?? []).some((row) => row.name === 'Alice')).toBe(false);
  });

  it('maps custom metadata, collections, references and project targets into the proposal', async () => {
    const xml = `<ScrivenerProject Version="2.0"><Binder><BinderItem UUID="D" Type="DraftFolder"><Title>Draft</Title><Children><BinderItem UUID="A" ID="77" Type="Text"><Title>First</Title><MetaData><CustomMetaData><MetaDataItem><FieldID>pov</FieldID><Value>Alice</Value></MetaDataItem><MetaDataItem><FieldID>when</FieldID><Value>2026-05-07 10:00:00 +0000</Value></MetaDataItem><MetaDataItem><FieldID>mode</FieldID><Value>2</Value></MetaDataItem></CustomMetaData></MetaData><TextSettings><Target Type="Words">500</Target></TextSettings><References><Reference Destination="https://example.com/map">Map</Reference><Reference BinderID="77" Destination="[Internal Link]">First scene</Reference><Reference Destination="javascript:alert(1)">Bad link</Reference></References></BinderItem><BinderItem UUID="B" Type="Text"><Title>Second</Title><MetaData><CustomMetaData><MetaDataItem><FieldID>when</FieldID><Value>2026-05-09 10:00:00 +0000</Value></MetaDataItem></CustomMetaData></MetaData></BinderItem></Children></BinderItem><BinderItem UUID="R" Type="ResearchFolder"><Title>Research</Title><Children><BinderItem UUID="Q" Type="Text"><Title>Research note</Title><MetaData><CustomMetaData><MetaDataItem><FieldID>pov</FieldID><Value>Alice</Value></MetaDataItem><MetaDataItem><FieldID>when</FieldID><Value>2026-05-10 10:00:00 +0000</Value></MetaDataItem></CustomMetaData></MetaData></BinderItem></Children></BinderItem></Binder><Collections><Collection Type="Arbitrary" ID="C"><Title>To Do</Title><BinderIDs><BinderID>77</BinderID></BinderIDs></Collection><Collection Type="Arbitrary" ID="C2"><Title>Rewrite</Title><BinderUUIDs>B,A</BinderUUIDs></Collection><Collection Type="RecentSearch" ID="S"><Title>Search Results</Title></Collection></Collections><CustomMetaDataSettings><MetaDataField Type="Text" ID="pov"><Title>POV</Title></MetaDataField><MetaDataField Type="Date" ID="when"><Title>Scene date</Title></MetaDataField><MetaDataField Type="List" ID="mode"><Title>POV mode</Title><ListOptions><Option ID="1">First</Option><Option ID="2">Third limited</Option></ListOptions></MetaDataField></CustomMetaDataSettings><ProjectBookmarks><Bookmark BinderUUID="A"/></ProjectBookmarks><ProjectTargets><DraftTarget Type="Words" Deadline="2026-05-05 00:00:00 +0000" IgnoreDeadline="No">50000</DraftTarget><SessionTarget Type="Words">800</SessionTarget></ProjectTargets></ScrivenerProject>`;
    const file = { path: 'Book.scriv/Book.scrivx', size: xml.length, bytes: new TextEncoder().encode(xml) };
    const source = scrivenerPreviewSource('Book.scriv', { kind: 'open', reader: 'scrivener-folder', files: [file] });
    await source.load?.(() => {}, new AbortController().signal);
    const settings = initialSettings(source.chips(), source.options());
    const first = flatten(source.plan(settings, NO_OVERRIDES).tree).find((node) => node.title === 'First');
    expect(first?.sceneMeta?.pov).toBe('Alice');
    expect(first?.sceneMeta?.dayOffset).toBeUndefined();
    expect(first?.notes).toContain('Scene date: 2026-05-07');
    expect(first?.notes).toContain('POV mode: Third limited');
    expect(first?.notes).toContain('Scrivener bookmark');
    expect(first?.notes).toContain('Map <https://example.com/map>');
    expect(first?.notes).toContain('- First scene');
    expect(first?.notes).not.toContain('[Internal Link]');
    expect(first?.notes).toContain('- Bad link (javascript:alert(1))');
    expect(first?.notes).not.toContain('<javascript:alert(1)>');
    expect(first?.keywords).toContain('collection:To Do');
    expect(first?.keywords).toContain('collection:Rewrite');
    expect(source.scanExtra?.(settings).some((part) => part.label === 'Scrivener collections' && part.text.includes('Rewrite'))).toBe(true);
    expect(nodesKeywordSecond(source, settings)).toContain('collection:Rewrite');
    expect(source.options().find((option) => option.id === 'date-fields-as-story-days')?.label).toContain('2 date fields');
    const withDays = { ...settings, options: { ...settings.options, 'date-fields-as-story-days': true } };
    const nodes = flatten(source.plan(withDays, NO_OVERRIDES).tree);
    expect(nodes.find((node) => node.title === 'First')?.sceneMeta?.dayOffset).toBe(0);
    expect(nodes.find((node) => node.title === 'Second')?.sceneMeta?.dayOffset).toBe(2);
    expect(nodes.find((node) => node.title === 'First')?.notes).not.toContain('Scene date:');
    const researchNote = nodes.find((node) => node.title === 'Research note');
    expect(researchNote?.sceneMeta).toBeUndefined();
    expect(researchNote?.notes).toContain('POV: Alice');
    expect(researchNote?.notes).toContain('Scene date: 2026-05-10');
    const plan = source.plan(settings, NO_OVERRIDES);
    expect(plan.goals).toEqual([{ target: 50_000, deadline: '2026-05-05' }]);
    const commit = buildCommit({ plan, edits: NO_EDITS, destination: 'manuscript', mapping: {}, statuses: [], labels: [], statusAnswers: {}, labelAnswers: {}, codexRows: [], codexAnswers: {}, codexHeld: [], pictures: [] }, PREVIEW_HELPERS);
    expect(commit.params.goals).toEqual([{ target: 50_000, deadline: '2026-05-05' }]);
    const report = source.report?.(plan).flatMap((list) => list.lines).join('\n') ?? '';
    expect(report).toContain('saved search');
    expect(report).toContain('session target');
    expect(report).toContain('document word target');
  });

  it('keeps media stubs by default and Trash only after the explicit choice', async () => {
    const source = scrivenerPreviewSource('ScrivenerTesting.scriv', fixtureReq());
    await source.load?.(() => {}, new AbortController().signal);
    const settings = initialSettings(source.chips(), source.options());
    const initial = flatten(source.plan(settings, NO_OVERRIDES).tree);
    expect(initial.some((node) => node.title === 'Standard Manuscript' && node.place === 'research')).toBe(true);
    expect(initial.some((node) => node.title === 'Novel Format')).toBe(false);
    const withTrash = { ...settings, options: { ...settings.options, 'include-trash': true } };
    const chosen = flatten(source.plan(withTrash, NO_OVERRIDES).tree);
    expect(chosen.some((node) => node.title === 'Novel Format' && node.place === 'research')).toBe(true);
    const noStubs = { ...settings, options: { ...settings.options, 'media-stubs': false } };
    expect(flatten(source.plan(noStubs, NO_OVERRIDES).tree).some((node) => node.title === 'Standard Manuscript')).toBe(false);
  });
});
