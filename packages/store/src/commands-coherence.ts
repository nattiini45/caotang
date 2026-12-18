// i18n: package-refs
/**
 * The store's coherence applies — [coherence.md §4.4, §7.1 and §8](../../../docs/architecture/coherence.md).
 *
 * The rules are the bus's (`coherence.ts`), the same ones `validate` ran. `coherence.setSceneMeta` and
 * `coherence.setFindingStatus` are `inverse`: the undo is the command that restores the values this one changed. The run
 * discard and the knowledge facts are `compensable`. The applies change the held copy of the file; the coherence module
 * saves it through `ArtifactFs` after the command (coherence-state.ts).
 *
 * The discard's undo puts back what it took and nothing else: the run and each finding at the index it held, except a
 * finding whose fact (check, group and documents, the coherence module's upsert key) the file already holds again — a
 * scan after the discard shows that fact, and putting the old one back would show it twice.
 */

import {
  applySceneMetaPatch,
  findingTransition,
  findingsDiscardedWith,
  inverseScenePatch,
  isEmptySceneMeta,
  trimCoherenceNote,
  type CoherenceAddKnowledgeFactParams,
  type CoherenceDiscardRunParams,
  type CoherenceEditKnowledgeFactParams,
  type CoherenceRemoveKnowledgeFactParams,
  type CoherenceSetFindingStatusParams,
  type CoherenceSetSceneMetaParams,
  type KnowledgeFactRecord,
  type KnowledgeLinkRecord,
} from '@caotang/bus';
import { newId } from '@caotang/ids';

import {
  agentWriteSummary,
  inverseCommand,
  inverseWith,
  nodeTitle,
  type ApplyMap,
  type CommandClock,
  type ProjectApply,
  type RestoreTable,
} from './apply-support.js';
import type { CoherenceFindingState, CoherenceRunState, CoherenceState } from './coherence-state.js';
import { declarationChangeWords, dismissalWordsOf, runWordsOf } from './coherence-words.js';
import { nodeById, type ProjectState } from './state.js';

/** The held file a discard changes. `validate` refused a project with none, so a missing one here is a defect. */
function heldFile(state: ProjectState): CoherenceState {
  if (state.coherence === undefined) throw new Error('no coherence file is open for this project');
  return state.coherence;
}

/** A finding the discard took, with the index it held in the file, so undo can put it back there. */
interface TakenFinding {
  readonly finding: CoherenceFindingState;
  readonly index: number;
}

/**
 * The fact a finding is about, as the coherence module keys it (its upsert's identity): the check, the group and the
 * documents it quotes. A finding without a check or a group carries no such key, so nothing is taken to match it.
 */
function factKeyOf(finding: CoherenceFindingState): string | undefined {
  if (finding.checkId === undefined || finding.factGroup === undefined) return undefined;
  const docs = [...new Set((finding.evidence ?? []).map((passage) => passage.docId))].sort().join(',');
  return JSON.stringify([finding.checkId, finding.factGroup, docs]);
}

/**
 * Puts back what a discard took, in place, and nothing else. `taken` is in the order the file held the findings, so each
 * one is inserted at its own index in turn, and the indices still fit the file the earlier insertions built.
 */
function restoreTaken(file: CoherenceState, run: CoherenceRunState, runIndex: number, taken: readonly TakenFinding[]): void {
  if (!file.runs.some((candidate) => candidate.id === run.id)) {
    file.runs.splice(Math.min(runIndex, file.runs.length), 0, run);
  }
  for (const { finding, index } of taken) {
    if (file.findings.some((candidate) => candidate.id === finding.id)) continue;
    const key = factKeyOf(finding);
    if (key !== undefined && file.findings.some((candidate) => factKeyOf(candidate) === key)) continue;
    file.findings.splice(Math.min(index, file.findings.length), 0, finding);
  }
}

