/**
 * `coherence.json` text ⇄ {@link CoherenceFile} — [coherence.md §3](../../../docs/architecture/coherence.md)
 * with the project-format §2/§6 tolerance rules applied per item.
 *
 * Tolerance, in three tiers:
 *  - **Whole file.** Text that is not JSON, or has no usable `formatVersion`, is
 *    `corrupt` and the caller runs the recovery posture (file.ts). A file from a
 *    newer format is `newer` and is never overwritten.
 *  - **Per item.** A finding, run, rule or declaration that fails its field
 *    contract is dropped and named in a notice. One bad item never blocks the load.
 *  - **Per field.** An unknown timeline mode reads as `linear` (§5.2.1), and an unknown story part is ignored so the
 *    scene inherits (§5.2.2). An
 *    unknown top-level key is dropped on the next save, with a notice (§6).
 */

import { isDayOffset } from '@caotang/bus';
import type { MessageRef } from '@caotang/i18n';
import { isRecord, unknownKeys } from '@caotang/ids';

import { isCoherenceId } from './ids.js';
import {
  COHERENCE_FORMAT_VERSION,
  DETERMINISTIC_CHECK_IDS,
  EVIDENCE_QUOTE_LIMIT,
  FINDING_CLASSES,
  FINDING_SEVERITIES,
  FINDING_STATUSES,
  KNOWLEDGE_TEXT_LIMIT,
  LLM_CATEGORIES,
  NOTE_LIMIT,
  RUN_KINDS,
  RUN_STATUSES,
  STORY_PARTS,
  TIMELINE_MODES,
  WORLD_RULE_ORIGINS,
  WORLD_RULE_TEXT_LIMIT,
  emptyCoherenceFile,
  type CoherenceFile,
  type CoherenceRun,
  type Evidence,
  type Finding,
  type KnowledgeFact,
  type KnowledgeLink,
  type ModelMeta,
  type Redetection,
  type ReviewStateEntry,
  type SceneMeta,
  type SceneThread,
  type WorldRule,
} from './model.js';
import { codePointLength } from './text.js';

export type LoadNoticeCode =
  | 'unknown-field'
  | 'unknown-timeline-mode'
  | 'unknown-story-part'
  | 'dropped-finding'
  | 'dropped-run'
  | 'dropped-scene-meta'
  | 'dropped-world-rule'
  | 'dropped-knowledge'
  | 'dropped-review-state'
  | 'dangling-scene-meta'
  | 'dangling-finding'
  | 'dangling-world-rule-source'
  | 'dangling-knowledge'
  | 'world-rule-source-changed'
  | 'corrupt-file'
  | 'restored-from-snapshot'
  | 'newer-format';

/** One line for the load report. Plain language: it is shown to the writer. */
export interface LoadNotice {
  readonly code: LoadNoticeCode;
  readonly message: string;
}

export type ParseOutcome =
  | { readonly kind: 'ok'; readonly file: CoherenceFile; readonly notices: LoadNotice[] }
  | { readonly kind: 'corrupt'; readonly reason: string }
  | { readonly kind: 'newer'; readonly formatVersion: number };

type Obj = Record<string, unknown>;

/* Key orders as §3 writes them; the readers below read in their own order. */
const FINDING_KEYS = [
  'id', 'runId', 'class', 'checkId', 'type', 'severity', 'status', 'factGroup', 'message', 'messageRef', 'expected',
  'evidence', 'reasoning', 'modelMeta', 'createdAt', 'updatedAt', 'dismissedReason', 'note', 'supersededBy',
  'redetections', 'createdByRunId', 'touchedAt',
] as const;
const RUN_KEYS = [
  'id', 'at', 'kind', 'checkIds', 'scope', 'findingsUpserted', 'tokens', 'model', 'status', 'notes',
] as const;
const KNOWLEDGE_LINK_KEYS = ['entryId', 'factId'] as const;
const KNOWLEDGE_KEYS = ['id', 'text', 'ruleId', 'entryId', 'createdAt', 'updatedAt'] as const;
const THREAD_KEYS = ['id', 'payoff', 'note'] as const;
const WORLD_RULE_KEYS = ['id', 'text', 'origin', 'source', 'verified', 'createdAt', 'updatedAt'] as const;
const TOP_KEYS = ['formatVersion', 'findings', 'runs', 'sceneMeta', 'worldRules', 'knowledge', 'reviewState'] as const;

function isNonNegInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function isIso(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

const isOneOf = (values: readonly unknown[]) => (value: unknown): boolean => values.includes(value);
const isIdOf = (prefix: 'f' | 'r' | 'w' | 'k') => (value: unknown): boolean => isCoherenceId(prefix, value);
/** Text that is not blank and at most `limit` code points long. */
const isTextWithin = (limit: number) => (value: unknown): boolean => isNonEmptyString(value) && codePointLength(value) <= limit;

/** A `reason` string on failure, the value on success. Kept as a union so callers can say why. */
type Read<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: string };
const good = <T>(value: T): Read<T> => ({ ok: true, value });
const bad = <T>(reason: string): Read<T> => ({ ok: false, reason });

/**
 * One field of an item's contract. `read` answers the value to keep (`undefined` leaves the key out) or the reason the
 * whole item fails. An `optional` field that is absent is not read.
 */
interface Field {
  readonly key: string;
  readonly read: (value: unknown, raw: Obj) => Read<unknown>;
  readonly optional?: true;
}

type Reason = string | ((raw: Obj) => string);

function kept(test: (value: unknown, raw: Obj) => boolean, reason: Reason): Field['read'] {
  return (value, raw) => (test(value, raw) ? good(value) : bad(typeof reason === 'string' ? reason : reason(raw)));
}

/** A required field, kept as written when `test` holds. */
function need(key: string, test: (value: unknown, raw: Obj) => boolean, reason: Reason): Field {
  return { key, read: kept(test, reason) };
}

/** An optional field, kept as written when `test` holds. */
function maybe(key: string, test: (value: unknown) => boolean, reason: string): Field {
  return { key, read: kept(test, reason), optional: true };
}

/**
 * Reads an item field by field, in order: the first field that fails is the item's reason. Unlisted keys are not kept.
 * The item's keys come in `keyOrder` when one is given, and in field order otherwise.
 */
function readFields<T>(raw: unknown, what: string, fields: readonly Field[], keyOrder?: readonly string[]): Read<T> {
  if (!isRecord(raw)) return bad(`${what} is not an object`);
  const out: Obj = {};
  for (const { key, read, optional } of fields) {
    if (optional === true && raw[key] === undefined) continue;
    const value = read(raw[key], raw);
    if (!value.ok) return bad(value.reason);
    if (value.value !== undefined) out[key] = value.value;
  }
  return good((keyOrder === undefined ? out : pick(out, keyOrder)) as T);
}

const EVIDENCE_ORDER = 'evidence offsets are not ordered non-negative integers';
const EVIDENCE_FIELDS: readonly Field[] = [
  need('docId', isNonEmptyString, 'evidence.docId is empty'),
  need(
    'quote',
    (quote) => isString(quote) && codePointLength(quote) <= EVIDENCE_QUOTE_LIMIT,
    `evidence.quote is not a string of at most ${EVIDENCE_QUOTE_LIMIT} characters`,
  ),
  need('from', (from, raw) => isNonNegInt(from) && isNonNegInt(raw.to) && from <= raw.to, EVIDENCE_ORDER),
  need('to', isNonNegInt, EVIDENCE_ORDER),
  maybe('paraHash', isString, 'evidence.paraHash is not a string'),
];

export function readEvidence(raw: unknown): Read<Evidence> {
  return readFields(raw, 'evidence', EVIDENCE_FIELDS);
}

function readEvidenceList(raw: unknown, max: number): Read<Evidence[]> {
  if (!Array.isArray(raw)) return bad('evidence is not a list');
  if (raw.length > max) return bad(`evidence has ${raw.length} passages; at most ${max} are allowed`);
  const out: Evidence[] = [];
  for (const item of raw) {
    const read = readEvidence(item);
    if (!read.ok) return bad(read.reason);
    out.push(read.value);
  }
  return good(out);
}

