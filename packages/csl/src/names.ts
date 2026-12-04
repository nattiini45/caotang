/**
 * Name rendering (csl.md §8): `cs:names` with `cs:name`, `et-al`, `label` and `substitute`, in the orders CSL 1.0.2
 * spells out. Every option falls back the way CSL says it falls back: the `cs:name` attribute, then the section, then the
 * style, then the locale's `cs:style-options`, then the defaults here.
 */

import type { Attrs, NamesNode } from './style.js';
import type { CslName } from './item.js';
import { NO_MARKS, type Piece } from './run.js';

/** What a name list may read from its surroundings. */
export interface NameContext {
  /** The options a name option falls back to, nearest first: the section's, then the style's, then the locale's. */
  readonly optionSources: readonly Attrs[];
  readonly delimiter: string;
  readonly labelFor: (count: number, plural: boolean) => string | undefined;
}

/**
 * CSL 1.0.2's defaults, used when nothing in the style, its locales or its options says otherwise. `initialize-with` is
 * absent on purpose: given names are written out in full unless the style asks for initials.
 */
export const NAME_DEFAULTS: Readonly<Record<string, string>> = Object.freeze({
  // `and` has no default: without it the names are joined by the delimiter alone, as CSL 1.0.2 says.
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
  /** How many names were shown, for a `cs:label` beside them. */
  readonly shown: number;
  readonly total: number;
}

interface NameParts {
  readonly family: string;
  readonly given: string;
  readonly literal: string;
}

/** The family and given parts of one name, with CSL's part handling and its initialisation. */
function nameParts(name: CslName, options: { readonly form: string; readonly initialize: boolean; readonly initializeWith: string; readonly asSortOrder: boolean }): NameParts {
  if (name.literal !== undefined) return { family: '', given: '', literal: name.literal };
  const particle = name['non-dropping-particle'] ?? '';
  const family = options.form === 'short' ? (name.family ?? '') : [particle, name.family ?? ''].filter((part) => part !== '').join(' ');
  // `form="short"` is the family name alone, which is how a citation writes an author.
  let given = options.form === 'short' ? '' : (name.given ?? '');
  const dropping = name['dropping-particle'] ?? '';
  if (options.initialize && given !== '') {
    given = given
      .split(/\s+/)
      .filter(Boolean)
      .map((word) => (/^\p{Lu}/u.test(word) || (options.initializeWith === '' && /^\p{L}/u.test(word)) ? word.charAt(0).toLocaleUpperCase('en') + options.initializeWith : word))
      .join('')
      .trimEnd();
  }
  const withParticle = options.asSortOrder ? [dropping, given].filter((part) => part !== '').join(' ') : given;
  return { family, given: withParticle, literal: '' };
}

function joinNameParts(parts: NameParts, asSortOrder: boolean, suffix: string): string {
  if (parts.literal !== '') return parts.literal;
  if (parts.given === '') return parts.family;
  if (parts.family === '') return parts.given;
  const base = asSortOrder ? `${parts.family}, ${parts.given}` : `${parts.given} ${parts.family}`;
  return suffix === '' ? base : `${base}${asSortOrder ? ',' : ''} ${suffix}`;
}

/** The `and` term, in words or as the symbol, from the locale's terms. */
function andWord(symbol: boolean): string {
  return symbol ? '&' : 'and';
}

/**
 * The names of one entry for a `cs:names` node: the list with `et-al` applied, the `and` term where the style asks for it,
 * and each name in the form the options choose. `subsequent` picks the `et-al-subsequent-*` options in a note style's later
 * citations. An empty list is undefined, which renders as nothing.
 */
export function renderNames(names: readonly CslName[], node: NamesNode, context: NameContext, subsequent = false): RenderedNames | undefined {
  if (names.length === 0) return undefined;
  const sources = context.optionSources;
  const etAlMin = Number(nameOption(node.name, subsequent ? 'et-al-subsequent-min' : 'et-al-min', sources) ?? '0');
  const etAlUseFirst = Number(nameOption(node.name, subsequent ? 'et-al-subsequent-use-first' : 'et-al-use-first', sources) ?? '1');
  const form = nameOption(node.name, 'form', sources) ?? 'long';
  const initializeWith = nameOption(node.name, 'initialize-with', sources);
  const initialize = initializeWith !== undefined && nameOption(node.name, 'initialize', sources) !== 'false';
  const sortOrder = nameOption(node.name, 'name-as-sort-order', sources) ?? 'first';
  const limit = etAlMin > 0 && names.length >= etAlMin ? Math.max(1, etAlUseFirst) : names.length;
  const shownNames = names.slice(0, limit);
  const truncated = shownNames.length < names.length;

  const pieces: Piece[] = [];
  shownNames.forEach((name, index) => {
    if (index > 0) pieces.push({ text: ', ', marks: NO_MARKS });
    const asSortOrder = sortOrder === 'all' || (sortOrder === 'first' && index === 0);
    pieces.push({
      text: joinNameParts(nameParts(name, { form, initialize, initializeWith: initializeWith ?? '', asSortOrder }), asSortOrder, name.suffix ?? ''),
      marks: NO_MARKS,
    });
  });

  if (truncated) {
    const term = node.etAl?.['term'] ?? 'et-al';
    const delimiterBefore = nameOption(node.etAl, 'delimiter-precedes-et-al', sources) ?? 'contextual';
    const useDelimiter = delimiterBefore === 'always' || (delimiterBefore === 'contextual' && shownNames.length > 1);
    pieces.push({ text: `${useDelimiter ? ', ' : ' '}${term === 'et-al' ? 'et al.' : term}`, marks: NO_MARKS });
    return { pieces, shown: shownNames.length, total: names.length };
  }

  const andOption = nameOption(node.name, 'and', sources);
  if (shownNames.length > 1 && (andOption === 'text' || andOption === 'symbol')) {
    const delimiterBefore = nameOption(node.name, 'delimiter-precedes-last', sources) ?? 'contextual';
    const useDelimiter = delimiterBefore === 'always'
      || (delimiterBefore === 'after-inverted-name' && sortOrder !== 'never')
      || (delimiterBefore === 'contextual' && shownNames.length > 2);
    const word = andWord(andOption === 'symbol');
    // The delimiter before the last name is the piece just before it.
    const target = pieces.length - 2;
    if (target >= 0 && pieces[target]?.text === ', ') {
      pieces.splice(target, 1, { text: useDelimiter ? `, ${word} ` : ` ${word} `, marks: NO_MARKS });
    }
  }
  return { pieces, shown: shownNames.length, total: names.length };
}

/** A `cs:label`'s plural decision: `contextual` follows the count, `always` and `never` do not. */
export function labelIsPlural(plural: string, count: number): boolean {
  if (plural === 'always') return true;
  if (plural === 'never') return false;
  return count !== 1;
}

/** The term a name variable's label uses, with CSL's fallbacks: `author` falls back to `editor`, `container-author` to both. */
export function nameTermCandidates(variable: string): readonly string[] {
  switch (variable) {
    case 'author': return ['author', 'editor'];
    case 'container-author': return ['container-author', 'author', 'editor'];
    case 'collection-editor': return ['collection-editor', 'editor'];
    case 'editorial-director': return ['editorial-director', 'editor'];
    case 'original-author': return ['original-author', 'author', 'editor'];
    case 'reviewed-author': return ['reviewed-author', 'author', 'editor'];
    default: return [variable];
  }
}