/** The discard, applied to the held file, with the compensation that restores exactly what it took. */
const discardRun: ProjectApply<CoherenceDiscardRunParams> = (state, params, context) => {
  const file = heldFile(state);
  const runIndex = file.runs.findIndex((candidate) => candidate.id === params.runId);
  const run: CoherenceRunState | undefined = file.runs[runIndex];
  if (run === undefined) {
    throw new Error(`coherence.discardRun reached its apply with run "${params.runId}", which validate refused`);
  }
  const { kept, removed } = findingsDiscardedWith(file.findings, params.runId);
  const taken: TakenFinding[] = removed.map((finding) => ({ finding, index: file.findings.indexOf(finding) }));

  file.runs = file.runs.filter((candidate) => candidate.id !== params.runId);
  file.findings = kept;

  context.undo.compensate(`restore run ${params.runId} and its findings`, () => {
    restoreTaken(heldFile(state), run, runIndex, taken);
  });
  const count = removed.length;
  const runWords = runWordsOf(run);
  const words = `discarded ${runWords}`;
  context.report({
    affected: [],
    summary: count === 0 ? words : `${words} and ${count} untouched finding${count === 1 ? '' : 's'} it made`,
    summaryRef:
      count === 0
        ? { id: 'store.coherence.discardRun', message: 'discarded {run}', values: { run: runWords } }
        : {
            id: 'store.coherence.discardRunWithFindings',
            message: 'discarded {run} and {count} untouched {count, plural, one {finding} other {findings}} it made',
            values: { run: runWords, count },
          },
  });
  return { runId: params.runId, removedFindingIds: removed.map((finding) => finding.id) };
};

/* ------------------------------------------------------------------ *
 * The knowledge facts (coherence.md §4.4, §7.1). Each apply changes the held file and registers one compensation, so one undo
 * restores one command: a removal puts back the fact and every `learns` and `knows` pair it took, in one step.
 * ------------------------------------------------------------------ */

type LinkField = 'learns' | 'knows';
const LINK_FIELDS: readonly LinkField[] = ['learns', 'knows'];

/** The pairs a removal took from one scene, so undo can put them back. */
interface TakenPairs {
  readonly docId: string;
  readonly learns: readonly KnowledgeLinkRecord[];
  readonly knows: readonly KnowledgeLinkRecord[];
}

/** Takes every pair that names `factId` out of the scenes, dropping a record the removal leaves empty. Returns what it took. */
function takePairs(file: CoherenceState, factId: string): TakenPairs[] {
  const taken: TakenPairs[] = [];
  for (const [docId, meta] of Object.entries(file.sceneMeta)) {
    const gone: Record<LinkField, KnowledgeLinkRecord[]> = { learns: [], knows: [] };
    for (const field of LINK_FIELDS) {
      const links = meta[field];
      if (links === undefined) continue;
      gone[field] = links.filter((link) => link.factId === factId);
      if (gone[field].length === 0) continue;
      const kept = links.filter((link) => link.factId !== factId);
      if (kept.length > 0) meta[field] = kept;
      else delete meta[field];
    }
    if (gone.learns.length === 0 && gone.knows.length === 0) continue;
    taken.push({ docId, learns: gone.learns, knows: gone.knows });
    if (isEmptySceneMeta(meta)) delete file.sceneMeta[docId];
  }
  return taken;
}

/** Puts taken pairs back on scenes that still exist, without doubling a pair a later edit already declared. */
function putPairsBack(file: CoherenceState, taken: readonly TakenPairs[], sceneExists: (docId: string) => boolean): void {
  for (const { docId, learns, knows } of taken) {
    if (!sceneExists(docId)) continue;
    const meta = file.sceneMeta[docId] ?? {};
    for (const [field, links] of [['learns', learns], ['knows', knows]] as const) {
      if (links.length === 0) continue;
      const held = meta[field] ?? [];
      const missing = links.filter((link) => !held.some((other) => other.entryId === link.entryId && other.factId === link.factId));
      if (missing.length > 0) meta[field] = [...held, ...missing];
    }
    file.sceneMeta[docId] = meta;
  }
}

function pairCount(taken: readonly TakenPairs[]): number {
  return taken.reduce((total, scene) => total + scene.learns.length + scene.knows.length, 0);
}

