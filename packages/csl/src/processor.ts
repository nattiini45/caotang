/**
 * The processor (csl.md §11): one item, one style, in one of the three modes the Halls use — in-text, note and numeric —
 * rendered to pieces a caller turns into `Run[]`. Layouts, groups, `choose`, names, dates, numbers, labels, terms, the
 * sort keys and the citation's own collapse and disambiguation follow CSL 1.0.2 for the subset csl.md §2 declares.
 *
 * The evaluator never throws on style input: everything the style reader refused never reaches it, and anything the item
 * lacks renders as nothing, which is what CSL says a missing variable does.
 */

import { appendPieces, decorate, joinPieces, type QuoteSettings } from './format.js';
import { dateOf, renderDate } from './dates.js';
import { formatNumberValue, formatRange, isNumeric } from './numbers.js';
import { labelIsPlural, nameOption, nameTermCandidates, renderNames } from './names.js';
import { localeSetFor, termOf, type LocaleSet, type LocaleSources } from './locale-set.js';
import { NO_MARKS, textOf, type Piece } from './run.js';
import type { Attrs, ChooseNode, Condition, DateNode, LabelNode, NamesNode, NumberNode, Section, SortKey, Style, StyleNode, TextNode } from './style.js';
import type { CslItem } from './item.js';

/** Where a citation sits in the text, which `position` conditions test. */
export type Position = 'first' | 'subsequent' | 'ibid' | 'ibid-with-locator' | 'near-note';

/** One citation of one item, with what the note styles need to know about it. */
export interface CitationOf {
  readonly item: CslItem;
  /** A locator the writer gave (`"12–14"`), and which it is. */
  readonly locator?: string;
  readonly locatorLabel?: string;
  readonly position?: Position;
  /** For `first-reference-note-number`: the number of the note this item was first cited in. */
  readonly firstNoteNumber?: number;
  /** The style's `citation-number` for a numeric style, one-based. */
  readonly number?: number;
  /** A suffix the writer added after the key, and a prefix before it. */
  readonly prefix?: string;
  readonly suffix?: string;
  /** Whether the writer asked for ``author-only`` (`-@key`). */
  readonly suppressAuthor?: boolean;
  /** The `year-suffix` (`2020a`) the disambiguation pass gave this item. */
  readonly yearSuffix?: string;
  /** Whether `disambiguate="true"` holds for this citation. */
  readonly disambiguate?: boolean;
}

/** What every render of one document shares: the style, and the locale set it renders in. */
export interface RenderContext {
  readonly style: Style;
  readonly locales: LocaleSet;
}

/** The render context for `style` in `locale`; the style's `default-locale` applies when `locale` is absent. */
export function renderContextFor(style: Style, locale: string | undefined, locales?: LocaleSources): RenderContext {
  return { style, locales: localeSetFor(locale ?? style.defaultLocale, style.locales, locales) };
}

interface Context {
  readonly style: Style;
  readonly locales: LocaleSet;
  readonly item: CslItem;
  readonly citation?: CitationOf;
  readonly position: Position;
  /** The section's options and the style's options, near to far. */
  readonly optionSources: readonly Attrs[];
  /** The macro currently being expanded, to stop a cycle that the reader already refuses but a corrupt tree might still hold. */
  readonly expanding: ReadonlySet<string>;
  /** Leave the `author` names out. */
  readonly suppressAuthor?: boolean;
  /** Written where the author names would be, which is where `subsequent-author-substitute` puts its dash. */
  readonly authorSubstitute?: string;
  /** One frame per open `cs:group`, for CSL's group suppression (see `renderGroup`). */
  readonly groups: GroupFrame[];
}

/**
 * CSL 1.0.2's group rule: a `cs:group` is suppressed when it calls at least one variable and every variable it calls was
 * empty. Terms, literal values and affixes inside it go with it, which is what stops APA printing "(Original work
 * published as)" for an item that has no original publication.
 */
interface GroupFrame {
  calls: number;
  nonEmpty: number;
}

