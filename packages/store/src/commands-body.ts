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
 * The §5.1 checkpoint snapshot a body write is about to invalidate. Returned to a sink rather than written, because the
 * bus is synchronous (A2) and an IndexedDB transaction is not.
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
 * Where a captured snapshot goes (§5.1 rule 7: the runtime store, never the artifact). The apply ignores the returned
 * promise on purpose: the in-memory artifact is what makes the group reversible, and a caller that needs durability
 * awaits it itself.
 */
export type SnapshotSink = (snapshot: BodySnapshot) => Promise<void> | void;

/** The no-store binding: the snapshot is captured and the group is still reversible. */
export const synchronousSnapshotSink: SnapshotSink = () => {};

/**
 * What a body write must be undoable back to. `computedAt` is not recomputed by the restore (`setBody` sets it to now),
 * so it is captured; `had` lets a document that had no count before the write come back with none.
 */
interface BodyCapture {
  readonly before: string;
  readonly revision: number;
  /** The document's count before this write; meaningful only when `had`. */
  readonly count: number;
  readonly had: boolean;
  readonly computedAt: string;
  /** Absent stays absent. */
  readonly ruleVersion: number | undefined;
  /** The document node's `updatedAt` before this write; absent stays absent. */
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
      // A write like any other: `setBody` bumps the revision and it stays bumped.
      setBody(state, docId, captured.before);
      const derived = state.manifest.derived;
      if (captured.had) derived.wordCounts[docId] = captured.count;
      else delete derived.wordCounts[docId];
      derived.computedAt = captured.computedAt;
      if (captured.ruleVersion === undefined) delete derived.ruleVersion;
      else derived.ruleVersion = captured.ruleVersion;
      const node = nodeById(state, docId);
      if (node !== undefined) node.updatedAt = captured.updatedAt;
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
