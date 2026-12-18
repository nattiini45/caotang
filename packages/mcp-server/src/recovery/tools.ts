/**
 * The degraded server's two tools, in one registration table: `project.recover` (read) shows the offer, and `project.recoverApply`
 * (write-confirm, only with `--allow-writes` and an offer to apply) applies it through the same confirmation round trip every other
 * write uses. Its arguments and the folder are checked before the host is asked (`rebuild: true` is a second, separate confirmation),
 * and the question is worded from the offer (recovery/words.ts).
 *
 * Part of `recovery.ts`: the session is in `recovery/session.ts` and the words in `recovery/words.ts`.
 */

import type { CommandError } from '@caotang/bus';
import type { RecoveryOffer } from '@caotang/store';
import type { CallToolResult, InputRequiredResult, McpServer, ServerContext } from '@modelcontextprotocol/server';

import {
  advertisedInput,
  confirmRound,
  errorCodeOf,
  refusal as refusalResult,
  waitSecondsOf,
  type RoundRuntime,
  type Structured,
} from '../tools.js';
import { CORRUPT_COPY, UNRECOVERABLE, sourceFileOf, sourceWords, type DegradedSession } from './session.js';
import { RECOVER_APPLY_TOOL, RECOVER_TOOL, offerClause, recoveryQuestion, unavailableError, wayForward } from './words.js';

// ---------------------------------------------------------------------------------------------------------------------------------
// The two tools.
// ---------------------------------------------------------------------------------------------------------------------------------

/** The runtime of a degraded server: the recovery it offers, and the confirmation machinery. */
export interface RecoveryRuntime extends RoundRuntime {
  readonly recovery: DegradedSession;
}

function resultOf(summary: string, data: Structured): CallToolResult {
  const body: Structured = { summary, data };
  return { content: [{ type: 'text', text: JSON.stringify(body) }], structuredContent: body };
}

/** The offer as `project.recover` shows it. It carries file names and counts, never the unreadable manifest's bytes or a document's text. */
function recoverResult(session: DegradedSession): CallToolResult {
  const { found } = session;
  if (!('offer' in found)) {
    return resultOf(`${UNRECOVERABLE}.`, { status: 'unrecoverable', attempts: [...found.attempts], canApply: false, nextStep: wayForward(session) });
  }
  const { offer } = found;
  const sourceFile = sourceFileOf(offer.source);
  return resultOf(
    `${offerClause(session)}. ${offer.requiresConsent ? 'A rebuild needs its own confirmation.' : 'Applying it asks the user to confirm.'}`,
    {
      status: 'offer',
      source: { ...offer.source, ...(sourceFile === undefined ? {} : { file: sourceFile }) },
      requiresConsent: offer.requiresConsent,
      loss: [...offer.loss],
      preservedAs: CORRUPT_COPY,
      recoveredDocuments: offer.recoveredDocuments.length,
      recoveredCodexEntries: offer.recoveredCodex.length,
      encodingIssues: offer.encodingIssues.map((issue) => ({ file: issue.path, kind: issue.kind })),
      canApply: session.allowWrites,
      nextStep: wayForward(session),
    },
  );
}

/** The arguments of `project.recoverApply`, checked: only `rebuild`, and only a boolean. */
function rebuildOf(params: Structured, name: string): { readonly rebuild: boolean } | CommandError {
  for (const key of Object.keys(params)) {
    if (key !== 'rebuild') {
      return {
        code: 'invalid-params',
        message: `"${name}" takes no "${key}": its only argument is rebuild.`,
        correctiveHint: 'call it with {} to restore a snapshot, or {"rebuild": true} to rebuild',
        target: key,
      };
    }
  }
  const value = params['rebuild'];
  if (value !== undefined && typeof value !== 'boolean') {
    return { code: 'invalid-params', message: `"rebuild" must be true or false.`, correctiveHint: 'send rebuild as a boolean', target: 'rebuild' };
  }
  return { rebuild: value === true };
}

