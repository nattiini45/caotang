/** cards — the card decision loop: item views, retries, ghost previews and the approve/refuse ladder. Linked onto the loop context by `loop.ts`. */

import { ok, type CommandError, type Result } from '@caotang/bus';
import { refusal } from '../../errors.js';
import { planStepCallId, type PlanPreflight, type PlanStep } from '../../plan.js';
import { canonicalJson } from '../../util.js';
import { cardDecisionTable, decideCard as stepCardDecision, type CardDecisionEvent, type CardDecisionState } from '../card-decision.js';
import type { DelegateParams } from '../../tools/delegate.js';
import { canAdvance, MODEL_BACKED_TOOLS as MODEL_BACKED, planCardOf, stagedOf, type EditableSteps, type PlanCardView } from '../cards.js';
import { type Decision, type PendingCard } from '../events.js';
import { type SceneProposal } from '../drafting.js';
import type { CritiqueNote } from '../roles.js';
import { previewFor } from '../ports.js';
import { cautionOf, type ApprovalCaution, type CardHit, type QuoteFinding } from '@caotang/mcp-client';
import { quotedProjectText } from '../egress-check.js';
import { scanForInjection } from '../untrusted.js';
import { estimateModelHookRequest, MODEL_HOOK_OUTPUT_TOKENS, sameModelHook } from '../../model-hooks.js';
import type { Turn, Decided, CardStart } from './types.js';
import { callIdFor, MAX_CARD_HITS, ranAt, SKILL_BEFORE_DRAFT, skillDraftBlocked, noticeFor } from './wording.js';
import { checkStop } from './stop.js';
import { toolStep } from './tools.js';
import type { LoopContext } from './context.js';
export interface CardsApi {
  cardOf(turn: Turn, editable: EditableSteps, from: number, revision: number, kind: 'plan' | 'confirm', notice: string | undefined, ): { readonly card: PlanCardView; readonly preflight: PlanPreflight } | { readonly refused: CommandError };
  cautionFor(turn: Turn, editable: EditableSteps, from: number): ApprovalCaution | undefined;
  redraft(turn: Turn, editable: EditableSteps, which: (index: number) => boolean, revise?: { readonly notes: readonly CritiqueNote[] }): Promise<{ readonly editable: EditableSteps; readonly refusal?: string }>;
  showGhosts(turn: Turn, editable: EditableSteps, kind: 'plan' | 'confirm', prefix: string): void;
  decideOrStop(turn: Turn, pending: PendingCard): Promise<Decision>;
  decideCard(turn: Turn, kind: 'plan' | 'confirm', prefix: string, start: CardStart): Promise<Decided>;
  decideLoop(turn: Turn, kind: 'plan' | 'confirm', prefix: string, start: CardStart): Promise<Decided>;
}

