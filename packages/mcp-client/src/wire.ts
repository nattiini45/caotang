/**
 * The transport seam, and the one real transport behind it — [extensibility.md §3.3](../../../docs/architecture/extensibility.md).
 *
 * **Streamable HTTP only.** The revision is negotiated with the SDK's `auto` mode (§3.3, §12 D17,
 * as amended). The SDK sends `server/discover` first. A server that offers
 * 2026-07-28 answers with its discovery result, and the requests then go out with no `initialize`
 * and no session header. A 2025-era server answers that probe with a JSON-RPC "method not found",
 * which the SDK reads as a legacy server, so it is connected through the plain `initialize`
 * handshake it knows. The list is requested with `cacheMode: 'refresh'`, because the SDK otherwise
 * serves a cached list and a changed tool would go unnoticed.
 *
 * The seam ({@link McpWire}) is what the client talks to. The SDK wire is one implementation;
 * `mock.ts` is another, scripted for evals. The client never imports the SDK directly, so every
 * behaviour above the seam is testable without a socket. This file is the only one that holds the
 * SDK at runtime, and `lazy-wire.ts` loads it on first use, so the app's first download does not
 * carry it.
 *
 * **Failures leave this file as {@link WireError}s**, classified by kind. The kind decides
 * what the person is told: a network failure and a CORS refusal look the same to `fetch`, so the
 * wrapper probes the same URL with a no-cors request. A reachable server that refuses the browser
 * is a CORS refusal, and §3.3 names it as one.
 */

import {
  Client,
  ProtocolError,
  ProtocolErrorCode,
  SdkError,
  SdkErrorCode,
  SdkHttpError,
  StreamableHTTPClientTransport,
  UnauthorizedError,
  UnsupportedProtocolVersionError,
  type FetchLike,
  type jsonSchemaValidator as SchemaValidatorProvider,
  type Transport as SdkTransport,
} from '@modelcontextprotocol/client';

import { messageOf } from '@caotang/ids';

import { boundedResponse, MAX_ANSWER_BYTES, sizeRefusalOf } from './bounded-response.js';
import { checkAsk, type ElicitationAnswer, type ElicitationAsk } from './elicitation.js';
import { egressAllowed } from './egress.js';
import type { McpServerConfig } from './config.js';
import { cleanProgress, type WireProgress } from './progress.js';
import { STDIO_DESKTOP_ONLY, type StdioChannel, type StdioHost } from './stdio-port.js';
import { CLIENT_NAME, CLIENT_VERSION, WireError, type WireErrorKind } from './wire-error.js';

export { CLIENT_NAME, CLIENT_VERSION, MODERN_REVISION, WireError, WireLoadError, corsProbe, type WireErrorKind } from './wire-error.js';
export type { WireProgress } from './progress.js';

/** The start of the SDK's message when the server's `initialize` answer names a revision the client does not offer. */
const UNSUPPORTED_SERVER_REVISION = "Server's protocol version is not supported";

/**
 * The SDK client checks a result's `structuredContent` against the tool's `outputSchema` and throws before a caller sees the result, which
 * would report a call that already ran as one that failed. The check is `mcp.invoke`'s instead (invoke.ts), with the paths listed and the
 * effect named, so the SDK is given a validator that compiles nothing: with no compiled validator it checks nothing.
 */
const NO_OUTPUT_CHECK = { getValidator: () => undefined } as unknown as SchemaValidatorProvider;

/** A tool as a server advertises it. Verbatim: the description and the schema are the server's own text. */
export interface WireTool {
  readonly name: string;
  readonly description?: string;
  readonly inputSchema?: unknown;
  /** The JSON Schema of the tool's `structuredContent`, verbatim, when the server declares one. Untrusted like the rest of the listing. */
  readonly outputSchema?: unknown;
  readonly annotations?: WireAnnotations;
}

/** The self-declared hints. They inform nothing by themselves (§7: attacker-controlled text). */
export interface WireAnnotations {
  readonly readOnlyHint?: boolean;
  readonly destructiveHint?: boolean;
  readonly idempotentHint?: boolean;
  readonly openWorldHint?: boolean;
}

