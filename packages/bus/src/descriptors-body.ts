/** The notes and body writes: `notes.set`, `notes.append`, `doc.write` and the editor primitives (command-bus.md §9, project-format §2). */

import { err, ok, type CommandError, type Result } from './result.js';
import type {
  CommandDescriptor,
  DocWriteParams,
  EditorInsertParams,
  EditorReplaceRangeParams,
  NotesAppendParams,
  NotesSetParams,
  ValidationNode,
  ValidationSnapshot,
} from './command.js';
import {
  documentLength,
  invalid,
  isRecord,
  need,
  notFound,
  optionalBoolean,
  requireInteger,
  requireNode,
  refusing,
  requireDeclaredParams,
  requireString,
} from './params.js';

export const NOTES_MAX = 50_000;
const NOTES_APPEND_MAX = 2000;

function rangeHint(length: number): string {
  return `offsets run 0-${length} in body coordinates - re-read the document for its current length`;
}

// §9 — notes

export const notesSet: CommandDescriptor<NotesSetParams> = {
  mutates: 'project',
  agentRisk: 'write-confirm',
  undo: 'compensable',
  validate: refusing((params, snapshot) => {
    const p = need(requireDeclaredParams('notes.set', params));
    const node = need(requireNode(snapshot, p, 'nodeId'));
    const notes = need(requireString(p, 'notes', NOTES_MAX));
    return ok({ nodeId: node.id, notes });
  }),
};

export const notesAppend: CommandDescriptor<NotesAppendParams> = {
  mutates: 'project',
  agentRisk: 'write-auto',
  undo: 'compensable',
  validate: refusing((params, snapshot) => {
    const p = need(requireDeclaredParams('notes.append', params));
    const node = need(requireNode(snapshot, p, 'nodeId'));
    // agent-harness §3 row 6: "note overflow → suggests `notes.replace`
    // (confirm-class)" — the overflow refusal is where that suggestion lives.
    const text = requireString(p, 'text', NOTES_APPEND_MAX);
    if (!text.ok) {
      if (text.error.code === 'limit-exceeded') {
        return err({ ...text.error, correctiveHint: 'use notes.replace (write-confirm) for content over 2k characters' });
      }
      return text;
    }
    const divider = need(optionalBoolean(p, 'divider'));
    return ok({
      nodeId: node.id,
      text: text.value,
      ...(divider === undefined ? {} : { divider }),
    });
  }),
};

// §9 — body writes

/**
 * A node that holds a body: a document, or a dialogue container whose body is its Ink (dialogue-narrative.md §2.1).
 * `doc.write` and the autosave path write both, so both pass here.
 */
function requireDocumentNode(
  snapshot: ValidationSnapshot,
  p: Record<string, unknown>,
  key: string,
): Result<ValidationNode, CommandError> {
  const node = requireNode(snapshot, p, key);
  if (!node.ok) return node;
  if (node.value.type !== 'document' && node.value.type !== 'dialogue') {
    return invalid(
      `"${node.value.id}" is a ${node.value.type}, not a document — only document and dialogue nodes have a body`,
      'use binder.create with type "document" or "dialogue" first',
      key,
    );
  }
  return node;
}

/**
 * The files the loader tries for a body node, in order: the kind's own (`.ink`, `.fountain`, `.md`) and then the `.md` an older save
 * wrote. A copy of the store's `bodyNamesOf`, which the bus cannot import; `packages/store/test/bus-body-file.test.ts` pins the two.
 */
function bodyFilePaths(node: ValidationNode): string[] {
  const extension = node.type === 'dialogue' ? 'ink' : node.kind === 'screenplay' ? 'fountain' : 'md';
  const own = `docs/${node.id}.${extension}`;
  const legacy = `docs/${node.id}.md`;
  return own === legacy ? [own] : [own, legacy];
}

/**
 * The loaded body length, or a refusal naming the node's files: the id already resolved, so the file is the surface that fixes a missing
 * body (§7). `because` says what the body was needed for. The bus cannot tell an unreadable file from a missing row, so it names no cause.
 */
