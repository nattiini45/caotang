/**
 * The style reader (csl.md §3): a CSL 1.0.2 style, read on `@caotang/import-read`'s XML reader, into a typed tree the processor
 * evaluates. Everything outside the subset is refused by name, and a style with any refusal is not returned at all: a
 * bibliography that renders a style almost right is worse than one that says which part of the style it cannot render.
 */

import { attr, childElements, readXml, type XmlElement } from '@caotang/import-read/xml';
import { ownText, readLocaleElement, type Locale } from './locale.js';
import { refusal, type Refusal } from './refusal.js';
import {
  CONDITIONS,
  CSL_NAMESPACE,
  DATE_PART_NAMES,
  DATE_VARIABLES,
  NAME_VARIABLES,
  NUMBER_VARIABLES,
  ITEM_TYPES,
  LOCATOR_TYPES,
  REFUSED_ELEMENTS,
  isKnownVariable,
  type ConditionName,
} from './vocabulary.js';

/** The attributes of an element as written, minus the ones the node's own fields carry. Formatting, affixes, delimiters. */
export type Attrs = Readonly<Record<string, string>>;

export type TextSource =
  | { readonly variable: string; readonly form: 'long' | 'short' }
  | { readonly macro: string }
  | { readonly term: string; readonly form: string; readonly plural: boolean }
  | { readonly value: string };

export interface TextNode { readonly kind: 'text'; readonly source: TextSource; readonly attrs: Attrs }
export interface NumberNode { readonly kind: 'number'; readonly variable: string; readonly form: string; readonly attrs: Attrs }
export interface LabelNode { readonly kind: 'label'; readonly variable?: string; readonly form: string; readonly plural: string; readonly attrs: Attrs }
export interface DatePart { readonly name: 'year' | 'month' | 'day'; readonly attrs: Attrs }
export interface DateNode {
  readonly kind: 'date';
  readonly variable: string;
  /** A localized date (`text` or `numeric`), or undefined for a date the style spells out itself. */
  readonly form?: 'text' | 'numeric';
  readonly parts: readonly DatePart[];
  readonly attrs: Attrs;
}
export interface NamesNode {
  readonly kind: 'names';
  readonly variables: readonly string[];
  readonly name?: Attrs;
  readonly etAl?: Attrs;
  readonly label?: LabelNode;
  /** Whether the label came before the name in the style, as Chicago writes `edited by Editor, Eve`. */
  readonly labelFirst: boolean;
  readonly substitute?: readonly StyleNode[];
  readonly attrs: Attrs;
}
export interface GroupNode { readonly kind: 'group'; readonly children: readonly StyleNode[]; readonly attrs: Attrs }
export interface Condition { readonly name: ConditionName; readonly values: readonly string[] }
export interface Branch {
  /** How the conditions combine; `else` has none and always matches. */
  readonly match: 'all' | 'any' | 'none' | 'else';
  readonly conditions: readonly Condition[];
  readonly children: readonly StyleNode[];
}
export interface ChooseNode { readonly kind: 'choose'; readonly branches: readonly Branch[] }

export type StyleNode = TextNode | NumberNode | LabelNode | DateNode | NamesNode | GroupNode | ChooseNode;

export interface SortKey { readonly variable?: string; readonly macro?: string; readonly descending: boolean; readonly attrs: Attrs }
export interface Section {
  /** The section's own options (`disambiguate-add-year-suffix`, `hanging-indent`, inheritable name options). */
  readonly options: Attrs;
  readonly sort: readonly SortKey[];
  readonly layout: { readonly children: readonly StyleNode[]; readonly attrs: Attrs };
}

export interface StyleInfo {
  readonly id?: string;
  readonly title?: string;
  readonly rights?: string;
  /** `self`, `template` and `documentation` links, kept for the attribution line. */
  readonly links: readonly { readonly rel: string; readonly href: string }[];
  /** The style's authors and contributors as listed, kept as the CC BY-SA attribution asks. */
  readonly credits: readonly { readonly role: 'author' | 'contributor'; readonly name: string }[];
}

export interface Style {
  readonly class: 'in-text' | 'note';
  readonly version: string;
  readonly defaultLocale?: string;
  /** Options on `cs:style` itself, inherited by every name and section. */
  readonly options: Attrs;
  readonly info: StyleInfo;
  readonly locales: readonly Locale[];
  readonly macros: ReadonlyMap<string, readonly StyleNode[]>;
  readonly citation: Section;
  readonly bibliography?: Section;
}

