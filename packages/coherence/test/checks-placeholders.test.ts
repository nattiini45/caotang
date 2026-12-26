/**
 * `draft.placeholders`: the declared placeholder and gaps sweep (coherence.md §5.1). Literal markers only, at a word
 * edge, one finding per document and marker, with the English message and its message reference.
 */
import { describe, expect, it } from 'vitest';

import {
  DETERMINISTIC_CHECK_IDS,
  assembleInput,
  emptyCoherenceFile,
  excludedRanges,
  firstMatchOf,
  matchesOf,
  PLACEHOLDER_MARKERS,
  runChecks,
  type CoherenceFile,
} from '../src/index.js';

import { buildState, detect } from './fixtures.js';

const file: CoherenceFile = emptyCoherenceFile();

function draftsOf(scenes: readonly { id: string; title: string; body: string }[]) {
  const state = buildState({ scenes, entries: [] });
  const { input } = assembleInput(state, file, { detector: detect });
  return runChecks(input, ['draft.placeholders']).drafts;
}

describe('the placeholder sweep', () => {
  it('is part of the deterministic registry', () => {
    expect(DETERMINISTIC_CHECK_IDS).toContain('draft.placeholders');
  });

  it('finds each declared marker once per document, whatever the capitals', () => {
    const drafts = draftsOf([
      { id: 'one', title: 'Summary', body: 'Signed by [Party to confirm] on ntd: 3. TODO: add the figure. tbd. XX witnesses. [insert date] ____' },
    ]);
    expect(drafts.map((draft) => draft.factGroup).sort()).toEqual([
      'one|placeholder:blank-underline',
      'one|placeholder:insert-field',
      'one|placeholder:ntd',
      'one|placeholder:party-to-confirm',
      'one|placeholder:tbd',
      'one|placeholder:todo',
      'one|placeholder:xx',
    ]);
    for (const draft of drafts) {
      expect(draft.checkId).toBe('draft.placeholders');
      expect(draft.type).toBe('placeholder');
      expect(draft.severity).toBe('warning');
    }
  });

  it('quotes the verbatim line around the marker in the body projection’s offsets', () => {
    const body = 'First line.\nSigned by [Party to confirm] today.\nLast line.';
    const [draft] = draftsOf([{ id: 'one', title: 'Summary', body }]);
    const evidence = draft?.evidence[0];
    expect(evidence?.docId).toBe('one');
    expect(evidence?.quote).toContain('[Party to confirm]');
    expect(evidence?.quote).toBe(body.slice(evidence?.from ?? 0, evidence?.to ?? 0));
  });

  it('never fires inside a longer word, and fires once per marker in one document', () => {
    const drafts = draftsOf([
      { id: 'one', title: 'Summary', body: 'The XXL mastodon TODOS stayed. Then TODO came again: TODO.' },
      { id: 'two', title: 'Clean', body: 'Nothing unfinished is left here.' },
    ]);
    expect(drafts.map((draft) => draft.factGroup)).toEqual(['one|placeholder:todo']);
  });

  it('states the finding in plain words and carries a message reference', () => {
    const [draft] = draftsOf([{ id: 'one', title: 'Summary', body: 'Still TODO here.' }]);
    expect(draft?.message).toBe('"Summary" still contains the placeholder "TODO"');
    expect(draft?.messageRef).toEqual({
      id: 'coherence.draft.placeholder',
      message: '"{sceneTitle}" still contains the placeholder "{marker}"',
      values: { sceneTitle: 'Summary', marker: 'TODO' },
    });
    expect(draft?.expected).toBe('the placeholder filled in or removed');
  });
  it('takes a whole code point and any combining mark with the word beside a marker', () => {
    const drafts = draftsOf([
      { id: 'astral-before', title: 'A', body: '𠀀TODO' },
      { id: 'astral-after', title: 'B', body: 'TODO𠀀' },
      { id: 'combining-before', title: 'C', body: 'e\u0301TODO' },
      { id: 'combining-after', title: 'D', body: 'TODO\u0301' },
      { id: 'spaced', title: 'E', body: '𠀀 TODO 𠀀 and e\u0301 TODO' },
    ]);
    expect(drafts.map((draft) => draft.factGroup)).toEqual(['spaced|placeholder:todo']);
  });

  it('skips a literal in fenced code, an inline code span or a web address, and still reads a heading', () => {
    const body = [
      '## Chapter XX',
      'See https://example.com/TODO and http://example.test/XX?TBD=1 for details.',
      'Type `TODO` to mark one; a lone ` stays text.',
      '```ts',
      '// TODO: fill this in',
      'const x = "TBD";',
      '```',
      '~~~~',
      'XX inside a tilde fence',
      '~~~~',
      'Ordinary prose with no marker in it.',
    ].join('\n');
    expect(draftsOf([{ id: 'one', title: 'Chapter', body }]).map((draft) => draft.factGroup)).toEqual(['one|placeholder:xx']);
    // An unclosed fence runs to the end of the document.
    expect(draftsOf([{ id: 'open', title: 'Open', body: '```\nTODO still in the code' }])).toEqual([]);
  });

  it('keeps the evidence window on whole characters', () => {
    const body = `${'😀'.repeat(40)} TODO ${'😀'.repeat(40)}`;
    const [draft] = draftsOf([{ id: 'one', title: 'Emoji', body }]);
    const evidence = draft?.evidence[0];
    expect(evidence?.quote).toContain('TODO');
    expect(evidence?.quote).toBe(body.slice(evidence?.from ?? 0, evidence?.to ?? 0));
    expect(evidence?.quote).not.toMatch(/(?:[\uD800-\uDBFF](?![\uDC00-\uDFFF]))|(?:(?<![\uD800-\uDBFF])[\uDC00-\uDFFF])/);
  });
  it('treats a complete backtick span at the start of a line as inline code, not an unclosed fence', () => {
    const body = ['```TODO```', 'Still TODO on the next line.'].join('\n');
    const drafts = draftsOf([{ id: 'one', title: 'Notes', body }]);
    expect(drafts.map((draft) => draft.factGroup)).toEqual(['one|placeholder:todo']);
    expect(drafts[0]?.evidence[0]?.quote).toBe('Still TODO on the next line.');
    // A real backtick fence with an info string is still a fence, and its content is still skipped.
    expect(draftsOf([{ id: 'fence', title: 'Fence', body: '```ts\nconst x = "TODO";\n```' }])).toEqual([]);
  });

  it('ends an inline code span at its paragraph, so a stray backtick never hides the next one', () => {
    const body = ['A `stray opener in one paragraph.', '', 'TODO sits in the next paragraph.', '', 'and a ` closer here.'].join('\n');
    expect(draftsOf([{ id: 'one', title: 'Notes', body }]).map((draft) => draft.factGroup)).toEqual(['one|placeholder:todo']);
  });

  it('recognises a web address whose scheme is written in mixed case', () => {
    const body = 'See HTTPS://example.com/TODO and HtTp://example.test/XX for details.';
    expect(draftsOf([{ id: 'one', title: 'Notes', body }])).toEqual([]);
  });

  it('reads many fenced blocks and the prose between them without losing a later marker', () => {
    const body = Array.from({ length: 40 }, (_, index) => ['```', `code TODO ${index}`, '```', `Prose TBD ${index}`]).flat().join('\n');
    const drafts = draftsOf([{ id: 'one', title: 'Long', body }]);
    expect(drafts.map((draft) => draft.factGroup)).toEqual(['one|placeholder:tbd']);
    expect(drafts[0]?.evidence[0]?.quote).toContain('Prose TBD 0');
  });
  it('ends an inline code span at a heading, so a stray backtick above it never hides the heading’s placeholder', () => {
    const body = ['A `stray opener before a heading', '## TODO in the heading', 'and a ` closer after it.'].join('\n');
    const drafts = draftsOf([{ id: 'one', title: 'Heading', body }]);
    expect(drafts.map((draft) => draft.factGroup)).toEqual(['one|placeholder:todo']);
    expect(drafts[0]?.evidence[0]?.quote).toBe('## TODO in the heading');
    // Code inside a heading line is still code, and a span still crosses a soft line break within one paragraph.
    expect(draftsOf([{ id: 'code', title: 'Code', body: '## The `TODO` form' }])).toEqual([]);
    expect(draftsOf([{ id: 'soft', title: 'Soft', body: 'Type `TODO\nlater` here.' }])).toEqual([]);
  });

  it('stops a web address at its Markdown destination, so the next link label is still swept', () => {
    const body = '[First](https://example.com/a)[TODO](https://other.test/b)';
    const drafts = draftsOf([{ id: 'one', title: 'Notes', body }]);
    expect(drafts.map((draft) => draft.factGroup)).toEqual(['one|placeholder:todo']);
    expect(drafts[0]?.evidence[0]?.quote).toContain('TODO');
  });

  it('keeps balanced and escaped parentheses inside a Markdown destination inside the web address', () => {
    const body = 'See [Doc](https://example.com/Foo_(bar)/TODO) and [q](https://example.com/a\\)b/TODO) for details.';
    expect(draftsOf([{ id: 'one', title: 'Notes', body }])).toEqual([]);
  });

  it('looks each marker’s matches up against the exclusion list with one cursor, never one range scan per match', () => {
    const todo = PLACEHOLDER_MARKERS.find((marker) => marker.id === 'todo');
    if (todo === undefined) throw new Error('fixture: the TODO marker');
    const urls = 400;
    const body = `${Array.from({ length: urls }, (_, index) => `See https://example.test/TODO/${index} here.`).join(' ')} Tail TODO.`;
    const ranges = excludedRanges(body);
    expect(ranges.length).toBe(urls);
    let reads = 0;
    const counted = new Proxy(ranges as readonly (readonly [number, number])[], {
      get(target, property, receiver) {
        if (typeof property === 'string' && /^(0|[1-9]\d*)$/.test(property)) reads += 1;
        return Reflect.get(target, property, receiver);
      },
    });
    expect(matchesOf(body, todo, counted)).toHaveLength(1);
    expect(firstMatchOf(body, todo, counted)).toBe(matchesOf(body, todo, counted)[0]);
    // 401 candidate matches against 400 ranges: a linear walk reads each range about once; per-match scans read tens of thousands.
    expect(reads).toBeLessThanOrEqual(12 * (urls + 400));
  });
});