export function createCards(ctx: LoopContext): CardsApi {
  const { asksWriter, automaticRuleValid, awaited, cardFor, chapterPlan, draftFor, emit, flushHooks, guardRepeats, harness, holdToBudget, hookRoute, loadedExternal, logCard, logDecision, modelHookOutput, moveCard, now, options, phase, planRunPrefix, policyOf, rewrittenBy, riskOf, ruleOf, trace, withLoadHint } = ctx;

  /**
   * The preflight and the card of an editable plan from `from` on. A card whose preflight refuses a
   * step is still returned, not approvable, so the user can edit it or cancel it. `refused` means the
   * plan could not be checked at all, which is a defect in the steps the loop built (the harness's
   * own plan schema refused them), and the turn fails by naming it.
   */
  function cardOf(
    turn: Turn,
    editable: EditableSteps,
    from: number,
    revision: number,
    kind: 'plan' | 'confirm',
    notice: string | undefined,
  ): { readonly card: PlanCardView; readonly preflight: PlanPreflight } | { readonly refused: CommandError } {
    if (skillDraftBlocked(editable)) return { refused: refusal('invalid-params', SKILL_BEFORE_DRAFT, { correctiveHint: 'load the skill in a read-only reply first' }) };
    // The native steps are checked as one plan, so a step may name what an earlier native step creates. An external step is
    // not a native tool, so the harness cannot check it; its call checks it against the server's pinned schema (mcp.invoke),
    // and its row here is ready. Both are read from the same `from`, so a resumed card checks only what has not run.
    const nativeAt = editable.steps.flatMap((step, index) => (loadedExternal(step.tool) === undefined ? [index] : []));
    const nativeFrom = nativeAt.filter((index) => index < from).length;
    const checked: Result<PlanPreflight, CommandError> =
      nativeAt.length === 0
        ? ok({ ok: true, steps: [] })
        : harness.previewPlan({ steps: nativeAt.map((index) => toolStep(editable.steps[index] as PlanStep)) }, {
            turnId: turn.id,
            from: nativeFrom,
            proposals: nativeAt.map((index) => editable.proposals[index]),
          });
    // A hook that spoke while the card was checked is kept on the turn before the card is shown (hooks.md §7).
    flushHooks(turn);
    if (!checked.ok) return { refused: checked.error };
    const external = editable.steps.flatMap((step, index) =>
      index < from || loadedExternal(step.tool) === undefined ? [] : [{ index, tool: step.tool, expect: step.expect, status: 'ready' as const }],
    );
    const preflight: PlanPreflight = {
      ok: checked.value.ok,
      steps: [
        ...checked.value.steps.map((entry) => ({
          ...entry,
          index: nativeAt[entry.index] ?? entry.index,
          ...(entry.error === undefined ? {} : { error: withLoadHint(entry.tool, entry.error) }),
        })),
        ...external,
      ].sort(
        (a, b) => a.index - b.index,
      ),
    };
    const previews = editable.steps.map((step, index) => previewFor(harness.state, step.tool, step.params, editable.proposals[index]));
    const chapterNotices = editable.steps.flatMap((step, index) => {
      if (index < from || step.tool !== 'agent.delegate' || step.params['fanOut'] !== 'per-chapter' || !preflight.steps.some((row) => row.index === index && row.status === 'ready')) return [];
      const planned = chapterPlan(turn, step, step.params as unknown as DelegateParams);
      return planned.ok ? [planned.value.notice] : [planned.error.message];
    });
    const cardNotice = [...(notice === undefined ? [] : [notice]), ...chapterNotices].join(' ');
    const staged = editable.proposals.map((proposal) => stagedOf(proposal));
    // A step equal to one a delegated agent proposed carries its badge; an edited step is a different step and has none.
    const proposedBy = editable.steps.map((step) => {
      const key = canonicalJson({ tool: step.tool, params: step.params });
      return turn.proposals.find((entry) => entry.key === key)?.agent;
    });
    const caution = cautionFor(turn, editable, from);
    const liveModelHooks = turn.modelHooks.length > 0 && turn.modelHookRoute !== undefined && hookRoute(turn.pins.profileId)?.identity === turn.modelHookRoute.identity
      && harness.readPolicy() === turn.requestReadPolicy ? harness.modelHooks() : [];
    const outputTokens = liveModelHooks.length === 0 ? 0 : modelHookOutput();
    const modelHooks = outputTokens === 0 || outputTokens > MODEL_HOOK_OUTPUT_TOKENS ? undefined : editable.steps.map((step, index) => {
      if (index < from || !nativeAt.includes(index) || !preflight.steps.some((row) => row.index === index && row.status === 'ready')) return [];
      const seen = new Set<string>();
      return turn.modelHooks.flatMap((hook) => {
        const key = JSON.stringify([hook.event, hook.id]);
        if (hook.event === 'turn.end' || hook.tool !== step.tool || seen.has(key) || rewrittenBy.get(step)?.has(hook.id) === true) return [];
        seen.add(key);
        if (!liveModelHooks.some((live) => sameModelHook(live, hook))) return [];
        const messages = harness.modelHookInput(hook, step.params, editable.proposals[index]);
        return messages === undefined ? [] : [estimateModelHookRequest(hook, messages, outputTokens)];
      });
    });
    const card = planCardOf({
      id: `${turn.id}:card`,
      turnId: turn.id,
      kind,
      revision,
      previewRevision: revision,
      from,
      state: editable,
      preflight,
      previews,
      risks: editable.steps.map((step) => riskOf(step.tool)),
      staged,
      ...(modelHooks === undefined ? {} : { modelHooks }),
      ...(turn.contextOverrides === undefined ? {} : { contextOverrides: turn.contextOverrides }),
      ...(turn.replyCut ? { replyCut: true } : {}),
      ...(proposedBy.some((agent) => agent !== undefined) ? { proposedBy } : {}),
      ...(cardNotice === '' ? {} : { notice: cardNotice }),
      ...(caution === undefined ? {} : { caution }),
    });
    return { card, preflight };
  }

  /**
   * What a card says beside its steps (issue #54): the outside text the turn read before it, and for each external write still to run the
   * project text its arguments quote and what the scan finds in them and in the tool's description. Information: it never refuses a step.
   */
  function cautionFor(turn: Turn, editable: EditableSteps, from: number): ApprovalCaution | undefined {
    const quotes: QuoteFinding[] = [];
    const hits: CardHit[] = [];
    const leads: string[] = [];
    let second = false;
    for (const [index, step] of editable.steps.entries()) {
      const external = loadedExternal(step.tool);
      if (index < from || ranAt(editable, index) || external === undefined || external.effectiveRisk === 'read-auto') continue;
      const found = quotedProjectText(step.params, harness.state).map((quote): QuoteFinding => ({ ...quote, step: index + 1 }));
      const scanned = [...scanForInjection(JSON.stringify(step.params)), ...scanForInjection(external.description)].map((hit): CardHit => ({ kind: hit.kind, excerpt: hit.excerpt }));
      const caution = cautionOf(external.serverName, { followsUntrusted: turn.taintedBy, quotes: found, hits: scanned });
      quotes.push(...found);
      hits.push(...scanned);
      if (caution?.lead !== undefined) leads.push(caution.lead);
      second ||= caution?.requiresSecondClick === true;
    }
    if (turn.taintedBy.length === 0 && quotes.length === 0 && hits.length === 0) return undefined;
    return {
      followsUntrusted: turn.taintedBy.map((source) => source.label),
      quotes,
      hits: hits.slice(0, MAX_CARD_HITS),
      ...(leads.length === 0 ? {} : { lead: leads.join(' ') }),
      requiresSecondClick: second,
    };
  }

  /**
   * Brings the drafts a card needs up to date. A draft that fails is named and the card kept as it was.
   * `which` picks the steps to draft again, and only a model-backed step is ever drafted.
   */
  async function redraft(turn: Turn, editable: EditableSteps, which: (index: number) => boolean, revise?: { readonly notes: readonly CritiqueNote[] }): Promise<{ readonly editable: EditableSteps; readonly refusal?: string }> {
    if (skillDraftBlocked(editable)) return { editable, refusal: SKILL_BEFORE_DRAFT };
    const proposals = [...editable.proposals];
    const stale = [...editable.stale];
    for (const [index, step] of editable.steps.entries()) {
      if (!which(index)) continue;
      // A step with no draft has nothing to make again: its preflight runs when the card is shown, so its flag is cleared here.
      if (!MODEL_BACKED.has(step.tool)) {
        stale[index] = false;
        continue;
      }
      const drafted = await draftFor(turn, step, revise);
      if (!drafted.ok) return { editable, refusal: drafted.message };
      proposals[index] = drafted.proposal;
      stale[index] = false;
    }
    return { editable: { ...editable, proposals, stale } };
  }

  /** The ghost-preview handoff (agent-harness §8), for each drafted scene a card shows that has not run. */
  function showGhosts(turn: Turn, editable: EditableSteps, kind: 'plan' | 'confirm', prefix: string): void {
    for (const [index, step] of editable.steps.entries()) {
      const proposal = editable.proposals[index] as SceneProposal | undefined;
      if (step.tool !== 'scene.draft' || ranAt(editable, index) || proposal === undefined) continue;
      const title = typeof step.params['doc'] === 'string' ? step.params['doc'] : '';
      emit({
        type: 'ghost',
        turnId: turn.id,
        callId: callIdFor(kind, prefix, index),
        docTitle: title,
        text: proposal.text,
        words: proposal.words,
        ...(proposal.cut === true ? { cut: true } : {}),
        ...(proposal.review !== undefined
          ? { review: { notes: proposal.review.notes, introduced: proposal.review.introduced.length, ...(proposal.review.critiqueError !== undefined ? { critiqueError: proposal.review.critiqueError } : {}), revisions: proposal.review.revisions } }
          : {}),
      });
    }
  }

  /**
   * Asks for the card's decision, and answers it with a cancel when the writer stops the turn first, whether or not the decider
   * ever answers. An approval that arrives with the signal already fired is a cancel too: Stop wins the race, and nothing runs.
   */
  async function decideOrStop(turn: Turn, pending: PendingCard): Promise<Decision> {
    const { signal } = turn;
    turn.deciding = true;
    // The time a card waits for the writer is not work (agent-harness §7.1).
    turn.meter?.pauseClock();
    try {
      if (signal === undefined) return await options.decide(pending);
      let release = (): void => {};
      const stopped = new Promise<Decision>((resolve) => {
        const onAbort = (): void => resolve({ action: 'cancel' });
        if (signal.aborted) return onAbort();
        signal.addEventListener('abort', onAbort, { once: true });
        release = () => signal.removeEventListener('abort', onAbort);
      });
      try {
        const decided = await Promise.race([options.decide(pending), stopped]);
        return signal.aborted ? { action: 'cancel' } : decided;
      } finally {
        release();
      }
    } finally {
      turn.meter?.resumeClock();
      turn.deciding = false;
    }
  }

  /**
   * Shows a card and asks for decisions until the user approves or cancels. An edit or a retry is
   * checked and the card is shown again, so an approval always covers the card as it now stands
   * (agent-harness §2). An edit that cannot be applied is refused by name, and the last good card stays.
   */
  async function decideCard(turn: Turn, kind: 'plan' | 'confirm', prefix: string, start: CardStart): Promise<Decided> {
    const decided = await decideLoop(turn, kind, prefix, start);
    if (start.nested !== true) await logDecision(turn, decided);
    return decided;
  }

  async function decideLoop(turn: Turn, kind: 'plan' | 'confirm', prefix: string, start: CardStart): Promise<Decided> {
    let state: CardDecisionState = { kind: 'shown', editable: start.editable, revision: start.revision, notice: start.notice, edits: 0, retries: 0, stalls: 0 };
    const move = (event: CardDecisionEvent): CardDecisionState => {
      const next = stepCardDecision(state, event);
      if (next !== state) trace({ kind: 'machine', at: now(), turnId: turn.id, machine: cardDecisionTable.id, from: state.kind, event: event.type, to: next.kind });
      return next;
    };
    for (;;) {
      if (state.kind === 'approved' || state.kind === 'cancelled' || state.kind === 'staged' || state.kind === 'refused') {
        const { kind: settled, ...result } = state;
        return { settled, ...result };
      }
      if (state.kind === 'revising') {
        const editable = state.previous.editable;
        const wanted = state.revise;
        const at = editable.steps.findIndex((_step, index) => callIdFor(kind, prefix, index) === wanted.callId);
        const proposal = at === -1 ? undefined : (editable.proposals[at] as SceneProposal | undefined);
        // Only the ticked notes of that draft's review steer the round; a ghost whose review is gone revises nothing.
        const notes = proposal?.review?.notes.filter((note) => wanted.noteIds.includes(note.id)) ?? [];
        if (at === -1 || notes.length === 0) {
          state = move({ type: 'redrafted', editable });
          continue;
        }
        const result = await redraft(turn, editable, (index) => index === at, { notes });
        state = move({ type: 'redrafted', ...result });
        continue;
      }
      if (state.kind === 'retrying') {
        const editable = state.previous.editable;
        const result = await redraft(turn, editable, (index) => !ranAt(editable, index));
        state = move({ type: 'redrafted', ...result });
        continue;
      }
      if (state.kind === 'editing') {
        const next = state.next;
        const result = await redraft(turn, next, (index) => next.stale[index] === true);
        state = move({ type: 'redrafted', ...result });
        continue;
      }
      const { editable, revision, notice } = state;
      // Before the card is shown, so a stop leaves no pending card behind.
      checkStop(turn);
      const shown = cardOf(turn, editable, start.from, revision, kind, notice);
      state = move({ type: 'show' });
      if ('refused' in shown) {
        state = move({ type: 'refuse', error: shown.refused });
        continue;
      }
      // The mode answers a card it approves, as shown, without asking. Everything else is the writer's: an external write, a card
      // with a refused, stale or cut step, a card that needs the writer's leave. A budget the card would pass stops the turn first.
      const policy = policyOf(turn);
      const remaining = editable.steps.filter((_, index) => index >= start.from && !ranAt(editable, index));
      const writes = remaining.filter((step) => riskOf(step.tool) !== 'read');
      const facts = { tools: writes.map((step) => step.tool), external: remaining.some((step) => loadedExternal(step.tool) !== undefined) };
      const rules = writes.flatMap((step) => {
        const rule = ruleOf(step, turn.id).allow;
        return rule === undefined || policy.approves({ tools: [step.tool], external: false }) ? [] : [{ step, rule }];
      });
      // A rule that asks makes the card the writer's in every mode.
      const auto =
        // A session that stages every write answers every card through its decider alone, whatever the mode or an allow rule says.
        options.stageEveryWrite !== true &&
        start.humanOnly !== true &&
        !editable.origins.some((origin, index) => index >= start.from && !ranAt(editable, index) && editable.hookRewrites?.[origin] !== undefined) &&
        state.kind === 'shown' &&
        shown.card.approvable &&
        !remaining.some((step) => asksWriter(step, turn.id)) &&
        // Every write step carries its own approval: the mode's or a rule's. The tool-name coverage of the policy check is not
        // enough on its own — a scoped allow approves one call of a tool and not another of the same tool (#520).
        writes.every((step) => policy.approves({ tools: [step.tool], external: false }) || rules.some((approved) => approved.step === step)) &&
        policy.approves({ ...facts, allowedTools: rules.map(({ step }) => step.tool) });
      if (auto) holdToBudget(turn, editable, writes);
      if (start.nested !== true) await logCard(turn, kind, editable, auto ? 'running' : 'awaiting-approval');
      checkStop(turn);
      // Each step that has not run is pending from the moment its card is shown (agent-harness §8).
      for (const [index, step] of editable.steps.entries()) {
        if (ranAt(editable, index)) continue;
        cardFor(turn, callIdFor(kind, prefix, index), step.tool, step.params, 'pending-approval');
      }
      emit({ type: 'plan', turnId: turn.id, card: shown.card, ...(auto ? { auto: true as const } : {}) });
      showGhosts(turn, editable, kind, prefix);
      if (auto) {
        const hold = await options.beforeAutoApply?.(shown.card);
        checkStop(turn);
        if (typeof hold === 'string') {
          state = move({ type: 'hold', reason: hold });
          continue;
        }
        if (rules.length > 0) {
          if (rules.some(({ step, rule }) => !automaticRuleValid(turn, step, rule))) {
            state = move({ type: 'refuse', error: refusal('permission-denied', 'The automatic approval changed while the card was being prepared, so it was not recorded or applied.', { correctiveHint: 'check the current rules and mode, then send the request again' }) });
            continue;
          }
          try {
            guardRepeats(turn, writes);
          } catch (error) {
            for (const card of [...turn.statusCards]) if (canAdvance(card.status, 'cancelled')) moveCard(turn, card.id, 'cancelled');
            throw error;
          }
          const approvals = rules.map(({ step, rule }) => {
            const index = editable.steps.indexOf(step);
            const callId = callIdFor(kind, prefix, index);
            const auditCallId = kind === 'plan' && !awaited(step.tool) ? planStepCallId(planRunPrefix(editable, start.from, prefix, index), index) : callId;
            return { step, rule, callId, auditCallId };
          });
          const committed = await turn.run?.append(approvals.map(({ step, rule, auditCallId }) => ({ t: 'rule.approved', turnId: turn.id, callId: auditCallId, tool: step.tool, rule })));
          if (committed !== true) {
            state = move({ type: 'hold', reason: 'The automatic approval could not be recorded. Review this card yourself, or fix project storage and try again.' });
            for (const { step } of rules) turn.automaticRules.delete(step);
            continue;
          }
          for (const { step, rule, callId } of approvals) {
            trace({ kind: 'rule.approved', at: now(), turnId: turn.id, callId, tool: step.tool, rule });
            turn.automaticRules.set(step, rule);
          }
        }
        state = move({ type: 'approve', auto: true, approvable: true, canAcceptCut: false, notice: '' });
        continue;
      }
      phase(turn, 'awaiting-approval');
      // With nobody to ask, a card the mode did not approve is cancelled.
      const decision: Decision = policy.noHuman ? { action: 'cancel' } : await decideOrStop(turn, { kind, turnId: turn.id, card: shown.card } satisfies PendingCard);

      if (decision.action === 'cancel') {
        state = move({ type: 'cancel' });
        continue;
      }
      if (decision.action === 'stage') {
        state = move({ type: 'stage' });
        continue;
      }
      if (decision.action === 'approve') {
        if (shown.card.approvable || (decision.acceptTruncated === true && shown.card.canAcceptCut)) {
          for (const step of editable.steps) turn.automaticRules.delete(step);
        }
        state = move({ type: 'approve', approvable: shown.card.approvable, canAcceptCut: shown.card.canAcceptCut, acceptTruncated: decision.acceptTruncated, notice: noticeFor(shown.card) });
        continue;
      }
      if (decision.action === 'retry') {
        state = move({ type: 'retry' });
        continue;
      }
      if (decision.action === 'revise') {
        state = move({ type: 'revise', callId: decision.callId, noteIds: decision.noteIds });
        continue;
      }
      state = move({ type: 'edit', edits: decision.edits });
    }
  }

  return { cardOf, cautionFor, redraft, showGhosts, decideOrStop, decideCard, decideLoop };
}
