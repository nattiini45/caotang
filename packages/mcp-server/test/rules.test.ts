/**
 * The project's agent rules at the MCP server (agent-harness §4, Rules; extensibility §9). The server reads `agent.rules` from the
 * folder it opened and gives them to the harness it calls tools through, so a host that connects is held to the writer's rules as the
 * agent in the app is: a deny refuses the call and names the rule, an ask becomes the host's question, and a read-deny keeps the
 * folder from tools, resources and prompts. A rule the load had to drop leaves the rules unreadable, and the server then refuses every
 * write. Nothing is mocked: the folder is written by the store and the client is the SDK's own.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { addDocument, addFolder, createEmptyManifest, createProjectState, setBody, writeProject, type PermissionRule, type ProjectState } from '@caotang/store';

import { NodeArtifactFs } from '../src/index.js';
import { OPENED, acceptConfirm, coherenceOnDisk, connectClient, folderBytes, removeDir, resultJson, startOver, tempDir } from './support.js';

const ACT_ONE = 'n_ACT1ANE001';
const ACT_TWO = 'n_ACT2TW0001';
const SECRET = 'n_SECRET0001';
const OPEN = 'n_0PEN000001';
const SECRET_BODY = 'The keeper buried the ledger under the third stone.';
const OPEN_PICTURE = 'a_MEADW00001';
const SECRET_PICTURE = 'a_STVNE00002';
/** A 2 × 2 PNG header, padded: what the sniff and the header read look at. */
const PNG = (() => {
  const bytes = new Uint8Array(64);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(bytes.buffer).setUint32(16, 2);
  new DataView(bytes.buffer).setUint32(20, 2);
  return bytes;
})();

/** A folder with a locked chapter (Act 1) and a hidden one (Act 2), and a manifest carrying `rules` as given. */
async function project(rules: unknown, pictures = false): Promise<string> {
  const root = tempDir('rules');
  mkdirSync(root, { recursive: true });
  const fs = new NodeArtifactFs(root);
  const state = createProjectState(createEmptyManifest('Rules', OPENED));
  addFolder(state, { parentId: 'manuscript', title: 'Act 1', now: OPENED, id: ACT_ONE });
  addFolder(state, { parentId: 'manuscript', title: 'Act 2', now: OPENED, id: ACT_TWO });
  addDocument(state, { parentId: ACT_ONE, title: 'The Open Scene', body: 'Fog.', now: OPENED, id: OPEN });
  addDocument(state, { parentId: ACT_TWO, title: 'The Secret Scene', body: SECRET_BODY, now: OPENED, id: SECRET, synopsis: 'A ledger.' });
  if (pictures) {
    // One picture placed in each act: the one in the hidden act describes it.
    const record = (id: string, caption: string) => ({ id, file: `${id}.png`, mime: 'image/png', sha256: (id === OPEN_PICTURE ? 'b' : 'c').repeat(64), bytes: PNG.length, width: 2, height: 2, createdAt: OPENED.toISOString(), caption });
    state.manifest.assets = [record(OPEN_PICTURE, 'Fog over the moor'), record(SECRET_PICTURE, 'The third stone')] as NonNullable<ProjectState['manifest']['assets']>;
    state.manifest.assetLinks = [
      { id: 'l_MEADW00001', assetId: OPEN_PICTURE, target: { kind: 'node', nodeId: OPEN }, role: 'reference', order: 10 },
      { id: 'l_STVNE00002', assetId: SECRET_PICTURE, target: { kind: 'node', nodeId: SECRET }, role: 'reference', order: 10 },
    ] as NonNullable<ProjectState['manifest']['assetLinks']>;
  }
  await writeProject(fs, state, { now: OPENED });
  if (pictures) {
    mkdirSync(join(root, 'assets'), { recursive: true });
    for (const id of [OPEN_PICTURE, SECRET_PICTURE]) writeFileSync(join(root, 'assets', `${id}.png`), PNG);
  }
  const manifestPath = `${root}/caotang.json`;
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
  manifest['agent'] = { rules };
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  return root;
}

const LOCK: PermissionRule = { effect: 'deny', tool: '*', scope: { subtree: ACT_ONE }, access: 'write', note: 'Locked for my editor' };
const HIDE: PermissionRule = { effect: 'deny', tool: '*', scope: { subtree: ACT_TWO }, access: 'read', note: 'Private' };

