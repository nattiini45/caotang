/**
 * Name rendering (csl.md §8): `cs:names` with `cs:name`, `et-al`, `label` and `substitute`, in the orders CSL 1.0.2
 * spells out. Every option falls back the way CSL says it falls back: the `cs:name` attribute, then the section, then the
 * style, then the locale's `cs:style-options`, then the defaults here.
 */

import type { Attrs, NamesNode } from './style.js';
import type { CslName } from './item.js';
import { NO_MARKS, type Piece } from './run.js';
import { markPieces } from './format.js';

/** What a name list may read from its surroundings. */
export interface NameContext {
  /** The options a name option falls back to, nearest first: the section's, the style's, then the locales'. */
  readonly optionSources: readonly Attrs[];
  /** A term from the locale in force, so `and` reads "und" in a German render. */
  readonly term: (name: string, form?: string) => { readonly single: string; readonly multiple: string } | undefined;
}

/**
 * CSL 1.0.2's defaults, used when nothing in the style, its locales or its options says otherwise. `initialize-with` and
 * `and` are absent on purpose: given names are written out in full unless the style asks for initials, and names are joined
 * by the delimiter alone unless the style asks for a conjunction.
 */
export const NAME_DEFAULTS: Readonly<Record<string, string>> = Object.freeze({
  'delimiter-precedes-et-al': 'contextual',
  'delimiter-precedes-last': 'contextual',
  'et-al-min': '0',
  'et-al-use-first': '1',
  'et-al-use-last': 'false',
  'et-al-subsequent-min': '0',
  'et-al-subsequent-use-first': '1',
  initialize: 'true',
  // The first name is inverted, so `<names variable="author"/>` alone writes `Example, Ada Marie`.
  'name-as-sort-order': 'first',
  form: 'long',
  delimiter: ', ',
  'sort-separator': ', ',
});

/**
 * The value of a name option: the `cs:name` node's own, then each source nearest first, then CSL's default. Undefined when
 * neither the style nor CSL says, which is what tells `initialize-with` (initials, and by what) from its absence.
 */
export function nameOption(attrs: Attrs | undefined, name: string, sources: readonly Attrs[]): string | undefined {
  const own = attrs?.[name];
  if (own !== undefined) return own;
  for (const source of sources) {
    const value = source[name];
    if (value !== undefined) return value;
  }
  return NAME_DEFAULTS[name];
}

export interface RenderedNames {
  /** The names alone, before the node's affixes and formatting. */
  readonly pieces: Piece[];
  /** How many names the item has, which is what a contextual label's plural follows. */
  readonly total: number;
}

interface NameParts {
  readonly family: string;
  readonly given: string;
  readonly literal: string;
}

/**
 * One name's parts. The non-dropping particle belongs to the family and stays with it in both orders; the dropping particle
 * sits between the given name and the family in natural order and is dropped when the name is inverted, as CSL 1.0.2 says.
 */
function nameParts(name: CslName, options: { readonly form: string; readonly initialize: boolean; readonly initializeWith: string; readonly asSortOrder: boolean }): NameParts {
  if (name.literal !== undefined) return { family: '', given: '', literal: name.literal };
  const particle = name['non-dropping-particle'] ?? '';
  const family = options.form === 'short' ? (name.family ?? '') : [particle, name.family ?? ''].filter((part) => part !== '').join(' ');
  // `form="short"` is the family name alone, which is how a citation writes an author.
  let given = options.form === 'short' ? '' : (name.given ?? '');
  const dropping = name['dropping-particle'] ?? '';
  if (options.initialize && given !== '') {
    const initialiseWord = (word: string): string => {
      if (!/^\p{Lu}/u.test(word) && !(options.initializeWith === '' && /^\p{L}/u.test(word))) return word;
      // A hyphenated given name keeps both initials: `Jean-Luc` is `J.-L.`, not `J.`.
      return word
        .split('-')
        .map((part, index) => (index === 0 ? part.charAt(0).toLocaleUpperCase('en') + options.initializeWith : `-${part.charAt(0).toLocaleUpperCase('en')}${options.initializeWith}`))
        .join('')
        // The initial before the hyphen keeps the hyphen against it (`J.-L.`), not after the initialisation mark.
        .replace(/\s+-(?=\p{L})/gu, '-')
        .trimEnd();
    };
    given = given.split(/\s+/).filter(Boolean).map(initialiseWord).join(' ').trimEnd();
  }
  const natural = options.asSortOrder ? given : [given, dropping].filter((part) => part !== '').join(' ');
  return { family, given: natural, literal: '' };
}

function joinNameParts(parts: NameParts, asSortOrder: boolean, suffix: string, sortSeparator: string): string {
  if (parts.literal !== '') return parts.literal;
  if (parts.given === '') return parts.family;
  if (parts.family === '') return parts.given;
  const base = asSortOrder ? `${parts.family}${sortSeparator}${parts.given}` : `${parts.given} ${parts.family}`;
  return suffix === '' ? base : `${base}${asSortOrder ? ',' : ''} ${suffix}`;
}

/**
 * The names of one entry for a `cs:names` node: the list with `et-al` applied, the conjunction where the style asks for it,
 * and each name in the form the options choose. `subsequent` picks the `et-al-subsequent-*` options in a note style's later
 * citations. An empty list is undefined, which renders as nothing.
 */