/** A resource as a server lists it. Verbatim: the name and the description are the server's own text. */
export interface WireResource {
  readonly uri: string;
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly mimeType?: string;
  readonly size?: number;
}

/** A resource template as a server lists it: an RFC 6570 URI template, and the text that describes it. */
export interface WireResourceTemplate {
  readonly uriTemplate: string;
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly mimeType?: string;
}

/** One piece of a resource's contents: text, or a blob, which the client refuses (extensibility §4). */
export type WireResourceContents =
  | { readonly uri: string; readonly mimeType?: string; readonly text: string }
  | { readonly uri: string; readonly mimeType?: string; readonly blob: string };

export interface WireResourceListing {
  readonly resources: readonly WireResource[];
  readonly templates: readonly WireResourceTemplate[];
}

export interface WirePromptArgument {
  readonly name: string;
  readonly description?: string;
  readonly required?: boolean;
}

/** A prompt as a server lists it. Verbatim, like a tool. */
export interface WirePrompt {
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly arguments?: readonly WirePromptArgument[];
}

/** What `prompts/get` returned: the messages, verbatim. Nothing in this package sends them anywhere. */
export interface WirePromptResult {
  readonly description?: string;
  readonly messages: readonly { readonly role: 'user' | 'assistant'; readonly content: unknown }[];
}

/** What the server says it offers beyond tools. A feature it does not advertise is never asked for. */
export interface WireCapabilities {
  readonly resources: boolean;
  readonly prompts: boolean;
  readonly completions: boolean;
}

/** What a completion is asked about: a prompt's argument, or a resource template's variable. */
export type WireCompletionRef = { readonly type: 'ref/prompt'; readonly name: string } | { readonly type: 'ref/resource'; readonly uri: string };

/** A call's result: the content blocks verbatim, and whether the tool reported an error. */
export interface WireCallResult {
  readonly content: readonly unknown[];
  readonly isError?: boolean;
  /** The structured result, verbatim and untrusted. Any JSON value: a 2026-07-28 server may send a non-object. */
  readonly structuredContent?: unknown;
}

export interface WireOptions {
  /** How long a request may go without an answer. For a call it is the idle limit: a progress report from the server starts it again. */
  readonly timeoutMs: number;
  /** A call's wall-clock cap, which progress does not extend. Absent, a call has none beyond the idle limit. */
  readonly maxTotalMs?: number;
  readonly signal?: AbortSignal;
  readonly cacheMode?: 'refresh';
  /** Told of each progress report on a call, cleaned (see progress.ts). A wire that has no progress to report never calls it. */
  readonly onProgress?: (progress: WireProgress) => void;
}

/** One server's connection. Operations are sequential per server; the client never overlaps two calls on one wire. */
export interface McpWire {
  listTools(options: WireOptions): Promise<readonly WireTool[]>;
  callTool(name: string, args: Record<string, unknown>, options: WireOptions): Promise<WireCallResult>;
  /** What the server advertises beyond tools. The client asks for resources and prompts only when this says they exist. */
  capabilities(options: WireOptions): Promise<WireCapabilities>;
  listResources(options: WireOptions): Promise<WireResourceListing>;
  readResource(uri: string, options: WireOptions): Promise<readonly WireResourceContents[]>;
  listPrompts(options: WireOptions): Promise<readonly WirePrompt[]>;
  getPrompt(name: string, args: Record<string, string>, options: WireOptions): Promise<WirePromptResult>;
  /** Suggestions for one argument of a prompt or template variable; absent on a wire that cannot ask. */
  complete?(ref: WireCompletionRef, argument: { readonly name: string; readonly value: string }, options: WireOptions): Promise<readonly string[]>;
  close(): Promise<void>;
}

