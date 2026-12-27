/**
 * The checks behind the client's settings operations — [extensibility.md §8](../../../docs/architecture/extensibility.md) — and the
 * hand-back of bearer references to the vault. Pure over a settings draft: the client persists what these return.
 */

import { err, ok, type Result } from '@caotang/bus';

import { canonicalJson } from './canonical.js';
import type { AddServerInput, UpdateServerPatch } from './client-types.js';
import { checkServerUrl, checkStdioSpec, MCP_KEY_PATTERN, MCP_NAME_MAX, MCP_SERVER_LIMIT, MCP_TOKEN_REF_MAX, MCP_TOOL_NAME_MAX, toolNameList, type McpAuth, type McpHttpServerConfig, type McpServerConfig, type McpSettings, type McpStdioServerConfig } from './config.js';
import { STDIO_DESKTOP_ONLY } from './stdio-port.js';

export const MASTER_OFF = 'MCP & tools is off — turn it on in Settings › MCP & tools';
export const SERVER_DISABLED = 'this server is disabled — enable it in Settings › MCP & tools';
export const NOT_CONNECTED = 'not connected this session';

const NAME_REFUSAL = `the name must be 1 to ${MCP_NAME_MAX} characters`;
const SELECTION_REFUSAL = 'the tool selection must be a list of tool names';
const URL_TAKEN = 'a server with this URL is already connected';

export function findServer(servers: readonly McpServerConfig[], key: string): McpServerConfig | undefined {
  return servers.find((candidate) => candidate.key === key);
}

export function noServer(key: string): Result<never, string> {
  return err(`no MCP server with key ${key} is configured`);
}

export function cloneServer(server: McpServerConfig): McpServerConfig {
  const copy: McpServerConfig = { ...server, auth: { ...server.auth }, pinnedTools: { ...server.pinnedTools } };
  if (server.enabledTools !== undefined) copy.enabledTools = [...server.enabledTools];
  else delete copy.enabledTools;
  if (server.pinnedPrompts !== undefined) copy.pinnedPrompts = { ...server.pinnedPrompts };
  if (server.pinnedTemplates !== undefined) copy.pinnedTemplates = { ...server.pinnedTemplates };
  return copy;
}

export function cloneSettings(settings: McpSettings): McpSettings {
  return { enabled: settings.enabled, servers: settings.servers.map(cloneServer) };
}

/** The bearer check every write path shares: the reference names something, and no more than the loader accepts. */
function bearerProblem(auth: McpAuth): string | undefined {
  if (auth.kind !== 'bearer') return undefined;
  if (auth.tokenRef === '') return 'the bearer token reference is missing';
  if (auth.tokenRef.length > MCP_TOKEN_REF_MAX) return `the bearer token reference is longer than ${MCP_TOKEN_REF_MAX} characters`;
  return undefined;
}

function nameOf(raw: string): string | undefined {
  const name = raw.trim();
  return name === '' || name.length > MCP_NAME_MAX ? undefined : name;
}

