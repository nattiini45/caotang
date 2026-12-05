import { describe, expect, it } from 'vitest';
import { findCitations, parseLocator, piecesToMarkdown } from '../src/index.js';

describe('findCitations', () => {
  it('reads a plain citation and its neighbours', () => {
    const body = 'One claim [@example2020]. Another [@other2019, p. 12] and a third [@third].';
    const marks = findCitations(body);
    expect(marks.map((m) => [m.key, m.locator, m.locatorLabel])).toEqual([
      ['example2020', undefined, undefined],
      ['other2019', '12', 'page'],
      ['third', undefined, undefined],
    ]);
    expect(body.slice(marks[0]?.start ?? 0, marks[0]?.end ?? 0)).toBe('[@example2020]');
  });

  it('reads the suppress-author form and a prefix', () => {
    const [mark] = findCitations('As [-@example2020] and [see @other2019, chap. 3] say.');
    expect(mark?.key).toBe('example2020');
    expect(mark?.suppressAuthor).toBe(true);
    const [second] = findCitations('[see @other2019, chap. 3]');
    expect(second?.prefix).toBe('see');
    expect(second?.locator).toBe('3');
    expect(second?.locatorLabel).toBe('chapter');
  });

  it('leaves code alone', () => {
    expect(findCitations('A span `[@nope]` and a fence:\n\n```\n[@alsonope]\n```\n\nbut [@yes] counts.')).toEqual([
      expect.objectContaining({ key: 'yes' }),
    ]);
  });

  it('ignores a bracket that is not a citation', () => {
    expect(findCitations('[a link](https://example.org) and [@] and [not a key]')).toEqual([]);
  });

  it('reads an underscore, a colon and a slash in a key, which Zotero exports use', () => {
    expect(findCitations('[@smith_2020:a/b]')[0]?.key).toBe('smith_2020:a/b');
  });

  it('reads a section sign as a locator label', () => {
    expect(findCitations('[@example2020, §3]')[0]).toEqual(expect.objectContaining({ locator: '3', locatorLabel: 'section' }));
  });
});

describe('parseLocator', () => {
  it('keeps a locator the writer wrote when its label is one CSL does not know', () => {
    expect(parseLocator('12')).toEqual({ locator: '12' });
    expect(parseLocator('pp. 12-14')).toEqual({ locator: '12-14', label: 'page' });
    expect(parseLocator('table 4')).toEqual({ locator: 'table 4' });
  });

  it('reads a locator word the table does not hold, whatever its first letters spell', () => {
    // `página 12` starts with the letters of the `p` row; the whole word must be a table entry, so it is left as written.
    expect(parseLocator('página 12')).toEqual({ locator: 'página 12' });
    expect(parseLocator('pagina 12')).toEqual({ locator: 'pagina 12' });
    expect(parseLocator('paras 3-4')).toEqual({ locator: 'paras 3-4' });
  });

  it('reads a section sign, a dotted label and a bare label as their own label, and a label with no locator as written', () => {
    expect(parseLocator('§3')).toEqual({ locator: '3', label: 'section' });
    expect(parseLocator('§ 3')).toEqual({ locator: '3', label: 'section' });
    expect(parseLocator('p. 12')).toEqual({ locator: '12', label: 'page' });
    expect(parseLocator('ch 4')).toEqual({ locator: '4', label: 'chapter' });
    expect(parseLocator('Fig. 7')).toEqual({ locator: '7', label: 'figure' });
    expect(parseLocator('p.')).toEqual({ locator: 'p.' });
    expect(parseLocator('§')).toEqual({ locator: '§' });
    expect(parseLocator('  12  ')).toEqual({ locator: '12' });
  });
});

describe('findCitations and code', () => {
  it('reads a citation after an inline run of backticks at the start of a line, which is a code span and not a fence', () => {
    expect(findCitations('```code``` and [@key]\n').map((mark) => mark.key)).toEqual(['key']);
    expect(findCitations('A ```x``` then [@key]').map((mark) => mark.key)).toEqual(['key']);
  });

  it('reads a fenced block as code, so the citation inside it is not one', () => {
    expect(findCitations('```\n[@key]\n```\nthen [@other]').map((mark) => mark.key)).toEqual(['other']);
  });

  it('closes a fence on a line of its own backticks, even a longer one, and never leaves stray backticks', () => {
    // A closing fence may be longer than its opener; the whole of it is consumed, so the text after it is read.
    expect(findCitations('```\n[@a]\n````\nthen [@b]').map((mark) => mark.key)).toEqual(['b']);
    // A shorter run does not close a longer opener, so its contents stay code.
    expect(findCitations('````\n[@a]\n```\nthen [@b]').map((mark) => mark.key)).toEqual([]);
    // A line that opens with backticks but carries text after them is a code span, never a fence: the body after it is read.
    expect(findCitations('```code``` and [@a]\n').map((mark) => mark.key)).toEqual(['a']);
    // A line of backticks with text after it closes nothing, so the block runs on to the next real fence.
    expect(findCitations('```\n[@a]\n``` x\n[@c]\n```\nthen [@b]').map((mark) => mark.key)).toEqual(['b']);
  });

  it('leaves a bracket that holds two keys as the writer wrote it, since this build reads one citation per bracket', () => {
    expect(findCitations('[@a @b]')).toEqual([]);
    expect(findCitations('[@a; @b]')).toEqual([]);
  });
});

describe('piecesToMarkdown', () => {
  it('writes italics and bold as Markdown and escapes what would otherwise become a mark', () => {
    expect(piecesToMarkdown([{ text: 'An ' }, { text: 'Edited Volume', em: true }, { text: ' (p. 3)' }])).toBe('An *Edited Volume* (p. 3)');
    expect(piecesToMarkdown([{ text: 'A * B' }])).toBe('A \\* B');
    expect(piecesToMarkdown([{ text: 'see', strong: true }])).toBe('**see**');
  });
});