/** What a wire needs from the app: the vault's bearer lookup, a fetch, and the CORS probe. */
export interface WireDeps {
  readonly resolveBearer: (tokenRef: string) => Promise<string | undefined>;
  readonly fetch: FetchLike;
  readonly probe: (url: string) => Promise<boolean>;
  /**
   * The app's input card, called when a server asks the writer for input mid-call. Absent — the headless CLI,
   * evals that do not script one — the client declares no elicitation capability, so a server never asks.
   * The answer is whatever the writer chose; nothing else may answer it.
   */
  readonly elicit?: (ask: ElicitationAsk, signal: AbortSignal) => Promise<ElicitationAnswer>;
  /** The desktop shell's stdio port. Absent, a stdio server is refused with a clear message (STDIO_DESKTOP_ONLY). */
  readonly stdio?: StdioHost;
  /**
   * Told when a connection opened by this wire ends while it is still the live connection the client holds (a local
   * server that exited on its own): the client demotes the matching wire and clears its cached tools. Intentional
   * closes and connections already superseded are not reported.
   */
  readonly onUnexpectedClose?: (wire: McpWire, serverKey: string, detail: string) => void;
}

export type WireFactory = (server: McpServerConfig, deps: WireDeps) => McpWire;

type Feature = 'tools' | 'resources' | 'prompts' | 'completions';

/** The SDK-backed wire for one server. It opens its connection on first use. */
class StreamableHttpWire implements McpWire {
  private readonly server: McpServerConfig;
  private readonly deps: WireDeps;
  private client: Client | undefined;
  /** Set by the fetch wrapper just before a network failure surfaces, so the classifier can tell CORS from a dead host. */
  private networkFailure: 'network' | 'cors' | undefined;
  /** Set when an answer was refused for its size, so the refusal is told even when the SDK reported it as a broken connection. */
  private sizeRefusal: WireError | undefined;
  /** Set when a local-process (stdio) server stopped or could not start, so the failure is told as a local one. */
  private localFailure: string | undefined;
  /** Stops hearing from the stdio channel the current connection holds. */
  private stopChannel: (() => void) | undefined;
  /** True once close() has begun: the transport teardown that follows is intentional, never an unexpected exit. */
  private closing = false;
  /** A stdio wire ends in close() for good: catalog work or a late request never reopens it, a reconnect uses a fresh wire. */
  private disposed = false;
  /** Moves on at every teardown. A connection that started under an earlier value belongs to a closed wire. */
  private generation = 0;
  /** The stdio channel of a connection still being initialised, so a close during the handshake can end it. */
  private pendingStdio: StdioChannel | undefined;

  constructor(server: McpServerConfig, deps: WireDeps) {
    this.server = server;
    this.deps = deps;
  }

