/**
 * Recovery from the MCP server — project-format §5, extensibility §9, docs/decisions.md ("An MCP host's elicitation dialog…").
 *
 * A folder whose `caotang.json` will not load used to end the server at start. Now `openProjectOrOffer` keeps the folder's lock and walks
 * the store's ladder (`recoverProject`, read-only), and the server starts in a degraded state that offers exactly two tools:
 *
 *   - `project.recover` (read) shows the offer: the source file, what is lost, and whether it needs its own yes.
 *   - `project.recoverApply` (write-confirm, only with `--allow-writes`) applies it, through the same confirmation round trip every other
 *     write uses. The host's dialog is the writer's yes, and it is worded from the offer: it names the exact source file and the whole
 *     loss list, and no title or document content. A rebuild is a second, separate confirmation (`rebuild: true`), because the
 *     arguments are part of what a yes is bound to, and a snapshot restore's yes never covers it.
 *
 * Every other tool is refused as a tool result. A manifest this build refuses outright (another app's, or a newer format:
 * `ProjectRefusedError`) is not offered a ladder, as in the app. No command-line flag is a yes.
 *
 * The folder is checked against what the offer read before anything is written: the text of `caotang.json`, and a digest of every document
 * and codex file. A change by another program, at the offer or at the accept, writes nothing and names the files. The server then holds
 * no project: it releases the lock and every tool answers that it must be restarted (the tool list is fixed, `tools.listChanged` is false).
 *
 * The parts live in `recovery/`: `session.ts` (the degraded session, the open that offers it, and the folder check), `words.ts` (the
 * refusals, the question and the instructions) and `tools.ts` (`project.recover`, `project.recoverApply` and their registration table).
 * This file is the barrel the rest of the package imports from.
 */

export {
  isDegraded,
  openProjectOrOffer,
  sourceFileOf,
  sourceWords,
  type DegradedCause,
  type DegradedSession,
  type RecoveryApplied,
  type RecoveryFound,
  type RecoveryPhase,
} from './recovery/session.js';
export {
  RECOVER_APPLY_TOOL,
  RECOVER_TOOL,
  degradedInstructions,
  guardDegraded,
  offerClause,
  recoveryQuestion,
  unavailableError,
  wayForward,
} from './recovery/words.js';
export { registerRecoveryTools, type RecoveryRuntime } from './recovery/tools.js';