/** The shortest words for a fact in an activity row: its text, cut at 60 characters. */
function factWords(fact: Pick<KnowledgeFactRecord, 'text'>): string {
  const chars = [...fact.text];
  return `“${chars.length > 60 ? `${chars.slice(0, 59).join('')}…` : fact.text}”`;
}

/**
 * What a scene-declaration patch is checked against: the codex entries by id and name, the
 * documents a dependency may name, and the dialogue containers a scene may be compared with. The same two lists `coherenceSetSceneMeta`'s validate reads.
 */
function sceneMetaContextOf(state: ProjectState): {
  entries: { id: string; name: string; type: string }[];
  facts: { id: string; text: string }[];
  documentIds: Set<string>;
  dialogueIds: Set<string>;
} {
  const idsOfType = (type: string): Set<string> =>
    new Set(state.manifest.tree.filter((node) => node.type === type).map((node) => node.id));
  return {
    entries: (state.manifest.codex ?? []).map((entry) => ({ id: entry.id, name: entry.name, type: entry.type })),
    facts: (state.coherence?.knowledge ?? []).map((fact) => ({ id: fact.id, text: fact.text })),
    documentIds: idsOfType('document'),
    dialogueIds: idsOfType('dialogue'),
  };
}

/** The scenes a finding quotes, in quotation marks, for a row's words. */
function quotedTitles(titles: readonly string[]): string {
  return titles.map((title) => `“${title}”`).join(' and ');
}

/**
 * What the agent did to a finding, in the writer's words: the scenes it quotes by title, and no finding id, which the writer never
 * sees. An agent cannot dismiss (the gate hard-refuses it), so the dismissal wording is only for completeness.
 */
function agentFindingWords(status: string, titles: readonly string[]): string {
  const where = titles.length > 0 ? ` in ${quotedTitles(titles)}` : '';
  if (status === 'open') return `the agent reopened a finding${where}`;
  if (status === 'dismissed') return `the agent dismissed a finding${where}`;
  return `the agent marked a finding${where} ${status}`;
}

/**
 * The writer's own change to a finding, in words (coherence.md §8): the finding's message, and for a dismissal the reason
 * in the picker's words. A finding with no message is named by the scenes it quotes, as the agent's wording names it.
 */
function findingChangeWords(finding: CoherenceFindingState, status: string, reason: string | undefined, titles: readonly string[]): string {
  const message = finding.message?.trim() ?? '';
  const what =
    message !== ''
      ? `the finding “${message}”`
      : titles.length > 0
        ? `a finding in ${quotedTitles(titles)}`
        : 'a finding';
  if (status === 'dismissed') return `dismissed ${what} as ${dismissalWordsOf(reason ?? 'unspecified')}`;
  if (status === 'open') return `reopened ${what}`;
  return `marked ${what} ${status}`;
}

