/**
 * §5's dialect contract: the `DialectNotice[]` a load produces for the blocks a save will re-spell,
 * kept apart from `LossWarning` ("you lost something") because a notice says nothing was lost. An
 * HTML entity (`&amp;`) forced the split: remark-parse decodes it before any handler runs, so it is
 * visible only as a spelling change.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { unified } from 'unified';
import remarkGfm from 'remark-gfm';
import remarkStringify from 'remark-stringify';
import { fromProseMirror } from '@handlewithcare/remark-prosemirror';
import type { Root as MdastRoot } from 'mdast';
import { CORPUS } from '@caotang/editor-audit';
import remarkParse from 'remark-parse';

import {
  CANONICAL_STRINGIFY_OPTIONS,
  DEGRADE_MDAST_TYPES,
  EXACT_CLASS_MDAST_TYPES,
  SAVE_STRINGIFY_OPTIONS,
  createSerializeHandlers,
  parse,
  parseWithDiagnostics,
  caotangSchema,
  serialize,
} from '../src/index.js';
// Internal to the module, so read from it rather than from the package entry point.
import { toSaveTree } from '../src/save-tree.js';
import {
  RECORDED_STRINGIFY_OPTIONS,
  ownTextsByPrefix,
  ownTextsRecorded,
  parseSideOwnTexts,
  renderSaveRecorded,
  saveSideOwnTexts,
} from '../src/dialect.js';
import { compiledBlockSpan } from '../src/handlers.js';
import type * as EditorHandlers from '../src/handlers.js';
import type { OwnTexts, Rendered } from '../src/dialect.js';
import type { DialectNotice, LossWarning } from '../src/index.js';

const corpusInput = (name: string): string => {
  const entry = CORPUS.find((candidate) => candidate.name === name);
  if (!entry) throw new Error(`no §13 corpus entry named ${name}`);
  return entry.input;
};

const ENTITY = corpusInput('entity');
const TABLE = corpusInput('table-gfm');
const IMAGE_REF = corpusInput('image-reference');
const LINK_REF = corpusInput('link-reference');
const TASK_ITEM = corpusInput('list-task-item');

/** `code:mdastType` per warning, the form a banner groups by. */
const codes = (warnings: LossWarning[]): string[] =>
  warnings.map((w) => `${w.code}:${w.mdastType}`);

const spellings = (notices: DialectNotice[]): Array<[string, string]> =>
  notices.map((n) => [n.source, n.canonical]);

/** The bytes a save writes, without the separator every saved file ends with. */
const saved = async (body: string): Promise<string> =>
  serialize(await parse(body)).replace(/\n+$/, '');

/** The PM offset at which each top-level block ends: `dialect.ts`'s computation, written out again so it is checked. */
const blockEnds = (doc: Awaited<ReturnType<typeof parse>>): number[] => {
  const ends: number[] = [];
  let offset = 0;
  doc.forEach((node) => {
    offset += node.nodeSize;
    ends.push(offset);
  });
  return ends;
};

/** The save's chain and plain handler table, built here rather than imported. */
const saveChain = unified()
  .use(remarkGfm)
  .use(remarkStringify, SAVE_STRINGIFY_OPTIONS)
  .freeze();
const plainHandlers = createSerializeHandlers();

/** One PM document through the plain save path. */
const renderPlain = (pm: Parameters<typeof fromProseMirror>[0]): Rendered => {
  const t = fromProseMirror(pm, {
    schema: caotangSchema,
    nodeHandlers: plainHandlers as never,
    markHandlers: plainHandlers as never,
  }) as MdastRoot;
  return { text: String(saveChain.stringify(t as never)), children: t.children };
};

/** `sniffDialect` over `body` with `compiledBlockSpan` replaced by `span`, and what it warned. */
const sniffWithSpan = async (
  span: (node: { type: string }, actual: (node: never) => number) => number,
  body: string,
): Promise<{ notices: DialectNotice[]; warned: string[] }> => {
  const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    vi.resetModules();
    vi.doMock('../src/handlers.js', async (importOriginal) => {
      const actual = await importOriginal<typeof EditorHandlers>();
      return { ...actual, compiledBlockSpan: (node: { type: string }) => span(node, actual.compiledBlockSpan as never) };
    });
    const { sniffDialect } = await import('../src/dialect.js');
    const tree = unified().use(remarkParse).use(remarkGfm).parse(body) as MdastRoot;
    const doc = await parse(body);
    const notices = sniffDialect(body, tree, doc, []);
    return { notices, warned: warned.mock.calls.map((call) => String(call[0])) };
  } finally {
    vi.doUnmock('../src/handlers.js');
    vi.resetModules();
    warned.mockRestore();
  }
};

/** A long manuscript in Caotang's own dialect, so a correct sniffer reports nothing for it. */
const longManuscript = (blocks: number): string => {
  const parts: string[] = [];
  for (let i = 0; i < blocks; i++) {
    switch (i % 8) {
      case 0:
        parts.push(`## Chapter ${i / 8 + 1}`);
        break;
      case 1:
        parts.push(`- item one for chapter ${i}\n- item two for chapter ${i}`);
        break;
      case 2:
        parts.push('***');
        break;
      case 3:
        parts.push(`> A quoted line number ${i} in the manuscript.`);
        break;
      case 4:
        parts.push('1. first\n2. second');
        break;
      default:
        parts.push(
          `A paragraph of ordinary prose, number ${i}, written the way a writer writes it.`,
        );
    }
    parts.push('');
  }
  return parts.join('\n');
};

