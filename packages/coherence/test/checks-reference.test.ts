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

  it('ignores a literal HTML comment opener inside inline code and keeps scanning after it', () => {
    const body = 'Type `<!--` to open a comment.\n\n## Scope {#clause:scope}\n\nSee @clause:scope and @fig:lamp.';
    expect(maskedMarkdown(body)).toHaveLength(body.length);
    expect(labelsOfBody(body).map((label) => label.name)).toEqual(['clause:scope']);
    expect(referencesOfBody(body).map((ref) => ref.written)).toEqual(['@clause:scope', '@fig:lamp']);
    // And a comment that comes first still hides a backtick inside it, as source-order reading says.
    expect(referencesOfBody('<!-- `@fig:hidden` --> @fig:seen').map((ref) => ref.written)).toEqual(['@fig:seen']);
  });

  it('reads a table label only above a real GFM table: a header row with a matching delimiter row', () => {
    expect(labelsOfBody('Table: Votes {#tbl:x}\n\n| pipe-led prose')).toEqual([]);
    expect(labelsOfBody('Table: Votes {#tbl:x}\n\n| A | B |\n| - | x |\n| 1 | 2 |')).toEqual([]);
    expect(labelsOfBody('Table: Votes {#tbl:x}\n\n| A | B |\n| --- | --- |\n| 1 | 2 |').map((label) => label.name)).toEqual(['tbl:x']);
    expect(labelsOfBody('Table: Votes {#tbl:x}\n\nA | B\n--- | ---\n1 | 2').map((label) => label.name)).toEqual(['tbl:x']);
  });

  it('keeps escaped label and reference markers as literal text', () => {
    expect(labelsOfBody('## Literal \\{#sec:example}')).toEqual([]);
    expect(labelsOfBody('Table: c \\{#tbl:x}\n\n| A |\n| - |\n| 1 |')).toEqual([]);
    expect(labelsOfBody('![Map](../assets/a.png)\\{#fig:map}')).toEqual([]);
    expect(referencesOfBody('Write \\@fig:map literally')).toEqual([]);
    expect(labelsOfBody('## Scope {#clause:scope}').map((label) => label.name)).toEqual(['clause:scope']);
  });

  it('reads a reference that opens an image alt text, and still skips a citation bracket', () => {
    const alt = '![@fig:lamp](../assets/a.png)';
    expect(referencesOfBody(alt)).toEqual([
      { kind: 'fig', local: 'lamp', name: 'fig:lamp', written: '@fig:lamp', from: alt.indexOf('@'), to: alt.indexOf('@') + '@fig:lamp'.length, line: 1 },
    ]);
    expect(referencesOfBody('[@fig:lamp]')).toEqual([]);
    expect(referencesOfBody('[see @fig:lamp]').map((ref) => ref.written)).toEqual(['@fig:lamp']);
  });

  it('keeps a fence inside an HTML comment from hiding the rest of the document', () => {
    const body = '<!--\n```\n-->\n\n## Scope {#clause:scope}\n\nSee @clause:scope and @fig:lamp.';
    expect(maskedMarkdown(body)).toHaveLength(body.length);
    expect(labelsOfBody(body).map((label) => label.name)).toEqual(['clause:scope']);
    expect(referencesOfBody(body).map((ref) => ref.written)).toEqual(['@clause:scope', '@fig:lamp']);
    // Comment markers inside a genuine fenced code block stay code, and open no comment.
    const fenced = '```\n<!--\n```\n\n## Scope {#clause:scope}\n\nSee @clause:scope.';
    expect(labelsOfBody(fenced).map((label) => label.name)).toEqual(['clause:scope']);
    expect(referencesOfBody(fenced).map((ref) => ref.written)).toEqual(['@clause:scope']);
  });

  it('masks balanced parentheses in a URL, and stops at an unmatched closing parenthesis', () => {
    const body = 'See [the map](https://example.org/wiki/(@fig:coast)) and @fig:coast.';
    expect(maskedMarkdown(body)).toHaveLength(body.length);
    expect(referencesOfBody(body).map((ref) => ref.from)).toEqual([body.lastIndexOf('@fig:coast')]);
    expect(referencesOfBody('See [x](https://example.org/(@fig:coast)) too.')).toEqual([]);
    expect(referencesOfBody('See https://example.org/wiki/Foo_(bar) and @fig:coast.').map((ref) => ref.written)).toEqual(['@fig:coast']);
  });

  it('does not let an unclosed inline code span swallow a heading in the next block', () => {
    const body = 'Open `code\n## Scope {#clause:scope}\ncontinues` end, see @clause:scope.';
    expect(maskedMarkdown(body)).toHaveLength(body.length);
    expect(labelsOfBody(body).map((label) => label.name)).toEqual(['clause:scope']);
    expect(referencesOfBody(body).map((ref) => ref.written)).toEqual(['@clause:scope']);
  });

  it('does not let an escaped backtick open an inline code span over a prose reference', () => {
    const body = 'Write \\`see @fig:coast\\` here.';
    expect(referencesOfBody(body).map((ref) => ref.written)).toEqual(['@fig:coast']);
    expect(maskedMarkdown(body)).toHaveLength(body.length);
  });

  it('does not number a table above pipe-prefixed prose whose pipes sit in inline code', () => {
    expect(labelsOfBody('Table: Votes {#tbl:x}\n\n| The vote is `a | b` here |\n| --- |')).toEqual([]);
    expect(labelsOfBody('Table: Votes {#tbl:x}\n\n|\n|')).toEqual([]);
  });

  it('keeps URL masking inside its table cell on a real table row, respecting escaped pipes', () => {
    const table = (row: string): string => '| A | B |\n| --- | --- |\n' + row;
    const body = table('| https://example.org/a | @fig:map |');
    expect(maskedMarkdown(body)).toHaveLength(body.length);
    expect(referencesOfBody(body).map((ref) => [ref.written, ref.from])).toEqual([['@fig:map', body.indexOf('@fig:map')]]);
    // A missing target in the next cell is still read, so the unresolved check can report it.
    expect(referencesOfBody(table('| https://example.org/a | @fig:missing |')).map((ref) => ref.written)).toEqual(['@fig:missing']);
    // An escaped pipe stays in the cell: the URL mask runs across it and the next cell's reference is still read.
    const escaped = table('| https://example.org/a\\|b | @fig:map |');
    expect(referencesOfBody(escaped).map((ref) => ref.written)).toEqual(['@fig:map']);
    // Outside a table, a URL in prose still masks its whole destination.
    expect(referencesOfBody('See https://example.org/@fig:inside and @fig:ok.').map((ref) => ref.written)).toEqual(['@fig:ok']);
  });

  it('scans an ordinary link as a whole, so a pipe in its destination does not expose a reference', () => {
    const body = 'Open [the map](https://example.org/a|b/@fig:coast) and @fig:coast.';
    expect(maskedMarkdown(body)).toHaveLength(body.length);
    expect(referencesOfBody(body).map((ref) => ref.from)).toEqual([body.lastIndexOf('@fig:coast')]);
    // The same pipe on a table row still bounds its cell: the URL ends at the cell's pipe and the next cell is read.
    const row = '| A | B |\n| --- | --- |\n| https://example.org/a | @fig:coast |';
    expect(referencesOfBody(row).map((ref) => ref.written)).toEqual(['@fig:coast']);
  });

  it('consumes backslash-escaped parentheses in a URL destination', () => {
    const flat = 'See [x](https://example.org/a\\)b/@fig:coast) and @fig:coast.';
    expect(maskedMarkdown(flat)).toHaveLength(flat.length);
    expect(referencesOfBody(flat).map((ref) => ref.from)).toEqual([flat.lastIndexOf('@fig:coast')]);
    const nested = 'See [x](https://example.org/a(bar\\)baz/@fig:coast)) and @fig:coast.';
    expect(maskedMarkdown(nested)).toHaveLength(nested.length);
    expect(referencesOfBody(nested).map((ref) => ref.from)).toEqual([nested.lastIndexOf('@fig:coast')]);
    // A plain closing parenthesis still ends the destination, so a reference right after it is read.
    expect(referencesOfBody('See [x](https://example.org/a)@fig:after').map((ref) => ref.written)).toEqual(['@fig:after']);
  });

  it('does not let an escaped comment opener open an HTML comment', () => {
    const body = 'Write \\<!-- not a comment.\n\n## Scope {#clause:scope}\n\nSee @clause:scope.';
    expect(maskedMarkdown(body)).toHaveLength(body.length);
    expect(labelsOfBody(body).map((label) => label.name)).toEqual(['clause:scope']);
    expect(referencesOfBody(body).map((ref) => ref.written)).toEqual(['@clause:scope']);
    // A real comment opener still hides what it wraps.
    expect(referencesOfBody('<!-- @fig:hidden --> @fig:seen').map((ref) => ref.written)).toEqual(['@fig:seen']);
  });

  it('attaches a figure label after an https image destination without reading the URL as a reference', () => {
    const body = '![Map](https://example.org/map.png){#fig:map}\n\nSee @fig:map and ![other](https://example.org/@fig:inside){#fig:other}.';
    expect(labelsOfBody(body).map((label) => label.name)).toEqual(['fig:map', 'fig:other']);
    expect(referencesOfBody(body).map((ref) => ref.written)).toEqual(['@fig:map']);
  });

  it('does not attach a table caption across a code block to a table', () => {
    expect(labelsOfBody('Table: Votes {#tbl:x}\n\n```\ncode\n```\n\n| A |\n| - |\n| 1 |')).toEqual([]);
    expect(labelsOfBody('Table: Votes {#tbl:x}\n\n    code\n\n| A |\n| - |\n| 1 |')).toEqual([]);
    // A genuinely blank line between the caption and its table is still allowed.
    expect(labelsOfBody('Table: Votes {#tbl:x}\n\n| A |\n| - |\n| 1 |').map((label) => label.name)).toEqual(['tbl:x']);
  });

  it('keeps labels and references after a literal fence example', () => {
    // Four columns of indentation is an indented code block, not a fence: the example is masked and scanning goes on.
    const indented = 'Example:\n\n    ```\n    code\n\n## Scope {#clause:scope}\n\nSee @clause:scope and @fig:lamp.';
    expect(maskedMarkdown(indented)).toHaveLength(indented.length);
    expect(labelsOfBody(indented).map((label) => label.name)).toEqual(['clause:scope']);
    expect(referencesOfBody(indented).map((ref) => ref.written)).toEqual(['@clause:scope', '@fig:lamp']);
    // A backtick opener whose info string holds a backtick is not a fence either.
    const backtickInfo = 'Type\n\n```a`b\n\n## Scope {#clause:scope}\n\nSee @clause:scope and @fig:lamp.';
    expect(maskedMarkdown(backtickInfo)).toHaveLength(backtickInfo.length);
    expect(labelsOfBody(backtickInfo).map((label) => label.name)).toEqual(['clause:scope']);
    expect(referencesOfBody(backtickInfo).map((ref) => ref.written)).toEqual(['@clause:scope', '@fig:lamp']);
    // A closer indented by four columns does not close the fence: that line stays code.
    const closer = '```\n    ```\ncode\n```\n\n## Scope {#clause:scope}\n\nSee @clause:scope.';
    expect(labelsOfBody(closer).map((label) => label.name)).toEqual(['clause:scope']);
    expect(referencesOfBody(closer).map((ref) => ref.written)).toEqual(['@clause:scope']);
  });

  it('uses the same fence opener rule for an inline span’s block boundary', () => {
    const body = 'Open ``code\n```a`b\nhidden @fig:hidden`` end, see @fig:seen.';
    expect(maskedMarkdown(body)).toHaveLength(body.length);
    expect(referencesOfBody(body).map((ref) => ref.written)).toEqual(['@fig:seen']);
  });

  it('attaches a figure label after a destination with balanced or escaped parentheses', () => {
    for (const body of [
      '![Map](https://example.org/my(map).png){#fig:map}',
      '![Map](https://example.org/my(map).png "Map"){#fig:map}',
      '![Map](https://example.org/a\\)b.png){#fig:map}',
      '![Map](../assets/map(1).png){#fig:map}',
    ]) {
      expect(labelsOfBody(body).map((label) => label.name), body).toEqual(['fig:map']);
    }
    expect(referencesOfBody('![Map](https://example.org/@fig:inside(my).png){#fig:map}')).toEqual([]);
  });

  it('masks a fenced code block inside a blockquote, including where the quote ends', () => {
    const quoted = '> ~~~\n> @fig:inside\n> ~~~\n\nSee @fig:after.';
    expect(maskedMarkdown(quoted)).toHaveLength(quoted.length);
    expect(referencesOfBody(quoted).map((ref) => ref.written)).toEqual(['@fig:after']);
    // A quoted fence that is never closed ends with the quote: the next prose line is scanned again.
    const open = '> ~~~\n> @fig:inside\nSee @fig:after.';
    expect(referencesOfBody(open).map((ref) => ref.written)).toEqual(['@fig:after']);
    // A label after a quoted fence and a nested quoted fence both behave.
    const labelled = '> ```\n> @fig:inside\n> ```\n\n## Scope {#clause:scope}\n\nSee @clause:scope.';
    expect(labelsOfBody(labelled).map((label) => label.name)).toEqual(['clause:scope']);
    expect(referencesOfBody(labelled).map((ref) => ref.written)).toEqual(['@clause:scope']);
    const nested = '> > ~~~\n> > @fig:inside\n> > ~~~\n\nSee @fig:after.';
    expect(referencesOfBody(nested).map((ref) => ref.written)).toEqual(['@fig:after']);
  });

  it('masks a relative link destination while keeping link text, alt text and titles searchable', () => {
    const body = '[see @fig:text](../notes/@fig:dest.png "@fig:title") and @fig:outside.';
    expect(maskedMarkdown(body)).toHaveLength(body.length);
    expect(referencesOfBody(body).map((ref) => ref.written)).toEqual(['@fig:text', '@fig:title', '@fig:outside']);
    const image = '![see @fig:alt](../notes/@fig:dest.png "Cap"){#fig:map}\n\nSee @fig:map.';
    expect(labelsOfBody(image).map((label) => label.name)).toEqual(['fig:map']);
    expect(referencesOfBody(image).map((ref) => ref.written)).toEqual(['@fig:alt', '@fig:map']);
    // A link reference definition masks its destination and keeps its title.
    expect(referencesOfBody('[ref]: ../notes/@fig:dest.png "@fig:title"').map((ref) => ref.written)).toEqual(['@fig:title']);
    // An angle-bracket destination is masked whole.
    expect(referencesOfBody('[x](<../notes/@fig:dest.png>)')).toEqual([]);
  });

  it('keeps a heading label attached when its title or trailing text is inline code', () => {
    const codeTitle = '## `Scope` {#sec:scope}\n\nSee @sec:scope.';
    expect(labelsOfBody(codeTitle).map((label) => label.name)).toEqual(['sec:scope']);
    expect(referencesOfBody(codeTitle).map((ref) => ref.written)).toEqual(['@sec:scope']);
    // Trailing code after the label means the label does not close the heading line, so it is not a label.
    expect(labelsOfBody('## Title {#sec:scope} `code`')).toEqual([]);
    // A label written in code is still no label.
    expect(labelsOfBody('## `{#sec:inside}`')).toEqual([]);
  });

  it('masks indented code that follows a completed block, but not a paragraph continuation', () => {
    expect(referencesOfBody('## Scope {#clause:scope}\n    @fig:inside')).toEqual([]);
    expect(labelsOfBody('## Scope {#clause:scope}\n    @fig:inside').map((label) => label.name)).toEqual(['clause:scope']);
    expect(referencesOfBody('```\ncode\n```\n    @fig:inside')).toEqual([]);
    expect(referencesOfBody('---\n    @fig:inside')).toEqual([]);
    // A lazy paragraph continuation is still prose.
    expect(referencesOfBody('Prose\n    @fig:afterlabel').map((ref) => ref.written)).toEqual(['@fig:afterlabel']);
  });

  it('masks a fence opened on a list item line and ends an unclosed fence with its list item', () => {
    const fenced = '- ~~~~\n  @fig:inside\n  ~~~~\n\n## Scope {#clause:scope}\n\nSee @fig:outside.';
    expect(maskedMarkdown(fenced)).toHaveLength(fenced.length);
    expect(labelsOfBody(fenced).map((label) => label.name)).toEqual(['clause:scope']);
    expect(referencesOfBody(fenced).map((ref) => ref.written)).toEqual(['@fig:outside']);
    // The opener and closer are read relative to the list item's content column.
    const ordered = '1. ```\n   @fig:inside\n   ```\n\nSee @fig:outside.';
    expect(referencesOfBody(ordered).map((ref) => ref.written)).toEqual(['@fig:outside']);
    // An unclosed fence ends when its list item ends, so the heading and reference after it are scanned.
    const open = '- ~~~\n  @fig:inside\n\n## Scope {#clause:scope}\n\nSee @fig:outside.';
    expect(labelsOfBody(open).map((label) => label.name)).toEqual(['clause:scope']);
    expect(referencesOfBody(open).map((ref) => ref.written)).toEqual(['@fig:outside']);
  });

  it('masks a relative destination that starts on the line after ]( or a definition colon', () => {
    const link = '[see @fig:text](\n  ../notes/@fig:dest.png "Title @fig:title") and @fig:outside.';
    expect(maskedMarkdown(link)).toHaveLength(link.length);
    expect(referencesOfBody(link).map((ref) => ref.written)).toEqual(['@fig:text', '@fig:title', '@fig:outside']);
    const definition = '[ref]:\n  ../notes/@fig:dest.png "@fig:title"\n\nSee @fig:outside.';
    expect(referencesOfBody(definition).map((ref) => ref.written)).toEqual(['@fig:title', '@fig:outside']);
    // A plain destination on the next line leaves a reference after the link alone.
    expect(referencesOfBody('[x](\n  ../notes/plain.md) and @fig:outside.').map((ref) => ref.written)).toEqual(['@fig:outside']);
  });

  it('measures list fences and indentation in columns across tabs', () => {
    const body = '- ~~~~\n\t@fig:inside\n  ~~~~\n\n## Scope {#clause:scope}\n\nSee @fig:outside.';
    expect(maskedMarkdown(body)).toHaveLength(body.length);
    expect(labelsOfBody(body).map((label) => label.name)).toEqual(['clause:scope']);
    expect(referencesOfBody(body).map((ref) => ref.written)).toEqual(['@fig:outside']);
    // A tab after the list marker starts the item's content at the next four-column stop.
    const markerTab = '-\t~~~~\n\t@fig:inside\n\t~~~~\n\nSee @fig:outside.';
    expect(referencesOfBody(markerTab).map((ref) => ref.written)).toEqual(['@fig:outside']);
    // A tab after the quote marker before a list marker is container indentation, measured in columns.
    const quoted = '>\t- ~~~~\n>\t  @fig:inside\n>\t  ~~~~\n\n## Scope {#clause:scope}\n\nSee @fig:outside.';
    expect(labelsOfBody(quoted).map((label) => label.name)).toEqual(['clause:scope']);
    expect(referencesOfBody(quoted).map((ref) => ref.written)).toEqual(['@fig:outside']);
  });

  it('masks a quoted destination that starts on the continuation line', () => {
    const link = '> [see @fig:text](\n> ../notes/@fig:dest.png "Title @fig:title") and @fig:outside.';
    expect(maskedMarkdown(link)).toHaveLength(link.length);
    expect(referencesOfBody(link).map((ref) => ref.written)).toEqual(['@fig:text', '@fig:title', '@fig:outside']);
    const definition = '> [ref]:\n> ../notes/@fig:dest.png "@fig:title"\n\nSee @fig:outside.';
    expect(referencesOfBody(definition).map((ref) => ref.written)).toEqual(['@fig:title', '@fig:outside']);
    // A link opened inside a list-item blockquote keeps its destination across the continuation line.
    const inList = '- > [see @fig:dest](\n  > ../notes/@fig:dest.png) for @fig:dest.';
    expect(maskedMarkdown(inList)).toHaveLength(inList.length);
    expect(referencesOfBody(inList).map((ref) => ref.from)).toEqual([inList.indexOf('@fig:dest'), inList.lastIndexOf('@fig:dest')]);
    const inQuoteList = '> - [see @fig:dest](\n>   ../notes/@fig:dest.png) for @fig:dest.';
    expect(maskedMarkdown(inQuoteList)).toHaveLength(inQuoteList.length);
    expect(referencesOfBody(inQuoteList).map((ref) => ref.from)).toEqual([inQuoteList.indexOf('@fig:dest'), inQuoteList.lastIndexOf('@fig:dest')]);
  });

  it('masks a fence inside a list-item quote and in containers nested in source order', () => {
    const body = '- > ~~~~\n  > @fig:inside\n  > ~~~~\n\n## Scope {#clause:scope}\n\nSee @fig:outside.';
    expect(maskedMarkdown(body)).toHaveLength(body.length);
    expect(labelsOfBody(body).map((label) => label.name)).toEqual(['clause:scope']);
    expect(referencesOfBody(body).map((ref) => ref.written)).toEqual(['@fig:outside']);
    // Deeper nesting in source order: a quote, a list, then another quote.
    const nested = '> - > ~~~\n>   > @fig:inside\n>   > ~~~\n\nSee @fig:outside.';
    expect(referencesOfBody(nested).map((ref) => ref.written)).toEqual(['@fig:outside']);
    // An unclosed fence in a list-item quote ends when the quote ends.
    const open = '- > ~~~\n  > @fig:inside\n\nSee @fig:outside.';
    expect(referencesOfBody(open).map((ref) => ref.written)).toEqual(['@fig:outside']);
  });

  it('masks multiline link destinations inside ordered lists and tab-separated nested quotes', () => {
    const ordered = '1. > [see @fig:dest](\n   > ../notes/@fig:dest.png) for @fig:dest.';
    expect(maskedMarkdown(ordered)).toHaveLength(ordered.length);
    expect(referencesOfBody(ordered).map((ref) => ref.from)).toEqual([ordered.indexOf('@fig:dest'), ordered.lastIndexOf('@fig:dest')]);
    const tabs = '>\t> [see @fig:dest](\n>\t> ../notes/@fig:dest.png) for @fig:dest.';
    expect(maskedMarkdown(tabs)).toHaveLength(tabs.length);
    expect(referencesOfBody(tabs).map((ref) => ref.from)).toEqual([tabs.indexOf('@fig:dest'), tabs.lastIndexOf('@fig:dest')]);
  });

  it('keeps a figure label when its title ends in an HTTPS URL or its alt has brackets', () => {
    const titleUrl = '![Map](https://example.org/map.png "Map https://example.org/source"){#fig:map}\n\nSee @fig:map.';
    expect(labelsOfBody(titleUrl).map((label) => label.name)).toEqual(['fig:map']);
    expect(referencesOfBody(titleUrl).map((ref) => ref.written)).toEqual(['@fig:map']);
    // Nested brackets, an escaped bracket and a bracket inside inline code all belong to the alt text.
    for (const body of [
      '![Map [inset] view](https://example.org/map.png){#fig:map}',
      '![Map \\] view](https://example.org/map.png){#fig:map}',
      '![Map `]` view](https://example.org/map.png){#fig:map}',
    ]) {
      expect(labelsOfBody(body).map((label) => label.name), body).toEqual(['fig:map']);
    }
  });

  it('keeps the first reference of a footnote definition readable', () => {
    const body = '[^1]: @fig:map starts the note.\n\nSee @fig:map.';
    expect(referencesOfBody(body).map((ref) => ref.written)).toEqual(['@fig:map', '@fig:map']);
    expect(referencesOfBody(body).map((ref) => ref.line)).toEqual([1, 3]);
  });

  it('leaves the text of an unfinished multiline link readable', () => {
    const body = '[see @fig:map](\n@fig:map is ordinary prose.';
    expect(referencesOfBody(body).map((ref) => ref.written)).toEqual(['@fig:map', '@fig:map']);
    // A finished multiline link still masks its destination.
    const link = '[see @fig:map](\n  ../notes/@fig:map.md) and @fig:map.';
    expect(referencesOfBody(link).map((ref) => ref.from)).toEqual([link.indexOf('@fig:map'), link.lastIndexOf('@fig:map')]);
  });

  it('keeps a blank quoted line inside a fence in a quoted list', () => {
    const body = '> - ~~~\n>\n>   @fig:map\n>   ~~~\n\nSee @fig:map.';
    expect(maskedMarkdown(body)).toHaveLength(body.length);
    expect(referencesOfBody(body).map((ref) => ref.written)).toEqual(['@fig:map']);
  });

  it('consumes quoted continuation prefixes between a destination, its title and the closing parenthesis', () => {
    const titleNext = '> [map](../notes/@fig:map.md\n> "Map title")';
    expect(maskedMarkdown(titleNext)).toHaveLength(titleNext.length);
    expect(referencesOfBody(titleNext)).toEqual([]);
    const withProse = titleNext + ' and @fig:map.';
    expect(referencesOfBody(withProse).map((ref) => ref.from)).toEqual([withProse.indexOf('@fig:map', titleNext.length)]);
    // A bracketed prose line that is not a valid definition stays readable, while a valid definition masks its target.
    expect(referencesOfBody('[Note]: @fig:map shows the coastline.').map((ref) => ref.written)).toEqual(['@fig:map']);
    expect(referencesOfBody('[ref]: @fig:dest "@fig:title"').map((ref) => ref.written)).toEqual(['@fig:title']);
    expect(referencesOfBody('[ref]: <@fig:dest> trailing prose').map((ref) => ref.written)).toEqual(['@fig:dest']);
    expect(referencesOfBody('[ref]: <@fig:dest> "title"').map((ref) => ref.written)).toEqual([]);
  });

  it('allows a lazily continued paragraph for a link title and closing parenthesis', () => {
    const lazy = '> [map](../notes/@fig:map.md\n"Map title")';
    expect(maskedMarkdown(lazy)).toHaveLength(lazy.length);
    expect(referencesOfBody(lazy)).toEqual([]);
    const withProse = lazy + ' and @fig:map.';
    expect(referencesOfBody(withProse).map((ref) => ref.written)).toEqual(['@fig:map']);
    // A line that interrupts the paragraph is no lazy continuation, so the unfinished link leaves its text readable.
    expect(referencesOfBody('> [map](../notes/@fig:map.md\n## Heading\n"Map title")').map((ref) => ref.written)).toEqual(['@fig:map']);
  });

  it('treats a bracketed line whose tail holds inline code as prose and rejects a title across a blank quoted line', () => {
    expect(referencesOfBody('[Note]: @fig:map `example`').map((ref) => ref.written)).toEqual(['@fig:map']);
    const blank = '> [map](@fig:map "unfinished\n>\n> continued")';
    expect(referencesOfBody(blank).map((ref) => ref.written)).toEqual(['@fig:map']);
    // A title that continues on a quoted line without a blank one is still a title.
    const valid = '> [map](../notes/@fig:map.md "line one\n> line two") and @fig:map.';
    expect(referencesOfBody(valid).map((ref) => ref.written)).toEqual(['@fig:map']);
  });

  it('treats an ordered marker starting at 2 as paragraph text in a title, but one at 1 as a new block', () => {
    const two = '> [map](../notes/@fig:map.md "Title line\n> 2. second line") and @fig:map.';
    expect(maskedMarkdown(two)).toHaveLength(two.length);
    expect(referencesOfBody(two).map((ref) => ref.from)).toEqual([two.lastIndexOf('@fig:map')]);
    const one = '> [map](../notes/@fig:map.md "Title line\n> 1. second line") and @fig:map.';
    // A line starting at 1. interrupts the paragraph, so the unfinished link leaves its destination readable.
    expect(referencesOfBody(one).map((ref) => ref.from)).toEqual([one.indexOf('@fig:map'), one.lastIndexOf('@fig:map')]);
  });

  it('keeps a link readable when a heading or a trailing backslash interrupts its unfinished title', () => {
    const heading = '## Heading [map](../notes/@fig:map.md\n"Map title") and @fig:map.';
    expect(referencesOfBody(heading).map((ref) => ref.from)).toEqual([heading.indexOf('@fig:map'), heading.lastIndexOf('@fig:map')]);
    const backslash = '[map](@fig:map "unfinished\\\n## Heading\n") and @fig:map.';
    expect(referencesOfBody(backslash).map((ref) => ref.from)).toEqual([backslash.indexOf('@fig:map'), backslash.lastIndexOf('@fig:map')]);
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

  it('still reports references after a literal comment opener in inline code', () => {
    const drafts = scan([{ id: 'one', title: 'One', body: 'Type `<!--` here.\n\nSee @fig:missing.' }]);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]?.messageRef?.values).toEqual({ reference: '@fig:missing', sceneTitle: 'One' });
  });

  it('does not count pipe-led prose as the table a caption label stands on', () => {
    const prose = scan([{ id: 'one', title: 'One', body: 'Table: Votes {#tbl:x}\n\n| pipe-led prose\n\nSee @tbl:x.' }]);
    expect(prose).toHaveLength(1);
    expect(prose[0]?.messageRef?.values).toEqual({ reference: '@tbl:x', sceneTitle: 'One' });
    expect(scan([{ id: 'one', title: 'One', body: 'Table: Votes {#tbl:x}\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\nSee @tbl:x.' }])).toEqual([]);
  });

  it('warns about a missing reference that opens an image alt text, and not about one that resolves', () => {
    const missing = scan([{ id: 'one', title: 'One', body: '![@fig:missing](../assets/a.png "Cap")' }]);
    expect(missing).toHaveLength(1);
    expect(missing[0]?.messageRef?.values).toEqual({ reference: '@fig:missing', sceneTitle: 'One' });
    expect(
      scan([
        { id: 'one', title: 'One', body: '![@fig:lamp](../assets/a.png "Cap")' },
        { id: 'two', title: 'Two', body: '![lamp](../assets/b.png "Lamp"){#fig:lamp}' },
      ]),
    ).toEqual([]);
  });
});
