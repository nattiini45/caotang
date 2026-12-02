/** The Scapple import on the shared preview (#295): its three modes, spatial groups, pictures, codex rows and relations. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { pinFormatLocale } from '../src/i18n/locale.js';
import { activateEnglish } from '../src/i18n/runtime.js';
import { codexImportCommands, IMPORT_TREE_TEXT_MAX } from '@caotang/bus';
import { PREVIEW_HELPERS } from '../src/import-preview/helpers.js';
import { NO_EDITS, NO_OVERRIDES, buildCommit, importedSentence, initialSettings, type PreviewNode, type PreviewSettings } from '../src/import-preview/model.js';
import { createReaderSession } from '../src/import-preview/reader-session.js';
import type { ReaderOpen, ReaderRead } from '../src/import-preview/reader-protocol.js';
import { scapplePreviewSource } from '../src/import-preview/scapple-source.js';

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

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const xml = `<?xml version="1.0" encoding="UTF-8"?>
<ScappleDocument Version="1.2" ID="board">
  <Notes>
    <Note ID="2" FontSize="12" Position="20,120" Width="100"><Appearance><TextColor>0.985948 0.0 0.026947</TextColor><Fill>0.743297 0.900298 0.994537</Fill><Border>0.668971 0.810269 0.895079</Border></Appearance><String>Harbour</String></Note>
    <Note ID="1" FontSize="12" Position="20,20" Width="100"><Appearance><TextColor>0.985948 0.0 0.026947</TextColor></Appearance><String>Mara Vale
A smuggler.</String><ConnectedNoteIDs>2,99</ConnectedNoteIDs><PointsToNoteIDs>2,99</PointsToNoteIDs></Note>
    <Note ID="3" Position="300,20" Width="100"><Appearance><Alignment>Left</Alignment></Appearance><ImageData Type="PNG" Name="portrait.png">${PNG}</ImageData></Note>
  </Notes>
  <BackgroundShapes><Shape ID="7" Position="0,0" Width="180" Height="180"><Appearance><Fill>1 1 1</Fill></Appearance></Shape></BackgroundShapes>
  <NoteStyles>
    <Style Name="Red Text" ID="red" AffectTextColor="Yes" AffectNoteBody="No" AffectFontStyle="No"><TextColor>0.985948 0.0 0.026947</TextColor></Style>
    <Style Name="Bubble (Blue)" ID="blue" AffectTextColor="No" AffectNoteBody="Yes" AffectFontStyle="No"><FillColor>0.743297 0.900298 0.994537</FillColor><BorderColor>0.668971 0.810269 0.895079</BorderColor></Style>
  </NoteStyles>
</ScappleDocument>`;
const bytes = new TextEncoder().encode(xml);
const flatten = (nodes: readonly PreviewNode[]): PreviewNode[] => nodes.flatMap((node) => [node, ...flatten(node.children ?? [])]);

async function open(input = bytes) {
  const source = scapplePreviewSource('board.scap', input);
  await source.load?.(() => {}, new AbortController().signal);
  return source;
}
const chips = (base: PreviewSettings, values: Record<string, string>): PreviewSettings => ({ chips: { ...base.chips, ...values }, options: base.options });

describe('the Scapple preview', () => {
  it('keeps the board as one Research document in reading order, with connections as an indented list', async () => {
    const source = await open();
    const settings = initialSettings(source.chips(), source.options());
    const plan = source.plan(settings, NO_OVERRIDES);
    const doc = plan.tree[0];
    expect(doc).toMatchObject({ title: 'Scapple: board', role: 'back', place: 'research' });
    expect(doc?.body?.indexOf('Mara Vale')).toBeLessThan(doc?.body?.indexOf('Harbour') ?? 0);
    expect(doc?.body).toContain('## Connections\n\n- Mara Vale\n  - → Harbour');
    expect(plan.losses.map((loss) => loss.message).join('\n')).toContain('missing note');
    expect(plan.counts.images).toBe(1);
  });

  it('makes grouped Research cards in card mode, and the commit keeps the group as their parent', async () => {
    const source = await open();
    const settings = chips(initialSettings(source.chips(), source.options()), { 'scapple-mode': 'cards' });
    const plan = source.plan(settings, NO_OVERRIDES);
    const group = plan.tree.find((node) => node.title === 'Scapple group 7');
    expect(group?.children?.map((node) => node.title)).toEqual(['Mara Vale', 'Harbour']);
    expect(flatten(plan.tree).find((node) => node.title === 'portrait.png')).toMatchObject({ place: 'research', synopsis: '' });
    const rows = source.codexRows?.(settings) ?? [];
    const commit = buildCommit({ plan, edits: NO_EDITS, destination: 'manuscript', mapping: {}, statuses: [], labels: [], statusAnswers: {}, labelAnswers: {}, codexRows: rows, codexAnswers: {}, codexHeld: [], pictures: source.pictures?.() ?? [] }, PREVIEW_HELPERS);
    const folderIndex = commit.params.nodes.findIndex((node) => node.title === 'Scapple group 7');
    expect(folderIndex).toBeGreaterThanOrEqual(0);
    expect(commit.params.nodes[folderIndex]).toMatchObject({ type: 'folder', place: 'research' });
    expect(commit.params.nodes.filter((node) => node.parent === folderIndex).map((node) => node.title)).toEqual(['Mara Vale', 'Harbour']);
  });

  it('classifies the writer-chosen style into codex entries and turns arrows into typed relations', async () => {
    const source = await open();
    const settings = chips(initialSettings(source.chips(), source.options()), { 'scapple-mode': 'codex', 'scapple-style': 'Red Text', 'scapple-type': 'character' });
    const rows = source.codexRows?.(settings) ?? [];
    expect(rows.map((row) => row.name)).toEqual(['Mara Vale', 'Harbour']);
    expect(rows[0]).toMatchObject({ type: 'character', relations: [{ target: 'Harbour' }] });
    const plan = source.plan(settings, NO_OVERRIDES);
    expect(flatten(plan.tree).map((node) => node.title)).toContain('portrait.png');
    expect(flatten(plan.tree).map((node) => node.title)).not.toContain('Mara Vale');
    const commit = buildCommit({ plan, edits: NO_EDITS, destination: 'manuscript', mapping: {}, statuses: [], labels: [], statusAnswers: {}, labelAnswers: {}, codexRows: rows, codexAnswers: {}, codexHeld: [], pictures: source.pictures?.() ?? [] }, PREVIEW_HELPERS);
    expect(commit.params.codex?.entries[0]).toMatchObject({ name: 'Mara Vale', relations: [{ target: 'Harbour' }] });
    expect(commit.params.codex?.pages?.map((page) => page.title)).toEqual(['Mara Vale', 'Harbour']);
    expect(commit.pictures).toHaveLength(1);
    expect(importedSentence('board.scap', commit)).toBe('Imported 3 documents in 0 folders from board.scap.');
    expect(source.scanExtra?.(settings)[0]?.text).toContain('Mara Vale');
  });

  it('escapes Markdown block syntax at the start of every note line', async () => {
    const source = await open(new TextEncoder().encode(xml.replace('A smuggler.', 'A smuggler.\n# Literal')));
    const plan = source.plan(initialSettings(source.chips(), source.options()), NO_OVERRIDES);
    expect(plan.tree[0]?.body).toContain('\\# Literal');
  });



  it('fits a board of long notes inside the shared aggregate body budget and reports the omission', async () => {
    const long = 'x'.repeat(50_000);
    const notes = Array.from({ length: 401 }, (_, index) => `<Note ID="${index + 1}" Position="0,${index}" Width="100"><String>${long}</String></Note>`).join('');
    const source = await open(new TextEncoder().encode(`<?xml version="1.0"?><ScappleDocument Version="1.2"><Notes>${notes}</Notes></ScappleDocument>`));
    const settings = initialSettings(source.chips(), source.options());
    const plan = source.plan(settings, NO_OVERRIDES);
    expect((plan.tree[0]?.body ?? '').length).toBeLessThanOrEqual(IMPORT_TREE_TEXT_MAX);
    expect(plan.losses.map((loss) => loss.message).join('\n')).toContain('20,000,000');
  });


  it('keeps generated note Markdown within one serialized newline of its preview length', async () => {
    const tricky = '\\backslash `code` *star* _low_ [bracket] &lt;angle&gt; ~tilde~ &amp;amp;\n# heading\n> quote\n- list\n1. ordered\n---';
    const input = `<?xml version="1.0"?><ScappleDocument Version="1.2"><Notes><Note ID="1" Position="0,0" Width="100"><String>${tricky}</String></Note></Notes></ScappleDocument>`;
    const source = await open(new TextEncoder().encode(input));
    const body = source.plan(initialSettings(source.chips(), source.options()), NO_OVERRIDES).tree[0]?.body ?? '';
    expect(PREVIEW_HELPERS.canonicalizeBody(body).length).toBeLessThanOrEqual(body.length + 1);
  });

  it('reserves canonical serialization room for long codex pages inside their aggregate budget', async () => {
    const long = 'x'.repeat(50_000);
    const red = '<Appearance><TextColor>0.985948 0.0 0.026947</TextColor></Appearance>';
    const notes = Array.from({ length: 401 }, (_, index) => `<Note ID="${index + 1}" Position="0,${index}" Width="100">${red}<String>${long}</String></Note>`).join('');
    const source = await open(new TextEncoder().encode(`<?xml version="1.0"?><ScappleDocument Version="1.2"><Notes>${notes}</Notes><NoteStyles><Style Name="Red Text" ID="red" AffectTextColor="Yes" AffectNoteBody="No" AffectFontStyle="No"><TextColor>0.985948 0.0 0.026947</TextColor></Style></NoteStyles></ScappleDocument>`));
    const settings = chips(initialSettings(source.chips(), source.options()), { 'scapple-mode': 'codex', 'scapple-style': 'Red Text' });
    const bodies = (source.codexRows?.(settings) ?? []).map((row) => row.page?.body ?? '').filter((body) => body !== '');
    expect(PREVIEW_HELPERS.canonicalizeBody(bodies[0] ?? '').length).toBe((bodies[0] ?? '').length + 1);
    expect(bodies.reduce((sum, body) => sum + body.length + 1, 0)).toBeLessThanOrEqual(codexImportCommands.CODEX_IMPORT_PAGES_TEXT_MAX);
  });

  it('omits a whole image expression when the aggregate text budget cannot hold it', async () => {
    const long = 'x'.repeat(50_000);
    const before = Array.from({ length: 399 }, (_, index) => `<Note ID="${index + 1}" Position="0,${index}" Width="100"><String>${long}</String></Note>`).join('');
    const nearlyFull = 'y'.repeat(49_190);
    const input = `<?xml version="1.0"?><ScappleDocument Version="1.2"><Notes>${before}<Note ID="400" Position="0,400" Width="100"><String>${nearlyFull}</String><ImageData Type="PNG" Name="portrait.png">${PNG}</ImageData></Note></Notes></ScappleDocument>`;
    const source = await open(new TextEncoder().encode(input));
    const plan = source.plan(initialSettings(source.chips(), source.options()), NO_OVERRIDES);
    expect(plan.tree[0]?.body ?? '').not.toContain('![portrait');
  });
  it('fits long codex pages inside their aggregate budget and reports the omission', async () => {
    const long = 'x'.repeat(50_000);
    const red = '<Appearance><TextColor>0.985948 0.0 0.026947</TextColor></Appearance>';
    const notes = Array.from({ length: 401 }, (_, index) => `<Note ID="${index + 1}" Position="0,${index}" Width="100">${red}<String>${long}</String></Note>`).join('');
    const source = await open(new TextEncoder().encode(`<?xml version="1.0"?><ScappleDocument Version="1.2"><Notes>${notes}</Notes><NoteStyles><Style Name="Red Text" ID="red" AffectTextColor="Yes" AffectNoteBody="No" AffectFontStyle="No"><TextColor>0.985948 0.0 0.026947</TextColor></Style></NoteStyles></ScappleDocument>`));
    const settings = chips(initialSettings(source.chips(), source.options()), { 'scapple-mode': 'codex', 'scapple-style': 'Red Text' });
    const rows = source.codexRows?.(settings) ?? [];
    expect(rows.reduce((sum, row) => sum + (row.page?.body.length ?? 0), 0)).toBeLessThanOrEqual(codexImportCommands.CODEX_IMPORT_PAGES_TEXT_MAX);
    const plan = source.plan(settings, NO_OVERRIDES);
    expect(plan.losses.map((loss) => loss.message).join('\n')).toContain('20,000,000');
  });

  it('keeps only the shared batch of embedded images and reports the rest before Import', async () => {
    const notes = Array.from({ length: 501 }, (_, index) => `<Note ID="${index + 1}" Position="0,${index}" Width="100"><ImageData Type="PNG" Name="p${index}.png">${PNG}</ImageData></Note>`).join('');
    const source = await open(new TextEncoder().encode(`<?xml version="1.0"?><ScappleDocument Version="1.2"><Notes>${notes}</Notes></ScappleDocument>`));
    const settings = initialSettings(source.chips(), source.options());
    const plan = source.plan(settings, NO_OVERRIDES);
    expect(source.pictures?.()).toHaveLength(500);
    expect(plan.counts.images).toBe(500);
    expect(plan.losses.find((loss) => loss.message.includes('embedded images'))?.count).toBe(1);
  });

  it('resolves a duplicate-title arrow by the target note, not by its colliding title', async () => {
    const red = '<Appearance><TextColor>0.985948 0.0 0.026947</TextColor></Appearance>';
    const input = `<?xml version="1.0"?><ScappleDocument Version="1.2"><Notes><Note ID="1" Position="0,0" Width="100">${red}<String>Twin</String><PointsToNoteIDs>2</PointsToNoteIDs></Note><Note ID="2" Position="0,30" Width="100">${red}<String>Twin</String></Note></Notes><NoteStyles><Style Name="Red Text" ID="red" AffectTextColor="Yes"><TextColor>0.985948 0.0 0.026947</TextColor></Style></NoteStyles></ScappleDocument>`;
    const source = await open(new TextEncoder().encode(input));
    const settings = chips(initialSettings(source.chips(), source.options()), { 'scapple-mode': 'codex', 'scapple-style': 'Red Text' });
    const rows = source.codexRows?.(settings) ?? [];
    expect(rows.map((row) => row.name)).toEqual(['Twin', 'Twin']);
    const plan = source.plan(settings, NO_OVERRIDES);
    const commit = buildCommit({ plan, edits: NO_EDITS, destination: 'manuscript', mapping: {}, statuses: [], labels: [], statusAnswers: {}, labelAnswers: {}, codexRows: rows, codexAnswers: { [rows[1]?.id ?? '']: { action: 'skip' } }, codexHeld: [], pictures: [] }, PREVIEW_HELPERS);
    expect(commit.params.codex?.entries).toHaveLength(1);
    expect(commit.params.codex?.entries[0]?.relations).toBeUndefined();
    expect(commit.notices.join('\n')).toContain('relation');
  });

  it('gives images on duplicate-id notes distinct refs', async () => {
    const duplicates = `<?xml version="1.0" encoding="UTF-8"?><ScappleDocument Version="1.2"><Notes><Note ID="1" Position="0,0" Width="100"><ImageData Type="PNG" Name="one.png">${PNG}</ImageData></Note><Note ID="1" Position="0,100" Width="100"><ImageData Type="PNG" Name="two.png">${PNG}</ImageData></Note></Notes></ScappleDocument>`;
    const source = await open(new TextEncoder().encode(duplicates));
    expect(source.pictures?.().map((picture) => picture.ref)).toEqual(['import:scapple-0', 'import:scapple-1']);
  });
});