function noteCall(ctx: Context, empty: boolean): void {
  // CSL counts a call in every group it is nested in, so a group holding only a suppressed subgroup is suppressed too.
  for (const frame of ctx.groups) {
    frame.calls += 1;
    if (!empty) frame.nonEmpty += 1;
  }
}

function noteText(ctx: Context, text: string | undefined): string {
  noteCall(ctx, text === undefined || text === '');
  return text ?? '';
}

function termPlural(ctx: Context, name: string, plural: boolean, form = 'long'): string | undefined {
  const found = termOf(ctx.locales, name, form);
  return plural ? found?.multiple : found?.single;
}

/** The outer quotes a locale writes, which a citation cluster's affixes use. */
export function clusterQuotes(set: LocaleSet): QuoteSettings {
  return { open: termOf(set, 'open-quote')?.single ?? '“', close: termOf(set, 'close-quote')?.single ?? '”' };
}

/** The quotes the locale uses, with its `punctuation-in-quote` setting. */
function quotesOf(ctx: Context): QuoteSettings {
  const punctuationInQuote = ctx.locales.locales.find((locale) => locale.options['punctuation-in-quote'] !== undefined)?.options['punctuation-in-quote'] === 'true';
  return { ...clusterQuotes(ctx.locales), punctuationInQuote };
}

/** A plain text node: nothing for an empty value, else the text with the node's formatting and affixes. */
function plainText(ctx: Context, text: string | undefined, attrs: Attrs): Piece[] {
  return text === undefined || text === '' ? [] : decorate([{ text, marks: NO_MARKS }], attrs, quotesOf(ctx));
}

/** The variables a citation carries rather than the item. */
const CITATION_VARIABLES = new Map<string, (citation: CitationOf) => string | number | undefined>([
  ['locator', (citation) => citation.locator],
  ['citation-number', (citation) => citation.number],
  ['year-suffix', (citation) => citation.yearSuffix],
  ['first-reference-note-number', (citation) => citation.firstNoteNumber],
]);

function citationValue(ctx: Context, name: string): string | undefined {
  const read = CITATION_VARIABLES.get(name);
  const value = read === undefined || ctx.citation === undefined ? undefined : read(ctx.citation);
  return value === undefined ? undefined : String(value);
}

function variableText(ctx: Context, name: string, form: 'long' | 'short'): string | undefined {
  if (name === 'locator' || name === 'page') {
    const value = name === 'locator' ? ctx.citation?.locator : ctx.item.numbers['page'];
    if (value === undefined) return undefined;
    return formatRange(value, nameOption(undefined, 'page-range-format', ctx.optionSources));
  }
  // A number variable rendered through `cs:text` (APA and DIN both write `text variable="page"`) is its value as written.
  const numeric = numericValue(ctx, name);
  if (numeric !== undefined) return numeric;
  if (name === 'page-first') {
    const page = ctx.item.numbers['page'];
    return page === undefined ? undefined : (page.split(/[–,-]/)[0] ?? page).trim();
  }
  if (CITATION_VARIABLES.has(name)) return citationValue(ctx, name);
  // The short field comes first for a short request, whether the style asked for `title-short` or `title` with `form="short"`.
  const base = name.endsWith('-short') ? name.slice(0, -'-short'.length) : name;
  if (form === 'short' || name.endsWith('-short')) {
    const short = ctx.item.fields[`${base}-short`];
    if (short !== undefined) return short;
  }
  return ctx.item.fields[base];
}

function numericValue(ctx: Context, name: string): string | undefined {
  if (name === 'locator') return ctx.citation?.locator;
  return ctx.item.numbers[name];
}

/** Whether an item carries a variable at all, which is what a \`variable\` condition tests. */
function variablePresent(ctx: Context, name: string): boolean {
  if (ctx.item.names[name] !== undefined && ctx.item.names[name].length > 0) return true;
  if (ctx.item.dates[name] !== undefined) return true;
  if (CITATION_VARIABLES.has(name)) return citationValue(ctx, name) !== undefined;
  const numbers = numericValue(ctx, name);
  if (numbers !== undefined && numbers !== '') return true;
  const text = variableText(ctx, name, 'long');
  return text !== undefined && text !== '';
}