function readRedetections(raw: unknown): Read<Redetection[]> {
  if (!Array.isArray(raw)) return bad('redetections is not a list');
  const out: Redetection[] = [];
  for (const item of raw) {
    if (!isRecord(item) || !isCoherenceId('r', item.runId) || !isIso(item.at)) {
      return bad('a redetection has no valid runId or time');
    }
    const evidence = readEvidenceList(item.evidence, 2);
    if (!evidence.ok) return bad(evidence.reason);
    out.push({ runId: item.runId, at: item.at, evidence: evidence.value });
  }
  return good(out);
}

/**
 * §3's additive `messageRef` (I7). An old file has none, which is not a problem: the app renders
 * `message` as written. A malformed ref is dropped with the same tolerance as any other bad field;
 * the English `message` beside it is still there, so the finding is kept, not lost.
 */
export function readMessageRef(raw: unknown): Read<MessageRef> {
  if (!isRecord(raw)) return bad('messageRef is not an object');
  if (!isNonEmptyString(raw.id)) return bad('messageRef.id is empty');
  if (!isNonEmptyString(raw.message)) return bad('messageRef.message is empty');
  const extra = unknownKeys(raw, ['id', 'values', 'message']);
  if (extra.length > 0) return bad(`messageRef has a field this version does not know ("${extra[0]}")`);
  if (raw.values === undefined) return good({ id: raw.id, message: raw.message });
  if (!isRecord(raw.values)) return bad('messageRef.values is not an object');
  const values: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(raw.values)) {
    if (typeof value !== 'string' && !(typeof value === 'number' && Number.isFinite(value))) {
      return bad(`messageRef.values.${key} is not a string or a finite number`);
    }
    values[key] = value;
  }
  return good({ id: raw.id, message: raw.message, values });
}

/** The two token counts, or nothing when either is not a whole number of at least zero. */
function tokensOf(raw: unknown): { promptTokens: number; completionTokens: number } | undefined {
  if (!isRecord(raw) || !isNonNegInt(raw.promptTokens) || !isNonNegInt(raw.completionTokens)) return undefined;
  return { promptTokens: raw.promptTokens, completionTokens: raw.completionTokens };
}

function readModelMeta(raw: unknown): Read<ModelMeta> {
  const tokens = tokensOf(raw);
  if (tokens === undefined || !isRecord(raw) || typeof raw.model !== 'string') return bad('modelMeta is malformed');
  return good({ model: raw.model, ...tokens });
}

/** Checks a finding's identity fields against §5.1 / §5.3, which name the only legal check ids. */
function checkIdFits(cls: unknown, checkId: string): boolean {
  if (cls === 'deterministic') return (DETERMINISTIC_CHECK_IDS as readonly string[]).includes(checkId);
  if (cls === 'llm') {
    return checkId.startsWith('llm:') && (LLM_CATEGORIES as readonly string[]).includes(checkId.slice(4));
  }
  return false;
}

