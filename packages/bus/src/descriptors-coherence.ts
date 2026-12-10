/**
 * The coherence commands beyond the scene declarations and the finding status. `coherence.discardRun` — the run history's one removal ([coherence.md §7.1](../../../docs/architecture/coherence.md),
 * §8). Its rule is the lifecycle's (`discardRun` in the coherence module): the run goes, and so do the findings it
 * created that the writer or the agent never touched. The store's apply does the removal and keeps what it took, so
 * undo can put it back.
 *
 * Write-confirm for the agent, as the spec's table says: a discard is a writer's tidy-up of derived state, and an agent
 * never needs it to finish a task. The undo is compensable, because the removed run and findings are restored from a
 * copy taken at apply time, not by replaying a command.
 */

import type {
  CoherenceAddKnowledgeFactParams,
  CoherenceDiscardRunParams,
  CoherenceEditKnowledgeFactParams,
  CoherenceRemoveKnowledgeFactParams,
  CoherenceSetFindingStatusParams,
  CoherenceSetSceneMetaParams,
  CommandDescriptor,
  ValidationSnapshot,
} from './command.js';
import { knowledgeTextProblem } from './knowledge.js';
import {
  HINT_READ_TREE,
  describe,
  findNode,
  invalid,
  isRecord,
  limitExceeded,
  need,
  notFound,
  optionalNonBlankString,
  optionalNullableString,
  refusing,
  requireDeclaredParams,
  requireNonBlankString,
  showValue,
} from './params.js';
import { ok, type CommandError, type Result } from './result.js';
import {
  COHERENCE_NOTE_LIMIT,
  COHERENCE_STATUSES,
  DISMISSAL_REASON_IDS,
  applySceneMetaPatch,
  coherenceNoteProblem,
  findingTransition,
  trimCoherenceNote,
  type CoherenceStatusName,
  type ScenePatch,
} from './coherence.js';

export const coherenceDiscardRun: CommandDescriptor<CoherenceDiscardRunParams> = {
  mutates: 'project',
  agentRisk: 'write-confirm',
  undo: 'compensable',
  validate: refusing((params, snapshot) => {
    const p = need(requireDeclaredParams('coherence.discardRun', params));
    const runId = need(requireNonBlankString(p, 'runId'));
    const coherence = snapshot.coherence;
    if (coherence === undefined) {
      return notFound(
        'no coherence file is open for this project, so there is no run to discard',
        'open the project with its coherence file loaded: a project with no file loads as an empty one',
        'runId',
      );
    }
    if (!(coherence.runs ?? []).some((run) => run.id === runId)) {
      return notFound(`no run has id "${runId}"`, 'use a run from the run history in the findings tab', 'runId');
    }
    return ok({ runId });
  }),
};

/* ------------------------------------------------------------------ *
 * The knowledge facts (coherence.md §4.4, §7.1). The writer states a fact once and declares, scene by scene, who learns and
 * who knows it (`coherence.setSceneMeta`'s `learns_*` and `knows_*`). The three commands are write-confirm for the agent,
 * which holds no tool for the removal; each is undone by a restore taken at apply time.
 * ------------------------------------------------------------------ */

function openFile(snapshot: ValidationSnapshot, doing: string): Result<NonNullable<ValidationSnapshot['coherence']>, CommandError> {
  if (snapshot.coherence === undefined) {
    return notFound(
      `no coherence file is open for this project, so there is no knowledge to ${doing}`,
      'open the project with its coherence file loaded: a project with no file loads as an empty one',
    );
  }
  return ok(snapshot.coherence);
}

function textOf(params: Record<string, unknown>): Result<string, CommandError> {
  const text = requireNonBlankString(params, 'text');
  if (!text.ok) return text;
  const problem = knowledgeTextProblem(text.value);
  return problem === undefined ? ok(text.value.trim()) : invalid(problem, 'state the fact in one sentence', 'text');
}

