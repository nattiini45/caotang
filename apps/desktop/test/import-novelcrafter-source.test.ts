/** The NovelCrafter import on the shared preview (#292): manuscript facts, codex rows, scan input and losses. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { activateEnglish } from '../src/i18n/runtime.js';
import { NO_OVERRIDES, initialSettings, type PreviewNode } from '../src/import-preview/model.js';
import { createReaderSession } from '../src/import-preview/reader-session.js';
import type { ReaderOpen, ReaderRead } from '../src/import-preview/reader-protocol.js';
import { novelcrafterFolderPreviewSource } from '../src/import-preview/novelcrafter-source.js';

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

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);
const files = {
  'novel.md': '---\nsynopsis: The crossing begins.\nstatus: Draft\npov: Elena\n---\n# Chapter One\n\nThe ferry came at noon.\n\n* * *\n\nThe letter arrived.\n',
  'characters/Elena/entry.md': '---\nname: Elena\naliases: [El]\ntags: [captain]\nrole: protagonist\n---\nElena is the ferry captain.\n',
  'characters/Elena/metadata.json': '{"relations":[{"name":"Mara","type":"first mate"}],"progressions":[{"arc":"trust"}]}',
  'characters/Elena/notes.md': 'She keeps the ledger.\n',
};
const openReq: ReaderOpen = {
  kind: 'open',
  reader: 'novelcrafter-folder',
  files: Object.entries(files).map(([path, text]) => ({ path, size: bytesOf(text).length, bytes: bytesOf(text) })),
};
const flatten = (nodes: readonly PreviewNode[]): PreviewNode[] => nodes.flatMap((node) => [node, ...flatten(node.children ?? [])]);

const open = async () => {
  const source = novelcrafterFolderPreviewSource('export', openReq.files);
  await source.load?.(() => {}, new AbortController().signal);
  return source;
};

describe('the NovelCrafter preview', () => {
  it('attaches manuscript front matter to the leaf scene and offers status mapping', async () => {
    const source = await open();
    const settings = initialSettings(source.chips(), source.options());
    const nodes = flatten(source.plan(settings, NO_OVERRIDES).tree);
    const scenes = nodes.filter((node) => node.children === undefined && (node.role === 'scene' || node.role === 'text'));
    expect(scenes.some((node) => node.body?.includes('The ferry came at noon.'))).toBe(true);
    const first = scenes.find((node) => node.body?.includes('The ferry came at noon.'));
    expect(first).toMatchObject({ synopsis: 'The crossing begins.', sceneMeta: { pov: 'Elena' }, fields: { status: 'Draft' } });
    expect(source.fields?.()).toEqual([{ key: 'status', count: 1, samples: ['Draft'], suggested: 'status' }]);
  });

  it('offers codex rows with relations, notes and fields kept in their research page', async () => {
    const source = await open();
    const rows = source.codexRows?.(initialSettings(source.chips(), source.options())) ?? [];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: 'Elena', type: 'character', aliases: ['El'], keywords: ['captain'] });
    expect(rows[0]?.page?.body).toContain('## Connections');
    expect(rows[0]?.page?.body).toContain('- Mara (first mate)');
    expect(rows[0]?.page?.body).toContain('## Notes');
    expect(rows[0]?.page?.body).toContain('She keeps the ledger.');
    expect(rows[0]?.page?.body).toContain('## Fields');
    expect(rows[0]?.page?.body).toContain('- role: protagonist');
  });

  it('shows a codex-only export without a placeholder manuscript chapter', async () => {
    const codexOnly = ['characters/Elena/entry.md', 'characters/Elena/metadata.json', 'characters/Elena/notes.md'].flatMap((path) => {
      const text = files[path as keyof typeof files];
      return [{ path, size: bytesOf(text).length, bytes: bytesOf(text) }];
    });
    const source = novelcrafterFolderPreviewSource('codex-only', codexOnly);
    await source.load?.(() => {}, new AbortController().signal);
    const settings = initialSettings(source.chips(), source.options());
    const plan = source.plan(settings, NO_OVERRIDES);
    expect(plan.tree).toEqual([]);
    expect(plan.counts.chapters).toBe(0);
    expect(source.importLabel?.(plan, settings)).toBe('Import');
  });

  it('reports what is kept and lost, and scans imported titles', async () => {
    const source = await open();
    const settings = initialSettings(source.chips(), source.options());
    const report = source.report?.(source.plan(settings, NO_OVERRIDES)).flatMap((list) => list.lines) ?? [];
    expect(report.some((line) => line.includes('1 relation listed as a Connection'))).toBe(true);
    expect(report.some((line) => line.includes('1 progression stays in NovelCrafter'))).toBe(true);
    expect(report.some((line) => line.includes('Chats, snippets and prompts'))).toBe(true);
    expect(source.scanExtra?.(settings)[0]?.text).toContain('Elena');
    expect(source.scanExtra?.(settings)[0]?.text).toContain('novel.md');
  });
});