  async listTools(options: WireOptions): Promise<readonly WireTool[]> {
    return this.request(options, 'tools', async (client) => {
      const listed = await client.listTools(undefined, { cacheMode: 'refresh', ...sdkOptions(options) });
      return listed.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
        ...(tool.outputSchema === undefined ? {} : { outputSchema: tool.outputSchema }),
        annotations: tool.annotations === undefined ? undefined : {
          readOnlyHint: tool.annotations.readOnlyHint,
          destructiveHint: tool.annotations.destructiveHint,
          idempotentHint: tool.annotations.idempotentHint,
          openWorldHint: tool.annotations.openWorldHint,
        },
      }));
    });
  }

  async callTool(name: string, args: Record<string, unknown>, options: WireOptions): Promise<WireCallResult> {
    this.networkFailure = undefined;
    this.sizeRefusal = undefined;
    const wall = wallClock(options.signal, options.maxTotalMs);
    try {
      const client = await this.open(options.timeoutMs, wall.signal);
      // The SDK sends a progress token when `onprogress` is set, and starts the idle timer again on each report. Its own total cap is
      // only read when a report arrives, so the wall clock above is the one that ends a call exactly at the cap; this one backs it up.
      const result = await client.callTool(
        { name, arguments: args },
        {
          timeout: options.timeoutMs,
          signal: wall.signal,
          resetTimeoutOnProgress: true,
          ...(options.maxTotalMs === undefined ? {} : { maxTotalTimeout: options.maxTotalMs }),
          onprogress: (raw) => {
            const report = cleanProgress(raw);
            if (report === undefined) return;
            try {
              options.onProgress?.(report);
            } catch {
              // A listener's failure is not the call's.
            }
          },
        },
      );
      return {
        content: result.content,
        isError: result.isError === true,
        ...(result.structuredContent === undefined ? {} : { structuredContent: result.structuredContent }),
      };
    } catch (error) {
      throw this.classify(error, options.signal, 'tools', wall.fired());
    } finally {
      wall.stop();
    }
  }

  async capabilities(options: WireOptions): Promise<WireCapabilities> {
    return this.request(options, 'tools', (client) => {
      const advertised = client.getServerCapabilities();
      return Promise.resolve({
        resources: advertised?.resources !== undefined,
        prompts: advertised?.prompts !== undefined,
        completions: advertised?.completions !== undefined,
      });
    });
  }

  async listResources(options: WireOptions): Promise<WireResourceListing> {
    return this.request(options, 'resources', async (client) => {
      // Without `cacheMode: 'refresh'`: the SDK keeps a list for the server's own `ttlMs`, which is what a picker opened twice in a row should do.
      const listed = await client.listResources(undefined, sdkOptions(options));
      const templates = await client.listResourceTemplates(undefined, sdkOptions(options));
      return {
        resources: listed.resources.map((resource) => ({
          uri: resource.uri,
          name: resource.name,
          title: resource.title,
          description: resource.description,
          mimeType: resource.mimeType,
          size: resource.size,
        })),
        templates: templates.resourceTemplates.map((template) => ({
          uriTemplate: template.uriTemplate,
          name: template.name,
          title: template.title,
          description: template.description,
          mimeType: template.mimeType,
        })),
      };
    });
  }

  async readResource(uri: string, options: WireOptions): Promise<readonly WireResourceContents[]> {
    return this.request(options, 'resources', async (client) => {
      const read = await client.readResource({ uri }, sdkOptions(options));
      return read.contents.map((content): WireResourceContents => {
        if ('text' in content && typeof content.text === 'string') return { uri: content.uri, mimeType: content.mimeType, text: content.text };
        return { uri: content.uri, mimeType: content.mimeType, blob: 'blob' in content && typeof content.blob === 'string' ? content.blob : '' };
      });
    });
  }

  async listPrompts(options: WireOptions): Promise<readonly WirePrompt[]> {
    return this.request(options, 'prompts', async (client) => {
      const listed = await client.listPrompts(undefined, { ...sdkOptions(options), cacheMode: options.cacheMode });
      return listed.prompts.map((prompt) => ({
        name: prompt.name,
        title: prompt.title,
        description: prompt.description,
        arguments: prompt.arguments?.map((argument) => ({ name: argument.name, description: argument.description, required: argument.required })),
      }));
    });
  }

  async getPrompt(name: string, args: Record<string, string>, options: WireOptions): Promise<WirePromptResult> {
    return this.request(options, 'prompts', async (client) => {
      const got = await client.getPrompt({ name, arguments: args }, sdkOptions(options));
      return { description: got.description, messages: got.messages.map((message) => ({ role: message.role, content: message.content })) };
    });
  }

  async complete(ref: WireCompletionRef, argument: { readonly name: string; readonly value: string }, options: WireOptions): Promise<readonly string[]> {
    return this.request(options, 'completions', async (client) => {
      const done = await client.complete({ ref, argument }, sdkOptions(options));
      return done.completion.values;
    });
  }

  async close(): Promise<void> {
    // Mark the wire closed before any teardown starts, so a connection that is still starting cannot install itself
    // and a channel that arrives after this point is closed instead of kept running. A stdio wire that is closed is
    // disposed for good: the client discards it and makes a fresh wire for a deliberate reconnect, so a request that
    // outlives the teardown (a catalog list, say) can never start a second process through it.
    this.closing = true;
    if (this.server.transport === 'stdio') this.disposed = true;
    this.generation += 1;
    const client = this.client;
    this.client = undefined;
    const pending = this.pendingStdio;
    this.pendingStdio = undefined;
    const stop = this.stopChannel;
    this.stopChannel = undefined;
    try {
      // The listeners stay until the transport is closed: the channel's close reaches the SDK as the transport's
      // `onclose` (so pending requests reject now rather than at their timeout), while the wire's closing flag keeps
      // it from being reported as an unexpected exit.
      if (client !== undefined) await client.close();
    } finally {
      if (pending !== undefined) await pending.close().catch(() => undefined);
      stop?.();
    }
  }

  /**
   * One request on the open connection, with the failure classified. `what` says which feature the request is for, to read a not-found
   * right; a feature beyond tools that the server did not advertise is never asked for, so the wire refuses before anything is sent.
   */
  private async request<T>(options: WireOptions, what: Feature, run: (client: Client) => Promise<T>): Promise<T> {
    this.networkFailure = undefined;
    this.sizeRefusal = undefined;
    try {
      const client = await this.open(options.timeoutMs, options.signal);
      if (what !== 'tools' && client.getServerCapabilities()?.[what] === undefined) {
        throw new WireError('protocol', `the server does not advertise ${what}, so Caotang did not ask for them`);
      }
      return await run(client);
    } catch (error) {
      throw this.classify(error, options.signal, what);
    }
  }

  private async open(timeoutMs: number, signal?: AbortSignal): Promise<Client> {
    if (this.client !== undefined) return this.client;
    if (this.server.transport === 'stdio' && this.disposed) {
      throw new WireError('local', 'the connection was closed while the local tool server was starting');
    }
    const generation = this.generation;
    this.closing = false;
    // `auto`, not a pin: a pin refuses every 2025-era server (D17's amendment). The probe is the same either way.
    const client = new Client(
      { name: CLIENT_NAME, version: CLIENT_VERSION },
      {
        versionNegotiation: { mode: 'auto' },
        jsonSchemaValidator: NO_OUTPUT_CHECK,
        // The capability is declared only when the app can answer: a headless host never declares it, so a
        // server never asks it for input (elicitation is never auto-answered, §4).
        ...(this.deps.elicit === undefined ? {} : { capabilities: { elicitation: { form: {}, url: {} } } }),
      },
    );
    let transport: SdkTransport;
    let channel: StdioChannel | undefined;
    if (this.server.transport === 'stdio') {
      const opened = await this.stdioTransport(generation);
      transport = opened.transport;
      channel = opened.channel;
      this.pendingStdio = channel;
    } else {
      this.localFailure = undefined;
      const auth = this.server.auth;
      transport = new StreamableHTTPClientTransport(new URL(this.server.url), {
        ...(auth.kind === 'bearer' ? { authProvider: { token: () => this.deps.resolveBearer(auth.tokenRef) } } : {}),
        fetch: this.fetchFor(),
        redirectPolicy: 'same-origin',
      });
    }
    try {
      await client.connect(transport, { timeout: timeoutMs, ...(signal === undefined ? {} : { signal }) });
    } catch (error) {
      // This attempt is over: ignore the transport's close, and make sure a channel that is still open ends here.
      this.generation += 1;
      this.closing = true;
      this.pendingStdio = undefined;
      this.stopChannel?.();
      this.stopChannel = undefined;
      await client.close().catch(() => undefined);
      if (channel !== undefined) await channel.close().catch(() => undefined);
      throw error;
    }
    if (this.closing || this.generation !== generation) {
      // A teardown (disabling tools, disconnect, removal) or a replacement happened while the handshake ran. This
      // connection belongs to a wire that is no longer anyone's: close it, install nothing, keep no tool list.
      this.closing = true;
      this.generation += 1;
      this.pendingStdio = undefined;
      this.stopChannel?.();
      this.stopChannel = undefined;
      await client.close().catch(() => undefined);
      if (channel !== undefined) await channel.close().catch(() => undefined);
      throw new WireError('local', 'the connection was closed while the local tool server was starting');
    }
    this.pendingStdio = undefined;
    if (this.deps.elicit !== undefined) this.answerElicitation(client);
    this.client = client;
    return client;
  }

  /**
   * The transport of a local-process server: the desktop shell spawns the command, and this side reads and writes JSON-RPC
   * messages over the channel the shell returns. Approval in the native dialog and the process's life stay with the shell;
   * nothing here names a URL, so no egress entry and no fetch is involved.
   */
  private async stdioTransport(generation: number): Promise<{ readonly transport: SdkTransport; readonly channel: StdioChannel }> {
    const server = this.server;
    if (server.transport !== 'stdio') throw new Error('stdioTransport is for a stdio server only');
    const stdio = this.deps.stdio;
    if (stdio === undefined) throw new WireError('local', STDIO_DESKTOP_ONLY);
    let channel: StdioChannel;
    try {
      channel = await stdio.connect({
        serverKey: server.key,
        command: server.command,
        args: server.args ?? [],
        env: server.env ?? {},
        ...(server.cwd === undefined ? {} : { cwd: server.cwd }),
      });
    } catch (error) {
      throw new WireError('local', messageOf(error));
    }
    if (this.closing || this.generation !== generation) {
      // The wire was closed or replaced while the shell was starting the program: end it at once, never keep it running.
      await channel.close().catch(() => undefined);
      throw new WireError('local', 'the connection was closed while the local tool server was starting');
    }
    this.localFailure = undefined;
    const markFailed = (detail: string): void => { this.localFailure = detail; };
    const bridge = {
      onmessage: undefined as ((message: unknown) => void) | undefined,
      onclose: undefined as (() => void) | undefined,
      onerror: undefined as ((error: Error) => void) | undefined,
      // The shell has already spawned the program; there is nothing to start here.
      async start(): Promise<void> {},
      async send(message: unknown): Promise<void> {
        try {
          await channel.send(message);
        } catch (error) {
          markFailed(messageOf(error));
          throw error;
        }
      },
      async close(): Promise<void> {
        await channel.close();
      },
    };
    const offMessage = channel.onMessage((message) => {
      if (this.closing || this.generation !== generation) return;
      bridge.onmessage?.(message);
    });
    const offClose = channel.onClose(({ detail }) => {
      // The transport always hears that it closed, so the SDK rejects pending requests at once. Only a live connection
      // that ends on its own is reported to the client, which demotes this wire and clears its tool list; an intentional
      // close or a superseded connection says nothing to the client.
      this.localFailure = detail ?? 'the local tool server stopped';
      bridge.onclose?.();
      if (this.closing || this.generation !== generation) return;
      this.deps.onUnexpectedClose?.(this, server.key, this.localFailure);
    });
    const previous = this.stopChannel;
    this.stopChannel = () => {
      previous?.();
      offMessage();
      offClose();
    };
    return { transport: bridge as unknown as SdkTransport, channel };
  }

  /**
   * The one elicitation handler, serving both protocol eras: on 2026-07-28 the SDK fulfils an `input_required`
   * result through it and retries the call itself; on a 2025-era connection the server's request arrives on the
   * connection. The server key is the wire's own — the ask is checked and capped before the app ever sees it, and
   * a schema outside the spec's flat object, or one that reads like a credential, is declined without a card.
   */
  private answerElicitation(client: Client): void {
    const elicit = this.deps.elicit;
    if (elicit === undefined) return;
    const serverKey = this.server.key;
    client.setRequestHandler('elicitation/create', async (request, ctx) => {
      const checked = checkAsk(serverKey, this.server.name, (request as { params?: unknown }).params);
      if (!checked.ok) {
        // A malformed or credential-shaped ask is declined, never shown: the spec forbids it, and the writer
        // cannot judge what the card cannot render faithfully.
        return { action: 'decline' } as never;
      }
      try {
        const answer = await elicit(checked.ask, (ctx as { signal?: AbortSignal }).signal ?? new AbortController().signal);
        if (answer.action === 'accept') return { action: 'accept', content: answer.content } as never;
        return { action: answer.action } as never;
      } catch {
        // A card that failed closed is a cancel: the server is told the round ended, not left waiting.
        return { action: 'cancel' } as never;
      }
    });
  }

  /** Every request goes through here, and only to the server's own URL (§4 rule 6). A failure is probed before it is reported. */
  private fetchFor(): FetchLike {
    return async (input, init) => {
      const server = this.server;
      if (server.transport !== 'http') throw new WireError('local', 'a local-process server makes no network request');
      const target = typeof input === 'string' ? input : input.href;
      if (!egressAllowed(target, { providerEndpoints: [], mcpServerUrls: [server.url] })) {
        this.networkFailure = 'network';
        throw new TypeError(`request to ${target} is outside the connected server`);
      }
      try {
        return boundedResponse(await this.deps.fetch(input, init), MAX_ANSWER_BYTES, (error) => {
          this.sizeRefusal = error;
        });
      } catch (error) {
        // A refused answer is not a network failure: the server answered, and the answer was over
        // the budget. It stands as it is, and is never probed.
        if (error instanceof WireError) throw error;
        if (isAbort(error)) throw error;
        const reachable = await this.deps.probe(target).catch(() => false);
        this.networkFailure = reachable ? 'cors' : 'network';
        throw error;
      }
    };
  }

  private classify(
    error: unknown,
    signal: AbortSignal | undefined,
    what: Feature = 'tools',
    wallClockFired = false,
  ): WireError {
    if (error instanceof WireError) return error;
    // The call ran to its wall-clock cap. The writer's own abort wins when both happened.
    if (wallClockFired && signal?.aborted !== true) return new WireError('timeout', 'the call ran to its wall-clock limit', undefined, { limit: 'total' });
    // An answer refused for its size is this module's own refusal, and it is the kind the person
    // is told, however deeply the SDK wrapped it on the way out. A refusal inside an event stream
    // reaches the SDK as a broken connection, so the refusal that was recorded when it happened is
    // the one that is told.
    if (this.sizeRefusal !== undefined) return this.sizeRefusal;
    if (isAbort(error) || signal?.aborted === true) return new WireError('abort', 'the call was aborted');
    if (this.localFailure !== undefined) return new WireError('local', this.localFailure);
    // The SDK wraps a failed request in its own error (the version probe reports "Failed to fetch" as a
    // ProtocolError, for one). The fetch wrapper saw the real failure and recorded it, so that record wins.
    if (this.networkFailure !== undefined) return new WireError(this.networkFailure, messageOf(error));
    if (error instanceof SdkHttpError) {
      const status = error.status;
      if (status === 401 || status === 403) return new WireError('auth', `the server answered HTTP ${status}`, status);
      return new WireError('http', `the server answered HTTP ${status}`, status);
    }
    if (error instanceof UnauthorizedError) return new WireError('auth', 'the server answered HTTP 401');
    // A refusal the SDK wrapped is recognised by what it says, and told in its own words. It comes
    // after the status a server answered with: a status says why the call failed, and a sentence
    // in a message does not.
    const refusal = sizeRefusalOf(error);
    if (refusal !== undefined) return refusal;
    if (what !== 'tools' && isInputRequired(error)) {
      return new WireError('input-required', 'the server answered with input_required, which asks for more input than Caotang can give yet');
    }
    // A resource the server does not have: `-32002` before 2026-07-28 and `-32602` after it are one answer here.
    if (what === 'resources' && error instanceof ProtocolError && (error.code === ProtocolErrorCode.ResourceNotFound || error.code === ProtocolErrorCode.InvalidParams)) {
      return new WireError('not-found', error.message);
    }
    if (error instanceof SdkError) {
      if (error.code === SdkErrorCode.RequestTimeout) {
        // The SDK's own total cap carries the cap in its data; any other timeout is the idle limit.
        return new WireError('timeout', error.message, undefined, { limit: (error as { data?: { maxTotalTimeout?: unknown } }).data?.maxTotalTimeout === undefined ? 'idle' : 'total' });
      }
      // A failed probe (an unusable reply, or a close with no answer) is a protocol failure, as is any code not listed. A revision with no
      // common one is `UnsupportedProtocolVersionError`, classified below.
      return new WireError(SDK_ERROR_KIND.get(error.code) ?? 'protocol', error.message);
    }
    if (error instanceof UnsupportedProtocolVersionError) return new WireError('revision', error.message, undefined, { supported: revisionTokens(error.supported) });
    // The legacy handshake's own check, on the revision the server answered `initialize` with. The SDK throws a plain
    // Error for it (pinned SDK 2.3.1), so the message is what identifies it, and the message is where the revision is.
    if (error instanceof Error && error.message.startsWith(UNSUPPORTED_SERVER_REVISION)) {
      return new WireError('revision', error.message, undefined, { answered: answeredRevisionOf(error.message) });
    }
    if (error instanceof ProtocolError) return new WireError('protocol', error.message);
    if (error instanceof TypeError) return new WireError('network', error.message);
    return new WireError('protocol', messageOf(error));
  }
}

