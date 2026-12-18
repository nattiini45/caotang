/** What `createHarness` builds once, before any call: the registry it runs and the log a caller's rows are written to. */

import type { ActivityEntry, ActivityLog, CommandApply, CommandRegistry } from '@caotang/bus';
import {
  createMcpTransport,
  mcpInvokeRegistration,
  mcpReadResourceRegistration,
  type ImageStager,
  type LoadedTools,
  type McpCallOptions,
  type McpClient,
} from '@caotang/mcp-client';
import { createProjectCommandRegistry, type McpInvokeCommandPort, type McpReadResourceCommandPort } from '@caotang/store';
import { shotCommandPort } from '@caotang/storyboard';

import type { ActivitySource } from '../types.js';
import { defined } from '../util.js';

/**
 * The bus's `mcp.invoke` entry, built from the client. The client's descriptor validates a call against the live
 * server (its pin, its loaded set, its schema), and its apply awaits the server. The cast is the one the store's port
 * type needs: its apply takes the normalized call, which only the client's own validate produces.
 *
 * `call` names the signal and the progress listener of the external call in flight, if any: the transport hands them to the server
 * call, so the writer's Stop (or a run limit) ends the wait and tells the server, and the server's progress reaches the card.
 * `callExternal` sets it for every external call, read or write: the call mutates nothing in the project, so there is no half-applied
 * command to leave, and a server that already acted is told in the step's words, not hidden.
 */
export function mcpInvokeInjection(client: McpClient, loaded: LoadedTools, call: () => McpCallOptions | undefined, images: ImageStager | undefined): McpInvokeCommandPort {
  const registration = mcpInvokeRegistration({
    client,
    loaded,
    ...defined({ images }),
    transport: createMcpTransport(client),
    callOptions: call,
  });
  return { descriptor: registration.descriptor, apply: registration.apply as CommandApply<unknown, unknown> };
}

/**
 * The bus's `mcp.readResource` entry, built from the client. It is registered so the writer's picker can dispatch it through the app's bus; the
 * harness itself never sends it, and its descriptor is `agentRisk: 'never'`, so no call an agent makes reaches it (extensibility §4 rule 8).
 */
export function mcpReadResourceInjection(client: McpClient): McpReadResourceCommandPort {
  const registration = mcpReadResourceRegistration({ client, transport: createMcpTransport(client) });
  return { descriptor: registration.descriptor, apply: registration.apply as CommandApply<unknown, unknown> };
}

/**
 * The registry the harness runs: the one the caller supplied, completed with the two families the agent needs where
 * it has no implementation. An app builds its registry for its own commands (its snapshots, its exporter), and that
 * registry carries neither the shot commands nor `mcp.invoke` unless the app passes them. Without this completion the
 * planner would not see `shots.annotate`, and an external call would be refused as unimplemented, in the app and in any
 * host that supplies its own registry. A registration the caller did supply is kept as it is.
 */
export function completeRegistry(
  supplied: CommandRegistry | undefined,
  clock: () => number,
  mcpInvoke: McpInvokeCommandPort | undefined,
  mcpReadResource: McpReadResourceCommandPort | undefined,
): CommandRegistry {
  const completed: CommandRegistry = { ...(supplied ?? createProjectCommandRegistry({ clock: { now: clock } })) };
  if (completed['shot.setMeta'].apply === undefined) {
    const shots = createProjectCommandRegistry({ clock: { now: clock }, shots: shotCommandPort() });
    completed['storyboard.create'] = shots['storyboard.create'];
    completed['shot.create'] = shots['shot.create'];
    completed['shot.setMeta'] = shots['shot.setMeta'];
  }
  if (mcpInvoke !== undefined && completed['mcp.invoke'].apply === undefined) {
    completed['mcp.invoke'] = {
      descriptor: mcpInvoke.descriptor as CommandRegistry['mcp.invoke']['descriptor'],
      apply: mcpInvoke.apply,
    };
  }
  if (mcpReadResource !== undefined && completed['mcp.readResource'].apply === undefined) {
    completed['mcp.readResource'] = {
      descriptor: mcpReadResource.descriptor as CommandRegistry['mcp.readResource']['descriptor'],
      apply: mcpReadResource.apply,
    };
  }
  return completed;
}

/**
 * Tags every row the bus appends with the caller's source (command-bus §8). The bus stamps `'native'` on the row it writes,
 * and this rewrites that one field on the way into the shared log; reads pass straight through.
 */
export function taggedLog(inner: ActivityLog, source: ActivitySource): ActivityLog {
  return {
    append: (entry: ActivityEntry) => inner.append({ ...entry, source }),
    entries: () => inner.entries(),
    get length() {
      return inner.length;
    },
    entriesForGroup: (groupId) => inner.entriesForGroup(groupId),
  };
}
