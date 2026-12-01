/** The Obsidian import on the shared preview (#281): scene facts, Longform drafts and unlisted scenes. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { activateEnglish } from '../src/i18n/runtime.js';
import { NO_OVERRIDES, initialSettings, type PreviewNode } from '../src/import-preview/model.js';
import { createReaderSession } from '../src/import-preview/reader-session.js';
import type { ReaderOpen, ReaderRead } from '../src/import-preview/reader-protocol.js';
import { OBSIDIAN_CHIPS, OBSIDIAN_OPTIONS, obsidianPreviewSource } from '../src/import-preview/obsidian-source.js';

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
const open = async (files: Record<string, string>) => {
  const source = obsidianPreviewSource('vault', Object.entries(files).map(([path, text]) => ({ path, size: bytesOf(text).length, bytes: bytesOf(text) })));
  await source.load?.(() => {}, new AbortController().signal);
  return source;
};
const flatten = (nodes: readonly PreviewNode[]): PreviewNode[] => nodes.flatMap((node) => [node, ...flatten(node.children ?? [])]);

const index = (draft: number, scene: string, title = 'My Novel'): string => `---
longform:
  format: scenes
  title: ${title}
  draftNumber: ${draft}
  scenes:
    - Part One:
        - ${scene}
---
`;

describe('the Obsidian preview', () => {
  it('puts a note\'s facts on its leaf scene once, in commit form', async () => {
    const source = await open({
      'Index.md': index(1, 'Scene A'),
      'Scenes/Scene A.md': '---\nsynopsis: Mara comes home.\npov: Mara\nday: 2\nstatus: Draft\n---\n%% remember the tide %%\nMara arrives.\n',
    });
    const nodes = flatten(source.plan(initialSettings(source.chips(), source.options()), NO_OVERRIDES).tree);
    const chapter = nodes.find((node) => node.role === 'chapter' && node.title === 'Scene A');
    const scene = nodes.find((node) => node.role === 'scene');
    expect(chapter?.synopsis).toBeUndefined();
    expect(chapter?.sceneMeta).toBeUndefined();
    expect(scene).toMatchObject({ synopsis: 'Mara comes home.', notes: 'remember the tide' });
    expect(scene?.sceneMeta).toEqual({ pov: 'Mara', dayOffset: 2 });
    expect(scene?.fields).toEqual({ status: 'Draft' });
  });

  it('re-reads a named draft and brings unlisted scenes in only by choice', async () => {
    const source = await open({
      'Old Index.md': index(1, 'Old Scene', 'Old Draft'),
      'Index.md': index(2, 'New Scene'),
      'Scenes/Old Scene.md': 'Old text.',
      'Scenes/New Scene.md': 'New text.',
      'Scenes/Stray.md': 'Stray text.',
    });
    const initial = initialSettings(source.chips(), source.options());
    expect(source.chips().find((chip) => chip.id === OBSIDIAN_CHIPS.draft)?.value).toBe('2');
    expect(flatten(source.plan(initial, NO_OVERRIDES).tree).some((node) => node.title === 'New Scene')).toBe(true);
    expect(flatten(source.plan(initial, NO_OVERRIDES).tree).some((node) => node.title === 'Stray')).toBe(false);
    expect(source.options().some((option) => option.id === OBSIDIAN_OPTIONS.unlisted)).toBe(true);

    const older = { ...initial, chips: { ...initial.chips, [OBSIDIAN_CHIPS.draft]: '1' } };
    await source.prepare?.(older, new AbortController().signal);
    expect(flatten(source.plan(older, NO_OVERRIDES).tree).some((node) => node.title === 'Old Scene')).toBe(true);

    const unlisted = { ...older, options: { ...older.options, [OBSIDIAN_OPTIONS.unlisted]: true } };
    await source.prepare?.(unlisted, new AbortController().signal);
    const titles = flatten(source.plan(unlisted, NO_OVERRIDES).tree).map((node) => node.title);
    expect(titles).toContain('Unlisted scenes');
    expect(titles).toContain('Stray');
  });
  it('reports an index-listed scene the vault does not hold', async () => {
    const source = await open({
      'Index.md': '---\nlongform:\n  format: scenes\n  draftNumber: 1\n  scenes:\n    - Missing Scene\n    - Scene A\n---\n',
      'Scenes/Scene A.md': 'Alpha text.',
    });
    const lines = source.report?.(source.plan(initialSettings(source.chips(), source.options()), NO_OVERRIDES)).flatMap((list) => list.lines) ?? [];
    expect(lines.some((line) => line.includes('Missing Scene') && line.includes('not found'))).toBe(true);
  });
});
