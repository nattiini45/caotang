/**
 * The project's macros as one harness sees them (extensibility.md §10). A macro row is generated from the manifest as it is now, never
 * kept: a macro the writer has not reviewed as it is — unknown, edited since the review, or dropped — is as unknown as a name that is
 * no tool, and its description, which is model-facing text, is never listed.
 */

import { err, ok, type CommandError, type ProjectMacro, type Result } from '@caotang/bus';
import type { ProjectState } from '@caotang/store';

import { checkMacro, macroEntry, macroPin, type MacrosOption } from '../macro.js';
import { isMacroName } from '../metadata.js';
import type { MacroEntry } from '../types.js';
import type { ToolListing } from './types.js';

export interface MacroView {
  /** Whether `name` is a macro the writer's review covers as it is now. */
  trusted(name: string): boolean;
  /** The row of a trusted macro, the refusal of a trusted macro that no longer checks, or undefined for any other name. */
  entryOf(name: string): Result<MacroEntry | undefined, CommandError>;
  /** The listing rows the writer's reviews cover, read fresh on every listing. */
  rows(): readonly ToolListing[];
}

export function createMacroView(state: ProjectState, source: MacrosOption | undefined): MacroView {
  /** The project's macro of `slug` as it is now, when the writer's review is of exactly these bytes. Read at each use. */
  const live = (slug: string): ProjectMacro | undefined => {
    const macro = state.manifest.macros?.find((candidate) => candidate.slug === slug);
    return macro !== undefined && source !== undefined && source.reviewedPin(slug) === macroPin(macro) ? macro : undefined;
  };
  const liveByName = (name: string): ProjectMacro | undefined => (isMacroName(name) ? live(name.slice('macro.'.length)) : undefined);

  return {
    trusted: (name) => liveByName(name) !== undefined,
    entryOf: (name) => {
      const macro = liveByName(name);
      if (macro === undefined) return ok(undefined);
      const entry = macroEntry(macro);
      if (entry !== undefined) return ok(entry);
      const why = checkMacro(macro);
      return why.ok ? ok(undefined) : err(why.error);
    },
    rows: () => {
      const rows: ToolListing[] = [];
      for (const macro of state.manifest.macros ?? []) {
        const entry = live(macro.slug) === undefined ? undefined : macroEntry(macro);
        if (entry !== undefined) rows.push({ ...entry.meta, callable: true, wired: true, async: false, schema: entry.schema, resultSchema: entry.resultSchema });
      }
      return rows;
    },
  };
}
