/**
 * The codex applies — [codex.md §2 and §7](../../../docs/architecture/codex.md), command-bus §5.
 *
 * `codex.attach` is `inverse`: it undoes only the delta it made, so an id that was already attached is never detached by
 * the undo. `codex.upsert` is `compensable`, with one compensation for the whole batch (an undo scope holds one payload):
 * each updated entry's prior copy is restored in reverse, so two updates to one entry come back to where they started.
 */

import { newId } from '@caotang/ids';
import {
  CODEX_REFERENCE_FIELDS,
  codexReferenceId,
  codexRelationId,
  isCodexDetailObject,
  type CodexAttachParams,
  type CodexReferenceEdit,
  type CodexRelationEdit,
  type CodexUpsertParams,
} from '@caotang/bus';

import {
  affectedOf,
  agentWriteSummary,
  countOf,
  inverseCommand,
  type ApplyMap,
  type CommandClock,
  type ProjectApply,
} from './apply-support.js';
import type { CodexCitation, CodexEntry, CodexIncludePolicy } from './manifest.js';
import type { ProjectState } from './state.js';

/**
 * codex.md §2's `type` has no default but is required, and validate requires nothing of a `create`, so an unspecified
 * type is written as the enum's "none of the above".
 */
const CODEX_DEFAULT_TYPE = 'other';

/** The optional keys an update can add that `Object.assign` from a prior copy cannot remove, so the undo deletes them. */
const ADDED_KEYS = ['updatedAt', 'visualRefs', 'citation', 'details', 'references', 'relations'] as const;

function requireCodexEntry(state: ProjectState, id: string): CodexEntry {
  const entry = (state.manifest.codex ?? []).find((e) => e.id === id);
  if (!entry) throw new Error(`no codex entry "${id}"`);
  return entry;
}

/** An entry's keyed object patched by key with `null` clearing one; an object left with no field is removed (halls.md §4.3). */
function patchKeyed(current: Record<string, unknown> | undefined, changes: Record<string, unknown>): Record<string, unknown> | undefined {
  const next = new Map(Object.entries(current ?? {}));
  for (const [key, value] of Object.entries(changes)) {
    if (value === null) next.delete(key);
    else if (value !== undefined) next.set(key, Array.isArray(value) ? [...value] : value);
  }
  return next.size === 0 ? undefined : Object.fromEntries(next);
}

/** Sets an optional entry field, or deletes it when the value is absent, so a cleared field is byte-identical to none. */
function setOrDelete<K extends 'details' | 'citation' | 'relations' | 'references'>(entry: CodexEntry, key: K, value: CodexEntry[K]): void {
  if (value === undefined) delete entry[key];
  else entry[key] = value;
}

type CreateOf<E> = Extract<E, { action: 'create' }>;
type UpdateOf<E> = Extract<E, { action: 'update' }>;

/**
 * A list of id-carrying records edited by `create`, `update` and `remove`. A create mints `<prefix>_…` unused in the list;
 * an update or remove names an existing id, which validate checked, so a missing one is a loud defect. An emptied list
 * is `undefined`, for the caller to remove.
 */
function editIdList<E extends { readonly action: 'create' | 'update' | 'remove' }>(
  current: readonly unknown[] | undefined,
  edits: readonly E[],
  spec: {
    readonly prefix: 'rel' | 'ref';
    readonly noun: 'relation' | 'reference';
    readonly idOf: (value: unknown) => string | undefined;
    readonly create: (edit: CreateOf<E>, id: string) => Record<string, unknown>;
    readonly update: (updated: Record<string, unknown>, edit: UpdateOf<E>) => void;
  },
): unknown[] | undefined {
  const list = [...(current ?? [])];
  const taken = new Set(list.flatMap((value) => spec.idOf(value) ?? []));
  for (const edit of edits) {
    if (edit.action === 'create') {
      const id = newId(spec.prefix, { taken });
      taken.add(id);
      list.push(spec.create(edit as CreateOf<E>, id));
      continue;
    }
    const targetId = (edit as unknown as { readonly id: string }).id;
    const at = list.findIndex((value) => spec.idOf(value) === targetId);
    if (at === -1) throw new Error(`${spec.noun} edit reached apply without a matching ${spec.noun}`);
    if (edit.action === 'remove') {
      list.splice(at, 1);
      continue;
    }
    const previous = list[at];
    if (!isCodexDetailObject(previous)) throw new Error(`${spec.noun} update reached apply without a matching ${spec.noun}`);
    const updated = { ...previous };
    spec.update(updated, edit as UpdateOf<E>);
    list[at] = updated;
  }
  return list.length === 0 ? undefined : list;
}