function ruleLink(id: string, coherence: NonNullable<ValidationSnapshot['coherence']>): Result<string, CommandError> {
  const rules = coherence.worldRules ?? [];
  if (rules.some((rule) => rule.id === id)) return ok(id);
  const listed = rules.length === 0 ? 'the project has no world rule' : `valid world rules are ${rules.map((rule) => rule.id).join(', ')}`;
  return notFound(`ruleId "${id}" is not a world rule; ${listed}`, 'leave ruleId out, or pass a world rule', 'ruleId');
}

function entryLink(id: string, snapshot: ValidationSnapshot): Result<string, CommandError> {
  const entries = snapshot.manifest.codex ?? [];
  if (entries.some((entry) => entry.id === id)) return ok(id);
  const listed = entries.length === 0 ? 'the codex is empty' : `valid codex entries are ${entries.map((entry) => `${entry.name} (${entry.id})`).join(', ')}`;
  return notFound(`entryId "${id}" is not a codex entry; ${listed}`, 'leave entryId out, or pass a codex entry', 'entryId');
}

export const coherenceAddKnowledgeFact: CommandDescriptor<CoherenceAddKnowledgeFactParams> = {
  mutates: 'project',
  agentRisk: 'write-confirm',
  undo: 'compensable',
  validate: refusing((params, snapshot) => {
    const p = need(requireDeclaredParams('coherence.addKnowledgeFact', params));
    const coherence = need(openFile(snapshot, 'add to'));
    const text = need(textOf(p));
    const ruleId = need(optionalNonBlankString(p, 'ruleId'));
    const entryId = need(optionalNonBlankString(p, 'entryId'));
    if (ruleId !== undefined) {
      need(ruleLink(ruleId, coherence));
    }
    if (entryId !== undefined) {
      need(entryLink(entryId, snapshot));
    }
    return ok({
      text,
      ...(ruleId !== undefined ? { ruleId } : {}),
      ...(entryId !== undefined ? { entryId } : {}),
    });
  }),
};

function factOf(params: Record<string, unknown>, coherence: NonNullable<ValidationSnapshot['coherence']>): Result<string, CommandError> {
  const factId = requireNonBlankString(params, 'factId');
  if (!factId.ok) return factId;
  const facts = coherence.knowledge ?? [];
  if (facts.some((fact) => fact.id === factId.value)) return ok(factId.value);
  const listed = facts.length === 0 ? 'there is no knowledge fact' : `valid facts are ${facts.map((fact) => `"${fact.text}" (${fact.id})`).join(', ')}`;
  return notFound(`no knowledge fact has id "${factId.value}"; ${listed}`, 'use a fact from the Knowledge list', 'factId');
}

export const coherenceEditKnowledgeFact: CommandDescriptor<CoherenceEditKnowledgeFactParams> = {
  mutates: 'project',
  agentRisk: 'write-confirm',
  undo: 'compensable',
  validate: refusing((params, snapshot) => {
    const p = need(requireDeclaredParams('coherence.editKnowledgeFact', params));
    const coherence = need(openFile(snapshot, 'edit'));
    const factId = need(factOf(p, coherence));
    if (p['text'] === undefined && p['ruleId'] === undefined && p['entryId'] === undefined) {
      return invalid('coherence.editKnowledgeFact names nothing to change', 'pass text, ruleId or entryId (null clears a link)');
    }
    const out: CoherenceEditKnowledgeFactParams = { factId };
    if (p['text'] !== undefined) {
      const text = need(textOf(p));
      out.text = text;
    }
    for (const key of ['ruleId', 'entryId'] as const) {
      const value = need(optionalNullableString(p, key));
      if (value === undefined) continue;
      if (value === null) {
        out[key] = null;
        continue;
      }
      if (value.trim() === '') return invalid(`params.${key} must not be blank`, `pass ${key} as an id, or null to clear the link`, key);
      need(key === 'ruleId' ? ruleLink(value, coherence) : entryLink(value, snapshot));
      out[key] = value;
    }
    return ok(out);
  }),
};

export const coherenceRemoveKnowledgeFact: CommandDescriptor<CoherenceRemoveKnowledgeFactParams> = {
  mutates: 'project',
  agentRisk: 'write-confirm',
  undo: 'compensable',
  validate: refusing((params, snapshot) => {
    const p = need(requireDeclaredParams('coherence.removeKnowledgeFact', params));
    const coherence = need(openFile(snapshot, 'remove'));
    const factId = need(factOf(p, coherence));
    return ok({ factId });
  }),
};