function matchesType(ctx: Context, values: readonly string[]): boolean {
  return values.includes(ctx.item.type) || (values.includes('legal_case') && ctx.item.type.startsWith('legal'));
}

function conditionHolds(ctx: Context, condition: Condition): boolean {
  switch (condition.name) {
    case 'type': return matchesType(ctx, condition.values);
    case 'variable': return condition.values.every((v) => variablePresent(ctx, v));
    case 'is-numeric': return condition.values.every((v) => isNumeric(numericValue(ctx, v)));
    case 'is-uncertain-date': return condition.values.every((v) => ctx.item.dates[v]?.circa === true);
    case 'locator': return ctx.citation?.locatorLabel !== undefined && condition.values.includes(ctx.citation.locatorLabel);
    case 'position': return condition.values.includes(ctx.position);
    case 'disambiguate': return condition.values.includes('true') && ctx.citation?.disambiguate === true;
    default: return false;
  }
}

function branchMatches(ctx: Context, node: ChooseNode): readonly StyleNode[] | undefined {
  for (const branch of node.branches) {
    if (branch.match === 'else') return branch.children;
    const results = branch.conditions.map((c) => conditionHolds(ctx, c));
    const matched = branch.match === 'any' ? results.some(Boolean) : branch.match === 'none' ? !results.some(Boolean) : results.every(Boolean);
    if (matched) return branch.children;
  }
  return undefined;
}

/** The term a number variable's label is when it is not the variable's own name: `chapter-number` → `chapter`. */
const VARIABLE_TERMS: ReadonlyMap<string, string> = new Map([
  ['chapter-number', 'chapter'],
  ['number-of-pages', 'page'],
  ['number-of-volumes', 'volume'],
]);

/** The term a name variable's label is, or undefined when the locale has no word for it. */
function nameTerm(ctx: Context, variable: string, plural: boolean, form: string): string | undefined {
  for (const candidate of nameTermCandidates(variable)) {
    const text = termPlural(ctx, candidate, plural, form);
    if (text !== undefined) return text;
  }
  return undefined;
}

/** How many things a number variable names: a plain number is one, a range is more than one. */
function countOf(ctx: Context, variable: string, fallback: number): number {
  const value = numericValue(ctx, variable);
  if (value === undefined || value === '') return fallback;
  return /^\s*\d+[a-zA-Z]?\s*([–-])\s*\d+[a-zA-Z]?\s*$/.test(value) ? 2 : fallback;
}

function renderLabel(ctx: Context, node: LabelNode, nameCount = 1, asNameVariable?: string): Piece[] {
  // A label for the locator is the locator's own type: `p.` for a page, `chap.` for a chapter.
  const variable = node.variable === 'locator' ? (ctx.citation?.locatorLabel ?? 'page') : node.variable ?? asNameVariable ?? 'page';
  const present = node.variable === undefined ? true : variablePresent(ctx, node.variable);
  if (node.variable !== undefined) noteCall(ctx, !present);
  // A standalone label is about the value it names: `vol. 2` asks for the singular term, `vols. 2-3` the plural. A locator
  // label counts the citation's locator, not the item's own page range.
  const countSource = node.variable === 'locator' ? 'locator' : variable;
  const count = asNameVariable === undefined ? countOf(ctx, countSource, nameCount) : nameCount;
  const isPlural = labelIsPlural(node.plural, count);
  const text = asNameVariable !== undefined && node.variable === undefined
    ? nameTerm(ctx, asNameVariable, isPlural, node.form)
    : present ? termPlural(ctx, VARIABLE_TERMS.get(variable) ?? variable, isPlural, node.form) : undefined;
  // A label whose term the locale has no word for (`author` is blank in most locales) prints nothing, affixes included.
  return plainText(ctx, text, node.attrs);
}