function applyCodexRelations(entry: CodexEntry, edits: readonly CodexRelationEdit[]): void {
  setOrDelete(entry, 'relations', editIdList(entry.relations, edits, {
    prefix: 'rel',
    noun: 'relation',
    idOf: codexRelationId,
    create: (edit, id) => ({ id, targetId: edit.targetId, ...(edit.label === undefined ? {} : { label: edit.label }) }),
    update: (updated, edit) => {
      if (edit.label === null) delete updated['label'];
      else if (edit.label !== undefined) updated['label'] = edit.label;
    },
  }));
}

function applyCodexReferences(entry: CodexEntry, edits: readonly CodexReferenceEdit[]): void {
  setOrDelete(entry, 'references', editIdList(entry.references, edits, {
    prefix: 'ref',
    noun: 'reference',
    idOf: codexReferenceId,
    create: (edit, id) => ({
      id,
      ...Object.fromEntries(CODEX_REFERENCE_FIELDS.flatMap((field) => (typeof edit[field] === 'string' ? [[field, edit[field]]] : []))),
    }),
    update: (updated, edit) => {
      for (const field of CODEX_REFERENCE_FIELDS) {
        const value = edit[field];
        if (value === null) delete updated[field];
        else if (typeof value === 'string') updated[field] = value;
      }
    },
  }));
}

type UpsertOp = CodexUpsertParams['entries'][number];

/** The keyed and id-listed fields an op carries, applied the same way to a create and an update. */
function applyStructuredFields(entry: CodexEntry, op: UpsertOp): void {
  if (op.details !== undefined) setOrDelete(entry, 'details', patchKeyed(entry.details, op.details));
  if (op.referenceEdits !== undefined) applyCodexReferences(entry, op.referenceEdits);
  if (op.relationEdits !== undefined) applyCodexRelations(entry, op.relationEdits);
}

/** A `source` entry's citation fields, patched by key with `null` clearing one (halls.md §4.3, csl.md §14). */
function applyCodexCitation(entry: CodexEntry, changes: NonNullable<UpsertOp['citation']>): void {
  setOrDelete(entry, 'citation', patchKeyed(entry.citation as Record<string, unknown> | undefined, changes) as CodexCitation | undefined);
}

/** A codex entry copied whole, arrays included — §5's "prior-state copy". */
function copyCodexEntry(entry: CodexEntry): CodexEntry {
  return {
    ...entry,
    aliases: [...entry.aliases],
    exclude: [...entry.exclude],
    attachments: [...entry.attachments],
    keywords: [...entry.keywords],
    sources: entry.sources.map((source) => ({ ...source })),
    ...(entry.visualRefs === undefined ? {} : { visualRefs: [...entry.visualRefs] }),
    ...(entry.citation === undefined ? {} : { citation: structuredClone(entry.citation) }),
    ...(entry.relations === undefined ? {} : { relations: entry.relations.map((relation) => ({ ...(relation as Record<string, unknown>) })) }),
  };
}

/**
 * `attachTo` / `detachFrom` against what was attached, deduplicated (§2's `attachments` is a set). One implementation for
 * `codex.attach` and `codex.upsert`, and it returns the delta because an id this dispatch did not attach must not appear in
 * the detach that undoes it.
 */
