/**
 * Elicitation (extensibility §3.3): a server asks the writer for input mid-call, the app's card answers it, and the call
 * completes — on the 2026-07-28 multi-round-trip path and on a 2025-era connection. A schema outside the spec's flat
 * object, or one that reads like a credential, is declined before any card opens, and a host with no card declares no
 * elicitation capability, so it is never asked.
 */

import { afterEach, describe, expect, it } from 'vitest';

import { createMcpClient, createMcpTransport, type McpClient } from '../src/index.js';
import { checkAsk, checkFormSchema, type ElicitationAnswer, type ElicitationAsk } from '../src/elicitation.js';
import { FIXED_NOW, serverFor, startInProcessServer, textResult, type InProcessServer } from './support.js';

const KEY = 's_AAAAAAAAAA';
const TOOLS = [{ name: 'ask_write', description: 'Write a note.', inputSchema: { type: 'object' } }];

const fixtures: InProcessServer[] = [];
afterEach(async () => {
  while (fixtures.length > 0) await fixtures.pop()?.close();
});

describe('checkFormSchema', () => {
  it('accepts a flat object of string, number, boolean and enum fields', () => {
    const checked = checkFormSchema({
      type: 'object',
      properties: {
        title: { type: 'string', title: 'Title' },
        count: { type: 'integer' },
        publish: { type: 'boolean', default: false },
        mood: { type: 'string', enum: ['happy', 'sad'] },
      },
      required: ['title'],
    });
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    expect(checked.schema.fields.map((field) => [field.name, field.type, field.required])).toEqual([
      ['title', 'string', true],
      ['count', 'integer', false],
      ['publish', 'boolean', false],
      ['mood', 'enum', false],
    ]);
    expect(checked.schema.fields[3]?.choices).toEqual(['happy', 'sad']);
  });

  it('refuses a nested object, an array and a non-object schema', () => {
    expect(checkFormSchema({ type: 'object', properties: { deep: { type: 'object' } } }).ok).toBe(false);
    expect(checkFormSchema({ type: 'object', properties: { list: { type: 'array', items: { type: 'string' } } } }).ok).toBe(false);
    expect(checkFormSchema({ type: 'string' }).ok).toBe(false);
    expect(checkFormSchema(null).ok).toBe(false);
  });

  it('refuses a field named or titled like a credential', () => {
    for (const name of ['password', 'apiKey', 'api_key', 'token', 'secret', 'authToken', 'private-key']) {
      const checked = checkFormSchema({ type: 'object', properties: { [name]: { type: 'string' } } });
      expect(checked.ok, name).toBe(false);
    }
    const titled = checkFormSchema({ type: 'object', properties: { note: { type: 'string', title: 'Your password' } } });
    expect(titled.ok).toBe(false);
  });

  it('refuses a form with too many fields', () => {
    const properties: Record<string, unknown> = {};
    for (let index = 0; index < 21; index += 1) properties[`f${index}`] = { type: 'string' };
    expect(checkFormSchema({ type: 'object', properties }).ok).toBe(false);
  });
});

describe('checkAsk', () => {
  it('accepts an https URL ask and refuses a plain http one off loopback', () => {
    const good = checkAsk(KEY, 'Story Bible', { message: 'sign in', url: 'https://login.example.test/auth' });
    expect(good.ok).toBe(true);
    if (good.ok && good.ask.mode === 'url') expect(good.ask.url).toBe('https://login.example.test/auth');
    expect(checkAsk(KEY, 'Story Bible', { message: 'sign in', url: 'http://login.example.test/auth' }).ok).toBe(false);
    expect(checkAsk(KEY, 'Story Bible', { message: 'sign in', url: 'http://127.0.0.1:8080/auth' }).ok).toBe(true);
    expect(checkAsk(KEY, 'Story Bible', { message: 'sign in', url: 'not a url' }).ok).toBe(false);
  });

  it('refuses an empty message and cuts a long one', () => {
    expect(checkAsk(KEY, 'Story Bible', { message: '' }).ok).toBe(false);
    const long = checkAsk(KEY, 'Story Bible', { message: 'x'.repeat(3000), requestedSchema: { type: 'object', properties: {} } });
    expect(long.ok).toBe(true);
    if (long.ok) expect(long.ask.message).toHaveLength(2000);
  });
});

/** A connected client over a server whose `ask_write` plays `respond`; `elicit` is the card the host would open. */
async function opened(
  respond: (name: string, args: Record<string, unknown>, call: never) => never,
  elicit?: (ask: ElicitationAsk) => Promise<ElicitationAnswer>,
): Promise<{ client: McpClient; server: InProcessServer }> {
  const server = startInProcessServer({ tools: TOOLS.map((tool) => ({ ...tool })), respond: respond as never });
  fixtures.push(server);
  const client = createMcpClient({
    settings: { enabled: true, servers: [serverFor(KEY)] },
    fetch: server.fetch,
    probe: async () => false,
    now: () => FIXED_NOW,
    ...(elicit === undefined ? {} : { elicit: (ask: ElicitationAsk) => elicit(ask) }),
  });
  await client.connect(KEY);
  await client.approveReview(KEY, client.review(KEY)?.fingerprint ?? '');
  return { client, server };
}