/** The same in a foreign dialect (`*` bullets, setext headings), so every list and heading has a notice to attribute. */
const longForeignManuscript = (blocks: number): string => {
  const parts: string[] = [];
  for (let i = 0; i < blocks; i++) {
    if (i % 4 === 0) parts.push(`* item one for chapter ${i}\n* item two for chapter ${i}`);
    else if (i % 4 === 1) parts.push(`Chapter ${i}\n=========\n`);
    else if (i % 4 === 2) parts.push(`+ a plus-marked item ${i}`);
    else parts.push(`Ordinary prose for block ${i}, written the way a writer writes it.`);
    parts.push('');
  }
  return parts.join('\n');
};

/**
 * The two derivations over a real load. The recorded half calls the functions `sniffDialect` calls;
 * only the prefix half, the oracle, is built here, since an oracle must not call the code under test.
 */
const bothDerivations = async (
  body: string,
): Promise<{
  count: number;
  save: { recorded: OwnTexts; byPrefix: OwnTexts };
  parse: { recorded: OwnTexts; byPrefix: OwnTexts };
}> => {
  const doc = await parse(body);
  const tree = unified().use(remarkParse).use(remarkGfm).parse(body) as MdastRoot;
  const blocks = tree.children;
  const ends = blockEnds(doc);
  const count = Math.min(blocks.length, ends.length);
  // The save tree a prefix is rendered with is the shared one, so a reference link's own spelling is what each side compares.
  const savePrefix = (n: number): Rendered => {
    const t = toSaveTree(caotangSchema.topNodeType.create(doc.attrs, doc.content.cut(0, ends[n - 1]!)) as never, {
      definitions: false,
    }) as MdastRoot;
    return { text: String(saveChain.stringify(t as never)), children: t.children };
  };
  const parsePrefix = (n: number): Rendered => ({
    text:
      n === 0
        ? ''
        : String(saveChain.stringify({ type: 'root', children: blocks.slice(0, n) } as never)),
    children: blocks.slice(0, n),
  });
  return {
    count,
    save: {
      recorded: saveSideOwnTexts(doc, ends, count),
      byPrefix: ownTextsByPrefix(count, savePrefix),
    },
    parse: {
      recorded: parseSideOwnTexts(count, blocks),
      byPrefix: ownTextsByPrefix(count, parsePrefix),
    },
  };
};

describe('§5 dialect contract — the entity is a notice, not a loss', () => {
  it('is counted as a dialect notice, with both spellings, and is not a loss', async () => {
    const { dialect, warnings } = await parseWithDiagnostics(ENTITY);
    // One notice: the fixture is one paragraph.
    expect(dialect).toHaveLength(1);
    expect(spellings(dialect)).toEqual([['&amp; stays literal', '& stays literal']]);
    expect(dialect[0]!.mdastType).toBe('paragraph');
    expect(dialect[0]!.position).toEqual({ line: 1, column: 1 });
    // Nothing was lost: the `&` is still in the document, only its spelling changed.
    expect(warnings).toEqual([]);
    const doc = await parse(ENTITY);
    expect(doc.textBetween(0, doc.content.size)).toBe('& stays literal');
  });

  it('counts a block once however many things inside it are re-spelled', async () => {
    // One notice per block, however many things inside it re-spell.
    const { dialect } = await parseWithDiagnostics('- a *b* &amp; c\n');
    expect(dialect).toHaveLength(1);
    expect(spellings(dialect)).toEqual([['- a *b* &amp; c', '- a _b_ & c']]);
  });

  it('counts a canonical sibling block as canonical, even next to a foreign one', async () => {
    // A list that saves byte-identically beside a re-spelled paragraph is not counted.
    const { dialect } = await parseWithDiagnostics('*em* &amp; c\n\n- d\n');
    expect(spellings(dialect)).toEqual([['*em* &amp; c', '_em_ & c']]);
  });

  it('a document already in Caotang\'s dialect reports nothing', async () => {
    // The false-positive guard: a canonical document reports nothing.
    const { dialect } = await parseWithDiagnostics(
      '& plain\n\n- item\n\n# Title\n\n_em_ and **strong**\n',
    );
    expect(dialect).toEqual([]);
  });
});