/* ------------------------------------------------------------------ *
 * The coherence module's two mutations (coherence.md §7.1). Their
 * rules live in `coherence.ts`, which the store applies with, so a
 * validated command cannot fail in its apply for a validation reason.
 * ------------------------------------------------------------------ */

/** The patch keys that are lists of {entryId, factId} pairs (§4.4). The shared rule reads each pair. */
const SCENE_LINK_KEYS = ['learns_add', 'learns_remove', 'knows_add', 'knows_remove'] as const;

/** The list-valued patch keys, each a list of non-blank ids (§7.1). */
const SCENE_LIST_KEYS = ['after_add', 'after_remove', 'expectedPresent_add', 'expectedPresent_remove', 'threads_remove'] as const;

/**
 * The coherence file's parts a validate reads, or a refusal when none is open. A project with
 * no coherence file has no findings and no declarations to change, so the command says so rather
 * than creating one as a side effect of a scene edit.
 */
function openCoherence(snapshot: ValidationSnapshot): Result<NonNullable<ValidationSnapshot['coherence']>, CommandError> {
  if (snapshot.coherence === undefined) {
    return notFound(
      'no coherence file is open for this project, so there are no findings or scene declarations to change',
      'open the project with its coherence file loaded: a project with no file loads as an empty one, and the first save creates the file',
    );
  }
  return ok(snapshot.coherence);
}

/**
 * `coherence.setSceneMeta` — writer-declared scene metadata (coherence.md §5.2, §7.1). Write-auto
 * for the agent, because the agent path to it is the Inspector and not a tool: no tool maps to it, so
 * an agent reaches it only through a plan or a composed tool. Undo is the exact inverse of the patch.
 */
export const coherenceSetSceneMeta: CommandDescriptor<CoherenceSetSceneMetaParams> = {
  mutates: 'project',
  agentRisk: 'write-auto',
  undo: 'inverse',
  validate: refusing((params, snapshot) => {
    const p = need(requireDeclaredParams('coherence.setSceneMeta', params));
    const docId = need(requireNonBlankString(p, 'docId'));
    // coherence.md §5.2: sceneMeta is keyed by binder node ids, documents and folders alike, since a folder
    // carries the window span `timeline.window` checks (§5.1). A dependency (`after`) still names a document.
    const node = findNode(snapshot, docId);
    if (node === undefined || (node.type !== 'document' && node.type !== 'folder')) {
      return notFound(`no document or folder with id "${docId}"`, HINT_READ_TREE, 'docId');
    }
    const coherence = need(openCoherence(snapshot));
    const raw = p['patch'];
    if (!isRecord(raw)) {
      return invalid(`patch must be an object of scene fields, got ${describe(raw)}`, 'pass patch as an object with the fields to change', 'patch');
    }
    // The list keys are checked here, because the shared rule iterates them and a
    // number or a nested object is not a list it can iterate.
    for (const key of SCENE_LIST_KEYS) {
      const value = raw[key];
      if (value === undefined) continue;
      if (!Array.isArray(value) || value.some((id) => typeof id !== 'string' || id.trim() === '')) {
        return invalid(`${key} must be a list of ids, each a non-blank string, got ${showValue(value)}`, undefined, `patch.${key}`);
      }
    }
    // §5.5: a thread is declared on the scene that sets it up. The rule reads each entry, so only the list is checked here.
    const threadsAdd = raw['threads_add'];
    if (threadsAdd !== undefined && !Array.isArray(threadsAdd)) {
      return invalid(`threads_add must be a list of threads, got ${showValue(threadsAdd)}`, undefined, 'patch.threads_add');
    }
    if (node.type === 'folder' && (threadsAdd !== undefined || raw['threads_remove'] !== undefined)) {
      return invalid('a thread is declared on a scene, not a folder', 'pass the document that sets the thread up as docId', 'patch.threads_add');
    }
    // §4.4: who learns and who knows a fact is declared on a scene, like a thread.
    const links = SCENE_LINK_KEYS.find((key) => raw[key] !== undefined);
    if (node.type === 'folder' && links !== undefined) {
      return invalid('what a character learns or knows is declared on a scene, not a folder', 'pass the document as docId', `patch.${links}`);
    }
    for (const key of SCENE_LINK_KEYS) {
      if (raw[key] !== undefined && !Array.isArray(raw[key])) {
        return invalid(`${key} must be a list of {entryId, factId} pairs, got ${showValue(raw[key])}`, undefined, `patch.${key}`);
      }
    }
    // §5.1: the dialogue container a scene is compared with is declared on a scene, like a thread.
    if (node.type === 'folder' && raw['dialogueContainer'] !== undefined) {
      return invalid('a dialogue container is linked to a scene, not a folder', 'pass the screenplay document as docId', 'patch.dialogueContainer');
    }
    const patch = raw as ScenePatch;
    const documentIds = new Set(snapshot.manifest.tree.filter((n) => n.type === 'document').map((n) => n.id));
    const dialogueIds = new Set(snapshot.manifest.tree.filter((n) => n.type === 'dialogue').map((n) => n.id));
    const result = applySceneMetaPatch(docId, coherence.sceneMeta[docId], patch, {
      entries: snapshot.manifest.codex ?? [],
      facts: coherence.knowledge ?? [],
      documentIds,
      dialogueIds,
    });
    if (!result.ok) return invalid(result.error, undefined, 'patch');
    return ok({ docId, patch });
  }),
};

