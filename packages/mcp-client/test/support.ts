/**
 * The in-process MCP server the client tests talk to. It is the SDK's own stateless handler
 * (`createMcpHandler`, the same entry `packages/mcp-server` serves), reached through a `fetch`
 * that never opens a socket. The client under test is the real SDK wire, so the protocol is real;
 * only the transport is in memory, and nothing here touches the network (repo rule 6).
 */

import { createMcpHandler, ProtocolError, ProtocolErrorCode, ResourceNotFoundError, Server, type McpHttpHandler, type Tool } from '@modelcontextprotocol/server';
import { afterEach } from 'vitest';

import { MODERN_REVISION, createMcpClient, type McpClient, type McpClientOptions, type McpHttpServerConfig, type McpServerConfig, type ToolPin } from '../src/index.js';

/** The key of the one server most wire tests configure. */
export const SERVER_KEY = 's_AAAAAAAAAA';

/** A read-only lookup and a write, the two tools most wire tests list. */
export const LORE: FixtureTool = {
  name: 'search_lore',
  description: 'Find a lore entry by name.',
  inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  annotations: { readOnlyHint: true },
};

export const NOTE: FixtureTool = {
  name: 'write_note',
  description: 'Append a note to a document.',
  inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
};

/** Every fixture server a test started, closed after the test, so no test file keeps a list of its own. */
const started: InProcessServer[] = [];
afterEach(async () => {
  while (started.length > 0) await started.pop()?.close();
});

/** A tool as this fixture advertises it. The schema is a plain JSON Schema object. */
export interface FixtureTool {
  readonly name: string;
  readonly description?: string;
  readonly inputSchema?: Record<string, unknown>;
  readonly outputSchema?: Record<string, unknown>;
  readonly annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
}

/** A call's answer as the server returns it. */
export interface FixtureResult {
  readonly content: readonly unknown[];
  readonly isError?: boolean;
  readonly structuredContent?: unknown;
  /**
   * Set, the call answers `input_required` with these embedded requests instead of a result (the 2026-07-28
   * multi-round-trip path): a map of request ids to JSON-RPC-shaped requests, e.g.
   * `{ ask1: { method: 'elicitation/create', params: { message, requestedSchema } } }`.
   */
  readonly inputRequests?: Record<string, unknown>;
}

/** What a call can do while it runs: report progress to the caller, and learn that the caller went away. */
export interface FixtureCall {
  /** Sends a `notifications/progress` for this call. */
  progress(report: { readonly progress: number; readonly total?: number; readonly message?: string }): Promise<void>;
  /** Aborted when the caller cancelled the request or closed its stream. */
  readonly signal: AbortSignal;
  /** Asks the caller for input on the connection (the 2025-era elicitation path). */
  elicit(params: unknown): Promise<unknown>;
  /** The embedded input responses a retried multi-round-trip call carries, verbatim. Absent on the first round. */
  readonly inputResponses?: unknown;
}

/** The server's mutable state. A test changes `tools` to play a rug pull, and `respond` to change how a call is answered. */
export interface FixtureState {
  tools: FixtureTool[];
  respond: (name: string, args: Record<string, unknown>, call: FixtureCall) => FixtureResult | Promise<FixtureResult>;
  /** Setting any of these makes the server advertise the feature; a server with none of them advertises tools alone. */
  resources?: { uri: string; name: string; description?: string; mimeType?: string }[];
  templates?: { uriTemplate: string; name: string; description?: string; mimeType?: string }[];
  prompts?: { name: string; description?: string; arguments?: { name: string; description?: string; required?: boolean }[] }[];
  /** A resource's contents. Absent, every URI is not found. */
  readResource?: (uri: string) => { uri: string; mimeType?: string; text?: string; blob?: string }[];
  /** How the server words a missing resource: -32002 (before 2026-07-28) or the 2026-07-28 code, -32602. */
  notFoundCode?: -32002 | -32602;
}

