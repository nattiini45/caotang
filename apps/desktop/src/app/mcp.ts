/**
 * The app's MCP client: one `McpClient` for the session, persisted through the app settings, with the bearer tokens in the
 * provider key vault (extensibility §3.1, §3.6, §8; ui-modules §5.2).
 *
 * What lives here, and why it is not in `@caotang/mcp-client`:
 * - **Persistence.** The client reports every change to the whole slice (`onChange`), and this file writes that slice into the
 *   app settings. The client never touches storage.
 * - **Tokens.** A bearer token is sealed by the same vault that holds provider keys (AES-GCM, provider-gateway §7), under a
 *   reference of its own (`mcp:…`). The settings record names the reference, never the token.
 * - **Imported tool selections.** An import may carry the tools a person kept enabled. The client takes the selection with the
 *   server (`addServer`'s `enabledTools`) and keeps it on the stored record, so a reload before the first connect keeps it, and
 *   the first connect applies it: a tool the selection does not name is disabled from then on. Known limit: the names in a
 *   selection are not checked against the server's tool list until that connect, so a name the server never lists does nothing.
 * - **Dev fixture.** `fixtureWireFactory` answers the servers a development page names in `__caotangMcpFixture`, instead of the
 *   network. The end-to-end suite uses it; the app calls it only in a development build (App.tsx).
 */

import { t } from '@lingui/core/macro';

import { KeyStoredElsewhere } from './native-vault.js';

/* lingui-set comment="Interpolated values: key" */

import {
  type ElicitationAnswer,
  type ElicitationAsk,
  createMcpClient,
  createMockWire,
  createStreamableHttpWire,
  exportServers,
  parseServerImport,
  WireError,
  type ImportRefusal,
  type McpAuth,
  type McpClient,
  type McpServerConfig,
  type McpServerHealth,
  type McpSettings,
  type WireFactory,
  type WirePrompt,
  type WireProgress,
  type WireResource,
  type WireResourceTemplate,
  type WireTool,
} from '@caotang/mcp-client';

/** The reference prefix a bearer token is stored under in the key vault. The vault binds it as additional data. */
export const BEARER_REF_PREFIX = 'mcp:';

/** What the MCP app needs from the settings store: the slice as it stands, and a write of the whole slice. */
export interface McpSettingsPort {
  current(): McpSettings;
  update(patch: { readonly mcp: McpSettings }, options?: { readonly publishAfterSave?: boolean }): Promise<string | null>;
}

/** The part of the key store the MCP client uses: a token is put, read, checked and removed under its reference. */
/**
 * The address a server's own URL names: where its bearer token may be sent, and nothing else. A URL that does not parse names
 * an address nothing reaches, so the token it would bind is denied rather than sent anywhere.
 */
export function serverOrigin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return 'https://invalid.invalid';
  }
}

export interface McpKeyPort {
  /** Stores a server's token for that server's own origin: a host that keeps its own keys records the pairing (#864). */
  put(ref: string, token: string, origin: string): Promise<void>;
  reveal(ref: string): Promise<string | undefined>;
  has(ref: string): Promise<boolean>;
  remove(ref: string): Promise<void>;
  /**
   * Puts back the token a failed replacement overwrote, where the store can. A store that keeps the token itself answers
   * `reveal` with a handle instead of the token, so re-putting what `reveal` gave would store the handle: the undo is the
   * store's to do.
   */
  restore?(ref: string): Promise<void>;
}

export interface McpAppOptions {
  readonly settings: McpSettingsPort;
  readonly keys: McpKeyPort;
  /** The transport. Absent in a shipped build, where the SDK's Streamable HTTP wire is used. */
  readonly wire?: WireFactory;
  /**
   * The fetch the default transport uses, when the host makes the call itself: the desktop app's port. The token it carries is a
   * handle the host swaps for the one in its keychain, so the page never holds a server's bearer token.
   */
  readonly fetch?: (url: string | URL, init?: RequestInit) => Promise<Response>;
  /** How a failed call is classified. A host that makes the call has no CORS, so a failure there is a network failure. */
  readonly probe?: (url: string) => Promise<boolean>;
  /**
   * The app's input card for a server's mid-call question (elicitation). Absent — as in the headless CLI — the client
   * declares no elicitation capability, so a server never asks, and a question is never auto-answered.
   */
  readonly elicit?: (ask: ElicitationAsk, signal: AbortSignal) => Promise<ElicitationAnswer>;
}