/**
 * `coherence.setFindingStatus` — one finding's status (coherence.md §6.3, §7.1). The bus gate refuses
 * the agent any status but `fixed` and refuses that dismissal outright (permission.ts); this validate
 * checks what every caller is held to: the finding exists, the status is one the file holds, a
 * dismissal names a reason from the picker, and the move is a transition the lifecycle allows.
 */
export const coherenceSetFindingStatus: CommandDescriptor<CoherenceSetFindingStatusParams> = {
  mutates: 'project',
  agentRisk: 'write-confirm',
  undo: 'inverse',
  validate: refusing((params, snapshot) => {
    const p = need(requireDeclaredParams('coherence.setFindingStatus', params));
    const findingId = need(requireNonBlankString(p, 'findingId'));
    const status = p['status'];
    if (typeof status !== 'string' || !(COHERENCE_STATUSES as readonly string[]).includes(status)) {
      return invalid(`status must be one of ${COHERENCE_STATUSES.join(', ')}, got ${showValue(status)}`, undefined, 'status');
    }
    const coherence = need(openCoherence(snapshot));
    const finding = coherence.findings.find((candidate) => candidate.id === findingId);
    if (finding === undefined) {
      return notFound(`no finding has id "${findingId}"`, 'use an id from a recent run report or the findings inbox', 'findingId');
    }
    const reason = p['reason'];
    if (status === 'dismissed') {
      if (typeof reason !== 'string' || !(DISMISSAL_REASON_IDS as readonly string[]).includes(reason)) {
        return invalid(
          `a dismissal needs a reason from the picker: ${DISMISSAL_REASON_IDS.join(', ')}; got ${showValue(reason)}`,
          undefined,
          'reason',
        );
      }
    } else if (reason !== undefined) {
      return invalid('reason is set only on a dismissal', 'drop reason, or set status to "dismissed"', 'reason');
    }
    const note = p['note'];
    if (note !== undefined && typeof note !== 'string') {
      return invalid(`note must be a string, got ${describe(note)}`, undefined, 'note');
    }
    const problem = coherenceNoteProblem(note);
    if (problem !== undefined) {
      return limitExceeded(`the note is ${problem}`, `shorten the note to ${COHERENCE_NOTE_LIMIT} characters`, 'note');
    }
    const transition = findingTransition(finding.status, status as CoherenceStatusName);
    if (!transition.ok) return invalid(transition.message, undefined, 'status');
    return ok({
      findingId,
      status: status as CoherenceStatusName,
      ...(typeof reason === 'string' ? { reason } : {}),
      ...(trimCoherenceNote(note) === undefined ? {} : { note: trimCoherenceNote(note) as string }),
    });
  }),
};