const FINDING_FIELDS: readonly Field[] = [
  need('id', isIdOf('f'), 'finding.id is not an f_ id'),
  need('runId', isIdOf('r'), 'finding.runId is not an r_ id'),
  need('class', isOneOf(FINDING_CLASSES), 'finding.class is not a known class'),
  need(
    'checkId',
    (checkId, raw) => isString(checkId) && checkIdFits(raw.class, checkId),
    (raw) => `finding.checkId "${String(raw.checkId)}" is not a check of class ${String(raw.class)}`,
  ),
  need('type', isNonEmptyString, 'finding.type is empty'),
  need('severity', isOneOf(FINDING_SEVERITIES), 'finding.severity is not known'),
  need('status', isOneOf(FINDING_STATUSES), 'finding.status is not known'),
  need('factGroup', isNonEmptyString, 'finding.factGroup is empty'),
  need('message', isString, 'finding.message is not a string'),
  {
    key: 'messageRef',
    optional: true,
    // I7 tolerance: a ref this version cannot read is ignored, never a reason to lose the finding and
    // its English `message`. Model-authored prose never retranslates, so an llm finding's ref is ignored.
    read: (value, raw) => {
      const ref = raw.class === 'llm' ? undefined : readMessageRef(value);
      return good(ref?.ok === true ? ref.value : undefined);
    },
  },
  maybe('expected', isString, 'finding.expected is not a string'),
  {
    key: 'evidence',
    read: (value, raw) => {
      const evidence = readEvidenceList(value, 2);
      // §3: an llm finding carries one or two passages (a continuity finding can cite one; a review verdict cites its pair). Codex-level and deterministic ones may carry fewer.
      if (evidence.ok && raw.class === 'llm' && evidence.value.length === 0) return bad('an llm finding must carry one or two passages');
      return evidence;
    },
  },
  maybe('reasoning', isString, 'finding.reasoning is not a string'),
  { key: 'modelMeta', optional: true, read: readModelMeta },
  need('createdAt', isIso, 'finding timestamps are not ISO-8601'),
  need('updatedAt', isIso, 'finding timestamps are not ISO-8601'),
  {
    key: 'dismissedReason',
    read: (value, raw) => {
      if (raw.status === 'dismissed' && !isNonEmptyString(value)) return bad('a dismissed finding has no dismissedReason');
      return value === undefined || isString(value) ? good(value) : bad('dismissedReason is not a string');
    },
  },
  maybe('note', (note) => isString(note) && codePointLength(note) <= NOTE_LIMIT, 'finding.note is malformed'),
  maybe('supersededBy', isString, 'supersededBy is not a string'),
  { key: 'redetections', optional: true, read: readRedetections },
  maybe('createdByRunId', isIdOf('r'), 'finding.createdByRunId is not an r_ id'),
  maybe('touchedAt', isIso, 'finding.touchedAt is not ISO-8601'),
];
/** The key order a read finding holds: the required fields, then the optional ones. */
const FINDING_READ_ORDER = [
  'id', 'runId', 'class', 'checkId', 'type', 'severity', 'status', 'factGroup', 'message', 'evidence', 'createdAt',
  'updatedAt', 'messageRef', 'expected', 'reasoning', 'modelMeta', 'dismissedReason', 'note', 'supersededBy',
  'redetections', 'createdByRunId', 'touchedAt',
] as const;

export function readFinding(raw: unknown): Read<Finding> {
  return readFields(raw, 'finding', FINDING_FIELDS, FINDING_READ_ORDER);
}

/** The scopes a run can record (coherence.md §6.2): one document, what changed, the whole manuscript. */
const SCOPE_MODES: readonly unknown[] = ['doc', 'changed', 'full'];

const RUN_FIELDS: readonly Field[] = [
  need('id', isIdOf('r'), 'run.id is not an r_ id'),
  need('at', isIso, 'run.at is not an ISO-8601 time'),
  need('kind', isOneOf(RUN_KINDS), 'run.kind is not known'),
  need('checkIds', isStringArray, 'run.checkIds is not a list of strings'),
  {
    key: 'scope',
    read: (scope) => {
      if (!isRecord(scope) || !isStringArray(scope.docIds)) return bad('run.scope.docIds is not a list of strings');
      // The mode is read when it is one of the three scopes, and left out otherwise: an unknown mode is not a reason to drop the run.
      return good({ docIds: scope.docIds, ...(SCOPE_MODES.includes(scope['mode']) ? { mode: scope['mode'] } : {}) });
    },
  },
  need('findingsUpserted', isStringArray, 'run.findingsUpserted is not a list of strings'),
  need('status', isOneOf(RUN_STATUSES), 'run.status is not known'),
  {
    key: 'tokens',
    optional: true,
    read: (value) => {
      const tokens = tokensOf(value);
      return tokens === undefined ? bad('run.tokens is malformed') : good(tokens);
    },
  },
  maybe('model', isString, 'run.model is not a string'),
  maybe('notes', isStringArray, 'run.notes is not a list of strings'),
];

