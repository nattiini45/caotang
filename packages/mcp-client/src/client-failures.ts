/**
 * What a wire failure is told as — [extensibility.md §3.3 and §6](../../../docs/architecture/extensibility.md). One table per audience:
 * the health detail a settings card shows for a failed listing, and the `McpError` a call or a read reports.
 */

import type { HealthFailureReason } from './health.js';
import { cancelledText, inputRequiredText, notFoundText, readErrorText, serverErrorText, timeoutText, totalTimeoutText, unreachableText, type McpError } from './errors.js';
import { hasDelta, type PinDelta } from './pins.js';
import { WireError, WireLoadError, type WireErrorKind } from './wire-error.js';

/** §3.3: the reachable-but-blocked message, verbatim. */
export const CORS_REFUSAL = 'server reachable but refuses browser connections (CORS). The desktop app on the roadmap connects without this restriction.';

/**
 * A server that speaks none of the revisions Caotang offers: 2026-07-28, or a 2024 or 2025 revision (§3.3, §12 D17). The
 * client has offered all of them, so the fix is the server's version, not the URL.
 */
export const REVISION_REFUSAL =
  'this server speaks none of the MCP revisions Caotang can connect on (2026-07-28, or a 2024 or 2025 revision), so its tools cannot be listed — ask its maker for an update';

/** The method a failed listing was for, and what the person calls its answer. */
interface Listed {
  readonly method: string;
  readonly thing: string;
}

const TOOL_LIST: Listed = { method: 'tools/list', thing: 'tool list' };

const LIST_DETAIL: { readonly [K in WireErrorKind]: (failure: WireError, listTimeoutMs: number, named: Listed) => string } = {
  cors: () => CORS_REFUSAL,
  network: (failure) =>
    failure instanceof WireLoadError
      ? 'the MCP connector could not be loaded — check your connection, then connect again'
      : 'server unreachable: no response from the host — check the URL in Settings › MCP & tools',
  timeout: (_failure, listTimeoutMs, named) => `${named.method} timed out after ${Math.round(listTimeoutMs) / 1000} s`,
  abort: () => 'the connection was aborted',
  auth: (failure) =>
    failure.status === 403
      ? 'the server refused the bearer token (HTTP 403) — re-enter it in the server card'
      : 'the server rejected the bearer token (HTTP 401) — re-enter it in the server card',
  http: (failure, _ms, named) =>
    failure.status === 404
      ? 'no MCP endpoint at this URL (HTTP 404) — check the URL in Settings › MCP & tools'
      : `the server answered HTTP ${failure.status ?? 'error'} to ${named.method}`,
  protocol: (failure, _ms, named) => `the server returned an error to ${named.method}: ${failure.message}`,
  result: (_failure, _ms, named) => `the server sent a ${named.thing} Caotang cannot read`,
  revision: (failure) => revisionDetail(failure),
  'not-found': (_failure, _ms, named) => `the server has no ${named.thing}`,
  'input-required': (_failure, _ms, named) => `the server asked for more input to answer ${named.method}, which Caotang cannot give yet`,
  local: (failure) => failure.message,
};

/** The health detail for a failed listing, with the named corrective path. */
export function listFailureDetail(failure: WireError, listTimeoutMs: number, named: Listed = TOOL_LIST): string {
  return LIST_DETAIL[failure.kind](failure, listTimeoutMs, named);
}

/** Why a list of resources or prompts is not here: the words of a failed tool list, for the method that failed. */
export function catalogFailureDetail(failure: WireError, listTimeoutMs: number, method: 'resources/list' | 'prompts/list'): string {
  return listFailureDetail(failure, listTimeoutMs, { method, thing: method === 'resources/list' ? 'resource list' : 'prompt list' });
}

/** The refusal, with the revision the server named. A server that named none gets the refusal alone. */
function revisionDetail(failure: WireError): string {
  if (failure.answeredRevision !== undefined) return `${REVISION_REFUSAL}. The server answered with protocol version ${failure.answeredRevision}.`;
  if (failure.supportedRevisions.length > 0) return `${REVISION_REFUSAL}. The server supports protocol versions ${failure.supportedRevisions.join(', ')}.`;
  return REVISION_REFUSAL;
}

/**
 * Who failed and how a step words it: a call names its tool in the server-error sentence, a read names its URI. A call's timeout tells
 * the idle limit from the wall-clock cap and its abort is a cancel; a read reports both as the idle timeout.
 */
export interface FailureFrame {
  readonly serverName: string;
  /** The tool's name, the prompt's name or the resource's URI. */
  readonly what: string;
  readonly errorText: (serverName: string, what: string, detail: string) => string;
  readonly timeout: (failure: WireError) => McpError;
  readonly abort: (failure: WireError) => McpError;
}

