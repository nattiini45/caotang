import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { openFolder, type ImportArchive } from '@caotang/import-read/zip';

import { readScrivener, type ScrivenerNode } from '../src/index.js';

function diskArchive(root: string): ImportArchive {
  const files: { path: string; size: number; read(): Promise<Uint8Array> }[] = [];
  const walk = (dir: string, prefix: string): void => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      const rel = prefix === '' ? name : `${prefix}/${name}`;
      if (statSync(path).isDirectory()) walk(path, rel);
      else files.push({ path: rel, size: statSync(path).size, read: async () => new Uint8Array(readFileSync(path)) });
    }
  };
  walk(root, '');
  const opened = openFolder(files);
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
});
