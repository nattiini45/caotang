/**
 * The MCP client's public shapes — [extensibility.md §3.2–§3.5](../../../docs/architecture/extensibility.md): the snapshots the app reads,
 * the settings operations of §8, and the transport `mcp.invoke` and `mcp.readResource` hold.
 */

import type { FetchLike } from '@modelcontextprotocol/client';
import type { Result } from '@caotang/bus';

import type { McpAuth, McpHttpServerConfig, McpServerConfig, McpSettings, ToolPin } from './config.js';
import type { StdioHost } from './stdio-port.js';
import type { ElicitationAnswer, ElicitationAsk } from './elicitation.js';
import type { ConnectionHealth } from './health.js';
import type { PinState } from './pins.js';
import type { WireProgress } from './progress.js';
import type { EffectiveRisk } from './risk.js';
import type { WireAnnotations, WireFactory, WirePromptResult, WireResourceContents } from './wire.js';

/** §3.3: `tools/list` times out after 10 s. */
export const LIST_TIMEOUT_MS = 10_000;

/** §3.3 and A8: a tool call times out after 120 s without a word from the server. A progress report starts the 120 s again. */
export const CALL_TIMEOUT_MS = 120_000;

/** §3.3 and A8: the longest any one tool call may run, 10 minutes, however much progress the server reports. */
export const CALL_MAX_TOTAL_MS = 600_000;

export type HealthState = ConnectionHealth['kind'];

export type McpServerHealth = {
  [K in HealthState]: { readonly key: string; readonly state: K } & Omit<Extract<ConnectionHealth, { kind: K }>, 'kind'>;
}[HealthState];

/** §3.5's descriptor. The description and the schema are the server's text, verbatim: untrusted, and never rewritten. */
export interface ExternalToolDescriptor {
  /** `mcp__<serverKey>__<alias>`: the name the model is given. The alias is the tool's own name when the model's rule takes it (alias.ts). */
  readonly qualifiedName: string;
  readonly serverKey: string;
  readonly serverName: string;
  readonly toolName: string;
  readonly description: string;
  readonly inputSchema: unknown;
  /** The JSON Schema of the tool's `structuredContent`, verbatim, when the server declares one. It is pinned with the rest. */
  readonly outputSchema?: unknown;
  readonly annotations?: WireAnnotations;
  /** The hash of the listing as the server advertises it now. */
  readonly candidateHash: string;
  /** The pin the person reviewed, if any. */
  readonly pin?: ToolPin;
  readonly pinState: PinState;
  readonly enabled: boolean;
  readonly effectiveRisk: EffectiveRisk;
  /** §3.5: the full schema enters the model's context only after `tool.search`. */
  readonly deferred: true;
}

/**
 * A resource or a resource template a server lists (§3.5). A template is pinned and a plain resource is not: its `pinState` is
 * `verified` because there is nothing to verify, and its contents are data.
 */
export interface ExternalResourceDescriptor {
  readonly serverKey: string;
  readonly serverName: string;
  /** The resource's URI, or the template with `template: true`. A URI is a name for the server to resolve, never an address Caotang fetches. */
  readonly uri: string;
  readonly template: boolean;
  readonly name: string;
  readonly description: string;
  readonly mimeType?: string;
  readonly pinState: PinState;
}

export interface PromptArgumentDescriptor {
  readonly name: string;
  readonly description: string;
  readonly required: boolean;
}

/** A prompt a server lists. Its text and arguments are untrusted. */
export interface ExternalPromptDescriptor {
  readonly serverKey: string;
  readonly serverName: string;
  readonly name: string;
  readonly description: string;
  readonly arguments: readonly PromptArgumentDescriptor[];
  readonly candidateHash: string;
  readonly connectionGeneration: number;
  readonly pinState: PinState;
}

/** Why a part of a server's catalog is missing. Absent for a part that was listed, and for one the server does not offer. */
export interface CatalogStatus {
  readonly resourcesUnavailable?: string;
  readonly promptsUnavailable?: string;
  /** True when a list was longer than `CATALOG_LIMIT` and only the first part is kept. */
  readonly cut: boolean;
}

/** What `tool.search` may find: the tools of healthy, enabled servers, and a note for each server it skipped. */
export interface IndexedTools {
  readonly tools: readonly ExternalToolDescriptor[];
  readonly notes: readonly string[];
}

export interface ReviewTool {
  readonly qualifiedName: string;
  readonly toolName: string;
  readonly status: PinState;
  readonly description: string;
  readonly inputSchema: unknown;
  readonly outputSchema?: unknown;
  readonly annotations?: WireAnnotations;
  readonly candidateHash: string;
  readonly previousHash?: string;
  readonly enabled: boolean;
}