/** One POST the client made, as it was sent. */
export interface RecordedPost {
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

export interface InProcessServer {
  /** Pass this as the client's `fetch`. Every request goes to the handler, and none reaches a socket. */
  readonly fetch: (input: string | URL, init?: RequestInit) => Promise<Response>;
  readonly state: FixtureState;
  /** Every POST the client has made, in order. */
  readonly posts: RecordedPost[];
  /** The next POST with this JSON-RPC method fails as a network error, once. */
  failNext(method: string): void;
  /** Every POST fails as a network error until cleared. */
  failAll(on: boolean): void;
  close(): Promise<void>;
}

/** A plain-text result, the simplest well-formed content block. */
export function textResult(text: string, isError = false): FixtureResult {
  return { content: [{ type: 'text', text }], isError };
}

/** Starts a fixture server over the given state. `revisions` are the protocol revisions it speaks; by default, only 2026-07-28. */
export function startInProcessServer(state: FixtureState, options: { readonly revisions?: readonly string[] } = {}): InProcessServer {
  const posts: RecordedPost[] = [];
  let failOnce: string | undefined;
  let failEverything = false;
  const revisions = options.revisions ?? [MODERN_REVISION];

  const handler: McpHttpHandler = createMcpHandler(() => buildServer(state, revisions), { legacy: 'stateless' });

  const fetch = async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    if (request.method === 'POST') {
      const body = await request.clone().text();
      const method = rpcMethodOf(body);
      const headers: Record<string, string> = {};
      request.headers.forEach((value, name) => {
        headers[name] = value;
      });
      posts.push({ method, headers, body });
      if (failEverything || (failOnce !== undefined && failOnce === method)) {
        failOnce = undefined;
        throw new TypeError('Failed to fetch');
      }
    }
    return handler.fetch(request);
  };

  const server: InProcessServer = {
    fetch,
    state,
    posts,
    failNext(method) {
      failOnce = method;
    },
    failAll(on) {
      failEverything = on;
    },
    async close() {
      await handler.close();
    },
  };
  started.push(server);
  return server;
}

/** A client over the server's fetch with no probe answer and the fixed clock, configured with one server unless the options say otherwise. */
export function wireClient(server: InProcessServer, options: Partial<McpClientOptions> = {}): McpClient {
  return createMcpClient({ settings: { enabled: true, servers: [serverFor(SERVER_KEY)] }, fetch: server.fetch, probe: async () => false, now: () => FIXED_NOW, ...options });
}

/** Approves the review card the person is shown now, as their click would. */
export function approveShown(client: McpClient, key = SERVER_KEY): ReturnType<McpClient['approveReview']> {
  return client.approveReview(key, client.review(key)?.fingerprint ?? '');
}

/** Connects the server, then approves the first review. */
export async function connectApproved(client: McpClient, key = SERVER_KEY): ReturnType<McpClient['approveReview']> {
  await client.connect(key);
  return approveShown(client, key);
}