/** A new server from the add form, or why it is refused. The key is minted only once every check has passed. */
export function newServer(
  draft: McpSettings,
  input: AddServerInput,
  mintKey: () => string,
  addedAt: string,
  allowStdio = false,
): Result<McpServerConfig, string> {
  if (draft.servers.length >= MCP_SERVER_LIMIT) {
    return err(`at most ${MCP_SERVER_LIMIT} MCP servers — remove one before adding another`);
  }
  const name = nameOf(input.name);
  if (name === undefined) return err(NAME_REFUSAL);
  const selection = input.enabledTools === undefined ? undefined : toolNameList(input.enabledTools);
  if (selection === 'invalid') return err(SELECTION_REFUSAL);
  if (input.transport === 'stdio') {
    if (!allowStdio) return err(STDIO_DESKTOP_ONLY);
    const spec = checkStdioSpec(input);
    if (!spec.ok) return err(spec.reason);
    const commandKey = canonicalJson({ command: spec.command, args: spec.args, cwd: spec.cwd ?? '' });
    if (draft.servers.some((server) => server.transport === 'stdio' && canonicalJson({ command: server.command, args: server.args ?? [], cwd: server.cwd ?? '' }) === commandKey)) {
      return err('a server with this command is already configured');
    }
    if (input.key !== undefined && (!MCP_KEY_PATTERN.test(input.key) || draft.servers.some((server) => server.key === input.key))) {
      return err('that server key is not available — try adding the server again');
    }
    const server: McpStdioServerConfig = {
      key: input.key ?? mintKey(),
      name,
      transport: 'stdio',
      command: spec.command,
      ...(spec.args.length === 0 ? {} : { args: spec.args }),
      ...(spec.env === undefined ? {} : { env: spec.env }),
      ...(spec.cwd === undefined ? {} : { cwd: spec.cwd }),
      auth: { kind: 'none' },
      enabled: input.enabled ?? true,
      trustReads: false,
      pinnedTools: {},
      addedAt,
    };
    if (selection !== undefined) server.enabledTools = selection;
    return ok(server);
  }
  const url = checkServerUrl(input.url);
  if (!url.ok) return err(url.reason);
  if (draft.servers.some((server) => server.transport === 'http' && server.url === url.url)) return err(URL_TAKEN);
  const authProblem = bearerProblem(input.auth);
  if (authProblem !== undefined) return err(authProblem);
  const server: McpHttpServerConfig = {
    key: mintKey(),
    name,
    transport: 'http',
    url: url.url,
    auth: { ...input.auth },
    enabled: input.enabled ?? true,
    trustReads: false,
    pinnedTools: {},
    addedAt,
  };
  if (selection !== undefined) server.enabledTools = selection;
  return ok(server);
}

/** An edit, checked whole before any field changes, so a refused edit leaves the server as it was. */
interface CheckedPatch {
  readonly name: string | undefined;
  readonly selection: string[] | undefined;
  /** The new address, when it differs from the old one. */
  readonly address: string | undefined;
}

export function checkPatch(
  draft: McpSettings,
  server: McpServerConfig,
  patch: UpdateServerPatch,
  expected: Pick<McpHttpServerConfig, 'url' | 'auth'> | undefined,
): Result<CheckedPatch, string> {
  if (server.transport === 'stdio') {
    if (patch.url !== undefined || patch.auth !== undefined) return err('a local-process server has no address or token to change');
    const name = patch.name === undefined ? undefined : nameOf(patch.name);
    if (patch.name !== undefined && name === undefined) return err(NAME_REFUSAL);
    const selection = patch.enabledTools === undefined ? undefined : toolNameList(patch.enabledTools);
    if (selection === 'invalid') return err(SELECTION_REFUSAL);
    return ok({ name, selection, address: undefined });
  }
  if (expected !== undefined && (server.url !== expected.url || canonicalJson(server.auth) !== canonicalJson(expected.auth))) {
    return err('the server address or credentials changed — enter the token again for the current server');
  }
  const name = patch.name === undefined ? undefined : nameOf(patch.name);
  if (patch.name !== undefined && name === undefined) return err(NAME_REFUSAL);
  const selection = patch.enabledTools === undefined ? undefined : toolNameList(patch.enabledTools);
  if (selection === 'invalid') return err(SELECTION_REFUSAL);
  let address: string | undefined;
  if (patch.url !== undefined) {
    const url = checkServerUrl(patch.url);
    if (!url.ok) return err(url.reason);
    if (url.url !== server.url) {
      if (draft.servers.some((other) => other.key !== server.key && other.transport === 'http' && other.url === url.url)) return err(URL_TAKEN);
      address = url.url;
    }
  }
  const authProblem = patch.auth === undefined ? undefined : bearerProblem(patch.auth);
  if (authProblem !== undefined) return err(authProblem);
  return ok({ name, selection, address });
}

/**
 * Applies a checked edit and returns why the connection must end, if it must. The change that applies last names the reason: address,
 * then credentials, then the switch.
 */
