/**
 * The notes and body writes — `notes.set`, `notes.append`, `doc.write` and the editor
 * primitives (`editor.insert`, `editor.replaceRange`) — [command-bus.md §9](docs/architecture/command-bus.md),
 * project-format §2.
 *
 * Each descriptor here validates shape and state against the snapshot and nothing else: the
 * body-writing commands all take a document's full body (or an offset into it), so their
 * validate reads the loaded body length (`requireLoadedBody`) and `expectedRevision` is parsed
 * here while the comparison is the pipeline's (§6). The applies are the store's.
 */

import { err, ok, type CommandError, type Result } from './result.js';
import type {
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
  defineCommand,
  requireString,
} from './params.js';

export const NOTES_MAX = 50_000;
const NOTES_APPEND_MAX = 2000;

function rangeHint(length: number): string {
  return `offsets run 0-${length} in body coordinates - re-read the document for its current length`;
}

/* ------------------------------------------------------------------ *
 * §9 — notes
 * ------------------------------------------------------------------ */

export const notesSet = defineCommand<NotesSetParams>('notes.set', {
  mutates: 'project',
  agentRisk: 'write-confirm',
  undo: 'compensable',
  footprint: 'content',
  params: ['nodeId', 'notes'],
  validate: (p, snapshot) => {
    const node = need(requireNode(snapshot, p, 'nodeId'));
    const notes = need(requireString(p, 'notes', NOTES_MAX));
    return ok({ nodeId: node.id, notes });
  },
});

export const notesAppend = defineCommand<NotesAppendParams>('notes.append', {
  mutates: 'project',
  agentRisk: 'write-auto',
  undo: 'compensable',
  footprint: 'content',
  params: ['nodeId', 'text', 'divider'],
  validate: (p, snapshot) => {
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
  },
});

/* ------------------------------------------------------------------ *
 * §9 — body writes
 * ------------------------------------------------------------------ */

/**
 * A node that holds a body: a document, or a dialogue container whose body is its Ink (dialogue-narrative.md §2.1).
 * `doc.write` and the autosave path write both, so both pass here.
 */
function requireDocumentNode(
  snapshot: ValidationSnapshot,
  p: Record<string, unknown>,
  key: string,
): Result<ValidationNode, CommandError> {
  const node = need(requireNode(snapshot, p, key));
  if (node.type !== 'document' && node.type !== 'dialogue') {
    return invalid(
      `"${node.id}" is a ${node.type}, not a document — only document and dialogue nodes have a body`,
      'use binder.create with type "document" or "dialogue" first',
      key,
    );
  }
  return ok(node);
}

/**
 * The project-relative paths of a body node's file, for its kind: **the names the
 * loader tries, in the order it tries them.**
 *
 * **The store's rule, restated**: `.ink` for a dialogue container, `.fountain`
 * for a screenplay document, `.md` for a prose document, all under `docs/`
 * (`@caotang/store`'s `bodyExtensionOf` and `bodyNamesOf`). The bus cannot import
 * the store — the dependency runs store → bus — so the rule is copied here, and
 * `packages/store/test/bus-body-file.test.ts` pins the two together: a hint that
 * names a file the loader never reads sends an agent to repair a file that does
 * not exist.
 *
 * **Both names, because the loader reads both.** A kind's own file is what a save
 * writes, but a project written before the kind had one of its own still carries
 * the `.md` — and the loader reads that one when the kind's file is not there
 * (`bodyNamesOf`, project-format.md §3). A hint that named only the kind's file
 * would send an agent to repair a file that does not hold the body, which is the
 * failure the pin above exists to prevent. A prose document has one name: its own.
 */
function bodyFilePaths(node: ValidationNode): string[] {
  const extension = node.type === 'dialogue' ? 'ink' : node.kind === 'screenplay' ? 'fountain' : 'md';
  const own = `docs/${node.id}.${extension}`;
  const legacy = `docs/${node.id}.md`;
  return own === legacy ? [own] : [own, legacy];
}

