/**
 * Cross-references — the label and reference scanner (crossref.ts) and the `reference.unresolved` check of coherence.md §5.4.
 * A reference resolves against every label the project declares, whichever document holds it; an unknown name is one
 * warning per document, quoting the line it is first written on. Code is not prose, so a reference inside code is none.
 */

import { describe, expect, it } from 'vitest';

import { labelsOfBody, maskedMarkdown, referencesOfBody } from '../src/crossref.js';
import { emptyCoherenceFile } from '../src/index.js';

import { buildState, checkDrafts } from './fixtures.js';

const CHECK = ['reference.unresolved'] as const;
const FILE = emptyCoherenceFile();

function scan(scenes: readonly { readonly id: string; readonly title: string; readonly body: string }[], research: { id: string; title: string; body: string }[] = []) {
  return checkDrafts(buildState({ scenes, research }), FILE, CHECK).drafts;
}

describe('the label and reference scanner', () => {
  it('reads the four label kinds and the two numberings, with offsets into the body', () => {
    const body = '## Scope {#clause:scope}\n\n![map](../assets/a_1.png "The coast"){#fig:coast}\n\nTable: Votes {#tbl:votes}\n\n| A |\n| - |\n| 1 |';
    const labels = labelsOfBody(body);
    expect(labels.map((label) => [label.kind, label.local, label.name, label.line])).toEqual([
      ['clause', 'scope', 'clause:scope', 1],
      ['fig', 'coast', 'fig:coast', 3],
      ['tbl', 'votes', 'tbl:votes', 5],
    ]);
    for (const label of labels) expect(body.slice(label.from, label.to)).toBe(`{#${label.name}}`);
  });

  it('reads a reference as written, and not one inside a citation bracket or an email address', () => {
    const body = 'See @fig:coast, @tbl:votes and [@clause:scope] — write to someone@fig:coast.';
    const refs = referencesOfBody(body);
    expect(refs.map((ref) => [ref.name, ref.written, ref.from, ref.to])).toEqual([
      ['fig:coast', '@fig:coast', 4, 14],
      ['tbl:votes', '@tbl:votes', 16, 26],
    ]);
  });

  it('ignores labels and references in inline code and fenced code blocks, keeping every offset', () => {
    const body = 'A `@fig:coast` span.\n\n```\n{#fig:coast}\n@fig:coast\n```\n\nSee @fig:coast.';
    expect(maskedMarkdown(body)).toHaveLength(body.length);
    expect(labelsOfBody(body)).toEqual([]);
    const refs = referencesOfBody(body);
    expect(refs).toHaveLength(1);
    expect(body.slice(refs[0]!.from, refs[0]!.to)).toBe('@fig:coast');
    expect(refs[0]!.line).toBe(8);
  });

  it('keeps UTF-16 offsets around astral characters before and inside a code span', () => {
    const before = 'Hi 😀`x`@fig:coast';
    expect(maskedMarkdown(before)).toHaveLength(before.length);
    const beforeRefs = referencesOfBody(before);
    expect(beforeRefs).toHaveLength(1);
    expect(beforeRefs[0]).toMatchObject({ name: 'fig:coast', written: '@fig:coast', from: before.length - '@fig:coast'.length, line: 1 });
    expect(before.slice(beforeRefs[0]!.from, beforeRefs[0]!.to)).toBe('@fig:coast');

    const inside = '`😀@fig:inside` see @fig:after';
    expect(maskedMarkdown(inside)).toHaveLength(inside.length);
    const insideRefs = referencesOfBody(inside);
    expect(insideRefs).toHaveLength(1);
    expect(insideRefs[0]).toMatchObject({
      name: 'fig:after',
      written: '@fig:after',
      from: inside.indexOf('@fig:after'),
      to: inside.indexOf('@fig:after') + '@fig:after'.length,
    });
    expect(inside.slice(insideRefs[0]!.from, insideRefs[0]!.to)).toBe('@fig:after');
    // A label after an astral character keeps its own offsets too: the emoji is two UTF-16 code units.
    const labelled = '😀 ![map](../assets/a.png){#fig:coast}';
    expect(labelsOfBody(labelled)).toEqual([
      { kind: 'fig', local: 'coast', name: 'fig:coast', from: labelled.indexOf('{'), to: labelled.indexOf('}') + 1, line: 1 },
    ]);
  });

  it('never reads a URL as a reference or a label', () => {
    const body = 'See https://example.com/@fig:coast, https://x.io/p#@tbl:votes and https://x.io/@clause:scope?x=1.';
    expect(referencesOfBody(body)).toEqual([]);
    expect(labelsOfBody(body)).toEqual([]);
    const after = 'https://example.com/@fig:coast and @fig:coast';
    const refs = referencesOfBody(after);
    expect(refs).toHaveLength(1);
    expect(refs[0]).toMatchObject({ written: '@fig:coast', from: after.lastIndexOf('@fig:coast') });
  });

  it('stops the URL mask at the end of a code span that holds a URL', () => {
    const after = '`https://x`@fig:afterurl';
    const refs = referencesOfBody(after);
    expect(refs).toHaveLength(1);
    expect(refs[0]).toMatchObject({ written: '@fig:afterurl', from: after.indexOf('@fig:afterurl') });
    expect(after.slice(refs[0]!.from, refs[0]!.to)).toBe('@fig:afterurl');
    // A code span without a URL followed directly by a reference was already read.
    expect(referencesOfBody('`x`@fig:coast').map((ref) => ref.written)).toEqual(['@fig:coast']);
    // A URL after the code span is still a URL, and the reference after it survives.
    expect(referencesOfBody('`https://x` https://y.io/@fig:m and @fig:ok').map((ref) => ref.written)).toEqual(['@fig:ok']);
  });

  it('masks an inline code span across a soft line break inside one block', () => {
    const body = 'Open `code\n@fig:inside` end, and see @fig:after.';
    expect(maskedMarkdown(body)).toHaveLength(body.length);
    const refs = referencesOfBody(body);
    expect(refs.map((ref) => ref.written)).toEqual(['@fig:after']);
    expect(refs[0]?.from).toBe(body.indexOf('@fig:after'));
    expect(labelsOfBody('`{#fig:inside}\n`')).toEqual([]);
    expect(referencesOfBody('`@fig:inside\ncontinued` and nothing else')).toEqual([]);
    // A blank line ends the block: an unclosed span there does not hide the next line.
    expect(referencesOfBody('`open\n\n@fig:visible').map((ref) => ref.written)).toEqual(['@fig:visible']);
  });

  it('reads a label only where it stands on its construct, leaving an unattached marker as text', () => {
    const body = 'Draft marker {#fig:missing} remains. See @fig:missing.';
    expect(labelsOfBody(body)).toEqual([]);
    expect(referencesOfBody(body).map((ref) => ref.written)).toEqual(['@fig:missing']);
    // Each kind needs its construct: a Table: line with no table, a heading label not closing a heading, trailing words.
    expect(labelsOfBody('Table: Votes {#tbl:later}\n\nNot a table.')).toEqual([]);
    expect(labelsOfBody('A {#clause:mid} line.')).toEqual([]);
    expect(labelsOfBody('Table: Votes {#tbl:x} trailing')).toEqual([]);
    // The attached forms are read: a Table: caption directly above a table.
    expect(labelsOfBody('Table: Votes {#tbl:x}\n\n| A |\n| - |\n| 1 |').map((label) => label.name)).toEqual(['tbl:x']);
  });

  it('masks indented code blocks and HTML comments like fenced code', () => {
    expect(referencesOfBody('Example:\n\n    see @fig:map for the map')).toEqual([]);
    expect(labelsOfBody('Example:\n\n    ![map](../assets/a.png "Cap"){#fig:map}')).toEqual([]);
    expect(labelsOfBody('<!-- ![map](../assets/a.png "Cap"){#fig:map} --> text')).toEqual([]);
    expect(referencesOfBody('<!-- @fig:map --> then @fig:real').map((ref) => ref.written)).toEqual(['@fig:real']);
    expect(referencesOfBody('<!-- start\n@fig:map\n-->')).toEqual([]);
    // A line indented four spaces inside a paragraph is a lazy continuation, not code.
    expect(referencesOfBody('Prose\n    @fig:afterlabel').map((ref) => ref.written)).toEqual(['@fig:afterlabel']);
  });
});

