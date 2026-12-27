/**
 * The `McpApp` class: the session's one MCP client, which writes its settings slice through the settings port and keeps
 * bearer tokens in the key vault. Part of the app's MCP client (mcp.ts); the ports and record shapes live in types.ts and
 * the development fixture wire factory in fixtures.ts.
 */
import { t } from '@lingui/core/macro';
import { messageOf, toHex } from '@caotang/ids';
import { canonicalJson, createMcpClient, exportServers, newServerKey, parseServerImport, STDIO_DESKTOP_ONLY, type ImportRefusal, type McpAuth, type McpClient, type McpServerHealth, type StdioHost } from '@caotang/mcp-client';
import { KeyStoredElsewhere } from '../native-vault.js';
import { BEARER_REF_PREFIX, serverOrigin, type AddServerInput, type AddServerOutcome, type ImportOutcome, type McpAppOptions, type McpKeyPort, type McpSettingsPort } from './types.js';

/* lingui-set comment="Interpolated values: key" */

export class McpApp {
  readonly client: McpClient;
  private readonly keys: McpKeyPort;
  private readonly settings: McpSettingsPort;
  private readonly stdio: StdioHost | undefined;
  /** Keys whose native approval could not be taken back after a failed add; retried before the next add or removal. */
  private readonly pendingRevocations = new Set<string>();
  private tokenWrites: Promise<unknown> = Promise.resolve();

  constructor(options: McpAppOptions) {
    this.keys = options.keys;
    this.settings = options.settings;
    this.stdio = options.stdio;
    this.client = createMcpClient({
      settings: options.settings.current(),
      ...(options.wire === undefined ? {} : { wire: options.wire }),
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
      ...(options.probe === undefined ? {} : { probe: options.probe }),
      resolveBearer: (ref) => options.keys.reveal(ref),
      ...(options.elicit === undefined ? {} : { elicit: options.elicit }),
      ...(options.stdio === undefined ? {} : { stdio: options.stdio }),
      onChange: (mcp) => this.settings.update({ mcp }, { publishAfterSave: true }),
      // A token nothing names would be kept for ever. The removal is awaited, so a vault that cannot be written is the caller's to see.
      onTokenDropped: (ref) => options.keys.remove(ref),
    });
  }

  /** Connects one server: the one explicit action that makes its tools searchable (extensibility §4 rule 1). */
  connect(key: string): Promise<McpServerHealth> {
    return this.client.connect(key);
  }

  /** The configured servers, for a caller that must not duplicate one (extensions.md §3.5). */
  configuredServers(): readonly { readonly name: string; readonly url: string }[] {
    return this.client.settings().servers.map((server) => ({ name: server.name, url: server.transport === 'http' ? server.url : server.command }));
  }

  /** Checks the server again: lists its tools and compares them with the reviewed pins. */
  refresh(key: string): Promise<McpServerHealth> {
    return this.client.refresh(key);
  }

  /**
   * Adds a server. A bearer token is sealed first, under a reference made for it, and the reference is what the server
   * stores. If the server is refused, the token is taken back out of the vault, so nothing is left behind.
   */
  async addServer(input: AddServerInput): Promise<AddServerOutcome> {
    if (input.transport === 'stdio') return this.addStdioServer(input);
    const token = input.token?.trim() ?? '';
    const ref = token === '' ? undefined : `${BEARER_REF_PREFIX}${randomRef()}`;
    const auth: McpAuth = ref === undefined ? { kind: 'none' } : { kind: 'bearer', tokenRef: ref };
    let result;
    try {
      if (ref !== undefined) await this.keys.put(ref, token, serverOrigin(input.url));
      result = await this.client.addServer({ name: input.name, url: input.url, auth, ...(input.enabled === undefined ? {} : { enabled: input.enabled }) });
    } catch (error) {
      if (ref !== undefined) await this.keys.remove(ref);
      throw error;
    }
    if (!result.ok) {
      if (ref !== undefined) await this.keys.remove(ref);
      return { ok: false, message: result.error };
    }
    return { ok: true, server: result.value };
  }

