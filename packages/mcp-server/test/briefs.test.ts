/**
 * The host-model pairs at the server (agent-harness §3, "External-only rows"; extensibility §9): `scene.brief` and `dialogue.brief`
 * hand the host what Caotang's own tool would send its model, the host's model writes, and `scene.apply` and `dialogue.apply` run its
 * reply through the in-app port behind the host's confirmation. The server holds no key and makes no model call. Nothing is mocked: the
 * folder is written by the store and the client is the SDK's own, on both the 2026-07-28 round trip and the 2025 elicitation request.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Client as LegacyClient, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { Client } from '@modelcontextprotocol/client';
import { addDocument, addFolder, createEmptyManifest, createProjectState, getBody, writeProject, type PermissionRule } from '@caotang/store';

import { NodeArtifactFs } from '../src/index.js';
import {
  FERRYMAN,
  FERRYMAN_BODY,
  HARBOUR,
  HARBOUR_BODY,
  LANDING,
  LANDING_BODY,
  OPENED,
  STORM,
  STORM_BODY,
  acceptConfirm,
  cancelConfirm,
  coherenceOnDisk,
  connectClient,
  declineConfirm,
  folderBytes,
  removeDir,
  resultJson,
  seedWriting,
  startFixture,
  startOver,
  tempDir,
  type Answer,
  type Fixture,
} from './support.js';

const BLANK = 'n_B1ANK00001';
const BLANK_TWO = 'n_B1ANK00002';
const INK = ['=== reply ===', 'Thanks for the drink.', '-> END'].join('\n');
const RULE = 'No semicolons in dialogue.';
const SECRET = 'n_SECRET0001';
const SECRET_BODY = 'The keeper buried the ledger under the third stone.';

/** The data of a successful result. */
function dataOf(result: { content: readonly unknown[]; isError?: boolean | undefined }): Record<string, unknown> {
  expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
  return resultJson(result)['data'] as Record<string, unknown>;
}

/** The refusal's text, for a result with `isError` set. */
function refusalText(result: { content: readonly unknown[]; isError?: boolean | undefined }): string {
  expect(result.isError).toBe(true);
  return JSON.stringify(resultJson(result));
}

interface Brief {
  readonly briefId: string;
  readonly messages: { role: string; content: string }[];
  readonly applyWith: Record<string, unknown>;
  readonly applyTool: string;
  readonly framing: string;
}

/** A writer's project with an empty page added, so every mode of a draft has a document to run on. */
async function writerRoot(label: string): Promise<string> {
  const root = tempDir(label);
  await seedWriting(root, (state) => {
    addDocument(state, { parentId: 'manuscript', title: 'Blank Page', body: '', now: OPENED, id: BLANK });
    addDocument(state, { parentId: 'manuscript', title: 'Second Page', body: '', now: OPENED, id: BLANK_TWO });
  });
  writeFileSync(join(root, 'CAOTANG.md'), `British spelling.\n${RULE}\n`);
  return root;
}