/** Whether the server answered `input_required`, however the SDK reported that it could not fulfil it. */
function isInputRequired(error: unknown): boolean {
  if (!(error instanceof SdkError)) return false;
  if (error.code === SdkErrorCode.InputRequiredRoundsExceeded) return true;
  // With no handler for the embedded request (this client declares none), the SDK cannot fulfil it and says so in these words.
  if (error.code === SdkErrorCode.CapabilityNotSupported && error.message.startsWith('Cannot fulfil input request')) return true;
  const data = (error as { data?: unknown }).data;
  return error.code === SdkErrorCode.UnsupportedResultType && typeof data === 'object' && data !== null && (data as { resultType?: unknown }).resultType === 'input_required';
}

/**
 * A signal that also fires at the call's wall-clock cap, and a way to tell which of the two did. The cap is exact here, not left to the
 * SDK, which reads its own only when the server next reports progress: a server that reports at 599 s would otherwise run to 719 s.
 */
function wallClock(
  signal: AbortSignal | undefined,
  maxTotalMs: number | undefined,
): { readonly signal: AbortSignal | undefined; fired(): boolean; stop(): void } {
  if (maxTotalMs === undefined) return { signal, fired: () => false, stop: () => undefined };
  const controller = new AbortController();
  let fired = false;
  const forward = (): void => controller.abort(signal?.reason);
  if (signal?.aborted === true) forward();
  else signal?.addEventListener('abort', forward, { once: true });
  const timer = setTimeout(() => {
    fired = true;
    controller.abort(new Error('wall-clock limit'));
  }, maxTotalMs);
  return {
    signal: controller.signal,
    fired: () => fired,
    stop: () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', forward);
    },
  };
}