/** What the add form may ask for: a name, a URL, and either no credentials or a token the form holds for one moment. */
export type AddServerInput = { readonly name: string; readonly url: string; readonly token?: string; readonly enabled?: boolean };

export type AddServerOutcome = { readonly ok: true; readonly server: McpServerConfig } | { readonly ok: false; readonly message: string };

export interface ImportOutcome {
  readonly added: readonly string[];
  readonly refused: readonly ImportRefusal[];
}

export class McpApp {
  readonly client: McpClient;
  private readonly keys: McpKeyPort;
  private readonly settings: McpSettingsPort;
  private tokenWrites: Promise<unknown> = Promise.resolve();

  constructor(options: McpAppOptions) {
    this.keys = options.keys;
    this.settings = options.settings;
    this.client = createMcpClient({
      settings: options.settings.current(),
      ...(options.wire === undefined ? {} : { wire: options.wire }),
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
      ...(options.probe === undefined ? {} : { probe: options.probe }),
      resolveBearer: (ref) => options.keys.reveal(ref),
      ...(options.elicit === undefined ? {} : { elicit: options.elicit }),
      onChange: (mcp) => this.settings.update({ mcp }, { publishAfterSave: true }),
      // A credential that a change dropped is taken out of the vault: the settings no longer name
      // it, and a token that nothing names is a token that is kept for ever. The removal is
      // awaited, like the removals below it: a vault that cannot be written is then the caller's
      // to see, and not a rejection that vanishes and leaves the sealed token behind.
      onTokenDropped: (ref) => options.keys.remove(ref),
    });
  }

  /** Connects one server: the one explicit action that makes its tools searchable (extensibility §4 rule 1). */
  connect(key: string): Promise<McpServerHealth> {
    return this.client.connect(key);
  }

