/**
 * Validation primitives for every `validate` ([command-bus.md §2](docs/architecture/command-bus.md)): pure and total, reading only the
 * snapshot. A refusal is `Result<never, CommandError>` carrying §7's prose `message` and a `correctiveHint` naming the fix.
 */

import { err, ok, type CommandError, type PerOpFailure, type Result } from './result.js';
import { isFixedRootId, type CommandName, type ValidationNode, type ValidationSnapshot } from './command.js';

/** §7's own example hint, verbatim: "use binder.read_tree to list valid ids". */
export const HINT_READ_TREE = 'use binder.read_tree to list valid ids';

/**
 * Every top-level key §9 declares for each name, in §9's order: the closed params surface. An undeclared key is refused, never dropped
 * (§2's "schema-validated"), so an op naming `origin` cannot be silently ignored (codex.md §2). Typed over the closed set, and the three
 * `view.*` "various" rows are declared only here; `test/registry.test.ts` compares the table with §9.
 */
export const DECLARED_PARAMS: Readonly<Record<CommandName, readonly string[]>> = {
  'binder.create': ['parentId', 'type', 'title', 'kind'],
  'binder.move': ['nodeId', 'newParentId', 'index'],
  'binder.rename': ['nodeId', 'title'],
  'binder.setMeta': ['nodeId', 'patch'],
  'binder.setSynopsis': ['nodeId', 'synopsis'],
  'binder.setPublish': ['nodeId', 'patch'],
  'notes.set': ['nodeId', 'notes'],
  'notes.append': ['nodeId', 'text', 'divider'],
  'doc.write': ['docId', 'body', 'expectedRevision'],
  'editor.insert': ['docId', 'offset', 'text', 'expectedRevision'],
  'editor.replaceRange': ['docId', 'range', 'text', 'expectedRevision'],
  'codex.upsert': ['entries', 'detailField'],
  'codex.attach': ['entryId', 'attachTo', 'detachFrom'],
  'export.compile': ['format', 'recipeName', 'templateId'],
  'export.compileSelection': ['includeRootIds', 'format', 'templateId', 'recipeName'],
  'project.deleteNode': ['nodeId'],
  'view.setSelection': ['nodeIds'],
  'view.setActiveDoc': ['docId'],
  'view.setScroll': ['nodeId', 'offset'],
  'view.setExpanded': ['nodeId', 'expanded'],
  'view.setCorkboardScope': ['nodeId'],
  'coherence.setSceneMeta': ['docId', 'patch'],
  'coherence.setFindingStatus': ['findingId', 'status', 'reason', 'note'],
  'coherence.discardRun': ['runId'],
  'coherence.addKnowledgeFact': ['text', 'ruleId', 'entryId'],
  'coherence.editKnowledgeFact': ['factId', 'text', 'ruleId', 'entryId'],
  'coherence.removeKnowledgeFact': ['factId'],
  'mcp.invoke': ['serverKey', 'toolName', 'args', 'expectedPins'],
  'mcp.readResource': ['serverKey', 'uri', 'pickedBy', 'viaTemplate'],
  'extension.install': ['stagingId'],
  'extension.setEnabled': ['name', 'enabled'],
  'extension.remove': ['name'],
  'storyboard.create': ['id', 'parentId', 'title', 'scene'],
  'shot.create': ['id', 'parentId', 'title', 'stored'],
  'shot.setMeta': ['nodeId', 'stored', 'expect'],
  'project.rename': ['title'],
  'project.restoreRun': ['runId'],
  'project.setMetadata': ['patch'],
  'project.importAsset': ['stagingId', 'target'],
  'vocabulary.upsert': ['kind', 'id', 'name', 'color'],
  'vocabulary.remove': ['kind', 'id'],
  'recipe.save': ['name', 'includeRootIds', 'format', 'templateId', 'options'],
  'recipe.delete': ['name'],
  'binder.saveFilter': ['filter'],
  'binder.deleteFilter': ['filterId'],
  'project.saveGoal': ['goal'],
  'project.deleteGoal': ['goalId'],
  'shot.importImage': ['nodeId', 'stagingId'],
  'shot.importImages': ['items'],
  'screenplay.import': ['format', 'text', 'parentId', 'codex'],
  'dialogue.importInk': ['containers', 'parentId'],
  'dialogue.setMeta': ['nodeId', 'patch'],
  'script.setShowMeta': ['nodeId', 'patch'],
  'script.setEpisodeMeta': ['nodeId', 'patch'],
  'skill.import': ['stagingId'],
  'skill.write': ['name', 'path', 'text'],
  'skill.delete': ['name'],
  'skill.setEnabled': ['name', 'enabled'],
  'timeline.apply': ['ops', 'label'],
  'project.setCalendar': ['calendar', 'lens'],
  'asset.import': ['stagingId', 'links', 'caption', 'alt', 'source', 'largePhotos'],
  'asset.importBatch': ['items', 'largePhotos'],
  'asset.setMeta': ['assetId', 'patch', 'expect'],
  'asset.transcribe': ['into', 'pages', 'title'],
  'asset.setLinkMeta': ['linkId', 'patch', 'expect'],
  'asset.link': ['assetId', 'target', 'role', 'note'],
  'asset.unlink': ['linkId'],
  'asset.makeDocumentLevel': ['linkId'],
  'asset.repin': ['linkId', 'selection'],
  'asset.reorderLinks': ['target', 'orderedIds'],
  'asset.delete': ['assetId'],
  'asset.sweep': [],
  'asset.relink': ['pairs'],
  'asset.storeWorkingCopies': ['assetIds'],
  'source.import': ['stagingId', 'fileName', 'via'],
  'source.importBatch': ['items'],
  'source.annotate': ['ops'],
  'source.rename': ['sourceId', 'title'],
  'source.setMeta': ['sourceId', 'patch'],
  'source.delete': ['sourceId', 'deleteCitations'],
  'source.retext': ['sourceId', 'stagingId'],
  'source.reanchor': ['annotationId', 'anchor'],
  'comic.createBook': ['parentId', 'title', 'settings', 'pages'],
  'comic.setBook': ['nodeId', 'stored', 'expect'],
  'comic.setPage': ['nodeId', 'stored', 'expect'],
  'comic.setScript': ['nodeId', 'scriptDocId', 'expect'],
  'comic.scriptFromPages': ['nodeId', 'expectedRevision'],
  'comic.derive': ['nodeId', 'doc', 'expectedRevision', 'expect'],
  'comic.letter': ['nodeId', 'doc', 'expectedRevision', 'expect', 'panel', 'line'],
  'project.setInstructions': ['text', 'expectedDigest'],
  'memory.write': ['slug', 'type', 'title', 'body', 'expectedDigest'],
  'memory.forget': ['slug'],
  'macro.save': ['macro'],
  'macro.delete': ['macroId'],
  'hook.save': ['hook'],
  'hook.delete': ['hookId'],
  'codex.importBatch': ['entries', 'pages', 'parentId'],
  'binder.importTree': ['parentId', 'nodes', 'vocabulary', 'termColors', 'codex', 'pictures', 'goals'],
  'hall.apply': ['hall', 'codexTypeLabels', 'nodes', 'vocabulary', 'recipes', 'instructions', 'hooks', 'filters', 'goal', 'codex', 'skills'],
  'hall.clear': [],
};

