/** The Scrivener import on the shared preview (#275): nested binder structure, metadata, compile exclusions, media stubs and Trash. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { activateEnglish } from '../src/i18n/runtime.js';
import { NO_OVERRIDES, initialSettings, type PreviewNode } from '../src/import-preview/model.js';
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
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      const rel = prefix === '' ? name : `${prefix}/${name}`;
      if (statSync(path).isDirectory()) walk(path, rel);
      else files.push({ path: rel, size: statSync(path).size, bytes: new Uint8Array(readFileSync(path)) });
    }
  };
  walk(root, 'ScrivenerTesting.scriv');
  return { kind: 'open', reader: 'scrivener-folder', files };
}

const flatten = (nodes: readonly PreviewNode[]): PreviewNode[] => nodes.flatMap((node) => [node, ...flatten(node.children ?? [])]);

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
    expect(opening?.role).toBe('scene');
    expect(opening?.excludeFromCompile).toBeUndefined();
    expect(opening?.synopsis).toContain('Nec dubitamus');
    expect(opening?.body).toContain('Ullamco laboris nisi ut aliquid');
    expect(opening?.keywords).toContain('POV: Alice');
    expect(opening?.fields).toEqual({ Status: 'First Draft', Label: 'Red' });
    expect(nodes.find((node) => node.title === "Scene that's excluded")?.excludeFromCompile).toBe(true);
    expect(nodes.find((node) => node.title === 'Research')?.place).toBe('research');
    expect(plan.losses.map((loss) => loss.message).some((message) => message.includes('compile formats'))).toBe(true);
    expect(source.termColors?.().labels?.Red).toBe('#fdb3bb');
    expect(source.scanExtra?.(settings).some((part) => part.label.includes('Synopsis') && part.text.includes('Nec dubitamus'))).toBe(true);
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
