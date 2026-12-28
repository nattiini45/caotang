/**
 * The MCP client — [extensibility.md §3.2–§3.5](../../../docs/architecture/extensibility.md),
 * with the settings operations of §8 and the review flow of §3.4.
 *
 * One object owns the server list, each server's connection, the last listing it returned, and
 * the connection health machine. Everything the rest of the app reads is a snapshot: `health()`,
 * `indexedTools()`, `describe()`. Everything that changes a persisted setting goes through a
 * method here and then calls `onChange`, which is where the app writes the settings.
 *
 * **Connection and tool availability are different.** `configured` is idle, `connecting` is a listing in flight, and `failed` has a
 * typed reason. `connected` means a listing arrived and a pin changed or a tool is new, so the tools wait for a review. `healthy`
 * means the listing matches the reviewed pins and the tools may be searched.
 *
 * The shapes are in `client-types.ts`, the listing and its snapshots in `client-listing.ts`, the settings checks in
 * `client-settings.ts` and the failure wording in `client-failures.ts`.
 */

import { err, ok, type Result } from '@caotang/bus';

import { canonicalJson } from './canonical.js';
import { stateOf, type Catalog } from './catalog.js';
import { asWireError, callFrame, detailField, endsConnection, failureReason, healthDetailOf, listFailureDetail, readFrame, stepFailure, type FailureFrame } from './client-failures.js';
import {
  buildListing,
  catalogFor,
  descriptorOf,
  isEnabledTool,
  isLive,
  loadCatalog,
  pinCatalog,
  prefixOf,
  promptDescriptors,
  qualifiedNameOf,
  resourceDescriptors,
  reviewCardOf,
  withCatalog,
  type Listing,
} from './client-listing.js';
import {
  applyPatch,
  checkPatch,
  cloneServer,
  cloneSettings,
  findServer,
  MASTER_OFF,
  newServer,
  noServer,
  NOT_CONNECTED,
  SERVER_DISABLED,
  switchedTools,
  TokenHandBack,
} from './client-settings.js';
import {
  CALL_MAX_TOTAL_MS,
  CALL_TIMEOUT_MS,
  LIST_TIMEOUT_MS,
  type AddServerInput,
  type CatalogStatus,
  type ExternalPromptDescriptor,
  type ExternalResourceDescriptor,
  type ExternalToolDescriptor,
  type IndexedTools,
  type McpCallOptions,
  type McpClient,
  type McpClientOptions,
  type McpServerHealth,
  type McpToolResult,
  type McpTransport,
  type ReviewCard,
  type UpdateServerPatch,
} from './client-types.js';
import { newServerKey, type McpHttpServerConfig, type McpServerConfig, type McpSettings } from './config.js';
import { McpFailure, PIN_MISMATCH_TEXT, unreachableText } from './errors.js';
import { healthMachine, type ConnectionHealth, type HealthEvent, type HealthFailureReason } from './health.js';
import { EXTERNAL_RESULT_TOKEN_CAP, resultTokens } from './invoke.js';
import { createStreamableHttpWire } from './lazy-wire.js';
import { diffPins, hasDelta, pinsAfterReview } from './pins.js';
import { defined } from './util.js';
import { corsProbe, WireError } from './wire-error.js';
import type { McpWire, WireDeps, WireFactory, WireOptions, WirePromptResult, WireResourceContents, WireTool } from './wire.js';

export { CORS_REFUSAL, REVISION_REFUSAL, healthDetailOf } from './client-failures.js';
export { qualifiedNameOf } from './client-listing.js';
export * from './client-types.js';

interface ServerRuntime {
  health: McpServerHealth;
  wire: McpWire | undefined;
  listing: Listing | undefined;
  /** Resources, templates and prompts, from the same connection as `listing`. Never decides the server's health. */
  catalog: Catalog | undefined;
  pending: Promise<McpServerHealth> | undefined;
  catalogPending: Promise<void> | undefined;
  /** Moves on at every teardown. A listing that started under an earlier value writes nothing when it returns. */
  generation: number;
}

type ReadOptions = { readonly signal?: AbortSignal };

const unreachable = (name: string): McpFailure => new McpFailure({ code: 'unreachable', message: unreachableText(name) });
const pinMismatch = (): McpFailure => new McpFailure({ code: 'pin_mismatch', message: PIN_MISMATCH_TEXT });

