/**
 * Ambient types for `diff-match-patch` 1.0.5, which ships none; a dev dependency to type one lazy import is a worse trade.
 *
 * The pinned constructor takes no arguments and its knobs are assignments, so the fields are mutable: a typed
 * `constructor(options?)` would accept a configuration call that silently does nothing.
 *
 * `packages/editor/src/ambient.d.ts` declares the same module for its own program and is kept in step; two declarations in
 * one program would be a duplicate-identifier error.
 */
declare module 'diff-match-patch' {
  export interface DiffMatchPatchOptions {
    Match_Threshold?: number;
    Match_Distance?: number;
    Patch_DeleteThreshold?: number;
    Patch_InsertThreshold?: number;
    Patch_Margin?: number;
  }

  export class diff_match_patch {
    /** **No parameters** — measured on 1.0.5 (see the header). */
    constructor();
    Match_Threshold: number;
    Match_Distance: number;
    Patch_DeleteThreshold: number;
    Patch_InsertThreshold: number;
    Patch_Margin: number;
    /** "Pattern too long for this browser." above this value: a throw, not a `-1`. */
    readonly Match_MaxBits: number;
    diff_main(text1: string, text2: string): void;
    diff_cleanupSemantic(diffs: unknown[]): void;
    patch_make(text1: string, diffs: unknown[]): unknown[];
    patch_apply(patches: unknown[], text: string): [string, boolean[]];
    match_main(text: string, pattern: string, loc: number): number;
  }

  const patch: diff_match_patch;
  export default patch;
}
