/**
 * Small helpers shared by the codex panel's parts (../CodexPanel.tsx): the project's own words for its codex types, the
 * display words for mention counts, an entry's origin and its appearances, the refusal sentence for a failed codex command,
 * the id a create returned, and the body offset of an entry's first mention in a document (codex-panels §1). The models are
 * app/codex-model.ts and @caotang/codex.
 */
import { plural, t } from '@lingui/core/macro';
import { compileCodex, firstMentionOffsets } from '@caotang/codex';
import { getBody, type CodexEntry } from '@caotang/store';
import type { CommandError, ExecutionOutcome, Result } from '@caotang/bus';
import type { ProjectSession } from '../../app/session.js';
import { explain } from '../actions.js';
import { formatCount } from '../shared.js';

/* lingui-set comment="The codex. Interpolated values: item, name, title and value are the writer's own text; field names a field; limit and itemLimit are counts; mentions and documents are counts grouped for the formatter locale." */

export type Outcome = Result<ExecutionOutcome, CommandError>;

/** The project's own words for its codex types (halls.md §4.1); the stored type never changes. */
export function labelsOf(session: ProjectSession): Readonly<Record<string, string>> {
  return session.state.manifest.codexTypeLabels ?? {};
}

/**
 * The body offset of an entry's first mention in one document (codex-panels §1, `firstOffset`): the point the appearance's click
 * reveals. The same scan the cache counts with, so a click lands on the mention the count is about.
 */
export function firstMentionIn(session: ProjectSession, docId: string, entryId: string): number | undefined {
  const entries = session.state.manifest.codex ?? [];
  return firstMentionOffsets(getBody(session.state, docId), compileCodex(entries)).get(entryId);
}

export function mentionsLabel(count: number): string {
  const shown = formatCount(count);
  return t`${shown} ${plural(count, { one: 'mention', other: 'mentions' })}`;
}

export function appearsText(mentionCount: number, documentCount: number): string {
  const mentions = formatCount(mentionCount);
  const documents = formatCount(documentCount);
  return t`${mentions} ${plural(mentionCount, { one: 'mention', other: 'mentions' })} in ${documents} ${plural(documentCount, { one: 'document', other: 'documents' })}`;
}

export function originLabel(entry: CodexEntry): string {
  if (entry.origin === 'agent') return t`Drafted by the agent`;
  if (entry.origin === 'import') return t`Imported`;
  return t`Written by hand`;
}

/** The refusal's words for the status line: the first per-op failure when the batch names one. */
export function refusal(error: CommandError): string {
  const first = error.details?.failures?.[0];
  return first ? explain({ ...error, message: first.message, correctiveHint: first.correctiveHint }) : explain(error);
}

/** The id `codex.upsert` created, from the digest it returns. `undefined` when the outcome carries none. */
export function createdEntryId(outcome: Outcome): string | undefined {
  if (!outcome.ok) return undefined;
  const result = outcome.value.result as { created?: unknown } | null;
  const created = Array.isArray(result?.created) ? result.created : [];
  const first: unknown = created[0];
  return typeof first === 'string' ? first : undefined;
}
