/**
 * What `mcp.invoke` and `mcp.readResource` share — [extensibility.md §6](../../../docs/architecture/extensibility.md): the closed
 * parameter check, the refusal envelope, the live-server check, the wire failure as an `McpError`, and the async bus registration.
 */

import type { ApplyContext, ApplyRefusal, CommandApply, CommandDescriptor, CommandError, Result } from '@caotang/bus';
import { err, ok } from '@caotang/bus';
import { isRecord } from '@caotang/ids';

import type { McpClient } from './client-types.js';
import type { McpServerConfig } from './config.js';
import { McpFailure, serverErrorText, toCommandError, unreachableText, type McpError } from './errors.js';
import { defined } from './util.js';

export type Outcome<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: CommandError };

export function refuse(code: CommandError['code'], message: string, target: string | undefined, correctiveHint: string): Result<never, CommandError> {
  return err({ code, message, ...defined({ target }), correctiveHint });
}

/** Writes the activity row of an outcome that refused or failed, and returns that outcome. */
export function failed(context: Pick<ApplyContext, 'report'>, summary: string, error: CommandError): { readonly ok: false; readonly error: CommandError } {
  context.report({ affected: [], summary });
  return { ok: false, error };
}

/** A string that is present and not empty: what every required name and key in these commands' params must be. */
export function isFilled(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

export function fromMcpError(error: McpError, serverName: string, target: string): Result<never, CommandError> {
  return err(toCommandError(error, serverName, target));
}

/** The params as a record of only the listed keys (command-bus §9: a key the command does not list is refused). */
export function closedParams(params: unknown, command: string, keys: readonly string[], shapeHint: string): Result<Record<string, unknown>, CommandError> {
  if (!isRecord(params)) return refuse('invalid-params', `${command} takes an object of named parameters`, undefined, shapeHint);
  const extra = Object.keys(params).find((key) => !keys.includes(key));
  if (extra !== undefined) {
    return refuse('invalid-params', `"${extra}" is not a parameter of ${command}`, undefined, `accepted parameters: ${keys.join(', ')}`);
  }
  return ok(params);
}

/** The configured server, refused unless its health is past `configured`. */
export function liveServer(
  client: Pick<McpClient, 'serverFor' | 'healthOf'>,
  serverKey: string,
  target: string,
  missingHint: string,
): Result<McpServerConfig, CommandError> {
  const server = client.serverFor(serverKey);
  if (server === undefined) return refuse('not-found', `no MCP server with key '${serverKey}' is configured`, target, missingHint);
  const health = client.healthOf(serverKey);
  if (health === undefined || (health.state !== 'connected' && health.state !== 'healthy')) {
    return fromMcpError({ code: 'unreachable', message: unreachableText(server.name) }, server.name, target);
  }
  return ok(server);
}

/** A transport failure as the `McpError` it carries, or a server error naming what was thrown. */
export function mcpErrorOf(error: unknown, serverName: string, target: string): McpError {
  if (error instanceof McpFailure) return error.error;
  return { code: 'server_error', message: serverErrorText(serverName, target, error instanceof Error ? error.message : String(error)) };
}

type AsyncDescriptor<N> = Omit<CommandDescriptor<N>, 'mutates' | 'undo' | 'activitySource' | 'asyncApply'>;

/**
 * The bus registration of an external read or call. The apply awaits the server, so only `executeAsync` may run it, and the row is the
 * external call's whatever source the caller named (command-bus §8). A failed outcome is thrown as `failure`, so the bus never stores it
 * as a completed command.
 */
export function asyncRegistration<N>(
  descriptor: AsyncDescriptor<N>,
  run: (params: N, context: Pick<ApplyContext, 'report'>) => Promise<Outcome<unknown>>,
  failure: new (error: CommandError) => ApplyRefusal,
): { readonly descriptor: CommandDescriptor<N>; readonly apply: CommandApply<N, unknown>; readonly source: 'mcp' } {
  return {
    descriptor: { mutates: 'none', undo: 'none', activitySource: 'mcp', asyncApply: true, ...descriptor },
    apply: async (_state, params, context) => {
      const outcome = await run(params, context);
      if (!outcome.ok) throw new failure(outcome.error);
      return outcome.value;
    },
    source: 'mcp',
  };
}