/** A health with no connection behind it: nothing may be read through it. */
const isDown = (health: McpServerHealth): boolean => health.state === 'configured' || health.state === 'failed';

class McpClientImpl implements McpClient {
  private config: McpSettings;
  private readonly runtimes = new Map<string, ServerRuntime>();
  private readonly healthListeners = new Set<(health: McpServerHealth) => void>();
  private readonly listChangeListeners = new Set<(serverKey: string) => void>();
  private readonly factory: WireFactory;
  private readonly deps: WireDeps;
  /** Whether a stdio server may be added here: only where the host has a stdio port (Caotang for desktop). */
  private readonly allowStdio: boolean;
  private readonly clock: () => string;
  private readonly newKey: (taken: ReadonlySet<string>) => string;
  private readonly listTimeoutMs: number;
  private readonly callTimeoutMs: number;
  private readonly callMaxTotalMs: number;
  private readonly onChange: McpClientOptions['onChange'];
  private changes: Promise<unknown> = Promise.resolve();
  private readonly runtimeChanges = new Map<string, Promise<void>>();
  private readonly tokens: TokenHandBack;

  constructor(options: McpClientOptions) {
    this.config = cloneSettings(options.settings);
    this.factory = options.wire ?? createStreamableHttpWire;
    const fetchImpl = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.deps = {
      resolveBearer: options.resolveBearer ?? (() => Promise.resolve(undefined)),
      fetch: fetchImpl,
      probe: options.probe ?? corsProbe(fetchImpl),
      ...defined({ elicit: options.elicit, stdio: options.stdio }),
      onUnexpectedClose: (wire, serverKey, detail) => {
        this.unexpectedWireClose(wire, serverKey, detail);
      },
    };
    this.allowStdio = options.stdio !== undefined;
    this.clock = options.now ?? (() => new Date().toISOString());
    this.newKey = options.newKey ?? ((taken) => newServerKey(taken));
    this.listTimeoutMs = options.listTimeoutMs ?? LIST_TIMEOUT_MS;
    this.callTimeoutMs = options.callTimeoutMs ?? CALL_TIMEOUT_MS;
    this.callMaxTotalMs = options.callMaxTotalMs ?? CALL_MAX_TOTAL_MS;
    this.onChange = options.onChange;
    this.tokens = new TokenHandBack(options.onTokenDropped ?? (() => undefined));
    for (const server of this.config.servers) this.runtimes.set(server.key, freshRuntime(server.key));
  }

  settings(): McpSettings {
    return cloneSettings(this.config);
  }

  health(): McpServerHealth[] {
    return this.config.servers.map((server) => this.runtime(server.key).health);
  }

  healthOf(serverKey: string): McpServerHealth | undefined {
    return this.runtimes.get(serverKey)?.health;
  }

  serverFor(serverKey: string): McpServerConfig | undefined {
    const server = this.server(serverKey);
    return server === undefined ? undefined : cloneServer(server);
  }

  onHealthChange(listener: (health: McpServerHealth) => void): () => void {
    this.healthListeners.add(listener);
    return () => this.healthListeners.delete(listener);
  }

  onToolListChanged(listener: (serverKey: string) => void): () => void {
    this.listChangeListeners.add(listener);
    return () => this.listChangeListeners.delete(listener);
  }

  async setMasterEnabled(on: boolean): Promise<void> {
    await this.changeOrThrow(async (draft) => {
      if (draft.enabled === on) return;
      draft.enabled = on;
      await this.persist(draft, async () => {
        if (on) return;
        for (const server of draft.servers) await this.demote(server.key, MASTER_OFF);
      });
    });
  }

  async connect(key: string): Promise<McpServerHealth> {
    const server = this.server(key);
    const rt = this.runtime(key);
    if (server === undefined) return rt.health;
    if (!this.config.enabled) return this.setHealth(key, { type: 'reset', detail: MASTER_OFF });
    if (!server.enabled) return this.setHealth(key, { type: 'reset', detail: SERVER_DISABLED });
    if (isLive(rt.health) && rt.wire !== undefined && rt.listing !== undefined) return rt.health;
    return this.list(key);
  }

  async connectAll(): Promise<McpServerHealth[]> {
    for (const server of this.config.servers) {
      if (server.enabled) await this.connect(server.key);
    }
    return this.health();
  }

