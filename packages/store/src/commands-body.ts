/**
 * The body writes — `doc.write`, `editor.insert` and `editor.replaceRange` ([command-bus.md §5](../../../docs/architecture/command-bus.md)).
 *
 * All three are `compensable`: the artifact is the whole prior body, so the undo restores the text exactly, with the
 * derived count and stamps it moved and the paragraph links it mapped (pictures.md §2.3). The splices are computed from
 * the body the dispatch observed; validate already bounded the offsets against it, so they are not re-checked here.
 */

import type {
  ApplyContext,
  CommandName,
  DocWriteParams,
  EditorInsertParams,
  EditorReplaceRangeParams,
} from '@caotang/bus';

import {
  agentWriteSummary,
  countOf,
  nodeTitle,
  stampContent,
  type ApplyMap,
  type CommandClock,
  type ProjectApply,
} from './apply-support.js';
import { mapLinksThroughWrite, paragraphLinksOfDoc, type AnchorPort } from './body-write.js';
import { assetIdsInText, type UndoRetentionLedger } from './picture-retention.js';
import { replaceList, undoList, type ListUndo } from './picture-registry.js';
import { getRevision, nodeById, setBody, type ProjectState } from './state.js';

/**
 * The §5.1 checkpoint snapshot a body write is about to invalidate.
 *
 * Returned rather than written, because §3's bus is synchronous (A2) and an
 * IndexedDB transaction is not — see the note on `captureBody` at the call site.
 * What the applies do with it is the shape; what §5.1's retention ladder does
 * with the rows it becomes is that change's.
 */
export interface BodySnapshot {
  readonly projectId: string;
  readonly docId: string;
  readonly body: string;
  readonly revision: number;
  readonly capturedAt: number;
  readonly command: string;
}

/**
 * Where a captured snapshot goes.
 *
 * A function rather than a direct `writeBodySnapshot` call because of A2: the
 * applies are synchronous, so they cannot await a transaction, and §5.1 rule 7
 * puts the snapshot in IndexedDB. A seam is the only shape that satisfies both,
 * and it is the same seam `Autosave`'s `DocumentWriter` is — the caller that owns
 * the runtime store supplies the binding.
 *
 * The return value is the write's promise, and the apply **ignores it on
 * purpose**: the in-memory restore artifact is what makes the group reversible
 * (§5), and it is already captured by the time this is called. A caller that
 * needs durability before continuing awaits it. `synchronousSnapshotSink` is the
 * binding for a caller with no runtime store, and it exists so the "no store"
 * case is a stated choice rather than an accident.
 */
export type SnapshotSink = (snapshot: BodySnapshot) => Promise<void> | void;

/** The no-store binding: the snapshot is captured and the group is still reversible. */
export const synchronousSnapshotSink: SnapshotSink = () => {};

/**
 * What a body write must be undoable back to. `computedAt` is not recomputed by the restore (`setBody` sets it to now),
 * so it is captured; `had` lets a document that had no count before the write come back with none.
 */
// §5's `compensable` family — capture a restore artifact, do not reconstruct.
/**
 * What a body write must be undoable *back to*, in full.
 *
 * `computedAt` is the field that makes this capture necessary — see the note
 * at `captureBody`. `had` is the part that is easy to leave out and cannot be
 * derived: a document the write gave its *first* count has nothing to restore
 * *to*, and an undo that assigned `captured.count` (0, because there was no
 * count) would leave the map carrying an entry for a state the project was
 * never in. So absence is captured as absence.
 */
interface BodyCapture {
  readonly before: string;
  readonly revision: number;
  /** The document's count before this write; meaningful only when `had`. */
  readonly count: number;
  /** Whether the document had an entry at all. */
  readonly had: boolean;
  /** §2's `computedAt` before this write — restored verbatim. */
  readonly computedAt: string;
  /** §2's `ruleVersion` before this write; absent stays absent. */
  readonly ruleVersion: number | undefined;
  /** The document's node `updatedAt` before this write, restored verbatim (absent stays absent). */
  readonly updatedAt: string | undefined;
}

/** A2: the pipeline refuses a thenable from an apply, so the sink's is detected here. */
function isPromise(value: Promise<void> | void): value is Promise<void> {
  return typeof value === 'object' && value !== null && typeof (value as { then?: unknown }).then === 'function';
}

export interface BodyApplyOptions {
  readonly clock: CommandClock;
  readonly sink: SnapshotSink;
  readonly anchors: AnchorPort;
  readonly undoRetention: UndoRetentionLedger | undefined;
}

