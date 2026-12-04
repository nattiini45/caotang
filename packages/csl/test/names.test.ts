import { describe, expect, it } from 'vitest';
import { NO_MARKS, renderNames, textOf, type CslName, type NamesNode } from '../src/index.js';

function node(name: Record<string, string> = {}, etAl?: Record<string, string>): NamesNode {
  return { kind: 'names', variables: ['author'], labelFirst: false, attrs: {}, name, ...(etAl !== undefined ? { etAl } : {}) };
}

const context = { optionSources: [], term: () => undefined, labelFor: () => undefined };
const text = (list: readonly CslName[], n: NamesNode, sources: Record<string, string>[] = [], subsequent = false): string => {
  const rendered = renderNames(list, n, { ...context, optionSources: sources }, subsequent);
  return rendered === undefined ? '' : textOf(rendered.pieces);
};

const ada: CslName = { family: 'Example', given: 'Ada Marie' };
const ben: CslName = { family: 'Sample', given: 'Ben' };
const van: CslName = { family: 'Dijk', given: 'Cees', 'non-dropping-particle': 'van' };

describe('renderNames', () => {
  it('writes given and family in the order the options choose', () => {
    // CSL 1.0.2's defaults invert the first name and write given names out in full.
    expect(text([ada], node())).toBe('Example, Ada Marie');
    expect(text([ada], node({ 'name-as-sort-order': 'all' }))).toBe('Example, Ada Marie');
    expect(text([ada], node({ initialize: 'true', 'initialize-with': '. ' }))).toBe('Example, A. M.');
    expect(text([ada], node({ 'name-as-sort-order': 'all', 'initialize-with': '. ' }))).toBe('Example, A. M.');
    expect(text([ada], node({ form: 'short' }))).toBe('Example');
    expect(text([van], node())).toBe('van Dijk, Cees');
    expect(text([van], node({ 'name-as-sort-order': 'all' }))).toBe('van Dijk, Cees');
  });

  it('writes every name in full when the style asks for given names before family names', () => {
    expect(text([ada], node({ 'name-as-sort-order': 'never' }))).toBe('Ada Marie Example');
    expect(text([van], node({ 'name-as-sort-order': 'never' }))).toBe('Cees van Dijk');
  });

  it('joins names with the and term and the delimiter the style asks for', () => {
    expect(text([ada, ben], node({ 'name-as-sort-order': 'never', and: 'text' }))).toBe('Ada Marie Example and Ben Sample');
    expect(text([ada, ben], node({ 'name-as-sort-order': 'never', and: 'symbol' }))).toBe('Ada Marie Example & Ben Sample');
    expect(text([ada, ben], node({ 'name-as-sort-order': 'never', and: 'text', 'delimiter-precedes-last': 'always' }))).toBe('Ada Marie Example, and Ben Sample');
    expect(text([ada, ben], node({ 'name-as-sort-order': 'never', 'delimiter-precedes-last': 'never' }))).toBe('Ada Marie Example, Ben Sample');
  });

  it('truncates to et-al from the section options, and uses the subsequent options in a later citation', () => {
    const three = [ada, ben, { family: 'Placeholder', given: 'Cleo' }];
    const sources: Record<string, string>[] = [{ 'et-al-min': '3', 'et-al-use-first': '1' }, { 'et-al-subsequent-min': '2', 'et-al-subsequent-use-first': '1' }];
    expect(text(three, node({ 'name-as-sort-order': 'never', and: 'text' }, { term: 'et-al' }), sources)).toBe('Ada Marie Example et al.');
    expect(text(three, node({ 'name-as-sort-order': 'never', and: 'text' }, { term: 'et-al' }), sources, true)).toBe('Ada Marie Example et al.');
    expect(text([ada, ben], node({ 'name-as-sort-order': 'never', and: 'text' }, { term: 'et-al' }), sources, true)).toBe('Ada Marie Example et al.');
    expect(text([ada], node({ 'name-as-sort-order': 'never', and: 'text' }, { term: 'et-al' }), sources)).toBe('Ada Marie Example');
  });

  it('keeps a literal name whole, as an organisation is', () => {
    expect(text([{ literal: 'Office of Invented Things' }], node())).toBe('Office of Invented Things');
  });

  it('returns undefined for an empty list, which renders as nothing', () => {
    expect(renderNames([], node(), context)).toBeUndefined();
    expect(NO_MARKS.em).toBe(false);
  });
});