/** §9's three "various" rows, spelled out — asserted, not inferred. */
export const VARIOUS_PARAM_NAMES: readonly CommandName[] = [
  'view.setSelection',
  'view.setActiveDoc',
  'view.setScroll',
];

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A `CommandError` with the optional target and hint left out when absent. */
function errorOf(code: CommandError['code'], message: string, correctiveHint?: string, target?: string): CommandError {
  return { code, message, ...(target === undefined ? {} : { target }), ...(correctiveHint === undefined ? {} : { correctiveHint }) };
}

/** Shape refusals: `invalid-params`. */
export function invalidError(message: string, correctiveHint?: string, target?: string): CommandError {
  return errorOf('invalid-params', message, correctiveHint, target);
}

export function notFoundError(message: string, correctiveHint?: string, target?: string): CommandError {
  return errorOf('not-found', message, correctiveHint, target);
}

export function limitExceededError(message: string, correctiveHint?: string, target?: string): CommandError {
  return errorOf('limit-exceeded', message, correctiveHint, target);
}

/** The same four, as refusals a validator can return directly. */
export function invalid(message: string, correctiveHint?: string, target?: string): Result<never, CommandError> {
  return err(invalidError(message, correctiveHint, target));
}

/**
 * A vocabulary id the project does not hold. It carries `details.unknownVocabulary`, so a plan can tell this miss from a shape
 * error: a step that names a term an earlier step of the plan adds is checked again when it runs, not refused up front.
 */