describe('the host-model pairs over the 2026-07-28 revision', () => {
  let readOnly: Fixture;
  let writable: Fixture;
  let roClient: Client;
  let asked: string[];
  let answer: Answer;
  let rwClient: Client;

  beforeAll(async () => {
    readOnly = await startOver(await writerRoot('briefs-ro'), false);
    writable = await startOver(await writerRoot('briefs-rw'), true);
    roClient = await connectClient(readOnly.url, readOnly.token);
    asked = [];
    answer = (params) => {
      asked.push('message' in params ? params.message : '');
      return { action: 'accept', content: { confirmed: true } };
    };
    rwClient = await connectClient(writable.url, writable.token, (params) => answer(params));
  });

  afterAll(async () => {
    await roClient?.close();
    await rwClient?.close();
    for (const fixture of [readOnly, writable]) {
      await fixture?.stop();
      if (fixture !== undefined) removeDir(fixture.root);
    }
  });

  afterEach(() => {
    asked.length = 0;
    answer = (params) => {
      asked.push('message' in params ? params.message : '');
      return { action: 'accept', content: { confirmed: true } };
    };
  });

  it('lists the seven briefs in every mode, and the seven applies only with --allow-writes', async () => {
    const ro = (await roClient.listTools()).tools;
    expect(ro.map((tool) => tool.name)).toEqual(expect.arrayContaining(['scene.brief', 'synopsis.brief', 'dialogue.brief', 'shots.brief', 'continuity.brief', 'coherence.brief']));
    expect(ro.map((tool) => tool.name)).not.toEqual(expect.arrayContaining(['scene.apply']));
    for (const name of ['scene.apply', 'synopsis.apply', 'dialogue.apply', 'shots.apply', 'continuity.apply', 'coherence.apply', 'scene.draft', 'dialogue.draft', 'tool.search']) expect(ro.map((tool) => tool.name), name).not.toContain(name);

    const rw = (await rwClient.listTools()).tools;
    const byName = new Map(rw.map((tool) => [tool.name, tool]));
    for (const name of ['scene.brief', 'synopsis.brief', 'dialogue.brief', 'shots.brief', 'continuity.brief', 'coherence.brief']) expect(byName.get(name)?.annotations?.readOnlyHint, name).toBe(true);
    for (const name of ['scene.apply', 'synopsis.apply', 'dialogue.apply', 'shots.apply']) expect(byName.get(name)?.description?.startsWith('Requires user confirmation.'), name).toBe(true);
    expect(byName.get('continuity.apply')?.description?.startsWith('Requires user confirmation.')).toBe(false);
    expect(byName.get('coherence.apply')?.description?.startsWith('Requires user confirmation.')).toBe(false);
    for (const name of ['scene.apply', 'synopsis.apply', 'dialogue.apply', 'shots.apply', 'continuity.apply', 'coherence.apply']) {
      expect(byName.get(name)?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: false });
    }
    for (const name of ['scene.draft', 'dialogue.draft', 'synopsis.fill', 'tool.search', 'agent.plan']) expect(byName.has(name), name).toBe(false);
    // The server advertises no model: the tools are plain reads and writes, and tools/list does not change while it runs.
    expect(rwClient.getServerCapabilities()?.tools?.listChanged).toBe(false);
  });

  it('hands a read-only server’s host the brief, mints a handle, and leaves the folder as it was', async () => {
    const before = folderBytes(readOnly.root);
    const brief = dataOf(await roClient.callTool({ name: 'scene.brief', arguments: { doc: LANDING, instruction: 'Elena steps ashore.', mode: 'continue' } })) as unknown as Brief;
    expect(brief.briefId).toMatch(/^b_/);
    expect(brief.applyTool).toBe('scene.apply');
    expect(brief.applyWith).toEqual({ doc: LANDING, mode: 'continue', briefId: brief.briefId });
    expect(brief.framing).toContain('project data');
    const text = brief.messages.map((message) => message.content).join('\n');
    expect(text).toContain(LANDING_BODY);
    expect(text).toContain('Elena steps ashore.');
    // CAOTANG.md rides in the brief as it does in every request of the in-app agent (layer LI).
    expect(text).toContain('# Instructions');
    expect(text).toContain(RULE);
    expect(folderBytes(readOnly.root)).toEqual(before);
    // Apply is not listed here, so a call to it is not found.
    // A read-only server holds the guard in front of the tool: the write is refused as a write, and nothing is written.
    const stray = await roClient.callTool({ name: 'scene.apply', arguments: { doc: LANDING, text: 'x', mode: 'continue', briefId: brief.briefId } });
    expect(refusalText(stray)).toContain('this server is read-only');
    expect(getBody(readOnly.session.state, LANDING)).toBe(LANDING_BODY);
  });

  it('writes a continuation once the host confirms it: the question names the title and the word change and carries no prose', async () => {
    const brief = dataOf(await rwClient.callTool({ name: 'scene.brief', arguments: { doc: LANDING, instruction: 'Elena steps ashore.', mode: 'continue' } })) as unknown as Brief;
    const prose = 'Elena stepped onto the wet stones, and the island looked back.';
    const done = await rwClient.callTool({ name: 'scene.apply', arguments: { ...brief.applyWith, text: prose } });
    const data = dataOf(done);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('continue "The Landing" (+11 words)');
    expect(asked[0]).not.toContain('wet stones');
    const body = getBody(writable.session.state, LANDING);
    expect(body).toBe(`${LANDING_BODY}\n\n${prose}`);
    expect(parseOnDisk(writable.root, LANDING)).toBe(body);

    // Every row the call logged names the host's call as the caller, and the call is one undo group the app's model can undo.
    const rows = writable.session.harness.log.entries();
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.source, row.command).toBe('mcp');
    const group = (resultJson(done) as { undoGroupId?: string }).undoGroupId;
    expect(group).toBeDefined();
    expect(data['mode']).toBe('continue');
    expect(writable.session.harness.undo.undo(group ?? '').ok).toBe(true);
    expect(getBody(writable.session.state, LANDING)).toBe(LANDING_BODY);
  });

  it('drafts into an empty page and rewrites a selected passage', async () => {
    const draft = dataOf(await rwClient.callTool({ name: 'scene.brief', arguments: { doc: BLANK, instruction: 'Open at dawn.' } })) as unknown as Brief;
    expect(draft.applyWith).toEqual({ doc: BLANK, mode: 'draft', briefId: draft.briefId });
    dataOf(await rwClient.callTool({ name: 'scene.apply', arguments: { ...draft.applyWith, text: 'Dawn came grey.' } }));
    expect(getBody(writable.session.state, BLANK)).toBe('Dawn came grey.');
    expect(asked[0]).toContain('write a draft into "Blank Page" (+3 words)');

    asked.length = 0;
    const rewrite = dataOf(
      await rwClient.callTool({ name: 'scene.brief', arguments: { doc: STORM, instruction: 'Make it a boat.', mode: 'rewrite_selection', selection: { from: 0, to: 4, exact: 'Rain', prefix: '', suffix: ' on ', capturedRevision: 0 } } }),
    ) as unknown as Brief;
    dataOf(await rwClient.callTool({ name: 'scene.apply', arguments: { ...rewrite.applyWith, text: 'Sleet' } }));
    expect(getBody(writable.session.state, STORM).startsWith('Sleet on the glass.')).toBe(true);
    expect(asked[0]).toContain('rewrite a passage of "The Storm" (0 words)');
  });

  it('leaves the folder byte-identical when the host declines or cancels, and the brief still stands for a second try', async () => {
    const brief = dataOf(await rwClient.callTool({ name: 'scene.brief', arguments: { doc: LANDING, instruction: 'More.', mode: 'continue' } })) as unknown as Brief;
    const before = folderBytes(writable.root);
    for (const refuse of [declineConfirm, cancelConfirm]) {
      answer = refuse;
      const result = await rwClient.callTool({ name: 'scene.apply', arguments: { ...brief.applyWith, text: 'Never written.' } });
      expect(JSON.stringify(result.content)).toMatch(/declined|cancelled/);
      expect(folderBytes(writable.root)).toEqual(before);
    }
    expect(getBody(writable.session.state, LANDING)).not.toContain('Never written.');
    answer = acceptConfirm;
    dataOf(await rwClient.callTool({ name: 'scene.apply', arguments: { ...brief.applyWith, text: 'Written at last.' } }));
    expect(getBody(writable.session.state, LANDING)).toContain('Written at last.');
  });

  it('refuses a handle it does not hold, or whose document changed, before the host is asked, and writes nothing', async () => {
    const before = folderBytes(writable.root);
    const unknown = await rwClient.callTool({ name: 'scene.apply', arguments: { doc: STORM, text: 'x', mode: 'continue', briefId: 'b_0000000000' } });
    expect(refusalText(unknown)).toContain('is not one this server holds');
    expect(refusalText(unknown)).toContain('scene.brief');

    const brief = dataOf(await rwClient.callTool({ name: 'scene.brief', arguments: { doc: STORM, instruction: 'More rain.', mode: 'continue' } })) as unknown as Brief;
    dataOf(await rwClient.callTool({ name: 'scene.apply', arguments: { ...brief.applyWith, text: 'First.' } }));
    asked.length = 0;
    const stale = await rwClient.callTool({ name: 'scene.apply', arguments: { ...brief.applyWith, text: 'Second.' } });
    const text = refusalText(stale);
    expect(text).toContain('\\"The Storm\\" has changed since the brief');
    expect(text).not.toContain(STORM);
    expect(asked).toEqual([]);
    expect(getBody(writable.session.state, STORM)).not.toContain('Second.');
    expect(folderBytes(writable.root)).not.toEqual(before);
  });


  it('writes a synopsis batch over a real MCP client, confirms once, and refuses malformed replies before asking', async () => {
    const result = await rwClient.callTool({ name: 'synopsis.brief', arguments: { docs: [LANDING, STORM], max_words: 20 } });
    const brief = dataOf(result) as unknown as Brief & { readonly calls: readonly { readonly doc: { readonly id: string }; readonly messages: readonly { readonly content: string }[] }[] };
    expect(brief.applyTool).toBe('synopsis.apply');
    expect(brief.calls).toHaveLength(2);
    expect(brief.calls[0]?.messages.map((message) => message.content).join('\n')).toContain(LANDING_BODY);
    expect(brief.calls[1]?.messages.map((message) => message.content).join('\n')).toContain('Brief: write the synopsis');
    const reply = JSON.stringify({ items: [
      { docId: LANDING, synopsis: 'Elena returns home.' },
      { docId: STORM, synopsis: 'The lamp fails in rain.' },
    ] });
    asked.length = 0;
    const malformed = await rwClient.callTool({ name: 'synopsis.apply', arguments: { ...brief.applyWith, reply: 'not json' } });
    expect(refusalText(malformed)).toContain('not valid JSON');
    expect(asked).toEqual([]);
    const short = await rwClient.callTool({ name: 'synopsis.apply', arguments: { ...brief.applyWith, reply: JSON.stringify({ items: [{ docId: LANDING, synopsis: 'Only one.' }] }) } });
    expect(refusalText(short)).toContain('no synopsis was drafted for');
    expect(refusalText(short)).toContain('The Storm');
    expect(asked).toEqual([]);

    dataOf(await rwClient.callTool({ name: 'synopsis.apply', arguments: { ...brief.applyWith, reply } }));
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('write 2 synopses for "The Landing", "The Storm"');
    expect(asked[0]).not.toContain('Elena returns home.');
    expect(writable.session.state.manifest.tree.find((node) => node.id === LANDING)?.synopsis).toBe('Elena returns home.');
    expect(writable.session.state.manifest.tree.find((node) => node.id === STORM)?.synopsis).toBe('The lamp fails in rain.');
    const manifest = JSON.parse(readFileSync(join(writable.root, 'caotang.json'), 'utf8')) as { tree: { id: string; synopsis?: string }[] };
    expect(manifest.tree.find((node) => node.id === STORM)?.synopsis).toBe('The lamp fails in rain.');
  });

  it('plans shots from a screenplay over a real MCP client, confirms once, and writes the storyboard folder', async () => {
    const brief = dataOf(await rwClient.callTool({ name: 'shots.brief', arguments: { doc: HARBOUR, granularity: 'key-shots' } })) as unknown as Brief;
    expect(brief.applyTool).toBe('shots.apply');
    expect(brief.messages.map((message) => message.content).join('\n')).toContain(HARBOUR_BODY);
    const reply = JSON.stringify({ shots: [
      { shotSize: 'WS', cameraAngle: 'eye', cameraMovement: 'static', action: 'Elena waits at the harbour.', durationSec: 4, dialogueQuotes: [] },
      { shotSize: 'CU', action: 'Elena asks about the light.', durationSec: 3, dialogueQuotes: [] },
    ] });
    asked.length = 0;
    const notJson = await rwClient.callTool({ name: 'shots.apply', arguments: { ...brief.applyWith, reply: 'Here are the shots.' } });
    expect(refusalText(notJson)).toContain('not JSON');
    const noShots = await rwClient.callTool({ name: 'shots.apply', arguments: { ...brief.applyWith, reply: '{"shots":[]}' } });
    expect(refusalText(noShots)).toContain('no shots were proposed');
    expect(asked).toEqual([]);

    dataOf(await rwClient.callTool({ name: 'shots.apply', arguments: { ...brief.applyWith, reply: `\`\`\`json\n${reply}\n\`\`\`` } }));
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('create 2 storyboard shots for "Harbour"');
    expect(asked[0]).not.toContain('Elena waits at the harbour.');
    const folder = writable.session.state.manifest.tree.find((node) => node.type === 'folder' && node.title === 'Harbour — Shots');
    expect(folder).toBeDefined();
    expect(writable.session.state.manifest.tree.filter((node) => node.parentId === folder?.id)).toHaveLength(2);
    const second = await rwClient.callTool({ name: 'shots.apply', arguments: { ...brief.applyWith, reply } });
    expect(refusalText(second)).toContain('already has its shots folder');
    expect(asked).toHaveLength(1);
    expect(writable.session.state.manifest.tree.filter((node) => node.type === 'folder' && node.title === 'Harbour — Shots')).toHaveLength(1);
  });

  it('writes one video prompt over a real MCP client, confirms once, and refuses malformed replies before asking', async () => {
    let shot = writable.session.state.manifest.tree.find((node) => node.type === 'shot');
    if (shot === undefined) {
      const shotsBrief = dataOf(await rwClient.callTool({ name: 'shots.brief', arguments: { doc: HARBOUR } })) as unknown as Brief;
      const shotsReply = JSON.stringify({ shots: [{ shotSize: 'WS', cameraAngle: 'eye', cameraMovement: 'static', action: 'Elena waits at the harbour.', durationSec: 4, dialogueQuotes: [] }] });
      dataOf(await rwClient.callTool({ name: 'shots.apply', arguments: { ...shotsBrief.applyWith, reply: shotsReply } }));
      shot = writable.session.state.manifest.tree.find((node) => node.type === 'shot');
    }
    expect(shot).toBeDefined();
    const brief = dataOf(await rwClient.callTool({ name: 'prompt.brief', arguments: { shot: shot?.id, vendor: 'runway-gen4', instruction: 'Keep it quiet.' } })) as unknown as Brief & { outputSchema?: unknown };
    expect(brief.applyTool).toBe('prompt.apply');
    expect(brief.messages[0]?.content).toContain('Runway');
    expect(brief.messages[1]?.content).toContain('Elena waits at the harbour.');
    expect(brief.outputSchema).toMatchObject({ type: 'object', additionalProperties: false });
    const reply = JSON.stringify({ subject: 'Elena', action: 'waits at the harbour', context: 'night', style: 'quiet realism' });
    asked.length = 0;
    const malformed = await rwClient.callTool({ name: 'prompt.apply', arguments: { ...brief.applyWith, reply: 'not json' } });
    expect(refusalText(malformed)).toContain('prompt.draft reply is not usable');
    expect(asked).toEqual([]);
    dataOf(await rwClient.callTool({ name: 'prompt.apply', arguments: { ...brief.applyWith, reply } }));
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('write the runway-gen4 video prompt');
    expect(asked[0]).not.toContain('quiet realism');
    const written = writable.session.state.manifest.tree.find((node) => node.id === shot?.id);
    expect(JSON.stringify(written?.shot)).toContain('quiet realism');

    const variantBrief = dataOf(await rwClient.callTool({ name: 'prompt.brief', arguments: { shot: shot?.id, vendor: 'runway-gen4', variation: 'lighting' } })) as unknown as Brief & { outputSchema?: unknown; field?: string; current?: string };
    expect(variantBrief.applyTool).toBe('prompt.apply');
    expect(variantBrief.field).toBe('prompt.style');
    expect(variantBrief.current).toBe('quiet realism');
    expect(variantBrief.messages[0]?.content).toContain('alternatives');
    expect(variantBrief.messages[1]?.content).toContain('The part to vary is the lighting');
    expect(variantBrief.outputSchema).toMatchObject({ required: ['alternatives'] });
    const variantReply = JSON.stringify({ alternatives: ['hard noon light', 'soft dawn light', 'blue night light'] });
    asked.length = 0;
    const malformedVariant = await rwClient.callTool({ name: 'prompt.apply', arguments: { ...variantBrief.applyWith, reply: 'not json', pick: 'x' } });
    expect(refusalText(malformedVariant)).toContain('prompt.variant reply is not usable');
    const missingPick = await rwClient.callTool({ name: 'prompt.apply', arguments: { ...variantBrief.applyWith, reply: variantReply } });
    expect(refusalText(missingPick)).toContain('needs pick');
    const wrongPick = await rwClient.callTool({ name: 'prompt.apply', arguments: { ...variantBrief.applyWith, reply: variantReply, pick: 'candlelight' } });
    expect(refusalText(wrongPick)).toContain('not one of the three alternatives');
    expect(asked).toEqual([]);
    dataOf(await rwClient.callTool({ name: 'prompt.apply', arguments: { ...variantBrief.applyWith, reply: variantReply, pick: 'soft dawn light' } }));
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('write the lighting variant of the runway-gen4 video prompt');
    expect(asked[0]).not.toContain('soft dawn light');
    const varied = writable.session.state.manifest.tree.find((node) => node.id === shot?.id);
    expect(JSON.stringify(varied?.shot)).toContain('soft dawn light');
    expect(JSON.stringify(varied?.shot)).toContain('waits at the harbour');
  });


  it('records continuity findings over a real MCP client without asking for confirmation or writing the manuscript', async () => {
    const before = folderBytes(writable.root);
    const brief = dataOf(await rwClient.callTool({ name: 'continuity.brief', arguments: { scope: [LANDING, STORM], aspects: ['timeline'] } })) as unknown as Brief & { outputSchema?: unknown };
    expect(brief.applyTool).toBe('continuity.apply');
    expect(brief.applyWith).toEqual({ scope: [LANDING, STORM], aspects: ['timeline'], briefId: brief.briefId });
    expect(brief.outputSchema).toMatchObject({ title: 'Continuity findings' });
    expect(brief.messages.map((message) => message.content).join('\n')).toContain(LANDING_BODY);
    asked.length = 0;
    const malformed = await rwClient.callTool({ name: 'continuity.apply', arguments: { ...brief.applyWith, reply: 'not json' } });
    expect(refusalText(malformed)).toContain('not valid JSON');
    expect(folderBytes(writable.root)).toEqual(before);
    const reply = JSON.stringify({ findings: [{ aspect: 'timeline', severity: 'major', docs: ['The Landing'], quote: 'The ferry was late', note: 'The next chapter says it was early.' }] });
    const done = dataOf(await rwClient.callTool({ name: 'continuity.apply', arguments: { ...brief.applyWith, reply } }));
    expect(done).toMatchObject({ count: 1, aspects: ['timeline'] });
    expect(asked).toEqual([]);
    const after = folderBytes(writable.root);
    expect(after).not.toEqual(before);
    for (const [path, text] of Object.entries(before)) if (path.startsWith('docs/')) expect(after[path], path).toBe(text);
    const coherence = JSON.parse(readFileSync(join(writable.root, 'coherence.json'), 'utf8')) as { findings: { checkId: string; severity: string; evidence: { docId: string; quote: string }[] }[]; runs: { kind: string; checkIds: string[] }[] };
    expect(coherence.runs.at(-1)).toMatchObject({ kind: 'llm', checkIds: ['llm:timeline-plot'] });
    expect(coherence.findings.at(-1)).toMatchObject({ checkId: 'llm:timeline-plot', severity: 'error' });
    expect(coherence.findings.at(-1)?.evidence[0]).toMatchObject({ docId: LANDING, quote: 'The ferry was late' });
    const roundTripped = coherenceOnDisk(writable.root);
    expect(roundTripped.findings).toHaveLength(1);
    expect(roundTripped.findings[0]?.evidence).toHaveLength(1);
  });

  it('runs the two-phase coherence review over a real MCP client and writes only derived findings', async () => {
    const root = await writerRoot('coherence-rw');
    const server = await startOver(root, true);
    const client = await connectClient(server.url, server.token, (params) => answer(params));
    try {
      const before = folderBytes(root);
      const brief = dataOf(await client.callTool({ name: 'coherence.brief', arguments: { scope: { mode: 'full' }, categories: ['factual'] } })) as unknown as {
        briefId: string;
        applyWith: Record<string, unknown>;
        outputSchema: unknown;
        documents: { docId: string; prompt: { system: string; user: string; jsonSchemaHint: unknown } }[];
      };
      const briefedIds = brief.documents.map((document) => document.docId);
      expect(briefedIds.slice(0, 3)).toEqual([LANDING, STORM, HARBOUR]);
      expect(brief.documents[0]?.prompt.user).toContain(LANDING_BODY);
      expect(brief.documents[1]?.prompt.user).toContain(STORM_BODY);
      expect(brief.documents[0]?.prompt.jsonSchemaHint).toMatchObject({ required: ['spans'] });
      expect(brief.outputSchema).toEqual(brief.documents[0]?.prompt.jsonSchemaHint);

      const extraction = Object.fromEntries(briefedIds.map((docId) => [docId, JSON.stringify({ spans: [] })]));
      extraction[LANDING] = JSON.stringify({ spans: [{ docId: LANDING, from: 0, to: 30, quote: 'The ferry was late, as always.', category: 'factual', note: 'ferry timing' }] });
      extraction[STORM] = JSON.stringify({ spans: [{ docId: STORM, from: 25, to: 41, quote: 'The lamp failed.', category: 'factual', note: 'lamp state' }] });
      asked.length = 0;
      const extracted = dataOf(await client.callTool({ name: 'coherence.apply', arguments: { ...brief.applyWith, extraction } })) as {
        phase: string;
        outputSchema: unknown;
        applyWith: Record<string, unknown>;
        batches: { pairIds: string[]; prompt: { system: string; user: string; jsonSchemaHint: unknown } }[];
      };
      expect(extracted.phase).toBe('verification');
      expect(extracted.batches).toHaveLength(1);
      expect(extracted.outputSchema).toEqual(extracted.batches[0]?.prompt.jsonSchemaHint);
      expect(extracted.batches[0]?.pairIds).toEqual(['p1']);
      expect(extracted.batches[0]?.prompt.user).toContain('The ferry was late, as always.');
      expect(extracted.batches[0]?.prompt.user).toContain('The lamp failed.');
      expect(folderBytes(root)).toEqual(before);
      expect(asked).toEqual([]);

      const malformed = await client.callTool({ name: 'coherence.apply', arguments: { ...extracted.applyWith, extraction, verification: ['not json'] } });
      expect(refusalText(malformed)).toContain('the reply is not JSON');
      expect(folderBytes(root)).toEqual(before);
      expect(asked).toEqual([]);

      const verification = JSON.stringify({
        verdicts: [{
          pairId: 'p1',
          verdict: 'contradictory',
          reasoning: 'The ferry timing conflicts with the lamp failure.',
          evidence: [
            { docId: LANDING, from: 0, to: 30, quote: 'The ferry was late, as always.' },
            { docId: STORM, from: 25, to: 41, quote: 'The lamp failed.' },
          ],
          factGroup: { entity: 'Elena', attribute: 'arrival' },
        }],
      });
      const direct = await client.callTool({ name: 'coherence.apply', arguments: { ...brief.applyWith, extraction, verification: [verification] } });
      expect(refusalText(direct)).toContain('has not formed verification prompts');
      const done = dataOf(await client.callTool({ name: 'coherence.apply', arguments: { ...extracted.applyWith, extraction, verification: [verification] } }));
      expect(done).toMatchObject({ phase: 'complete', status: 'complete', findingsUpserted: 1 });
      expect(asked).toEqual([]);
      const after = folderBytes(root);
      expect(after).not.toEqual(before);
      for (const [path, text] of Object.entries(before)) if (path.startsWith('docs/')) expect(after[path], path).toBe(text);
      const coherence = coherenceOnDisk(root);
      expect(coherence.runs.at(-1)).toMatchObject({ kind: 'llm', model: 'external-model', status: 'complete', checkIds: ['llm:factual'] });
      expect(coherence.findings.at(-1)).toMatchObject({ checkId: 'llm:factual', severity: 'error', reasoning: 'The ferry timing conflicts with the lamp failure.' });
      expect(coherence.findings.at(-1)?.evidence).toEqual([
        { docId: LANDING, quote: 'The ferry was late, as always.', from: 0, to: 30 },
        { docId: STORM, quote: 'The lamp failed.', from: 25, to: 41 },
      ]);
    } finally {
      await client.close();
      await server.stop();
      removeDir(root);
    }
  });

  it('refuses what scene.draft would refuse, with the in-app words, in a brief and in an apply', async () => {
    const refused = await rwClient.callTool({ name: 'scene.brief', arguments: { doc: LANDING, instruction: 'Again.' } });
    expect(refusalText(refused)).toContain('mode draft needs an empty document');
    const brief = dataOf(await rwClient.callTool({ name: 'scene.brief', arguments: { doc: BLANK_TWO, instruction: 'Again.' } })) as unknown as Brief;
    const filled = dataOf(await rwClient.callTool({ name: 'scene.brief', arguments: { doc: BLANK_TWO, instruction: 'x', mode: 'continue' } })) as unknown as Brief;
    dataOf(await rwClient.callTool({ name: 'scene.apply', arguments: { ...filled.applyWith, text: 'Now it has text.' } }));
    asked.length = 0;
    const late = await rwClient.callTool({ name: 'scene.apply', arguments: { ...brief.applyWith, text: 'Draft over text.' } });
    expect(refusalText(late)).toContain('has changed since the brief');
    expect(asked).toEqual([]);
    // The reply is held to the in-app output limit, and the limit is in the schema the host reads.
    const schema = (await rwClient.listTools()).tools.find((tool) => tool.name === 'scene.apply')?.inputSchema as unknown as { properties: { text: { maxLength: number } } };
    expect(schema.properties.text.maxLength).toBe(16384);
    const fresh = dataOf(await rwClient.callTool({ name: 'scene.brief', arguments: { doc: BLANK_TWO, instruction: 'x', mode: 'continue' } })) as unknown as Brief;
    const long = await rwClient.callTool({ name: 'scene.apply', arguments: { ...fresh.applyWith, text: 'a'.repeat(16385) } });
    expect(refusalText(long)).toContain('limit 16384');
  });

  it('writes the host’s Ink into a dialogue container behind the same confirmation, and refuses Ink that does not compile', async () => {
    const brief = dataOf(await rwClient.callTool({ name: 'dialogue.brief', arguments: { doc: 'Ferryman', instruction: 'A thank-you.', target_lines: 3 } })) as unknown as Brief;
    expect(brief.applyTool).toBe('dialogue.apply');
    expect(brief.messages[0]?.content).toContain('Ink');
    expect(brief.messages.map((message) => message.content).join('\n')).toContain('The ferryman nods.');

    const broken = await rwClient.callTool({ name: 'dialogue.apply', arguments: { ...brief.applyWith, ink: ['=== reply ===', '* [Unclosed choice', '-> END'].join('\n') } });
    expect(refusalText(broken)).toMatch(/compile/i);
    expect(asked).toEqual([]);
    expect(getBody(writable.session.state, FERRYMAN)).toBe(FERRYMAN_BODY);

    dataOf(await rwClient.callTool({ name: 'dialogue.apply', arguments: { ...brief.applyWith, ink: INK } }));
    expect(asked[0]).toContain('add dialogue to "Ferryman" (+');
    expect(asked[0]).not.toContain('Thanks for the drink.');
    expect(getBody(writable.session.state, FERRYMAN)).toContain('Thanks for the drink.');
  });

  it('refuses an apply from a host that did not declare elicitation, and writes nothing', async () => {
    const brief = dataOf(await rwClient.callTool({ name: 'scene.brief', arguments: { doc: BLANK, instruction: 'x', mode: 'continue' } })) as unknown as Brief;
    const silent = await connectClient(writable.url, writable.token);
    try {
      const before = folderBytes(writable.root);
      const refused = await silent.callTool({ name: 'scene.apply', arguments: { ...brief.applyWith, text: 'Unconfirmed.' } });
      expect(refusalText(refused)).toContain('needs your confirmation');
      expect(folderBytes(writable.root)).toEqual(before);
    } finally {
      await silent.close();
    }
  });
});

