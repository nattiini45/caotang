/** The Scrivener import on the shared preview (#275): nested binder structure, metadata, compile exclusions, media stubs and Trash. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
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