/** The refusal of a call whose `rebuild` does not match what the offer is, or `undefined` when it does. */
function mismatchOf(offer: RecoveryOffer, rebuild: boolean, name: string): CommandError | undefined {
  if (offer.requiresConsent && !rebuild) {
    return {
      code: 'invalid-params',
      message:
        `"${name}" would rebuild this project from its document and codex files, because caotang.json and every snapshot of it cannot be read. ` +
        `A rebuild loses: ${offer.loss.join(' ')} It needs its own confirmation, and nothing was written.`,
      correctiveHint: `to ask for it, call ${name} with {"rebuild": true}; the user is asked to confirm the rebuild and the loss. Otherwise open the folder in Caotang`,
      target: 'rebuild',
    };
  }
  if (!offer.requiresConsent && rebuild) {
    return {
      code: 'invalid-params',
      message: `this recovery restores ${sourceWords(offer.source)}; it is not a rebuild, so rebuild: true does not apply. Nothing was written.`,
      correctiveHint: `call ${name} with {}`,
      target: 'rebuild',
    };
  }
  return undefined;
}

/** What `project.recoverApply` tells the caller after the write. */
function appliedResult(offer: RecoveryOffer, preservedAs: string | undefined): CallToolResult {
  return resultOf(
    `Recovered the project from ${sourceWords(offer.source)}. ` +
      `${preservedAs === undefined ? '' : `The unreadable caotang.json is kept as ${preservedAs}. `}` +
      'The server released the folder lock and holds no project: restart or reconnect the server to open it.',
    {
      status: 'recovered',
      source: offer.source,
      ...(preservedAs === undefined ? {} : { preservedAs }),
      restartRequired: true,
    },
  );
}

function driftRefusal(name: string, cause: string): CommandError {
  return {
    code: 'io-error',
    message: `"${name}" was not made: the folder changed since the recovery was offered, because another program ${cause}. Nothing was written.`,
    correctiveHint: 'restart caotang-mcp, which reads the folder and offers the recovery again',
    target: name,
  };
}

/** One `project.recoverApply` call, across its rounds: the checks, the question, and the write. */
function runRecoverApply(
  server: McpServer,
  params: Structured,
  ctx: ServerContext,
  runtime: RecoveryRuntime,
  waitSeconds: number | undefined,
): Promise<CallToolResult | InputRequiredResult> {
  const name = RECOVER_APPLY_TOOL;
  const { recovery } = runtime;
  const offer = 'offer' in recovery.found ? recovery.found.offer : undefined;
  return confirmRound(
    server,
    ctx,
    runtime,
    {
      name,
      params,
      async prepare() {
        // After the accept (applying, recovered, failed) the folder is the recovery's own, and the check below answers. Before it, the
        // folder is checked here, before the host is asked, so no dialog is shown for a recovery that would be refused.
        if (recovery.phase !== 'offered') return undefined;
        try {
          const cause = await recovery.folderDrift();
          return cause === undefined ? undefined : refusalResult(driftRefusal(name, cause));
        } catch (error) {
          return refusalResult({
            code: 'io-error',
            message: `"${name}" was not made: the project folder could not be read (${error instanceof Error ? error.name : 'Error'}). Nothing was written.`,
            correctiveHint: 'make sure the project folder can be read, then ask again',
            target: name,
          });
        }
      },
      check() {
        const unavailable = unavailableError(recovery, name);
        if (unavailable !== undefined) return unavailable;
        if (recovery.phase !== 'offered') {
          return { code: 'permission-denied', message: `a recovery is being applied. "${name}" was not run.`, target: name };
        }
        const args = rebuildOf(params, name);
        if ('code' in args) return args;
        return offer === undefined ? undefined : mismatchOf(offer, args.rebuild, name);
      },
      elsewhere: 'open the folder in the Caotang desktop app, which recovers it with the same consent',
      summary: () => (offer === undefined ? 'recover this project' : recoveryQuestion(offer)),
      async apply() {
        try {
          const applied = await recovery.apply();
          if (applied.kind === 'drift') return refusalResult(driftRefusal(name, applied.cause));
          return offer === undefined ? resultOf('Recovered.', { status: 'recovered', restartRequired: true }) : appliedResult(offer, applied.preservedAs);
        } catch (error) {
          const partly = recovery.phase === 'failed';
          return refusalResult({
            code: 'io-error',
            message: partly
              ? `Caotang could not finish the recovery (${errorCodeOf(error)}), so the folder may be partly changed. The unreadable caotang.json is kept as ${CORRUPT_COPY} when it was set aside.`
              : `"${name}" was not made: the project folder could not be read (${errorCodeOf(error)}). Nothing was written.`,
            correctiveHint: partly
              ? 'restart caotang-mcp, which offers the recovery again, or open the folder in Caotang'
              : 'make sure the project folder can be read, then ask again',
            target: name,
          });
        }
      },
    },
    waitSeconds,
  );
}
/** One tool the degraded server can register: its name, when it is listed, and how it registers. */
interface RecoveryToolRow {
  readonly name: string;
  readonly listed: (recovery: DegradedSession) => boolean;
  register(server: McpServer, runtime: RecoveryRuntime, waitSeconds: number | undefined): void;
}