  async refresh(key: string): Promise<McpServerHealth> {
    const server = this.server(key);
    if (server === undefined) return this.runtime(key).health;
    if (!this.config.enabled || !server.enabled) return this.connect(key);
    return this.listAfter(key);
  }

  async disconnect(key: string): Promise<void> {
    await this.demote(key, 'disconnected');
  }

  async close(): Promise<void> {
    for (const server of this.config.servers) await this.demote(server.key, 'disconnected');
  }

  listTools(key: string): ExternalToolDescriptor[] {
    const server = this.server(key);
    const listing = this.runtimes.get(key)?.listing;
    if (server === undefined || listing === undefined) return [];
    const health = this.runtime(key).health;
    return listing.tools.map((tool) => descriptorOf(server, tool, health));
  }

  describe(serverKey: string, toolName: string): ExternalToolDescriptor | undefined {
    const server = this.server(serverKey);
    const rt = this.runtimes.get(serverKey);
    // The server's own name, or the alias the model was given (§3.5). Either one names the same tool.
    const tool =
      rt?.listing?.tools.find((candidate) => candidate.toolName === toolName) ??
      rt?.listing?.tools.find((candidate) => candidate.qualifiedName === qualifiedNameOf(serverKey, toolName));
    if (server === undefined || rt === undefined || tool === undefined) return undefined;
    return descriptorOf(server, tool, rt.health);
  }

  indexedTools(): IndexedTools {
    if (!this.config.enabled) return { tools: [], notes: [MASTER_OFF] };
    const enabledServers = this.config.servers.filter((server) => server.enabled);
    if (enabledServers.length === 0) {
      return { tools: [], notes: ['no MCP servers connected — add one in Settings › MCP & tools'] };
    }
    const tools: ExternalToolDescriptor[] = [];
    const notes: string[] = [];
    for (const server of enabledServers) {
      const rt = this.runtime(server.key);
      if (rt.health.state !== 'healthy' || rt.listing === undefined) {
        notes.push(`${server.name} is not searched: ${rt.health.detail ?? NOT_CONNECTED}`);
        continue;
      }
      for (const tool of rt.listing.tools) {
        if (tool.usable && isEnabledTool(server, tool.toolName)) tools.push(descriptorOf(server, tool, rt.health));
      }
    }
    return { tools, notes };
  }

  listResources(key: string): ExternalResourceDescriptor[] {
    const server = this.server(key);
    const catalog = this.runtimes.get(key)?.catalog;
    return server === undefined || catalog === undefined ? [] : resourceDescriptors(server, catalog);
  }

  listPrompts(key: string): ExternalPromptDescriptor[] {
    const server = this.server(key);
    const rt = this.runtimes.get(key);
    return server === undefined || rt?.catalog === undefined ? [] : promptDescriptors(server, rt.catalog, rt.generation);
  }

  catalogStatus(key: string): CatalogStatus {
    const catalog = this.runtimes.get(key)?.catalog;
    if (catalog === undefined) return { cut: false };
    return { ...defined({ resourcesUnavailable: catalog.resourcesUnavailable, promptsUnavailable: catalog.promptsUnavailable }), cut: catalog.cut };
  }

  async refreshCatalog(key: string, options: Pick<WireOptions, 'cacheMode' | 'signal'> = {}): Promise<void> {
    const server = this.server(key);
    const rt = this.runtimes.get(key);
    if (server === undefined || rt === undefined || !this.config.enabled || !server.enabled) return;
    if (rt.pending !== undefined) {
      await rt.pending.catch(() => undefined);
      if (options.cacheMode === 'refresh') return this.refreshCatalog(key, options);
      return;
    }
    if (rt.catalogPending !== undefined) {
      if (options.cacheMode !== 'refresh') return rt.catalogPending;
      await rt.catalogPending.catch(() => undefined);
      return this.refreshCatalog(key, options);
    }
    const wire = rt.wire;
    if (wire === undefined || rt.listing === undefined || isDown(rt.health)) return;
    const generation = rt.generation;
    const pending = (async (): Promise<void> => {
      const catalog = await loadCatalog(server, wire, this.listTimeoutMs, options);
      await this.runtimeChange(key, async () => {
        const current = this.server(key);
        if (rt.generation !== generation || rt.listing === undefined || current === undefined) return;
        const latest = current === server ? catalog : await catalogFor(current, catalog);
        rt.listing = await withCatalog(rt.listing, latest);
        rt.catalog = latest;
      });
    })();
    rt.catalogPending = pending;
    return pending.finally(() => {
      if (rt.catalogPending === pending) rt.catalogPending = undefined;
    });
  }