  /**
   * Adds a local-process server: the writer allows the exact command in the desktop app's native dialog first, and a command
   * they cancel is not saved. Without a stdio port (the browser build) the client refuses the server with its clear message.
   */
  private async addStdioServer(input: Extract<AddServerInput, { readonly transport: 'stdio' }>): Promise<AddServerOutcome> {
    if (this.stdio === undefined) return { ok: false, message: STDIO_DESKTOP_ONLY };
    await this.retryPendingRevocations();
    const cwd = input.cwd === undefined || input.cwd.trim() === '' ? undefined : input.cwd;
    const args = [...(input.args ?? [])];
    // The key is minted here, before the dialog, so the saved approval is bound to this server's own key and survives a restart.
    const key = newServerKey(new Set(this.client.settings().servers.map((server) => server.key)));
    const duplicate = this.client.settings().servers.some(
      (server) => server.transport === 'stdio'
        && canonicalJson({ command: server.command, args: server.args ?? [], cwd: server.cwd ?? '' }) === canonicalJson({ command: input.command.trim(), args, cwd: cwd ?? '' }),
    );
    if (duplicate) return { ok: false, message: t`a server with this command is already configured` };
    let approved: boolean;
    try {
      approved = await this.stdio.approve({
        serverKey: key,
        command: input.command,
        args,
        env: { ...(input.env ?? {}) },
        ...(cwd === undefined ? {} : { cwd }),
      });
    } catch (error) {
      return { ok: false, message: messageOf(error) };
    }
    if (!approved) return { ok: false, message: t`The local server was not approved, so nothing was added.` };
    let result;
    try {
      result = await this.client.addServer({
        name: input.name,
        transport: 'stdio',
        key,
        command: input.command,
        ...(input.args === undefined ? {} : { args: [...input.args] }),
        ...(input.env === undefined ? {} : { env: { ...input.env } }),
        ...(cwd === undefined ? {} : { cwd }),
        ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
      });
    } catch (error) {
      // The approval was granted for a server that was never saved: take it back before rethrowing, so no grant is left
      // behind with no settings entry through which the writer could remove it. A rollback that also fails is told too.
      const message = await this.rollbackFailedStdioAdd(key, error);
      throw new Error(message, error instanceof Error ? { cause: error } : undefined);
    }
    if (!result.ok) {
      return { ok: false, message: await this.rollbackFailedStdioAdd(key, result.error) };
    }
    return { ok: true, server: result.value };
  }

  /**
   * Builds the failure to report when adding a local server failed after the writer allowed it: the add error, and the
   * shell's reason too when its approval could not be taken back. The key stays queued and its revocation is retried
   * before the next add or removal, so the grant is not forgotten without the writer hearing about it.
   */
  private async rollbackFailedStdioAdd(key: string, addError: unknown): Promise<string> {
    const original = addError instanceof Error ? addError.message : messageOf(addError);
    let cleanup: string | undefined;
    try {
      await this.stdio?.revoke?.(key);
      this.pendingRevocations.delete(key);
    } catch (error) {
      cleanup = messageOf(error);
      this.pendingRevocations.add(key);
    }
    if (cleanup === undefined) return original;
    return t`${{ error: original }} The native approval also could not be taken back: ${{ cleanup }}`;
  }

  /** Retries approvals left behind by a failed rollback; a key that still cannot be revoked stays queued for next time. */
  private async retryPendingRevocations(): Promise<void> {
    for (const key of [...this.pendingRevocations]) {
      try {
        await this.stdio?.revoke?.(key);
        this.pendingRevocations.delete(key);
      } catch {
        // Still unreachable: the key stays queued and the next add or removal tries again.
      }
    }
  }

  /** Replaces a server's bearer token. The reference stays the same; the server must connect again to check the tool list. */
  setToken(key: string, token: string): Promise<{ ok: true } | { ok: false; message: string }> {
    const pending = this.tokenWrites.then(() => this.replaceToken(key, token));
    this.tokenWrites = pending.catch(() => undefined);
    return pending;
  }