export interface ReviewPrompt {
  readonly name: string;
  readonly status: PinState;
  readonly description: string;
  readonly arguments: readonly PromptArgumentDescriptor[];
}

export interface ReviewTemplate {
  readonly uriTemplate: string;
  readonly name: string;
  readonly status: PinState;
  readonly description: string;
  readonly mimeType?: string;
}

/** §3.4's review card, as data. The UI renders every description in full (§4 rule 4). */
export interface ReviewCard {
  readonly serverKey: string;
  readonly serverName: string;
  /** `changed` also when only a prompt or a resource template is new, changed or gone: those wait for a review as well, though they do not hold the tools. */
  readonly kind: 'first-connect' | 'changed' | 'current';
  /** The approval must carry this back. A listing that changed since the card was built will not match it. */
  readonly fingerprint: string;
  readonly tools: readonly ReviewTool[];
  readonly removed: readonly { readonly qualifiedName: string; readonly toolName: string; readonly previousHash: string }[];
  /** The server's prompts and resource templates, in full (§3.5). Empty for a server that lists none. */
  readonly prompts: readonly ReviewPrompt[];
  readonly resourceTemplates: readonly ReviewTemplate[];
  readonly removedPrompts: readonly string[];
  readonly removedTemplates: readonly string[];
}

/** A successful call's result, verbatim, and not yet trusted. */
export interface McpToolResult {
  readonly content: readonly unknown[];
  /** The structured result, untrusted. When the tool declares an `outputSchema` and the call did not fail, `mcp.invoke` checks it. */
  readonly structuredContent?: unknown;
  readonly isError: boolean;
}

export interface McpClientOptions {
  /** The persisted MCP slice, as loaded. The client works on its own copy. */
  readonly settings: McpSettings;
  /** The transport. Defaults to the SDK's Streamable HTTP wire; evals inject a scripted one. */
  readonly wire?: WireFactory;
  /** The vault's bearer lookup. Absent means no token is ever available, and bearer servers stay `configured`. */
  readonly resolveBearer?: (tokenRef: string) => Promise<string | undefined>;
  /** The fetch the default wire uses. Defaults to the platform's. */
  readonly fetch?: FetchLike;
  /**
   * The desktop shell's stdio port: the native approval dialog and the process it starts. Absent in a browser build
   * (and the headless CLI), where a stdio server is refused with a clear message (`STDIO_DESKTOP_ONLY`).
   */
  readonly stdio?: StdioHost;
  /** The CORS probe. Defaults to a no-cors request to the same URL. */
  readonly probe?: (url: string) => Promise<boolean>;
  /**
   * The host's input card for a server's mid-call question (elicitation). Absent, the client declares no elicitation capability, so
   * a server never asks. The answer is the writer's own; nothing in the client answers a question itself.
   */
  readonly elicit?: (ask: ElicitationAsk, signal: AbortSignal) => Promise<ElicitationAnswer>;
  /** ISO timestamps for pins. Defaults to the clock. */
  readonly now?: () => string;
  /** Mints a server key that is not in the given set. Defaults to a random one. */
  readonly newKey?: (taken: ReadonlySet<string>) => string;
  readonly listTimeoutMs?: number;
  /** The idle limit of a call: how long the server may say nothing. A progress report starts it again. Defaults to {@link CALL_TIMEOUT_MS}. */
  readonly callTimeoutMs?: number;
  /** The wall-clock cap of a call, which progress does not extend. Defaults to {@link CALL_MAX_TOTAL_MS}. */
  readonly callMaxTotalMs?: number;
  /** Called with the proposed whole slice; an awaited refusal leaves the configuration unpublished. */
  readonly onChange?: (settings: McpSettings) => void | Promise<string | null>;
  /**
   * Called with the reference of a bearer token that a change dropped or a removal left unnamed, so the vault can take it out. The
   * client awaits it, so a vault that cannot be written is the caller's to see, and not a rejection that vanishes.
   */
  readonly onTokenDropped?: (tokenRef: string) => void | Promise<void>;
}