describe('reference.unresolved (coherence.md §5.4)', () => {
  it('raises nothing when each reference has a label, in the same document or another one', () => {
    const drafts = scan(
      [
        { id: 'one', title: 'One', body: '## Scope {#clause:scope}\n\nSee @clause:scope and @fig:coast.' },
        { id: 'two', title: 'Two', body: '![map](../assets/a_1.png "The coast"){#fig:coast}\n\nBack to @clause:scope.' },
      ],
    );
    expect(drafts).toEqual([]);
  });

  it('resolves a label written later in the same document, and one declared in a research document', () => {
    const drafts = scan(
      [
        { id: 'one', title: 'One', body: 'See @tbl:votes.\n\nTable: Votes {#tbl:votes}\n\n| A |\n| - |\n| 1 |' },
        { id: 'two', title: 'Two', body: 'Look at @fig:coast.' },
      ],
      [{ id: 'note', title: 'Note', body: '![map](../assets/a_1.png "The coast"){#fig:coast}' }],
    );
    expect(drafts).toEqual([]);
  });

  it('names an unknown reference once per document, quotes its line, and carries its message reference', () => {
    const body = 'The opening.\n\nSee @fig:missing and again @fig:missing.\n\nAlso @tbl:absent.';
    const drafts = scan([{ id: 'one', title: 'One', body }]);
    expect(drafts).toHaveLength(2);
    const first = drafts[0];
    expect(first).toMatchObject({
      checkId: 'reference.unresolved',
      type: 'broken-reference',
      severity: 'warning',
      factGroup: 'one|reference:fig:missing',
      evidence: [{ docId: 'one', quote: 'See @fig:missing and again @fig:missing.', from: 14, to: 54 }],
      expected: 'a label {#fig:missing} in a document of the project',
    });
    expect(first?.messageRef).toMatchObject({
      id: 'coherence.reference.unresolved',
      values: { reference: '@fig:missing', sceneTitle: 'One' },
    });
    expect(drafts[1]?.messageRef?.values).toEqual({ reference: '@tbl:absent', sceneTitle: 'One' });
  });

  it('keeps the kinds apart: @fig:votes does not answer to a label written {#tbl:votes}', () => {
    const drafts = scan([{ id: 'one', title: 'One', body: 'Table: Votes {#tbl:votes}\n\n| A |\n| - |\n| 1 |\n\nSee @fig:votes.' }]);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]?.messageRef?.values).toMatchObject({ reference: '@fig:votes' });
  });

  it('treats a reference inside code as the text it is', () => {
    expect(scan([{ id: 'one', title: 'One', body: 'Type `@fig:missing` to point at a figure.\n\n```\n@tbl:none\n```' }])).toEqual([]);
  });

  it('reports a reference to an unattached marker as unresolved', () => {
    const drafts = scan([{ id: 'one', title: 'One', body: 'Draft marker {#fig:missing} remains. See @fig:missing.' }]);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({ checkId: 'reference.unresolved', type: 'broken-reference' });
    expect(drafts[0]?.messageRef?.values).toEqual({ reference: '@fig:missing', sceneTitle: 'One' });
  });

  it('does not report a reference inside an inline code span that crosses a line break', () => {
    expect(scan([{ id: 'one', title: 'One', body: 'Open `code\n@fig:missing` end.' }])).toEqual([]);
  });

  it('does not report a reference in indented code or in an HTML comment', () => {
    expect(scan([{ id: 'one', title: 'One', body: 'Example:\n\n    see @fig:missing\n\n<!-- @tbl:none -->' }])).toEqual([]);
  });
});