export function applyPatch(server: McpServerConfig, checked: CheckedPatch, patch: UpdateServerPatch): string | undefined {
  let reason: string | undefined;
  if (checked.name !== undefined) server.name = checked.name;
  if (checked.address !== undefined && server.transport === 'http') {
    // A new address is a new server to the pins: what was reviewed, and the bearer token, belonged to the old one, so a credential is
    // never sent to a host it was not issued for.
    server.url = checked.address;
    server.pinnedTools = {};
    delete server.pinnedPrompts;
    delete server.pinnedTemplates;
    server.trustReads = false;
    delete server.enabledTools;
    server.auth = { kind: 'none' };
    reason = 'the address changed — its credential was dropped with it; connect to review its tool list';
  }
  if (patch.auth !== undefined && server.transport === 'http') {
    server.auth = { ...patch.auth };
    reason = 'the credentials changed — connect to check the tool list';
  }
  if (patch.enabled !== undefined && patch.enabled !== server.enabled) {
    server.enabled = patch.enabled;
    if (!patch.enabled) reason = SERVER_DISABLED;
  }
  // A selection narrows what is searched and called; it never changes a pin or a trust grant, so it demotes nothing.
  if (checked.selection !== undefined) server.enabledTools = checked.selection;
  return reason;
}

/**
 * The enabled list after one tool is switched. `known` is the tool names of the last listing or of the reviewed pins; before either
 * exists, a name cannot be checked and is kept as given.
 */
export function switchedTools(server: McpServerConfig, known: readonly string[] | undefined, toolName: string, enabled: boolean): Result<string[], string> {
  if (toolName === '' || toolName.length > MCP_TOOL_NAME_MAX) return err(`a tool name is 1 to ${MCP_TOOL_NAME_MAX} characters`);
  if (known !== undefined && !known.includes(toolName)) return err(`no tool named '${toolName}' is listed on this server`);
  // "Absent" means every tool is enabled, and switching one off needs the full list to write the rest.
  if (known === undefined && server.enabledTools === undefined) {
    return err('connect the server first — its tool list is not known yet, so a tool cannot be switched off from it');
  }
  const current = server.enabledTools ?? [...(known ?? [])];
  const next = enabled ? [...new Set([...current, toolName])] : current.filter((name) => name !== toolName);
  return ok(next.sort());
}

/**
 * Hands bearer references back to the vault. A token that nothing names any more is a token kept for ever, so a reference is handed
 * back when a change drops it or its server is removed, unless another server still names it: the settings do not make a reference
 * unique, and that server would lose a credential its own settings name.
 */
export class TokenHandBack {
  /** The hand-back of a reference that is under way, so one reference is handed back once. */
  private readonly drops = new Map<string, Promise<void>>();

  constructor(private readonly onTokenDropped: (tokenRef: string) => void | Promise<void>) {}

  /** A reference that is named again holds a token again, so its earlier hand-back is forgotten. */
  named(auth: McpAuth): void {
    if (auth.kind === 'bearer') this.drops.delete(auth.tokenRef);
  }

  /** Hands `ref` back unless a server other than `exceptKey` still names it. */
  async release(ref: string, servers: readonly McpServerConfig[], exceptKey: string): Promise<void> {
    if (servers.some((other) => other.key !== exceptKey && other.auth.kind === 'bearer' && other.auth.tokenRef === ref)) return;
    await this.handBack(ref);
  }

  /**
   * Two servers that share a reference can drop it in the same moment, and neither sees the other naming it, so a second caller joins
   * the first instead of asking the vault twice. A failed hand-back is not remembered as done: a later attempt may try again.
   */
  private handBack(ref: string): Promise<void> {
    const underWay = this.drops.get(ref);
    if (underWay !== undefined) return underWay;
    const drop = (async (): Promise<void> => {
      await this.onTokenDropped(ref);
    })();
    this.drops.set(ref, drop);
    // The rejection is the caller's to see; this handler only forgets the attempt.
    void drop.catch(() => {
      this.drops.delete(ref);
    });
    return drop;
  }
}
