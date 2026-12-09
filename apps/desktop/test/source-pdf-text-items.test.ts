import { describe, expect, it } from 'vitest';

import { chooseOccurrence, collapsedRawOffset, itemLineOffsets, itemsInSpan, paddedItemText, projectionOffset } from '../src/source-pdf/text-items.js';

describe('source PDF text items', () => {
  const lines = ['alpha beta gamma'];
  const items = [
    { line: 0, text: 'alpha' },
    { line: 0, text: 'beta' },
    { line: 0, text: 'gamma' },
  ];

  it('locates each item inside its extracted line, including inferred spaces', () => {
    expect(itemLineOffsets(lines, items)).toEqual([
      { start: 0, end: 5 },
      { start: 6, end: 10 },
      { start: 11, end: 16 },
    ]);
  });

  it('pads an item with the inferred spaces that follow it so native selection keeps word gaps', () => {
    expect(paddedItemText(lines, items, 0)).toBe('alpha ');
    expect(paddedItemText(lines, items, 1)).toBe('beta ');
    expect(paddedItemText(lines, items, 2)).toBe('gamma');
  });

  it('chooses the repeated occurrence nearest the browser selection position', () => {
    const text = 'repeat alpha repeat';
    expect(chooseOccurrence(text, 'repeat', 0)).toBe(0);
    expect(chooseOccurrence(text, 'repeat', 13)).toBe(13);
    expect(chooseOccurrence('repeat aree repeat', 'repeat', 6)).toBe('ambiguous');
    expect(chooseOccurrence(text, 'repeat')).toBe('ambiguous');
    expect(chooseOccurrence(text, 'missing')).toBe('not-found');
  });

  it('maps raw page offsets across collapsed whitespace', () => {
    expect(collapsedRawOffset('alpha   beta', 8)).toBe(6);
    expect(collapsedRawOffset('alpha   beta', 11)).toBe(9);
  });

  it('keeps the space joining two extracted lines in the selectable text', () => {
    const multiLine = ['alpha', 'beta'];
    const multiItems = [{ line: 0, text: 'alpha' }, { line: 1, text: 'beta' }];
    expect(paddedItemText(multiLine, multiItems, 0)).toBe('alpha ');
    expect(paddedItemText(multiLine, multiItems, 1)).toBe('beta');
  });

  it('maps a raw endpoint into joined projection coordinates through whitespace and NFC', () => {
    const raw = 'cafe\u0301   x x';
    const text = 'café x x';
    expect(projectionOffset(raw, 5)).toBe(4);
    expect(chooseOccurrence(text, 'x', projectionOffset(raw, raw.lastIndexOf('x')))).toBe(7);
  });


  it('names the items a joined-projection span covers, in joined coordinates', () => {
    const offsets = itemLineOffsets(lines, items);
    expect(itemsInSpan(lines, items, offsets, 6, 10)).toEqual([1]);
    expect(itemsInSpan(lines, items, offsets, 4, 8)).toEqual([0, 1]);
    expect(itemsInSpan(lines, items, offsets, 0, 16)).toEqual([0, 1, 2]);
    expect(itemsInSpan(lines, items, offsets, 17, 20)).toEqual([]);
  });

  it('names items across collapsed whitespace and line joins', () => {
    const gapped = ['alpha   beta', 'gamma'];
    const gappedItems = [
      { line: 0, text: 'alpha' },
      { line: 0, text: 'beta' },
      { line: 1, text: 'gamma' },
    ];
    const offsets = itemLineOffsets(gapped, gappedItems);
    // joined: 'alpha beta gamma' — beta at 6..10, gamma at 11..16.
    expect(itemsInSpan(gapped, gappedItems, offsets, 6, 10)).toEqual([1]);
    expect(itemsInSpan(gapped, gappedItems, offsets, 8, 13)).toEqual([1, 2]);
  });

  it('leaves item positions unknown when the line cannot be reconstructed', () => {
    expect(itemLineOffsets(['alpha beta'], [{ line: 0, text: 'missing' }])).toEqual([undefined]);
    expect(paddedItemText(['alpha beta'], [{ line: 0, text: 'missing' }], 0)).toBe('missing');
  });
});