function renderText(ctx: Context, node: TextNode): Piece[] {
  const source = node.source;
  // A macro's output is still formatted and affixed by the `cs:text` that called it (DIN's `prefix=" "`).
  if ('macro' in source) return decorate(renderMacro(ctx, source.macro), node.attrs, quotesOf(ctx));
  const text = 'value' in source
    ? source.value
    : 'term' in source ? termPlural(ctx, source.term, source.plural, source.form) : noteText(ctx, variableText(ctx, source.variable, source.form));
  return plainText(ctx, text, node.attrs);
}

function renderNumber(ctx: Context, node: NumberNode): Piece[] {
  const raw = noteText(ctx, numericValue(ctx, node.variable));
  if (raw === '') return [];
  const format = node.variable === 'page' || node.variable === 'locator' ? nameOption(undefined, 'page-range-format', ctx.optionSources) : undefined;
  const ranged = format === undefined ? raw : formatRange(raw, format);
  const text = node.form === 'numeric' ? ranged : formatNumberValue(ranged, node.form, (name, form) => termOf(ctx.locales, name, form));
  return decorate([{ text, marks: NO_MARKS }], node.attrs, quotesOf(ctx));
}

function renderDateNode(ctx: Context, node: DateNode): Piece[] {
  const date = ctx.item.dates[node.variable];
  noteCall(ctx, date === undefined);
  if (date === undefined) return [];
  // Each localized form falls back on its own: a locale that defines only `text` still gets `en-US`'s `numeric`, which is
  // CSL 1.0.2's locale fallback applied per form.
  const dates = {
    text: ctx.locales.locales.find((locale) => locale.dates.text !== undefined)?.dates.text,
    numeric: ctx.locales.locales.find((locale) => locale.dates.numeric !== undefined)?.dates.numeric,
  };
  return renderDate(node, dateOf(date), { dates, term: (name, form) => termOf(ctx.locales, name, form) }, quotesOf(ctx));
}

/**
 * A `cs:substitute`: the first child that renders something. A `cs:names` child inherits the parent's `cs:name`, `et-al` and
 * `label` when it has none of its own, which is how APA's in-text `author-short` writes a bare family name for a substituted
 * author.
 */
function substituteFor(ctx: Context, node: NamesNode): Piece[] {
  for (const candidate of node.substitute ?? []) {
    const inherited: StyleNode = candidate.kind === 'names'
      ? { ...candidate, name: candidate.name ?? node.name, etAl: candidate.etAl ?? node.etAl, label: candidate.label ?? node.label }
      : candidate;
    const pieces = renderNode(ctx, inherited);
    if (textOf(pieces) !== '') return pieces;
  }
  return [];
}

/**
 * Whether a names node is where the author would be printed: its own variables name `author`, or its substitutes do, as APA's
 * in-text names node on `composer` reaches the author through `<substitute><names variable="author"/></substitute>`.
 */
function carriesAuthorName(node: NamesNode): boolean {
  if (node.variables.includes('author')) return true;
  return (node.substitute ?? []).some((candidate) => candidate.kind === 'names' && carriesAuthorName(candidate));
}

function renderNamesNode(ctx: Context, node: NamesNode): Piece[] {
  const sources = [node.attrs, ...ctx.optionSources];
  const suppress = ctx.suppressAuthor === true && carriesAuthorName(node);
  if (!suppress && ctx.authorSubstitute !== undefined && node.variables.includes('author') && (ctx.item.names['author'] ?? []).length > 0) {
    noteCall(ctx, false);
    return decorate([{ text: ctx.authorSubstitute, marks: NO_MARKS }], node.attrs, quotesOf(ctx));
  }
  for (const variable of node.variables) {
    if (suppress && variable === 'author') continue;
    noteCall(ctx, (ctx.item.names[variable] ?? []).length === 0);
  }
  // A suppressed author is left out, not replaced: CSL's substitute stands in for names the item has, and `suppress-author`
  // asks for no names at all, so APA's `author-short` does not fall back to the title behind `[-@key]`.
  if (suppress) return [];
  const lists: Piece[][] = [];
  for (const variable of node.variables) {
    const context = { optionSources: sources, term: (name: string, form?: string) => termOf(ctx.locales, name, form) };
    const rendered = renderNames(ctx.item.names[variable] ?? [], node, context, ctx.position !== 'first');
    if (rendered === undefined) continue;
    const label = node.label === undefined ? [] : renderLabel(ctx, node.label, rendered.total, variable);
    lists.push(node.labelFirst ? [...label, ...rendered.pieces] : [...rendered.pieces, ...label]);
  }
  // `cs:names names-delimiter` separates the lists of one node (author; editor); `cs:name delimiter` separates names. A
  // substitute takes the names node's formatting, and its label does not apply.
  const body = lists.length === 0 ? substituteFor(ctx, node) : joinPieces(lists, nameOption(node.attrs, 'names-delimiter', sources) ?? '; ');
  return decorate(body, node.attrs, quotesOf(ctx));
}

