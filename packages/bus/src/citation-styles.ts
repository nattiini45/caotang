/**
 * The citation styles a recipe may name (csl.md §14, halls.md §8.1). `@caotang/csl` holds the same six ids beside the files their
 * loader reads, and its modules are a lazy chunk that must not reach the entry through the bus, so the list is declared here too
 * and `test/csl-style-ids.test.ts` keeps the two equal — the rule the screenplay's `RECIPE_SCRIPT_FONTS` already follows.
 *
 * A module of its own, rather than a member of `descriptors-project.ts`, because `command.ts` types the recipe option and
 * `descriptors-project.ts` imports from it: one of the two would be a cycle.
 */

/** The shipped citation styles, in the order a picker lists them. */
export const CITATION_STYLE_IDS = ['apa', 'chicago-author-date', 'chicago-notes-bibliography', 'din-1505-2', 'harvard-cite-them-right', 'oscola'] as const;

/** One of the shipped citation styles, as a recipe names it (csl.md §14). */
export type CitationStyleId = (typeof CITATION_STYLE_IDS)[number];

/** Whether a value names a shipped citation style (csl.md §14). */
export function isCitationStyleId(value: unknown): value is CitationStyleId {
  return typeof value === 'string' && (CITATION_STYLE_IDS as readonly string[]).includes(value);
}