export function unknownTerm(kind: 'status' | 'label', message: string, correctiveHint: string, target: string): Result<never, CommandError> {
  return err({ ...invalidError(message, correctiveHint, target), details: { unknownVocabulary: kind } });
}

export function notFound(message: string, correctiveHint?: string, target?: string): Result<never, CommandError> {
  return err(notFoundError(message, correctiveHint, target));
}

/** A limit from the format or a tool contract, not a malformed value. */
export function limitExceeded(message: string, correctiveHint?: string, target?: string): Result<never, CommandError> {
  return err(limitExceededError(message, correctiveHint, target));
}

/**
 * A refusal that the request changes nothing. The undo path reads `details.changesNothing`: an inverse that changes nothing has nothing
 * to undo, and `binder.setMeta` registers no inverse for a write that changed no field, so such a refusal is never an undo failure.
 */
export function changesNothing(message: string, correctiveHint: string, target: string): Result<never, CommandError> {
  return err({ code: 'invalid-params', message, correctiveHint, target, details: { changesNothing: true } });
}

export function cycleError(message: string, correctiveHint?: string, target?: string): Result<never, CommandError> {
  return err(errorOf('cycle', message, correctiveHint, target));
}

/** A refusal on its way from `need` to the `refusing` that returns it. */
class Refused {
  constructor(readonly result: Result<never, CommandError>) {}
}

/** The value of an accepted step, or the step's refusal carried out of the validator; only valid inside `refusing`. */
export function need<T>(result: Result<T, CommandError>): T {
  if (!result.ok) throw new Refused(result);
  return result.value;
}

/** A validator written with `need`: the first refusal is the result, and anything else thrown stays a throw. */
export function refusing<P>(
  body: (params: unknown, snapshot: ValidationSnapshot) => Result<P, CommandError>,
): (params: unknown, snapshot: ValidationSnapshot) => Result<P, CommandError> {
  return (params, snapshot) => {
    try {
      return body(params, snapshot);
    } catch (error) {
      if (error instanceof Refused) return error.result;
      throw error;
    }
  };
}

/** The params root, or a refusal naming what a caller actually passed. */
export function requireParams(params: unknown): Result<Record<string, unknown>, CommandError> {
  if (isRecord(params)) return ok(params);
  return invalid(
    `params must be an object, got ${describe(params)}`,
    'every command takes one flat params object — see the registry table for this name',
  );
}

/**
 * `requireParams` and the closed-key refusal in one call, run before any field is read, so a misspelled key is reported as itself
 * rather than as a cascade of missing fields. Presence counts, not value: a key set to `undefined` is still refused. The refusal names
 * the key and the accepted set (§7).
 */
export function requireDeclaredParams(
  name: CommandName,
  params: unknown,
): Result<Record<string, unknown>, CommandError> {
  const p = requireParams(params);
  if (!p.ok) return p;
  const accepted = DECLARED_PARAMS[name];
  const unexpected = Object.keys(p.value).filter((key) => !accepted.includes(key));
  if (unexpected.length > 0) {
    const named = unexpected.map((key) => `"${key}"`).join(', ');
    // A command that takes no params at all says so, rather than printing an empty accepted list.
    const hint =
      accepted.length === 0
        ? `${name} takes no params at all — drop ${unexpected.length === 1 ? 'that key' : 'those keys'} and resend`
        : `${name} accepts only: ${accepted.join(', ')} — drop ${unexpected.length === 1 ? 'that key' : 'those keys'} and resend`;
    return invalid(`${name} takes no ${unexpected.length === 1 ? 'param' : 'params'} ${named}`, hint, unexpected[0]);
  }
  return p;
}

