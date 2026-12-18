/**
 * The gating suite of the Tiptap preflight: the corpus run and the result table. Every finding is an assertion, so a change
 * that "fixes" one without updating §2 fails exactly one test; `unknown types throw` is asserted as a hazard the editor must
 * handle, not as behaviour the library should keep.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { unified } from 'unified';
import remarkStringify from 'remark-stringify';
import remarkGfm from 'remark-gfm';
import { CORPUS, FINDINGS } from '../src/corpus.js';
import { measure, parse, serialize } from '../src/trace.js';
import {
  CANONICAL_STRINGIFY_OPTIONS,
  DEGRADE_CLASS,
  EXACT_CLASS_MDAST_TYPES,
  SPEC_STRINGIFY_OPTIONS,
  createParseHandlers,
} from '../src/handlers.js';
import type * as AuditHandlers from '../src/handlers.js';
import { caotangSchema } from '../src/schema.js';

/** The four constructs the library throws on instead of degrading (§2 findings F3 and F4). */
const THROWERS = ['footnote-reference', 'html-raw-block', 'image-reference', 'table-gfm'];

/** One measurement per entry, shared by the tests that need it. */
const results = new Map<string, Awaited<ReturnType<typeof measure>>>();
const measured = CORPUS.map((entry) => ({ entry, result: measure(entry) }));
beforeAll(async () => {
  for (const { entry, result } of measured) {
    results.set(entry.name, await result);
  }
});

const get = (name: string) => {
  const found = results.get(name);
  if (!found) throw new Error(`no measurement for ${name}`);
  return found;
};

type MockFactory = (importOriginal: <T>() => Promise<T>) => Promise<object>;

/** `measure` from a fresh module graph with `path` mocked, so only this one call sees the mock. */
async function measureWithMock(path: string, factory: MockFactory, entry: Parameters<typeof measure>[0]) {
  vi.resetModules();
  vi.doMock(path, factory);
  try {
    const { measure: measuredAlone } = await import('../src/trace.js');
    return await measuredAlone(entry);
  } finally {
    vi.doUnmock(path);
    vi.resetModules();
  }
}

describe('preflight · the §3 handler table is what §3.1/§3.2/§3.3 say', () => {
  it('every §3.3 exact-class mdast type is either handled by us or by the library', () => {
    const handlers = createParseHandlers(caotangSchema) as unknown as Record<string, unknown>;
    // `text` is left to the library's built-in case, which applies `replaceNewlines(trimLines(value))`.
    const LIBRARY_HANDLED = new Set(['text']);
    const missing = EXACT_CLASS_MDAST_TYPES.filter(
      (type) => handlers[type] === undefined && !LIBRARY_HANDLED.has(type),
    );
    expect(missing).toEqual([]);
  });

  it('the schema carries exactly the §3.1 nodes and §3.2 marks', () => {
    const nodes = Object.keys(caotangSchema.nodes).sort();
    const marks = Object.keys(caotangSchema.marks).sort();
    // `text` is a leaf ProseMirror requires; the footnote nodes are §3.4's, with no audit handler.
    expect(nodes).toEqual(
      [
        'blockquote',
        'bullet_list',
        'code_block',
        'doc',
        'footnote_definition',
        'footnote_reference',
        'hard_break',
        'heading',
        'horizontal_rule',
        'image',
        'list_item',
        'ordered_list',
        'paragraph',
        'text',
      ].sort(),
    );
    expect(marks).toEqual(['code', 'em', 'link', 'strike', 'strong']);
  });
});

