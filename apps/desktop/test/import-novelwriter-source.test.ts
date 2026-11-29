/** The novelWriter import on the shared preview (#294): structure, codex rows, scene declarations and the Archive/Trash choice. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

import { activateEnglish } from '../src/i18n/runtime.js';
import { NO_OVERRIDES, initialSettings, type PreviewNode } from '../src/import-preview/model.js';
import { createReaderSession } from '../src/import-preview/reader-session.js';
import type { ReaderOpen, ReaderRead } from '../src/import-preview/reader-protocol.js';
import { novelWriterLossText, novelWriterPreviewSource } from '../src/import-preview/novelwriter-source.js';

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

const files: Record<string, string> = {
  'nwProject.nwx': `<?xml version="1.0" encoding="utf-8"?>
<novelWriterXML fileVersion="1.5"><project id="p"><name>Sample</name><author>A Writer</author></project><settings><status><entry key="s000001">Draft</entry></status><importance><entry key="i000001">Major</entry></importance></settings><content>
<item handle="0000000000001" parent="None" root="0000000000001" order="0" type="ROOT" class="NOVEL"><name>Novel</name></item>
<item handle="0000000000002" parent="0000000000001" root="0000000000001" order="1" type="FILE" class="NOVEL" layout="DOCUMENT"><name status="s000001" import="i000001">Chapter file</name></item>
<item handle="0000000000003" parent="None" root="0000000000003" order="2" type="ROOT" class="CHARACTER"><name>Characters</name></item>
<item handle="0000000000004" parent="0000000000003" root="0000000000003" order="3" type="FILE" class="CHARACTER" layout="NOTE"><name>Mara note</name></item>
<item handle="0000000000005" parent="None" root="0000000000005" order="4" type="ROOT" class="WORLD"><name>World</name></item>
<item handle="0000000000006" parent="0000000000005" root="0000000000005" order="5" type="FILE" class="WORLD" layout="NOTE"><name>Harbour note</name></item>
<item handle="0000000000009" parent="None" root="0000000000009" order="6" type="ROOT" class="TRASH"><name>Trash</name></item>
<item handle="000000000000a" parent="0000000000009" root="0000000000009" order="7" type="FILE" class="TRASH" layout="NOTE"><name>Old note</name></item>
</content></novelWriterXML>`,
  'content/0000000000002.nwd': '## Chapter One\n\n### Arrival\n\n@pov: Mara\n@location: Harbour\n\n%Synopsis: Mara comes home.\n\n% Remember the tide.\n\nMara arrives. [b]Bold[/b].',
  'content/0000000000004.nwd': '# Character: Mara Vale\n\n@tag: Mara | Mara Vale\n\n%Short: A smuggler.\n\nMara notes.',
  'content/0000000000006.nwd': '# Location: Harbour\n\n@tag: Harbour\n\nFog.',
  'content/000000000000a.nwd': '# Old\n\n@tag: Old\n\nOld text.',
};
const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);
const reqOf = (input: Record<string, string>): ReaderOpen => ({ kind: 'open', reader: 'novelwriter-folder', files: Object.entries(input).map(([path, text]) => ({ path, size: bytesOf(text).length, bytes: bytesOf(text) })) });
const folderReq = reqOf(files);

const open = async (req: ReaderOpen = folderReq) => {
  const source = novelWriterPreviewSource('sample', req);
  await source.load?.(() => {}, new AbortController().signal);
  return source;
};
const flatten = (nodes: readonly PreviewNode[]): PreviewNode[] => nodes.flatMap((node) => [node, ...flatten(node.children ?? [])]);

describe('novelWriter loss wording', () => {
  it('localises shortcode counts without repeating the count in singular text', () => {
    expect(novelWriterLossText({ code: 'shortcode', subject: 'shortcode', value: 'u', count: 1 })).toBe('u shortcode kept its words but not its formatting');
    expect(novelWriterLossText({ code: 'shortcode', subject: 'shortcode', value: 'u', count: 2 })).toBe('u shortcodes kept their words but not their formatting');
  });
});

describe('the novelWriter preview', () => {
  it('shows headings as chapters and scenes with synopsis, notes, fields and scene declarations', async () => {
    const source = await open();
    const settings = initialSettings(source.chips(), source.options());
    const nodes = flatten(source.plan(settings, NO_OVERRIDES).tree);
    const scene = nodes.find((node) => node.title === 'Arrival');
    expect(nodes.find((node) => node.title === 'Chapter One')?.role).toBe('chapter');
    expect(scene).toMatchObject({ role: 'scene', synopsis: 'Mara comes home.' });
    expect(scene?.body).toContain('**Bold**');
    expect(scene?.notes).toContain('Remember the tide');
    expect(scene?.sceneMeta).toEqual({ pov: 'Mara Vale', expectedPresent: ['Mara Vale'], locations: ['Harbour'] });
    expect(scene?.fields).toEqual({ Status: 'Draft', Importance: 'Major' });
    expect(source.fields()).toEqual([
      { key: 'Status', count: 1, samples: ['Draft'], suggested: 'status' },
      { key: 'Importance', count: 1, samples: ['Major'], suggested: 'label' },
    ]);
    expect(source.metadata?.()).toEqual({ title: 'Sample', author: 'A Writer' });
    expect(source.codexRows?.().find((row) => row.name === 'Mara Vale')).toMatchObject({ type: 'character', aliases: ['Mara'], description: 'A smuggler.', preferPage: true });
  });

  it('keeps Archive and Trash out by default and imports them only after the explicit choice', async () => {
    const source = await open();
    const initial = initialSettings(source.chips(), source.options());
    const initialPlan = source.plan(initial, NO_OVERRIDES);
    expect(flatten(initialPlan.tree).some((node) => node.title === 'Old note')).toBe(false);
    expect(source.report?.(initialPlan).flatMap((list) => list.lines).some((line) => line.includes('stays out'))).toBe(true);
    expect(source.scanExtra?.(initial)[0]?.text).not.toContain('Old note');
    const settings = { ...initial, options: { ...initial.options, 'include-archive-trash': true } };
    const chosenPlan = source.plan(settings, NO_OVERRIDES);
    const doc = flatten(chosenPlan.tree).find((node) => node.title === 'Old note');
    expect(doc?.place).toBe('research');
    expect(source.report?.(chosenPlan).flatMap((list) => list.lines).some((line) => line.includes('stays out'))).toBe(false);
    expect(source.scanExtra?.(settings)[0]?.text).toContain('Old note');
  });

  it('keeps an empty scene out of the following scene\'s block range', async () => {
    const source = await open(reqOf({ ...files, 'content/0000000000002.nwd': '## Chapter One\n\n### Empty\n\n### Full\n\nText.' }));
    const nodes = flatten(source.plan(initialSettings(source.chips(), source.options()), NO_OVERRIDES).tree);
    const empty = nodes.find((node) => node.title === 'Empty');
    const full = nodes.find((node) => node.title === 'Full');
    expect(empty?.endBlock).toBeLessThan(empty?.startBlock ?? 0);
    expect(full?.startBlock).toBeGreaterThan(empty?.endBlock ?? 0);
  });

  it('reads the same project from a zip', async () => {
    const zip = new Uint8Array(Buffer.from(readFileSync('apps/desktop/test/fixtures/novelwriter-sample.zip.base64', 'utf8'), 'base64'));
    const source = await open({ kind: 'open', reader: 'novelwriter', bytes: zip });
    const settings = initialSettings(source.chips(), source.options());
    expect(flatten(source.plan(settings, NO_OVERRIDES).tree).some((node) => node.title === 'Arrival')).toBe(true);
  });
});
