// The ambient `diff-match-patch` types travel with the module that imports it, so a
// program that reaches this file through a workspace import (the harness, the MCP
// server, the app) gets them without listing the editor's private d.ts in its include.
// eslint-disable-next-line @typescript-eslint/triple-slash-reference
/// <reference path="./ambient.d.ts" />

/**
 * **The one dynamic `import('diff-match-patch')` edge in this package** (editor-engine
 * §4 and §14.2: one lazy chunk serves both consumers — the anchor ladder's Bitap
 * locate and the prose diff's word mode). Both consumers share the instance cache
 * here, so a second loader call never imports again.
 *
 * The constructor takes **no arguments** (measured on the pinned 1.0.5; its knobs are
 * fields assigned after construction), and a module that exports none of the three
 * shapes throws rather than binding a half-working engine: a loader that cannot fail
 * turns a packaging accident into a silent wrong answer.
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