  review(key: string): ReviewCard | undefined {
    const server = this.server(key);
    const rt = this.runtimes.get(key);
    if (server === undefined || rt?.listing === undefined) return undefined;
    return reviewCardOf(server, rt.listing, rt.catalog);
  }

  approveReview(key: string, fingerprint: string): Promise<Result<McpServerHealth, string>> {
    return this.change((draft) =>
      this.runtimeChange(key, async () => {
        const server = findServer(draft.servers, key);
        if (server === undefined) return noServer(key);
        const rt = this.runtime(key);
        if (rt.listing === undefined) return err('connect the server first — there is no tool list to review yet');
        // Without a wire there is nothing behind the listing, so approving it would mark the server healthy with no connection to call through.
        if (rt.wire === undefined || !isLive(rt.health)) {
          return err('the server is not connected, so its tool list cannot be approved — connect it first');
        }
        if (rt.listing.fingerprint !== fingerprint) {
          return err('the server changed again after this review — review its new tool list before approving it');
        }
        const listed = rt.listing.tools.map((tool) => ({ qualifiedName: tool.qualifiedName, hash: tool.candidateHash, toolName: tool.toolName }));
        const pins = pinsAfterReview(server.pinnedTools, listed, this.clock());
        server.pinnedTools = pins;
        pinCatalog(server, rt.catalog, this.clock);
        await this.persist(draft);
        rt.listing = { ...rt.listing, delta: diffPins(pins, listed), removed: [] };
        this.setHealth(key, { type: 'approve', toolsDiscovered: rt.listing.tools.length, ...detailField(healthDetailOf(rt.listing)) });
        return ok(rt.health);
      }),
    );
  }

  setTrustReads(key: string, value: boolean): Promise<Result<McpServerConfig, string>> {
    return this.change(async (draft) => {
      const server = findServer(draft.servers, key);
      if (server === undefined) return noServer(key);
      if (value) {
        const rt = this.runtime(key);
        const reviewed =
          Object.keys(server.pinnedTools).length > 0 && rt.listing !== undefined && !hasDelta(rt.listing.delta) && rt.health.state === 'healthy';
        if (!reviewed) return err('review the tool list before trusting reads — trust is granted only after a review');
      }
      server.trustReads = value;
      await this.persist(draft);
      return ok(cloneServer(server));
    });
  }

  setToolEnabled(key: string, toolName: string, enabled: boolean): Promise<Result<McpServerConfig, string>> {
    return this.change(async (draft) => {
      const server = findServer(draft.servers, key);
      if (server === undefined) return noServer(key);
      // The names are known from the last listing, or from the reviewed pins.
      const listing = this.runtime(key).listing;
      const pinned = Object.keys(server.pinnedTools);
      const known =
        listing !== undefined
          ? listing.tools.map((tool) => tool.toolName)
          : pinned.length > 0
            ? pinned.map((qualified) => server.pinnedTools[qualified]?.toolName ?? qualified.slice(prefixOf(key).length))
            : undefined;
      const next = switchedTools(server, known, toolName, enabled);
      if (!next.ok) return next;
      server.enabledTools = next.value;
      await this.persist(draft);
      return ok(cloneServer(server));
    });
  }

  addServer(input: AddServerInput): Promise<Result<McpServerConfig, string>> {
    return this.change(async (draft) => {
      const added = newServer(draft, input, () => this.newKey(new Set(draft.servers.map((server) => server.key))), this.clock(), this.allowStdio);
      if (!added.ok) return added;
      this.tokens.named(added.value.auth);
      draft.servers.push(added.value);
      await this.persist(draft);
      this.runtimes.set(added.value.key, freshRuntime(added.value.key));
      return ok(cloneServer(added.value));
    });
  }

