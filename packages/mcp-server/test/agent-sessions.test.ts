import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client as LegacyClient, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { Client } from '@modelcontextprotocol/client';
import { getBody } from '@caotang/store';

import {
  CHAPTER_ONE,
  LANDING,
  LANDING_BODY,
  acceptConfirm,
  connectClient,
  folderBytes,
  removeDir,
  resultJson,
  seedProject,
  startOver,
  tempDir,
  type Fixture,
} from './support.js';

function result(result: { content: readonly unknown[]; isError?: boolean | undefined }): Record<string, unknown> {
  expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
  return resultJson(result) as Record<string, unknown>;
}

function dataOf(value: Record<string, unknown>): Record<string, unknown> {
  return value['data'] as Record<string, unknown>;
}

function error(result: { content: readonly unknown[]; isError?: boolean | undefined }): string {
  expect(result.isError).toBe(true);
  return JSON.stringify(resultJson(result));
}

describe('external agent sessions over a real MCP client', () => {
  let fixture: Fixture;
  let client: Client;
  let asked: string[];

  beforeAll(async () => {
    const root = tempDir('agent-sessions');
    await seedProject(root, 'Agent Sessions');
    fixture = await startOver(root, true);
    asked = [];
    client = await connectClient(fixture.url, fixture.token, (params) => {
      asked.push('message' in params ? params.message : '');
      return acceptConfirm(params);
    });
  });

  afterAll(async () => {
    await client?.close();
    await fixture?.stop();
    if (fixture !== undefined) removeDir(fixture.root);
  });

  it('stages writes, shows their diff, asks once at commit, saves once and makes one undo group', async () => {
    const before = folderBytes(fixture.root);
    const opened = result(await client.callTool({ name: 'session.open', arguments: { purpose: 'Revise the landing' } }));
    const session = String(opened['session']);
    expect(session).toMatch(/^s_/);
    expect(before).toEqual(folderBytes(fixture.root));

    await client.callTool({ name: 'notes.append', arguments: { session, doc: LANDING, text: 'A note held in the session.' } });
    await client.callTool({ name: 'synopsis.set', arguments: { session, doc: LANDING, synopsis: 'The landing turns.' } });
    const stagedCompile = await client.callTool({ name: 'export.compile', arguments: { session, recipeName: 'missing' } });
    expect(error(stagedCompile)).toContain('cannot run inside an agent session');
    const brief = dataOf(result(await client.callTool({ name: 'scene.brief', arguments: { session, doc: LANDING, instruction: 'Add a sentence.', mode: 'continue' } }))) as never as { applyWith: Record<string, unknown> };
    const apply = await client.callTool({ name: 'scene.apply', arguments: { ...brief.applyWith, session, text: 'The harbour bell answered.' } });
    expect(apply.isError, JSON.stringify(apply.content)).not.toBe(true);
    expect(asked).toHaveLength(0);

    const liveBody = getBody(fixture.session.state, LANDING);
    expect(liveBody).toBe(LANDING_BODY);
    const stagedRead = result(await client.callTool({ name: 'doc.read', arguments: { session, doc: LANDING } }));
    expect(JSON.stringify(stagedRead)).toContain('The harbour bell answered.');
    const diff = result(await client.callTool({ name: 'session.diff', arguments: { session } }));
    expect(JSON.stringify(diff)).toContain('harbour');
    expect((diff['documents'] as unknown[]).length).toBe(1);
    expect(JSON.stringify(diff['documents'])).toContain('added');

    const committed = result(await client.callTool({ name: 'session.commit', arguments: { session } }));
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('scene rewritten');
    expect(committed['undoGroupId']).toEqual(expect.any(String));
    expect(committed['staged']).toBe(3);
    expect(getBody(fixture.session.state, LANDING)).toBe(`${LANDING_BODY}\n\nThe harbour bell answered.`);
    const rows = fixture.session.harness.log.entries().filter((row) => row.undoGroupId === committed['undoGroupId']);
    expect(rows.length).toBe(3);
    for (const row of rows) expect(row.source).toBe('mcp');
  });

  it('discard leaves the folder byte-identical', async () => {
    const before = folderBytes(fixture.root);
    const opened = result(await client.callTool({ name: 'session.open', arguments: { purpose: 'Discard me' } }));
    const session = String(opened['session']);
    await client.callTool({ name: 'notes.append', arguments: { session, doc: LANDING, text: 'Never written.' } });
    result(await client.callTool({ name: 'session.discard', arguments: { session } }));
    expect(folderBytes(fixture.root)).toEqual(before);
  });

  it('maps ids minted in the overlay when later staged writes replay at commit', async () => {
    const opened = result(await client.callTool({ name: 'session.open', arguments: { purpose: 'Import then annotate' } }));
    const session = String(opened['session']);
    const imported = dataOf(result(await client.callTool({
      name: 'doc.import',
      arguments: { session, parent: CHAPTER_ONE, title: 'The Imported Scene', body: 'A scene created inside the session.' },
    }))) as never as { doc: { id: string } };
    const overlayId = imported.doc.id;
    expect(fixture.session.state.manifest.tree.some((node) => node.id === overlayId)).toBe(false);
    const annotated = await client.callTool({ name: 'notes.append', arguments: { session, doc: overlayId, text: 'A note on the created scene.' } });
    expect(annotated.isError, JSON.stringify(annotated.content)).not.toBe(true);
    const committed = result(await client.callTool({ name: 'session.commit', arguments: { session } }));
    expect(committed['written']).toBe(true);
    const live = fixture.session.state.manifest.tree.find((node) => node.title === 'The Imported Scene');
    expect(live).toBeDefined();
    expect(live?.id).not.toBe(overlayId);
    expect(live?.notes).toContain('A note on the created scene.');
  });

  it('does not redirect a moved session-created node to a node created in the same replayed batch', async () => {
    const opened = result(await client.callTool({ name: 'session.open', arguments: { purpose: 'Move and create' } }));
    const session = String(opened['session']);
    const folderBatch = result(await client.callTool({
      name: 'binder.restructure',
      arguments: { session, ops: [{ action: 'create', parent: 'manuscript', type: 'folder', title: 'Holding' }] },
    }));
    const folderId = ((folderBatch['affected'] as { nodeId: string }[])[0] ?? {}).nodeId;
    const imported = dataOf(result(await client.callTool({
      name: 'doc.import',
      arguments: { session, parent: folderId, title: 'Moved Scene', body: 'Moved body.' },
    }))) as never as { doc: { id: string } };
    const sceneId = imported.doc.id;
    const mixed = await client.callTool({
      name: 'binder.restructure',
      arguments: {
        session,
        ops: [
          { action: 'move', node: sceneId, newParent: CHAPTER_ONE, index: 0 },
          { action: 'create', parent: folderId, type: 'document', title: 'Created Decoy' },
        ],
      },
    });
    expect(mixed.isError, JSON.stringify(mixed.content)).not.toBe(true);
    const note = await client.callTool({ name: 'notes.append', arguments: { session, doc: sceneId, text: 'note for the moved scene' } });
    expect(note.isError, JSON.stringify(note.content)).not.toBe(true);
    result(await client.callTool({ name: 'session.commit', arguments: { session } }));
    const moved = fixture.session.state.manifest.tree.find((node) => node.title === 'Moved Scene');
    const decoy = fixture.session.state.manifest.tree.find((node) => node.title === 'Created Decoy');
    expect(moved?.notes).toContain('note for the moved scene');
    expect(decoy?.notes ?? '').not.toContain('note for the moved scene');
  });

  it('refuses a conflicting commit and names the document', async () => {
    const opened = result(await client.callTool({ name: 'session.open', arguments: { purpose: 'Conflict' } }));
    const session = String(opened['session']);
    const brief = dataOf(result(await client.callTool({ name: 'scene.brief', arguments: { session, doc: LANDING, instruction: 'Conflict.', mode: 'continue' } }))) as never as { applyWith: Record<string, unknown> };
    await client.callTool({ name: 'scene.apply', arguments: { ...brief.applyWith, session, text: 'staged' } });
    const outsideBrief = dataOf(result(await client.callTool({ name: 'scene.brief', arguments: { doc: LANDING, instruction: 'Outside.', mode: 'continue' } }))) as never as { applyWith: Record<string, unknown> };
    await client.callTool({ name: 'scene.apply', arguments: { ...outsideBrief.applyWith, text: 'outside' } });
    const status = result(await client.callTool({ name: 'session.status', arguments: { session } }));
    expect(status['conflicts']).toEqual(['The Landing']);
    const refused = await client.callTool({ name: 'session.commit', arguments: { session } });
    expect(error(refused)).toContain('The Landing');
    result(await client.callTool({ name: 'session.discard', arguments: { session } }));
  });

  it('names the four-session limit', async () => {
    const ids: string[] = [];
    for (let index = 0; index < 4; index += 1) ids.push(String(result(await client.callTool({ name: 'session.open', arguments: { purpose: `x${index}` } }))['session']));
    const fifth = await client.callTool({ name: 'session.open', arguments: { purpose: 'too many' } });
    expect(error(fifth)).toContain('at most 4 agent sessions');
    for (const session of ids) result(await client.callTool({ name: 'session.discard', arguments: { session } }));
  });

  it('refuses a hard-deny at stage time, and again when a rule appears before commit replay', async () => {
    const root = tempDir('agent-sessions-deny');
    await seedProject(root, 'Deny Sessions');
    const denyFixture = await startOver(root, true);
    const denyClient = await connectClient(denyFixture.url, denyFixture.token, acceptConfirm);
    const deny = { effect: 'deny' as const, tool: 'notes.append', access: 'write' as const, note: 'Locked for replay' };
    try {
      denyFixture.session.state.manifest.agent = { rules: [deny] };
      const openedDenied = result(await denyClient.callTool({ name: 'session.open', arguments: { purpose: 'Denied stage' } }));
      const deniedSession = String(openedDenied['session']);
      const stagedDeny = await denyClient.callTool({ name: 'notes.append', arguments: { session: deniedSession, doc: LANDING, text: 'denied' } });
      expect(error(stagedDeny)).toContain('Locked for replay');
      result(await denyClient.callTool({ name: 'session.discard', arguments: { session: deniedSession } }));

      denyFixture.session.state.manifest.agent = { rules: [] };
      const before = folderBytes(root);
      const opened = result(await denyClient.callTool({ name: 'session.open', arguments: { purpose: 'Denied replay' } }));
      const session = String(opened['session']);
      const staged = await denyClient.callTool({ name: 'notes.append', arguments: { session, doc: LANDING, text: 'staged before the lock' } });
      expect(staged.isError, JSON.stringify(staged.content)).not.toBe(true);
      denyFixture.session.state.manifest.agent = { rules: [deny] };
      const replayDeny = await denyClient.callTool({ name: 'session.commit', arguments: { session } });
      expect(error(replayDeny)).toContain('Locked for replay');
      expect(folderBytes(root)).toEqual(before);
    } finally {
      await denyClient.close();
      await denyFixture.stop();
      removeDir(root);
    }
  });

  it('refuses a direct write when the explicit opt-in is off', async () => {
    const root = tempDir('agent-sessions-direct');
    await seedProject(root, 'Direct Off');
    const direct = await startOver(root, true, undefined, false);
    const off = await connectClient(direct.url, direct.token, acceptConfirm);
    try {
      const refused = await off.callTool({ name: 'notes.append', arguments: { doc: LANDING, text: 'direct' } });
      expect(error(refused)).toContain('direct writes are off');
      expect(error(refused)).toContain('session.open');
    } finally {
      await off.close();
      await direct.stop();
      removeDir(root);
    }
  });


  it('commits over a 2025-era elicitation connection', async () => {
    const root = tempDir('agent-sessions-legacy');
    await seedProject(root, 'Legacy Sessions');
    const legacyFixture = await startOver(root, true);
    const client2025 = new LegacyClient({ name: 'session-legacy-test', version: '0.0.0' }, { capabilities: { elicitation: {} }, versionNegotiation: { mode: 'legacy' } });
    const questions: string[] = [];
    client2025.setRequestHandler('elicitation/create', (request) => {
      questions.push(request.params.message);
      return { action: 'accept', content: { confirmed: true } };
    });
    await client2025.connect(new StreamableHTTPClientTransport(new URL(legacyFixture.url), { requestInit: { headers: { authorization: `Bearer ${legacyFixture.token}` } } }));
    try {
      const opened = result(await client2025.callTool({ name: 'session.open', arguments: { purpose: 'Legacy commit' } }));
      const session = String(opened['session']);
      await client2025.callTool({ name: 'notes.append', arguments: { session, doc: LANDING, text: 'legacy note' } });
      const committed = result(await client2025.callTool({ name: 'session.commit', arguments: { session } }));
      expect(questions).toHaveLength(1);
      expect(committed['written']).toBe(true);
    } finally {
      await client2025.close();
      await legacyFixture.stop();
      removeDir(root);
    }
  });


  it('names the 200-staged-call limit', async () => {
    const opened = result(await client.callTool({ name: 'session.open', arguments: { purpose: 'Limit' } }));
    const session = String(opened['session']);
    for (let index = 0; index < 200; index += 1) {
      await client.callTool({ name: 'meta.set', arguments: { session, targets: [LANDING], status: index % 2 === 0 ? 'draft' : 'final' } });
    }
    const refused = await client.callTool({ name: 'meta.set', arguments: { session, targets: [LANDING], status: 'draft' } });
    expect(error(refused)).toContain('at most 200 write calls');
    result(await client.callTool({ name: 'session.discard', arguments: { session } }));
  }, 30_000);



  it('refuses a commit with the folder-drift wording when the project changed on disk', async () => {
    const root = tempDir('agent-sessions-drift');
    await seedProject(root, 'Drift Sessions');
    const driftFixture = await startOver(root, true);
    const driftClient = await connectClient(driftFixture.url, driftFixture.token, acceptConfirm);
    try {
      const opened = result(await driftClient.callTool({ name: 'session.open', arguments: { purpose: 'Drift' } }));
      const session = String(opened['session']);
      await driftClient.callTool({ name: 'notes.append', arguments: { session, doc: LANDING, text: 'drift note' } });
      const path = join(root, 'caotang.json');
      writeFileSync(path, readFileSync(path, 'utf8').replace('"Drift Sessions"', '"Saved Elsewhere"'));
      const refused = await driftClient.callTool({ name: 'session.commit', arguments: { session } });
      expect(error(refused)).toContain('changed on disk');
      expect(error(refused)).toContain('Nothing was written');
    } finally {
      await driftClient.close();
      await driftFixture.stop();
      removeDir(root);
    }
  });

  it('reports commit progress when the host passes a progress token', async () => {
    const opened = result(await client.callTool({ name: 'session.open', arguments: { purpose: 'Progress' } }));
    const session = String(opened['session']);
    await client.callTool({ name: 'notes.append', arguments: { session, doc: LANDING, text: 'progress note' } });
    const progress: unknown[] = [];
    client.setNotificationHandler('notifications/progress', (notification) => {
      progress.push(notification.params);
    });
    result(await client.callTool({ name: 'session.commit', arguments: { session }, _meta: { progressToken: 'commit-progress' } }));
    expect(progress).toEqual(expect.arrayContaining([
      expect.objectContaining({ progressToken: 'commit-progress', progress: 0, total: 1 }),
      expect.objectContaining({ progressToken: 'commit-progress', progress: 1, total: 1 }),
    ]));
  });

});
