/**
 * The agent panel's card views (agent-harness §8): a running external call's progress bar or counter and words, a delegated
 * agent's card with its standing, scope, notes and trace rows, and the words a plan step carries when a delegated agent
 * proposed it. Pure over the harness StatusCard; the turn shapes live in turn.ts.
 */
import { plural, select, t } from '@lingui/core/macro';
import { phraseFor, type PlanStepView, type StatusCard } from '@caotang/harness';
import { isolate } from '@caotang/i18n';
import { renderRef, WRITER_VALUE_KEYS } from '../../i18n/render-ref.js';

/* lingui-set comment="Agent status sentences. Interpolated values: progress, total and cached are counts, call is a call number, cause is a reason." */

/** How a running external call's progress reads on its card: a bar when the server gave a total, a counter when it did not, and its words. */
export interface ProgressCardView {
  /** 0 to 1 when the server gave a total; absent otherwise. */
  readonly fraction?: number;
  /** The same in words, so the bar is never the only signal. */
  readonly label: string;
  /** The server's own message, plain text, at most 200 characters (mcp-client progress.ts). Absent when it sent none. */
  readonly message?: string;
}

const countOf = (value: number): string => String(Math.round(value * 100) / 100);

/** The progress a running card shows, or `undefined` when it has none to show (a finished card shows none). */
export function progressViewOf(card: Pick<StatusCard, 'status' | 'progress'>): ProgressCardView | undefined {
  const { progress } = card;
  if (card.status !== 'running' || progress === undefined) return undefined;
  const message = progress.message === undefined ? {} : { message: progress.message };
  if (progress.total === undefined) return { label: t`Progress: ${{ progress: countOf(progress.progress) }}`, ...message };
  return {
    fraction: Math.min(1, Math.max(0, progress.progress / progress.total)),
    label: t`${{ progress: countOf(progress.progress) }} of ${{ total: countOf(progress.total) }}`,
    ...message,
  };
}

/**
 * A delegated agent's call as the panel words it (agent-harness §8): no new card kind, the `agent.delegate` call's own card with the
 * agent's name, the calls reserved for it, how it stands in words (never colour alone), its brief and notes to open, and its own trace
 * rows. `undefined` for any other call.
 */
export interface DelegationCardView {
  readonly title: string;
  readonly reserved: string;
  /** How the agent stands, in words: the status pill says the call's state, and this says what the agent did. */
  readonly standing: string;
  readonly brief: string;
  readonly scope: readonly string[];
  readonly result: string | undefined;
  readonly proposed: string | undefined;
  readonly trace: readonly { readonly key: string; readonly text: string }[];
}

const TRACE_OUTCOME: Readonly<Record<'ok' | 'refused' | 'not-run', string>> = {
  get ok() { return t`done`; },
  get refused() { return t`refused`; },
  get 'not-run'() { return t`proposed, not run`; },
};

export function delegationViewOf(card: StatusCard): DelegationCardView | undefined {
  const { delegation } = card;
  if (delegation === undefined) return undefined;
  const calls = delegation.reserved;
  const outcome = delegation.outcome;
  const standing = t({ message: select(outcome, { running: 'Working', done: 'Finished', partial: 'Stopped before it finished', other: 'Failed' }), comment: 'Outcome of a delegated agent; partial means stopped before completion.' });
  const proposed = delegation.proposed ?? 0;
  const scope = card.args['scope'];
  return {
    title: delegation.agent === 'reader' ? t`Reader agent` : t`General agent`,
    reserved: t({ message: plural(calls, { one: '# model call reserved', other: '# model calls reserved' }), comment: 'Number of model calls reserved for the delegated agent.' }),
    standing,
    brief: typeof card.args['brief'] === 'string' ? card.args['brief'] : '',
    scope: Array.isArray(scope) ? scope.filter((entry): entry is string => typeof entry === 'string') : [],
    result: delegation.result,
    proposed:
      proposed === 0 ? undefined : t({ message: plural(proposed, {
        one: '# step proposed. None has run: a step only runs if it is in a plan you approve.',
        other: '# steps proposed. None has run: a step only runs if it is in a plan you approve.',
      }), comment: 'Delegated proposals are not executed; proposed is the number of suggested steps.' }),
    trace: delegation.trace.map((row, index) => {
      const phrase = phraseFor(row.tool, row.params);
      const content = phrase.contentRef === undefined ? phrase.content : renderRef(phrase.contentRef, { userValues: WRITER_VALUE_KEYS });
      return { key: `${row.callId}:${index}`, text: `${content} — ${TRACE_OUTCOME[row.outcome]}` };
    }),
  };
}

/** The words a plan step carries when a delegated agent proposed it, or `undefined` for a step the agent did not propose (or the writer edited). */
export function proposedByWords(step: PlanStepView): string | undefined {
  if (step.proposedBy === undefined) return undefined;
  const proposedBy = step.proposedBy;
  const agent = isolate(proposedBy);
  return t({ message: select(proposedBy, {
    reader: 'Proposed by the reader agent',
    general: 'Proposed by the general agent',
    other: `Proposed by the ${agent} agent`,
  }), comment: 'Names the agent that proposed this step. agent is an isolated identifier for an unknown agent.' });
}