/** The body of a document as the folder holds it. */
function parseOnDisk(root: string, id: string): string {
  const text = readFileSync(join(root, 'docs', `${id}.md`), 'utf8');
  return text.slice(text.indexOf('\n---\n', 4) + 5).replace(/^\n/, '').replace(/\n$/, '');
}

describe('the host-model pairs over a 2025-era connection', () => {
  const open: Fixture[] = [];
  afterEach(async () => {
    for (const fixture of open.splice(0)) {
      await fixture.stop();
      removeDir(fixture.root);
    }
  });

  it('asks the host over elicitation/create, names the title and the word change only, and writes on accept', async () => {
    const fixture = await startOver(await writerRoot('briefs-legacy'), true);
    open.push(fixture);
    const asked: string[] = [];
    const client = new LegacyClient({ name: 'legacy-host-test', version: '0.0.0' }, { capabilities: { elicitation: {} }, versionNegotiation: { mode: 'legacy' } });
    client.setRequestHandler('elicitation/create', (request) => {
      asked.push(request.params.message);
      return { action: 'accept', content: { confirmed: true } };
    });
    await client.connect(new StreamableHTTPClientTransport(new URL(fixture.url), { requestInit: { headers: { authorization: `Bearer ${fixture.token}` } } }));
    try {
      const brief = dataOf(await client.callTool({ name: 'scene.brief', arguments: { doc: LANDING, instruction: 'Elena steps ashore.', mode: 'continue' } })) as unknown as Brief;
      dataOf(await client.callTool({ name: 'scene.apply', arguments: { ...brief.applyWith, text: 'She stepped ashore.' } }));
      expect(asked).toHaveLength(1);
      expect(asked[0]).toContain('continue "The Landing" (+3 words)');
      expect(asked[0]).not.toContain('stepped ashore');
      expect(getBody(fixture.session.state, LANDING)).toBe(`${LANDING_BODY}\n\nShe stepped ashore.`);
      // The same handle is stale once the text moved.
      const stale = await client.callTool({ name: 'scene.apply', arguments: { ...brief.applyWith, text: 'Again.' } });
      expect(refusalText(stale)).toContain('has changed since the brief');
      expect(asked).toHaveLength(1);
    } finally {
      await client.close();
    }
  }, 30_000);

  it('leaves the folder byte-identical when the 2025-era host declines', async () => {
    const fixture = await startOver(await writerRoot('briefs-legacy-no'), true);
    open.push(fixture);
    const client = new LegacyClient({ name: 'legacy-host-test', version: '0.0.0' }, { capabilities: { elicitation: {} }, versionNegotiation: { mode: 'legacy' } });
    client.setRequestHandler('elicitation/create', () => ({ action: 'decline' }));
    await client.connect(new StreamableHTTPClientTransport(new URL(fixture.url), { requestInit: { headers: { authorization: `Bearer ${fixture.token}` } } }));
    try {
      const brief = dataOf(await client.callTool({ name: 'scene.brief', arguments: { doc: LANDING, instruction: 'x', mode: 'continue' } })) as unknown as Brief;
      const before = folderBytes(fixture.root);
      const result = await client.callTool({ name: 'scene.apply', arguments: { ...brief.applyWith, text: 'Declined.' } });
      expect(JSON.stringify(result.content)).toContain('declined');
      expect(folderBytes(fixture.root)).toEqual(before);
    } finally {
      await client.close();
    }
  }, 30_000);
});

