/**
 * A connected, reviewed MCP client over the mock wire: the "Story Bible" server a person would connect, with a read-only lookup
 * and a write. Nothing touches the network.
 */

import {
  createMcpClient,
  createMockWireFactory,
  type McpClient,
  type McpServerConfig,
  type MockMcpScript,
  type WireTool,
} from '@caotang/mcp-client';

export const STORY_BIBLE_KEY = 's_STORYB0001';
export const ADDED = '2026-10-08T09:00:00.000Z';

/** The lookup and the write, as the server lists them. The annotation is what makes the lookup a read. */
export const SEARCH_LORE: WireTool = {
  name: 'search_lore',
  description: 'Search the story bible for an entry.',
  inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false },
  annotations: { readOnlyHint: true },
};

export const WRITE_NOTE: WireTool = {
  name: 'write_note',
  description: 'Write a note into the story bible.',
  inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false },
};

export const STORY_BIBLE_TOOLS: readonly WireTool[] = [SEARCH_LORE, WRITE_NOTE];

/** The server's settings under a key; its URL is the key's own fixture host. */
export function storyBible(key: string = STORY_BIBLE_KEY, name = 'Story Bible'): McpServerConfig {
  return {
    key,
    name,
    transport: 'http',
    url: `https://${key.toLowerCase().replaceAll('_', '-')}.fixture.test/mcp`,
    auth: { kind: 'none' },
    enabled: true,
    trustReads: false,
    pinnedTools: {},
    addedAt: ADDED,
  };
}

export interface ConnectOptions {
  readonly key?: string;
  /** What the server lists. Default: the lookup and the write. */
  readonly tools?: readonly WireTool[];
  /** The text of every answer. Default: `answer from <tool>`. */
  readonly answer?: (tool: string) => string;
  /** A call that takes time (`MockMcpScript.run`). */
  readonly run?: MockMcpScript['run'];
  readonly callTimeoutMs?: number | undefined;
  readonly callMaxTotalMs?: number | undefined;
  /** Trusts the server's reads once it is reviewed. */
  readonly trustReads?: boolean;
}

/** A connected, reviewed client, and the script it runs so a test can change what the server lists and answers. `calls` records each call that reached the server. */
export async function connectedScripted(calls: string[], options: ConnectOptions = {}): Promise<{ readonly client: McpClient; readonly script: MockMcpScript }> {
  const key = options.key ?? STORY_BIBLE_KEY;
  const script: MockMcpScript = {
    listTools: [...(options.tools ?? STORY_BIBLE_TOOLS)],
    respond: (tool) => {
      calls.push(tool);
      return { content: [{ type: 'text', text: options.answer?.(tool) ?? `answer from ${tool}` }], isError: false };
    },
    ...(options.run === undefined ? {} : { run: options.run }),
  };
  const client = createMcpClient({
    settings: { enabled: true, servers: [storyBible(key)] },
    wire: createMockWireFactory({ [key]: script }),
    probe: async () => false,
    now: () => ADDED,
    listTimeoutMs: 2_000,
    callTimeoutMs: options.callTimeoutMs ?? 2_000,
    ...(options.callMaxTotalMs === undefined ? {} : { callMaxTotalMs: options.callMaxTotalMs }),
  });
  await client.connect(key);
  const card = client.review(key);
  if (card !== undefined) await client.approveReview(key, card.fingerprint);
  if (options.trustReads === true) await client.setTrustReads(key, true);
  return { client, script };
}

/** As {@link connectedScripted}, the client alone. */
export async function connectedClient(calls: string[], options: ConnectOptions = {}): Promise<McpClient> {
  return (await connectedScripted(calls, options)).client;
}