  private async replaceToken(key: string, token: string): Promise<{ ok: true } | { ok: false; message: string }> {
    const server = this.client.serverFor(key);
    if (server === undefined) return { ok: false, message: t`no MCP server with key ${{ key }} is configured` };
    if (server.transport !== 'http') return { ok: false, message: t`a local-process server has no token` };
    const trimmed = token.trim();
    if (trimmed === '') return { ok: false, message: t`the token is empty — enter the token the server gave you` };
    const ref = server.auth.kind === 'bearer' ? server.auth.tokenRef : `${BEARER_REF_PREFIX}${randomRef()}`;
    const previous = await this.keys.reveal(ref);
    const restore = this.keys.restore?.bind(this.keys);
    let message: string;
    try {
      await this.keys.put(ref, trimmed, serverOrigin(server.url));
      const updated = await this.client.updateServer(key, { auth: { kind: 'bearer', tokenRef: ref } }, { url: server.url, auth: server.auth });
      if (updated.ok) return { ok: true };
      message = updated.error;
    } catch (error) {
      // A reference this computer holds for another server's address is that server's entry, so there is nothing here to remove
      // or put back: the writer is told which address it belongs to and enters this server's own token (#879).
      if (error instanceof KeyStoredElsewhere) return { ok: false, message: error.message };
      message = messageOf(error);
    }
    const named = this.client.settings().servers.some((current) => current.auth.kind === 'bearer' && current.auth.tokenRef === ref);
    // The undo is best effort: the answer is already a refusal, and a vault that cannot put the old token back must not turn it
    // into a rejection the caller has no shape for.
    try {
      if (previous === undefined || !named) await this.keys.remove(ref);
      else if (restore !== undefined) await restore(ref);
      else await this.keys.put(ref, previous, serverOrigin(server.url));
    } catch {
      message = t`The new token was not kept, and the old one could not be put back. Enter the token again for this server.`;
    }
    return { ok: false, message };
  }

  /**
   * Removes a server, its tools and its token. A local server's saved approval is revoked first: if the shell cannot
   * remove the record, the server stays in the settings and the writer sees why, so a removal that was refused is never
   * reported as done. The client hands the token back when the server is gone.
   */
  async removeServer(key: string): Promise<void> {
    await this.retryPendingRevocations();
    const server = this.client.serverFor(key);
    if (server?.transport === 'stdio') await this.stdio?.revoke?.(key);
    await this.client.removeServer(key);
  }

  /** Whether a server's bearer token is in the vault. A server with no bearer auth never needs one, so it reports true. */
  async tokenPresent(key: string): Promise<boolean> {
    const server = this.client.serverFor(key);
    if (server === undefined || server.transport !== 'http' || server.auth.kind !== 'bearer') return true;
    return this.keys.has(server.auth.tokenRef);
  }

  /**
   * Adds the servers an import names. Each refused entry is kept with its name and reason; the others are added. An import
   * never carries a key, a pin or a trust grant (config.ts), so every server it adds starts unreviewed.
   */
  async importServers(text: string, now: string): Promise<ImportOutcome> {
    const existing = this.client.settings().servers;
    const parsed = parseServerImport(text, { existing, now, newKey: () => '' });
    const added: string[] = [];
    const refused: ImportRefusal[] = [...parsed.refused];
    for (const server of parsed.servers) {
      const result = await this.client.addServer({
        name: server.name,
        url: server.url,
        auth: { kind: 'none' },
        enabled: server.enabled,
        ...(server.enabledTools === undefined ? {} : { enabledTools: server.enabledTools }),
      });
      if (!result.ok) {
        refused.push({ entry: `"${server.name}"`, reason: result.error });
        continue;
      }
      added.push(server.name);
    }
    return { added, refused };
  }

  /** The shareable text of the server list: names, URLs, auth kind and enabled tools. Never a key, a token or a pin. */
  exportText(): string {
    return exportServers(this.client.settings().servers);
  }
}

const randomRef = (): string => toHex(globalThis.crypto.getRandomValues(new Uint8Array(12)));