describe('preflight · the corpus runs, and deterministically', () => {
  it('has every §5 group represented', () => {
    const groups = new Set(CORPUS.map((entry) => entry.group));
    expect([...groups].sort()).toEqual(
      ['blocks', 'inline', 'links', 'lists', 'obsidian', 'caotang', 'structural'].sort(),
    );
  });

  it('covers the constructs §5 names explicitly', () => {
    const names = CORPUS.map((entry) => entry.name);
    for (const required of [
      'intraword-underscore',
      'image-in-link',
      'scene-separator',
      'thematic-break-stars',
      'obsidian-4space-nested',
      'obsidian-loose-list',
      'obsidian-blank-line-list',
      'obsidian-heading-spacing',
    ]) {
      expect(names).toContain(required);
    }
  });

  it('every construct that round-trips is deterministic — §3.3\'s real invariant', () => {
    // Same input → same bytes, so a no-op edit cycle never dirties a git diff. `false` is a measured instability; `null`
    // is no measurement (the round trip threw), which is a different, stronger failure asserted below.
    const unstable = [...results.entries()]
      .filter(([, result]) => result.deterministic === false)
      .map(([name]) => name);
    expect(unstable).toEqual([]);

    const unchecked = [...results.entries()]
      .filter(([, result]) => result.deterministic === null)
      .map(([name]) => name);
    expect(unchecked.sort()).toEqual([...THROWERS].sort());
  });

  it('no exact-class construct is lost — content survives the round-trip', () => {
    const lost = CORPUS.filter((entry) => entry.expect === 'exact')
      .filter((entry) => get(entry.name).outcome === 'lost')
      .map((entry) => entry.name);
    expect(lost).toEqual([]);
  });

  it('the exact class is byte-identical wherever the dialect allows', () => {
    // §5: byte-identity holds iff the input is already in the configured dialect, so only the canonical spellings are listed.
    const canonical = [
      'paragraph',
      'atx-heading-1',
      'atx-heading-3',
      'thematic-break-stars',
      'blockquote',
      'bullet-dash',
      'ordered-dot',
      'ordered-start-3',
      'emphasis-underscore',
      'strong-double-star',
      'strike-gfm',
      'inline-code',
      'intraword-underscore',
      'link-inline',
      'link-title',
      'image-basic',
      'image-in-link',
      'code-fenced',
      'scene-separator',
      'percent-comment-line',
      'at-mention',
      'no-smart-punct',
    ];
    const notIdentical = canonical.filter((name) => !get(name).byteIdentical);
    expect(notIdentical).toEqual([]);
  });

  it('§3.3\'s intraword safety holds — `Kara_thal` is not emphasis', () => {
    const result = get('intraword-underscore');
    expect(result.pmMarks).not.toContain('em');
    expect(result.output.trim()).toBe('Kara_thal');
  });

  it('§13 D2 holds — `%%` and `@` stay plain text, byte-identical', () => {
    // The load-bearing claim of the "no new remark deps" decision: both survive a load/save cycle as plain text.
    for (const name of ['percent-comment-line', 'at-mention']) {
      const result = get(name);
      expect(result.byteIdentical, name).toBe(true);
      // `descendants` leaves out the doc node, so exactly paragraph+text means no annotation node was invented.
      expect(result.pmNodes, name).toEqual(['paragraph', 'text']);
      expect(result.pmMarks, name).toEqual([]);
    }
  });

  it('the scene separator survives — `***` is the one horizontal_rule', () => {
    const result = get('scene-separator');
    expect(result.byteIdentical).toBe(true);
    expect(result.pmNodes).toContain('horizontal_rule');
  });

  it('the image-in-link composite holds — §5 names it explicitly', () => {
    const result = get('image-in-link');
    expect(result.byteIdentical).toBe(true);
    expect(result.pmNodes).toContain('image');
    expect(result.pmMarks).toContain('link');
  });

  it('3-level nesting round-trips and re-parses to the same bytes', async () => {
    // serialize(parse(x)) must be a fixed point under §5's `listItemIndent: 'one'`, or every save rewrites the file.
    const input = '- level one\n  - level two\n    - level three\n';
    const once = serialize(await parse(input));
    const twice = serialize(await parse(once));
    expect(twice).toBe(once);
  });
});