export function readRun(raw: unknown): Read<CoherenceRun> {
  return readFields(raw, 'run', RUN_FIELDS);
}

const WORLD_RULE_FIELDS: readonly Field[] = [
  need('id', isIdOf('w'), 'worldRule.id is not a w_ id'),
  need('text', isTextWithin(WORLD_RULE_TEXT_LIMIT), `worldRule.text is empty or longer than ${WORLD_RULE_TEXT_LIMIT} characters`),
  need('origin', isOneOf(WORLD_RULE_ORIGINS), 'worldRule.origin is not known'),
  need('createdAt', isIso, 'worldRule timestamps are not ISO-8601'),
  need('updatedAt', isIso, 'worldRule timestamps are not ISO-8601'),
  { key: 'source', optional: true, read: readEvidence },
  maybe('verified', (verified) => typeof verified === 'boolean', 'worldRule.verified is not a boolean'),
];

export function readWorldRule(raw: unknown): Read<WorldRule> {
  return readFields(raw, 'world rule', WORLD_RULE_FIELDS);
}

/** §4.4: a fact is a `k_` id, one sentence within the limit, and two optional links. */
const KNOWLEDGE_FIELDS: readonly Field[] = [
  need('id', isIdOf('k'), 'knowledge.id is not a k_ id'),
  need('text', isTextWithin(KNOWLEDGE_TEXT_LIMIT), `knowledge.text is empty or longer than ${KNOWLEDGE_TEXT_LIMIT} characters`),
  maybe('ruleId', isNonEmptyString, 'knowledge.ruleId is not a string'),
  maybe('entryId', isNonEmptyString, 'knowledge.entryId is not a string'),
  need('createdAt', isIso, 'knowledge timestamps are not ISO-8601'),
  need('updatedAt', isIso, 'knowledge timestamps are not ISO-8601'),
];

export function readKnowledgeFact(raw: unknown): Read<KnowledgeFact> {
  return readFields(raw, 'knowledge fact', KNOWLEDGE_FIELDS, ['id', 'text', 'createdAt', 'updatedAt', 'ruleId', 'entryId']);
}

export function readReviewState(raw: unknown): Read<ReviewStateEntry> {
  if (!isRecord(raw) || !isNonNegInt(raw.lastReviewedRevision) || !isIso(raw.lastReviewedAt)) {
    return bad('review state is malformed');
  }
  return good({ lastReviewedRevision: raw.lastReviewedRevision, lastReviewedAt: raw.lastReviewedAt });
}

/** A declaration that is malformed: dropped with a notice, while the scene keeps its other declarations. */
const DROP = Symbol('drop');

interface SceneRead {
  readonly notices: LoadNotice[];
  readonly key: string;
  readonly modes: Set<string>;
  readonly parts: Set<string>;
  readonly meta: SceneMeta;
}

/** Reads one declaration: the value to keep, `undefined` to keep nothing, or {@link DROP}. */
type SceneField = (value: unknown, read: SceneRead) => unknown;

function keepIf<T>(test: (value: unknown) => value is T, map: (value: T) => unknown = (value) => value): SceneField {
  return (value) => (test(value) ? map(value) : DROP);
}

const unique = (list: string[]): string[] => [...new Set(list)];
const unlessEmpty = <T>(list: T[]): T[] | undefined => (list.length > 0 ? list : undefined);
const knowledgeLinks = (field: 'learns' | 'knows'): SceneField => (value, read) =>
  Array.isArray(value) ? unlessEmpty(readKnowledgeLinks(value, read.notices, read.key, field)) : DROP;