  updateServer(key: string, patch: UpdateServerPatch, expected?: Pick<McpHttpServerConfig, 'url' | 'auth'>): Promise<Result<McpServerConfig, string>> {
    return this.change(async (draft) => {
      const server = findServer(draft.servers, key);
      if (server === undefined) return noServer(key);
      const checked = checkPatch(draft, server, patch, expected);
      if (!checked.ok) return checked;
      const before = server.auth;
      const reason = applyPatch(server, checked.value, patch);
      if (patch.auth !== undefined) this.tokens.named(patch.auth);
      // The record is written before the credential is handed back: a record that still named a token that is gone would leave the
      // server without the credential its own settings name.
      await this.persist(draft, reason === undefined ? undefined : () => this.demote(key, reason));
      if (before.kind === 'bearer' && (server.auth.kind !== 'bearer' || server.auth.tokenRef !== before.tokenRef)) {
        await this.tokens.release(before.tokenRef, this.config.servers, key);
      }
      return ok(cloneServer(server));
    });
  }

  async removeServer(key: string): Promise<void> {
    await this.changeOrThrow(async (draft) => {
      const server = findServer(draft.servers, key);
      draft.servers = draft.servers.filter((candidate) => candidate.key !== key);
      await this.persist(draft, () => this.demote(key, 'disconnected'));
      this.runtimes.delete(key);
      if (server?.auth.kind === 'bearer') await this.tokens.release(server.auth.tokenRef, this.config.servers, key);
    });
  }

  /**
   * The transport step, reached only through {@link createMcpTransport}: one `tools/call`, with the 120 s limit and no retry. It checks
   * what the client owns, a live connection and a listed tool with a verified pin; the per-call gate is `mcp.invoke`'s.
   */
  async callWire(serverKey: string, toolName: string, args: Record<string, unknown>, options: McpCallOptions = {}): Promise<McpToolResult> {
    const server = this.server(serverKey);
    const rt = this.runtimes.get(serverKey);
    if (server === undefined || rt === undefined) throw unreachable(serverKey);
    const wire = rt.wire;
    if (wire === undefined) throw unreachable(server.name);
    const tool = this.describe(serverKey, toolName);
    if (tool === undefined || tool.pinState !== 'verified') throw pinMismatch();
    const frame = callFrame(server.name, toolName, this.callTimeoutMs, this.callMaxTotalMs);
    // The server receives the name it advertised, even when the caller named the tool by its alias (§3.3).
    const result = await this.wireStep(serverKey, frame, () =>
      wire.callTool(tool.toolName, args, {
        timeoutMs: this.callTimeoutMs,
        maxTotalMs: this.callMaxTotalMs,
        ...defined({ signal: options.signal, onProgress: options.onProgress }),
      }),
    );
    return { content: [...result.content], isError: result.isError === true, ...defined({ structuredContent: result.structuredContent }) };
  }

  /**
   * The transport step of `mcp.readResource`: one `resources/read`, with the 120 s limit and no retry. The command has decided that the
   * writer picked it and that the URI is listed or comes through a verified template.
   */
  async readWire(serverKey: string, uri: string, options: ReadOptions = {}): Promise<readonly WireResourceContents[]> {
    const server = this.server(serverKey);
    const rt = this.runtimes.get(serverKey);
    if (server === undefined || rt === undefined) throw unreachable(serverKey);
    const wire = rt.wire;
    if (wire === undefined || isDown(rt.health)) throw unreachable(server.name);
    return this.wireStep(serverKey, readFrame(server.name, uri, this.callTimeoutMs), () =>
      wire.readResource(uri, { timeoutMs: this.callTimeoutMs, ...defined({ signal: options.signal }) }),
    );
  }