describe('preflight · the outcome classifier measures the construct, not a stripped string', () => {
  it('a lost inline structure is a degrade, not an exact round-trip', () => {
    // The inner emphasis is gone, so a save re-parses as a different document; letters alone cannot see it.
    const result = get('strike-in-emphasis');
    expect(result.outcome).toBe('degrade');
    expect(result.outcome).not.toBe('exact');
  });

  // Emptiness is measured on the text, not on its Latin letters; in `cjk-entity` the only Latin letters are in an entity.
  it.each([
    ['cjk', '你好，世界。', '你好，世界。'],
    ['cjk-entity', '你好 &amp;', '你好 &'],
  ])('a construct whose text is not Latin-alphabet is not called lost (%s)', async (name, input, kept) => {
    const result = await measure({ name, group: 'caotang', input });
    expect(result.threw).toBeNull();
    expect(result.output).toContain(kept);
    expect(result.outcome).not.toBe('lost');
    expect(result.outcome).toBe('exact');
  });

  it('a round trip that deletes fence info-string characters is not exact', async () => {
    // The loader keeps only `lang`, so a save deletes `title=x`; the shape carries `meta`, so this is not exact.
    const fenced = await measure({
      name: 'fence-meta',
      group: 'caotang',
      input: '```js title=x\nconst a = 1;\n```\n',
    });
    expect(fenced.threw).toBeNull();
    expect(fenced.output).toContain('```js');
    expect(fenced.output).not.toContain('title=x');
    expect(fenced.outcome).not.toBe('exact');
    expect(fenced.outcome).toBe('degrade');
  });

  it('a failure in the determinism re-check is not the library throwing', async () => {
    // Only the second parse throws, so the round trip succeeds and the instrument's second reading fails.
    let parses = 0;
    const result = await measureWithMock('../src/handlers.js', async (importOriginal) => {
      const actual = await importOriginal<typeof AuditHandlers>();
      return {
        ...actual,
        createParseHandlers: (schema: Parameters<typeof actual.createParseHandlers>[0]) => {
          parses += 1;
          if (parses > 1) throw new Error('the second parse fails');
          return actual.createParseHandlers(schema);
        },
      };
    }, { name: 'recheck', group: 'caotang', input: 'One paragraph\n' });
    expect(result.threw).toBeNull();
    // An unchecked stability claim is neither the library throwing nor a measured instability: the tri-state keeps them apart.
    expect(result.deterministic).toBeNull();
    expect(result.note).toMatch(/determinism re-check could not be completed/);
    expect(result.outcome).toBe('exact');
    expect(result.byteIdentical).toBe(true);
  });

  it('an output that cannot be read back is a loss, and not the library throwing', async () => {
    // Only a parse of something other than the input throws; the fence-with-meta output differs from its input, so the
    // read-back is reached and is the only thing that fails.
    const input = '```js title=x\nconst a = 1;\n```\n';
    const result = await measureWithMock('unified', async (importOriginal) => {
      const actual = await importOriginal<{ unified: typeof unified }>();
      return {
        ...actual,
        unified: () => {
          const processor = actual.unified();
          const parseBody = processor.parse.bind(processor);
          processor.parse = (body: string) => {
            if (body !== input) throw new Error('the output cannot be read back');
            return parseBody(body);
          };
          return processor;
        },
      };
    }, { name: 'unreadable', group: 'caotang', input });
    expect(result.threw).toBeNull();
    expect(result.outcome).toBe('lost');
    expect(result.note).toMatch(/could not be read back/);
    // Stability was measured on the first reading, so it stands: the unreadable output is a loss, not an instability.
    expect(result.deterministic).toBe(true);
  });

  it('every corpus entry measures the class §3.3 declares for it', () => {
    // The four constructs the library cannot degrade are the exception, by name (§2 findings F3 and F4).
    const gaps: string[] = [];
    const mismatched: string[] = [];
    for (const entry of CORPUS) {
      const result = get(entry.name);
      if (result.threw !== null) {
        gaps.push(entry.name);
        expect(result.outcome, entry.name).toBe('lost');
        continue;
      }
      if (result.outcome !== entry.expect) {
        mismatched.push(`${entry.name}: measured ${result.outcome}, declared ${entry.expect}`);
      }
    }
    expect(gaps.sort()).toEqual([...THROWERS].sort());
    expect(mismatched).toEqual([]);
  });
});