/** A promise a test settles by hand. */
export function deferred<T = void>(): { readonly promise: Promise<T>; readonly resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** A refusal's words, failing the test when the result was not a refusal. */
export function refusedWith(result: { readonly ok: true } | { readonly ok: false; readonly error: string }): string {
  if (result.ok) throw new Error('expected a refusal');
  return result.error;
}

/**
 * A server with no modern revision. A 2025-era server has no `server/discover`, so it answers the probe with "method not
 * found", and this fetch does the same. Every other request goes to the fixture, which then speaks only the revisions the
 * test gave it. The probes it saw are recorded, so a test can say the probe was sent first.
 */
export function legacyOnly(server: InProcessServer, probes: string[] = []): (input: string | URL, init?: RequestInit) => Promise<Response> {
  return async (input, init) => {
    const parsed = JSON.parse(typeof init?.body === 'string' && init.body !== '' ? init.body : 'null') as { id?: unknown; method?: unknown } | null;
    if (parsed?.method === 'server/discover') {
      probes.push('server/discover');
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: parsed.id, error: { code: -32601, message: 'Method not found' } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return server.fetch(input, init);
  };
}

function buildServer(state: FixtureState, revisions: readonly string[]): Server {
  const hasResources = state.resources !== undefined || state.templates !== undefined;
  const hasPrompts = state.prompts !== undefined;
  const server = new Server(
    { name: 'caotang-mcp-client-fixture', version: '0.0.0' },
    {
      capabilities: { tools: {}, ...(hasResources ? { resources: {} } : {}), ...(hasPrompts ? { prompts: {} } : {}) },
      supportedProtocolVersions: [...revisions],
    },
  );
  if (hasResources) {
    server.setRequestHandler('resources/list', () => ({ resources: (state.resources ?? []).map((resource) => ({ ...resource })) }));
    server.setRequestHandler('resources/templates/list', () => ({ resourceTemplates: (state.templates ?? []).map((template) => ({ ...template })) }));
    server.setRequestHandler('resources/read', (request) => {
      const uri = request.params.uri;
      const contents = state.readResource?.(uri);
      if (contents === undefined) {
        if (state.notFoundCode === -32002) throw new ProtocolError(ProtocolErrorCode.ResourceNotFound, `no resource ${uri}`, { uri });
        throw new ResourceNotFoundError(uri);
      }
      return { contents: contents as never[] };
    });
  }
  if (hasPrompts) {
    server.setRequestHandler('prompts/list', () => ({ prompts: (state.prompts ?? []).map((prompt) => ({ ...prompt })) }));
    server.setRequestHandler('prompts/get', (request) => ({
      description: request.params.name,
      messages: [{ role: 'user' as const, content: { type: 'text' as const, text: `run ${request.params.name}` } }],
    }));
  }
  server.setRequestHandler('tools/list', () => ({ tools: state.tools.map((tool) => toSdkTool(tool)) }));
  server.setRequestHandler('tools/call', async (request, ctx) => {
    const args = (request.params.arguments ?? {}) as Record<string, unknown>;
    const progressToken = ctx.mcpReq._meta?.progressToken;
    const call: FixtureCall = {
      signal: ctx.mcpReq.signal,
      // A call the caller did not ask progress for (no token) sends nothing.
      progress: async (report) => {
        if (progressToken !== undefined) await ctx.mcpReq.notify({ method: 'notifications/progress', params: { progressToken, ...report } });
      },
      elicit: (params) => server.elicitInput(params as never),
      // The SDK lifts the retry's embedded responses off the params onto the request context.
      ...((ctx.mcpReq as { inputResponses?: unknown }).inputResponses === undefined ? {} : { inputResponses: (ctx.mcpReq as { inputResponses?: unknown }).inputResponses }),
    };
    const result = await state.respond(request.params.name, args, call);
    if (result.inputRequests !== undefined) {
      return { resultType: 'input_required', inputRequests: result.inputRequests } as never;
    }
    return {
      content: [...result.content] as never[],
      isError: result.isError === true,
      ...(result.structuredContent === undefined ? {} : { structuredContent: result.structuredContent as never }),
    };
  });
  return server;
}

function toSdkTool(tool: FixtureTool): Tool {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: (tool.inputSchema ?? { type: 'object' }) as Tool['inputSchema'],
    ...(tool.outputSchema === undefined ? {} : { outputSchema: tool.outputSchema as Tool['outputSchema'] }),
    ...(tool.annotations === undefined ? {} : { annotations: tool.annotations }),
  };
}

function rpcMethodOf(body: string): string {
  try {
    const parsed = JSON.parse(body) as { method?: unknown };
    return typeof parsed.method === 'string' ? parsed.method : '';
  } catch {
    return '';
  }
}

/** A server config for a test: a key, a name, and a URL on a made-up host. The URL never resolves; the fixture answers it. */
export function serverFor(key: string, name = 'Story Bible', overrides: Partial<McpHttpServerConfig> = {}): McpServerConfig {
  return {
    key,
    name,
    transport: 'http',
    url: `https://${key.toLowerCase()}.fixture.test/mcp`,
    auth: { kind: 'none' },
    enabled: true,
    trustReads: false,
    pinnedTools: {},
    addedAt: '2026-10-08T09:00:00.000Z',
    ...overrides,
  };
}

/** A pin with a fixed reviewed time, for tests that build pins by hand. */
export function pinAt(hash: string, when = '2026-10-08T09:00:00.000Z'): ToolPin {
  return { hash, firstSeen: when, lastReviewedAt: when };
}

/** A clock that returns the same instant, so pins and fingerprints are reproducible. */
export const FIXED_NOW = '2026-10-08T09:00:00.000Z';