describe('the project’s rules at the server', () => {
  it('refuses a write into a locked chapter, names the rule, and leaves the folder as it was', async () => {
    const root = await project([LOCK]);
    const server = await startOver(root, true);
    const client = await connectClient(server.url, server.token);
    try {
      const before = folderBytes(root);
      const refused = await client.callTool({ name: 'notes.append', arguments: { doc: OPEN, text: 'x' } });
      expect(refused.isError).toBe(true);
      expect(JSON.stringify(resultJson(refused))).toContain('Locked for my editor');
      expect(JSON.stringify(resultJson(refused))).toContain('permission-denied');
      expect(folderBytes(root)).toEqual(before);
      // The other chapter is the host's to write.
      const allowed = await client.callTool({ name: 'notes.append', arguments: { doc: SECRET, text: 'ok' } });
      expect(allowed.isError).not.toBe(true);
    } finally {
      await client.close();
      await server.close();
      removeDir(root);
    }
  });

  it('turns an ask on a write into the host’s question: declined writes nothing, accepted writes', async () => {
    const root = await project([{ effect: 'ask', tool: 'notes.append', note: 'Tell me first' }]);
    const server = await startOver(root, true);
    const asked: string[] = [];
    const no = await connectClient(server.url, server.token, (params) => {
      asked.push(JSON.stringify(params));
      return { action: 'decline' };
    });
    try {
      const before = folderBytes(root);
      const declined = await no.callTool({ name: 'notes.append', arguments: { doc: OPEN, text: 'x' } });
      expect(JSON.stringify(declined)).toContain('declined');
      expect(asked).toHaveLength(1);
      expect(folderBytes(root)).toEqual(before);
    } finally {
      await no.close();
    }
    const yes = await connectClient(server.url, server.token, acceptConfirm);
    try {
      const written = await yes.callTool({ name: 'notes.append', arguments: { doc: OPEN, text: 'x' } });
      expect(written.isError).not.toBe(true);
      expect(Object.values(folderBytes(root)).join('\n')).toContain('x');
    } finally {
      await yes.close();
      await server.close();
      removeDir(root);
    }
  });

  it('refuses a stale continuity apply under an ask rule before the host is asked', async () => {
    const root = await project([{ effect: 'ask', tool: 'continuity.apply' }]);
    const server = await startOver(root, true);
    const asked: string[] = [];
    const client = await connectClient(server.url, server.token, (params) => {
      asked.push(JSON.stringify(params));
      return { action: 'accept', content: { confirmed: true } };
    });
    try {
      const briefResult = await client.callTool({ name: 'continuity.brief', arguments: { scope: [OPEN], aspects: ['timeline'] } });
      expect(briefResult.isError).not.toBe(true);
      const brief = resultJson(briefResult)['data'] as { applyWith: Record<string, unknown> };
      setBody(server.session.state, OPEN, 'Fog. The fog lifted before dawn.');
      const reply = JSON.stringify({ findings: [{ aspect: 'timeline', severity: 'minor', docs: ['The Open Scene'], quote: 'Fog.', note: 'The fog sequence is unclear.' }] });
      const refused = await client.callTool({ name: 'continuity.apply', arguments: { ...brief.applyWith, reply } });
      expect(refused.isError).toBe(true);
      expect(JSON.stringify(resultJson(refused))).toContain('has changed since the brief');
      expect(asked).toEqual([]);
      expect(server.session.state.coherence?.findings ?? []).toEqual([]);
    } finally {
      await client.close();
      await server.close();
      removeDir(root);
    }
  });

  it('asks once for a verified continuity apply, then records the finding', async () => {
    const root = await project([{ effect: 'ask', tool: 'continuity.apply' }]);
    const server = await startOver(root, true);
    const asked: string[] = [];
    const client = await connectClient(server.url, server.token, (params) => {
      asked.push(JSON.stringify(params));
      return { action: 'accept', content: { confirmed: true } };
    });
    try {
      const briefResult = await client.callTool({ name: 'continuity.brief', arguments: { scope: [OPEN], aspects: ['timeline'] } });
      expect(briefResult.isError).not.toBe(true);
      const brief = resultJson(briefResult)['data'] as { applyWith: Record<string, unknown> };
      const reply = JSON.stringify({ findings: [{ aspect: 'timeline', severity: 'minor', docs: ['The Open Scene'], quote: 'Fog.', note: 'The fog sequence is unclear.' }] });
      const applied = await client.callTool({ name: 'continuity.apply', arguments: { ...brief.applyWith, reply } });
      expect(applied.isError, JSON.stringify(applied.content)).not.toBe(true);
      expect(asked).toHaveLength(1);
      const file = coherenceOnDisk(root);
      expect(file.findings).toHaveLength(1);
      expect(file.findings[0]?.evidence).toHaveLength(1);
    } finally {
      await client.close();
      await server.close();
      removeDir(root);
    }
  });

  it('refuses an unverifiable continuity reply under an ask rule before the host is asked', async () => {
    const root = await project([{ effect: 'ask', tool: 'continuity.apply' }]);
    const server = await startOver(root, true);
    const asked: string[] = [];
    const client = await connectClient(server.url, server.token, (params) => {
      asked.push(JSON.stringify(params));
      return { action: 'accept', content: { confirmed: true } };
    });
    try {
      const briefResult = await client.callTool({ name: 'continuity.brief', arguments: { scope: [OPEN], aspects: ['timeline'] } });
      expect(briefResult.isError).not.toBe(true);
      const brief = resultJson(briefResult)['data'] as { applyWith: Record<string, unknown> };
      const reply = JSON.stringify({ findings: [{ aspect: 'timeline', severity: 'minor', docs: ['The Open Scene'], quote: 'not in the scene', note: 'x' }] });
      const refused = await client.callTool({ name: 'continuity.apply', arguments: { ...brief.applyWith, reply } });
      expect(refused.isError).toBe(true);
      expect(JSON.stringify(resultJson(refused))).toContain('does not occur verbatim');
      expect(asked).toEqual([]);
      expect(server.session.state.coherence?.findings ?? []).toEqual([]);
    } finally {
      await client.close();
      await server.close();
      removeDir(root);
    }
  });


  it('asks only for the writing phase of a coherence apply, and refuses malformed verification first', async () => {
    const root = await project([{ effect: 'ask', tool: 'coherence.apply', scope: { subtree: ACT_ONE }, access: 'write' }]);
    const server = await startOver(root, true);
    const asked: string[] = [];
    const client = await connectClient(server.url, server.token, (params) => {
      asked.push(JSON.stringify(params));
      return { action: 'accept', content: { confirmed: true } };
    });
    try {
      const briefResult = await client.callTool({ name: 'coherence.brief', arguments: { scope: { mode: 'full' }, categories: ['factual'] } });
      expect(briefResult.isError).not.toBe(true);
      const brief = resultJson(briefResult)['data'] as { applyWith: Record<string, unknown> };
      const extraction = {
        [OPEN]: JSON.stringify({ spans: [{ docId: OPEN, from: 0, to: 4, quote: 'Fog.', category: 'factual', note: 'weather' }] }),
        [SECRET]: JSON.stringify({ spans: [{ docId: SECRET, from: 0, to: 51, quote: 'The keeper buried the ledger under the third stone.', category: 'factual', note: 'ledger place' }] }),
      };
      const before = folderBytes(root);
      const extracted = await client.callTool({ name: 'coherence.apply', arguments: { ...brief.applyWith, extraction } });
      expect(extracted.isError, JSON.stringify(extracted.content)).not.toBe(true);
      const prepared = resultJson(extracted)['data'] as { phase: string; applyWith: Record<string, unknown> };
      expect(prepared.phase).toBe('verification');
      expect(asked).toEqual([]);
      expect(folderBytes(root)).toEqual(before);

      const malformed = await client.callTool({ name: 'coherence.apply', arguments: { ...prepared.applyWith, extraction, verification: ['not json'] } });
      expect(malformed.isError).toBe(true);
      expect(JSON.stringify(resultJson(malformed))).toContain('the reply is not JSON');
      expect(asked).toEqual([]);
      expect(folderBytes(root)).toEqual(before);

      const verification = JSON.stringify({
        verdicts: [{
          pairId: 'p1',
          verdict: 'contradictory',
          reasoning: 'The fog and the ledger burial cannot both be true.',
          evidence: [
            { docId: OPEN, from: 0, to: 4, quote: 'Fog.' },
            { docId: SECRET, from: 0, to: 51, quote: 'The keeper buried the ledger under the third stone.' },
          ],
          factGroup: { entity: 'the keeper', attribute: 'ledger' },
        }],
      });
      const applied = await client.callTool({ name: 'coherence.apply', arguments: { ...prepared.applyWith, extraction, verification: [verification] } });
      expect(applied.isError, JSON.stringify(applied.content)).not.toBe(true);
      expect(asked).toHaveLength(1);
      const file = coherenceOnDisk(root);
      expect(file.findings).toHaveLength(1);
      expect(file.findings[0]?.evidence).toHaveLength(2);
    } finally {
      await client.close();
      await server.close();
      removeDir(root);
    }
  });

  it('keeps a read-denied chapter out of the tree, the overview, the resources and the prompts, and refuses a read of it', async () => {
    const root = await project([HIDE]);
    const server = await startOver(root, false);
    const client = await connectClient(server.url, server.token);
    try {
      const tree = await client.callTool({ name: 'binder.read_tree', arguments: { root: 'manuscript', depth: 3 } });
      expect(JSON.stringify(resultJson(tree))).not.toContain('Act 2');
      expect(JSON.stringify(resultJson(tree))).not.toContain('Secret');
      expect((resultJson(tree)['data'] as { withheld: number }).withheld).toBe(2);

      const refused = await client.callTool({ name: 'doc.read', arguments: { doc: SECRET } });
      expect(refused.isError).toBe(true);
      expect(JSON.stringify(refused)).not.toContain(SECRET_BODY);

      const listed = JSON.stringify((await client.listResources()).resources);
      expect(listed).not.toContain('Secret');
      expect(listed).toContain('The Open Scene');
      await expect(client.readResource({ uri: `caotang://doc/${SECRET}` })).rejects.toBeDefined();
      await expect(client.readResource({ uri: `caotang://notes/${SECRET}` })).rejects.toBeDefined();
      const binder = (await client.readResource({ uri: 'caotang://binder' })).contents.map((entry) => ('text' in entry ? entry.text : '')).join('');
      expect(binder).not.toContain('Secret');

      await expect(client.getPrompt({ name: 'fill-synopsis', arguments: { doc: SECRET } })).rejects.toBeDefined();
      const open = await client.getPrompt({ name: 'fill-synopsis', arguments: { doc: OPEN } });
      expect(JSON.stringify(open)).not.toContain(SECRET_BODY);
      expect(JSON.stringify(open)).not.toContain('Secret');
    } finally {
      await client.close();
      await server.close();
      removeDir(root);
    }
  });

  it('holds a read-deny aimed at one read tool to the resource that mirrors it', async () => {
    const root = await project([{ effect: 'deny', tool: 'doc.*', scope: { subtree: ACT_TWO }, access: 'read' }, { effect: 'deny', tool: 'notes.read', scope: { subtree: ACT_TWO }, access: 'read' }]);
    const server = await startOver(root, false);
    const client = await connectClient(server.url, server.token);
    try {
      expect(JSON.stringify((await client.listResources()).resources)).not.toContain('Secret');
      await expect(client.readResource({ uri: `caotang://doc/${SECRET}` })).rejects.toBeDefined();
      await expect(client.readResource({ uri: `caotang://notes/${SECRET}` })).rejects.toBeDefined();
      const open = await client.readResource({ uri: `caotang://doc/${OPEN}` });
      expect(JSON.stringify(open)).toContain('Fog.');
    } finally {
      await client.close();
      await server.close();
      removeDir(root);
    }
  });

  it('holds a read-deny aimed at one read tool to every prompt', async () => {
    for (const tool of ['doc.read', 'notes.read', 'codex.read']) {
      const root = await project([{ effect: 'deny', tool, scope: { subtree: ACT_TWO }, access: 'read' }]);
      const server = await startOver(root, false);
      const client = await connectClient(server.url, server.token);
      try {
        await expect(client.getPrompt({ name: 'fill-synopsis', arguments: { doc: SECRET } }), tool).rejects.toBeDefined();
        const open = await client.getPrompt({ name: 'fill-synopsis', arguments: { doc: OPEN } });
        expect(JSON.stringify(open), tool).toContain('Fog.');
        expect(JSON.stringify(open), tool).not.toContain(SECRET_BODY);
        expect(JSON.stringify(open), tool).not.toContain('Secret');
      } finally {
        await client.close();
        await server.close();
        removeDir(root);
      }
    }
  });

  it('fails closed when a rule in the file could not be read: every write is refused, a read is not', async () => {
    const root = await project([LOCK, { effect: 'deny' }]);
    const notes: string[] = [];
    const server = await startOver(root, true, (line) => notes.push(line));
    const client = await connectClient(server.url, server.token);
    try {
      const before = folderBytes(root);
      const refused = await client.callTool({ name: 'notes.append', arguments: { doc: SECRET, text: 'x' } });
      expect(refused.isError).toBe(true);
      expect(JSON.stringify(resultJson(refused))).toContain('the rules could not be read');
      expect(folderBytes(root)).toEqual(before);
      const read = await client.callTool({ name: 'doc.read', arguments: { doc: SECRET } });
      expect(read.isError).not.toBe(true);
    } finally {
      await client.close();
      await server.close();
      removeDir(root);
    }
  });

  it('does not treat an allow rule as a lost restriction: it has no effect and writes stay open', async () => {
    const root = await project([{ effect: 'allow', tool: 'notes.append' }, LOCK]);
    const server = await startOver(root, true);
    const client = await connectClient(server.url, server.token);
    try {
      const allowed = await client.callTool({ name: 'notes.append', arguments: { doc: SECRET, text: 'ok' } });
      expect(allowed.isError).not.toBe(true);
      const refused = await client.callTool({ name: 'notes.append', arguments: { doc: OPEN, text: 'no' } });
      expect(refused.isError).toBe(true);
    } finally {
      await client.close();
      await server.close();
      removeDir(root);
    }
  });

  it('keeps a read-denied chapter off the timeline and its pictures out of the picture reads, as tools and as resources', async () => {
    const root = await project([HIDE], true);
    const server = await startOver(root, false);
    const client = await connectClient(server.url, server.token);
    const text = async (uri: string) => (await client.readResource({ uri })).contents.map((entry) => ('text' in entry ? entry.text : '')).join('');
    try {
      const timeline = JSON.stringify(resultJson(await client.callTool({ name: 'timeline.read', arguments: {} })));
      expect(timeline).toContain('The Open Scene');
      for (const word of ['Secret', SECRET, ACT_TWO]) expect(timeline).not.toContain(word);
      for (const uri of ['caotang://timeline', 'caotang://timeline.csv', 'caotang://assets']) {
        const read = await text(uri).catch(() => '');
        for (const word of ['Secret', SECRET, SECRET_PICTURE, 'third stone']) expect(read).not.toContain(word);
      }

      const listed = await client.callTool({ name: 'pictures.list', arguments: {} });
      const shown = JSON.stringify(resultJson(listed));
      expect(shown).toContain(OPEN_PICTURE);
      for (const word of [SECRET_PICTURE, 'third stone', SECRET]) expect(shown).not.toContain(word);
      expect(shown).toContain('withheld from the agent by a rule');

      const viewed = await client.callTool({ name: 'pictures.view', arguments: { assetIds: [SECRET_PICTURE] } });
      expect(viewed.isError).toBe(true);
      expect(JSON.stringify(viewed)).not.toContain('third stone');
      expect((await client.callTool({ name: 'pictures.view', arguments: { assetIds: [OPEN_PICTURE] } })).isError).not.toBe(true);
      await expect(client.readResource({ uri: `caotang://asset/${SECRET_PICTURE}` })).rejects.toBeDefined();
    } finally {
      await client.close();
      await server.close();
      removeDir(root);
    }
  });

  it('holds a project with no rules to nothing', async () => {
    const root = await project([]);
    const server = await startOver(root, true);
    const client = await connectClient(server.url, server.token);
    try {
      expect((await client.callTool({ name: 'notes.append', arguments: { doc: OPEN, text: 'x' } })).isError).not.toBe(true);
    } finally {
      await client.close();
      await server.close();
      removeDir(root);
    }
  });
});