  /** The configured servers, for a caller that must not duplicate one (extensions.md §3.5). */
  configuredServers(): readonly { readonly name: string; readonly url: string }[] {
    return this.client.settings().servers.map((server) => ({ name: server.name, url: server.url }));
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

  /** Replaces a server's bearer token. The reference stays the same; the server must connect again to check the tool list. */
  setToken(key: string, token: string): Promise<{ ok: true } | { ok: false; message: string }> {
    const pending = this.tokenWrites.then(() => this.replaceToken(key, token));
    this.tokenWrites = pending.catch(() => undefined);
    return pending;
  }

  private async replaceToken(key: string, token: string): Promise<{ ok: true } | { ok: false; message: string }> {
    const server = this.client.serverFor(key);
    if (server === undefined) return { ok: false, message: t`no MCP server with key ${{ key }} is configured` };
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
      message = error instanceof Error ? error.message : String(error);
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

  /** Removes a server, its tools and its token. The client hands the token back when the server is gone. */
  async removeServer(key: string): Promise<void> {
    await this.client.removeServer(key);
  }

  /** Whether a server's bearer token is in the vault. A server with no bearer auth never needs one, so it reports true. */
  async tokenPresent(key: string): Promise<boolean> {
    const server = this.client.serverFor(key);
    if (server === undefined || server.auth.kind !== 'bearer') return true;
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

function randomRef(): string {
  const bytes = new Uint8Array(12);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** A fixture a development page may install to answer a server without a network (see the module note). */
interface FixtureServer {
  readonly tools: readonly WireTool[];
  readonly content?: readonly unknown[];
  /** What the server lists beyond tools. A fixture with none of these advertises none. */
  readonly resources?: readonly WireResource[];
  readonly templates?: readonly WireResourceTemplate[];
  readonly prompts?: readonly WirePrompt[];
  /** The text one resource read returns. The fixture serves it for every listed resource URI, as text/markdown. */
  readonly resourceText?: string;
  /** When set, listing resources fails with this reason, and the tools stay listed. */
  readonly resourcesError?: string;
  /**
   * A tool whose call takes time: it reports each of `progress` (300 ms apart), then answers with `content`, or, with `hold`, stays running until the
   * caller stops it. `globalThis.__caotangMcpFixtureCancelled` counts the calls that ended without an answer.
   */
  readonly slow?: { readonly tool: string; readonly progress?: readonly WireProgress[]; readonly hold?: boolean };
  /**
   * A mid-call question the fixture's server asks when `tool` is called: the raw params are checked through the client's
   * own validation before the card opens, exactly as the real wire does. The writer's answer is recorded on
   * `globalThis.__caotangMcpFixtureElicit` for the test.
   */
  readonly elicit?: { readonly tool: string; readonly params: unknown };
}

/**
 * The transport a development page's fixture asks for: the fixture's scripted server for each URL it names, and the SDK's wire
 * for every other. The scripted server reads its tool list on every listing, so a test changes what the server lists by
 * changing the fixture's `tools`. Returns `undefined` when no fixture is installed. App.tsx calls this only in a development
 * build, so a production bundle never reads the fixture.
 */
export function fixtureWireFactory(): WireFactory | undefined {
  const fixtures = (globalThis as { __caotangMcpFixture?: Readonly<Record<string, FixtureServer>> }).__caotangMcpFixture;
  if (fixtures === undefined) return undefined;
  return (server, deps) => {
    const fixture = Object.prototype.hasOwnProperty.call(fixtures, server.url) ? fixtures[server.url] : undefined;
    if (fixture === undefined) return createStreamableHttpWire(server, deps);
    return createMockWire({
      get listTools() {
        return [...fixture.tools];
      },
      get resources() {
        return fixture.resources === undefined ? undefined : [...fixture.resources];
      },
      get templates() {
        return fixture.templates === undefined ? undefined : [...fixture.templates];
      },
      get prompts() {
        return fixture.prompts === undefined ? undefined : [...fixture.prompts];
      },
      getPrompt: (name, args) => ({ messages: [{ role: 'user', content: { type: 'text', text: JSON.stringify({ name, args, content: fixture.content ?? [] }) } }] }),
      readResource: (uri) => [{ uri, mimeType: 'text/markdown', text: fixture.resourceText ?? `fixture-resource-${uri}` }],
      ...(fixture.resourcesError === undefined
        ? {}
        : {
            fail: (phase: string) => {
              if (phase === 'resources') throw new WireError('protocol', fixture.resourcesError ?? '');
            },
          }),
      respond: () => ({ content: [...(fixture.content ?? [])], isError: false }),
      run: (tool, _args, call) => {
        const elicit = fixture.elicit;
        const slow = fixture.slow;
        if ((slow === undefined || slow.tool !== tool) && (elicit === undefined || elicit.tool !== tool)) return undefined;
        return (async () => {
          if (elicit !== undefined && elicit.tool === tool) {
            const answer = await call.elicit(elicit.params);
            const counter = globalThis as { __caotangMcpFixtureElicit?: unknown };
            counter.__caotangMcpFixtureElicit = answer;
            if (answer.action !== 'accept') throw new WireError('abort', t`the writer answered ${{ action: answer.action }}`);
          }
          try {
            for (const report of slow?.progress ?? []) {
              await call.wait(300);
              call.progress(report);
            }
            if (slow?.hold === true) await call.wait(60 * 60 * 1000);
          } catch (error) {
            const counter = globalThis as { __caotangMcpFixtureCancelled?: number };
            counter.__caotangMcpFixtureCancelled = (counter.__caotangMcpFixtureCancelled ?? 0) + 1;
            throw error;
          }
          return { content: [...(fixture.content ?? [])], isError: false };
        })();
      },
    }, { serverKey: server.key, serverName: server.name, ...(deps.elicit === undefined ? {} : { elicit: deps.elicit }) });
  };
}