export type StyleReadResult = { readonly ok: true; readonly style: Style } | { readonly ok: false; readonly refusals: readonly Refusal[] };

/** Values CSL allows for the attributes the reader checks. An attribute not listed here is kept as written. */
const ENUMS: Readonly<Record<string, readonly string[]>> = {
  'font-style': ['normal', 'italic', 'oblique'],
  'font-variant': ['normal', 'small-caps'],
  'font-weight': ['normal', 'bold', 'light'],
  'text-decoration': ['none', 'underline'],
  'vertical-align': ['baseline', 'sup', 'sub'],
  'text-case': ['lowercase', 'uppercase', 'capitalize-first', 'capitalize-all', 'sentence', 'title'],
  display: ['block', 'left-margin', 'right-inline', 'indent'],
  quotes: ['true', 'false'],
  'strip-periods': ['true', 'false'],
  match: ['all', 'any', 'none'],
  plural: ['contextual', 'always', 'never'],
  'name-as-sort-order': ['first', 'all', 'never'],
  'delimiter-precedes-last': ['contextual', 'after-inverted-name', 'always', 'never'],
  'delimiter-precedes-et-al': ['contextual', 'after-inverted-name', 'always', 'never'],
  and: ['text', 'symbol'],
};

/** The closed vocabularies a condition's values are checked against, with what a value outside one is not. */
const CONDITION_VOCABULARIES: Partial<Record<ConditionName, readonly [ReadonlySet<string>, string]>> = {
  position: [new Set(['first', 'subsequent', 'ibid', 'ibid-with-locator', 'near-note']), 'a CSL position'],
  type: [ITEM_TYPES, 'a CSL item type'],
  locator: [LOCATOR_TYPES, 'a CSL locator type'],
};
const VARIABLE_FORMS = ['long', 'short'];
const NUMBER_FORMS = ['numeric', 'ordinal', 'long-ordinal', 'roman'];
const TERM_FORMS = ['long', 'short', 'verb', 'verb-short', 'symbol'];
const LABEL_FORMS = ['long', 'short', 'symbol', 'verb', 'verb-short'];
const DATE_PART_FORMS: Readonly<Record<string, readonly string[]>> = {
  year: ['long', 'short'],
  month: ['long', 'short', 'numeric', 'numeric-leading-zeros'],
  day: ['numeric', 'numeric-leading-zeros', 'ordinal'],
};

class Reader {
  readonly refusals: Refusal[] = [];

  refuse(...args: Parameters<typeof refusal>): void {
    this.refusals.push(refusal(...args));
  }

  attrsOf(el: XmlElement, at: string, own: readonly string[] = []): Attrs {
    const out: Record<string, string> = {};
    for (const a of el.attributes) {
      if (a.prefix === 'xmlns' || a.name === 'xmlns' || a.ns !== null || own.includes(a.local)) continue;
      const allowed = ENUMS[a.local];
      if (allowed !== undefined && !allowed.includes(a.value)) {
        this.refuse('unsupported-value', `${a.local}="${a.value}"`, at, `${a.local}="${a.value}" is not a value CSL defines.`);
        continue;
      }
      out[a.local] = a.value;
    }
    return out;
  }

  /** Refuses `child` as an element `parent` cannot hold. */
  misplaced(child: XmlElement, at: string, parent: string): void {
    this.refuse('unknown-element', `cs:${child.local}`, at, `cs:${child.local} cannot appear in ${parent}.`);
  }

  /** Refuses every CSL child of an element that holds none. */
  noChildren(el: XmlElement, at: string): void {
    for (const child of this.cslChildren(el, at)) this.misplaced(child, `${at}/${child.local}`, `cs:${el.local}`);
  }

  oneOf(el: XmlElement, name: string, allowed: readonly string[], fallback: string, at: string): string {
    const value = attr(el, name) ?? fallback;
    if (!allowed.includes(value)) this.refuse('unsupported-value', `${name}="${value}"`, at, `${name}="${value}" is not a value CSL defines here.`);
    return value;
  }

  variable(name: string, at: string, kind?: ReadonlySet<string>, kindName?: string): void {
    if (!isKnownVariable(name)) this.refuse('unknown-variable', name, at, `"${name}" is not a CSL variable.`);
    else if (kind !== undefined && !kind.has(name)) this.refuse('unknown-variable', name, at, `"${name}" is not a ${kindName} variable.`);
  }

