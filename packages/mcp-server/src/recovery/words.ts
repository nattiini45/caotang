/**
 * The words of a recovery: the two tool names, the refusals of every tool on a degraded server, the guard's refusal, the instructions
 * the host reads at initialize, and the question the host shows for an accepted recovery. Every one of them is worded from the offer
 * alone: it names the exact source file, the copy the unreadable manifest is kept as and the whole loss list, and never a title or
 * document text.
 *
 * Part of `recovery.ts`: the session is in `recovery/session.ts` and the tools in `recovery/tools.ts`.
 */

import type { CommandError } from '@caotang/bus';
import type { RecoveryOffer } from '@caotang/store';

import { CORRUPT_COPY, UNRECOVERABLE, sourceWords, type DegradedSession } from './session.js';

// ---------------------------------------------------------------------------------------------------------------------------------
// Words: the refusals, the question, and the instructions. All of them are worded from the offer and carry no title or document text.
// ---------------------------------------------------------------------------------------------------------------------------------

export const RECOVER_TOOL = 'project.recover';
export const RECOVER_APPLY_TOOL = 'project.recoverApply';

/** What the offer is, in one clause for a startup line or an instruction. */
export function offerClause(session: DegradedSession): string {
  if (!('offer' in session.found)) return UNRECOVERABLE;
  const { offer } = session.found;
  return offer.requiresConsent
    ? `caotang.json cannot be read, and no snapshot of it can: a rebuild from the document and codex files is possible, and it loses the folder structure and the vocabulary`
    : `caotang.json cannot be read; ${sourceWords(offer.source)} can be restored`;
}

/** How a writer goes on from here, for the operator's lines and for the instructions. */
export function wayForward(session: DegradedSession): string {
  if (!('offer' in session.found)) return 'open the folder in Caotang to look at it, or put a readable caotang.json back and start caotang-mcp again';
  if (!session.allowWrites) {
    return `call ${RECOVER_TOOL} to see the offer; to apply it, open the folder in Caotang or restart caotang-mcp with --allow-writes`;
  }
  return `call ${RECOVER_TOOL} to see the offer, then ${RECOVER_APPLY_TOOL}, which asks you to confirm in the host before it writes anything`;
}

/** The refusal of a tool this degraded server does not run, in each phase. */
export function unavailableError(session: DegradedSession, name: string): CommandError | undefined {
  const phase = session.phase;
  if (phase === 'recovered') {
    return {
      code: 'permission-denied',
      message: `recovered; restart or reconnect the server to open the project. "${name}" was not run.`,
      correctiveHint: 'restart caotang-mcp (or reconnect the host, which starts it again), then read the project',
      target: name,
    };
  }
  if (phase === 'failed') {
    return {
      code: 'io-error',
      message: `the recovery did not finish, so the folder may be partly changed. "${name}" was not run.`,
      correctiveHint: 'restart caotang-mcp, which offers the recovery again, or open the folder in Caotang',
      target: name,
    };
  }
  if (name === RECOVER_TOOL) return undefined;
  if (name === RECOVER_APPLY_TOOL) {
    if (!('offer' in session.found)) {
      return {
        code: 'not-found',
        message: `there is nothing to recover from: ${UNRECOVERABLE}. "${name}" was not run.`,
        correctiveHint: 'tell the user what the message says; they can open the folder in Caotang to look at it',
        target: name,
      };
    }
    if (!session.allowWrites) {
      return {
        code: 'permission-denied',
        message: `"${name}" writes, and this server is read-only, so it is not exposed and nothing was written. Restart caotang-mcp with --allow-writes to apply the recovery from this host, or open the folder in Caotang.`,
        correctiveHint: 'do not retry it from here: tell the user the recovery needs --allow-writes or the desktop app',
        target: name,
        risk: 'write-confirm',
      };
    }
    return undefined;
  }
  return {
    code: 'permission-denied',
    message: `this project could not be opened; recover it first. "${name}" was not run: ${offerClause(session)}.`,
    correctiveHint: wayForward(session),
    target: name,
  };
}

/**
 * The guard's refusal for a tool call on a degraded server. The two recovery tools reach their handlers once the recovery is written, so
 * that a replay of an accepted retry is answered from the ledger (confirm.ts); every other name is refused here.
 */
export function guardDegraded(session: DegradedSession, name: string): CommandError | undefined {
  if (session.phase === 'recovered' && (name === RECOVER_TOOL || name === RECOVER_APPLY_TOOL)) return undefined;
  return unavailableError(session, name);
}

/** The initialize instructions of a degraded server: the project is not open, and what to do about it. */
export function degradedInstructions(session: DegradedSession): string {
  return (
    `The Caotang project in this folder could not be opened, so none of the project tools are available: ${offerClause(session)}. ` +
    `The only tools are ${RECOVER_TOOL}${session.allowWrites && 'offer' in session.found ? ` and ${RECOVER_APPLY_TOOL}` : ''}. ` +
    `${wayForward(session)}. This server holds the folder's lock until it stops. A refused call says why, and the corrective step is in the refusal.`
  );
}

/**
 * The question the host shows for a recovery, from the offer alone. It names the exact source file, the copy the unreadable manifest is
 * kept as, the whole loss list, and the lock; it never names a title or carries document text.
 */
export function recoveryQuestion(offer: RecoveryOffer): string {
  const rebuild = offer.source.kind === 'rebuild';
  const head = rebuild
    ? 'rebuild this project from the front matter of its document and codex files, because caotang.json and every snapshot of it cannot be read'
    : `restore this project from ${sourceWords(offer.source)}, because caotang.json cannot be read`;
  const documents = `${offer.recoveredDocuments.length} ${offer.recoveredDocuments.length === 1 ? 'document file' : 'document files'}`;
  const codex = `${offer.recoveredCodex.length} ${offer.recoveredCodex.length === 1 ? 'codex file' : 'codex files'}`;
  const files = rebuild
    ? `${documents} and ${codex} become the documents and codex entries of the rebuilt project`
    : `${documents} and ${codex} that the snapshot does not name are imported as recovered items`;
  const parts = [
    head,
    `The unreadable caotang.json is kept as ${CORRUPT_COPY}, and the recovered project is written as the new caotang.json`,
    ...(rebuild || offer.recoveredDocuments.length + offer.recoveredCodex.length > 0 ? [files] : []),
    ...(offer.loss.length === 0 ? [] : [`What a rebuild loses: ${offer.loss.join(' ')}`]),
    'This server holds the folder lock, so Caotang cannot open the project at the same time, and the server must be restarted afterwards',
  ];
  return parts.join('. ');
}
