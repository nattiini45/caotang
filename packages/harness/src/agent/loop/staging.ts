/** staging — drafting a plan model-backed steps and preparing proposal previews before anything is shown. Linked onto the loop context by `loop.ts`. */

import { ContextError, type AgentTask, type ContextOverrides, type PromptPreview } from '@caotang/context';
import { getBody, getRevision, type TreeNode } from '@caotang/store';
import { dialogueDraftTool, resolveContainer } from '@caotang/dialogue';
import { stagePromptDraftTool, stagePromptVariantTool } from '@caotang/video-prompt-pack';
import { type PlanStep } from '../../plan.js';
import { DOCUMENT, descendantsOf, resolveNode } from '../../resolve.js';
import { CONTINUITY_MAX_DOCS, SYNOPSIS_MAX_DOCS } from '../../tools/ports.js';
import { countIn, heldFile } from '../../tools/coherence.js';
import { computeDeterministic } from '@caotang/coherence';
import { skillBlock } from '../../tools/skills.js';
import { MODEL_BACKED_TOOLS as MODEL_BACKED, reviewCostAt, transcriptionCostAt } from '../cards.js';
import { stepLimitWords } from '../budget.js';
import { complete, continuityRole, dialogueRole, draftDialogue, draftScene, fillSynopses, sceneRole, scanContinuity, synopsisRole, type FindingsProposal, type SceneProposal, type SynopsisDoc, type SynopsisProposal } from '../drafting.js';
import type { ScanOnce } from '../draft-review.js';
import type { CritiqueNote, DraftPayload, Handoff } from '../roles.js';
import { synopsisInstruction, synopsisSourceView } from '../synopsis.js';
import { refusalSentence } from '../protocol.js';
import { sceneDraftPreflight, shotsDeriveScenePreflight } from '../ports.js';
import { appendLanguageLine, dropLinesOf, mergePreviews, type AssembledCall, type ContextRequest } from '../context.js';
import { revisionsOf } from '../background.js';
import { continuityTask, sceneTask, spanOf } from '../scene-task.js';
import { DERIVE_SCHEMA_HINT, deriveRole, deriveUserText, parseDeriveReply, storyboardOf } from '../storyboard-model.js';
import type { Turn, Staged, Drafted } from './types.js';
import { refusedDraft, NO_SELECTION, unknownMode, tooCostly, PLAN_ONLY, isWrite, DELEGATE_ALONE, SKILL_BEFORE_DRAFT, HISTORY_BEFORE_WRITE, pendingSkillBefore } from './wording.js';
import { checkStop } from './stop.js';
import type { LoopContext } from './context.js';
export interface StagingApi {
  stage(turn: Turn, steps: readonly PlanStep[], options?: { readonly readsRun?: boolean }): Promise<Staged>;
  draftFor(turn: Turn, step: PlanStep, revise?: { readonly notes: readonly CritiqueNote[] }): Promise<Drafted>;
  withSkills(turn: Turn, task: AgentTask, overrides?: ContextOverrides): AgentTask;
  assembleForDraft(turn: Turn, request: ContextRequest): Promise<AssembledCall>;
  draftStep(turn: Turn, step: PlanStep, revise?: { readonly notes: readonly CritiqueNote[] }): Promise<Drafted>;
}

