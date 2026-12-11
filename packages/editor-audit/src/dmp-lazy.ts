/**
 * The lazy `diff-match-patch` seam — §2's "pin exact; **lazy-loaded**" row. The dynamic `import()` keeps it off the
 * editor's critical path, the audit's Vite config splits it into its own chunk, and `bundle.test.ts` asserts that chunk is
 * non-empty. The entry calls the loader, because a dynamic import nothing calls is elided.
 */
import type * as DiffMatchPatchModule from 'diff-match-patch';

export type DiffMatchPatch = typeof DiffMatchPatchModule;

export const diffMatchPatch = async (): Promise<DiffMatchPatch> => import('diff-match-patch');
