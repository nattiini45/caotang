/**
 * The known-bad list (extensions.md §3 step 8): data shipped inside the release, fetched by nothing. An entry disables a pinned
 * bundle with a message; the list narrows what installs and never grants anything.
 */

/** One entry of the shipped list: a pin, or a name-and-version pair, with the reason the bundle was withdrawn. */
export interface KnownBadEntry {
  readonly pin?: string;
  readonly name?: string;
  readonly version?: string;
  readonly reason: string;
}

/** The entry a bundle matches, or undefined. A pin match is exact bytes; a name-and-version match is a withdrawn release. */
export function knownBadMatch(list: readonly KnownBadEntry[], pin: string, name: string, version: string): KnownBadEntry | undefined {
  return list.find((entry) => (entry.pin !== undefined && entry.pin === pin) || (entry.name !== undefined && entry.name === name && entry.version !== undefined && entry.version === version));
}