function findingApplies(clock: CommandClock, restore: RestoreTable): ApplyMap {
  // -------------------------------------------------------------------------
  // The coherence file's two mutations (coherence.md §7.1). The rules are the bus's
  // (coherence.ts), the same ones `validate` ran, so an apply reached through the pipeline
  // is one whose patch or transition was already accepted. Both are `inverse`: the undo is
  // the command that restores the values this one changed, issued as a user gesture.
  // -------------------------------------------------------------------------
  const setSceneMeta: ProjectApply<CoherenceSetSceneMetaParams> = (state, params, context) => {
    const file = heldFile(state);
    const current = file.sceneMeta[params.docId];
    const before = current === undefined ? undefined : structuredClone(current);
    const result = applySceneMetaPatch(params.docId, current, params.patch, sceneMetaContextOf(state));
    if (!result.ok) {
      // `validate` ran this rule against this record, so a refusal here is a defect in the descriptor.
      throw new Error(`coherence.setSceneMeta reached its apply with a patch validate refused: ${result.error}`);
    }
    if (isEmptySceneMeta(result.meta)) delete file.sceneMeta[params.docId];
    else file.sceneMeta[params.docId] = result.meta;
    context.undo.inverse(
      inverseCommand(
        'coherence.setSceneMeta',
        { docId: params.docId, patch: inverseScenePatch(before, params.patch, result.meta) },
        clock,
      ),
    );
    // title for the whole dispatch.
    // The title is read before the write, for the same reason §8's rule is
    // "human titles": the row is about this document, and a document has one
    // title for the whole dispatch.
    const title = nodeTitle(state, params.docId);
    const changed = Object.keys(params.patch);
    context.report({
      affected: [{ nodeId: params.docId, title }],
      summary:
        changed.length === 0
          ? `changed nothing in the scene declarations of "${title}"`
          : `set ${declarationChangeWords(changed)} on the scene declarations of "${title}"`,
    });
    return { docId: params.docId, meta: result.meta };
  };

  const setFindingStatus: ProjectApply<CoherenceSetFindingStatusParams> = (state, params, context) => {
    const file = heldFile(state);
    const finding = file.findings.find((candidate) => candidate.id === params.findingId);
    if (finding === undefined) {
      throw new Error(`coherence.setFindingStatus reached its apply with finding "${params.findingId}", which validate refused`);
    }
    const transition = findingTransition(finding.status, params.status);
    if (!transition.ok) throw new Error(transition.message);
    const before = { status: finding.status, dismissedReason: finding.dismissedReason, note: finding.note, updatedAt: finding.updatedAt, touchedAt: finding.touchedAt };
    const stamp = new Date(clock.now()).toISOString();
    const note = trimCoherenceNote(params.note);

    finding.status = params.status;
    if (params.status === 'dismissed' && params.reason !== undefined) finding.dismissedReason = params.reason;
    else delete finding.dismissedReason;
    // The lifecycle's own rule (coherence/lifecycle.ts): a fix keeps the note it had unless one is
    // given; a dismissal or a re-open takes the note it is given, and clears it when none is.
    if (note !== undefined) finding.note = note;
    else if (params.status !== 'fixed') delete finding.note;
    finding.updatedAt = stamp;
    finding.touchedAt = stamp;
    const restored = restore.recall(context.commandId)?.finding;
    if (restored !== undefined) {
      finding.updatedAt = restored.updatedAt;
      if (restored.touchedAt === undefined) delete finding.touchedAt;
      else finding.touchedAt = restored.touchedAt;
      if (restored.note === undefined) delete finding.note;
      else finding.note = restored.note;
    }
    const inverse: CoherenceSetFindingStatusParams = {
      findingId: params.findingId,
      status: before.status,
      ...(before.status === 'dismissed' && before.dismissedReason !== undefined ? { reason: before.dismissedReason } : {}),
      ...(before.note !== undefined ? { note: before.note } : {}),
    };
    context.undo.inverse(inverseWith('coherence.setFindingStatus', inverse, clock, restore, {
      finding: { updatedAt: before.updatedAt, touchedAt: before.touchedAt, note: before.note },
    }));

    const docIds = [...new Set((finding.evidence ?? []).map((passage) => passage.docId))].filter((id) => nodeById(state, id) !== undefined);
    const titles = docIds.map((docId) => nodeTitle(state, docId));
    context.report({
      affected: docIds.map((docId) => ({ nodeId: docId, title: nodeTitle(state, docId) })),
      summary: agentWriteSummary(
        context,
        agentFindingWords(params.status, titles),
        findingChangeWords(finding, params.status, params.reason, titles),
      ),
    });
    return { findingId: params.findingId, status: params.status, previousStatus: before.status };
  };

  return { 'coherence.setSceneMeta': setSceneMeta, 'coherence.setFindingStatus': setFindingStatus };
}

/** Every coherence apply, keyed by the command it serves. */
export function coherenceApplies(clock: CommandClock, restore: RestoreTable): ApplyMap {
  return { ...findingApplies(clock, restore), 'coherence.discardRun': discardRun, ...knowledgeApplies(clock) };
}