describe('the dialect channel and the loss channel do not overlap', () => {
  it('a genuine `lossy-attribute` is a loss and not a dialect notice', async () => {
    // A reference whose label carries a mark expands and says so; it is not also a notice.
    const { dialect, warnings } = await parseWithDiagnostics('see [*em*][d]\n\n[d]: https://e.com\n');
    expect(codes(warnings)).toEqual(['lossy-attribute:linkReference']);
    expect(dialect).toEqual([]);
  });

  it('a reference that keeps its spelling is neither a loss nor a re-spelling', async () => {
    for (const body of [IMAGE_REF, LINK_REF]) {
      const { dialect, warnings } = await parseWithDiagnostics(body);
      expect(warnings, body).toEqual([]);
      expect(dialect, body).toEqual([]);
    }
  });

  it('a task item\'s dropped checkbox is a loss, not a re-spelling', async () => {
    // The block re-spells (`- [x] done` → `- done`), but what the writer needs to know is that the ticks are gone.
    const { dialect, warnings } = await parseWithDiagnostics(TASK_ITEM);
    expect(codes(warnings)).toEqual(['lossy-attribute:listItem', 'lossy-attribute:listItem']);
    expect(dialect).toEqual([]);
  });

  it('a degrade and a foreign spelling in one document are each counted once, in their own channel', async () => {
    // One document that needs both banners: a setext heading (spelling) and a table (loss).
    const { dialect, warnings } = await parseWithDiagnostics(
      ['Setext', '=====', '', '| a | b |', '| --- | --- |', '| 1 | 2 |'].join('\n'),
    );
    expect(codes(warnings)).toEqual(['lossy-structure:table']);
    expect(spellings(dialect)).toEqual([['Setext\n=====', '# Setext']]);
  });

  it('a table is not re-spelled, even though its bytes change', async () => {
    // The table is a spelling change too, but it is reported once, as the loss.
    expect((await parseWithDiagnostics(TABLE)).dialect).toEqual([]);
  });
});

/**
 * The parse tree's blocks and the compiled document's are paired by each block's compiled span: a
 * table compiles to a paragraph per row and a definition to none, so pairing by index compares later
 * blocks with the wrong bytes. The corpus cannot show it, since each entry is one construct.
 */
