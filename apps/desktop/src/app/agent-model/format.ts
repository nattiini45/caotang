/**
 * The agent panel's words for a turn's state and time (agent-harness §8, §7.1, §4): the step rewind menu and its external-tool
 * note, the phase labels, whether a turn is settled or can be saved as a macro, the permission-mode hints, ask-back options,
 * the clock, the live spend line, elapsed time and a card's elapsed time. Pure over the turn view (turn.ts).
 */
import { t } from '@lingui/core/macro';
import { STEP_EXTERNAL_CHECKPOINT_NOTE, type AskBack, type PermissionMode, type StatusCard, type TurnPhase } from '@caotang/harness';
import { numberFormat } from '@caotang/i18n';
import { formatterLocale } from '../../i18n/format-locale.js';
import type { TurnView } from './turn.js';

/* lingui-set comment="Agent status sentences. Interpolated values: progress, total and cached are counts, call is a call number, cause is a reason." */

/**
 * The rewind menu of one step of a finished turn: shown for a step whose restore would take something back, and for a step that called
 * an outside tool, which carries the scope note on its own menu (extensibility §6): restoring puts back Caotang's own changes only.
 */
export function stepMenuOf(card: Pick<StatusCard, 'tool' | 'status' | 'mayHaveActed'>, restorable: boolean): { readonly show: boolean; readonly note?: string } {
  // A call that was sent and then timed out or was cancelled counts too: the server may have acted, and a restore does not reach it.
  const external = (card.status === 'done' || card.mayHaveActed === true) && card.tool.startsWith('mcp__');
  return { show: restorable || external, ...(external ? { note: STEP_EXTERNAL_CHECKPOINT_NOTE } : {}) };
}

const PHASE_LABELS: Readonly<Record<TurnPhase | 'idle', string>> = Object.freeze({
  get started() { return t`Reading the project`; },
  get planning() { return t`Planning`; },
  get 'awaiting-approval'() { return t`Waiting for your decision`; },
  get running() { return t`Applying`; },
  get retrying() { return t`Trying again`; },
  get done() { return t`Done`; },
  get failed() { return t`Stopped`; },
  get cancelled() { return t`Cancelled`; },
  get idle() { return t`Idle`; },
});

/** The line that names a phase, for the panel's status. The turn is in one of these at any moment. */
export function phaseLabel(phase: TurnPhase | 'idle'): string {
  return PHASE_LABELS[phase] ?? PHASE_LABELS.idle;
}

/** A turn that has settled: its report is in, and nothing more will arrive for it. */
export function isSettled(turn: TurnView): boolean {
  return turn.report !== null;
}

/**
 * Whether "Save as macro…" is offered under a turn (extensibility.md §10): the turn applied a plan card the writer approved, and the card
 * has steps. A card the mode approved was not the writer's decision, a plan that did not run is not one to repeat, and a turn that ran a
 * macro already is one.
 */
export function savesAsMacro(turn: TurnView): boolean {
  const report = turn.report;
  if (report === null || report.status !== 'applied' || report.stop !== undefined) return false;
  if (turn.command?.startsWith('macro-') === true) return false;
  if (turn.plan === null || turn.plan.steps.length === 0 || turn.plan.steps.some((step) => step.status === 'refused')) return false;
  return report.cards.some((card) => (card.kind === 'plan' || card.kind === 'confirm') && card.decision === 'approved');
}

/** What each permission mode does, in the words the mode control carries as its hint (agent-harness §4). */
export const MODE_HINTS: Readonly<Record<PermissionMode, string>> = Object.freeze({
  get 'plan-only'() { return t`Reads run. Every write is refused and kept as a plan you can run later.`; },
  get ask() { return t`Plan and confirm cards wait for your decision unless an eligible Settings allow rule approves them.`; },
  get 'accept-edits'() { return t`Cards that change the project’s own text or fields (including dialogue drafts, prompt drafts and storyboard shots) are approved as shown. Everything else asks.`; },
  get auto() { return t`Every card of the agent’s own tools is approved as shown, inside the turn’s budgets.`; },
});