/** §5.2 and the additive declarations beside it, in the order they are read and written. */
const SCENE_FIELDS = {
  pov: keepIf(isNonEmptyString),
  // §5.2.2: a day before day 0 is a day like any other; out of range or not whole is malformed.
  dayOffset: keepIf(isDayOffset),
  durationDays: keepIf(isNonNegInt),
  after: keepIf(isStringArray, unique),
  expectedPresent: keepIf(isStringArray, unique),
  timelineMode: (mode, read) => {
    if (typeof mode === 'string' && (TIMELINE_MODES as readonly string[]).includes(mode)) return mode === 'linear' ? undefined : mode;
    read.modes.add(String(mode));
    return undefined;
  },
  threads: (value, read) => (Array.isArray(value) ? unlessEmpty(readThreads(value, read.notices, read.key)) : DROP),
  learns: knowledgeLinks('learns'),
  knows: knowledgeLinks('knows'),
  dialogueContainer: keepIf(isNonEmptyString),
  // §5.2.2: an unknown part is read as the main story and named once in the load report, as an unknown mode is.
  storyPart: (part, read) => {
    if (typeof part === 'string' && (STORY_PARTS as readonly string[]).includes(part)) return part;
    // A file written while `main` was a part value (the PR's interim model) carries the same meaning as the main-story mark.
    if (part === 'main') read.meta.mainStory = true;
    else read.parts.add(typeof part === 'string' ? part : JSON.stringify(part) ?? String(part));
    return undefined;
  },
  // timeline.md §2.3: the additive main-story mark. Only `true` is a declaration; a node's own part wins over it.
  mainStory: (value, read) => {
    if (value === true) return read.meta.storyPart === undefined ? true : undefined;
    return value === false ? undefined : DROP;
  },
} satisfies Record<keyof SceneMeta, SceneField>;
const SCENE_META_KEYS = Object.keys(SCENE_FIELDS) as (keyof SceneMeta)[];

/**
 * Reads one scene declaration. Notices are collected rather than returned as a
 * failure, because a declaration with one bad field keeps its good fields: the
 * writer loses the bad one, and the report says which.
 */
export function readSceneMeta(
  raw: unknown,
  notices: LoadNotice[],
  key: string,
  modes: Set<string>,
  parts: Set<string>,
): SceneMeta | undefined {
  if (!isRecord(raw)) {
    notices.push({ code: 'dropped-scene-meta', message: `The scene declarations for "${key}" are not an object and were dropped.` });
    return undefined;
  }
  for (const extra of unknownKeys(raw, SCENE_META_KEYS)) {
    notices.push({ code: 'unknown-field', message: `Scene declarations for "${key}" have a field this version does not know ("${extra}"); it is dropped on the next save.` });
  }
  const read: SceneRead = { notices, key, modes, parts, meta: {} };
  for (const field of SCENE_META_KEYS) {
    if (raw[field] === undefined) continue;
    const value = SCENE_FIELDS[field](raw[field], read);
    if (value === DROP) {
      notices.push({ code: 'dropped-scene-meta', message: `The "${field}" declaration for "${key}" is malformed and was dropped.` });
    } else if (value !== undefined) {
      (read.meta as Obj)[field] = value;
    }
  }
  return read.meta;
}

/** Reads §4.4's pairs. An entry that is not a pair of strings, or repeats one, is dropped with a notice; the rest are kept. */
function readKnowledgeLinks(raw: readonly unknown[], notices: LoadNotice[], key: string, field: 'learns' | 'knows'): KnowledgeLink[] {
  const links: KnowledgeLink[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!isRecord(item) || !isNonEmptyString(item.entryId) || !isNonEmptyString(item.factId)) {
      notices.push({ code: 'dropped-scene-meta', message: `An entry of "${field}" declared on "${key}" is malformed and was dropped.` });
      continue;
    }
    const pair = JSON.stringify([item.entryId, item.factId]);
    if (seen.has(pair)) {
      notices.push({ code: 'dropped-scene-meta', message: `"${field}" on "${key}" names the same character and fact twice; the second was dropped.` });
      continue;
    }
    for (const extra of unknownKeys(item, KNOWLEDGE_LINK_KEYS)) {
      notices.push({ code: 'unknown-field', message: `An entry of "${field}" on "${key}" has a field this version does not know ("${extra}"); it is dropped on the next save.` });
    }
    seen.add(pair);
    links.push({ entryId: item.entryId, factId: item.factId });
  }
  return links;
}