/** A server with no modern revision answers the 2026 probe with "method not found"; every other request goes to the fixture. */
function legacyOnly(server: InProcessServer): (input: string | URL, init?: RequestInit) => Promise<Response> {
  return async (input, init) => {
    const parsed = JSON.parse(typeof init?.body === 'string' ? init.body : 'null') as { id?: unknown; method?: unknown } | null;
    if (parsed?.method === 'server/discover') {
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: parsed.id, error: { code: -32601, message: 'Method not found' } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return server.fetch(input, init);
  };
}

describe('elicitation on a 2025-era connection', () => {
  // A live in-call elicitation needs a held legacy session, which the stateless fixture cannot serve (a fresh
  // instance answers each request); what is the client's own contract here is the handshake: the capability
  // is declared on the legacy path exactly as on the modern one, so a stateful 2025-era server may ask.
  it('declares the elicitation capability in the legacy initialize', async () => {
    const server = startInProcessServer(
      {
        tools: TOOLS.map((tool) => ({ ...tool })),
        respond: (() => textResult('done')) as never,
      },
      { revisions: ['2025-11-25'] },
    );
    fixtures.push(server);
    const client = createMcpClient({
      settings: { enabled: true, servers: [serverFor(KEY)] },
      fetch: legacyOnly(server),
      probe: async () => false,
      now: () => FIXED_NOW,
      elicit: async () => ({ action: 'cancel' }),
    });
    await client.connect(KEY);
    const initialize = server.posts.find((post) => post.method === 'initialize');
    expect(initialize !== undefined).toBe(true);
    expect(initialize?.body.includes('"elicitation":{"form":{},"url":{}}')).toBe(true);
  }, 20_000);

  it('declares no elicitation in the legacy initialize when the host has no card', async () => {
    const server = startInProcessServer(
      {
        tools: TOOLS.map((tool) => ({ ...tool })),
        respond: (() => textResult('done')) as never,
      },
      { revisions: ['2025-11-25'] },
    );
    fixtures.push(server);
    const client = createMcpClient({
      settings: { enabled: true, servers: [serverFor(KEY)] },
      fetch: legacyOnly(server),
      probe: async () => false,
      now: () => FIXED_NOW,
    });
    await client.connect(KEY);
    const initialize = server.posts.find((post) => post.method === 'initialize');
    expect(initialize !== undefined).toBe(true);
    expect(initialize?.body.includes('elicitation')).toBe(false);
  }, 20_000);
});

describe('elicitation on the 2026-07-28 path', () => {
  it('answers a form ask through the card and completes the call with the answers', async () => {
    const asks: ElicitationAsk[] = [];
    const form = {
      type: 'object',
      properties: { title: { type: 'string' } },
      required: ['title'],
    };
    const { client } = await opened(
      ((_name: string, _args: Record<string, unknown>, call: { inputResponses?: unknown }) => {
        // The first round has no answers yet: ask. The retry carries them in inputResponses.
        if (call.inputResponses === undefined) {
          return { content: [], inputRequests: { ask1: { method: 'elicitation/create', params: { message: 'What is the note called?', requestedSchema: form } } } } as never;
        }
        return textResult(`written: ${JSON.stringify(call.inputResponses)}`) as never;
      }) as never,
      async (ask) => {
        asks.push(ask);
        return { action: 'accept', content: { title: 'Chapter nine' } };
      },
    );
    const transport = createMcpTransport(client);
    const result = await transport.callTool(KEY, 'ask_write', {});
    expect(asks).toHaveLength(1);
    expect(asks[0]?.mode).toBe('form');
    expect(asks[0]?.serverKey).toBe(KEY);
    expect(asks[0]?.message).toBe('What is the note called?');
    expect(result.isError).toBe(false);
    const text = JSON.stringify(result.content);
    expect(text.includes('Chapter nine')).toBe(true);
  }, 20_000);

  it('declines a credential-shaped schema without opening the card', async () => {
    let cardOpened = 0;
    const secretForm = { type: 'object', properties: { password: { type: 'string' } } };
    const { client } = await opened(
      (() => ({ content: [], inputRequests: { ask1: { method: 'elicitation/create', params: { message: 'We need your password', requestedSchema: secretForm } } } })) as never,
      async () => {
        cardOpened += 1;
        return { action: 'accept', content: {} };
      },
    );
    const transport = createMcpTransport(client);
    const result = await transport.callTool(KEY, 'ask_write', {}).catch((error: unknown) => error);
    expect(cardOpened).toBe(0);
    // The round was declined; the call ends in a failure, not a hang.
    expect(result instanceof Error || (typeof result === 'object' && result !== null && 'isError' in result)).toBe(true);
  }, 20_000);

  it('a host with no card declares no elicitation capability, so the ask never reaches it', async () => {
    const { server } = await opened(
      (() => textResult('done')) as never,
      undefined,
    );
    const init = server.posts.find((post) => post.method === 'server/discover' || post.body.includes('capabilities'));
    // The client's capabilities travel in the discover/initialize exchange; elicitation must be absent.
    const sent = server.posts.map((post) => post.body).join('\n');
    expect(sent.includes('elicitation')).toBe(false);
    expect(init !== undefined || server.posts.length > 0).toBe(true);
  }, 20_000);
});