  /** The element children of `el`, refusing anything outside the CSL namespace or the subset. */
  cslChildren(el: XmlElement, at: string): XmlElement[] {
    const out: XmlElement[] = [];
    for (const child of childElements(el)) {
      if (child.ns !== CSL_NAMESPACE) {
        this.refuse('unknown-element', child.name, at, `<${child.name}> is not a CSL element.`);
        continue;
      }
      const reason = REFUSED_ELEMENTS.get(child.local);
      if (reason !== undefined) {
        this.refuse('unsupported-element', `cs:${child.local}`, at, reason);
        continue;
      }
      out.push(child);
    }
    return out;
  }

  nodes(el: XmlElement, at: string): StyleNode[] {
    const out: StyleNode[] = [];
    for (const child of this.cslChildren(el, at)) {
      const node = this.node(child, `${at}/${child.local}`);
      if (node !== undefined) out.push(node);
    }
    return out;
  }

  node(el: XmlElement, at: string): StyleNode | undefined {
    switch (el.local) {
      case 'text': return this.text(el, at);
      case 'number': return this.number(el, at);
      case 'label': return this.label(el, at);
      case 'date': return this.date(el, at);
      case 'names': return this.names(el, at);
      case 'group': return { kind: 'group', children: this.nodes(el, at), attrs: this.attrsOf(el, at) };
      case 'choose': return this.choose(el, at);
      default:
        this.misplaced(el, at, 'a layout or macro');
        return undefined;
    }
  }

  required(el: XmlElement, name: string, at: string): string | undefined {
    const value = attr(el, name);
    if (value === undefined || value === '') this.refuse('missing-attribute', name, at, `cs:${el.local} needs a ${name} attribute.`);
    return value || undefined;
  }

  text(el: XmlElement, at: string): TextNode {
    this.noChildren(el, at);
    const own = ['variable', 'macro', 'term', 'value', 'form', 'plural'];
    const attrs = this.attrsOf(el, at, own);
    const variable = attr(el, 'variable');
    const macro = attr(el, 'macro');
    const term = attr(el, 'term');
    const value = attr(el, 'value');
    const given = [variable, macro, term, value].filter((v) => v !== undefined).length;
    if (given !== 1) {
      this.refuse('missing-attribute', 'variable|macro|term|value', at, 'cs:text needs exactly one of variable, macro, term or value.');
      return { kind: 'text', source: { value: '' }, attrs };
    }
    if (variable !== undefined) {
      this.variable(variable, at);
      if (NAME_VARIABLES.has(variable) || DATE_VARIABLES.has(variable)) this.refuse('unknown-variable', variable, at, `"${variable}" is a name or date variable, which cs:text cannot render.`);
      return { kind: 'text', source: { variable, form: this.oneOf(el, 'form', VARIABLE_FORMS, 'long', at) as 'long' | 'short' }, attrs };
    }
    if (macro !== undefined) return { kind: 'text', source: { macro }, attrs };
    if (term !== undefined) return { kind: 'text', source: { term, form: this.oneOf(el, 'form', TERM_FORMS, 'long', at), plural: this.oneOf(el, 'plural', ['true', 'false'], 'false', at) === 'true' }, attrs };
    return { kind: 'text', source: { value: value ?? '' }, attrs };
  }

  number(el: XmlElement, at: string): NumberNode {
    this.noChildren(el, at);
    const variable = this.required(el, 'variable', at);
    if (variable !== undefined) this.variable(variable, at, NUMBER_VARIABLES, 'number');
    return { kind: 'number', variable: variable ?? '', form: this.oneOf(el, 'form', NUMBER_FORMS, 'numeric', at), attrs: this.attrsOf(el, at, ['variable', 'form']) };
  }

  label(el: XmlElement, at: string): LabelNode {
    const variable = attr(el, 'variable');
    if (variable !== undefined) this.variable(variable, at, NUMBER_VARIABLES, 'number');
    return {
      kind: 'label',
      ...(variable !== undefined ? { variable } : {}),
      form: this.oneOf(el, 'form', LABEL_FORMS, 'long', at),
      plural: this.oneOf(el, 'plural', ENUMS['plural'] ?? [], 'contextual', at),
      attrs: this.attrsOf(el, at, ['variable', 'form', 'plural']),
    };
  }