function applyAttachmentDelta(
  entry: CodexEntry,
  attachTo: readonly string[],
  detachFrom: readonly string[],
): { readonly attached: string[]; readonly detached: string[] } {
  const before = new Set(entry.attachments);
  const attached: string[] = [];
  for (const id of attachTo) {
    if (!before.has(id) && !attached.includes(id)) attached.push(id);
  }
  const detached: string[] = [];
  for (const id of detachFrom) {
    if (before.has(id) && !detached.includes(id)) detached.push(id);
  }
  const keep = new Set(detached);
  entry.attachments = [...entry.attachments.filter((id) => !keep.has(id)), ...attached];
  return { attached, detached };
}

export function codexApplies(clock: CommandClock): ApplyMap {
  const codexAttach: ProjectApply<CodexAttachParams> = (state, params, context) => {
    const entry = requireCodexEntry(state, params.entryId);
    const { attached, detached } = applyAttachmentDelta(entry, params.attachTo, params.detachFrom);
    context.undo.inverse(
      inverseCommand('codex.attach', { entryId: params.entryId, attachTo: detached, detachFrom: attached }, clock),
    );
    // §8's `affected` is the nodes whose codex panel changed: the delta, the same one the inverse is built from.
    const parts: string[] = [];
    if (attached.length > 0) parts.push(`attached "${entry.name}" to ${countOf(attached.length, 'node')}`);
    if (detached.length > 0) parts.push(`detached it from ${countOf(detached.length, 'node')}`);
    context.report({
      affected: affectedOf(state, attached),
      summary: agentWriteSummary(
        context,
        `the agent’s codex links for “${entry.name}”`,
        parts.length > 0 ? parts.join(' and ') : `left "${entry.name}" attached exactly as it was`,
      ),
    });
    return { entryId: params.entryId, attached, detached, attachments: [...entry.attachments] };
  };

  /**
   * `codex.upsert` — the batch. An update writes only the fields it carries. `origin` follows the envelope (an import's
   * provenance, else the issuer) and an update never flips it; an update's sources are appended, never replaced.
   */
  const codexUpsert: ProjectApply<CodexUpsertParams> = (state, params, context) => {
    const beforeFields = state.manifest.codexDetailFields;
    if (params.detailField !== undefined) {
      state.manifest.codexDetailFields = [...(beforeFields ?? []), { ...params.detailField }];
    }
    const codex = state.manifest.codex ?? [];
    if (params.entries.length > 0) state.manifest.codex = codex;
    const taken = new Set(codex.map((entry) => entry.id));
    const stamp = new Date(clock.now()).toISOString();
    const created: CodexEntry[] = [];
    const updated: { readonly entry: CodexEntry; readonly before: CodexEntry }[] = [];

    for (const op of params.entries) {
      if (op.action === 'create') {
        const entry: CodexEntry = {
          id: newId('c', { taken }),
          name: op.name ?? '',
          aliases: [...(op.aliases ?? [])],
          type: op.type ?? CODEX_DEFAULT_TYPE,
          description: op.description ?? '',
          // codex.md §2 states these two defaults by name.
          includePolicy: (op.includePolicy as CodexIncludePolicy) ?? 'detected',
          caseSensitive: op.caseSensitive ?? false,
          exclude: [...(op.exclude ?? [])],
          attachments: [],
          keywords: [...(op.keywords ?? [])],
          origin: context.provenance === 'import' ? 'import' : context.issuedBy === 'agent' ? 'agent' : 'manual',
          sources: (op.sources ?? []).map((source) => ({ ...source })),
          // video-prompt-pack.md §3: repeats dropped, and an empty list is left off as the manifest omits it.
          ...(op.visualRefs === undefined || op.visualRefs.length === 0 ? {} : { visualRefs: [...new Set(op.visualRefs)] }),
          createdAt: stamp,
          updatedAt: stamp,
        };
        if (op.citation !== undefined && op.citation !== null) applyCodexCitation(entry, op.citation);
        applyStructuredFields(entry, op);
        taken.add(entry.id);
        // `detachFrom` on a create is inert: nothing is attached yet.
        applyAttachmentDelta(entry, op.attachTo ?? [], op.detachFrom ?? []);
        codex.push(entry);
        created.push(entry);
        continue;
      }

      // Validate refuses an update with no id or an unknown one, so reaching the throw is a defect.
      if (typeof op.id !== 'string') {
        throw new Error('an update op reached codex.upsert with no entry id');
      }
      const entry = requireCodexEntry(state, op.id);
      const before = copyCodexEntry(entry);
      if (op.name !== undefined) entry.name = op.name;
      if (op.aliases !== undefined) entry.aliases = [...op.aliases];
      if (op.type !== undefined) entry.type = op.type;
      if (op.description !== undefined) entry.description = op.description;
      if (op.includePolicy !== undefined) entry.includePolicy = op.includePolicy as CodexIncludePolicy;
      if (op.caseSensitive !== undefined) entry.caseSensitive = op.caseSensitive;
      if (op.exclude !== undefined) entry.exclude = [...op.exclude];
      if (op.keywords !== undefined) entry.keywords = [...op.keywords];
      if (op.visualRefs !== undefined) entry.visualRefs = [...new Set(op.visualRefs)];
      // `citation: null` clears the whole line; a patch clears the keys it names with `null` (halls.md §4.3).
      if (op.citation === null) delete entry.citation;
      else if (op.citation !== undefined) applyCodexCitation(entry, op.citation);
      applyStructuredFields(entry, op);
      if (op.attachTo !== undefined || op.detachFrom !== undefined) {
        applyAttachmentDelta(entry, op.attachTo ?? [], op.detachFrom ?? []);
      }
      if (op.sources !== undefined) {
        entry.sources = [...entry.sources, ...op.sources.map((source) => ({ ...source }))];
      }
      entry.updatedAt = stamp;
      updated.push({ entry, before });
    }

    context.undo.compensate(
      params.detailField === undefined
        ? `undo the ${created.length} created and ${updated.length} updated codex entries`
        : `undo adding the codex detail field "${params.detailField.label}"`,
      () => {
        if (params.detailField !== undefined) {
          if (beforeFields === undefined) delete state.manifest.codexDetailFields;
          else state.manifest.codexDetailFields = beforeFields;
        }
        // Reverse order, so two updates to one entry unwind the way they were made.
        for (const { entry, before } of [...updated].reverse()) {
          Object.assign(entry, copyCodexEntry(before));
          // Absent is a legal value of each optional key, restored as absence (the exit gate compares bytes).
          for (const key of ADDED_KEYS) {
            if (!(key in before)) delete entry[key];
          }
        }
        for (const entry of [...created].reverse()) {
          const at = codex.findIndex((candidate) => candidate.id === entry.id);
          if (at >= 0) codex.splice(at, 1);
        }
      },
    );

    // §8's `affected` for a batch: the nodes an op's `attachTo` named, not the entries' whole attachment sets.
    const attachedNodes: string[] = [];
    for (const op of params.entries) {
      for (const id of op.attachTo ?? []) {
        if (!attachedNodes.includes(id)) attachedNodes.push(id);
      }
    }

    context.report({
      affected: affectedOf(state, attachedNodes),
      summary: params.detailField === undefined ? agentWriteSummary(
        context,
        `the agent’s codex change: ${created.length} created, ${updated.length} updated${attachedNodes.length > 0 ? `, ${countOf(attachedNodes.length, 'node')} attached` : ''}`,
        `created ${created.length} and updated ${updated.length} codex ${created.length + updated.length === 1 ? 'entry' : 'entries'}${attachedNodes.length > 0 ? `, attached to ${countOf(attachedNodes.length, 'node')}` : ''}`,
      ) : `added the codex detail field "${params.detailField.label}" for "${params.detailField.type}"`,
    });

    return {
      created: created.map((entry) => entry.id),
      updated: updated.map(({ entry }) => entry.id),
      count: created.length + updated.length,
    };
  };

  return { 'codex.attach': codexAttach, 'codex.upsert': codexUpsert };
}