export function callFrame(serverName: string, toolName: string, timeoutMs: number, totalMs: number): FailureFrame {
  return {
    serverName,
    what: toolName,
    errorText: serverErrorText,
    timeout: (failure) => ({ code: 'timeout', message: failure.limit === 'total' ? totalTimeoutText(totalMs) : timeoutText(timeoutMs) }),
    abort: () => ({ code: 'cancelled', message: cancelledText() }),
  };
}

/** A failed `resources/read` or `prompts/get`. The tool-call text is not used: a read has no tool, and its URI or name is what was asked for. */
export function readFrame(serverName: string, what: string, timeoutMs: number): FailureFrame {
  const timedOut = (): McpError => ({ code: 'timeout', message: timeoutText(timeoutMs) });
  return { serverName, what, errorText: readErrorText, timeout: timedOut, abort: timedOut };
}

const unreachable = (_failure: WireError, frame: FailureFrame): McpError => ({ code: 'unreachable', message: unreachableText(frame.serverName) });
const serverError = (frame: FailureFrame, detail: string): McpError => ({ code: 'server_error', message: frame.errorText(frame.serverName, frame.what, detail) });

const STEP_FAILURE: { readonly [K in WireErrorKind]: (failure: WireError, frame: FailureFrame) => McpError } = {
  network: unreachable,
  cors: unreachable,
  timeout: (failure, frame) => frame.timeout(failure),
  abort: (failure, frame) => frame.abort(failure),
  auth: (_failure, frame) => serverError(frame, 'it rejected the bearer token — re-enter it in the server card'),
  http: (failure, frame) => (failure.status === 404 ? unreachable(failure, frame) : serverError(frame, `it answered HTTP ${failure.status ?? 'error'}`)),
  protocol: (failure, frame) => serverError(frame, failure.message),
  result: (failure, frame) => serverError(frame, failure.message),
  revision: (failure, frame) => serverError(frame, revisionDetail(failure)),
  'not-found': (_failure, frame) => ({ code: 'not_found', message: notFoundText(frame.serverName, frame.what) }),
  'input-required': (_failure, frame) => ({ code: 'input_required', message: inputRequiredText(frame.serverName) }),
  local: (failure, frame) => serverError(frame, failure.message),
};

/** The error a failed step on an open connection reports. */
export function stepFailure(failure: WireError, frame: FailureFrame): McpError {
  return STEP_FAILURE[failure.kind](failure, frame);
}

/** A failure that ends the connection: the server is demoted with the listing's words. The rest leave it as it was. */
export function endsConnection(failure: WireError): boolean {
  return failure.kind === 'network' || failure.kind === 'cors' || failure.kind === 'auth' || failure.kind === 'local';
}

export function asWireError(error: unknown): WireError {
  if (error instanceof WireError) return error;
  return new WireError('protocol', error instanceof Error ? error.message : String(error));
}

export function failureReason(failure: WireError): HealthFailureReason {
  return failure instanceof WireLoadError ? 'connector-load' : failure.kind;
}

/**
 * The health detail a listing earns: the change to review, and each tool the model cannot be given a name for. Exported for the tests:
 * every alias the client makes is usable, so no live server reaches the hidden branch.
 */
export function healthDetailOf(listing: { readonly delta: PinDelta; readonly tools: readonly { readonly toolName: string; readonly usable: boolean }[] }): string | undefined {
  const parts: string[] = [];
  if (listing.delta.firstConnect) {
    parts.push('first connect — review the tool list in Settings › MCP & tools before its tools can be searched or called');
  } else if (hasDelta(listing.delta)) {
    parts.push(
      `tool list changed since review: ${listing.delta.added.length} added, ${listing.delta.changed.length} changed, ${listing.delta.removed.length} removed — review the change in Settings › MCP & tools`,
    );
  }
  // A server that reads healthy does not hide a tool without saying which one (§3.2: healthy means its tools are in the search index).
  const hidden = listing.tools.filter((tool) => !tool.usable);
  if (hidden.length > 0) {
    const names = hidden.slice(0, 3).map((tool) => `"${tool.toolName}"`).join(', ');
    const more = hidden.length > 3 ? ` and ${hidden.length - 3} more` : '';
    parts.push(
      `${hidden.length === 1 ? 'one tool is' : `${hidden.length} tools are`} hidden from search and calls, because the model cannot be given ${hidden.length === 1 ? 'its name' : 'their names'}: ${names}${more}`,
    );
  }
  return parts.length === 0 ? undefined : parts.join('; ');
}

export function detailField(detail: string | undefined): { readonly detail?: string } {
  return detail === undefined ? {} : { detail };
}
