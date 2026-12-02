import { describe, expect, it } from 'vitest';

import type { MarkdownImport } from '@caotang/import-markdown';

import { shapeArchiveTree } from '../src/import-preview/markdown-source.js';
import type { PreviewNode } from '../src/import-preview/model.js';

function readFor(units: readonly string[]): MarkdownImport {
  return {
    document: {
      blocks: units.map((unit) => ({ kind: 'para' as const, md: 'Words', text: 'Words', src: { sourceUnit: unit } })),
      losses: [],
      footnotes: [],
      metadata: {},
    },
    frontMatter: {},
    title: 'Archive',
    assetData: new Map(),
    imageTargets: new Map(),
    remoteImages: [],
    leftOut: [],
  };
}

function wrapper(index: number, unitIndex: number): PreviewNode {
  return {
    id: `chapter-${index}`,
    role: 'chapter',
    title: `File ${index}`,
    startBlock: unitIndex,
    endBlock: unitIndex,
    words: 1,
    children: [{ id: `scene-${index}`, role: 'scene', title: `File ${index}`, startBlock: unitIndex, endBlock: unitIndex, words: 1 }],
  };
}

describe('Markdown archive tree', () => {
  it('creates a chapter for every nested directory prefix', () => {
    const units = ['Book/Part/Chapter/scene.md'];
    const shaped = shapeArchiveTree([wrapper(0, 0)], readFor(units));
    expect(shaped.map((node) => node.title)).toEqual(['Book']);
    expect(shaped[0]?.children?.map((node) => node.title)).toEqual(['Part']);
    expect(shaped[0]?.children?.[0]?.children?.map((node) => node.title)).toEqual(['Chapter']);
    expect(shaped[0]?.children?.[0]?.children?.[0]?.children?.map((node) => node.title)).toEqual(['scene']);
  });

  it('keeps same-folder scenes and child folders in archive order', () => {
    const units = ['Book/intro.md', 'Book/Part/scene.md', 'Book/outro.md'];
    const shaped = shapeArchiveTree([wrapper(0, 0), wrapper(1, 1), wrapper(2, 2)], readFor(units));
    expect(shaped).toHaveLength(1);
    expect(shaped[0]?.children?.map((node) => node.title)).toEqual(['intro', 'Part', 'outro']);
  });

  it('keeps the synthetic archive root apart from a real root directory', () => {
    const units = ['top.md', 'root/child.md'];
    const shaped = shapeArchiveTree([wrapper(0, 0), wrapper(1, 1)], readFor(units));
    const ids = shaped.map((node) => node.id);
    expect(shaped.map((node) => node.title).sort()).toEqual(['Archive', 'root']);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