describe('the project’s rules hold for the host-model pairs', () => {
  const ACT_ONE = 'n_ACT1ANE001';
  const ACT_TWO = 'n_ACT2TW0001';
  const OPEN = 'n_0PEN000001';
  const LOCK: PermissionRule = { effect: 'deny', tool: 'scene.draft', scope: { subtree: ACT_ONE }, access: 'write', note: 'Locked for my editor' };
  const HIDE: PermissionRule = { effect: 'deny', tool: 'scene.draft', scope: { subtree: ACT_TWO }, access: 'read', note: 'Private' };

  async function ruled(rules: unknown): Promise<string> {
    const root = tempDir('briefs-rules');
    mkdirSync(root, { recursive: true });
    const fs = new NodeArtifactFs(root);
    const state = createProjectState(createEmptyManifest('Rules', OPENED));
    addFolder(state, { parentId: 'manuscript', title: 'Act 1', now: OPENED, id: ACT_ONE });
    addFolder(state, { parentId: 'manuscript', title: 'Act 2', now: OPENED, id: ACT_TWO });
    addDocument(state, { parentId: ACT_ONE, title: 'The Open Scene', body: 'Fog.', now: OPENED, id: OPEN });
    addDocument(state, { parentId: ACT_TWO, title: 'The Secret Scene', body: SECRET_BODY, now: OPENED, id: SECRET, synopsis: 'A ledger.' });
    await writeProject(fs, state, { now: OPENED });
    const path = join(root, 'caotang.json');
    const manifest = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    manifest['agent'] = { rules };
    writeFileSync(path, JSON.stringify(manifest, null, 2));
    return root;
  }

  it('keeps a read-denied chapter out of every message of a brief, and refuses a brief of it', async () => {
    const root = await ruled([HIDE]);
    const server = await startOver(root, false);
    const client = await connectClient(server.url, server.token);
    try {
        const brief = await client.callTool({ name: 'scene.brief', arguments: { doc: OPEN, instruction: 'Carry on.', mode: 'continue', include_forward_outline: true } });
        const text = JSON.stringify(brief);
        expect(text).toContain('Fog.');
        expect(text).not.toContain(SECRET_BODY);
        expect(text).not.toContain('Secret');
        const refused = await client.callTool({ name: 'scene.brief', arguments: { doc: SECRET, instruction: 'Carry on.', mode: 'continue' } });
        expect(refusalText(refused)).toContain('Private');
        expect(JSON.stringify(refused)).not.toContain(SECRET_BODY);
    } finally {
      await client.close();
      await server.close();
      removeDir(root);
    }
  });

  it('does not name a read-denied document an apply reaches by a title prefix, and writes nothing', async () => {
    const root = await ruled([HIDE]);
    const server = await startOver(root, true);
    const asked: string[] = [];
    const client = await connectClient(server.url, server.token, (params) => {
      asked.push(JSON.stringify(params));
      return { action: 'accept', content: { confirmed: true } };
    });
    try {
      const brief = dataOf(await client.callTool({ name: 'scene.brief', arguments: { doc: OPEN, instruction: 'More.', mode: 'continue' } })) as unknown as Brief;
      const before = folderBytes(root);
      const refused = await client.callTool({ name: 'scene.apply', arguments: { ...brief.applyWith, doc: 'The Secret S', text: 'More fog.' } });
      expect(refusalText(refused)).toContain('off limits');
      expect(JSON.stringify(refused)).not.toContain('Secret');
      expect(asked).toEqual([]);
      expect(folderBytes(root)).toEqual(before);
    } finally {
      await client.close();
      await server.close();
      removeDir(root);
    }
  });

  it('refuses an apply into a locked chapter that the rule names for scene.draft, and writes nothing', async () => {
    const root = await ruled([LOCK]);
    const server = await startOver(root, true);
    const asked: string[] = [];
    const client = await connectClient(server.url, server.token, (params) => {
      asked.push(JSON.stringify(params));
      return { action: 'accept', content: { confirmed: true } };
    });
    try {
      const brief = dataOf(await client.callTool({ name: 'scene.brief', arguments: { doc: OPEN, instruction: 'More.', mode: 'continue' } })) as unknown as Brief;
      const before = folderBytes(root);
      const refused = await client.callTool({ name: 'scene.apply', arguments: { ...brief.applyWith, text: 'More fog.' } });
      expect(refusalText(refused)).toContain('Locked for my editor');
      expect(asked).toEqual([]);
      expect(folderBytes(root)).toEqual(before);
    } finally {
      await client.close();
      await server.close();
      removeDir(root);
    }
  });
});

describe('a server that starts with writes off, and a project with nothing to brief', () => {
  it('serves briefs from an empty project and says so when the document is missing', async () => {
    const fixture = await startFixture({ label: 'briefs-empty', allowWrites: false, seed: true });
    const client = await connectClient(fixture.url, fixture.token);
    try {
      const missing = await client.callTool({ name: 'scene.brief', arguments: { doc: 'Nowhere', instruction: 'x' } });
      expect(refusalText(missing)).toContain('not-found');
    } finally {
      await client.close();
      await fixture.close();
    }
  });
});