  async readPromptWire(serverKey: string, name: string, args: Record<string, string>, options: ReadOptions = {}): Promise<WirePromptResult> {
    const checked = () => {
      const server = this.server(serverKey);
      const rt = this.runtimes.get(serverKey);
      if (server === undefined || !this.config.enabled || !server.enabled || rt?.wire === undefined || isDown(rt.health)) {
        throw unreachable(server?.name ?? serverKey);
      }
      if (options.signal?.aborted === true) {
        throw new McpFailure(stepFailure(new WireError('abort', 'the read was aborted'), readFrame(server.name, name, this.callTimeoutMs)));
      }
      const prompt = rt.catalog?.prompts.find((candidate) => candidate.name === name);
      if (rt.catalog?.promptsUnavailable !== undefined || prompt === undefined || stateOf(server.pinnedPrompts, name, prompt.candidateHash) !== 'verified') {
        throw pinMismatch();
      }
      return { server, rt, wire: rt.wire, generation: rt.generation, prompt };
    };
    const selected = checked();
    const config = JSON.stringify(selected.server);
    const stillSelected = () => {
      const current = checked();
      if (current.rt !== selected.rt || current.wire !== selected.wire || current.generation !== selected.generation ||
        current.prompt.candidateHash !== selected.prompt.candidateHash || JSON.stringify(current.server) !== config) {
        throw pinMismatch();
      }
      return current;
    };
    const refresh = { cacheMode: 'refresh' as const, ...defined({ signal: options.signal }) };
    await this.refreshCatalog(serverKey, refresh);
    const before = stillSelected();
    if (!promptArgumentsFit(before.prompt.arguments, args)) {
      throw new McpFailure({ code: 'schema', message: `arguments do not match prompt '${name}': provide its required arguments and only declared string arguments` });
    }
    const result = await this.wireStep(serverKey, readFrame(before.server.name, name, this.callTimeoutMs), () =>
      before.wire.getPrompt(name, { ...args }, { timeoutMs: this.callTimeoutMs, ...defined({ signal: options.signal }) }),
    );
    await this.refreshCatalog(serverKey, refresh);
    stillSelected();
    if (!isTextPromptResult(result)) {
      throw new McpFailure({ code: 'server_error', message: `prompt '${name}' returned unsupported non-text content` });
    }
    if (resultTokens([result]) > EXTERNAL_RESULT_TOKEN_CAP) {
      throw new McpFailure({ code: 'server_error', message: `prompt '${name}' exceeded the ${EXTERNAL_RESULT_TOKEN_CAP} token limit; nothing was read` });
    }
    return result;
  }

  // -- connection and listing ------------------------------------------------

  private server(key: string): McpServerConfig | undefined {
    return findServer(this.config.servers, key);
  }

  private runtime(key: string): ServerRuntime {
    let rt = this.runtimes.get(key);
    if (rt === undefined) {
      rt = freshRuntime(key);
      this.runtimes.set(key, rt);
    }
    return rt;
  }

  /**
   * A live connection ended on its own (a local server exited while idle). Only the wire the client still holds is
   * acted on: the matching server is demoted to `failed` with the shell's sentence, its listing and catalog are
   * cleared at once, and the next Connect starts a fresh wire. A wire already replaced, or closed on purpose, is ignored.
   */
  private unexpectedWireClose(wire: McpWire, serverKey: string, detail: string): void {
    const rt = this.runtimes.get(serverKey);
    if (rt === undefined || rt.wire !== wire) return;
    void this.demote(serverKey, detail, 'local');
  }