describe('§5 dialect contract — the parse blocks and the compiled blocks are paired', () => {
  it('does not report a canonical paragraph that follows a table', async () => {
    // The paragraph after a table is the document's third block; by index it would meet the table's second row.
    const { dialect } = await parseWithDiagnostics(
      ['| a | b |', '| --- | --- |', '| 1 | 2 |', '', 'Plain canonical paragraph.'].join('\n'),
    );
    expect(dialect).toEqual([]);
  });

  it('reports a foreign paragraph after a table with its own canonical form', async () => {
    // The notice carries this paragraph's canonical form, not a table row's.
    const { dialect } = await parseWithDiagnostics(
      ['| a | b |', '| --- | --- |', '| 1 | 2 |', '', '&amp; stays literal'].join('\n'),
    );
    expect(spellings(dialect)).toEqual([['&amp; stays literal', '& stays literal']]);
  });

  it('reports a foreign paragraph that follows a link definition', async () => {
    // A definition compiles to no block, so by index the paragraph after it would never be reached.
    const { dialect } = await parseWithDiagnostics(
      ['[ref]: http://example.com', '', '&amp; stays literal'].join('\n'),
    );
    expect(spellings(dialect)).toEqual([['&amp; stays literal', '& stays literal']]);
  });

  it('the span rule accounts for every compiled block of every corpus document', async () => {
    // The span rule against the compiled document, over the whole corpus: a wrong span makes the sniffer refuse.
    const mismatched: string[] = [];
    for (const entry of CORPUS) {
      const tree = unified().use(remarkParse).use(remarkGfm).parse(entry.input) as MdastRoot;
    // Bodies with no blocks, or only definitions, load as one empty paragraph and have nothing to account for.
      if (tree.children.length === 0) continue;
      if (tree.children.every((child) => child.type === 'definition')) continue;
      const doc = await parse(entry.input);
      const spans = tree.children.reduce((total, child) => total + compiledBlockSpan(child), 0);
      if (spans !== doc.childCount) {
        mismatched.push(`${entry.name}: rule says ${spans}, document has ${doc.childCount}`);
      }
    }
    expect(mismatched).toEqual([]);
  });

  it('every block that compiles to zero blocks is a block the comparison skips', () => {
    // A zero span is safe only for a type the comparison skips; any other would stall the compiled index.
    const offenders: string[] = [];
    for (const entry of CORPUS) {
      const tree = unified().use(remarkParse).use(remarkGfm).parse(entry.input) as MdastRoot;
      for (const child of tree.children) {
        if (
          compiledBlockSpan(child) === 0 &&
          !(DEGRADE_MDAST_TYPES as readonly string[]).includes(child.type)
        ) {
          offenders.push(`${entry.name}: ${child.type}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('refuses a document whose per-block spans mispair, even when the totals add up — and says so', async () => {
    // Two offsetting errors keep the totals equal; the per-block rule catches the paragraph's zero span.
    const { notices, warned } = await sniffWithSpan((node, actual) => {
      if (node.type === 'paragraph') return 0;
      if (node.type === 'heading') return 2;
      return actual(node as never);
    }, ['# T', '', '&amp; stays literal', ''].join('\n'));
    expect(notices).toEqual([]);
    expect(warned.length, 'the refusal is silent').toBeGreaterThan(0);
  });

  it('refuses a document whose span total does not add up, and names the disagreement rather than a zero', async () => {
    // One over-claimed span and no zero anywhere: the aggregate half of the refusal, by its own message.
    const { notices, warned } = await sniffWithSpan(
      (node, actual) => (node.type === 'paragraph' ? 2 : actual(node as never)),
      'A single paragraph.\n',
    );
    expect(notices).toEqual([]);
    expect(warned.length, 'the refusal is silent').toBeGreaterThan(0);
    const message = warned.join('\n');
    expect(message).toMatch(/the parse blocks claim 2 compiled blocks and the document has 1/);
    expect(message).not.toMatch(/compiles to zero blocks/);
  });
});

describe('§5 dialect contract — what a save writes, and who writes it', () => {
  it('counts a loose list, and its canonical form is what the save actually writes', async () => {
    // A loose list keeps its `-` markers; `fromPmNode('list')` pins `spread: false`, so a save writes it tight.
    const { dialect, warnings } = await parseWithDiagnostics(corpusInput('list-loose'));
    expect(dialect).toHaveLength(1);
    expect(dialect[0]!.cause).toBe('list-spread');
    expect(spellings(dialect)).toEqual([['- one\n\n- two', '- one\n- two']]);
    // Not a loss: both items and both words survive.
    expect(warnings).toEqual([]);
    // `canonical` is byte-equal to what a save writes, not the parse tree's rendering.
    expect(dialect[0]!.canonical).toBe(await saved(corpusInput('list-loose')));
  });

  it('counts a tight nested list gaining a blank line, and attributes it to the item, not the option', async () => {
    // The opposite direction: a tight nested list gains a blank line, so `cause` must tell the two apart.
    const { dialect } = await parseWithDiagnostics(corpusInput('list-nested-3-level'));
    expect(dialect).toHaveLength(1);
    expect(dialect[0]!.cause).toBe('list-item-spread');
    expect(spellings(dialect)).toEqual([
      [
        '- level one\n  - level two\n    - level three',
        '- level one\n\n  - level two\n\n    - level three',
      ],
    ]);
    expect(dialect[0]!.canonical).toBe(await saved(corpusInput('list-nested-3-level')));
  });

  it('attributes each cause to a handler field that exists in the source', async () => {
    // A `cause` is a claim about this repository's handlers, so it is checked against their source.
    const source = readFileSync(resolve(__dirname, '../src', 'handlers.ts'), 'utf8');
    // `list` → `list-spread`: both list factories pin `spread: false`.
    expect(source).toMatch(
      /bullet_list: fromPmNode\('list', \(\) => \(\{ ordered: false, spread: false \}\)\)/,
    );
    expect(source).toMatch(/ordered_list: fromPmNode\('list', \(node\) => \(\{[\s\S]{0,200}?spread: false/);
    // `listItem` → `list-item-spread`: the factory takes no options, so it cannot carry a `spread`.
    expect(source).toMatch(/list_item: fromPmNode\('listItem'\)/);
    // The control: a factory that did take options must not match the pattern above.
    expect("list_item: fromPmNode('listItem', (node) => ({ spread: false }))").not.toMatch(
      /list_item: fromPmNode\('listItem'\)/,
    );
  });

  it('`listItemIndent` is not the cause of the nested blank line, in any setting', async () => {
    // `listItemIndent` is not why a nested list gains a blank line: it appears with the key absent.
    const { doc } = await parseWithDiagnostics(corpusInput('list-nested-3-level'));
    const tree = fromProseMirror(doc, {
      schema: caotangSchema,
      nodeHandlers: createSerializeHandlers() as never,
      markHandlers: createSerializeHandlers() as never,
    }) as MdastRoot;
    const withOption = (options: Record<string, unknown>): string =>
      String(
        unified()
          .use(remarkGfm)
          .use(remarkStringify, { ...CANONICAL_STRINGIFY_OPTIONS, ...options } as never)
          .stringify(tree as never)
          .replace(/\n+$/, ''),
      );
    const absent = withOption({});
    expect(absent).toContain('\n\n  - level two');
    // Non-vacuity: the option does change the indentation.
    const tabbed = withOption({ listItemIndent: 'tab' });
    expect(tabbed).not.toBe(absent);
    expect(tabbed.replace(/ +/g, ' ')).toContain('\n\n - level two');
    expect(tabbed).toContain('\n\n');
    expect(withOption({ listItemIndent: 'one' })).toBe(absent);
  });

  it('keeps a loss out of this channel even though the save-path comparison sees its bytes change', async () => {
    // A merged nested emphasis changes the bytes on the save path, but it is a loss, so it stays out of this channel.
    const body = corpusInput('strike-in-emphasis');
    const { dialect, warnings } = await parseWithDiagnostics(body);
    expect(codes(warnings)).toEqual(['lossy-structure:emphasis']);
    expect(dialect).toEqual([]);
    // Non-vacuity: the bytes really do change, and it is the save's doing.
    expect(await saved(body)).not.toBe(body.replace(/\n+$/, ''));
    expect(await saved(body)).toBe('_gone and struck together_');
  });

  it('tells the writer which mechanism wrote it — `detail` is the sentence, and it is pinned', async () => {
    // `detail` is the sentence a writer reads, so each cause's sentence is pinned and told apart from the others.
    const entity = (await parseWithDiagnostics(ENTITY)).dialect[0]!;
    const loose = (await parseWithDiagnostics(corpusInput('list-loose'))).dialect[0]!;
    const nested = (
      await parseWithDiagnostics(corpusInput('list-nested-3-level'))
    ).dialect[0]!;

    // Three different causes, so the sentences below differ by construction.
    expect([entity.cause, loose.cause, nested.cause]).toEqual([
      'parse-side',
      'list-spread',
      'list-item-spread',
    ]);

    // Each names its own mechanism; the negative halves fire on a swap.
    expect(loose.detail).toContain('writes every list tight');
    expect(loose.detail).not.toContain('nested list');
    expect(nested.detail).toContain('blank line before a nested list');
    expect(nested.detail).not.toContain('tight');
    expect(entity.detail).toContain('canonical dialect');
    expect(entity.detail).not.toContain('list');

    const sentences = [entity.detail, loose.detail, nested.detail];
    expect(new Set(sentences).size).toBe(3);

    // The fourth, `save-side`, is unreachable from the corpus (the sweep below pins that), so it is not asserted here.
  });
});

describe('§5 dialect contract — the rule is a comparison, not a list', () => {
  it('catches a construct no table of foreign dialects would list', async () => {
    // A decimal character reference that no list of foreign constructs would name.
    expect(spellings((await parseWithDiagnostics('caf&#233;\n')).dialect)).toEqual([
      ['caf&#233;', 'café'],
    ]);
  });

  it('does not report a backslash escape that is already canonical', async () => {
    // `a \* b` round-trips byte-for-byte, so a rule keyed on a backslash would be wrong.
    const body = 'a \\* b\n';
    expect((await parseWithDiagnostics(body)).dialect).toEqual([]);
    expect(await saved(body)).toBe('a \\* b');
  });

  it('reports the line-break style, because the channel renders with the save\'s chain', async () => {
    // The sniffer renders with the save's chain: the two-space break is canonical, the backslash form is reported.
    const backslash = corpusInput('hard-break-backslash');
    const twoSpace = corpusInput('hard-break-two-space');
    expect(await saved(twoSpace)).toBe(twoSpace.replace(/\n+$/, ''));
    expect((await parseWithDiagnostics(twoSpace)).dialect).toEqual([]);
    expect((await parseWithDiagnostics(backslash)).dialect).toHaveLength(1);
    expect((await saved(backslash))).not.toBe(backslash.replace(/\n+$/, ''));
  });

  it('carries §5\'s five values and §3.3\'s break override — the constant, asserted', async () => {
    // The contents of the shared object; the next test asserts that both call sites name it.
    expect(SAVE_STRINGIFY_OPTIONS).toMatchObject(CANONICAL_STRINGIFY_OPTIONS);
    expect(typeof SAVE_STRINGIFY_OPTIONS.handlers.break).toBe('function');
    expect(SAVE_STRINGIFY_OPTIONS.handlers.break()).toBe('  \n');
  });

  it('names the one object at both call sites, so a second definition cannot appear', () => {
    // A second literal copy of the options is invisible to every behavioural test, so the source is
    // read: every chain in both files names the shared object, or the recorded one derived from it
    // (whose contents the next test checks). The pattern matches the call, not the word.
    for (const file of ['dialect.ts', 'pipeline.ts']) {
      const source = readFileSync(resolve(__dirname, '../src', file), 'utf8');
      const chains = source.match(/remarkStringify,/g) ?? [];
    // Non-zero, or a file that stopped rendering would pass vacuously.
      expect(chains.length, `${file} renders with no chain at all`).toBeGreaterThan(0);
      expect(source, `${file} does not render with the shared options`).toMatch(
        /remarkStringify,\s*(SAVE_STRINGIFY_OPTIONS|RECORDED_STRINGIFY_OPTIONS)/,
      );
      expect(
        chains.length,
        `${file} has a chain that does not name the shared options`,
      ).toBe(
        (source.match(/remarkStringify,\s*(SAVE_STRINGIFY_OPTIONS|RECORDED_STRINGIFY_OPTIONS)/g) ?? [])
          .length,
      );
    }
    // The control: a bare mention is not a call site.
    expect('// SAVE_STRINGIFY_OPTIONS is shared with `dialect.ts`.').not.toMatch(
      /remarkStringify,\s*(SAVE_STRINGIFY_OPTIONS|RECORDED_STRINGIFY_OPTIONS)/,
    );
    // And the second allowed name is a name, not a wildcard.
    expect('unified().use(remarkStringify, { bullet: \'-\' })').not.toMatch(
      /remarkStringify,\s*(SAVE_STRINGIFY_OPTIONS|RECORDED_STRINGIFY_OPTIONS)/,
    );
  });

  it('builds the save chain once, not on every save', () => {
    // `serialize` runs on every keystroke, and a fresh chain per call cost 17.5 % of it. That is
    // invisible in the output, so the source is read.
    const source = readFileSync(resolve(__dirname, '../src', 'pipeline.ts'), 'utf8');
    const start = source.indexOf('export const serialize');
    expect(start, 'pipeline.ts has no serialize').toBeGreaterThan(-1);
    // The end of the slice is guarded: a -1 would slice almost the whole file.
    const end = source.indexOf('\n};', start);
    expect(end, 'serialize has no column-0 closer — the slice bound moved').toBeGreaterThan(start);
    const body = source.slice(start, end);
    // The slice is the whole of `serialize`, or the `not.toMatch` assertions below pass vacuously.
    expect(body, 'the slice is not the whole serialize body').toContain('SAVE_CHAIN.stringify');
    // The two things `serialize` used to build per call.
    expect(body, 'serialize builds a chain per call').not.toMatch(/unified\(/);
    expect(body, 'serialize builds a handler table per call').not.toMatch(/createSerializeHandlers\(/);
    // And the module builds them once, at the top level.
    expect(source, 'pipeline.ts has no module-level save chain').toMatch(
      /^const SAVE_CHAIN = unified\(\)/m,
    );
    // The handler table moved with the save tree, which `serialize` and the dialect sniffer both render through.
    const saveTree = readFileSync(resolve(__dirname, '../src', 'save-tree.ts'), 'utf8');
    expect(saveTree, 'save-tree.ts has no module-level save handlers').toMatch(
      /^const SAVE_HANDLERS = createSerializeHandlers\(\)/m,
    );
    expect(body, 'serialize does not render through the shared save tree').toContain('toSaveTree(pm)');
  });

  it('derives the recorded chain\'s options from the shared object and adds nothing else', () => {
    // The derived options are the shared ones, key by key, plus `join` by name.
    const derived = RECORDED_STRINGIFY_OPTIONS as Record<string, unknown>;
    const shared = SAVE_STRINGIFY_OPTIONS as unknown as Record<string, unknown>;
    expect(Object.keys(derived).sort()).toEqual([...Object.keys(shared), 'join'].sort());
    for (const key of Object.keys(shared)) {
      expect(derived[key], `${key} differs on the recorded chain`).toEqual(shared[key]);
    }
    expect(SAVE_STRINGIFY_OPTIONS.handlers.break()).toBe('  \n');
    // The hook is one rule, and it changes no separator (`undefined` lets `joinDefaults` decide).
    expect(derived.join).toHaveLength(1);
    // `toHaveLength(1)` counts the rules and calls none, so the claim is checked end to end: the
    // recorded chain renders what the save chain renders.
    const MULTI_BLOCK = '# Title\n\nOne paragraph.\n\n- a\n- b\n\n> quoted\n';
    const root = unified().use(remarkParse).use(remarkGfm).parse(MULTI_BLOCK) as MdastRoot;
    const throughSave = unified()
      .use(remarkGfm)
      .use(remarkStringify, SAVE_STRINGIFY_OPTIONS)
      .stringify(root);
    const throughRecorder = unified()
      .use(remarkGfm)
      .use(remarkStringify, RECORDED_STRINGIFY_OPTIONS)
      .stringify(root);
    expect(throughRecorder.replace(/\n+$/, '')).toBe(throughSave.replace(/\n+$/, ''));
  });

  it('measures the whole §13 corpus, in both directions', async () => {
    // The sweep: whether a save changes the bytes, and whether that change is a dialect notice.
    const noisyDespiteNoChange: string[] = [];
    const changedButNotCounted: string[] = [];
    let fired = 0;

    for (const entry of CORPUS) {
      const { doc, dialect } = await parseWithDiagnostics(entry.input);
      const changes = serialize(doc).replace(/\n+$/, '') !== entry.input.replace(/\n+$/, '');
      if (dialect.length > 0) fired++;
      if (dialect.length > 0 && !changes) noisyDespiteNoChange.push(entry.name);
      if (changes && dialect.length === 0) changedButNotCounted.push(entry.name);
    }

    // Not vacuous: the channel fires across the corpus.
    expect(fired).toBeGreaterThan(5);
    // No false positive: a document whose bytes are already ours is never reported.
    expect(noisyDespiteNoChange).toEqual([]);
    // Every entry whose bytes change without a notice is a loss `LossWarning` already reports. A new
    // name here is an undeclared change; removing one is a fix.
    expect(changedButNotCounted.sort()).toEqual(
      [
        // The degrade class, which `LossWarning` already reports.
        'html-raw-block',
        'html-raw-inline',
        // (`image-reference` and `link-reference` keep their spelling: source-provenance.ts.)
        'list-task-item',
        'table-gfm',
        // (`footnote-reference` left with #270: footnotes are exact.)
        // The structural loss: a nested emphasis merging into its parent, which the save path sees and `LossWarning` reports.
        'strike-in-emphasis',
      ].sort(),
    );
    // The loose and nested lists are notices now, not unexplained changes.
    expect(changedButNotCounted).not.toContain('list-loose');
    expect(changedButNotCounted).not.toContain('obsidian-blank-line-list');
    expect(changedButNotCounted).not.toContain('list-nested-3-level');
  });

  it('places every loss, because the skip that keeps them out of this channel needs a position', async () => {
    // A warning with no position cannot suppress a notice, so every corpus warning must be placed.
    const unplaced: string[] = [];
    for (const entry of CORPUS) {
      const { warnings } = await parseWithDiagnostics(entry.input);
      if (warnings.some((w) => w.position === undefined)) unplaced.push(entry.name);
    }
    expect(unplaced).toEqual([]);
  });

  it('never falls back to an unattributed `save-side` cause across the corpus', async () => {
    // The unattributed fallback exists so an unknown change is visible; the corpus never reaches it.
    let reported = 0;
    const unattributed: string[] = [];
    for (const entry of CORPUS) {
      const { dialect } = await parseWithDiagnostics(entry.input);
      for (const notice of dialect) {
        reported++;
        if (notice.cause === 'save-side') unattributed.push(entry.name);
      }
    }
    expect(reported).toBeGreaterThan(15);
    expect(unattributed).toEqual([]);
  });

  it('reads the degrade list from the handler table, so a new degrade cannot land in both channels', async () => {
    // The skip rule reads `DEGRADE_MDAST_TYPES`; a non-trivial list keeps that from being a no-op.
    expect(DEGRADE_MDAST_TYPES.length).toBeGreaterThan(4);
    expect([...EXACT_CLASS_MDAST_TYPES]).toContain('listItem');
  });
});

/**
 * The two 400-block fixtures' own budget, never `vitest.config.ts`'s default. They assert agreement
 * and a render count, not wall clock, but deliberately run the O(n²) prefix path: measured up to
 * 17 244 ms under load and 6 112 ms idle, so 30 s clears them and still fails a hang.
 */
const LONG_FIXTURE_TIMEOUT = 30_000;

describe('§5 dialect contract — the cost of counting', () => {
  it('produces the same per-block text as the prefix algorithm, over the whole corpus', async () => {
    // The recorder against the prefix algorithm, block for block, over every §13 entry.
    const disagree: string[] = [];
    for (const entry of CORPUS) {
      const { save, parse: parseSide } = await bothDerivations(entry.input);
    // Both sides are load-bearing: the save side decides what is reported, the parse side what it is called.
      for (const [side, pair] of [
        ['save', save],
        ['parse', parseSide],
      ] as const) {
        // `via` first: both derivations give the same values when the recorder declines.
        if (pair.recorded.via !== 'recorded') {
          disagree.push(`${entry.name}/${side}: via=${pair.recorded.via}`);
          continue;
        }
        if (JSON.stringify(pair.recorded.own) !== JSON.stringify(pair.byPrefix.own)) {
          disagree.push(`${entry.name}/${side}: own`);
        }
        // `saved` is the per-block mdast the cause walk reads; deep equality, since two renders make two objects.
        if (side === 'save' && JSON.stringify(pair.recorded.saved) !== JSON.stringify(pair.byPrefix.saved)) {
          disagree.push(`${entry.name}/${side}: saved`);
        }
      }
    }
    expect(disagree).toEqual([]);
  });

  it('agrees on a 400-block document too, where the prefix algorithm costs 1 586 ms', async () => {
    // The same comparison on a long manuscript in our own dialect, where any difference is a false positive.
    const body = longManuscript(400);
    const { count, save } = await bothDerivations(body);
    expect(count).toBe(400);
    expect(save.recorded.via).toBe('recorded');
    expect(save.recorded.own).toEqual(save.byPrefix.own);
    // Non-vacuous: 400 distinct per-block answers.
    expect(save.recorded.own).toHaveLength(400);
    expect(save.recorded.own.every((text) => text.length > 0)).toBe(true);
    expect(new Set(save.recorded.own).size).toBeGreaterThan(20);
  }, LONG_FIXTURE_TIMEOUT);

  it('agrees on a document where every block re-spells, which is the parse side\'s worst case', async () => {
    // The parse side is only built when there are notices, so this manuscript is in a foreign dialect.
    const body = longForeignManuscript(120);
    const { count, save, parse: parseSide } = await bothDerivations(body);
    expect(count).toBe(120);
    // Non-vacuity: the notices are real.
    const { dialect } = await parseWithDiagnostics(body);
    expect(dialect.length).toBeGreaterThan(20);
    expect(dialect.every((notice) => notice.cause === 'parse-side')).toBe(true);
    // A parse side that fell back gives identical numbers, so `via` is what makes it a failure.
    expect(save.recorded.via).toBe('recorded');
    expect(parseSide.recorded.via).toBe('recorded');
    expect(save.recorded.own).toEqual(save.byPrefix.own);
    expect(parseSide.recorded.own).toEqual(parseSide.byPrefix.own);
    expect(parseSide.recorded.own).toHaveLength(120);
  });

  it('gives the two sides different answers, which is the only reason there are two', async () => {
    // The smallest document where the two sides differ: the parse tree keeps the soft break, the round trip does not.
    const { save, parse: parseSide } = await bothDerivations('> one\n> two\n');
    expect(save.recorded.own[0]).toBe('> one two');
    expect(parseSide.recorded.own[0]).toBe('> one\n> two');
    expect(save.recorded.via).toBe('recorded');
    expect(parseSide.recorded.via).toBe('recorded');
  });

  it('renders the document once, and the prefix algorithm once per block', async () => {
    // The cost as a render count, not a stopwatch: one render of the document, against one per prefix.
    const body = longManuscript(400);
    const { count, save: derivation } = await bothDerivations(body);
    expect(count).toBe(400);
    // Reset and re-run each derivation on its own so the counts are not summed.
    let renders = 0;
    const doc = await parse(body);
    const boundaries = blockEnds(doc);
    const counted = (pm: Parameters<typeof fromProseMirror>[0]): Rendered => {
      renders++;
      return renderPlain(pm);
    };
    const prefix = (n: number): Rendered =>
      counted(caotangSchema.topNodeType.create(null, doc.content.cut(0, boundaries[n - 1]!)));
    renders = 0;
    ownTextsRecorded(400, () => prefix(1), () => {
      renders++;
      const { text, tree } = renderSaveRecorded(doc);
      return { text, children: tree.children };
    });
    const recordedRenders = renders;
    renders = 0;
    ownTextsByPrefix(400, prefix);
    const prefixRenders = renders;
    // The prefix algorithm converts 400²/2 blocks' worth of tree; the recorder 400 + 1.
    expect(recordedRenders).toBe(2);
    expect(prefixRenders).toBe(400);
    // `saveSideOwnTexts`, which `sniffDialect` calls, took the recorded branch.
    expect(derivation.recorded.via).toBe('recorded');
  }, LONG_FIXTURE_TIMEOUT);

  it('declines, rather than answering, when the capture does not line up', async () => {
    // The negative direction: the recorder declines unless it captured every block after the
    // first, each by identity. Forced with a renderer that does not record.
    const body = longManuscript(6);
    const doc = await parse(body);
    const tree = unified().use(remarkParse).use(remarkGfm).parse(body) as MdastRoot;
    const boundaries = blockEnds(doc);
    const prefix = (n: number): Rendered =>
      renderPlain(caotangSchema.topNodeType.create(null, doc.content.cut(0, boundaries[n - 1]!)));
    // Correct `children`, a plausible `text`, and no capture.
    const silent = (): Rendered => {
      const through = prefix(tree.children.length);
      return { text: through.text, children: through.children };
    };
    expect(ownTextsRecorded(tree.children.length, () => prefix(1), silent)).toBeNull();
    // The identity half: the right number of captures, attached to the wrong blocks.
    const rotated = (): Rendered => {
      const whole = renderSaveRecorded(doc);
      return { text: whole.text, children: [...whole.tree.children].reverse() };
    };
    expect(ownTextsRecorded(tree.children.length, () => prefix(1), rotated)).toBeNull();
    // The real recorder answers in the same harness, so the nulls are the guard firing.
    const answered = ownTextsRecorded(tree.children.length, () => prefix(1), () => {
      const { text, tree: savedTree } = renderSaveRecorded(doc);
      return { text, children: savedTree.children };
    });
    expect(answered?.via).toBe('recorded');
    expect(answered?.own).toEqual(ownTextsByPrefix(tree.children.length, prefix).own);
  });

  it('still reports a save-side change no named mechanism accounts for', async () => {
    // A tight blockquote saves as `> one two`: a spelling no named mechanism accounts for, so
    // `save-side` is reachable even though the corpus never reaches it.
    const body = '> one\n> two\n';
    const { dialect, warnings } = await parseWithDiagnostics(body);
    expect(spellings(dialect)).toEqual([['> one\n> two', '> one two']]);
    expect(dialect[0]!.cause).toBe('save-side');
    // The bytes change and nothing is lost.
    expect(await saved(body)).toBe('> one two');
    expect(warnings).toEqual([]);
    // The loose form is canonical, so a rule keyed on "blockquote" would fail here.
    const loose = '> one\n>\n> two\n';
    expect(await saved(loose)).toBe(loose.replace(/\n+$/, ''));
    expect((await parseWithDiagnostics(loose)).dialect).toEqual([]);
  });

  it('is fast enough to open a long document, and the bound is measured, not asserted', async () => {
    // The product bound: 1 586 ms by the prefix algorithm, about 107 ms recorded, so 1 000 ms fails the
    // quadratic. The render count above is the proof; this is the product reason.
    const body = longManuscript(400);
    await parseWithDiagnostics(body); // warm the module-level chains
    const started = performance.now();
    const { dialect } = await parseWithDiagnostics(body);
    const elapsed = performance.now() - started;
    // And a canonical long document reports nothing.
    expect(dialect).toEqual([]);
    expect(elapsed).toBeLessThan(1_000);
  });

  // Dropping either fixture's budget is the regression, so it is asserted by name. Each fixture is
  // located by its `it('…'` call, not the bare title, which this array also holds.
  const FIXTURES = [
    'agrees on a 400-block document too, where the prefix algorithm costs 1 586 ms',
    'renders the document once, and the prefix algorithm once per block',
  ];

  it('both 400-block fixtures carry their own budget, by name', () => {
    const source = readFileSync(resolve(__dirname, 'dialect.test.ts'), 'utf8');
    for (const title of FIXTURES) {
      const at = source.indexOf(`it('${title}'`);
      // The control: a missing fixture fails here rather than slicing to the end of the file.
      expect(at, `fixture not found as an it() call: ${title}`).toBeGreaterThan(-1);
      const body = source.slice(at, source.indexOf('\n  it(', at + 1));
      expect(body, `${title} must declare its own timeout`).toContain('}, LONG_FIXTURE_TIMEOUT)');
    }
    // One named constant, so the two budgets cannot drift.
    expect(source.match(/const LONG_FIXTURE_TIMEOUT = [\d_]+;/g)).toHaveLength(1);
  });

  it('leaves vitest.config.ts\'s default alone — two fixtures do not move the repo', () => {
    // The rejected option was raising the default; the assertion is the key's absence, not two of its values.
    const config = readFileSync(resolve(__dirname, '../../../vitest.config.ts'), 'utf8');
    expect(config, 'the default budget must not have been widened for two fixtures').not.toMatch(
      /\btestTimeout\b/,
    );
  });
});
