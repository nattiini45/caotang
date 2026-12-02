import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { openFolder, type ImportArchive } from '@caotang/import-read/zip';

import { readScrivener, type ScrivenerNode } from '../src/index.js';

function diskFiles(root: string, rootPrefix = ''): { path: string; size: number; read(): Promise<Uint8Array> }[] {
  const files: { path: string; size: number; read(): Promise<Uint8Array> }[] = [];
  const walk = (dir: string, prefix: string): void => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      const rel = prefix === '' ? name : `${prefix}/${name}`;
      if (statSync(path).isDirectory()) walk(path, rel);
      else files.push({ path: rootPrefix === '' ? rel : `${rootPrefix}/${rel}`, size: statSync(path).size, read: async () => new Uint8Array(readFileSync(path)) });
    }
  };
  walk(root, '');
  return files;
}

function diskArchive(root: string): ImportArchive {
  const opened = openFolder(diskFiles(root));
  if (!opened.ok) throw opened.error;
  return opened.value;
}

function flatten(nodes: readonly ScrivenerNode[]): ScrivenerNode[] {
  return nodes.flatMap((node) => [node, ...flatten(node.children)]);
}

const fixture = new URL('./fixtures/ScrivenerTesting.scriv', import.meta.url).pathname;

describe('readScrivener', () => {
  it('reads a Scrivener 3 binder with nested folders, text, metadata and losses', async () => {
    const result = await readScrivener(diskArchive(fixture));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const project = result.value;
    expect(project.version).toBe('2.0');
    expect(project.manuscript[0]?.title).toBe('Volume 1');
    const all = flatten(project.manuscript);
    const opening = all.find((node) => node.id === 'A9C97B44-46C8-4CA8-8F28-B8C0606A58EF');
    expect(opening?.type).toBe('text');
    expect(opening?.body).toContain('Ullamco laboris nisi ut aliquid');
    expect(opening?.synopsis).toContain('Nec dubitamus');
    expect(opening?.label).toBe('Red');
    expect(opening?.status).toBe('First Draft');
    expect(opening?.keywords).toContain('POV: Alice');
    const excluded = all.find((node) => node.title === "Scene that's excluded");
    expect(excluded?.includeInCompile).toBe(false);
    const extra = all.find((node) => node.title === 'Extra subfolder');
    expect(extra?.children[0]?.title).toBe('Extra something');
    expect(project.research.some((node) => node.title === 'Research')).toBe(true);
    expect(project.templateSheets).toBe(2);
    expect(project.trash).toBe(1);
    expect(project.losses.some((loss) => loss.subject === 'media' && loss.title === 'Standard Manuscript')).toBe(true);
  });


  it('never reads external media bytes while reading the binder', async () => {
    const base = diskArchive(fixture);
    const reads: string[] = [];
    const tracked: ImportArchive = {
      ...base,
      entry: (path) => base.entry(path),
      read: async (path) => {
        reads.push(path);
        return base.read(path);
      },
      readMany: async (paths) => {
        reads.push(...paths);
        return base.readMany(paths);
      },
    };
    const result = await readScrivener(tracked);
    expect(result.ok).toBe(true);
    expect(reads.some((path) => /\.(pdf|png|jpe?g|webp|webarchive|mp3|mp4)$/i.test(path))).toBe(false);
  });

  it('reports several projects and reads the one the writer chooses', async () => {
    const files = [...diskFiles(fixture, 'One/One.scriv'), ...diskFiles(fixture, 'Two/Two.scriv')];
    const opened = openFolder(files);
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const ambiguous = await readScrivener(opened.value);
    expect(ambiguous.ok).toBe(false);
    if (ambiguous.ok) return;
    expect(ambiguous.error).toMatchObject({ kind: 'ambiguous-project' });
    const chosen = await readScrivener(opened.value, 'Two/Two.scriv/ScrivenerTesting.scrivx');
    expect(chosen.ok).toBe(true);
    if (chosen.ok) expect(chosen.value.manuscript[0]?.title).toBe('Volume 1');
  });

  it('refuses a project version it does not read instead of guessing', async () => {
    const files = diskFiles(fixture).map((file) => !/\.scrivx$/i.test(file.path) ? file : {
      ...file,
      read: async () => new TextEncoder().encode(new TextDecoder().decode(await file.read()).replace('Version="2.0"', 'Version="1.0"')),
    });
    const opened = openFolder(files);
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const result = await readScrivener(opened.value);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatchObject({ kind: 'unsupported-version', version: '1.0' });
  });
});
