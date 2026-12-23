/**
 * What `codex.write` and `codex.import` share as one validated batch: the 20-entry ceiling, the alias and
 * excluded-phrase items both schemas declare, an entry's defined fields, the 200-character preview the
 * response cuts long text to, the mapping that names the caller's entry for each bus failure, the batch
 * refusal hint, and the note for the entry diffs the response cap left out. Nothing here reads state or
 * the clock.
 */

import { CODEX_ALIAS_CHARS_MAX, CODEX_EXCLUDE_CHARS_MAX, type CommandError } from '@caotang/bus';

import { refusal } from '../errors.js';
import { param } from '../schema.js';
import { codePointLength, firstCodePoints } from '../util.js';

/** codex.md §7: at most 20 entries per call. */
export const CODEX_ENTRIES_MAX = 20;

/** The hint every per-entry batch refusal carries: the whole batch is validated before anything runs. */
export const CODEX_BATCH_HINT = 'fix every listed entry and resend the whole batch — nothing was written';

/** codex.md §2: the response cuts a long text value to this many code points. */
const PREVIEW_CHARS = 200;

/** One alias of an entry name, as both codex schemas declare it. */
export const aliasItem = param.string('One alias.', { nonBlank: true, maxLength: CODEX_ALIAS_CHARS_MAX });

/** One phrase whose matches are ignored, as both codex schemas declare it. */
export const excludeItem = param.string('One excluded phrase.', { nonBlank: true, maxLength: CODEX_EXCLUDE_CHARS_MAX });

/** The fields of `entry` whose value is not `undefined`, in the order the keys are given. */
export function definedFields(entry: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of keys) if (entry[key] !== undefined) out[key] = entry[key];
  return out;
}

/** A text value cut to the response's preview length, marking the cut with an ellipsis. */
export function previewText(text: string): string {
  return codePointLength(text) > PREVIEW_CHARS ? `${firstCodePoints(text, PREVIEW_CHARS)}…` : text;
}

/** One failure of a validated batch: the caller's entry it names, and the refusal. */
export interface BatchFailure {
  readonly target: string;
  readonly error: CommandError;
}

/**
 * The bus's per-op failures on `codex.upsert`, mapped back to the caller's entries: the bus names the op
 * by its position in the upsert list, and `inputOf` holds the input index each op came from. A failure
 * with no per-op list is the whole batch's.
 */
export function mapUpsertFailures(error: CommandError, inputOf: readonly number[]): BatchFailure[] {
  const inner = error.details?.['failures'];
  if (!Array.isArray(inner)) return [{ target: 'entries', error }];
  return (inner as { target: string; code: CommandError['code']; message: string; correctiveHint?: string }[]).map((row) => {
    const position = Number(/^entries\[(\d+)\]/.exec(row.target)?.[1] ?? 0);
    const input = inputOf[position] ?? position;
    return {
      target: `entries[${input}]`,
      error: refusal(row.code, row.message, { ...(row.correctiveHint === undefined ? {} : { correctiveHint: row.correctiveHint }) }),
    };
  });
}

/** The note for the entry diffs a codex response left out to stay within its cap. */
export function omittedDiffsNote(omitted: number, total: number): string {
  return `${omitted} of the ${total} entry diffs are left out of this response to keep it within its cap. The plan card and the activity log hold them in full.`;
}