export interface McpClient {
  settings(): McpSettings;
  setMasterEnabled(on: boolean): Promise<void>;
  health(): McpServerHealth[];
  onHealthChange(listener: (health: McpServerHealth) => void): () => void;
  onToolListChanged(listener: (serverKey: string) => void): () => void;
  connect(key: string): Promise<McpServerHealth>;
  connectAll(): Promise<McpServerHealth[]>;
  refresh(key: string): Promise<McpServerHealth>;
  disconnect(key: string): Promise<void>;
  close(): Promise<void>;
  listTools(key: string): ExternalToolDescriptor[];
  describe(serverKey: string, toolName: string): ExternalToolDescriptor | undefined;
  serverFor(serverKey: string): McpServerConfig | undefined;
  healthOf(serverKey: string): McpServerHealth | undefined;
  indexedTools(): IndexedTools;
  /** The resources and resource templates the server last listed. Read-only: reading one is `mcp.readResource`'s, and the writer's. */
  listResources(key: string): ExternalResourceDescriptor[];
  /** The prompts the server last listed. */
  listPrompts(key: string): ExternalPromptDescriptor[];
  /** Why a list is missing, if it is. */
  catalogStatus(key: string): CatalogStatus;
  /**
   * Lists resources, templates and prompts again, for a picker that has just opened. The wire keeps a list for the server's own `ttlMs`,
   * so a second call within it asks nothing. A failure is reported in {@link catalogStatus} and never demotes the server's tools.
   */
  refreshCatalog(key: string): Promise<void>;
  review(key: string): ReviewCard | undefined;
  approveReview(key: string, fingerprint: string): Promise<Result<McpServerHealth, string>>;
  setTrustReads(key: string, value: boolean): Promise<Result<McpServerConfig, string>>;
  setToolEnabled(key: string, toolName: string, enabled: boolean): Promise<Result<McpServerConfig, string>>;
  addServer(input: AddServerInput): Promise<Result<McpServerConfig, string>>;
  /**
   * Changes one server. The result says whether the change was refused. The promise rejects when the change was made and written but
   * the credential it dropped could not be handed back to the vault.
   */
  updateServer(key: string, patch: UpdateServerPatch, expected?: Pick<McpHttpServerConfig, 'url' | 'auth'>): Promise<Result<McpServerConfig, string>>;
  /** Removes one server, its tools and its token. The promise rejects when the token could not be handed back to the vault. */
  removeServer(key: string): Promise<void>;
}

/**
 * What a server is added with. `enabledTools` is the tool selection an import carried, stored before the first connect (§8, D15), so
 * it survives a reload and applies when the listing arrives. A stdio server is added only where a stdio host exists (the desktop app)
 * and only with an auth of `none`; its command is approved in the native dialog by the app before it is added.
 */
export type AddServerInput =
  | {
      readonly name: string;
      readonly transport?: 'http';
      readonly url: string;
      readonly auth: McpAuth;
      readonly enabledTools?: readonly string[];
      readonly enabled?: boolean;
    }
  | {
      readonly name: string;
      readonly transport: 'stdio';
      /** A key the caller minted before the native approval, so the saved approval binds to this server's own key. */
      readonly key?: string;
      readonly command: string;
      readonly args?: readonly string[];
      readonly env?: Readonly<Record<string, string>>;
      readonly cwd?: string;
      readonly enabledTools?: readonly string[];
      readonly enabled?: boolean;
    };

/** The fields an edit may change. Every field is optional; an absent one is left as it is. */
export interface UpdateServerPatch {
  readonly name?: string;
  readonly url?: string;
  readonly auth?: McpAuth;
  readonly enabled?: boolean;
  readonly enabledTools?: readonly string[];
}

/** What a caller may hand a call: the signal that ends it, and where the server's progress reports go. */
export interface McpCallOptions {
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: WireProgress) => void;
}

/**
 * The one way to make a tool call: a single `tools/call`, with the 120 s idle limit and the 10 minute cap, and no retry. It is not on
 * {@link McpClient}, so the state surface a model or a panel reads cannot make a call (§4 rule 2). `createMcpTransport` builds it,
 * and only `mcp.invoke` holds it. The transport also checks what the client owns: the tool must be listed with a verified pin.
 */
export interface McpTransport {
  callTool(serverKey: string, toolName: string, args: Record<string, unknown>, options?: McpCallOptions): Promise<McpToolResult>;
  /**
   * Lists the server again, bounded by the list timeout, so a call is checked against what the server advertises at the moment it is
   * made. It never rejects: a failed listing demotes the server, and the caller's recheck refuses the call.
   */
  relist(serverKey: string): Promise<McpServerHealth>;
  /** One `resources/read`, with the 120 s call limit. Held by `mcp.readResource` and nowhere else. A failure is thrown as an `McpFailure`. */
  readResource(serverKey: string, uri: string, options?: { readonly signal?: AbortSignal }): Promise<readonly WireResourceContents[]>;
  /** Writer-only caller: reads a currently reviewed prompt, preserving its messages and roles. */
  readPrompt(serverKey: string, name: string, args: Record<string, string>, options?: { readonly signal?: AbortSignal }): Promise<WirePromptResult>;
  /** Lists resources, templates and prompts again (the picker's refresh). It never rejects. */
  refreshCatalog(serverKey: string): Promise<void>;
}
