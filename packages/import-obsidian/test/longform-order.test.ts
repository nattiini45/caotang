/**
 * The Longform index orders the manuscript (#281): scenes follow the index's list, a Part nests its scenes as a folder
 * (decision 2), the highest draft wins, and the index's title is the book title. Synthetic fixtures only.
 */
import { describe, expect, it } from 'vitest';
import { openFolder } from '@caotang/import-read/zip';
import { splitImport } from '@caotang/import-core';
import { readObsidianVault } from '../src/reader.js';

const enc = new TextEncoder();
const file = (path: string, text: string) => ({ path, size: text.length, read: async () => enc.encode(text) });

const INDEX = '---\nlongform:\n  format: scenes\n  title: My Novel\n  draftNumber: 1\n  sceneFolder: Scenes\n  scenes:\n    - Part One:\n      - Scene B\n      - Scene A\n    - Scene C\n---\n';

describe('the Longform index', () => {
  it('orders scenes by the index and nests a Part as a folder', async () => {
    const archive = openFolder([
      file('Index.md', INDEX),
      file('Scenes/Scene A.md', 'Alpha text.'),
      file('Scenes/Scene B.md', 'Beta text.'),
      file('Scenes/Scene C.md', 'Gamma text.'),
    ]);
    if (!archive.ok) throw new Error('open failed');
    const result = await readObsidianVault(archive.value);
    if (!result.ok) throw new Error('read failed');
    expect(result.value.longform?.title).toBe('My Novel');
    const split = splitImport(result.value.document);
    const part = split.tree.find((node) => node.role === 'part');
    expect(part?.title).toBe('Part One');
    expect(part?.kind === 'folder' ? part.children.map((child) => child.title) : []).toEqual(['Scene B', 'Scene A']);
    expect(split.tree.filter((node) => node.role === 'chapter').map((node) => node.title)).toEqual(['Scene C']);
  });

  it('keeps the highest draft when a vault holds two indexes', async () => {
    const older = INDEX.replace('Scene B', 'Old Scene');
    const newer = INDEX.replace('draftNumber: 1', 'draftNumber: 2');
    const archive = openFolder([
      file('Old.md', older),
      file('Index.md', newer),
      file('Scenes/Scene A.md', 'Alpha text.'),
      file('Scenes/Scene B.md', 'Beta text.'),
      file('Scenes/Scene C.md', 'Gamma text.'),
    ]);
    if (!archive.ok) throw new Error('open failed');
    const result = await readObsidianVault(archive.value);
    if (!result.ok) throw new Error('read failed');
    expect(result.value.longform?.draftNumber).toBe(2);
    const split = splitImport(result.value.document);
    const part = split.tree.find((node) => node.role === 'part');
    expect(part?.kind === 'folder' ? part.children.map((child) => child.title) : []).toEqual(['Scene B', 'Scene A']);
  });
  it('lets one declared top-level scene become its chapter under the automatic rule', async () => {
    const archive = openFolder([
      file('Index.md', INDEX.replace('    - Part One:\n      - Scene B\n      - Scene A\n    - Scene C\n', '    - Scene Only\n')),
      file('Scenes/Scene Only.md', 'Only text.'),
    ]);
    if (!archive.ok) throw new Error('open failed');
    const result = await readObsidianVault(archive.value);
    if (!result.ok) throw new Error('read failed');
    const split = splitImport(result.value.document);
    expect(split.tree.filter((node) => node.role === 'chapter').map((node) => node.title)).toEqual(['Scene Only']);
  });
  it('groups imported unlisted scenes in one folder', async () => {
    const index = '---\nlongform:\n  format: scenes\n  title: My Novel\n  draftNumber: 1\n  scenes:\n    - Scene A\n---\n';
    const archive = openFolder([
      file('Index.md', index),
      file('Scenes/Scene A.md', 'Alpha text.'),
      file('Scenes/Stray.md', 'Stray text.'),
    ]);
    if (!archive.ok) throw new Error('open failed');
    const result = await readObsidianVault(archive.value, { unlisted: true });
    if (!result.ok) throw new Error('read failed');
    const split = splitImport(result.value.document);
    const group = split.tree.find((node) => node.title === 'Unlisted scenes');
    expect(group?.role).toBe('part');
    expect(group?.kind === 'folder' ? group.children.map((child) => child.title) : []).toEqual(['Stray']);
  });
  it('nests one declared scene inside its Longform Part', async () => {
    const index = '---\nlongform:\n  format: scenes\n  title: My Novel\n  draftNumber: 1\n  scenes:\n    - Part One:\n        - Scene A\n---\n';
    const archive = openFolder([file('Index.md', index), file('Scenes/Scene A.md', 'Alpha text.')]);
    if (!archive.ok) throw new Error('open failed');
    const result = await readObsidianVault(archive.value);
    if (!result.ok) throw new Error('read failed');
    const split = splitImport(result.value.document);
    const part = split.tree.find((node) => node.title === 'Part One');
    expect(part?.role).toBe('part');
    expect(part?.kind === 'folder' ? part.children.map((child) => child.title) : []).toEqual(['Scene A']);
  });
  it('does not infer an untitled index\'s only scene as the book title', async () => {
    const index = '---\nlongform:\n  format: scenes\n  draftNumber: 1\n  scenes:\n    - Scene A\n---\n';
    const archive = openFolder([file('Index.md', index), file('Scenes/Scene A.md', 'Alpha text.')]);
    if (!archive.ok) throw new Error('open failed');
    const result = await readObsidianVault(archive.value);
    if (!result.ok) throw new Error('read failed');
    const split = splitImport(result.value.document);
    expect(split.tree.filter((node) => node.role === 'chapter').map((node) => node.title)).toEqual(['Scene A']);
  });
  it('does not make an ordinary single heading a Part only because declared chapters exist', async () => {
    const split = splitImport({ blocks: [
      { kind: 'heading', level: 1, text: 'Notebook', md: '# Notebook', src: { sourceUnit: 'Notebook.md' } },
      { kind: 'heading', level: 2, text: 'Scene A', md: '## Scene A', src: { sourceUnit: 'Scene A.md', chapter: true } },
      { kind: 'para', text: 'Scene text.', md: 'Scene text.', src: { sourceUnit: 'Scene A.md' } },
    ] });
    expect(split.tree.some((node) => node.role === 'part' && node.title === 'Notebook')).toBe(false);
  });
  it('nests a Longform Part inside its parent Part', async () => {
    const index = '---\nlongform:\n  format: scenes\n  title: My Novel\n  draftNumber: 1\n  scenes:\n    - Outer:\n      - Inner:\n        - Scene A\n---\n';
    const archive = openFolder([file('Index.md', index), file('Scenes/Scene A.md', 'Alpha text.')]);
    if (!archive.ok) throw new Error('open failed');
    const result = await readObsidianVault(archive.value);
    if (!result.ok) throw new Error('read failed');
    const split = splitImport(result.value.document);
    const outer = split.tree.find((node) => node.title === 'Outer');
    const inner = outer?.kind === 'folder' ? outer.children.find((node) => node.title === 'Inner') : undefined;
    expect(outer?.role).toBe('part');
    expect(inner?.role).toBe('part');
    expect(inner?.kind === 'folder' ? inner.children.map((child) => child.title) : []).toEqual(['Scene A']);
  });
  it('returns to the outer Part after a nested Part ends', async () => {
    const index = '---\nlongform:\n  format: scenes\n  title: My Novel\n  draftNumber: 1\n  scenes:\n    - Outer:\n      - Inner:\n        - Scene A\n      - Scene B\n---\n';
    const archive = openFolder([
      file('Index.md', index),
      file('Scenes/Scene A.md', 'Alpha text.'),
      file('Scenes/Scene B.md', 'Beta text.'),
    ]);
    if (!archive.ok) throw new Error('open failed');
    const result = await readObsidianVault(archive.value);
    if (!result.ok) throw new Error('read failed');
    const split = splitImport(result.value.document);
    const outer = split.tree.find((node) => node.title === 'Outer');
    const inner = outer?.kind === 'folder' ? outer.children.find((node) => node.title === 'Inner') : undefined;
    expect(inner?.kind === 'folder' ? inner.children.map((child) => child.title) : []).toEqual(['Scene A']);
    expect(outer?.kind === 'folder' ? outer.children.filter((child) => child.role === 'chapter').map((child) => child.title) : []).toEqual(['Scene B']);
  });

  it('keeps nesting deeper than Markdown’s six heading levels', async () => {
    const index = '---\nlongform:\n  format: scenes\n  title: My Novel\n  draftNumber: 1\n  scenes:\n    - P1:\n      - P2:\n        - P3:\n          - P4:\n            - P5:\n              - P6:\n                - P7:\n                  - Scene A\n---\n';
    const archive = openFolder([file('Index.md', index), file('Scenes/Scene A.md', 'Alpha text.')]);
    if (!archive.ok) throw new Error('open failed');
    const result = await readObsidianVault(archive.value);
    if (!result.ok) throw new Error('read failed');
    const split = splitImport(result.value.document);
    let node = split.tree.find((item) => item.title === 'P1');
    for (const title of ['P2', 'P3', 'P4', 'P5', 'P6', 'P7']) {
      node = node?.kind === 'folder' ? node.children.find((item) => item.title === title) : undefined;
    }
    expect(node?.kind === 'folder' ? node.children.map((child) => child.title) : []).toEqual(['Scene A']);
  });
});