export function createStaging(ctx: LoopContext): StagingApi {
  const { callsLeft, compaction, context, destinationFor, emit, externalRefusal, gateway, guardReadBoundary, harness, hold, limitsFor, modelCall, options, policyOf, promptModel, pushRow, refusedBeforeCard, riskOf, ruleOf, secondRouteProblem, syncSteps, transcriptionRoute } = ctx;

  /**
   * Drafts what a turn's model-backed steps need. Each generation is a model call. A refusal (no such
   * document, an empty draft, a call the turn cannot afford) is returned to the model, and nothing is written.
   */
  async function stage(turn: Turn, steps: readonly PlanStep[], options: { readonly readsRun?: boolean } = {}): Promise<Staged> {
    const proposals: unknown[] = steps.map(() => undefined);
    const refusals: { index: number; tool: string; message: string }[] = [];
    const writes = steps.some((step) => riskOf(step.tool) !== 'read');
    const readOnly = policyOf(turn).readOnly;
    const stepsAllowed = syncSteps(turn);
    let stepsLeft = stepsAllowed;
    const historyAt = writes ? steps.findIndex((step) => step.tool === 'session.history') : -1;
    if (historyAt >= 0) {
      const step = steps[historyAt]!;
      refusedBeforeCard(turn, step, HISTORY_BEFORE_WRITE);
      return { proposals, refusals: [{ index: historyAt, tool: step.tool, message: HISTORY_BEFORE_WRITE }] };
    }
    for (const [index, step] of steps.entries()) {
      checkStop(turn);
      // Plan-only runs reads and refuses every write before it is drafted, so no model call is spent on it (agent-harness §4).
      if (readOnly && isWrite(riskOf(step.tool))) {
        hold(turn, step);
        refusals.push({ index, tool: step.tool, message: PLAN_ONLY });
        refusedBeforeCard(turn, step, PLAN_ONLY);
        continue;
      }
      // A write past the run's step limit is refused before it is drafted, so no model call is spent on it (agent-harness §7.1).
      if (turn.meter !== undefined && riskOf(step.tool) !== 'read') {
        if (stepsLeft < 1) {
          const message = stepLimitWords(turn.meter.limits.maxSteps ?? 0, turn.meter.spend().steps, stepsAllowed);
          refusals.push({ index, tool: step.tool, message });
          refusedBeforeCard(turn, step, message);
          continue;
        }
        stepsLeft -= 1;
      }
      // A delegation's result comes back to the planner before it plans a write, so the writes wait for it: a reply that mixes the two runs neither.
      if (step.tool === 'agent.delegate' && writes) {
        refusals.push({ index, tool: step.tool, message: DELEGATE_ALONE });
        refusedBeforeCard(turn, step, DELEGATE_ALONE);
        continue;
      }
      // An external step the turn has not loaded is refused here, before any draft is made, so nothing runs for it.
      const external = externalRefusal(step.tool);
      if (external !== undefined) {
        refusals.push({ index, tool: step.tool, message: external });
        refusedBeforeCard(turn, step, external);
        continue;
      }
      // A step a deny rule covers is refused here too, before any draft is made, so no model call is spent on it. The harness refuses it
      // again when it runs: this is the card the writer sees, and that is the backstop. A plan the read path runs (every headless plan,
      // and a macro's) is the exception: a read has no draft to spend, so the read path refuses it as it runs with the same words, and
      // the plan's other reads still run, as they do on the planner's own read-only reply.
      const denied = ruleOf(step, turn.id).denied;
      if (denied !== undefined) {
        if (options.readsRun === true && riskOf(step.tool) === 'read') continue;
        const message = refusalSentence(denied.message, denied.correctiveHint);
        refusals.push({ index, tool: step.tool, message });
        refusedBeforeCard(turn, step, message);
        pushRow(turn, { tool: step.tool, callId: `${turn.id}:rule${index}`, outcome: 'refused', code: denied.code, params: step.params }, message);
        continue;
      }
      if (!MODEL_BACKED.has(step.tool)) continue;
      if (pendingSkillBefore(steps, index)) {
        refusals.push({ index, tool: step.tool, message: SKILL_BEFORE_DRAFT });
        refusedBeforeCard(turn, step, SKILL_BEFORE_DRAFT);
        continue;
      }
      const drafted = await draftFor(turn, step);
      if (drafted.ok) {
        proposals[index] = drafted.proposal;
      } else {
        refusals.push({ index, tool: step.tool, message: drafted.message });
        refusedBeforeCard(turn, step, drafted.message);
      }
    }
    return { proposals, refusals };
  }

  /**
   * One step's draft. A step the assembly refuses (`ContextError`) is a refusal to the model, like every other
   * refusal here: the assembly's own checks are the backstop behind the ones this file makes first.
   */
  async function draftFor(turn: Turn, step: PlanStep, revise?: { readonly notes: readonly CritiqueNote[] }): Promise<Drafted> {
    const denied = ruleOf(step, turn.id).denied;
    if (denied !== undefined) return refusedDraft(refusalSentence(denied.message, denied.correctiveHint));
    // The documents the draft reads, as they are before the model is asked: a restored card checks its draft against them.
    turn.reads.set(step, revisionsOf(harness.state, step));
    try {
      return await draftStep(turn, step, revise);
    } catch (error) {
      if (error instanceof ContextError) return refusedDraft(error.message);
      throw error;
    }
  }

  /**
   * A drafting task with the skills this turn has loaded ahead of its request. The writer's own instructions go in the task (L7, which
   * is never cut), under their label, and never in the system role (extensibility §10). A turn that loaded none is unchanged.
   */
  function withSkills(turn: Turn, task: AgentTask, overrides: ContextOverrides | undefined = turn.contextOverrides): AgentTask {
    const loaded = harness.loadedSkills(turn.id);
    return { ...task, ...(overrides === undefined ? {} : { overrides }), ...(loaded.length === 0 ? {} : { instruction: [skillBlock(loaded), '---', task.instruction].join('\n\n') }) };
  }

  async function assembleForDraft(turn: Turn, request: ContextRequest): Promise<AssembledCall> {
    if (context.assembleAsync === undefined) return context.assemble(request);
    let call: AssembledCall;
    try {
      call = await context.assembleAsync(request, turn.signal);
    } catch (error) {
      checkStop(turn);
      throw error;
    }
    checkStop(turn);
    guardReadBoundary(turn);
    return call;
  }

  /**
   * One step's draft. The revision is read before the model is asked, so the draft is staged against the
   * text the model was given, and a document the user changes while it is being written is a conflict.
   */
  async function draftStep(turn: Turn, step: PlanStep, revise?: { readonly notes: readonly CritiqueNote[] }): Promise<Drafted> {
    const { state } = harness;
    // The history every call of this turn may draw on: the turns before it (L6), and their activity rows for the outcomes.
    const readPolicy = harness.readPolicy();
    const history = { turns: turn.priorTurns, activity: harness.log.entries(), sessionKeepTurns: compaction.keepTurns, ...(readPolicy === undefined ? {} : { readPolicy }), ...(ctx.sessionSummary === undefined ? {} : { sessionSummary: ctx.sessionSummary }), ...(turn.languages === undefined ? {} : { languages: turn.languages }) };
    if (step.tool === 'scene.draft') {
      const node = resolveNode(state, String(step.params['doc']), DOCUMENT, 'document', 'params.doc');
      if (!node.ok) return refusedDraft(node.error.message);
      // A mode the schema does not name is refused before the model is asked, by the modes it may be, so no call is spent on a
      // step the plan's preflight would refuse, and the planner is not told about a mode it never sent.
      const asked = step.params['mode'] ?? 'draft';
      if (asked !== 'draft' && asked !== 'continue' && asked !== 'rewrite_selection') return refusedDraft(unknownMode(asked));
      const mode = asked;
      // The placement rule is checked before the model is asked, so no call is spent on a draft the apply would refuse (ports.ts).
      const placed = sceneDraftPreflight({ ...step.params, mode }, state);
      if (placed !== undefined) return refusedDraft(refusalSentence(placed.message, placed.correctiveHint));
      const selection = spanOf(step.params['selection']);
      // A rewrite replaces the text it names. With none there is nothing to rewrite, and no call is spent to find that out.
      if (mode === 'rewrite_selection' && (selection === undefined || selection.exact === '')) return refusedDraft(NO_SELECTION);
      if (callsLeft(turn) < 1) return refusedDraft(tooCostly(step.tool, 1, 0, ctx.maxModelCalls));
      const revision = getRevision(state, node.value.id);
      const brief = String(step.params['instruction'] ?? '');
      // Revise with notes: one drafter round against the ticked notes alone, and never a second review of its answer.
      // The review pipeline is a lazy chunk: it loads only when a draft is reviewed or revised, never on first load.
      const revising = revise === undefined ? undefined : (await import('../draft-review.js')).revisionBrief(brief, revise.notes);
      const instruction = revising ?? brief;
      const targetWords = typeof step.params['target_words'] === 'number' ? step.params['target_words'] : undefined;
      const call = await assembleForDraft(turn, {
      nonce: turn.nonce,
        ...history,
        task: withSkills(turn, sceneTask(node.value.title, node.value.id, mode, instruction, selection, targetWords, step.params['include_forward_outline'] === true), step.contextOverrides),
        role: sceneRole(targetWords, node.value.kind, mode),
        limits: limitsFor(turn, options.role, 'draft'),
      });
      turn.dropped.push(...dropLinesOf(call.prompt));
      // The draft streams into its scene's ghost region as the model writes it, and the first delta empties the region (§8).
      const docTitle = String(step.params['doc'] ?? '');
      emit({ type: 'draft.delta', turnId: turn.id, docTitle, delta: '', start: true });
      const draft = await draftScene(modelCall(turn, { step: 'draft', delta: (delta) => emit({ type: 'draft.delta', turnId: turn.id, docTitle, delta }) }), call.messages);
      if (draft.text.trim() === '') return refusedDraft('the model returned an empty draft for this scene');
      // The review before the ghost (agent-harness §8): when the writer turned it on, the critic reads the draft cold against
      // the brief and the continuity role scans a what-if project carrying it. Both are advisory — a malformed critique is a
      // keyed error beside a draft that is still shown, and the what-if is a clone nothing persists. Only a full draft is
      // reviewed: a continue or rewrite writes a passage, and the what-if scan reads whole bodies.
      const reviewSettings = options.draftReview?.();
      let review: SceneProposal['review'];
      let text = draft.text;
      let words = draft.words;
      let cut = draft.cut;
      if (reviewSettings?.review === true && mode === 'draft' && revise === undefined) {
        const [{ continuityWhatIf, reviewSceneDraft, revisionBrief }, { CRITIQUE_HINT }] = await Promise.all([import('../draft-review.js'), import('../roles.js')]);
        const handoff: Handoff<DraftPayload> = {
          from: 'drafter',
          to: 'critic',
          docId: node.value.id,
          revision,
          agentPath: `${turn.id}/scene.draft`,
          payload: { text: draft.text, words: draft.words, cut: draft.cut, brief: instruction },
        };
        // The scan is zero-model-call work: it runs even when the turn cannot afford the critic. Both clones are discarded.
        // A full scan, not a document scope: a scope that names an empty document is refused, and the before-state of a
        // first draft is exactly that. The introduced-findings diff keeps only what the draft adds, wherever it quotes.
        const scan: ScanOnce = (scanState, _docId) =>
          computeDeterministic(scanState, heldFile(scanState), {
            scope: { mode: 'full' },
            detector: countIn,
          }).drafts;
        const criticInput = {
          parts: call.prompt.parts,
          brief: instruction,
          node: node.value,
          draftText: draft.text,
        };
        let reviewed;
        if (callsLeft(turn) < 1) {
          reviewed = {
            critiqueError: 'the turn cannot afford the critic: its call is over the model-call budget, so only the continuity scan ran',
            continuity: undefined,
            serious: false,
          };
          // The scan is advisory here as the critic is: a scan failure leaves continuity undefined and the draft is still shown.
          try {
            const continuityReport = continuityWhatIf(state, scan, node.value.id, draft.text);
            reviewed = { ...reviewed, continuity: continuityReport, serious: continuityReport.introduced.length > 0 };
          } catch {
            reviewed = { ...reviewed, continuity: undefined, serious: false };
          }
        } else {
          reviewed = await reviewSceneDraft(state, handoff, criticInput, {
            criticComplete: async (messages) => complete(modelCall(turn, { step: 'review' }), [...messages], { jsonSchemaHint: CRITIQUE_HINT }),
            scan,
          });
        }
        // One automatic revise round, only when the writer asked for it and the review found something serious: the drafter
        // runs again with the notes in its brief, counted against the turn budget, and the ghost says it was revised once.
        let revisions: 0 | 1 = 0;
        if (reviewSettings.autoRevise === true && reviewed.serious && callsLeft(turn) >= 1) {
          const notes = reviewed.critique?.notes ?? [];
          const revisedCall = await assembleForDraft(turn, {
            nonce: turn.nonce,
            ...history,
            task: withSkills(turn, sceneTask(node.value.title, node.value.id, mode, revisionBrief(instruction, notes, reviewed.continuity?.introduced ?? []), selection, targetWords, step.params['include_forward_outline'] === true), step.contextOverrides),
            role: sceneRole(targetWords, node.value.kind, mode),
            limits: limitsFor(turn, options.role, 'draft'),
          });
          const revised = await draftScene(modelCall(turn, { step: 'draft' }), revisedCall.messages);
          if (revised.text.trim() !== '') {
            text = revised.text;
            words = revised.words;
            cut = revised.cut;
            revisions = 1;
          }
        }
        review = {
          notes: reviewed.critique?.notes ?? [],
          introduced: reviewed.continuity?.introduced ?? [],
          ...(reviewed.critiqueError === undefined ? {} : { critiqueError: reviewed.critiqueError }),
          revisions,
        };
        emit({
          type: 'review',
          turnId: turn.id,
          callId: `${turn.id}/scene.draft`,
          notes: review.notes.length,
          introduced: review.introduced.length,
          revised: revisions,
          ...(reviewed.critiqueError === undefined ? {} : { critiqueError: reviewed.critiqueError }),
        });
      }
      const proposal: SceneProposal = { text, words, revision, cut, context: call.preview, ...(review === undefined ? {} : { review }) };
      return { ok: true, proposal };
    }
    if (step.tool === 'shots.derive') {
      // The scene is read here and the model proposes its shots. The planner checks the proposal when the port runs
      // (storyboard.md §4), so this only reads the reply's shape and names what it lacks.
      const node = resolveNode(state, String(step.params['doc']), DOCUMENT, 'document', 'params.doc');
      if (!node.ok) return refusedDraft(node.error.message);
      // A prose scene, or an empty one, is refused before the model is asked, in the storyboard's words: those checks need no
      // proposal, so no call is spent on shots the card's preflight would refuse (storyboard.md §4).
      const scene = shotsDeriveScenePreflight(step.params, state);
      if (scene !== undefined) return refusedDraft(refusalSentence(scene.message, scene.correctiveHint));
      if (callsLeft(turn) < 1) return refusedDraft(tooCostly(step.tool, 1, 0, ctx.maxModelCalls));
      const granularity = step.params['granularity'] === 'full-coverage' ? 'full-coverage' : 'key-shots';
      const styleNote = typeof step.params['styleNote'] === 'string' ? step.params['styleNote'] : undefined;
      const reply = await complete(
        modelCall(turn, { step: 'draft' }),
        [
          { role: 'system', content: appendLanguageLine(deriveRole(granularity), turn.languages) },
          { role: 'user', content: deriveUserText(node.value.title, getBody(state, node.value.id), styleNote) },
        ],
        { jsonSchemaHint: DERIVE_SCHEMA_HINT },
      );
      const shots = parseDeriveReply(reply.text);
      return shots.ok ? { ok: true, proposal: shots.value } : refusedDraft(shots.message);
    }
    if (step.tool === 'prompt.draft') {
      // One model call per shot, as the engine stages them (video-prompt-pack.md §6). The budget is checked before any is asked for.
      const shotCount = Array.isArray(step.params['shots']) ? step.params['shots'].length : 0;
      const left = callsLeft(turn);
      if (shotCount > left) return refusedDraft(tooCostly(step.tool, shotCount, left, ctx.maxModelCalls));
      const drafted = await stagePromptDraftTool(step.params, { storyboard: storyboardOf(state), model: promptModel(turn) });
      return drafted.ok ? { ok: true, proposal: drafted.data } : refusedDraft(drafted.message);
    }
    if (step.tool === 'prompt.variant') {
      if (callsLeft(turn) < 1) return refusedDraft(tooCostly(step.tool, 1, 0, ctx.maxModelCalls));
      const drafted = await stagePromptVariantTool(step.params, { storyboard: storyboardOf(state), model: promptModel(turn) });
      return drafted.ok ? { ok: true, proposal: drafted.data } : refusedDraft(drafted.message);
    }
    if (step.tool === 'synopsis.fill') {
      const refs = Array.isArray(step.params['docs']) ? (step.params['docs'] as readonly string[]) : [];
      const nodes: TreeNode[] = [];
      for (const [index, ref] of refs.entries()) {
        const node = resolveNode(state, ref, DOCUMENT, 'document', `docs[${index}]`);
        if (!node.ok) return refusedDraft(node.error.message);
        nodes.push(node.value);
      }
      if (nodes.length > SYNOPSIS_MAX_DOCS) {
        return refusedDraft(`synopsis.fill takes at most ${SYNOPSIS_MAX_DOCS} documents per call, and this one names ${nodes.length}: split them across calls`);
      }
      const left = callsLeft(turn);
      if (nodes.length > left) return refusedDraft(tooCostly(step.tool, nodes.length, left, ctx.maxModelCalls));
      const source = step.params['source'] === 'text' || step.params['source'] === 'notes' ? step.params['source'] : 'both';
      // A synopsis drafted from the notes alone has nothing to draft from when a document has none, and the model would
      // invent one from the title. The refusal says so, and names the sources that still have text.
      const bare = source === 'notes' ? nodes.find((node) => node.notes.trim() === '') : undefined;
      if (bare !== undefined) {
        return refusedDraft(`${bare.title} has no notes, and source "notes" drafts from the notes alone: use source "text" or "both" for it.`);
      }
      const maxWords = typeof step.params['max_words'] === 'number' ? step.params['max_words'] : 50;
      // One call per document, each assembled from the document as `source` names it. The batch's card shows them as one.
      const docs: SynopsisDoc[] = [];
      const previews: PromptPreview[] = [];
      for (const node of nodes) {
        const call = await assembleForDraft(turn, {
          nonce: turn.nonce,
          ...history,
          state: synopsisSourceView(state, node.id, source),
          task: withSkills(turn, { tool: 'synopsis.fill', instruction: synopsisInstruction(node, source), focus: node.id }, step.contextOverrides),
          role: synopsisRole(maxWords),
          limits: limitsFor(turn, options.role, 'summarize'),
        });
        turn.dropped.push(...dropLinesOf(call.prompt));
        docs.push({ id: node.id, messages: call.messages });
        previews.push(call.preview);
      }
      const batch = await fillSynopses(modelCall(turn, { step: 'summarize' }), { docs, maxWords });
      const merged = mergePreviews(previews);
      const proposal: SynopsisProposal = { items: batch.items, cut: batch.cut, ...(merged === undefined ? {} : { context: merged }) };
      return { ok: true, proposal };
    }
    if (step.tool === 'pictures.transcribe') {
      // No image or model call leaves the host while the schedule, both explicitly selected routes and their costs are approved.
      const planned = harness.transcriptionPlan(step.params);
      if (!planned.ok) return refusedDraft(planned.error.message);
      const routeProblem = secondRouteProblem(turn, planned.value);
      if (routeProblem !== undefined) return refusedDraft(routeProblem);
      const readAt = destinationFor(turn, options.role, 'read');
      const costs = transcriptionCostAt(planned.value, gateway, readAt?.profileId ?? turn.pins.profileId, readAt?.model ?? turn.pins.model, readAt?.thinking ?? turn.pins.thinking);
      const primary = transcriptionRoute(turn);
      const second = planned.value.secondRead === undefined ? undefined : transcriptionRoute(turn, planned.value.secondRead);
      return {
        ok: true,
        proposal: {
          ...planned.value,
          ...(costs.total === undefined ? {} : { cost: costs.total }),
          routes: {
            primary: { label: primary.label, model: primary.model },
            ...(second === undefined ? {} : { second: { label: second.label, model: second.model } }),
          },
          routeCosts: {
            ...(costs.primary === undefined ? {} : { primary: costs.primary }),
            ...(costs.second === undefined ? {} : { second: costs.second }),
          },
        },
      };
    }
    if (step.tool === 'coherence.review') {
      // The review's plan, staged with no model call (coherence.md §7 tool 16): the card shows its documents, its cost estimate
      // and its first prompt, and the review runs only after the writer approves that card (`runAwaited`). The cost is the
      // active model's price applied to the plan (cards.ts `reviewCostAt`, which the Findings tab reads too); an unpriced model adds nothing to the proposal.
      const planned = harness.reviewPlan(step.params, step.contextOverrides ?? turn.contextOverrides);
      if (!planned.ok) return refusedDraft(planned.error.message);
      const cost = reviewCostAt(planned.value, gateway, turn.pins.profileId, turn.pins.model, turn.pins.thinking);
      return { ok: true, proposal: cost === undefined ? planned.value : { ...planned.value, cost } };
    }
    if (step.tool === 'dialogue.draft') {
      // The container's Ink, drafted by the model and checked by the dialogue module before its card is shown (dialogue-narrative.md
      // §7): Ink with a compile error is refused back to the model, and warnings ride on the card for the writer to approve.
      const container = resolveContainer(state, String(step.params['doc'] ?? ''));
      if (!container.ok) return refusedDraft(container.error.message);
      if (callsLeft(turn) < 1) return refusedDraft(tooCostly(step.tool, 1, 0, ctx.maxModelCalls));
      const instruction = String(step.params['instruction'] ?? '');
      const targetLines = typeof step.params['target_lines'] === 'number' ? step.params['target_lines'] : undefined;
      const revision = getRevision(state, container.node.id);
      // The container is the focus (dialogue-narrative §7): its Ink is L5, its prior beats are L4 and the codex of its speakers is L2,
      // so the prompt is the standard stack. The task carries the brief only, because the Ink is already in the focus.
      const call = await assembleForDraft(turn, {
      nonce: turn.nonce,
        ...history,
        task: withSkills(turn, { tool: 'dialogue.draft', instruction: `Brief: ${instruction}`, focus: container.node.id }, step.contextOverrides),
        role: dialogueRole(targetLines),
        limits: limitsFor(turn, options.role, 'draft'),
      });
      turn.dropped.push(...dropLinesOf(call.prompt));
      const draft = await draftDialogue(modelCall(turn, { step: 'draft' }), call.messages);
      if (draft.text === '') return refusedDraft('the model returned an empty draft for this container');
      const checked = dialogueDraftTool(step.params, { state, proposal: { ink: draft.text } });
      if (!checked.ok) return refusedDraft(checked.error.message);
      return { ok: true, proposal: { ink: draft.text, revision, cut: draft.cut, context: call.preview } };
    }
    if (step.tool === 'timeline.edit') {
      // The values the batch is checked against are read here, with no model call, and held to at the approval: a scene that changes while
      // the card waits refuses the whole batch as a revision conflict (timeline.md §5.1).
      const staged = harness.timelineStage(step.params);
      return staged.ok ? { ok: true, proposal: staged.value } : refusedDraft(refusalSentence(staged.error.message, staged.error.correctiveHint));
    }
    // continuity.scan
    const scopeRefs = Array.isArray(step.params['scope']) ? (step.params['scope'] as readonly string[]) : undefined;
    const scope: TreeNode[] = [];
    if (scopeRefs === undefined) {
      const hidden = harness.withheld('continuity.scan');
      scope.push(...descendantsOf(state, 'manuscript').filter((node) => DOCUMENT(node) && !hidden.has(node.id)));
    } else {
      for (const [index, ref] of scopeRefs.entries()) {
        const node = resolveNode(state, ref, DOCUMENT, 'document', `scope[${index}]`);
        if (!node.ok) return refusedDraft(node.error.message);
        scope.push(node.value);
      }
    }
    if (scope.length > CONTINUITY_MAX_DOCS) {
      return refusedDraft(
        `continuity.scan checks at most ${CONTINUITY_MAX_DOCS} documents per call, and this scope holds ${scope.length}: split it into runs of at most ${CONTINUITY_MAX_DOCS} documents, one call each, and name each run in scope`,
      );
    }
    if (callsLeft(turn) < 1) return refusedDraft(tooCostly(step.tool, 1, 0, ctx.maxModelCalls));
    const aspects = Array.isArray(step.params['aspects']) ? (step.params['aspects'] as readonly string[]) : [];
    const call = await assembleForDraft(turn, {
      nonce: turn.nonce,
      ...history,
      task: { ...continuityTask(scope.map((node) => node.id), aspects), ...((step.contextOverrides ?? turn.contextOverrides) === undefined ? {} : { overrides: step.contextOverrides ?? turn.contextOverrides }) },
      role: continuityRole(aspects),
      limits: limitsFor(turn, options.role, 'review'),
    });
    turn.dropped.push(...dropLinesOf(call.prompt));
    const found = await scanContinuity(modelCall(turn, { step: 'review' }), call.messages);
    if (!found.ok) return refusedDraft(found.error);
    const proposal: FindingsProposal = { ...found.value, context: call.preview };
    return { ok: true, proposal };
  }

  return { stage, draftFor, withSkills, assembleForDraft, draftStep };
}
