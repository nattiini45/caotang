import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryIndexedDb, openRuntimeStore } from '@caotang/store';
import { createMcpClient, createMockWireFactory, type MockMcpScript, type WireTool } from '@caotang/mcp-client';
import { AgentController } from '../src/app/agent.js';
import { sampleProjectState } from '../src/app/demo-sample.js';
import { ProviderService } from '../src/app/providers.js';
import { ProjectSession } from '../src/app/session.js';

const sessions: { session: ProjectSession; controller: AgentController }[] = [];

beforeEach(() => {
  vi.stubGlobal('document', new EventTarget());
  vi.stubGlobal('window', new EventTarget());
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const { session, controller } of sessions.splice(0)) {
    controller.detach();
    await session.close();
  }
  vi.unstubAllGlobals();
});

const STORY_KEY = 's_AAAAAAAAAA';

function storyTools(): WireTool[] {
  return [{ name: 'lore_lookup', description: 'Look up a lore entry.', inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] }, annotations: { readOnlyHint: true } }];
}

function echoScript(listTools: WireTool[]): MockMcpScript {
  return { listTools, respond: (tool, args) => ({ content: [{ type: 'text', text: `${tool} ${JSON.stringify(args)}` }] }) };
}

async function openFixtureClient(scripts: Record<string, MockMcpScript>) {
  const client = createMcpClient({
    settings: { enabled: true, servers: [{ key: STORY_KEY, name: 'Story Bible', transport: 'http', url: 'https://story.fixture.test/mcp', auth: { kind: 'none' }, enabled: true, trustReads: false, pinnedTools: {}, addedAt: '2026-01-01T00:00:00.000Z' }] },
    wire: createMockWireFactory(scripts),
  });
  await client.connect(STORY_KEY);
  const approved = await client.approveReview(STORY_KEY, client.review(STORY_KEY)?.fingerprint ?? '');
  if (!approved.ok) throw new Error(`fixture approval failed: ${approved.error}`);
  return { client };
}

const RESOURCE = { uri: 'wiki://bible/mara', name: 'Mara', description: 'Everything known about Mara.', mimeType: 'text/markdown' };
const PROMPT = { name: 'recap', description: 'A recap', arguments: [{ name: 'chapter', required: true }] };

function scripts(): Record<string, MockMcpScript> {
  return {
    [STORY_KEY]: {
      ...echoScript(storyTools()),
      resources: [{ ...RESOURCE }],
      readResource: (uri) => [{ uri, mimeType: 'text/markdown', text: 'Mara keeps the spare key.' }],
      prompts: [PROMPT],
      getPrompt: () => ({ messages: [{ role: 'user', content: { type: 'text', text: 'Recap the chapter.' } }] }),
    },
  };
}

async function fixture() {
  const opened = await openFixtureClient(scripts());
  const state = sampleProjectState();
  const store = await openRuntimeStore(new MemoryIndexedDb());
  const session = new ProjectSession({ store, projectId: state.manifest.project.id, state, shadow: null, mcp: { client: opened.client } });
  const providers = (await ProviderService.open({ db: null, vault: null })).service;
  await providers.addProfile({ name: 'Mock', kind: 'mock', isActive: true, defaultModel: 'mock/echo-1' });
  const controller = new AgentController(session, providers);
  sessions.push({ session, controller });
  return { controller, session, opened };
}

it('shows a connected-server prompt in full and sends nothing until the writer clicks', async () => {
  const { controller } = await fixture();
  const command = controller.commands().find((candidate) => candidate.kind === 'mcp');
  expect(command).toBeDefined();
  if (command?.kind !== 'mcp') throw new Error('missing prompt command');
  const outcome = controller.sendLine(`/${command.name} chapter=one`);
  expect(outcome.kind).toBe('sent');
  await vi.waitFor(() => expect(controller.snapshot().command?.kind).toBe('prompt'));
  const note = controller.snapshot().command;
  expect(note?.title).toBe('Messages from Story Bible, not written by you');
  expect(note?.prompt?.text).toBe(JSON.stringify({ messages: [{ role: 'user', content: { type: 'text', text: 'Recap the chapter.' } }] }));
  expect(controller.turnCount()).toBe(0);

  const submit = vi.spyOn(controller, 'submit').mockResolvedValue(null);
  controller.confirmPrompt();
  expect(submit).toHaveBeenCalledWith('Run the selected connected-server prompt.', expect.objectContaining({
    command: command.name,
    hiddenFromPlanner: true,
    outsidePrompt: { serverName: 'Story Bible', name: 'recap', text: note?.prompt?.text ?? '' },
  }));
});

it('dismissing the prompt preview sends nothing', async () => {
  const { controller } = await fixture();
  const command = controller.commands().find((candidate) => candidate.kind === 'mcp');
  if (command?.kind !== 'mcp') throw new Error('missing prompt command');
  controller.sendLine(`/${command.name} chapter=one`);
  await vi.waitFor(() => expect(controller.snapshot().command?.kind).toBe('prompt'));
  const submit = vi.spyOn(controller, 'submit').mockResolvedValue(null);
  controller.dismissCommandNote();
  controller.confirmPrompt();
  expect(submit).not.toHaveBeenCalled();
  expect(controller.turnCount()).toBe(0);
});

it('reads a writer-picked resource through the bus and records it as MCP activity', async () => {
  const { session } = await fixture();
  const result = await session.readMcpResource(STORY_KEY, RESOURCE.uri);
  expect(result).toMatchObject({ ok: true, value: {
    untrusted: true,
    source: { serverKey: STORY_KEY, serverName: 'Story Bible', uri: RESOURCE.uri },
    text: 'Mara keeps the spare key.',
  } });
  expect(session.log.entries().some((entry) => entry.source === 'mcp' && entry.summary.includes(`read Story Bible › ${RESOURCE.uri}`))).toBe(true);
});