describe('preflight · the findings, each pinned by an assertion', () => {
  it('F1 · §5\'s rule/fence spellings are illegal; one character is what it wants', () => {
    // The cast is needed because the values are illegal: `Options['rule']` is `'*' | '-' | '_'`.
    const illegal: Record<string, unknown> = { ...SPEC_STRINGIFY_OPTIONS };
    expect(() =>
      String(
        unified()
          .use(remarkStringify, illegal as never)
          .stringify({ type: 'root', children: [{ type: 'thematicBreak' }] } as never),
      ),
    ).toThrow(/Cannot serialize rules/);

    // The spec's intent, a `***` separator, is what the single-character option produces.
    expect(
      String(
        unified()
          .use(remarkStringify, { rule: CANONICAL_STRINGIFY_OPTIONS.rule })
          .stringify({ type: 'root', children: [{ type: 'thematicBreak' }] } as never),
      ),
    ).toBe('***\n');
    expect(FINDINGS.stringifyOptionsAreOutputSpellings.used.rule).toBe('*');
  });

  it('F2 · `strike` needs remark-gfm on the SAVE chain, not just the parse chain', () => {
    const tree = {
      type: 'root',
      children: [
        { type: 'paragraph', children: [{ type: 'delete', children: [{ type: 'text', value: 'x' }] }] },
      ],
    } as never;
    expect(() => String(unified().use(remarkStringify).stringify(tree))).toThrow(
      /Cannot handle unknown node/,
    );
    expect(String(unified().use(remarkGfm).use(remarkStringify).stringify(tree))).toBe('~~x~~\n');
    expect(get('strike-gfm').byteIdentical).toBe(true);
  });

  it('F3 · unknown mdast types THROW — degrade handlers are mandatory, not optional', async () => {
    // §3.3 says "anything unknown → degrade"; the handler table is the only thing preventing a load crash.
    const inputs = {
      table: '| a |\n| --- |\n| 1 |',
      footnoteReference: 'text[^1]\n\n[^1]: note',
      imageReference: '![alt][ref]\n\n[ref]: img.png',
    };
    for (const mdastType of FINDINGS.unknownTypesThrowNotDegrade.observed) {
      await expect(parse(inputs[mdastType])).rejects.toThrow(
        new RegExp(`unknown markdown node: ${mdastType}`),
      );
    }
    for (const name of ['table-gfm', 'footnote-reference', 'image-reference']) {
      expect(get(name).outcome).toBe('lost');
      expect(get(name).threw).toMatch(/unknown markdown node/);
    }
  });

  it('F4 · block-level HTML throws — the default emits inline text where `block+` is required', async () => {
    await expect(parse('<div>raw</div>')).rejects.toThrow(/Invalid content for node doc/);
    expect(get('html-raw-block').threw).toMatch(/Invalid content for node doc/);
  });

  it('F5 · the `value`-carrying leaves lose content through the exported factories', () => {
    // The hazard is silent, so it is asserted positively: with the hand-written handlers, the content is present.
    expect(get('inline-code').byteIdentical).toBe(true);
    expect(get('code-fenced').byteIdentical).toBe(true);
    expect(get('backtick-run-double').output).toContain('a ` b');
  });

  it('F6 · the front-matter strip is load-bearing, not belt-and-braces', async () => {
    // §5 step 1 strips front matter before parse; remark-prosemirror does not.
    const raw = '---\ntitle: X\n---\n\nBody.';
    const result = await measure({ name: 'fm', group: 'caotang', input: raw });
    expect(result.output).toContain('## title: X');
    expect(result.output).toContain('***');
  });

  it('§3.3\'s degrade table is declared for every type the corpus does not register', () => {
    const declared = DEGRADE_CLASS.map((row) => row.mdastType);
    for (const type of ['table', 'footnoteReference', 'imageReference', 'html']) {
      expect(declared).toContain(type);
    }
    for (const row of DEGRADE_CLASS) {
      expect(row.measured.length, row.mdastType).toBeGreaterThan(0);
    }
  });
});

describe('preflight · the result table is a real table', () => {
  it('every corpus entry produced a measurement with a class', () => {
    expect(results.size).toBe(CORPUS.length);
    for (const [name, result] of results) {
      expect(['exact', 'degrade', 'lost'], name).toContain(result.outcome);
    }
  });

  it('the exact class outnumbers the rest — a spike that mostly failed measured nothing', () => {
    const counts = { exact: 0, degrade: 0, lost: 0 };
    for (const result of results.values()) counts[result.outcome]++;
    expect(counts.exact).toBeGreaterThan(counts.lost);
  });

  it('the four throws are exactly the four the library cannot degrade', () => {
    const threw = [...results.entries()].filter(([, r]) => r.threw !== null).map(([n]) => n);
    expect(threw.sort()).toEqual([...THROWERS].sort());
  });
});