/** The admitted arguments of the two recovery tools. */
const RECOVER_SCHEMA = advertisedInput({ type: 'object', properties: {}, additionalProperties: false });
const RECOVER_APPLY_SCHEMA = advertisedInput({
  type: 'object',
  properties: { rebuild: { type: 'boolean', description: 'Set to true to rebuild the project from its document and codex files. Only for a rebuild offer.' } },
  additionalProperties: false,
});

/** The rows `registerRecoveryTools` registers, in table order. */
const RECOVERY_TOOL_ROWS: readonly RecoveryToolRow[] = [
  {
    name: RECOVER_TOOL,
    listed: () => true,
    register(server, runtime) {
      const { recovery } = runtime;
      server.registerTool(
        RECOVER_TOOL,
        {
          description:
            'Shows what recovering this project would do. The project could not be opened because caotang.json cannot be read. ' +
            'Returns the file a recovery would restore from (a snapshot of caotang.json) or that it would rebuild from the document and codex files, what a rebuild loses, ' +
            'and whether it needs its own confirmation. Writes nothing.',
          annotations: { readOnlyHint: true, destructiveHint: false },
          inputSchema: RECOVER_SCHEMA,
        },
        (): CallToolResult => {
          const unavailable = unavailableError(recovery, RECOVER_TOOL);
          return unavailable === undefined ? recoverResult(recovery) : refusalResult(unavailable);
        },
      );
    },
  },
  {
    name: RECOVER_APPLY_TOOL,
    listed: (recovery) => recovery.allowWrites && 'offer' in recovery.found,
    register(server, runtime, waitSeconds) {
      server.registerTool(
        RECOVER_APPLY_TOOL,
        {
          description:
            'Requires user confirmation. Applies the recovery that project.recover shows: restores the project from the snapshot it names, or rebuilds it from the document and codex files. ' +
            'The unreadable caotang.json is kept as caotang.json.corrupt-<timestamp>. A rebuild loses the folder structure and the vocabulary, so it needs rebuild: true and its own confirmation. ' +
            'Nothing is written unless the user accepts. Afterwards the server holds no project: restart or reconnect it to open the recovered one.',
          annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
          inputSchema: RECOVER_APPLY_SCHEMA,
        },
        (args: Structured, ctx: ServerContext): Promise<CallToolResult | InputRequiredResult> =>
          runRecoverApply(server, args ?? {}, ctx, runtime, waitSeconds),
      );
    },
  },
];

/**
 * Registers the degraded server's tools: `project.recover`, and with writes on and an offer to apply, `project.recoverApply`. Returns
 * the names registered. Every other name is refused before the SDK sees it (guard.ts, `unavailableError`).
 */
export function registerRecoveryTools(server: McpServer, runtime: RecoveryRuntime, roundWaitMs?: number): readonly string[] {
  const waitSeconds = waitSecondsOf(roundWaitMs);
  const { recovery } = runtime;
  const rows = RECOVERY_TOOL_ROWS.filter((row) => row.listed(recovery));
  for (const row of rows) row.register(server, runtime, waitSeconds);
  return rows.map((row) => row.name);
}