export function bodyApplies({ clock, sink, anchors, undoRetention }: BodyApplyOptions): ApplyMap {
  /**
   * The body snapshot every text write captures, before the write: capture-after would restore the new body, an undo
   * that changes nothing. The revision is recorded, never restored: `setBody` bumps the counter on the restore too, so it
   * only rises (project-format §4). The sink cannot fail the dispatch, because the write has already landed by the time
   * its promise could reject; losing the durable row is a retention loss, not an unrecoverable write.
   */
  /**
   * The body snapshot every `compensable` text write captures.
   *
   * **Captured before the write, never after.** §5 is explicit that the artifact
   * is the body *"before any text mutation"*, and the two orders differ in exactly
   * the case that matters: capture-after restores the *new* body, which is a
   * restore that changes nothing and is indistinguishable from a working undo.
   * That is the failure a `compensable` command cannot have — the registration
   * refusal exists so a command does not report a guarantee it cannot honour, and
   * a snapshot taken one line too late honours the letter of it and none of the
   * substance.
   *
   * **The revision is recorded, never restored.** The snapshot carries the revision
   * the body had, and it is part of the snapshot's key, so the same body cannot be
   * captured twice at the same revision: §5.1 rule 4 as a constraint rather than a
   * check. The undo does not move the counter back to it. `setBody` bumps the
   * counter on the restore as well, so the counter only rises (project-format §4),
   * and §6's comparison cannot match a number a document had before newer text.
   *
   * **The sink call cannot fail this dispatch.** It is fire-and-forget by
   * necessity (A2), and propagating a sink failure would abandon a write that has
   * already landed. A throw or a rejection is caught: the in-memory artifact is
   * what §5 requires, and losing the durable row is a retention loss the ladder
   * can rebuild, not an unrecoverable write.
   */
  function captureBody(state: ProjectState, docId: string, command: CommandName): BodyCapture {
    const record = state.documents.get(docId);
    // `getBody` answers '' for a missing document, and a '' snapshot would restore an empty body over a real one.
    if (!record) throw new Error(`no document record for "${docId}"`);
    const { body: before, revision } = record;
    try {
      const result = sink({ projectId: state.manifest.project.id, docId, body: before, revision, capturedAt: clock.now(), command });
      if (isPromise(result)) void result.catch(() => {});
    } catch {
      // A sink failure must not undo a write that already happened.
    }
    // The `derived` entry the write is about to move. Captured because
    // `computedAt` — unlike the count — is NOT recomputed by the restore: it is
    // a field with no derivation, and `setBody` sets it to *now*. So a restore
    // that re-asserted only the body would leave the manifest claiming a
    // recompute that happened at the undo's instant, which is the `updatedAt`
    // defect in a new place. Measured: removing this restore is caught by
    // `exit-gate.test.ts`'s "snapshotOf(state) === before", whose sole differing
    // field was `computedAt`.
    // **The count itself is not what this capture is for.** Measured, by
    // mutation: deleting the `wordCounts` restore below fails **zero** tests,
    // because the restore's own `setBody(state, docId, captured.before)` already
    // recomputes the count from the restored body. It is kept, with `had`,
    // because it is the one branch that has no other explanation: a document
    // that had *no* entry before the write would otherwise come back from the
    // undo carrying one, and `had` is what lets absence be restored as absence.
    const derived = state.manifest.derived;
    return {
      before,
      revision,
      count: derived.wordCounts[docId] ?? 0,
      had: Object.hasOwn(derived.wordCounts, docId),
      computedAt: derived.computedAt,
      ruleVersion: derived.ruleVersion,
      updatedAt: nodeById(state, docId)?.updatedAt,
    };
  }

  function compensateBody(state: ProjectState, docId: string, captured: BodyCapture, context: ApplyContext, linkUndo?: ListUndo): void {
    // The captured body can spell an inline picture (§6.6.1 root 4): an open undo group retains what it names.
    undoRetention?.note(context.commandId, assetIdsInText(captured.before), 'a body capture');
    context.undo.compensate(`restore the body of "${nodeTitle(state, docId)}"`, () => {
      // The restore is a write like any other, so `setBody` bumps the revision
      // and it stays bumped. The captured revision is NOT re-asserted: an undo
      // that moved the counter back would let a plan made against the text the
      // undo removed match a number the document reaches again over newer text
      // (project-format §4: every mutation bumps the counter, and §6 compares it).
      setBody(state, docId, captured.before);
      const derived = state.manifest.derived;
      if (captured.had) derived.wordCounts[docId] = captured.count;
      else delete derived.wordCounts[docId];
      derived.computedAt = captured.computedAt;
      if (captured.ruleVersion === undefined) delete derived.ruleVersion;
      else derived.ruleVersion = captured.ruleVersion;
      // The node's stamp is the body write's own change to the node, so the undo puts back the one it replaced.
      const node = nodeById(state, docId);
      if (node !== undefined) node.updatedAt = captured.updatedAt;
      // §2.3: the prior paragraph links were captured independently of the snapshot sink, so the same
      // undo restores them directly — the mapped anchors of the write go back to the captured ones.
      if (linkUndo !== undefined) undoList(state, linkUndo);
    });
  }

  /**
   * The old/new body-write boundary of pictures.md §2.3, which every body write goes through: the snapshot, the write,
   * the node's stamp, and the document's paragraph links mapped across the write through the `AnchorPort` and captured
   * for the same undo. Only a document that has paragraph links pays for the diff.
   */
  function writeBody(
    state: ProjectState,
    docId: string,
    command: CommandName,
    context: ApplyContext,
    makeNext: (oldBody: string) => string,
  ): BodyCapture {
    const captured = captureBody(state, docId, command);
    const priorLinks = paragraphLinksOfDoc(state, docId);
    const oldBody = captured.before;
    const next = makeNext(oldBody);
    setBody(state, docId, next, { now: new Date(clock.now()) });
    const node = nodeById(state, docId);
    if (node !== undefined) stampContent(node, clock);
    let linkUndo: ListUndo | undefined;
    if (priorLinks.length > 0 && next !== oldBody) {
      const mapped = mapLinksThroughWrite(state, anchors, docId, oldBody, next, getRevision(state, docId));
      if (mapped.changed.length > 0) linkUndo = replaceList(state, 'assetLinks', mapped.next, mapped.changed);
    }
    compensateBody(state, docId, captured, context, linkUndo);
    return captured;
  }

  /** Writes a body through the boundary and reports it, with the title read before the write. */
  function bodyWrite(
    state: ProjectState,
    docId: string,
    command: CommandName,
    context: ApplyContext,
    makeNext: (oldBody: string) => string,
    words: (title: string) => { readonly agent: string; readonly own: string },
  ): BodyCapture {
    const title = nodeTitle(state, docId);
    const captured = writeBody(state, docId, command, context, makeNext);
    const { agent, own } = words(title);
    // §8: notes are a node field, so the node is what changed. The digest is the
    // command's own, because a replacement and an append write the same field and
    // only the sentence tells them apart in the log.
    context.report({ affected: [{ nodeId: docId, title }], summary: agentWriteSummary(context, agent, own) });
    return captured;
  }

  const docWrite: ProjectApply<DocWriteParams> = (state, params, context) => {
    const captured = bodyWrite(state, params.docId, 'doc.write', context, () => params.body, (title) => ({
      agent: `the agent’s draft of “${title}”`,
      own: `wrote the body of "${title}" (revision ${getRevision(state, params.docId)})`,
    }));
    return {
      docId: params.docId,
      body: params.body,
      revision: getRevision(state, params.docId),
      previousRevision: captured.revision,
    };
  };

  /**
   * `editor.insert` / `editor.replaceRange` — the two §4 "internal composition"
   * primitives.
   *
   * Both splice the body rather than replacing it, and both compute the splice
   * from the body **the dispatch observed**, not from offsets validated against a
   * body it no longer has. Validate already bounded `offset` and `range` against
   * the loaded body (§2's invariant: a command that passed validation cannot
   * fail mid-apply), so these are not re-checked — a re-check would be a second
   * implementation of the same rule, and the corpus's standing argument is that
   * two implementations of one rule is how a format drifts.
   *
   * `editor.insert` is `agentRisk: 'never'` and inheritable; that is §4's gate,
   * evaluated before the apply and untouched by any of this.
   */
  const editorInsert: ProjectApply<EditorInsertParams> = (state, params, context) => {
    bodyWrite(
      state,
      params.docId,
      'editor.insert',
      context,
      (body) => body.slice(0, params.offset) + params.text + body.slice(params.offset),
      (title) => ({
        agent: `the agent’s edit to “${title}”`,
        own: `inserted ${countOf(params.text.length, 'character')} into "${title}" at offset ${params.offset}`,
      }),
    );
    return {
      docId: params.docId,
      offset: params.offset,
      inserted: params.text,
      revision: getRevision(state, params.docId),
    };
  };

  const editorReplaceRange: ProjectApply<EditorReplaceRangeParams> = (state, params, context) => {
    bodyWrite(
      state,
      params.docId,
      'editor.replaceRange',
      context,
      (body) => body.slice(0, params.range.from) + params.text + body.slice(params.range.to),
      (title) => ({
        agent: `the agent’s edit to “${title}”`,
        own: `replaced characters ${params.range.from}-${params.range.to} of "${title}" with ${countOf(params.text.length, 'character')}`,
      }),
    );
    return {
      docId: params.docId,
      range: params.range,
      text: params.text,
      revision: getRevision(state, params.docId),
    };
  };

  return { 'doc.write': docWrite, 'editor.insert': editorInsert, 'editor.replaceRange': editorReplaceRange };
}