export function describe(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'an array';
  return `a ${typeof value}`;
}

/** A value as a refusal quotes it. Not `JSON.stringify`, which throws on a BigInt or a cycle and would make `validate` partial (§2). */
export function showValue(value: unknown): string {
  if (value === undefined) return 'nothing';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return describe(value);
}

export function requireString(
  params: Record<string, unknown>,
  key: string,
  maxChars?: number,
): Result<string, CommandError> {
  const value = params[key];
  if (typeof value !== 'string') {
    return invalid(`params.${key} must be a string, got ${describe(value)}`, `pass ${key} as a string`, key);
  }
  if (maxChars !== undefined && [...value].length > maxChars) {
    return limitExceeded(
      `params.${key} is ${[...value].length} characters, limit ${maxChars}`,
      `shorten ${key} to ${maxChars} characters`,
      key,
    );
  }
  return ok(value);
}

/**
 * A string that has to name something: blank after trim is refused. Opt-in per field, because `notes`, `synopsis` and `body` take an
 * empty string as "clear it".
 */
export function requireNonBlankString(
  params: Record<string, unknown>,
  key: string,
  opts: { maxChars?: number; blankHint?: string } = {},
): Result<string, CommandError> {
  const value = requireString(params, key, opts.maxChars);
  if (!value.ok) return value;
  if (value.value.trim().length === 0) {
    return invalid(
      `params.${key} must not be blank`,
      opts.blankHint ?? `pass a non-blank ${key}`,
      key,
    );
  }
  return value;
}

/** The optional form, for a field whose *absence* is allowed and whose blankness is not. */
export function optionalNonBlankString(
  params: Record<string, unknown>,
  key: string,
  opts: { maxChars?: number; blankHint?: string } = {},
): Result<string | undefined, CommandError> {
  if (params[key] === undefined) return ok(undefined);
  return requireNonBlankString(params, key, opts);
}

export function optionalString(
  params: Record<string, unknown>,
  key: string,
  maxChars?: number,
): Result<string | undefined, CommandError> {
  if (params[key] === undefined) return ok(undefined);
  return requireString(params, key, maxChars);
}

/** A patch field that is absent (leave it), `null` (clear it) or a string (set it): `MetaPatch.status`'s shape, for an exact inverse. */
export function optionalNullableString(
  params: Record<string, unknown>,
  key: string,
  maxChars?: number,
): Result<string | null | undefined, CommandError> {
  if (params[key] === undefined) return ok(undefined);
  if (params[key] === null) return ok(null);
  return requireString(params, key, maxChars);
}

export function requireInteger(
  params: Record<string, unknown>,
  key: string,
  opts: { min?: number; max?: number; maxHint?: string } = {},
): Result<number, CommandError> {
  const value = params[key];
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    return invalid(`params.${key} must be an integer, got ${describe(value)}`, `pass ${key} as an integer`, key);
  }
  if (opts.min !== undefined && value < opts.min) {
    return invalid(`params.${key} must be ≥ ${opts.min}, got ${value}`, undefined, key);
  }
  if (opts.max !== undefined && value > opts.max) {
    return invalid(
      `params.${key} must be ≤ ${opts.max}, got ${value}`,
      opts.maxHint ?? `pass ${key} at or below ${opts.max}`,
      key,
    );
  }
  return ok(value);
}

export function optionalBoolean(
  params: Record<string, unknown>,
  key: string,
): Result<boolean | undefined, CommandError> {
  const value = params[key];
  if (value === undefined) return ok(undefined);
  if (typeof value !== 'boolean') {
    return invalid(`params.${key} must be a boolean, got ${describe(value)}`, `pass ${key} as true or false`, key);
  }
  return ok(value);
}