/**
 * Reads §5.5's threads. An entry that is not a thread, or repeats a handle (compared without case, as the fact group is),
 * is dropped with a notice and the rest are kept. An unknown field on an entry is reported, as on the scene itself.
 */
function readThreads(raw: readonly unknown[], notices: LoadNotice[], key: string): SceneThread[] {
  const threads = new Map<string, SceneThread>();
  for (const item of raw) {
    if (!isRecord(item) || !isNonEmptyString(item.id) || !isNonEmptyString(item.payoff) || (item.note !== undefined && typeof item.note !== 'string')) {
      notices.push({ code: 'dropped-scene-meta', message: `A thread declared on "${key}" is malformed and was dropped.` });
      continue;
    }
    const id = item.id.trim();
    const handle = id.toLowerCase();
    if (threads.has(handle)) {
      notices.push({ code: 'dropped-scene-meta', message: `The thread "${id}" is declared twice on "${key}"; the second was dropped.` });
      continue;
    }
    for (const extra of unknownKeys(item, THREAD_KEYS)) {
      notices.push({ code: 'unknown-field', message: `A thread on "${key}" has a field this version does not know ("${extra}"); it is dropped on the next save.` });
    }
    const note = typeof item.note === 'string' ? item.note.trim() : '';
    threads.set(handle, note === '' ? { id, payoff: item.payoff } : { id, payoff: item.payoff, note });
  }
  return [...threads.values()];
}

/** Serializes in §3's field order, with keys sorted where the spec leaves order to the map. */
export function serializeCoherenceFile(file: CoherenceFile): string {
  const ordered = {
    formatVersion: COHERENCE_FORMAT_VERSION,
    findings: file.findings.map((finding) => pick(finding, FINDING_KEYS)),
    runs: file.runs.map((run) => pick(run, RUN_KEYS)),
    sceneMeta: sortedMap(file.sceneMeta, (meta) => pick(meta, SCENE_META_KEYS)),
    worldRules: file.worldRules.map((rule) => pick(rule, WORLD_RULE_KEYS)),
    // Not written when empty, so a build that predates the key sees no unknown field in a file that holds no fact (§4.4).
    ...(file.knowledge.length > 0 ? { knowledge: file.knowledge.map((fact) => pick(fact, KNOWLEDGE_KEYS)) } : {}),
    reviewState: sortedMap(file.reviewState, (state) => ({
      lastReviewedRevision: state.lastReviewedRevision,
      lastReviewedAt: state.lastReviewedAt,
    })),
  };
  return `${JSON.stringify(ordered, null, 2)}\n`;
}

function sortedMap<T>(map: Record<string, T>, order: (value: T) => unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(map).sort()) {
    const value = map[key];
    if (value !== undefined) out[key] = order(value);
  }
  return out;
}