/**
 * The children of a node as the parts a delimiter separates. A `cs:choose` is transparent, as CSL says: its branch's
 * children are the parts, which is why a group's delimiter falls between an author and a date that a `choose` chose.
 */
function renderChildren(ctx: Context, children: readonly StyleNode[]): Piece[][] {
  const parts: Piece[][] = [];
  for (const child of children) {
    if (child.kind === 'choose') {
      const branch = branchMatches(ctx, child);
      if (branch !== undefined) parts.push(...renderChildren(ctx, branch));
      continue;
    }
    const rendered = renderNode(ctx, child);
    if (textOf(rendered) !== '') parts.push(rendered);
  }
  return parts;
}

/** Children rendered one after another, with nothing between them: a layout's or a macro's output. */
function renderSequence(ctx: Context, children: readonly StyleNode[]): Piece[] {
  const out: Piece[] = [];
  for (const part of renderChildren(ctx, children)) appendPieces(out, part);
  return out;
}

function renderGroup(ctx: Context, node: { readonly children: readonly StyleNode[]; readonly attrs: Attrs }): Piece[] {
  const frame: GroupFrame = { calls: 0, nonEmpty: 0 };
  ctx.groups.push(frame);
  const parts = renderChildren(ctx, node.children);
  ctx.groups.pop();
  if (frame.calls > 0 && frame.nonEmpty === 0) return [];
  return decorate(joinPieces(parts, node.attrs['delimiter'] ?? ''), node.attrs, quotesOf(ctx));
}

function renderMacro(ctx: Context, name: string): Piece[] {
  if (ctx.expanding.has(name)) return [];
  const nodes = ctx.style.macros.get(name);
  if (nodes === undefined) return [];
  return renderSequence({ ...ctx, expanding: new Set([...ctx.expanding, name]) }, nodes);
}

function renderNode(ctx: Context, node: StyleNode): Piece[] {
  switch (node.kind) {
    case 'text': return renderText(ctx, node);
    case 'number': return renderNumber(ctx, node);
    case 'label': return renderLabel(ctx, node);
    case 'date': return renderDateNode(ctx, node);
    case 'names': return renderNamesNode(ctx, node);
    case 'group': return renderGroup(ctx, node);
    case 'choose': {
      const branch = branchMatches(ctx, node);
      return branch === undefined ? [] : renderSequence(ctx, branch);
    }
  }
}

type ContextExtra = Partial<Pick<Context, 'citation' | 'suppressAuthor' | 'authorSubstitute'>>;

function contextFor(render: RenderContext, item: CslItem, section: Section, extra: ContextExtra): Context {
  return {
    ...extra,
    style: render.style,
    locales: render.locales,
    item,
    position: extra.citation?.position ?? 'first',
    optionSources: [section.options, render.style.options, ...render.locales.locales.map((locale) => locale.options)],
    expanding: new Set(),
    groups: [],
  };
}

/**
 * One citation's item through the style's `cs:citation` layout, *without* the layout's affixes: those belong to the whole
 * cluster of citations a bracket holds (APA's `(Author, year; Author, year)`), which `decorateCluster` adds.
 */