  date(el: XmlElement, at: string): DateNode {
    const variable = this.required(el, 'variable', at) ?? '';
    if (variable !== '') this.variable(variable, at, DATE_VARIABLES, 'date');
    const formAttr = attr(el, 'form');
    const form = formAttr === undefined ? undefined : (this.oneOf(el, 'form', ['text', 'numeric'], 'text', at) as 'text' | 'numeric');
    const parts: DatePart[] = [];
    for (const child of this.cslChildren(el, at)) {
      const partAt = `${at}/${child.local}`;
      if (child.local !== 'date-part') {
        this.misplaced(child, partAt, 'cs:date');
        continue;
      }
      const name = attr(child, 'name') ?? '';
      if (!DATE_PART_NAMES.has(name)) {
        this.refuse('unsupported-value', `name="${name}"`, partAt, `The date part "${name}" is outside the citation subset; only year, month and day are rendered.`);
        continue;
      }
      const forms = DATE_PART_FORMS[name] ?? [];
      const partForm = attr(child, 'form');
      if (partForm !== undefined && !forms.includes(partForm)) this.refuse('unsupported-value', `form="${partForm}"`, partAt, `form="${partForm}" is not a form of the ${name} date part.`);
      parts.push({ name: name as DatePart['name'], attrs: this.attrsOf(child, partAt, ['name']) });
    }
    if (form === undefined && parts.length === 0) this.refuse('missing-attribute', 'form', at, 'A cs:date without a form needs at least one cs:date-part.');
    return { kind: 'date', variable, ...(form !== undefined ? { form } : {}), parts, attrs: this.attrsOf(el, at, ['variable', 'form']) };
  }

  names(el: XmlElement, at: string): NamesNode {
    const raw = this.required(el, 'variable', at) ?? '';
    const variables = raw.split(/\s+/).filter(Boolean);
    for (const v of variables) this.variable(v, at, NAME_VARIABLES, 'name');
    let name: Attrs | undefined;
    let etAl: Attrs | undefined;
    let label: LabelNode | undefined;
    let labelFirst = false;
    let substitute: StyleNode[] | undefined;
    for (const child of this.cslChildren(el, at)) {
      const childAt = `${at}/${child.local}`;
      switch (child.local) {
        case 'name':
          this.noChildren(child, childAt);
          name = this.attrsOf(child, childAt);
          break;
        case 'et-al': etAl = this.attrsOf(child, childAt); break;
        case 'label':
          label = this.label(child, childAt);
          labelFirst = name === undefined;
          break;
        case 'substitute': substitute = this.nodes(child, childAt); break;
        default: this.misplaced(child, childAt, 'cs:names');
      }
    }
    return {
      kind: 'names', variables, labelFirst,
      ...(name !== undefined ? { name } : {}), ...(etAl !== undefined ? { etAl } : {}),
      ...(label !== undefined ? { label } : {}), ...(substitute !== undefined ? { substitute } : {}),
      attrs: this.attrsOf(el, at, ['variable']),
    };
  }

  choose(el: XmlElement, at: string): ChooseNode {
    const branches: Branch[] = [];
    const children = this.cslChildren(el, at);
    children.forEach((child, index) => {
      const branchAt = `${at}/${child.local}`;
      const expected = index === 0 ? ['if'] : index === children.length - 1 ? ['else-if', 'else'] : ['else-if'];
      if (!expected.includes(child.local)) {
        this.refuse('unknown-element', `cs:${child.local}`, branchAt, `cs:${child.local} is out of place in cs:choose.`);
        return;
      }
      if (child.local === 'else') {
        branches.push({ match: 'else', conditions: [], children: this.nodes(child, branchAt) });
        return;
      }
      const conditions: Condition[] = [];
      for (const name of CONDITIONS) {
        const value = attr(child, name);
        if (value === undefined) continue;
        const values = value.split(/\s+/).filter(Boolean);
        if (values.length === 0) {
          this.refuse('missing-attribute', name, branchAt, `The ${name} condition has no value.`);
          continue;
        }
        if (name === 'variable' || name === 'is-numeric' || name === 'is-uncertain-date') for (const v of values) this.variable(v, branchAt);
        const vocabulary = CONDITION_VOCABULARIES[name];
        if (vocabulary !== undefined) for (const v of values) if (!vocabulary[0].has(v)) this.refuse('unsupported-value', `${name}="${v}"`, branchAt, `"${v}" is not ${vocabulary[1]}.`);
        if (name === 'disambiguate' && value !== 'true') this.refuse('unsupported-value', `disambiguate="${value}"`, branchAt, 'disambiguate takes only "true".');
        conditions.push({ name, values });
      }
      if (conditions.length === 0) this.refuse('missing-attribute', 'condition', branchAt, `cs:${child.local} needs at least one condition.`);
      const match = this.oneOf(child, 'match', ENUMS['match'] ?? [], 'all', branchAt) as Branch['match'];
      branches.push({ match, conditions, children: this.nodes(child, branchAt) });
    });
    if (children.length === 0) this.refuse('missing-attribute', 'cs:if', at, 'cs:choose needs at least a cs:if.');
    return { kind: 'choose', branches };
  }