function knowledgeApplies(clock: CommandClock): ApplyMap {
  const stamp = (): string => new Date(clock.now()).toISOString();

  const add: ProjectApply<CoherenceAddKnowledgeFactParams> = (state, params, context) => {
    const file = heldFile(state);
    const id = newId('k', { taken: new Set(file.knowledge.map((fact) => fact.id)) });
    const at = stamp();
    const fact: KnowledgeFactRecord = {
      id,
      text: params.text,
      ...(params.ruleId !== undefined ? { ruleId: params.ruleId } : {}),
      ...(params.entryId !== undefined ? { entryId: params.entryId } : {}),
      createdAt: at,
      updatedAt: at,
    };
    file.knowledge.push(fact);
    context.undo.compensate(`remove the knowledge fact ${factWords(fact)}`, () => {
      const current = heldFile(state);
      current.knowledge = current.knowledge.filter((candidate) => candidate.id !== id);
      takePairs(current, id);
    });
    context.report({
      affected: [],
      summary: `added the knowledge fact ${factWords(fact)}`,
      summaryRef: {
        id: 'store.coherence.addKnowledgeFact',
        message: 'added the knowledge fact {fact}',
        values: { fact: factWords(fact) },
      },
    });
    return { factId: id };
  };

  const edit: ProjectApply<CoherenceEditKnowledgeFactParams> = (state, params, context) => {
    const file = heldFile(state);
    const fact = file.knowledge.find((candidate) => candidate.id === params.factId);
    if (fact === undefined) {
      throw new Error(`coherence.editKnowledgeFact reached its apply with fact "${params.factId}", which validate refused`);
    }
    const before = structuredClone(fact);
    if (params.text !== undefined) fact.text = params.text;
    for (const key of ['ruleId', 'entryId'] as const) {
      const value = params[key];
      if (value === undefined) continue;
      if (value === null) delete fact[key];
      else fact[key] = value;
    }
    fact.updatedAt = stamp();
    context.undo.compensate(`restore the knowledge fact ${factWords(before)}`, () => {
      const index = heldFile(state).knowledge.findIndex((candidate) => candidate.id === before.id);
      if (index >= 0) heldFile(state).knowledge[index] = before;
    });
    context.report({
      affected: [],
      summary: `changed the knowledge fact ${factWords(fact)}`,
      summaryRef: {
        id: 'store.coherence.changeKnowledgeFact',
        message: 'changed the knowledge fact {fact}',
        values: { fact: factWords(fact) },
      },
    });
    return { factId: params.factId };
  };

  const remove: ProjectApply<CoherenceRemoveKnowledgeFactParams> = (state, params, context) => {
    const file = heldFile(state);
    const index = file.knowledge.findIndex((candidate) => candidate.id === params.factId);
    const fact = file.knowledge[index];
    if (fact === undefined) {
      throw new Error(`coherence.removeKnowledgeFact reached its apply with fact "${params.factId}", which validate refused`);
    }
    file.knowledge = file.knowledge.filter((candidate) => candidate.id !== params.factId);
    const taken = takePairs(file, params.factId);
    context.undo.compensate(`restore the knowledge fact ${factWords(fact)} and its declarations`, () => {
      const current = heldFile(state);
      if (!current.knowledge.some((candidate) => candidate.id === fact.id)) {
        current.knowledge.splice(Math.min(index, current.knowledge.length), 0, fact);
      }
      putPairsBack(current, taken, (docId) => state.manifest.tree.some((node) => node.id === docId));
    });
    const count = pairCount(taken);
    const factLabel = factWords(fact);
    context.report({
      affected: [],
      summary: `removed the knowledge fact ${factLabel}${count === 0 ? '' : ` and ${count} declaration${count === 1 ? '' : 's'} of who learns or knows it`}`,
      summaryRef:
        count === 0
          ? { id: 'store.coherence.removeKnowledgeFact', message: 'removed the knowledge fact {fact}', values: { fact: factLabel } }
          : {
              id: 'store.coherence.removeKnowledgeFactWithDeclarations',
              message:
                'removed the knowledge fact {fact} and {count} {count, plural, one {declaration} other {declarations}} of who learns or knows it',
              values: { fact: factLabel, count },
            },
    });
    return { factId: params.factId, removedDeclarations: count };
  };

  return { 'coherence.addKnowledgeFact': add, 'coherence.editKnowledgeFact': edit, 'coherence.removeKnowledgeFact': remove };
}
