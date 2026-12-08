import { describe, expect, it } from 'vitest';

import { projectionFromBlocks } from '../src/blocks.js';

describe('projectionFromBlocks', () => {
  it('maps paragraphs to projection blocks in reading order with sequential ids', () => {
    const projection = projectionFromBlocks([
      { kind: 'para', text: 'The first paragraph.', md: 'The first paragraph.' },
      { kind: 'para', text: 'The second.', md: 'The second.' },
    ], 'test-extractor');
    expect(projection.version).toBe(1);
    expect(projection.extractor).toBe('test-extractor');
    expect(projection.pages).toBeUndefined();
    expect(projection.blocks?.map((block) => block.id)).toEqual(['b_1', 'b_2']);
    expect(projection.blocks?.[0]?.lines).toEqual(['The first paragraph.']);
    expect(projection.blocks?.[1]?.lines).toEqual(['The second.']);
  });

  it('carries a heading level on a heading block and skips breaks', () => {
    const projection = projectionFromBlocks([
      { kind: 'heading', level: 2, text: 'Chapter One', md: '## Chapter One' },
      { kind: 'break', text: '* * *', md: '* * *' },
      { kind: 'para', text: 'Text.', md: 'Text.' },
    ], 'test-extractor');
    expect(projection.blocks?.map((block) => [block.id, block.heading ?? 0])).toEqual([['b_1', 2], ['b_2', 0]]);
    expect(projection.blocks?.[0]?.lines).toEqual(['Chapter One']);
  });

  it('drops empty blocks rather than storing a lineless block', () => {
    const projection = projectionFromBlocks([
      { kind: 'para', text: '', md: '' },
      { kind: 'para', text: 'Kept.', md: 'Kept.' },
    ], 'test-extractor');
    expect(projection.blocks?.map((block) => block.id)).toEqual(['b_1']);
  });
});