  /** One step on an open connection. A failure that ends the connection demotes the server first; every failure is thrown as the step's error. */
  private async wireStep<T>(serverKey: string, frame: FailureFrame, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      const failure = asWireError(error);
      if (endsConnection(failure)) await this.demote(serverKey, listFailureDetail(failure, this.listTimeoutMs), failureReason(failure));
      throw new McpFailure(stepFailure(failure, frame));
    }
  }

  private list(key: string): Promise<McpServerHealth> {
    const rt = this.runtime(key);
    if (rt.pending !== undefined) return rt.pending;
    let resolve!: (health: McpServerHealth) => void;
    let reject!: (error: unknown) => void;
    const pending = new Promise<McpServerHealth>((done, failed) => { resolve = done; reject = failed; });
    rt.pending = pending;
    const settled = pending.finally(() => {
      if (rt.pending === pending) rt.pending = undefined;
    });
    void this.listNow(key).then(resolve, reject);
    return settled;
  }

  /**
   * A listing that starts after this request. A listing already in flight may have begun before it (a call validated behind a
   * write-confirm, while the server changed), so it is not joined: this waits for it to settle and lists again.
   */
  private listAfter(key: string): Promise<McpServerHealth> {
    const rt = this.runtime(key);
    const pending = rt.pending;
    if (pending === undefined) return this.list(key);
    // A teardown while the request waits ends the request too: the server is not listed again behind the person's back.
    const generation = rt.generation;
    const again = (): Promise<McpServerHealth> => (rt.generation === generation ? this.list(key) : Promise.resolve(rt.health));
    return pending.then(again, again);
  }

  private async listNow(key: string): Promise<McpServerHealth> {
    const server = this.server(key);
    const rt = this.runtime(key);
    if (server === undefined) return rt.health;
    // Each await below can be overtaken by a teardown, which has already written the state, so a listing that returns after one writes nothing.
    const generation = rt.generation;
    const overtaken = (): boolean => rt.generation !== generation;
    const unreadable = (error: unknown): Promise<McpServerHealth> =>
      this.demote(key, `the server's tool list could not be read: ${asWireError(error).message}`, 'result');
    this.setHealth(key, { type: 'connect' });
    if (overtaken()) return rt.health;
    if (server.auth.kind === 'bearer') {
      const token = await this.deps.resolveBearer(server.auth.tokenRef).catch(() => undefined);
      if (overtaken()) return rt.health;
      if (token === undefined || token === '') {
        return this.demote(key, 'the bearer token is missing — enter it in the server card', 'token-missing');
      }
    }
    // A wire that cannot be built, or a listing the client cannot read, is a named `failed` state, never a rejected promise.
    let tools: readonly WireTool[];
    try {
      const wire = rt.wire ?? this.factory(server, this.deps);
      rt.wire = wire;
      tools = await wire.listTools({ timeoutMs: this.listTimeoutMs });
    } catch (error) {
      if (overtaken()) return rt.health;
      const failure = asWireError(error);
      return this.demote(key, listFailureDetail(failure, this.listTimeoutMs), failureReason(failure));
    }
    if (overtaken()) return rt.health;
    const previousKey = rt.listing?.listedKey;
    let listing: Listing;
    try {
      listing = await buildListing(server, tools);
    } catch (error) {
      return overtaken() ? rt.health : unreadable(error);
    }
    if (overtaken()) return rt.health;
    // Resources, templates and prompts are listed on the same connection. A failure there is told on the card and holds nothing back.
    const live = rt.wire;
    if (live === undefined) return rt.health;
    let catalog = await loadCatalog(server, live, this.listTimeoutMs);
    if (overtaken()) return rt.health;
    return this.runtimeChange(key, async () => {
      if (overtaken()) return rt.health;
      const current = this.server(key);
      if (current === undefined) return rt.health;
      if (current !== server) {
        listing = await buildListing(current, tools);
        catalog = await catalogFor(current, catalog);
      }
      rt.listing = await withCatalog(listing, catalog);
      rt.catalog = catalog;
      const health = this.setHealth(key, {
        type: 'listed',
        ...detailField(healthDetailOf(listing)),
        toolsDiscovered: listing.tools.length,
        pendingReview: hasDelta(listing.delta),
      });
      if (previousKey !== undefined && previousKey !== listing.listedKey) {
        for (const listener of this.listChangeListeners) listener(key);
      }
      return health;
    }).catch((error: unknown) => (overtaken() ? rt.health : unreadable(error)));
  }

  /**
   * Ends the connection and everything it implied, synchronously: the generation moves on, so a listing still in flight writes nothing;
   * the listing and catalog are forgotten, since they belong to a connection that no longer exists; and the wire is detached. The
   * promise settles when the old transport has closed. Callers write their state before awaiting it, so no read sees tools the
   * connection no longer backs.
   */
  private dropConnection(key: string): Promise<void> {
    const rt = this.runtimes.get(key);
    if (rt === undefined) return Promise.resolve();
    rt.generation += 1;
    rt.pending = undefined;
    rt.catalogPending = undefined;
    rt.listing = undefined;
    rt.catalog = undefined;
    const wire = rt.wire;
    rt.wire = undefined;
    return wire === undefined ? Promise.resolve() : wire.close().catch(() => undefined);
  }

  /** Resets a server to `configured`, or enters `failed` with a typed reason, after its connection has been ended (see {@link dropConnection}). */
  private async demote(key: string, detail: string, reason?: HealthFailureReason): Promise<McpServerHealth> {
    const commit = () => ({
      closed: this.dropConnection(key),
      health: this.setHealth(key, reason === undefined ? { type: 'reset', detail } : { type: 'fail', reason, detail }),
    });
    const { closed, health } = this.runtimeChanges.has(key) ? await this.runtimeChange(key, commit) : commit();
    await closed;
    return health;
  }

  private setHealth(key: string, event: HealthEvent): McpServerHealth {
    const rt = this.runtime(key);
    const current = { ...rt.health, kind: rt.health.state } as ConnectionHealth;
    const { kind, ...fields } = healthMachine.step(current, event);
    const next = { ...fields, key, state: kind } as McpServerHealth;
    if (canonicalJson(next) !== canonicalJson(rt.health)) {
      rt.health = next;
      for (const listener of this.healthListeners) listener(next);
    }
    return rt.health;
  }

  private runtimeChange<T>(key: string, action: () => T | Promise<T>): Promise<T> {
    const pending = (this.runtimeChanges.get(key) ?? Promise.resolve()).then(action);
    const settled = pending.then(() => undefined, () => undefined);
    this.runtimeChanges.set(key, settled);
    void settled.then(() => {
      if (this.runtimeChanges.get(key) === settled) this.runtimeChanges.delete(key);
    });
    return pending;
  }

  private change<T>(action: (draft: McpSettings) => Promise<Result<T, string>>): Promise<Result<T, string>> {
    const pending = this.changes.then(async () => {
      try {
        return await action(this.settings());
      } catch (error) {
        if (!(error instanceof SettingsRefusal)) throw error;
        return err(error.message);
      }
    });
    this.changes = pending.catch(() => undefined);
    return pending;
  }

  /** A change whose refusal is thrown, for the operations that answer nothing. */
  private async changeOrThrow(action: (draft: McpSettings) => Promise<void>): Promise<void> {
    const result = await this.change(async (draft) => {
      await action(draft);
      return ok(undefined);
    });
    if (!result.ok) throw new Error(result.error);
  }

  private async persist(next: McpSettings, afterSave?: () => Promise<unknown>): Promise<void> {
    let refusal: string | null | void;
    try {
      refusal = await this.onChange?.(cloneSettings(next));
    } catch (error) {
      throw new SettingsRefusal(error instanceof Error ? error.message : String(error));
    }
    if (refusal !== undefined && refusal !== null) throw new SettingsRefusal(refusal);
    this.config = next;
    await afterSave?.();
  }
}