/** The kind each SDK error code is told as; any other code is a protocol failure. */
const SDK_ERROR_KIND: ReadonlyMap<SdkErrorCode, WireErrorKind> = new Map([
  [SdkErrorCode.InvalidResult, 'result'],
  [SdkErrorCode.UnsupportedResultType, 'result'],
  [SdkErrorCode.SendFailed, 'network'],
  [SdkErrorCode.ConnectionClosed, 'network'],
  [SdkErrorCode.NotConnected, 'network'],
]);

const sdkOptions = (options: WireOptions) => ({ timeout: options.timeoutMs, signal: options.signal });

function isAbort(error: unknown): boolean {
  return error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError');
}

/** How many revisions a refusal names at most. A server's own list is shown in full up to this many. */
const MAX_NAMED_REVISIONS = 8;

/** The revision the SDK's message names: `Server's protocol version is not supported: <rev>`. The server wrote it, so only a plain token is kept. */
function answeredRevisionOf(message: string): string | undefined {
  return revisionToken(message.slice(UNSUPPORTED_SERVER_REVISION.length).replace(/^:\s*/, ''));
}

/** The revisions a server listed, each kept only when it is a plain token, and at most {@link MAX_NAMED_REVISIONS} of them. */
function revisionTokens(values: readonly unknown[]): string[] {
  return values.map(revisionToken).filter((token): token is string => token !== undefined).slice(0, MAX_NAMED_REVISIONS);
}

/**
 * A revision as the server wrote it, if it is a plain token: a short run of letters, digits, dots, dashes and underscores.
 * The text reaches the person and the model, so anything longer, or with spaces, is left out rather than repeated.
 */
function revisionToken(value: unknown): string | undefined {
  return typeof value === 'string' && /^[0-9A-Za-z._-]{1,32}$/.test(value) ? value : undefined;
}

/** The SDK-backed wire: one {@link StreamableHttpWire} per server. The app reaches it through `lazy-wire.ts`, which loads this file on first use. */
export const createSdkWire: WireFactory = (server, deps) => new StreamableHttpWire(server, deps);