  section(el: XmlElement, at: string): Section {
    let sort: SortKey[] = [];
    let layout: Section['layout'] | undefined;
    for (const child of this.cslChildren(el, at)) {
      const childAt = `${at}/${child.local}`;
      if (child.local === 'sort') sort = this.sort(child, childAt);
      else if (child.local === 'layout') layout = { children: this.nodes(child, childAt), attrs: this.attrsOf(child, childAt) };
      else this.misplaced(child, childAt, `cs:${el.local}`);
    }
    if (layout === undefined) {
      this.refuse('missing-layout', `cs:${el.local}`, at, `cs:${el.local} has no cs:layout.`);
      layout = { children: [], attrs: {} };
    }
    return { options: this.attrsOf(el, at), sort, layout };
  }

  sort(el: XmlElement, at: string): SortKey[] {
    const keys: SortKey[] = [];
    for (const child of this.cslChildren(el, at)) {
      const keyAt = `${at}/${child.local}`;
      if (child.local !== 'key') {
        this.misplaced(child, keyAt, 'cs:sort');
        continue;
      }
      const variable = attr(child, 'variable');
      const macro = attr(child, 'macro');
      if ((variable === undefined) === (macro === undefined)) {
        this.refuse('missing-attribute', 'variable|macro', keyAt, 'cs:key needs exactly one of variable or macro.');
        continue;
      }
      if (variable !== undefined) this.variable(variable, keyAt);
      const descending = this.oneOf(child, 'sort', ['ascending', 'descending'], 'ascending', keyAt) === 'descending';
      keys.push({ ...(variable !== undefined ? { variable } : {}), ...(macro !== undefined ? { macro } : {}), descending, attrs: this.attrsOf(child, keyAt, ['variable', 'macro', 'sort']) });
    }
    return keys;
  }

  info(el: XmlElement | undefined): StyleInfo {
    if (el === undefined) return { links: [], credits: [] };
    const text = (local: string): string | undefined => {
      const found = childElements(el, local, CSL_NAMESPACE)[0];
      return found === undefined ? undefined : textOfShallow(found);
    };
    const links = childElements(el, 'link', CSL_NAMESPACE).map((l) => ({ rel: attr(l, 'rel') ?? '', href: attr(l, 'href') ?? '' }));
    const credits = childElements(el).filter((c) => c.local === 'author' || c.local === 'contributor').map((c) => ({
      role: c.local as 'author' | 'contributor',
      name: textOfShallow(childElements(c, 'name', CSL_NAMESPACE)[0]),
    }));
    const id = text('id');
    const title = text('title');
    const rights = text('rights');
    return { ...(id !== undefined ? { id } : {}), ...(title !== undefined ? { title } : {}), ...(rights !== undefined ? { rights } : {}), links, credits };
  }
}

function textOfShallow(el: XmlElement | undefined): string {
  return el === undefined ? '' : ownText(el).trim();
}

function macroCalls(nodes: readonly StyleNode[], out: Set<string>): Set<string> {
  for (const node of nodes) {
    if (node.kind === 'text' && 'macro' in node.source) out.add(node.source.macro);
    else if (node.kind === 'group') macroCalls(node.children, out);
    else if (node.kind === 'names' && node.substitute !== undefined) macroCalls(node.substitute, out);
    else if (node.kind === 'choose') for (const b of node.branches) macroCalls(b.children, out);
  }
  return out;
}

/**
 * Refuses every macro a section or a macro calls that is never defined, then every macro cycle. The cycle search is an
 * explicit stack, so an untrusted style cannot drive deep recursion.
 */
