/**
 * The screenplay preview source (issue #389): Fountain and FDX ride the shared worker/preview path. Both become screenplay
 * documents in one `binder.importTree`; FDX codex seeds start unticked, and scene colours arrive as label fields with their colours.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { COMMAND_REGISTRY } from '@caotang/bus';
import { createEmptyManifest, createProjectState } from '@caotang/store';

import { activateEnglish } from '../src/i18n/runtime.js';
import { pinFormatLocale } from '../src/i18n/locale.js';
import { PREVIEW_HELPERS } from '../src/import-preview/helpers.js';
import { NO_EDITS, buildCommit, defaultCodexAnswer, initialSettings, type CommitInput, type ImportPreviewSource, type PreviewPlan } from '../src/import-preview/model.js';
import { screenplayPreviewSource } from '../src/import-preview/screenplay-source.js';
import { createReaderSession } from '../src/import-preview/reader-session.js';
import type { ReaderOpen, ReaderRead } from '../src/import-preview/reader-protocol.js';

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

const FOUNTAIN = ['Title: The Landing', '', '# Act One', '', 'INT. HARBOUR - DAY', '', 'Mara watches the ferry.', '', 'EXT. ROCKS - NIGHT', '', 'The lamp turns.'].join('\n');
const FDX = [
  '<FinalDraft DocumentType="Script" Version="6">',
  '  <Content>',
  '    <Paragraph Type="Scene Heading">',
  '      <SceneProperties Color="#FFFF00000000" Length="3/8" Page="1" Title="Anna arrives" />',
  '      <Text>INT. STATION - NIGHT</Text>',
  '    </Paragraph>',
  '    <Paragraph Type="Character"><Text>ANNA</Text></Paragraph>',
  '    <Paragraph Type="Action"><Text>She steps off the train.</Text></Paragraph>',
  '  </Content>',
  '  <SmartType><Characters><Character>Anna</Character></Characters><Locations><Location>STATION</Location></Locations></SmartType>',
  '</FinalDraft>',
].join('\n');

async function loaded(text: string, fileName: string, format: 'fountain' | 'fdx'): Promise<ImportPreviewSource> {
  const source = screenplayPreviewSource(fileName, new TextEncoder().encode(text), format);
  await source.load?.(() => undefined, new AbortController().signal);
  return source;
}

function planOf(source: ImportPreviewSource): PreviewPlan {
  return source.plan(initialSettings(source.chips(), source.options()), NO_EDITS.overrides);
}

function commitOf(source: ImportPreviewSource, plan: PreviewPlan, input: Partial<CommitInput> = {}): ReturnType<typeof buildCommit> {
  return buildCommit({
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
    ...input,
  }, PREVIEW_HELPERS);
}

function project(): ReturnType<typeof createProjectState> {
  const now = new Date('2026-11-01T10:00:00Z');
  return createProjectState(createEmptyManifest('Fixture', now), { now });
}

describe('the screenplay preview source', () => {
  it('makes Fountain sections and scenes into screenplay documents in a valid import tree', async () => {
    const source = await loaded(FOUNTAIN, 'landing.fountain', 'fountain');
    const plan = planOf(source);
    expect(plan.counts).toMatchObject({ parts: 1, chapters: 0, scenes: 2 });
    expect(plan.markers.some((marker) => marker.kind === 'scene')).toBe(true);
    expect(plan.losses.map((loss) => loss.message).join('\n')).toContain('title page');
    const commit = commitOf(source, plan);
    const documents = commit.params.nodes.filter((node) => node.type === 'document');
    expect(documents).toHaveLength(2);
    expect(documents.every((node) => node.kind === 'screenplay')).toBe(true);
    expect(documents[0]?.body).toContain('INT. HARBOUR - DAY');
    expect(COMMAND_REGISTRY['binder.importTree'].descriptor.validate(commit.params, project() as never).ok).toBe(true);
  });

  it('offers FDX seeds unticked, keeps a ticked row in the same commit, and maps scene colour to a label', async () => {
    const source = await loaded(FDX, 'station.fdx', 'fdx');
    const plan = planOf(source);
    const rows = source.codexRows?.() ?? [];
    expect(rows.map((row) => [row.name, row.initialAction])).toEqual([['Anna', 'skip'], ['STATION', 'skip']]);
    expect(defaultCodexAnswer(rows[0]?.id ?? '', new Set(), rows[0]?.initialAction)).toEqual({ action: 'skip' });
    expect(source.fields?.()).toEqual([{ key: 'Label', count: 1, samples: ['Red'], suggested: 'label' }]);
    expect(source.termColors?.()).toEqual({ labels: { Red: '#ff0000' } });
    const commit = commitOf(source, plan, {
      mapping: { Label: 'label' },
      labelAnswers: { Red: { action: 'add' } },
      termColors: source.termColors?.(),
      codexRows: rows,
      codexAnswers: { [rows[0]?.id ?? '']: { action: 'import' }, [rows[1]?.id ?? '']: { action: 'skip' } },
    });
    const scene = commit.params.nodes.find((node) => node.type === 'document');
    expect(scene?.kind).toBe('screenplay');
    expect(scene?.label).toBe('Red');
    expect(commit.params.vocabulary?.labels).toEqual(['Red']);
    expect(commit.params.termColors?.labels?.Red).toBe('#ff0000');
    expect(commit.params.codex?.entries).toHaveLength(1);
    expect(commit.params.codex?.entries[0]?.name).toBe('Anna');
    expect(commit.params.codex?.entries[0]?.node).toBeTypeOf('number');
    expect(commit.params.codex?.entries[0]?.cite?.quote).toBe('ANNA');
    const valid = COMMAND_REGISTRY['binder.importTree'].descriptor.validate(commit.params, project() as never);
    expect(valid.ok).toBe(true);
  });

  it('keeps folder selection ranges over their scenes and shortens an overlong title with a named loss', async () => {
    const long = 'x'.repeat(201);
    const source = await loaded(`# ${long}

INT. HARBOUR - DAY

Mara watches.`, 'long.fountain', 'fountain');
    const plan = planOf(source);
    const folder = plan.tree[0];
    const scene = folder?.children?.[0];
    expect(folder?.endBlock).toBeGreaterThanOrEqual(scene?.endBlock ?? 0);
    expect(folder?.title).toHaveLength(200);
    expect(plan.losses.map((loss) => loss.message).join('\n')).toContain('is too long');
  });

  it('counts a top-level section as the part it is and uses a plain Import action without scenes', async () => {
    const source = await loaded('#\n', 'outline.fountain', 'fountain');
    const plan = planOf(source);
    expect(plan.counts).toMatchObject({ parts: 1, chapters: 0, scenes: 0 });
    expect(source.importLabel?.(plan)).toBe('Import');
  });

  it('gives an empty section a binder title and names a shortened synopsis loss', async () => {
    const synopsis = 's'.repeat(2001);
    const source = await loaded(`#\n\n= ${synopsis}\n\nINT. HARBOUR - DAY\n\nMara watches.`, 'bare.fountain', 'fountain');
    const plan = planOf(source);
    expect(plan.tree[0]?.title).toBe('Untitled');
    expect(plan.tree[0]?.synopsis).toHaveLength(2000);
    expect(plan.losses.map((loss) => loss.message).join('\n')).toContain('The synopsis of “Untitled” is too long');
    expect(commitOf(source, plan).params.nodes[0]?.title).toBe('Untitled');
  });

  it('refuses a tree over the shared node limit before commit', async () => {
    const text = Array.from({ length: 5001 }, (_, index) => `# Part ${index}\n\nINT. PLACE ${index} - DAY\n\nAction.`).join('\n\n');
    const source = await loaded(text, 'many.fountain', 'fountain');
    expect(planOf(source).refusal).toContain('over one import\'s limit');
  }, 20_000);

  it('refuses a file with no sections or scenes before commit', async () => {
    const source = await loaded('Title: Nothing\n', 'notes.fountain', 'fountain');
    const plan = planOf(source);
    expect(plan.refusal).toContain('no scene headings or sections');
  });
});