export function renderNames(names: readonly CslName[], node: NamesNode, context: NameContext, subsequent = false): RenderedNames | undefined {
  if (names.length === 0) return undefined;
  const option = (name: string, attrs = node.name): string | undefined => nameOption(attrs, name, context.optionSources);
  const etAlMin = Number(option(subsequent ? 'et-al-subsequent-min' : 'et-al-min') ?? '0');
  const etAlUseFirst = Number(option(subsequent ? 'et-al-subsequent-use-first' : 'et-al-use-first') ?? '1');
  const form = option('form') ?? 'long';
  const initializeWith = option('initialize-with');
  const initialize = initializeWith !== undefined && option('initialize') !== 'false';
  const sortOrder = option('name-as-sort-order') ?? 'first';
  const nameDelimiter = option('delimiter') ?? ', ';
  const sortSeparator = option('sort-separator') ?? ', ';
  // `cs:name`'s own formatting applies to each name in the list, before the list is joined.
  const nameMarks = markPieces([{ text: '', marks: NO_MARKS }], node.name ?? {})[0]?.marks ?? NO_MARKS;
  const inverted = (index: number): boolean => sortOrder === 'all' || (sortOrder === 'first' && index === 0);

  const limit = etAlMin > 0 && names.length >= etAlMin ? Math.max(1, etAlUseFirst) : names.length;
  const shownNames = names.slice(0, limit);
  /** CSL's `delimiter-precedes-*` rule for the separator after the name at `previous`. */
  const delimiterPrecedes = (rule: string, previous: number, contextualAbove: number): boolean =>
    rule === 'always' || (rule === 'after-inverted-name' && inverted(previous)) || (rule === 'contextual' && shownNames.length > contextualAbove);

  const renderOne = (name: CslName, index: number): Piece => {
    const asSortOrder = inverted(index);
    return {
      text: joinNameParts(nameParts(name, { form, initialize, initializeWith: initializeWith ?? '', asSortOrder }), asSortOrder, name.suffix ?? '', sortSeparator),
      marks: nameMarks,
    };
  };

  const pieces: Piece[] = [];
  shownNames.forEach((name, index) => {
    if (index > 0) pieces.push({ text: nameDelimiter, marks: NO_MARKS });
    pieces.push(renderOne(name, index));
  });
  const result = { pieces, total: names.length };

  if (shownNames.length < names.length) {
    const last = names[names.length - 1];
    if (option('et-al-use-last') === 'true') {
      // `et-al-use-last`: the et-al term is left out, and the last name still shows after the delimiter and an ellipsis,
      // which is APA's twenty-first-author rule.
      if (last !== undefined) {
        pieces.push({ text: `${nameDelimiter}${context.term('ellipsis')?.single ?? '…'} `, marks: NO_MARKS });
        pieces.push(renderOne(last, names.length - 1));
      }
      return result;
    }
    const term = node.etAl?.['term'] ?? 'et-al';
    const useDelimiter = delimiterPrecedes(option('delimiter-precedes-et-al', node.etAl) ?? 'contextual', shownNames.length - 1, 1);
    pieces.push({ text: `${useDelimiter ? nameDelimiter : ' '}${term === 'et-al' ? (context.term('et-al')?.single ?? 'et al.') : term}`, marks: NO_MARKS });
    return result;
  }

  const andOption = option('and');
  // The delimiter before the last name is the piece just before it.
  const target = pieces.length - 2;
  if (shownNames.length > 1 && (andOption === 'text' || andOption === 'symbol') && pieces[target]?.text === nameDelimiter) {
    // `after-inverted-name` follows the name just before the last one, which is the one a separator would follow.
    const useDelimiter = delimiterPrecedes(option('delimiter-precedes-last') ?? 'contextual', shownNames.length - 2, 2);
    // The conjunction a name list ends with: the locale's `and` term in words, or its symbol.
    const word = andOption === 'symbol' ? (context.term('and', 'symbol')?.single ?? '&') : (context.term('and')?.single ?? 'and');
    pieces.splice(target, 1, { text: useDelimiter ? `${nameDelimiter}${word} ` : ` ${word} `, marks: NO_MARKS });
  }
  return result;
}

/** A name list as a stable key, for comparing two items' authors by identity rather than by their rendered text. */
export function namesKey(names: readonly CslName[] | undefined): string {
  if (names === undefined) return '';
  return JSON.stringify(names.map((name) => [name.literal ?? '', name.family ?? '', name.given ?? '', name['dropping-particle'] ?? '', name['non-dropping-particle'] ?? '', name.suffix ?? '']));
}

/** A `cs:label`'s plural decision: `contextual` follows the count, `always` and `never` do not. */
export function labelIsPlural(plural: string, count: number): boolean {
  if (plural === 'always') return true;
  if (plural === 'never') return false;
  return count !== 1;
}

/** The terms a name variable's label falls back to after its own: `author` falls back to `editor`, `container-author` to both. */
const NAME_TERM_FALLBACKS: ReadonlyMap<string, readonly string[]> = new Map([
  ['author', ['editor']],
  ['container-author', ['author', 'editor']],
  ['collection-editor', ['editor']],
  ['editorial-director', ['editor']],
  ['original-author', ['author', 'editor']],
  ['reviewed-author', ['author', 'editor']],
]);

/** The term a name variable's label uses, with CSL's fallbacks. */
export function nameTermCandidates(variable: string): readonly string[] {
  return [variable, ...(NAME_TERM_FALLBACKS.get(variable) ?? [])];
}