/**
 * A list of strings in which every entry names something: a blank entry is refused at its index, never cleaned, so the payload keeps its
 * length. An empty list stays accepted; the commands that need one entry say so themselves (`export.compileSelection`).
 */
export function requireStringArray(
  params: Record<string, unknown>,
  key: string,
  opts: { maxItems?: number } = {},
): Result<string[], CommandError> {
  const value = params[key];
  if (!Array.isArray(value)) {
    return invalid(`params.${key} must be an array of strings, got ${describe(value)}`, `pass ${key} as an array of strings`, key);
  }
  const out: string[] = [];
  for (const [i, item] of value.entries()) {
    if (typeof item !== 'string') {
      return invalid(`params.${key}[${i}] must be a string, got ${describe(item)}`, undefined, `${key}[${i}]`);
    }
    if (item.trim().length === 0) {
      return invalid(
        `params.${key}[${i}] must not be blank`,
        `every entry in ${key} has to name something — drop the blank one, or leave the key out entirely`,
        `${key}[${i}]`,
      );
    }
    if (opts.maxItems !== undefined && value.length > opts.maxItems) {
      return limitExceeded(`params.${key} has ${value.length} entries, limit ${opts.maxItems}`, `send at most ${opts.maxItems} entries`, key);
    }
    out.push(item);
  }
  return ok(out);
}

// Snapshot reads — pure lookups over the §2 read-view.

export function findNode(snapshot: ValidationSnapshot, id: string): ValidationNode | undefined {
  return snapshot.manifest.tree.find((n) => n.id === id);
}

/** A node id from a params field, refused with §7's hint when unknown. */
export function requireNode(
  snapshot: ValidationSnapshot,
  params: Record<string, unknown>,
  key: string,
): Result<ValidationNode, CommandError> {
  const id = requireString(params, key);
  if (!id.ok) return id;
  const node = findNode(snapshot, id.value);
  if (!node) return notFound(`no node with id "${id.value}"`, HINT_READ_TREE, id.value);
  return ok(node);
}

/** A node that can hold children: the tree root, or a folder. */
export function isContainer(node: ValidationNode): boolean {
  return node.type === 'root' || node.type === 'folder';
}

/** `binder.move`'s cycle check (§9): whether walking up from `nodeId` meets `ancestorId`. */
export function isDescendantOf(
  snapshot: ValidationSnapshot,
  nodeId: string,
  ancestorId: string,
): boolean {
  let cursor = findNode(snapshot, nodeId);
  const seen = new Set<string>();
  while (cursor) {
    if (cursor.id === ancestorId) return true;
    if (seen.has(cursor.id)) return false; // defensive: a malformed parent cycle
    seen.add(cursor.id);
    if (cursor.parentId === null) return false;
    cursor = findNode(snapshot, cursor.parentId);
  }
  return false;
}

/** The document record a body-writing command addresses, if it is loaded. */
export function documentLength(snapshot: ValidationSnapshot, docId: string): number | undefined {
  return snapshot.documents.get(docId)?.body.length;
}

// Batch failures — §2's "list failures per-op".

export function toPerOpFailure(target: string, error: CommandError): PerOpFailure {
  return {
    target,
    code: error.code,
    message: error.message,
    ...(error.correctiveHint === undefined ? {} : { correctiveHint: error.correctiveHint }),
    ...(error.details === undefined ? {} : { details: error.details }),
  };
}

/** A batch's per-op failures as one `invalid-params` refusal, with every failure in `details.failures` so one resubmission fixes all. */
export function batchRefusal(failures: PerOpFailure[], correctiveHint?: string): Result<never, CommandError> {
  const first = failures[0];
  return err({
    code: 'invalid-params',
    message:
      failures.length === 1 && first !== undefined
        ? `batch refused: ${first.message}`
        : `batch refused: ${failures.length} of the submitted ops failed validation`,
    ...(correctiveHint === undefined ? {} : { correctiveHint }),
    details: { failures },
  });
}

export { isFixedRootId };
