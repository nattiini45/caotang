/** A reason the engine will not read or render something, named so the writer can act on it (csl.md §3). */
export type RefusalCode =
  | 'not-xml'
  | 'not-a-style'
  | 'not-a-locale'
  | 'unsupported-element'
  | 'unknown-element'
  | 'unknown-variable'
  | 'unsupported-value'
  | 'missing-attribute'
  | 'missing-macro'
  | 'macro-cycle'
  | 'missing-layout'
  | 'invalid-item'
  | 'unsupported-date'
  // The shipped style set (csl.md §14): an id this build does not hold, a file the host cannot read, or a file whose class
  // disagrees with the table's.
  | 'unknown-style'
  | 'style-unreadable'
  | 'style-mismatch';

export interface Refusal {
  readonly code: RefusalCode;
  /** The element, attribute or variable refused, as CSL names it (`cs:institution`, `variable="season"`). */
  readonly name: string;
  /** Where it was found: an element path for a style (`style/macro[author]/names`), an item id for an item. */
  readonly at: string;
  readonly message: string;
}

export function refusal(code: RefusalCode, name: string, at: string, message: string): Refusal {
  return { code, name, at, message };
}
