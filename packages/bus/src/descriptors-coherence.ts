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
  CommandDescriptor,
  ValidationSnapshot,
} from './command.js';
import { knowledgeTextProblem } from './knowledge.js';
import { invalid, need, notFound, optionalNonBlankString, optionalNullableString, requireDeclaredParams, refusing, requireNonBlankString } from './params.js';
import { ok, type CommandError, type Result } from './result.js';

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