/** Builds the client. The app holds one for the session and reads snapshots from it. */
export function createMcpClient(options: McpClientOptions): McpClient {
  return new McpClientImpl(options);
}

/**
 * The transport of a client this module made, for `mcp.invoke` at composition. Any other object is refused, so a
 * call always goes to the wire that holds the pins for its server.
 */
export function createMcpTransport(client: McpClient): McpTransport {
  if (!(client instanceof McpClientImpl)) throw new TypeError('createMcpTransport takes a client made by createMcpClient');
  return {
    callTool: (serverKey, toolName, args, options) => client.callWire(serverKey, toolName, args, options),
    relist: (serverKey) => client.refresh(serverKey),
    readResource: (serverKey, uri, options) => client.readWire(serverKey, uri, options),
    readPrompt: (serverKey, name, args, options) => client.readPromptWire(serverKey, name, args, options),
    refreshCatalog: (serverKey) => client.refreshCatalog(serverKey),
  };
}

function freshRuntime(key: string): ServerRuntime {
  return {
    health: { key, state: 'configured', detail: NOT_CONNECTED },
    wire: undefined,
    listing: undefined,
    catalog: undefined,
    pending: undefined,
    catalogPending: undefined,
    generation: 0,
  };
}

/** Whether the arguments are an object of declared string arguments that carries every required one. */
function promptArgumentsFit(declared: readonly { readonly name: string; readonly required: boolean }[], args: Record<string, string>): boolean {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return false;
  const names = new Set(declared.map((argument) => argument.name));
  if (Object.entries(args).some(([key, value]) => !names.has(key) || typeof value !== 'string')) return false;
  return !declared.some((argument) => {
    const value = args[argument.name];
    return argument.required && (!Object.hasOwn(args, argument.name) || typeof value !== 'string' || value.trim() === '');
  });
}

/** Whether `prompts/get` answered with text messages from the user or the assistant only. */
function isTextPromptResult(result: WirePromptResult): boolean {
  if (result === null || typeof result !== 'object' || !Array.isArray(result.messages)) return false;
  if (result.description !== undefined && typeof result.description !== 'string') return false;
  return result.messages.every((message) =>
    message !== null && typeof message === 'object' && (message.role === 'user' || message.role === 'assistant') &&
    message.content !== null && typeof message.content === 'object' && 'type' in message.content && message.content.type === 'text' &&
    'text' in message.content && typeof message.content.text === 'string');
}

class SettingsRefusal extends Error {}