function refuseMacroCalls(r: Reader, macros: ReadonlyMap<string, readonly StyleNode[]>, sections: readonly (readonly [string, Section | undefined])[]): void {
  const calls = new Map<string, Set<string>>();
  for (const [name, nodes] of macros) calls.set(name, macroCalls(nodes, new Set()));
  const uses: (readonly [string, ReadonlySet<string>])[] = [];
  for (const [at, section] of sections) {
    if (section === undefined) continue;
    const used = macroCalls(section.layout.children, new Set());
    for (const key of section.sort) if (key.macro !== undefined) used.add(key.macro);
    uses.push([at, used]);
  }
  for (const [name, called] of calls) uses.push([`style/macro[${name}]`, called]);
  for (const [at, used] of uses) for (const name of used) if (!macros.has(name)) r.refuse('missing-macro', name, at, `The macro "${name}" is used but never defined.`);

  const callsOf = (name: string): Iterator<string> => (calls.get(name) ?? new Set<string>()).values();
  const state = new Map<string, 'visiting' | 'done'>();
  for (const start of macros.keys()) {
    if (state.has(start)) continue;
    state.set(start, 'visiting');
    const stack = [{ name: start, next: callsOf(start) }];
    for (let top = stack.at(-1); top !== undefined; top = stack.at(-1)) {
      const step = top.next.next();
      if (step.done === true) {
        state.set(top.name, 'done');
        stack.pop();
        continue;
      }
      const c = step.value;
      if (!macros.has(c) || state.get(c) === 'done') continue;
      if (state.get(c) === 'visiting') {
        r.refuse('macro-cycle', c, `style/macro[${c}]`, `The macro "${c}" calls itself, directly or through another macro.`);
        continue;
      }
      state.set(c, 'visiting');
      stack.push({ name: c, next: callsOf(c) });
    }
  }
}

/** Read a CSL style from its text or bytes. Returns the style, or every refusal found; never throws. */
export function readStyle(input: string | Uint8Array): StyleReadResult {
  const xml = readXml(input);
  if (!xml.ok) return { ok: false, refusals: [refusal('not-xml', 'style', 'style', `The style is not well-formed XML: ${xml.error.message}`)] };
  const root = xml.document.root;
  if (root.local !== 'style' || root.ns !== CSL_NAMESPACE) return { ok: false, refusals: [refusal('not-a-style', root.name, 'style', 'The file is not a CSL style (its root is not cs:style).')] };
  const r = new Reader();
  const cls = r.oneOf(root, 'class', ['in-text', 'note'], '', 'style') as Style['class'];
  const version = attr(root, 'version') ?? '';
  if (!/^1\.0(\.\d+)?$/.test(version)) r.refuse('unsupported-value', `version="${version}"`, 'style', 'Only CSL 1.0 styles are read.');
  const defaultLocale = attr(root, 'default-locale');
  const macros = new Map<string, readonly StyleNode[]>();
  const locales: Locale[] = [];
  let info: XmlElement | undefined;
  let citation: Section | undefined;
  let bibliography: Section | undefined;
  for (const child of r.cslChildren(root, 'style')) {
    switch (child.local) {
      case 'info': info = child; break;
      case 'locale': {
        const read = readLocaleElement(child, 'style/locale');
        if (read.ok) locales.push(read.locale);
        else r.refusals.push(...read.refusals);
        break;
      }
      case 'macro': {
        const name = r.required(child, 'name', 'style/macro');
        if (name === undefined) break;
        const at = `style/macro[${name}]`;
        if (macros.has(name)) r.refuse('unsupported-value', `name="${name}"`, at, `The macro "${name}" is defined twice.`);
        macros.set(name, r.nodes(child, at));
        break;
      }
      case 'citation': citation = r.section(child, 'style/citation'); break;
      case 'bibliography': bibliography = r.section(child, 'style/bibliography'); break;
      default: r.misplaced(child, 'style', 'cs:style');
    }
  }
  if (citation === undefined) r.refuse('missing-layout', 'cs:citation', 'style', 'The style has no cs:citation.');
  refuseMacroCalls(r, macros, [['style/citation', citation], ['style/bibliography', bibliography]]);

  if (r.refusals.length > 0 || citation === undefined) return { ok: false, refusals: r.refusals };
  return {
    ok: true,
    style: {
      class: cls, version,
      ...(defaultLocale !== undefined ? { defaultLocale } : {}),
      options: r.attrsOf(root, 'style', ['class', 'version', 'default-locale']),
      info: r.info(info), locales, macros, citation,
      ...(bibliography !== undefined ? { bibliography } : {}),
    },
  };
}
