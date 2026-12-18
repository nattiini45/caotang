/**
 * Ambient types for `diff-match-patch@1.0.5`, which ships none (one lazy import does not justify
 * `@types/diff-match-patch`). Only what this package calls is declared. `match_main` takes three
 * arguments and the constructor none; the knobs are mutable fields, so a constructor options object
 * the library would silently ignore cannot typecheck.
 */
declare module 'diff-match-patch' {
  export class diff_match_patch {
    /** **No parameters.** `diff_match_patch` is `function () { … }` at 1.0.5. */
    constructor();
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