function pick(source: object, keys: readonly string[]): Obj {
  const out: Obj = {};
  for (const key of keys) {
    const value = (source as Obj)[key];
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/**
 * Reads one list of items: an item that fails its contract is named in a notice, and when `repeated` is given, an item
 * whose id was already read is dropped as a second copy.
 */
function readItems<T extends { readonly id: string }>(
  items: readonly unknown[],
  notices: LoadNotice[],
  read: (raw: unknown) => Read<T>,
  refused: (reason: string, raw: unknown) => LoadNotice,
  repeated?: (item: T) => LoadNotice,
): T[] {
  const out: T[] = [];
  const seen = new Set<string>();
  for (const raw of items) {
    const item = read(raw);
    if (!item.ok) notices.push(refused(item.reason, raw));
    else if (repeated !== undefined && seen.has(item.value.id)) notices.push(repeated(item.value));
    else {
      seen.add(item.value.id);
      out.push(item.value);
    }
  }
  return out;
}

/** "Unknown <noun>s "a", "b" read as …": the one notice that names every unknown value of a closed list. */
function unknownValues(code: LoadNoticeCode, noun: string, values: ReadonlySet<string>, tail: string): LoadNotice[] {
  if (values.size === 0) return [];
  const listed = [...values].map((value) => `"${value}"`).join(', ');
  return [{ code, message: `Unknown ${noun}${values.size > 1 ? 's' : ''} ${listed} ${tail}` }];
}

/**
 * Parses coherence.json text. Never throws: every failure is an outcome, so the
 * caller decides between recovery and read-only without a try/catch of its own.
 */
export function parseCoherenceFile(text: string): ParseOutcome {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (cause) {
    return { kind: 'corrupt', reason: `not JSON (${(cause as Error).message})` };
  }
  if (!isRecord(raw)) return { kind: 'corrupt', reason: 'the top level is not an object' };
  const version = raw.formatVersion;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    return { kind: 'corrupt', reason: 'formatVersion is missing or not a positive integer' };
  }
  if (version > COHERENCE_FORMAT_VERSION) return { kind: 'newer', formatVersion: version };
  if (!Array.isArray(raw.findings) || !Array.isArray(raw.runs) || !Array.isArray(raw.worldRules)) {
    return { kind: 'corrupt', reason: 'findings, runs or worldRules is not a list' };
  }
  if (!isRecord(raw.sceneMeta) || !isRecord(raw.reviewState)) {
    return { kind: 'corrupt', reason: 'sceneMeta or reviewState is not an object' };
  }

  const notices: LoadNotice[] = [];
  for (const key of unknownKeys(raw, TOP_KEYS)) {
    notices.push({ code: 'unknown-field', message: `coherence.json has a field this version does not know ("${key}"); it is dropped on the next save.` });
  }

  const file = emptyCoherenceFile();
  file.findings = readItems(
    raw.findings,
    notices,
    readFinding,
    (reason) => ({ code: 'dropped-finding', message: `A finding in coherence.json could not be read (${reason}) and was dropped.` }),
    (finding) => ({ code: 'dropped-finding', message: `Finding ${finding.id} appears twice in coherence.json; the second copy was dropped.` }),
  );
  file.runs = readItems(raw.runs, notices, readRun, (reason) => ({
    code: 'dropped-run',
    message: `A run in coherence.json could not be read (${reason}) and was dropped.`,
  }));
  const modes = new Set<string>();
  const parts = new Set<string>();
  for (const key of Object.keys(raw.sceneMeta).sort()) {
    const meta = readSceneMeta(raw.sceneMeta[key], notices, key, modes, parts);
    if (meta !== undefined) file.sceneMeta[key] = meta;
  }
  notices.push(
    ...unknownValues('unknown-story-part', 'story part', parts, 'read as the main story. The parts are prologue and epilogue.'),
    ...unknownValues('unknown-timeline-mode', 'timeline mode', modes, 'read as linear. The mode list is closed; a new mode needs a spec change.'),
  );
  file.worldRules = readItems(raw.worldRules, notices, readWorldRule, (reason) => ({
    code: 'dropped-world-rule',
    message: `A world rule could not be read (${reason}) and was dropped.`,
  }));
  if (raw.knowledge !== undefined && !Array.isArray(raw.knowledge)) {
    notices.push({ code: 'dropped-knowledge', message: 'The knowledge list in coherence.json is not a list and was dropped.' });
  }
  file.knowledge = readItems(
    Array.isArray(raw.knowledge) ? raw.knowledge : [],
    notices,
    readKnowledgeFact,
    (reason, item) => {
      const label = isRecord(item) && isNonEmptyString(item.text) ? `"${item.text.trim().slice(0, 60)}"` : 'one';
      return { code: 'dropped-knowledge', message: `A knowledge fact (${label}) could not be read (${reason}) and was dropped.` };
    },
    (fact) => ({ code: 'dropped-knowledge', message: `The knowledge fact "${fact.text.slice(0, 60)}" appears twice in coherence.json; the second copy was dropped.` }),
  );
  for (const key of Object.keys(raw.reviewState).sort()) {
    const read = readReviewState(raw.reviewState[key]);
    if (read.ok) file.reviewState[key] = read.value;
    else notices.push({ code: 'dropped-review-state', message: `The review state for "${key}" is malformed and was dropped.` });
  }
  return { kind: 'ok', file, notices };
}