function requireLoadedBody(
  snapshot: ValidationSnapshot,
  node: ValidationNode,
  because = 'so its offsets cannot be validated',
): Result<number, CommandError> {
  const length = documentLength(snapshot, node.id);
  if (length === undefined) {
    const paths = bodyFilePaths(node);
    const names = paths.map((path) => `"${path}"`).join(' or ');
    return notFound(
      `document "${node.id}" has no body loaded — ${because}`,
      `the surface to fix is the document's own file, not this command's params: the body of "${node.id}" lives in ${names}, and the loader gave the document no body to read. A file that is not UTF-8 text is one reason, and a body the runtime had no row for is the other, and the bus cannot tell the two apart — so make sure the file holds UTF-8 text, then reload the project. The id itself resolved, so binder.read_tree cannot help here`,
      node.id,
    );
  }
  return ok(length);
}

/** Parses §6's `expectedRevision` and nothing else: the comparison is the pipeline's, so one place knows which commands guard a revision. */
function expectedRevision(p: Record<string, unknown>): Result<number | undefined, CommandError> {
  if (p['expectedRevision'] === undefined) return ok(undefined);
  return requireInteger(p, 'expectedRevision', { min: 0 });
}

export const docWrite: CommandDescriptor<DocWriteParams> = {
  mutates: 'project',
  agentRisk: 'write-confirm',
  undo: 'compensable',
  // §6: the one document-writing row of §9 that an agent may emit directly.
  guardsRevision: true,
  validate: refusing((params, snapshot) => {
    const p = need(requireDeclaredParams('doc.write', params));
    const doc = need(requireDocumentNode(snapshot, p, 'docId'));
    // Order: undeclared keys, then the id, then the params, then the loaded-body state, so the defect a caller must fix comes first.
    const body = need(requireString(p, 'body'));
    const revision = need(expectedRevision(p));
    // As the editor commands check: a file that is not UTF-8 opens with no body, and the refusal belongs here, not in the apply.
    need(requireLoadedBody(snapshot, doc, 'so it cannot be written to'));
    return ok({
      docId: doc.id,
      body,
      ...(revision === undefined ? {} : { expectedRevision: revision }),
    });
  }),
};

export const editorInsert: CommandDescriptor<EditorInsertParams> = {
  mutates: 'project',
  agentRisk: 'never',
  undo: 'compensable',
  guardsRevision: true,
  validate: refusing((params, snapshot) => {
    const p = need(requireDeclaredParams('editor.insert', params));
    const doc = need(requireDocumentNode(snapshot, p, 'docId'));
    const length = need(requireLoadedBody(snapshot, doc));
    const offset = need(requireInteger(p, 'offset', {
      min: 0,
      max: length,
      maxHint: rangeHint(length),
    }));
    const text = need(requireString(p, 'text'));
    const revision = need(expectedRevision(p));
    return ok({
      docId: doc.id,
      offset,
      text,
      ...(revision === undefined ? {} : { expectedRevision: revision }),
    });
  }),
};

export const editorReplaceRange: CommandDescriptor<EditorReplaceRangeParams> = {
  mutates: 'project',
  agentRisk: 'never',
  undo: 'compensable',
  guardsRevision: true,
  validate: refusing((params, snapshot) => {
    const p = need(requireDeclaredParams('editor.replaceRange', params));
    const doc = need(requireDocumentNode(snapshot, p, 'docId'));
    const length = need(requireLoadedBody(snapshot, doc));
    const range = p['range'];
    if (!isRecord(range)) {
      return invalid(
        `params.range must be an object with from and to, got ${range === undefined ? 'nothing' : typeof range}`,
        'pass range as { from, to } in body coordinates (0-indexed, from ≤ to)',
        'range',
      );
    }
    const from = need(requireInteger(range, 'from', { min: 0, max: length, maxHint: rangeHint(length) }));
    const to = need(requireInteger(range, 'to', { min: 0, max: length, maxHint: rangeHint(length) }));
    if (from > to) {
      return invalid(
        `params.range.from (${from}) is past params.range.to (${to})`,
        'ranges run forward: from ≤ to',
        'range',
      );
    }
    const text = need(requireString(p, 'text'));
    const revision = need(expectedRevision(p));
    return ok({
      docId: doc.id,
      range: { from, to },
      text,
      ...(revision === undefined ? {} : { expectedRevision: revision }),
    });
  }),
};