/** The options an ask-back offers, as the words the card shows. An empty list is shown as the reason alone. */
export function askBackOptions(askBack: AskBack): readonly string[] {
  return askBack.options.filter((option) => option.trim() !== '');
}

/** Active time as m:ss, the way the spend line and the limit read. */
export function formatClock(milliseconds: number): string {
  const seconds = Math.floor(Math.max(0, milliseconds) / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/**
 * The live spend line (agent-harness §7.1): what the run has used of each limit the writer set, and the time worked. A figure with no
 * limit is shown on its own. `undefined` before the first model call, and for a turn that reported no spend. Token figures are
 * grouped in the formatter locale (i18n.md §4.2); money keeps its fixed four-decimal cost reading.
 */
export function spendLine(run: TurnView['run'], locale: string = formatterLocale()): string | undefined {
  if (run === null) return undefined;
  const { spend, limits } = run;
  const count = numberFormat(locale);
  const tokens = count.format(spend.promptTokens + spend.completionTokens);
  const tokenLimit = limits.maxTokens === undefined ? undefined : count.format(limits.maxTokens);
  const parts = [tokenLimit === undefined
    ? t({ message: `${tokens} tokens used`, comment: 'Live token spend; tokens is a locale-formatted count.' })
    : t({ message: `${tokens} of ${tokenLimit} tokens used`, comment: 'Live token spend against its limit; both values are locale-formatted counts.' })];
  if (spend.costUsd !== undefined || limits.maxCostUsd !== undefined) {
    const cost = `$${(spend.costUsd ?? 0).toFixed(4)}`;
    const costLimit = limits.maxCostUsd === undefined ? undefined : `$${limits.maxCostUsd.toFixed(4)}`;
    parts.push(costLimit === undefined ? cost : t({ message: `${cost} of ${costLimit}`, comment: 'Live USD spend against its USD limit; values include the currency sign.' }));
  }
  if (limits.maxSteps !== undefined) {
    const steps = count.format(spend.steps);
    const stepLimit = count.format(limits.maxSteps);
    parts.push(t({ message: `${steps} of ${stepLimit} steps`, comment: 'Completed agent steps against the allowed total; values are formatted counts.' }));
  }
  const worked = formatClock(spend.activeMs);
  const timeLimit = limits.maxActiveMs === undefined ? undefined : formatClock(limits.maxActiveMs);
  parts.push(timeLimit === undefined
    ? t({ message: `${worked} worked`, comment: 'Active work time; worked is minutes:seconds, not wall-clock time.' })
    : t({ message: `${worked} worked of ${timeLimit} allowed`, comment: 'Active work time, then the active time the writer allowed; both values are minutes:seconds, not wall-clock time.' }));
  return parts.join(' · ');
}

/**
 * The elapsed time of a call, in the words the panel's timer shows: tenths of a second under a minute, then minutes and
 * seconds. A call that has not started has no elapsed time to show (agent-harness §8).
 */
export function formatElapsed(milliseconds: number): string {
  const safe = Math.max(0, milliseconds);
  if (safe < 60_000) {
    const seconds = numberFormat(formatterLocale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(safe / 1000);
    return t({ message: `${seconds} s`, comment: 'Elapsed seconds, with one decimal place; s is the unit abbreviation.' });
  }
  const wholeSeconds = Math.floor(safe / 1000);
  const count = numberFormat(formatterLocale());
  const minutes = count.format(Math.floor(wholeSeconds / 60));
  const seconds = count.format(wholeSeconds % 60);
  return t({ message: `${minutes} min ${seconds} s`, comment: 'Elapsed minutes and remaining seconds, each a formatted count.' });
}

/**
 * The time a status card has run for: its start to its finish, or to `now` while it still runs. Undefined for a card that has
 * not started, which includes one still waiting for its approval.
 */
export function elapsedOf(card: StatusCard, now: number): number | undefined {
  if (card.startedAt === undefined) return undefined;
  return (card.finishedAt ?? now) - card.startedAt;
}