/**
 * The loaded body length an offset must fall inside, or a refusal.
 *
 * `because` names what the caller needed the body for: the editor commands need
 * it to bound their offsets, and `doc.write` needs it to know that the document
 * it is about to replace is one the loader could read at all — so the refusal
 * says the write, not offsets it never had.
 *
 * **The hint names the file, because the file is the surface that fixes this.**
 * The id already resolved in `requireDocumentNode` by the time this runs, so
 * §7's own rule — a `correctiveHint` names the surface that fixes the refusal —
 * cannot be satisfied by "list valid ids": a body is missing when the document's
 * file is not text the loader could read, or when the runtime rehydrator had no
 * row for it, and no id the caller passes changes that.
 *
 * **The files are the ones the loader reads, for the node's kind.** A prose
 * document's body is `docs/<id>.md`, a screenplay's is `docs/<id>.fountain` and a
 * dialogue container's is `docs/<id>.ink` — so a hint that named `<id>.md` for
 * all three would send an agent to a file that does not hold the body — and the
 * `.md` a save wrote before the kind had a file of its own is a second name the
 * loader reads, so it is named too.
 *
 * **The message does not name a *cause*.** A body can be missing because the file
 * is not UTF-8 text, and because the runtime rehydrator had no body row for an id
 * that resolved, and the bus cannot tell the two apart — so the hint says what it
 * can act on (the file, and that it has to hold UTF-8 text) without claiming which
 * of the two it is.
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

/**
 * Parse §6's `expectedRevision` — **and nothing else**.
 *
 * The revision **comparison** lives in `pipeline.ts`, not here, and the pin in
 * `test/validate.test.ts` says `validate` does **not** compare — so this
 * helper's contract is: it parses, the pipeline compares.
 *
 * Keeping the parse here and the compare there is what makes the rule single.
 * A check inside `validate` would be a second implementation of "which commands
 * guard a revision", and `validate` is pure: it cannot express "refuse because
 * the world moved" as anything other than a second read of a snapshot it was
 * given before the caller could act on it.
 */
function expectedRevision(p: Record<string, unknown>): Result<number | undefined, CommandError> {
  if (p['expectedRevision'] === undefined) return ok(undefined);
  return requireInteger(p, 'expectedRevision', { min: 0 });
}

export const docWrite = defineCommand<DocWriteParams>('doc.write', {
  mutates: 'project',
  agentRisk: 'write-confirm',
  undo: 'compensable',
  // §6: the one document-writing row of §9 that an agent may emit directly.
  guardsRevision: true,
  footprint: 'content',
  params: ['docId', 'body', 'expectedRevision'],
  validate: (p, snapshot) => {
    const doc = need(requireDocumentNode(snapshot, p, 'docId'));
    // The params are checked before the loaded-body state check: a write that is
    // both malformed and to an unloaded document reports the defect its caller
    // must fix in params, rather than a state refusal that hides it. The
    // document's *existence* is checked before both — an id no node holds is a
    // state refusal whatever the body says — so a write whose **body or
    // revision** is malformed and whose id is unknown reports the unknown id
    // first. A key that is not a declared param is a different refusal, and it
    // comes first of all: the closed param list is checked before the id
    // resolves, so a write carrying an undeclared key reports that key.
    const body = need(requireString(p, 'body'));
    const revision = need(expectedRevision(p));
    // The same check the two editor commands make: a document whose file is not
    // UTF-8 opens with no body record while its node stays in the tree, and a
    // write to it would reach the apply and fail there as a defect rather than
    // as the refusal the loader already promised.
    need(requireLoadedBody(snapshot, doc, 'so it cannot be written to'));
    return ok({
      docId: doc.id,
      body,
      ...(revision === undefined ? {} : { expectedRevision: revision }),
    });
  },
});

export const editorInsert = defineCommand<EditorInsertParams>('editor.insert', {
  mutates: 'project',
  agentRisk: 'never',
  undo: 'compensable',
  guardsRevision: true,
  footprint: 'content',
  params: ['docId', 'offset', 'text', 'expectedRevision'],
  validate: (p, snapshot) => {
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
  },
});

export const editorReplaceRange = defineCommand<EditorReplaceRangeParams>('editor.replaceRange', {
  mutates: 'project',
  agentRisk: 'never',
  undo: 'compensable',
  guardsRevision: true,
  footprint: 'content',
  params: ['docId', 'range', 'text', 'expectedRevision'],
  validate: (p, snapshot) => {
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
  },
});
