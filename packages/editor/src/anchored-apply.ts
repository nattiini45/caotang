/**
 * [edit-anchors.md] §4 — the application path, the one place the ladder may change a document.
 *
 * 1. **Resolve**, after awaiting the lazy library, so step 3 is always available here.
 * 2. **Refuse or dispatch.** An `unresolvable` resolution becomes §3 step 5's ask-back and
 *    dispatches nothing: there is no branch that tries the closest candidate anyway.
 * 3. **Carry the turn.** One `turnId` per agent turn is what makes the turn one undo group
 *    (`undo.ts`'s `targetFor` keys the group on `(issuedBy: 'agent', turnId)`).
 * 4. **Delegate** the mutation, the write-ahead snapshot and the lane: `editor.replaceRange` is
 *    compensable and revision-guarded, so the store captures the prior body before it writes
 *    (command-bus.md §5); `expectedRevision` makes a stale resolution a refusal (§6, §9); and
 *    `issuedBy: 'agent'` is the half of Lane 2 the bus can see (`lanes.ts` owns the other).
 *
 * The bus types are declared, not imported: `src/` depends on neither `@caotang/bus` nor
 * `@caotang/store`. The test pins {@link AnchoredEditCommand} to the bus's own
 * `Command<EditorReplaceRangeParams>` and drives the path through a real `execute()` (both are
 * devDependencies for that reason only).
 */
import {
  preloadAnchorLibraries,
  resolveAnchor,
  type AnchorCandidate,
  type AnchorMethod,
  type AnchorRange,
} from './edit-anchors.js';
import type { TextAnchor } from './seam.js';

/**
 * The command this path issues: §9's `editor.replaceRange` params and [command-bus.md §2]'s
 * identity fields. `expectedRevision` is always present: the text may have moved since the plan.
 */
export interface AnchoredEditCommand {
  readonly id: string;
  readonly name: 'editor.replaceRange';
  readonly params: {
    readonly docId: string;
    readonly range: AnchorRange;
    readonly text: string;
    readonly expectedRevision: number;
  };
  readonly issuedBy: 'agent';
  readonly turnId: string;
  readonly callId?: string;
  readonly createdAt: number;
}

/** The bus's `Result`, narrowed: applied, or refused with the refusal intact (returned, never retried here). */
export type AnchoredEditResult =
  | { readonly ok: true; readonly value?: unknown }
  | {
      readonly ok: false;
      readonly error: {
        readonly code: string;
        readonly message: string;
        readonly correctiveHint?: string;
        readonly details?: unknown;
      };
    };

/** `execute()`'s signature, narrowed. The harness passes the bus's own `execute`. */
export type AnchoredEditDispatch = (command: AnchoredEditCommand) => AnchoredEditResult;

export interface AnchoredEditRequest {
  /** edit-anchors §2's `TextAnchor`, captured at plan time. */
  readonly anchor: TextAnchor;
  readonly docId: string;
  /** The body as it stands **now** — the projection §3 resolves against. */
  readonly body: string;
  /** §9's `doc.revision` at apply time; the drift baseline and the revision guard. */
  readonly applyRevision: number;
  /** The agent's replacement text for the resolved range. */
  readonly text: string;
  /** agent-harness §5: one turn, one undo group. */
  readonly turnId: string;
  /** §6's idempotency key within the turn. */
  readonly callId?: string;
  /** Command ids belong to whoever mints them (`cmd_` + Crockford base32); the
   *  harness owns that namespace, exactly as it owns the revision a capture reads. */
  readonly id: string;
  readonly createdAt: number;
}

/**
 * `applied`; `ask-back` (§3 step 5: nothing was written); or `refused` (the bus refused, §7, with
 * the command, so the group id in `error.details` can be named). A recoverable drift and a refusal
 * are different events.
 */
export type AnchoredEditOutcome =
  | {
      readonly status: 'applied';
      readonly method: AnchorMethod;
      readonly range: AnchorRange;
      readonly revisionDrift: number;
      readonly command: AnchoredEditCommand;
    }
  | {
      readonly status: 'ask-back';
      readonly reason: string;
      readonly candidates: readonly AnchorCandidate[];
      readonly revisionDrift: number;
    }
  | {
      readonly status: 'refused';
      readonly command: AnchoredEditCommand;
      readonly error: Extract<AnchoredEditResult, { ok: false }>['error'];
    };

/** The apply path. The library loads before the resolution, so `resolveAnchor` stays synchronous. */
export const applyAnchoredEdit = async (
  request: AnchoredEditRequest,
  dispatch: AnchoredEditDispatch,
): Promise<AnchoredEditOutcome> => {
  await preloadAnchorLibraries();
  const resolution = resolveAnchor(request.anchor, request.body, request.applyRevision);
  if (resolution.status === 'unresolvable') {
    return {
      status: 'ask-back',
      reason: resolution.reason,
      candidates: resolution.candidates,
      revisionDrift: resolution.revisionDrift,
    };
  }

  const command: AnchoredEditCommand = {
    id: request.id,
    name: 'editor.replaceRange',
    params: {
      docId: request.docId,
      // The resolved range, never the anchor's own offsets.
      range: resolution.range,
      text: request.text,
      expectedRevision: request.applyRevision,
    },
    issuedBy: 'agent',
    turnId: request.turnId,
    ...(request.callId === undefined ? {} : { callId: request.callId }),
    createdAt: request.createdAt,
  };

  const result = dispatch(command);
  if (!result.ok) {
    return { status: 'refused', command, error: result.error };
  }
  return {
    status: 'applied',
    method: resolution.method,
    range: resolution.range,
    revisionDrift: resolution.revisionDrift,
    command,
  };
};

/** §3 step 5's ask-back options (agent-harness §3 tool 8's error column), declared once. */
export const ASK_BACK_OPTIONS = [
  're-select the range in the editor',
  're-read the document with `doc.read` and re-plan the step',
  'drop the step',
] as const;