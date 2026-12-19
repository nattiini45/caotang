/**
 * Ambient types for `diff-match-patch@1.0.5`, which ships none of its own.
 *
 * **Same reasoning as `@caotang/editor-audit`'s copy, and the same trade:** 1.0.5 is a 2012-era
 * CommonJS module with no bundled declarations, and `@types/diff-match-patch` is a separate
 * package. Adding a dev dependency to type one lazy import is a worse trade than the declarations
 * here. Only the surface this package calls is declared — `match_main` for the ladder in
 * `edit-anchors.ts`, `diff_main` and `diff_cleanupSemantic` for `prose-diff.ts`. A declaration
 * is not an implementation: a function the package never calls is not declared here.
 *
 * **`match_main` takes three arguments here, not four**, and the constructor takes **no arguments
 * at all** — both measured on the pinned library, and both recorded in `edit-anchors.ts` and in
 * docs/decisions.md. The knobs are *fields*, which is why they are declared mutable below: a
 * declaration that made them `readonly` would type a constructor options object the library
 * silently ignores, and typecheck would be green while the configuration did nothing.
 */
declare module 'diff-match-patch' {
  export class diff_match_patch {
    /** **No parameters.** `diff_match_patch` is `function () { … }` at 1.0.5. */
    constructor();
    /**
     * Only the two knobs the ladder sets. `match_bitap_` scores a candidate as
     * `errors / pattern.length + proximity / Match_Distance`, so these two *are* the library's
     * whole search-budget surface.
     */
    /** "Redefine these in your program to override the defaults." */
    Match_Threshold: number;
    /** "How far to search for a match (0 = exact location, 1000+ = broad match)." */
    Match_Distance: number;
    /** Best index of `pattern` in `text` near `loc`, or `-1`. Three parameters — measured. */
    match_main(text: string, pattern: string, loc: number): number;
    /** The diff of two texts as `[op, text]` tuples; op is `-1` delete, `0` equal, `1` insert. */
    diff_main(text1: string, text2: string): [number, string][];
    /** Snaps noisy boundaries to word boundaries and merges adjacent chunks; mutates in place. */
    diff_cleanupSemantic(diffs: [number, string][]): void;
  }

  const patch: diff_match_patch;
  export default patch;
}