export function renderCitationBody(citation: CitationOf, render: RenderContext): Piece[] {
  const ctx = contextFor(render, citation.item, render.style.citation, { citation, suppressAuthor: citation.suppressAuthor });
  const pieces: Piece[] = [];
  if (citation.prefix !== undefined && citation.prefix !== '') pieces.push({ text: citation.prefix, marks: NO_MARKS });
  pieces.push(...renderSequence(ctx, render.style.citation.layout.children));
  if (citation.suffix !== undefined && citation.suffix !== '') pieces.push({ text: citation.suffix, marks: NO_MARKS });
  return pieces;
}

/** Decorate a whole cluster of citations with the citation layout's affixes and style attributes. */
export function decorateCluster(style: Style, groups: readonly Piece[][], quotes: QuoteSettings): Piece[] {
  const layout = style.citation.layout.attrs;
  return decorate(joinPieces(groups, layout['delimiter'] ?? ''), layout, quotes);
}

/** Render one citation through the style's `cs:citation` layout, affixes included, as a bracket holding one citation does. */
export function renderCitation(citation: CitationOf, render: RenderContext): Piece[] {
  return decorateCluster(render.style, [renderCitationBody(citation, render)], clusterQuotes(render.locales));
}

/**
 * Render one bibliography entry through the style's `cs:bibliography` layout. `authorSubstitute` is written where the author
 * names would be (the second half of `subsequent-author-substitute`).
 */
export function renderBibliographyEntry(item: CslItem, render: RenderContext, authorSubstitute?: string): Piece[] {
  const bibliography = render.style.bibliography;
  if (bibliography === undefined) return [];
  const pieces = renderSequence(contextFor(render, item, bibliography, { authorSubstitute }), bibliography.layout.children);
  return decorate(pieces, bibliography.layout.attrs, clusterQuotes(render.locales));
}

/** The text a sort key produces for an item: a macro's render, or a variable's value, without affixes or formatting. */
function sortTextFor(key: SortKey, item: CslItem, render: RenderContext, number: number): string {
  if (key.variable !== undefined) {
    if (key.variable === 'citation-number') return String(number).padStart(6, '0');
    if (key.variable === 'page' || key.variable === 'locator') return item.numbers[key.variable] ?? '';
    const names = item.names[key.variable];
    if (names !== undefined && names.length > 0) {
      return names.map((n) => n.literal ?? [n.family, n.given].filter(Boolean).join(', ')).join('  ');
    }
    const date = item.dates[key.variable];
    if (date !== undefined) return dateOf(date).start.map((p) => String(p).padStart(2, '0')).join('-');
    return item.numbers[key.variable] ?? item.fields[key.variable] ?? '';
  }
  if (key.macro === undefined) return '';
  const { style, locales } = render;
  const ctx: Context = { style, locales, item, position: 'first', optionSources: [style.options], expanding: new Set(), groups: [] };
  return textOf(renderMacro(ctx, key.macro));
}

function compareKey(a: string, b: string, descending: boolean): number {
  const left = a.toLocaleLowerCase('en');
  const right = b.toLocaleLowerCase('en');
  if (left === right) return a.localeCompare(b);
  const result = left.localeCompare(right, 'en', { numeric: true });
  return descending ? -result : result;
}

/** The style's `cs:sort` for a section applied to items, each with the number its `citation-number` would be. */
export function sortItems(items: readonly CslItem[], section: Section, render: RenderContext, assigned?: ReadonlyMap<string, number>): CslItem[] {
  if (section.sort.length === 0) return [...items];
  const keyed = items.map((item, index) => ({
    item,
    values: section.sort.map((key) => sortTextFor(key, item, render, assigned?.get(item.id) ?? index + 1)),
  }));
  keyed.sort((a, b) => {
    for (const [i, key] of section.sort.entries()) {
      const result = compareKey(a.values[i] ?? '', b.values[i] ?? '', key.descending);
      if (result !== 0) return result;
    }
    return 0;
  });
  return keyed.map((k) => k.item);
}
