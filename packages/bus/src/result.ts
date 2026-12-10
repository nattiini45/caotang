/**
 * Error shape — [command-bus.md §7](docs/architecture/command-bus.md). Errors are data, so plan cards render them and evals assert on
 * them without string matching. The codes refine §7's categories (`not-found` and `cycle` are distinctions §9's rows need) and add
 * `postcondition`, which §3's check reports rather than `internal` (docs/decisions.md).
 */

import type { MessageRef } from '@caotang/i18n';

export interface CommandError {
  code: CommandErrorCode;
  message: string;
  /** I7: the same refusal as a stable id, values and English template; `message` stays the English the model reads. */
  messageRef?: MessageRef;
  /** I7: the corrective path beside {@link correctiveHint}, rendered the same way. */
  correctiveHintRef?: MessageRef;
  /** params path or node id the failure is attached to, when attributable */
  target?: string;
  /** present on permission-gate rejections (§4) */
  risk?: 'read' | 'write-auto' | 'write-confirm' | 'never';
  /** §7: the corrective surface, model/user-facing; mandatory in substance, since §7 forbids a bare code. */
  correctiveHint?: string;
  /** §7: per-op failures for batch commands. */
  details?: CommandErrorDetails;
}

/** One failing op inside a batch command, or a failed postcondition (§2, §7): per-item, named and actionable. */
export interface PerOpFailure {
  /** the op's index in the submitted batch, or the id it addressed */
  target: string;
  code: CommandErrorCode;
  message: string;
  /** I7: the per-op refusal and its next step as message references, beside the English. */
  messageRef?: MessageRef;
  correctiveHint?: string;
  correctiveHintRef?: MessageRef;
  /** The op's own details (an ambiguous name's candidates, say), kept as data. */
  details?: CommandErrorDetails;
}

export interface CommandErrorDetails {
  /** §2: every failing op of a batch, not just the first. */
  failures?: PerOpFailure[];
  /** The command and the §5 undo group that reverses it, on every post-apply failure that had a capture to register (§3, §7). */
  commandId?: string;
  undoGroupId?: string;
  /** §6's revision conflict: the revision planned against and the one the document holds, as data beside the message. */
  expectedRevision?: number;
  actualRevision?: number;
  /** A `changesNothing` refusal (params.ts); undo.ts reads it to treat an inverse that could not dispatch as a no-op. */
  changesNothing?: boolean;
  /** An external call that was sent and then timed out or was cancelled: the server may have acted, so it never reports "changed nothing". */
  mayHaveActed?: true;
  /** A status or label id the project does not hold (`unknownTerm`, params.ts): which vocabulary it was named in. */
  unknownVocabulary?: 'status' | 'label';
  /** anything else the refusing command wants the model to see */
  [key: string]: unknown;
}

export type CommandErrorCode =
  | 'invalid-params'
  | 'not-found'
  | 'cycle'
  | 'revision-conflict'
  | 'permission-denied'
  | 'hard-denied'
  | 'limit-exceeded'
  | 'io-error'
  | 'internal'
  /** §7's fifth category; §3's step 4 reports it. */
  | 'postcondition';

export type Result<T, E> = { ok: true; value: T } | { ok: false; error: E };

export function ok<T>(value: T): Result<T, never> {
  return { ok: true, value };
}

export function err<E>(error: E): Result<never, E> {
  return { ok: false, error };
}
