// The ambient `diff-match-patch` types travel with the module that imports it (see edit-anchors.ts).
// eslint-disable-next-line @typescript-eslint/triple-slash-reference
/// <reference path="./ambient.d.ts" />

/**
 * The one dynamic `import('diff-match-patch')` in this package (editor-engine §4, §14.2): the anchor
 * ladder and the prose diff share this chunk and its cache. A module exporting none of the three
 * known shapes throws, so a packaging accident is never a silent wrong answer.
 */
import type { diff_match_patch } from 'diff-match-patch';

export type DmpEngine = InstanceType<typeof diff_match_patch>;
export type DmpConstructor = new () => DmpEngine;

let boundConstructor: DmpConstructor | undefined;
let pendingLoad: Promise<DmpConstructor> | undefined;

export const loadDmp = async (): Promise<DmpConstructor> => {
  if (boundConstructor !== undefined) return boundConstructor;
  pendingLoad ??= import('diff-match-patch')
    .then((module) => {
      const namespace = module as unknown as {
        diff_match_patch?: DmpConstructor;
        default?: { diff_match_patch?: DmpConstructor } & DmpConstructor;
      };
      const ctor = namespace.diff_match_patch ?? namespace.default?.diff_match_patch ?? namespace.default;
      if (typeof ctor !== 'function') {
        throw new Error(
          'diff-match-patch@1.0.5 exported none of diff_match_patch, default.diff_match_patch, or a default constructor.',
        );
      }
      boundConstructor = ctor;
      return ctor;
    })
    .catch((thrown: unknown) => {
      pendingLoad = undefined;
      throw thrown;
    });
  return pendingLoad;
};
