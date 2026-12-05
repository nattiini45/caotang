/**
 * The host-model pairs (agent-harness §3, "External-only rows"): `scene.brief` and `dialogue.brief` return what the in-app tool would
 * send its model, and `scene.apply` and `dialogue.apply` run the host's reply through the in-app ports. The golden half runs the agent
 * loop on a mock provider and holds the brief to the messages that provider received. It pins the first-turn case: a fresh session, the
 * default context budgets and no skill loaded. A later turn adds the earlier-turns layer and a loaded skill adds its block.
 */

import { textOf } from '@caotang/gateway';
import { draftScript, userTextOf } from '@caotang/gateway/mock';
import type { ChatMessage, MessageContent } from '@caotang/gateway';
import { describe, expect, it } from 'vitest';

import { addDocument, getBody, getRevision, setBody, type ProjectState } from '@caotang/store';

import { BRIEF_CAP, BRIEF_TTL_MS, briefRefusal, createAgentPorts, createAgentSession, createBriefLedger, createBriefPorts, createContextPort, createProductHarness, draftModeRefusal, metadataFor, mirroredToolNames, plannerTools, type Harness, type RulesProvider } from '../src/index.js';
import { continuityRole, dialogueRole, sceneRole } from '../src/agent/drafting.js';
import { deriveRole, deriveUserText, storyboardOf } from '../src/agent/storyboard-model.js';
import { heldBrief } from '../src/tools/briefs.js';
import { withResultChecks } from '../src/testing.js';
import { SYNOPSIS_TOOL_METADATA, createSynopsisBriefPorts, parseSynopsisReply, synopsisBriefRefusal, synopsisToolEntries } from '../src/tools/synopsis-external.js';
import { PROMPT_TOOL_METADATA, createPromptBriefPorts, promptToolEntries } from '../src/tools/prompt-external.js';
import { CONTINUITY_TOOL_METADATA, continuityToolEntries, createContinuityBriefPorts } from '../src/tools/continuity-external.js';
import { COHERENCE_TOOL_METADATA, coherenceBriefRefusal, coherenceToolEntries, createCoherenceBriefPorts } from '../src/tools/coherence-external.js';
import { ALL_TOOL_METADATA } from './all-tool-metadata.js';
import { BRIEF_REPLY_MAX_CHARS } from '../src/tools/ports.js';
import { callId, checkedHarness, CHAPTER_TWO, clock, ENTRY, FRIEND, LANDING, LANDING_BODY, makeState, OPENED, refusalOf, run, snapshotOf, STORM, valueOf } from './fixtures.js';
import { stagePromptDraft, stagePromptVariant } from '@caotang/video-prompt-pack';
import { mockGateway } from './agent/gateway.js';
import { steps, transcript } from './agent/scripts.js';

const TAVERN = 'n_TAVERN0001';
const INK = ['=== reply ===', 'Thanks for the drink.', '-> END'].join('\n');
const OTHER_INK = ['=== other ===', 'Hello.', '-> END'].join('\n');
const INSTRUCTIONS ='British spelling. Elena never swears.';

/** The fixture project, with the writer's CAOTANG.md and a dialogue container, so the briefs carry the layers a real project has. */
function project(): ProjectState {
  const state = makeState();
  state.agentFiles = { instructions: { path: 'CAOTANG.md', text: INSTRUCTIONS }, memory: [], declined: new Map(), unreadable: [] };
  addDocument(state, { id: TAVERN, parentId: 'manuscript', title: 'Tavern', type: 'dialogue', body: '', now: OPENED });
  return state;
}

function hostOf(state: ProjectState, rules?: RulesProvider, ledger = createBriefLedger({ now: () => clock.now() })) {
  const harness = withResultChecks(createProductHarness({
    state,
    ports: 'external',
    externalWrites: true,
    externalPorts: { ...createBriefPorts({ ledger }), ...createSynopsisBriefPorts({ ledger }), ...createPromptBriefPorts({ ledger }), ...createContinuityBriefPorts({ ledger, now: clock.now }), ...createCoherenceBriefPorts({ ledger, now: clock.now }) },
    additionalEntries: new Map([...synopsisToolEntries(), ...promptToolEntries(), ...continuityToolEntries(), ...coherenceToolEntries()]),
    clock: clock.now,
    ...(rules === undefined ? {} : { rules }),
  }));
  return { harness, ledger };
}

/** A brief, as an external host asks for it. */
function brief(harness: Harness, name: string, params: Record<string, unknown>) {
  return valueOf(harness.external.call({ name, callId: `brief-${Math.random()}`, params }, { turnId: 'mcp-turn' }));
}

/** An apply, as the host's confirmation lets it through. */
function apply(harness: Harness, name: string, params: Record<string, unknown>) {
  return run(harness, name, params, { permission: { confirmed: true } });
}

interface Brief {
  readonly briefId: string;
  readonly applyTool: string;
  readonly messages: ChatMessage[];
  readonly applyWith: Record<string, unknown>;
  readonly droppedContext: string[];
  readonly framing: string;
  readonly expiresAt: string;
}

const briefOf = (data: unknown): Brief => data as Brief;

describe('the brief ledger', () => {
  it('mints a b_ handle that carries its kind, focus and revision, and holds it for 30 minutes', () => {
    let at = 1_000;
    const ledger = createBriefLedger({ now: () => at });
    const record = ledger.mint({ kind: 'scene', focus: LANDING, revision: 3, digest: 'd' });
    expect(record.id).toMatch(/^b_[0-9A-HJKMNP-TV-Z]{10}$/);
    expect(record.expiresAt).toBe(1_000 + BRIEF_TTL_MS);
    expect(ledger.recall(record.id, 'scene')).toMatchObject({ ok: true, value: { focus: LANDING, revision: 3 } });
    at += BRIEF_TTL_MS - 1;
    expect(ledger.recall(record.id, 'scene').ok).toBe(true);
    at += 1;
    const expired = ledger.recall(record.id, 'scene');
    expect(expired.ok).toBe(false);
    expect(!expired.ok && expired.error.message).toContain('expired after 30 minutes');
  });

  it('refuses an id it did not mint, and a brief of the other kind, with the tool to ask again', () => {
    const ledger = createBriefLedger();
    const unknown = ledger.recall('b_0000000000', 'scene');
    expect(!unknown.ok && unknown.error.message).toContain('is not one this server holds');
    expect(!unknown.ok && unknown.error.correctiveHint).toContain('scene.brief');
    const record = ledger.mint({ kind: 'dialogue', focus: TAVERN, revision: 0, digest: 'd' });
    const wrong = ledger.recall(record.id, 'scene');
    expect(!wrong.ok && wrong.error.message).toContain('is a dialogue brief');
  });

  it('quotes the lifetime it was given in its refusals, not the default', () => {
    let at = 0;
    const ledger = createBriefLedger({ now: () => at, ttlMs: 2 * 60_000 });
    const record = ledger.mint({ kind: 'scene', focus: LANDING, revision: 0, digest: 'd' });
    expect(record.expiresAt).toBe(2 * 60_000);
    at = 2 * 60_000;
    const expired = ledger.recall(record.id, 'scene');
    expect(!expired.ok && expired.error.message).toContain('expired after 2 minutes');
    const unknown = ledger.recall('b_0000000000', 'scene');
    expect(!unknown.ok && unknown.error.message).toContain('held in memory for 2 minutes');
  });

  it('holds at most its cap, letting the oldest go first, and drops expired briefs when it mints', () => {
    let at = 0;
    const ledger = createBriefLedger({ now: () => at, cap: 3 });
    const ids = [0, 1, 2, 3].map(() => ledger.mint({ kind: 'scene', focus: LANDING, revision: 0, digest: 'd' }).id);
    expect(ledger.size).toBe(3);
    expect(ledger.recall(ids[0] as string, 'scene').ok).toBe(false);
    expect(ledger.recall(ids[3] as string, 'scene').ok).toBe(true);
    at = BRIEF_TTL_MS;
    ledger.mint({ kind: 'scene', focus: LANDING, revision: 0, digest: 'd' });
    expect(ledger.size).toBe(1);
    expect(BRIEF_CAP).toBe(64);
  });

  it('keeps a digest of the messages, never the messages', () => {
    const { harness, ledger } = hostOf(project());
    const data = briefOf(brief(harness, 'scene.brief', { doc: LANDING, instruction: 'Open on the ferry.', mode: 'continue' }).data);
    const record = ledger.recall(data.briefId, 'scene');
    expect(record.ok && JSON.stringify(record.value)).not.toContain('ferry');
  });
});

describe('the registry column', () => {
  const rows = ALL_TOOL_METADATA.filter((meta) => meta.externalOnly === true).map((meta) => meta.name);

  it('marks the host-model rows external-only, with the derived-state applies write-auto', () => {
    expect(rows).toEqual(['scene.brief', 'scene.apply', 'synopsis.brief', 'synopsis.apply', 'shots.brief', 'shots.apply', 'prompt.brief', 'prompt.apply', 'continuity.brief', 'continuity.apply', 'coherence.brief', 'coherence.apply', 'dialogue.brief', 'dialogue.apply']);
    expect(rows.map((name) => ALL_TOOL_METADATA.find((meta) => meta.name === name)?.risk)).toEqual(['read', 'write-confirm', 'read', 'write-confirm', 'read', 'write-confirm', 'read', 'write-confirm', 'read', 'write-auto', 'read', 'write-auto', 'read', 'write-confirm']);
    for (const name of rows) expect(ALL_TOOL_METADATA.find((meta) => meta.name === name), name).toMatchObject({ surface: 'extension', load: 'deferred' });
    expect(metadataFor('scene.brief')?.mirrors).toBe('scene.draft');
    expect(SYNOPSIS_TOOL_METADATA.find((meta) => meta.name === 'synopsis.brief')?.mirrors).toBe('synopsis.fill');
    expect(PROMPT_TOOL_METADATA.find((meta) => meta.name === 'prompt.brief')?.mirrors).toEqual(['prompt.draft', 'prompt.variant']);
    expect(CONTINUITY_TOOL_METADATA.find((meta) => meta.name === 'continuity.brief')?.mirrors).toBe('continuity.scan');
    expect(COHERENCE_TOOL_METADATA.find((meta) => meta.name === 'coherence.brief')?.mirrors).toBe('coherence.review');
    expect(metadataFor('dialogue.apply')?.mirrors).toBe('dialogue.draft');
  });

  it('states the apply rows’ reply limit in characters, as the params and the refusal do', () => {
    for (const name of ['scene.apply', 'dialogue.apply'] as const) {
      const description = metadataFor(name)?.description ?? '';
      expect(description, name).toContain(`${BRIEF_REPLY_MAX_CHARS} characters`);
      expect(description, name).not.toContain('tokens is refused');
    }
  });

  it('ties every external-only row to the in-app row it mirrors, which is itself in-app', () => {
    for (const meta of ALL_TOOL_METADATA.filter((entry) => entry.externalOnly === true)) {
      expect(meta.mirrors, meta.name).toBeDefined();
      for (const mirrored of mirroredToolNames(meta)) expect(metadataFor(mirrored)?.externalOnly, `${meta.name} mirrors ${mirrored}`).toBeUndefined();
    }
  });

  it('is not offered to the in-app planner, even with every tool loaded, and not found by tool.search', () => {
    const app = checkedHarness({ state: project(), ports: createAgentPorts(), clock: clock.now });
    expect(plannerTools(app.tools(), { all: true }).map((tool) => tool.name)).not.toEqual(expect.arrayContaining(['scene.brief']));
    for (const name of rows) expect(plannerTools(app.tools(), { all: true }).map((tool) => tool.name), name).not.toContain(name);

    // On a host that wires the ports, the rows are still not the planner's and not the search's.
    const { harness } = hostOf(project());
    expect(harness.tools().filter((tool) => tool.externalOnly === true && tool.wired).map((tool) => tool.name)).toEqual(rows);
    for (const name of rows) expect(plannerTools(harness.tools(), { all: true }).map((tool) => tool.name), name).not.toContain(name);
    const found = valueOf(run(harness, 'tool.search', { query: 'brief apply scene dialogue draft host' }));
    expect(JSON.stringify(found.data)).not.toMatch(/scene\.(brief|apply)|dialogue\.(brief|apply)/);
    harness.preload('turn-preload', rows);
    expect(harness.loadedNativeTools().map((tool) => tool.name)).toEqual([]);
  });

  it('leaves the first-load rows unwired and keeps the host-only synopsis rows out where no host joins them', () => {
    const app = createProductHarness({ state: project(), ports: 'agent', externalPorts: createBriefPorts({ ledger: createBriefLedger() }) });
    const plain = createProductHarness({ state: project(), ports: 'external' });
    const firstLoadRows = rows.filter((name) => !['synopsis.brief','synopsis.apply','prompt.brief','prompt.apply','continuity.brief','continuity.apply','coherence.brief','coherence.apply'].includes(name));
    for (const harness of [app, plain]) {
      for (const name of firstLoadRows) expect(harness.tools().find((tool) => tool.name === name)?.wired, name).toBe(false);
      expect(harness.tools().find((tool) => tool.name === 'synopsis.brief')).toBeUndefined();
      expect(harness.tools().find((tool) => tool.name === 'synopsis.apply')).toBeUndefined();
      expect(harness.tools().find((tool) => tool.name === 'prompt.brief')).toBeUndefined();
      expect(harness.tools().find((tool) => tool.name === 'prompt.apply')).toBeUndefined();
      expect(harness.tools().find((tool) => tool.name === 'continuity.brief')).toBeUndefined();
      expect(harness.tools().find((tool) => tool.name === 'continuity.apply')).toBeUndefined();
    }
  });
});

/**
 * The messages with the envelope ids made one. A turn's envelopes carry its own id, and a brief's the fixed one (a host's prompt has no
 * turn); every other byte is the same.
 */
const sameBytes = (messages: readonly { readonly role: string; readonly content: MessageContent }[]) =>
  messages.map(({ role, content }) => ({ role, content: textOf(content).split(/ id="[0-9A-F]{12}"/).join(' id="N"') }));

describe('a brief is what the in-app tool sends its model', () => {
  /** The messages the agent loop sent the mock provider for one planned step, and the state it drafted from. */
  async function inApp(step: { tool: string; params: Record<string, unknown> }, marker: string) {
    const seen: ChatMessage[][] = [];
    const state = project();
    const intent = 'Draft it.';
    const gateway = await mockGateway([
      transcript(intent, [steps({ tool: step.tool, params: step.params, expect: 'the draft is written' })]),
      draftScript((req) => {
        const responseFormat = step.tool === 'continuity.scan' ? req.responseFormat !== 'text' : req.responseFormat === 'text';
        if (responseFormat && userTextOf(req).includes(marker)) {
          seen.push([...req.messages]);
          if (step.tool === 'continuity.scan') return '{"findings":[]}';
          return step.tool === 'dialogue.draft' ? INK : 'Rain, then more rain.';
        }
        return undefined;
      }),
    ]);
    const harness = checkedHarness({ state, ports: createAgentPorts(), clock: clock.now });
    const session = createAgentSession({ harness, gateway, context: createContextPort({ state }), decide: async () => ({ action: 'approve' }), sessionId: 'golden' });
    await session.submit(intent);
    // The loop may ask again after a retry of the card; every call it made is the same message list.
    expect(seen.length).toBeGreaterThan(0);
    for (const sent of seen) expect(sent).toEqual(seen[0]);
    return seen[0] as ChatMessage[];
  }

  it.each<[string, Record<string, unknown>, string]>([
    ['draft', { doc: FRIEND, instruction: 'Open on the ferry.' }, 'Open on the ferry.'],
    ['continue', { doc: LANDING, instruction: 'Elena steps ashore.', mode: 'continue', target_words: 120 }, 'Elena steps ashore.'],
    ['forward outline', { doc: LANDING, instruction: 'Close the chapter.', mode: 'continue', include_forward_outline: true }, 'Close the chapter.'],
  ])('scene.brief, mode %s: the messages are the ones the loop sends', async (_label, params, marker) => {
    const sent = await inApp({ tool: 'scene.draft', params }, marker);
    const { harness } = hostOf(project());
    const data = briefOf(brief(harness, 'scene.brief', params).data);
    expect(sameBytes(data.messages)).toEqual(sameBytes(sent));
    expect(textOf(data.messages[0]?.content ?? '').startsWith(sceneRole(params['target_words'] as number | undefined, undefined, (params['mode'] ?? 'draft') as 'draft'))).toBe(true);
  });

  it('scene.brief, rewrite_selection: the selection is quoted as the loop quotes it', async () => {
    const selection = { from: 4, to: 9, exact: 'ferry', prefix: 'The ', suffix: ' was', capturedRevision: 0 };
    const params = { doc: LANDING, instruction: 'Make it a boat.', mode: 'rewrite_selection', selection };
    const sent = await inApp({ tool: 'scene.draft', params }, 'Make it a boat.');
    const { harness } = hostOf(project());
    const data = briefOf(brief(harness, 'scene.brief', params).data);
    expect(sameBytes(data.messages)).toEqual(sameBytes(sent));
    expect(data.applyWith).toEqual({ doc: LANDING, mode: 'rewrite_selection', selection, briefId: data.briefId });
  });

  it('dialogue.brief: the messages are the ones the loop sends', async () => {
    const params = { doc: TAVERN, instruction: 'A thank-you.', target_lines: 4 };
    const sent = await inApp({ tool: 'dialogue.draft', params }, 'A thank-you.');
    const { harness } = hostOf(project());
    const data = briefOf(brief(harness, 'dialogue.brief', params).data);
    expect(sameBytes(data.messages)).toEqual(sameBytes(sent));
    expect(textOf(data.messages[0]?.content ?? '').startsWith(dialogueRole(4))).toBe(true);
  });

  it('carries CAOTANG.md and the codex as the in-app assembly does, names itself project data, and says what it dropped', () => {
    const { harness } = hostOf(project());
    const data = briefOf(brief(harness, 'scene.brief', { doc: LANDING, instruction: 'Elena steps ashore.', mode: 'continue' }).data);
    const text = data.messages.map((message) => message.content).join('\n');
    expect(text).toContain(INSTRUCTIONS);
    expect(text).toContain('The keeper.');
    expect(data.framing).toContain('project data');
    expect(data.droppedContext).toEqual(expect.any(Array));
    expect(data.expiresAt).toBe(new Date(clock.now() + BRIEF_TTL_MS).toISOString());
  });

  it('answers the same for a screenplay scene as the loop does: the role names Fountain', () => {
    const state = project();
    addDocument(state, { id: 'n_SCRN000001', parentId: 'manuscript', title: 'Harbour', kind: 'screenplay', body: 'INT. HARBOUR - NIGHT\n\nELENA waits.\n', now: OPENED });
    const { harness } = hostOf(state);
    const data = briefOf(brief(harness, 'scene.brief', { doc: 'Harbour', instruction: 'More.', mode: 'continue' }).data);
    expect(textOf(data.messages[0]?.content ?? '').startsWith(sceneRole(undefined, 'screenplay', 'continue'))).toBe(true);
    expect(data.messages[0]?.content).toContain('Fountain');
  });


  it('continuity.brief: the messages are the ones continuity.scan sends', async () => {
    const params = { scope: [LANDING, STORM], aspects: ['timeline'] };
    const sent = await inApp({ tool: 'continuity.scan', params }, 'timeline');
    const { harness } = hostOf(project());
    const data = briefOf(brief(harness, 'continuity.brief', params).data);
    expect(sameBytes(data.messages)).toEqual(sameBytes(sent));
    expect(textOf(data.messages[0]?.content ?? '').startsWith(continuityRole(['timeline']))).toBe(true);
    expect(data.applyWith).toEqual({ scope: [LANDING, STORM], aspects: ['timeline'], briefId: data.briefId });
  });
});


describe('synopsis.brief and synopsis.apply', () => {
  interface SynopsisBriefData {
    readonly briefId: string;
    readonly docs: readonly { readonly id: string; readonly title: string }[];
    readonly revisions: Readonly<Record<string, number>>;
    readonly calls: readonly { readonly doc: { readonly id: string; readonly title: string }; readonly messages: ChatMessage[]; readonly droppedContext: string[] }[];
    readonly applyWith: Record<string, unknown>;
    readonly applyTool: string;
  }
  const synopsisBriefOf = (data: unknown): SynopsisBriefData => data as SynopsisBriefData;

  /** The per-document messages the agent loop sent for one synopsis.fill step. */
  async function inAppSynopsis(params: Record<string, unknown>, count: number) {
    const seen: ChatMessage[][] = [];
    const state = project();
    const intent = 'Fill the synopses.';
    const gateway = await mockGateway([
      transcript(intent, [steps({ tool: 'synopsis.fill', params, expect: 'the synopses are written' })]),
      draftScript((req) => {
        if (req.responseFormat === 'text' && userTextOf(req).includes('Brief: write the synopsis')) {
          seen.push([...req.messages]);
          return 'A short synopsis.';
        }
        return undefined;
      }),
    ]);
    const harness = checkedHarness({ state, ports: createAgentPorts(), clock: clock.now });
    const session = createAgentSession({ harness, gateway, context: createContextPort({ state }), decide: async () => ({ action: 'approve' }), sessionId: 'golden' });
    await session.submit(intent);
    const unique: ChatMessage[][] = [];
    for (const messages of seen) if (!unique.some((prior) => JSON.stringify(prior) === JSON.stringify(messages))) unique.push(messages);
    expect(unique).toHaveLength(count);
    return unique;
  }

  it('returns one exact message list per document, as the loop sends them', async () => {
    const params = { docs: [LANDING, STORM], source: 'both', max_words: 20 };
    const sent = await inAppSynopsis(params, 2);
    const { harness } = hostOf(project());
    const data = synopsisBriefOf(brief(harness, 'synopsis.brief', params).data);
    expect(data.applyTool).toBe('synopsis.apply');
    expect(data.docs.map((doc) => doc.id)).toEqual([LANDING, STORM]);
    expect(data.calls.map((call) => sameBytes(call.messages))).toEqual(sent.map((messages) => sameBytes(messages)));
    expect(data.calls.every((call) => call.messages.every((message) => Object.keys(message).sort().join(',') === 'content,role'))).toBe(true);
    expect(data.calls[0]?.droppedContext).toEqual(expect.any(Array));
    expect(data.revisions[LANDING]).toBe(getRevision(project(), LANDING));
    expect(data.applyWith).toEqual({ docs: [LANDING, STORM], source: 'both', max_words: 20, briefId: data.briefId });
  });

  it('accepts a synopsis within 2,000 code points even when emoji take more UTF-16 units', () => {
    const state = project();
    const { harness } = hostOf(state);
    const given = synopsisBriefOf(brief(harness, 'synopsis.brief', { docs: [LANDING] }).data);
    const emoji = Array.from({ length: 50 }, () => '😀'.repeat(21)).join(' ');
    expect([...emoji]).toHaveLength(1099);
    expect(emoji.length).toBeGreaterThan(2000);
    const done = valueOf(apply(harness, 'synopsis.apply', { ...given.applyWith, reply: JSON.stringify({ items: [{ docId: LANDING, synopsis: emoji }] }) }));
    expect(done.data).toMatchObject({ count: 1 });
    expect(state.manifest.tree.find((node) => node.id === LANDING)?.synopsis).toBe(emoji);
  });

  it('refuses a batch that names the same document twice, even under another reference', () => {
    const { harness } = hostOf(project());
    const duplicate = refusalOf(harness.external.call({ name: 'synopsis.brief', callId: 'duplicate-docs', params: { docs: [LANDING, 'The Landing'] } }, { turnId: 'mcp-turn' }));
    expect(duplicate.code).toBe('invalid-params');
    expect(duplicate.message).toContain('"The Landing" is named twice');

    const given = synopsisBriefOf(brief(harness, 'synopsis.brief', { docs: [LANDING] }).data);
    const duplicateApply = refusalOf(apply(harness, 'synopsis.apply', { ...given.applyWith, docs: [LANDING, 'The Landing'], reply: JSON.stringify({ items: [{ docId: LANDING, synopsis: 'One.' }] }) }));
    expect(duplicateApply.message).toContain('"The Landing" is named twice');
  });

  it('applies the word limit before the synopsis character limit, as the in-app generation does', () => {
    const long = Array.from({ length: 60 }, () => 'x'.repeat(35)).join(' ');
    expect(long.length).toBeGreaterThan(2000);
    const parsed = parseSynopsisReply(JSON.stringify({ items: [{ docId: LANDING, synopsis: long }] }), 50);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.items[0]?.synopsis.split(' ')).toHaveLength(50);
      expect(parsed.value.items[0]?.synopsis.length).toBeLessThanOrEqual(2000);
    }
  });

  it('returns one document at the full default synopsis assembly size with its notes instead of hitting the read cap', () => {
    const state = project();
    setBody(state, LANDING, `${'harbour rain lamp ferry '.repeat(6500)}end`);
    state.manifest.tree.find((node) => node.id === LANDING)!.notes = 'x'.repeat(50_000);
    const { harness } = hostOf(state);
    const outcome = harness.external.call({ name: 'synopsis.brief', callId: 'large-brief', params: { docs: [LANDING] } }, { turnId: 'mcp-turn' });
    expect(outcome.ok, !outcome.ok ? outcome.error.message : undefined).toBe(true);
    if (outcome.ok) expect(JSON.stringify(outcome.value.data).length).toBeGreaterThan(80_000);
  });

  it('keeps the document text out of a notes-only brief, and refuses notes-only for a document without notes', () => {
    const { harness } = hostOf(project());
    const data = synopsisBriefOf(brief(harness, 'synopsis.brief', { docs: [LANDING], source: 'notes' }).data);
    const sent = data.calls[0]?.messages.map((message) => message.content).join('\n') ?? '';
    expect(sent).toContain('Fix pacing in the last three paragraphs.');
    expect(sent).toContain('The text of this document is not sent');
    expect(sent).not.toContain(LANDING_BODY);
    const bare = refusalOf(harness.external.call({ name: 'synopsis.brief', callId: 'notes-bare', params: { docs: [STORM], source: 'notes' } }, { turnId: 'mcp-turn' }));
    expect(bare.message).toContain('The Storm has no notes');
    expect(bare.message).toContain('source "notes"');
  });

  it('writes a valid batch through synopsis.fill behind confirmation, and undo restores every synopsis', () => {
    const state = project();
    const before = snapshotOf(state);
    const { harness } = hostOf(state);
    const given = synopsisBriefOf(brief(harness, 'synopsis.brief', { docs: [LANDING, STORM], max_words: 20 }).data);
    const reply = JSON.stringify({ items: [
      { docId: LANDING, synopsis: 'Elena returns home.' },
      { docId: STORM, synopsis: 'The lamp fails in rain.' },
    ] });
    const done = valueOf(apply(harness, 'synopsis.apply', { ...given.applyWith, reply }));
    expect(done.data).toMatchObject({ count: 2 });
    expect(state.manifest.tree.find((node) => node.id === LANDING)?.synopsis).toBe('Elena returns home.');
    expect(state.manifest.tree.find((node) => node.id === STORM)?.synopsis).toBe('The lamp fails in rain.');
    expect(harness.undo.undo(done.undoGroupId ?? '').ok).toBe(true);
    expect(snapshotOf(state)).toBe(before);
  });

  it('refuses malformed, missing and extra rows with nothing written', () => {
    const state = project();
    const before = snapshotOf(state);
    const { harness } = hostOf(state);
    const given = synopsisBriefOf(brief(harness, 'synopsis.brief', { docs: [LANDING, STORM] }).data);
    const malformed = refusalOf(apply(harness, 'synopsis.apply', { ...given.applyWith, reply: 'not json' }));
    expect(malformed.message).toContain('not valid JSON');
    const missing = refusalOf(apply(harness, 'synopsis.apply', { ...given.applyWith, reply: JSON.stringify({ items: [{ docId: LANDING, synopsis: 'Only one.' }] }) }));
    expect(missing.message).toContain('no synopsis was drafted for "The Storm"');
    const extra = refusalOf(apply(harness, 'synopsis.apply', { ...given.applyWith, reply: JSON.stringify({ items: [
      { docId: LANDING, synopsis: 'One.' },
      { docId: STORM, synopsis: 'Two.' },
      { docId: FRIEND, synopsis: 'Three.' },
    ] }) }));
    expect(extra.message).toContain('outside the brief');
    const duplicate = refusalOf(apply(harness, 'synopsis.apply', { ...given.applyWith, reply: JSON.stringify({ items: [
      { docId: LANDING, synopsis: 'One.' },
      { docId: LANDING, synopsis: 'Again.' },
    ] }) }));
    expect(duplicate.message).toContain('names a document twice');
    const blank = refusalOf(apply(harness, 'synopsis.apply', { ...given.applyWith, reply: JSON.stringify({ items: [
      { docId: LANDING, synopsis: 'One.' },
      { docId: STORM, synopsis: '   ' },
    ] }) }));
    expect(blank.message).toContain('the synopsis reply was refused');
    const missingReply = refusalOf(apply(harness, 'synopsis.apply', { ...given.applyWith }));
    expect(missingReply.message).toContain('params.reply is required');
    const extraKey = refusalOf(apply(harness, 'synopsis.apply', { ...given.applyWith, reply: JSON.stringify({ items: [
      { docId: LANDING, synopsis: 'One.' },
      { docId: STORM, synopsis: 'Two.' },
    ], extra: true }) }));
    expect(extraKey.message).toContain('the synopsis reply takes no param');
    const stillTooLong = refusalOf(apply(harness, 'synopsis.apply', { ...given.applyWith, reply: JSON.stringify({ items: [
      { docId: LANDING, synopsis: Array.from({ length: 50 }, () => 'x'.repeat(45)).join(' ') },
      { docId: STORM, synopsis: 'Two.' },
    ] }) }));
    expect(stillTooLong.code).toBe('limit-exceeded');
    expect(stillTooLong.message).toContain('over 2000 characters');
    expect(snapshotOf(state)).toBe(before);
  });

  it('leaves a schema-invalid docs list to schema validation in the pre-ask brief check', () => {
    const state = project();
    const { ledger } = hostOf(state);
    expect(synopsisBriefRefusal(ledger, { docs: [LANDING, 4], briefId: 'brief', reply: '{}' }, state)).toBeUndefined();
  });

  it('refuses a synopsis or notes edit since the brief before anything is written', () => {
    const state = project();
    const { harness } = hostOf(state);
    const given = synopsisBriefOf(brief(harness, 'synopsis.brief', { docs: [LANDING] }).data);
    const reply = JSON.stringify({ items: [{ docId: LANDING, synopsis: 'One.' }] });
    const node = state.manifest.tree.find((candidate) => candidate.id === LANDING);
    expect(node).toBeDefined();

    node!.notes = 'A later note.';
    const notesStale = refusalOf(apply(harness, 'synopsis.apply', { ...given.applyWith, reply }));
    expect(notesStale.code).toBe('revision-conflict');
    expect(notesStale.message).toContain('"The Landing" has changed since the brief');

    node!.notes = '';
    node!.synopsis = 'A newer synopsis.';
    const synopsisStale = refusalOf(apply(harness, 'synopsis.apply', { ...given.applyWith, reply }));
    expect(synopsisStale.code).toBe('revision-conflict');
    expect(synopsisStale.message).toContain('"The Landing" has changed since the brief');
    expect(state.manifest.tree.find((candidate) => candidate.id === LANDING)?.synopsis).toBe('A newer synopsis.');
  });

  it('refuses a reply when the shared assembly context changed since the brief', () => {
    const state = project();
    const { harness } = hostOf(state);
    const given = synopsisBriefOf(brief(harness, 'synopsis.brief', { docs: [STORM] }).data);
    const reply = JSON.stringify({ items: [{ docId: STORM, synopsis: 'Two.' }] });
    setBody(state, LANDING, 'The earlier crossing changed.');
    const stale = refusalOf(apply(harness, 'synopsis.apply', { ...given.applyWith, reply }));
    expect(stale.code).toBe('revision-conflict');
    expect(stale.message).toContain('context the synopsis brief assembled has changed');
    expect(state.manifest.tree.find((node) => node.id === STORM)?.synopsis).toBe('');
  });

  it('refuses a changed batch shape and a stale document by title before anything is written', () => {
    const state = project();
    const { harness } = hostOf(state);
    const given = synopsisBriefOf(brief(harness, 'synopsis.brief', { docs: [LANDING, STORM] }).data);
    const reply = JSON.stringify({ items: [
      { docId: LANDING, synopsis: 'One.' },
      { docId: STORM, synopsis: 'Two.' },
    ] });
    const changed = refusalOf(apply(harness, 'synopsis.apply', { ...given.applyWith, source: 'text', reply }));
    expect(changed.message).toContain('another synopsis batch or another source');
    setBody(state, STORM, 'Rain, harder now.');
    const stale = refusalOf(apply(harness, 'synopsis.apply', { ...given.applyWith, reply }));
    expect(stale.code).toBe('revision-conflict');
    expect(stale.message).toContain('"The Storm" has changed since the brief');
    expect(state.manifest.tree.find((node) => node.id === LANDING)?.synopsis).toBe('Elena returns to the island.');
    expect(state.manifest.tree.find((node) => node.id === STORM)?.synopsis).toBe('');
  });
});

describe('shots.brief and shots.apply', () => {
  const SCENE = 'n_SCRN000001';
  const BODY = 'INT. HARBOUR - NIGHT\n\nELENA waits.\n\nELENA\nI was gone nine years.\n';
  const REPLY = JSON.stringify({ shots: [
    { shotSize: 'WS', cameraAngle: 'eye', cameraMovement: 'static', action: 'Elena waits at the harbour.', durationSec: 4, dialogueQuotes: ['ELENA waits.'] },
    { shotSize: 'CU', action: 'Elena speaks.', durationSec: 3, dialogueQuotes: ['I was gone nine years.'] },
  ] });

  function screenplayState(): ProjectState {
    const state = project();
    addDocument(state, { id: SCENE, parentId: 'manuscript', title: 'Harbour', kind: 'screenplay', body: BODY, now: OPENED });
    return state;
  }

  it('returns the messages shots.derive sends, with the scene and the derive contract', () => {
    const { harness } = hostOf(screenplayState());
    const data = briefOf(brief(harness, 'shots.brief', { doc: 'Harbour', granularity: 'full-coverage', styleNote: 'handheld and tight' }).data);
    expect(data.applyTool).toBe('shots.apply');
    expect(data.messages).toEqual([
      { role: 'system', content: deriveRole('full-coverage') },
      { role: 'user', content: deriveUserText('Harbour', BODY, 'handheld and tight') },
    ]);
    expect(data.applyWith).toEqual({ doc: SCENE, granularity: 'full-coverage', styleNote: 'handheld and tight', briefId: data.briefId });
  });

  it('writes a valid reply through the storyboard planner behind confirmation, and undo removes it', () => {
    const state = screenplayState();
    const before = snapshotOf(state);
    const { harness } = hostOf(state);
    const given = briefOf(brief(harness, 'shots.brief', { doc: 'Harbour' }).data);
    const done = valueOf(apply(harness, 'shots.apply', { ...given.applyWith, reply: REPLY }));
    const folder = state.manifest.tree.find((node) => node.type === 'folder' && node.title === 'Harbour — Shots');
    expect(folder).toBeDefined();
    expect(state.manifest.tree.filter((node) => node.parentId === folder?.id)).toHaveLength(2);
    expect(done.undoGroupId).toBeDefined();
    const second = refusalOf(apply(harness, 'shots.apply', { ...given.applyWith, reply: REPLY }));
    expect(second.message).toContain('"Harbour" already has its shots folder "Harbour — Shots"');
    expect(state.manifest.tree.filter((node) => node.type === 'folder' && node.title === 'Harbour — Shots')).toHaveLength(1);
    expect(harness.undo.undo(done.undoGroupId ?? '').ok).toBe(true);
    expect(snapshotOf(state)).toBe(before);
  });

  it('refuses malformed JSON and a shot the storyboard planner refuses, with nothing written', () => {
    const state = screenplayState();
    const before = snapshotOf(state);
    const { harness } = hostOf(state);
    const given = briefOf(brief(harness, 'shots.brief', { doc: 'Harbour' }).data);
    const malformed = refusalOf(apply(harness, 'shots.apply', { ...given.applyWith, reply: 'not json' }));
    expect(malformed.message).toContain('the reply was not JSON');
    const bad = refusalOf(apply(harness, 'shots.apply', { ...given.applyWith, reply: JSON.stringify({ shots: [{ shotSize: 'XXL', action: 'Bad.' }] }) }));
    expect(bad.message).toContain('shot 1:');
    expect(snapshotOf(state)).toBe(before);
  });

  it('names both scenes when a brief is used for another scene', () => {
    const state = screenplayState();
    addDocument(state, { id: 'n_SCRN000002', parentId: 'manuscript', title: 'Breakwater', kind: 'screenplay', body: BODY, now: OPENED });
    const { harness } = hostOf(state);
    const given = briefOf(brief(harness, 'shots.brief', { doc: 'Harbour' }).data);
    const mismatch = refusalOf(apply(harness, 'shots.apply', { ...given.applyWith, doc: 'Breakwater', reply: REPLY }));
    expect(mismatch.message).toContain('was made for "Harbour", and this call names "Breakwater"');
  });

  it('refuses a stale brief by the scene title, and different derive arguments, before anything is written', () => {
    const state = screenplayState();
    const { harness } = hostOf(state);
    const given = briefOf(brief(harness, 'shots.brief', { doc: 'Harbour' }).data);
    const changed = refusalOf(apply(harness, 'shots.apply', { ...given.applyWith, granularity: 'full-coverage', reply: REPLY }));
    expect(changed.message).toContain('different derive arguments');
    const written = valueOf(apply(harness, 'shots.apply', { ...given.applyWith, reply: REPLY }));
    expect(harness.undo.undo(written.undoGroupId ?? '').ok).toBe(true);
    setBody(state, SCENE, `${BODY}\nThe gull cries.\n`);
    const stale = refusalOf(apply(harness, 'shots.apply', { ...given.applyWith, reply: REPLY }));
    expect(stale.message).toContain('"Harbour" has changed since the brief');
  });
});

describe('prompt.brief and prompt.apply', () => {
  const SCENE = 'n_SCRN000001';
  const BODY = 'INT. HARBOUR - NIGHT\n\nELENA waits.\n\nELENA\nI was gone nine years.\n';
  const SHOTS_REPLY = JSON.stringify({ shots: [
    { shotSize: 'WS', cameraAngle: 'eye', cameraMovement: 'static', action: 'Elena waits at the harbour.', durationSec: 4, dialogueQuotes: ['ELENA waits.'] },
  ] });
  const PROMPT_REPLY = JSON.stringify({ subject: 'Elena', action: 'waits at the harbour', context: 'night', style: 'quiet realism' });

  function stateWithShot() {
    const state = project();
    addDocument(state, { id: SCENE, parentId: 'manuscript', title: 'Harbour', kind: 'screenplay', body: BODY, now: OPENED });
    const host = hostOf(state);
    const given = briefOf(brief(host.harness, 'shots.brief', { doc: 'Harbour' }).data);
    valueOf(apply(host.harness, 'shots.apply', { ...given.applyWith, reply: SHOTS_REPLY }));
    const shot = state.manifest.tree.find((node) => node.type === 'shot');
    if (shot === undefined) throw new Error('fixture made no shot');
    return { state, ...host, shotId: shot.id };
  }

  it('returns the exact messages prompt.draft sends for the same shot, with the reply schema', async () => {
    const { state, harness, shotId } = stateWithShot();
    const data = briefOf(brief(harness, 'prompt.brief', { shot: shotId, vendor: 'runway-gen4', instruction: 'Keep it quiet.' }).data) as Brief & { outputSchema?: unknown };
    expect(data.applyTool).toBe('prompt.apply');
    const seen: { system: string; user: string }[] = [];
    await stagePromptDraft({ shotIds: [shotId], vendor: 'runway-gen4', instruction: 'Keep it quiet.' }, storyboardOf(state), {
      model: 'test',
      complete: async (request) => {
        seen.push({ system: request.system, user: request.user });
        return { content: '{}' };
      },
    });
    expect(data.messages).toEqual([
      { role: 'system', content: seen[0]?.system },
      { role: 'user', content: seen[0]?.user },
    ]);
    expect(data.applyWith).toEqual({ shot: shotId, vendor: 'runway-gen4', instruction: 'Keep it quiet.', briefId: data.briefId });
    expect(data.outputSchema).toMatchObject({ type: 'object', additionalProperties: false });
  });

  it('writes a valid reply through the prompt commit behind confirmation, and undo restores the shot', () => {
    const { state, harness, shotId } = stateWithShot();
    const before = snapshotOf(state);
    const given = briefOf(brief(harness, 'prompt.brief', { shot: shotId, vendor: 'runway-gen4' }).data);
    const done = valueOf(apply(harness, 'prompt.apply', { ...given.applyWith, reply: PROMPT_REPLY }));
    expect(done.data).toMatchObject({ vendor: 'runway-gen4', writes: 1 });
    const shot = state.manifest.tree.find((node) => node.id === shotId);
    expect(JSON.stringify(shot?.shot)).toContain('quiet realism');
    expect(harness.undo.undo(done.undoGroupId ?? '').ok).toBe(true);
    expect(snapshotOf(state)).toBe(before);
  });

  it('refuses malformed JSON with the parser’s own message, and writes nothing', () => {
    const { state, harness, shotId } = stateWithShot();
    const before = snapshotOf(state);
    const given = briefOf(brief(harness, 'prompt.brief', { shot: shotId, vendor: 'runway-gen4' }).data);
    const malformed = refusalOf(apply(harness, 'prompt.apply', { ...given.applyWith, reply: 'not json' }));
    expect(malformed.message).toContain('prompt.draft reply is not usable: the reply is not JSON');
    const picked = refusalOf(apply(harness, 'prompt.apply', { ...given.applyWith, reply: PROMPT_REPLY, pick: 'quiet realism' }));
    expect(picked.message).toContain('takes no pick');
    expect(snapshotOf(state)).toBe(before);
  });

  it('keeps read-denied covered script and codex entries out of the brief', () => {
    const { state, shotId } = stateWithShot();
    const entry = state.manifest.codex?.find((candidate) => candidate.name === 'Elena');
    if (entry === undefined) throw new Error('fixture has no Elena entry');
    entry.attachments = [SCENE];
    (entry as typeof entry & { visualRefs: string[] }).visualRefs = ['asset-hidden'];
    const { harness } = hostOf(state, () => ({ rules: [{ effect: 'deny', tool: 'prompt.draft', scope: { subtree: SCENE }, access: 'read', source: 'project' }] }));
    const data = briefOf(brief(harness, 'prompt.brief', { shot: shotId, vendor: 'runway-gen4' }).data);
    const text = JSON.stringify(data.messages);
    expect(text).not.toContain('I was gone nine years');
    expect(text).not.toContain('The keeper.');
  });

  it('refuses a brief minted before another prompt write reached the same shot', () => {
    const { harness, shotId } = stateWithShot();
    const first = briefOf(brief(harness, 'prompt.brief', { shot: shotId, vendor: 'runway-gen4' }).data);
    const second = briefOf(brief(harness, 'prompt.brief', { shot: shotId, vendor: 'runway-gen4' }).data);
    valueOf(apply(harness, 'prompt.apply', { ...first.applyWith, reply: PROMPT_REPLY }));
    const stale = refusalOf(apply(harness, 'prompt.apply', { ...second.applyWith, reply: PROMPT_REPLY }));
    expect(stale.code).toBe('revision-conflict');
  });

  it('refuses another vendor and a changed storyboard context before anything is written', () => {
    const { state, harness, shotId } = stateWithShot();
    const given = briefOf(brief(harness, 'prompt.brief', { shot: shotId, vendor: 'runway-gen4' }).data);
    const wrong = refusalOf(apply(harness, 'prompt.apply', { ...given.applyWith, vendor: 'veo-3.1', reply: PROMPT_REPLY }));
    expect(wrong.message).toContain('another shot, vendor, creative direction or variation');
    const node = state.manifest.tree.find((candidate) => candidate.id === shotId);
    if (node?.shot !== undefined) node.shot = { ...node.shot, action: 'Elena runs.' };
    const stale = refusalOf(apply(harness, 'prompt.apply', { ...given.applyWith, reply: PROMPT_REPLY }));
    expect(stale.code).toBe('revision-conflict');
    expect(stale.message).toContain('storyboard context the prompt brief assembled has changed');
  });

  it('returns the exact messages prompt.variant sends, with the alternatives schema and the varied field', async () => {
    const { state, harness, shotId } = stateWithShot();
    const drafted = briefOf(brief(harness, 'prompt.brief', { shot: shotId, vendor: 'runway-gen4' }).data);
    valueOf(apply(harness, 'prompt.apply', { ...drafted.applyWith, reply: PROMPT_REPLY }));
    const data = briefOf(brief(harness, 'prompt.brief', { shot: shotId, vendor: 'runway-gen4', variation: 'lighting' }).data) as Brief & { outputSchema?: unknown; field?: string; current?: string; variation?: string };
    expect(data.variation).toBe('lighting');
    expect(data.field).toBe('prompt.style');
    expect(data.current).toBe('quiet realism');
    expect(data.applyWith).toEqual({ shot: shotId, vendor: 'runway-gen4', variation: 'lighting', briefId: data.briefId });
    const seen: { system: string; user: string; schema?: unknown }[] = [];
    await stagePromptVariant({ shot: shotId, vendor: 'runway-gen4', variation: 'lighting' }, storyboardOf(state), {
      model: 'test',
      complete: async (request) => {
        seen.push({ system: request.system, user: request.user, schema: request.jsonSchemaHint });
        return { content: '{"alternatives":["a","b","c"]}' };
      },
    });
    expect(data.messages).toEqual([
      { role: 'system', content: seen[0]?.system },
      { role: 'user', content: seen[0]?.user },
    ]);
    expect(data.outputSchema).toEqual(seen[0]?.schema);
  });

  it('refuses a variant with creative direction, and one for a shot that has no prompt, before a brief is minted', () => {
    const { harness, shotId } = stateWithShot();
    const both = refusalOf(harness.external.call({ name: 'prompt.brief', callId: 'variant-both', params: { shot: shotId, vendor: 'runway-gen4', variation: 'style', instruction: 'x' } }, { turnId: 'mcp-turn' }));
    expect(both.message).toContain('takes variation, not instruction');
    const noPrompt = refusalOf(harness.external.call({ name: 'prompt.brief', callId: 'variant-empty', params: { shot: shotId, vendor: 'runway-gen4', variation: 'style' } }, { turnId: 'mcp-turn' }));
    expect(noPrompt.message).toContain('Run prompt.draft on it first');
  });

  it('writes the picked variant through the shared pick path, refuses another value, and undo restores the prompt', () => {
    const { state, harness, shotId } = stateWithShot();
    const drafted = briefOf(brief(harness, 'prompt.brief', { shot: shotId, vendor: 'runway-gen4' }).data);
    valueOf(apply(harness, 'prompt.apply', { ...drafted.applyWith, reply: PROMPT_REPLY }));
    const before = snapshotOf(state);
    const reply = JSON.stringify({ alternatives: ['hard noon light', 'soft dawn light', 'blue night light'] });
    const given = briefOf(brief(harness, 'prompt.brief', { shot: shotId, vendor: 'runway-gen4', variation: 'lighting' }).data);
    const missing = refusalOf(apply(harness, 'prompt.apply', { ...given.applyWith, reply }));
    expect(missing.message).toContain('needs pick');
    const wrong = refusalOf(apply(harness, 'prompt.apply', { ...given.applyWith, reply, pick: 'candlelight' }));
    expect(wrong.message).toContain('not one of the three alternatives');
    const long = 'soft dawn light'.padEnd(1200, ' x');
    const invalid = refusalOf(apply(harness, 'prompt.apply', { ...given.applyWith, reply: JSON.stringify({ alternatives: [long, 'soft dawn light', 'blue night light'] }), pick: long }));
    expect(invalid.message).toContain('prompt.variant reply is not usable:');
    const done = valueOf(apply(harness, 'prompt.apply', { ...given.applyWith, reply, pick: 'soft dawn light' }));
    expect(done.data).toMatchObject({ vendor: 'runway-gen4', writes: 1 });
    const shot = state.manifest.tree.find((node) => node.id === shotId);
    expect(JSON.stringify(shot?.shot)).toContain('soft dawn light');
    expect(JSON.stringify(shot?.shot)).toContain('waits at the harbour');
    const stale = refusalOf(apply(harness, 'prompt.apply', { ...given.applyWith, reply, pick: 'blue night light' }));
    expect(stale.code).toBe('revision-conflict');
    expect(harness.undo.undo(done.undoGroupId ?? '').ok).toBe(true);
    expect(snapshotOf(state)).toBe(before);
  });

  it('holds a read-deny and a write-deny written for prompt.variant to the host pair', () => {
    const { state, harness: setup, shotId } = stateWithShot();
    const drafted = briefOf(brief(setup, 'prompt.brief', { shot: shotId, vendor: 'runway-gen4' }).data);
    valueOf(apply(setup, 'prompt.apply', { ...drafted.applyWith, reply: PROMPT_REPLY }));
    const readDenied = hostOf(state, () => ({ rules: [{ effect: 'deny', tool: 'prompt.variant', scope: { subtree: shotId }, access: 'read', source: 'project' }] })).harness;
    expect(refusalOf(readDenied.external.call({ name: 'prompt.brief', callId: 'variant-read-denied', params: { shot: shotId, vendor: 'runway-gen4', variation: 'style' } }, { turnId: 'mcp-turn' })).code).toBe('permission-denied');

    const writeDenied = hostOf(state, () => ({ rules: [{ effect: 'deny', tool: 'prompt.variant', scope: { subtree: shotId }, access: 'write', source: 'project' }] })).harness;
    const given = briefOf(brief(writeDenied, 'prompt.brief', { shot: shotId, vendor: 'runway-gen4', variation: 'style' }).data);
    const refused = refusalOf(apply(writeDenied, 'prompt.apply', { ...given.applyWith, reply: '{"alternatives":["a","b","c"]}', pick: 'a' }));
    expect(refused.code).toBe('permission-denied');
    expect(JSON.stringify(state.manifest.tree.find((node) => node.id === shotId)?.shot)).not.toContain('"style":"a"');
  });

  it('keeps an already-invalid vendor record applyable when the pick does not introduce a new validation error', () => {
    const { state, harness, shotId } = stateWithShot();
    const longSubject = 'Elena at the harbour '.repeat(40).trim();
    const drafted = briefOf(brief(harness, 'prompt.brief', { shot: shotId, vendor: 'runway-gen4' }).data);
    valueOf(apply(harness, 'prompt.apply', { ...drafted.applyWith, reply: JSON.stringify({ subject: longSubject, action: 'waits', context: 'night', style: 'quiet realism' }) }));
    const given = briefOf(brief(harness, 'prompt.brief', { shot: shotId, vendor: 'runway-gen4', variation: 'lighting' }).data);
    const reply = JSON.stringify({ alternatives: ['soft dawn light', 'blue night light', 'hard noon light'] });
    const done = valueOf(apply(harness, 'prompt.apply', { ...given.applyWith, reply, pick: 'soft dawn light' }));
    expect(done.data).toMatchObject({ vendor: 'runway-gen4', writes: 1 });
    expect(JSON.stringify(state.manifest.tree.find((node) => node.id === shotId)?.shot)).toContain('soft dawn light');
  });

  it('refuses malformed variant JSON before anything is written, and a brief used with another variation', () => {
    const { state, harness, shotId } = stateWithShot();
    const drafted = briefOf(brief(harness, 'prompt.brief', { shot: shotId, vendor: 'runway-gen4' }).data);
    valueOf(apply(harness, 'prompt.apply', { ...drafted.applyWith, reply: PROMPT_REPLY }));
    const afterDraft = snapshotOf(state);
    const given = briefOf(brief(harness, 'prompt.brief', { shot: shotId, vendor: 'runway-gen4', variation: 'style' }).data);
    const malformed = refusalOf(apply(harness, 'prompt.apply', { ...given.applyWith, reply: 'not json', pick: 'x' }));
    expect(malformed.message).toContain('prompt.variant reply is not usable: the reply is not JSON');
    const other = refusalOf(apply(harness, 'prompt.apply', { ...given.applyWith, variation: 'camera', reply: '{"alternatives":["a","b","c"]}', pick: 'a' }));
    expect(other.message).toContain('another shot, vendor, creative direction or variation');
    expect(snapshotOf(state)).toBe(afterDraft);
  });
});


describe('continuity.brief and continuity.apply', () => {
  const REPLY = JSON.stringify({ findings: [{ aspect: 'timeline', severity: 'major', docs: ['The Landing'], quote: 'The ferry was late', note: 'The next chapter says the ferry was early.' }] });

  it('briefs the default manuscript scope, returns the output contract, and applies checked findings into the findings inbox without writing the manuscript', () => {
    const state = project();
    const beforeBody = getBody(state, LANDING);
    const { harness } = hostOf(state);
    const given = briefOf(brief(harness, 'continuity.brief', { aspects: ['timeline'] }).data) as Brief & { outputSchema?: unknown; scope?: unknown };
    expect(given.applyTool).toBe('continuity.apply');
    expect(given.outputSchema).toMatchObject({ title: 'Continuity findings' });
    expect(Array.isArray(given.scope)).toBe(true);
    expect(given.applyWith).toMatchObject({ briefId: given.briefId, aspects: ['timeline'] });
    const done = valueOf(harness.external.call({ name: 'continuity.apply', callId: 'continuity-apply', params: { ...given.applyWith, reply: REPLY } }, { turnId: 'mcp-turn' }));
    expect(done.data).toMatchObject({ count: 1, aspects: ['timeline'] });
    expect(done.data).toMatchObject({ findings: [{ aspect: 'timeline', severity: 'major' }] });
    expect(getBody(state, LANDING)).toBe(beforeBody);
    expect(state.coherence?.runs).toHaveLength(1);
    expect(state.coherence?.runs[0]).toMatchObject({ kind: 'llm', checkIds: ['llm:timeline-plot'], status: 'complete' });
    expect(state.coherence?.findings).toHaveLength(1);
    expect(state.coherence?.findings[0]).toMatchObject({ checkId: 'llm:timeline-plot', type: 'timeline', severity: 'error', status: 'open', message: 'The next chapter says the ferry was early.' });
    expect(state.coherence?.findings[0]?.evidence?.[0]).toMatchObject({ docId: LANDING, quote: 'The ferry was late', from: 0 });
  });


  it('upserts the same verified finding instead of duplicating it, and keeps a writer verdict on a redetection', () => {
    const state = project();
    const { harness } = hostOf(state);
    const given = briefOf(brief(harness, 'continuity.brief', { scope: [LANDING], aspects: ['timeline'] }).data);
    const apply = (callId: string) => valueOf(harness.external.call({ name: 'continuity.apply', callId, params: { ...given.applyWith, reply: REPLY } }, { turnId: 'mcp-turn' }));
    apply('continuity-first');
    apply('continuity-second');
    expect(state.coherence?.runs).toHaveLength(2);
    expect(state.coherence?.findings).toHaveLength(1);
    expect(state.coherence?.findings[0]?.runId).toBe(state.coherence?.runs[1]?.id);
    expect(state.coherence?.findings[0]?.createdByRunId).toBe(state.coherence?.runs[0]?.id);
    const finding = state.coherence?.findings[0];
    if (finding !== undefined) (finding as { status: string }).status = 'fixed';
    apply('continuity-third');
    expect(state.coherence?.findings).toHaveLength(1);
    expect(state.coherence?.findings[0]?.status).toBe('fixed');
    expect((state.coherence?.findings[0] as { redetections?: unknown[] } | undefined)?.redetections).toHaveLength(1);
    expect(state.coherence?.runs).toHaveLength(3);
  });

  it('refuses an uncited document or a quote that is not verbatim before anything is recorded', () => {
    const state = project();
    const { harness } = hostOf(state);
    const given = briefOf(brief(harness, 'continuity.brief', { scope: [LANDING], aspects: ['timeline'] }).data);
    const wrongDoc = refusalOf(harness.external.call({ name: 'continuity.apply', callId: 'wrong-doc', params: { ...given.applyWith, reply: JSON.stringify({ findings: [{ aspect: 'timeline', severity: 'major', docs: ['Elsewhere'], quote: 'The ferry was late', note: 'x' }] }) } }, { turnId: 'mcp-turn' }));
    expect(wrongDoc.message).toContain('not exactly one document in the scan scope');
    const wrongQuote = refusalOf(harness.external.call({ name: 'continuity.apply', callId: 'wrong-quote', params: { ...given.applyWith, reply: JSON.stringify({ findings: [{ aspect: 'timeline', severity: 'major', docs: ['The Landing'], quote: 'not in the document', note: 'x' }] }) } }, { turnId: 'mcp-turn' }));
    expect(wrongQuote.message).toContain('does not occur verbatim');
    expect(state.coherence?.findings ?? []).toEqual([]);
    expect(state.coherence?.runs ?? []).toEqual([]);
  });


  it('deduplicates a repeated scope document and repeated citation before evidence is written', () => {
    const state = project();
    const { harness } = hostOf(state);
    const given = briefOf(brief(harness, 'continuity.brief', { scope: [LANDING, LANDING], aspects: ['timeline'] }).data) as Brief & { scope?: unknown[] };
    expect(given.scope).toHaveLength(2);
    const reply = JSON.stringify({ findings: [{ aspect: 'timeline', severity: 'major', docs: ['The Landing', 'The Landing'], quote: 'The ferry was late', note: 'x' }] });
    valueOf(harness.external.call({ name: 'continuity.apply', callId: 'deduped', params: { ...given.applyWith, reply } }, { turnId: 'mcp-turn' }));
    expect(state.coherence?.findings).toHaveLength(1);
    expect(state.coherence?.findings[0]?.evidence).toHaveLength(1);
  });

  it('refuses a quote verified in more than two cited documents before anything is recorded', () => {
    const state = project();
    setBody(state, STORM, `${getBody(state, STORM)}
The ferry was late`);
    setBody(state, FRIEND, 'The ferry was late');
    const { harness } = hostOf(state);
    const given = briefOf(brief(harness, 'continuity.brief', { scope: [LANDING, STORM, FRIEND], aspects: ['timeline'] }).data);
    const reply = JSON.stringify({ findings: [{ aspect: 'timeline', severity: 'major', docs: ['The Landing', 'The Storm', 'The Friend'], quote: 'The ferry was late', note: 'x' }] });
    const refused = refusalOf(harness.external.call({ name: 'continuity.apply', callId: 'too-much-evidence', params: { ...given.applyWith, reply } }, { turnId: 'mcp-turn' }));
    expect(refused.message).toContain('more than two cited documents');
    expect(state.coherence?.findings ?? []).toEqual([]);
    expect(state.coherence?.runs ?? []).toEqual([]);
  });

  it('refuses a finding outside the requested aspects or a quote repeated in its document before anything is recorded', () => {
    const state = project();
    setBody(state, LANDING, `${getBody(state, LANDING)}
The ferry was late`);
    const { harness } = hostOf(state);
    const given = briefOf(brief(harness, 'continuity.brief', { scope: [LANDING], aspects: ['timeline'] }).data);
    const wrongAspect = refusalOf(harness.external.call({ name: 'continuity.apply', callId: 'wrong-finding-aspect', params: { ...given.applyWith, reply: JSON.stringify({ findings: [{ aspect: 'characters', severity: 'major', docs: ['The Landing'], quote: 'The ferry was late', note: 'x' }] }) } }, { turnId: 'mcp-turn' }));
    expect(wrongAspect.message).toContain('this brief did not ask for');
    const repeated = refusalOf(harness.external.call({ name: 'continuity.apply', callId: 'repeated-quote', params: { ...given.applyWith, reply: REPLY } }, { turnId: 'mcp-turn' }));
    expect(repeated.message).toContain('occurs more than once');
    expect(state.coherence?.findings ?? []).toEqual([]);
    expect(state.coherence?.runs ?? []).toEqual([]);
  });

  it('refuses malformed JSON with the parser’s own message, and an unknown briefId', () => {
    const state = project();
    const { harness } = hostOf(state);
    const given = briefOf(brief(harness, 'continuity.brief', { scope: [LANDING], aspects: ['timeline'] }).data);
    const malformed = refusalOf(harness.external.call({ name: 'continuity.apply', callId: 'bad-json', params: { ...given.applyWith, reply: 'not json' } }, { turnId: 'mcp-turn' }));
    expect(malformed.message).toBe('the continuity reply was not valid JSON, so no findings were recorded');
    const unknown = refusalOf(harness.external.call({ name: 'continuity.apply', callId: 'unknown-brief', params: { ...given.applyWith, briefId: 'b_0000000000', reply: REPLY } }, { turnId: 'mcp-turn' }));
    expect(unknown.message).toContain('is not one this server holds');
  });

  it('refuses a changed scope or aspect list, and a document changed since the brief, before findings are accepted', () => {
    const state = project();
    const { harness } = hostOf(state);
    const given = briefOf(brief(harness, 'continuity.brief', { scope: [LANDING], aspects: ['timeline'] }).data);
    const wrongAspects = refusalOf(harness.external.call({ name: 'continuity.apply', callId: 'wrong-aspects', params: { ...given.applyWith, aspects: ['characters'], reply: REPLY } }, { turnId: 'mcp-turn' }));
    expect(wrongAspects.message).toContain('another continuity scope or aspect list');
    setBody(state, LANDING, `${getBody(state, LANDING)}
The boat was early.`);
    const stale = refusalOf(harness.external.call({ name: 'continuity.apply', callId: 'stale', params: { ...given.applyWith, reply: REPLY } }, { turnId: 'mcp-turn' }));
    expect(stale.code).toBe('revision-conflict');
    expect(stale.message).toContain('"The Landing" has changed since the brief');
  });

  it('excludes a read-withheld document from a default scope before the rules evaluate, while an explicit scope still names it', () => {
    const state = project();
    addDocument(state, { id: 'n_SECRET0002', parentId: CHAPTER_TWO, title: 'The Hidden Ledger', body: 'The ledger is under the third stone.', now: OPENED });
    const { harness } = hostOf(state, () => ({ rules: [{ effect: 'deny', tool: 'continuity.scan', scope: { subtree: CHAPTER_TWO }, access: 'read', source: 'project' }] }));
    const given = briefOf(brief(harness, 'continuity.brief', {}).data) as Brief & { scope?: { id: string }[] };
    expect(given.scope?.some((node) => node.id === FRIEND || node.id === 'n_SECRET0002')).toBe(false);
    expect(JSON.stringify(given.messages)).not.toContain('third stone');
    valueOf(harness.external.call({ name: 'continuity.apply', callId: 'default-withheld', params: { ...given.applyWith, reply: REPLY } }, { turnId: 'mcp-turn' }));
    expect(state.coherence?.findings).toHaveLength(1);
    const explicit = refusalOf(harness.external.call({ name: 'continuity.brief', callId: 'explicit-withheld', params: { scope: [FRIEND] } }, { turnId: 'mcp-turn' }));
    expect(explicit.code).toBe('permission-denied');
  });

  it('keeps a write-deny in a default scope while read-withheld documents are left out', () => {
    const state = project();
    const { harness } = hostOf(state, () => ({ rules: [{ effect: 'deny', tool: 'continuity.scan', scope: { subtree: LANDING }, access: 'write', source: 'project' }] }));
    const given = briefOf(brief(harness, 'continuity.brief', {}).data);
    const refused = refusalOf(harness.external.call({ name: 'continuity.apply', callId: 'default-write-denied', params: { ...given.applyWith, reply: REPLY } }, { turnId: 'mcp-turn' }));
    expect(refused.code).toBe('permission-denied');
    expect(state.coherence?.findings ?? []).toEqual([]);
    expect(state.coherence?.runs ?? []).toEqual([]);
  });

  it('holds a write-deny written for continuity.scan to the apply, and records nothing', () => {
    const state = project();
    const { harness } = hostOf(state, () => ({ rules: [{ effect: 'deny', tool: 'continuity.scan', scope: { subtree: LANDING }, access: 'write', source: 'project' }] }));
    const given = briefOf(brief(harness, 'continuity.brief', { scope: [LANDING], aspects: ['timeline'] }).data);
    const refused = refusalOf(harness.external.call({ name: 'continuity.apply', callId: 'write-denied', params: { ...given.applyWith, reply: REPLY } }, { turnId: 'mcp-turn' }));
    expect(refused.code).toBe('permission-denied');
    expect(state.coherence?.findings ?? []).toEqual([]);
    expect(state.coherence?.runs ?? []).toEqual([]);
  });

  it('refuses a scope over twenty documents before a brief is minted', () => {
    const state = project();
    for (let index = 0; index < 20; index += 1) addDocument(state, { id: `n_EXTRA${String(index).padStart(4, '0')}`, parentId: 'manuscript', title: `Extra ${index}`, body: 'x', now: OPENED });
    const { harness } = hostOf(state);
    const refused = refusalOf(harness.external.call({ name: 'continuity.brief', callId: 'too-many', params: {} }, { turnId: 'mcp-turn' }));
    expect(refused.message).toContain('at most 20 documents');
  });
});

describe('a brief is refused as scene.draft would be, before it is made', () => {
  it('refuses mode draft over a document that has text, with the words the in-app tool uses', () => {
    const { harness } = hostOf(project());
    const error = refusalOf(harness.external.call({ name: 'scene.brief', callId: 'c1', params: { doc: LANDING, instruction: 'Again.' } }, { turnId: 't' }));
    expect(error.message).toBe(draftModeRefusal('draft', getBody(harness.state, LANDING))?.message);
    expect(error.correctiveHint).toContain('mode to continue');
  });

  it('refuses a rewrite with no anchor, and an anchor that cannot be found', () => {
    const { harness } = hostOf(project());
    const none = refusalOf(harness.external.call({ name: 'scene.brief', callId: 'c2', params: { doc: LANDING, instruction: 'x', mode: 'rewrite_selection' } }, { turnId: 't' }));
    expect(none.message).toContain('needs a selection anchor');
    const lost = refusalOf(
      harness.external.call(
        { name: 'scene.brief', callId: 'c3', params: { doc: LANDING, instruction: 'x', mode: 'rewrite_selection', selection: { from: 0, to: 6, exact: 'Zzzzzz', prefix: '', suffix: '', capturedRevision: 0 } } },
        { turnId: 't' },
      ),
    );
    expect(lost.message).toContain('could not be found');
  });

  it('refuses a document that is not there, and names nothing it was not asked', () => {
    const { harness } = hostOf(project());
    const error = refusalOf(harness.external.call({ name: 'scene.brief', callId: 'c4', params: { doc: 'Nowhere', instruction: 'x' } }, { turnId: 't' }));
    expect(error.code).toBe('not-found');
  });
});

describe('scene.apply', () => {
  const seed = () => {
    const state = project();
    return { state, ...hostOf(state) };
  };

  it('writes the host’s text through the in-app port as one undo group, and undo restores the prior body', () => {
    const { state, harness } = seed();
    const before = snapshotOf(state);
    const given = briefOf(brief(harness, 'scene.brief', { doc: LANDING, instruction: 'Carry on.', mode: 'continue' }).data);
    const done = valueOf(apply(harness, 'scene.apply', { ...given.applyWith, text: '  The tide turned.  ' }));
    expect(getBody(state, LANDING)).toBe('The ferry was late, as always.\n\nThe tide turned.');
    expect(done.summary).toBe('continued "The Landing" (3 words)');
    expect(done.undoGroupId).toBeDefined();
    expect(harness.undo.undo(done.undoGroupId ?? '').ok).toBe(true);
    expect(snapshotOf(state)).toBe(before);
  });

  it('drafts into an empty document, and rewrites a selected passage', () => {
    const { state, harness } = seed();
    const empty = briefOf(brief(harness, 'scene.brief', { doc: FRIEND, instruction: 'Introduce him.' }).data);
    valueOf(apply(harness, 'scene.apply', { ...empty.applyWith, text: 'Marek came in from the rain.' }));
    expect(getBody(state, FRIEND)).toBe('Marek came in from the rain.');
    const selection = { from: 4, to: 9, exact: 'ferry', prefix: 'The ', suffix: ' was', capturedRevision: getRevision(state, LANDING) };
    const rewrite = briefOf(brief(harness, 'scene.brief', { doc: LANDING, instruction: 'A boat.', mode: 'rewrite_selection', selection }).data);
    valueOf(apply(harness, 'scene.apply', { ...rewrite.applyWith, text: 'boat' }));
    expect(getBody(state, LANDING)).toBe('The boat was late, as always.');
  });

  it('refuses an unknown briefId, and an expired one, with the tool to ask again, and writes nothing', () => {
    let at = clock.now();
    const state = project();
    const { harness } = hostOf(state, undefined, createBriefLedger({ now: () => at }));
    const before = snapshotOf(state);
    const unknown = refusalOf(apply(harness, 'scene.apply', { doc: LANDING, text: 'x', mode: 'continue', briefId: 'b_0000000000' }));
    expect(unknown.message).toContain('is not one this server holds');
    const given = briefOf(brief(harness, 'scene.brief', { doc: LANDING, instruction: 'Carry on.', mode: 'continue' }).data);
    at += BRIEF_TTL_MS;
    const expired = refusalOf(apply(harness, 'scene.apply', { ...given.applyWith, text: 'x' }));
    expect(expired.message).toContain('expired after 30 minutes');
    expect(expired.correctiveHint).toContain('scene.brief');
    expect(snapshotOf(state)).toBe(before);
  });

  it('refuses a brief whose document changed, by the document’s title, and takes no revision from the caller', () => {
    const { state, harness } = seed();
    const given = briefOf(brief(harness, 'scene.brief', { doc: LANDING, instruction: 'Carry on.', mode: 'continue' }).data);
    valueOf(run(harness, 'notes.append', { doc: LANDING, text: 'unrelated' }));
    // A notes change is not the body: the brief still stands.
    expect(apply(harness, 'scene.apply', { ...given.applyWith, text: 'First.' }).ok).toBe(true);
    const stale = refusalOf(apply(harness, 'scene.apply', { ...given.applyWith, text: 'Second.' }));
    expect(stale.code).toBe('revision-conflict');
    expect(stale.message).toContain('"The Landing" has changed since the brief');
    expect(stale.message).not.toContain(LANDING);
    expect(getBody(state, LANDING)).not.toContain('Second.');
    const forged = refusalOf(apply(harness, 'scene.apply', { ...given.applyWith, text: 'Third.', expectedRevision: getRevision(state, LANDING) }));
    expect(forged.code).toBe('invalid-params');
  });

  it('refuses a briefId used for another document, another mode, another selection or the other kind', () => {
    const { harness } = seed();
    const given = briefOf(brief(harness, 'scene.brief', { doc: LANDING, instruction: 'Carry on.', mode: 'continue' }).data);
    expect(refusalOf(apply(harness, 'scene.apply', { ...given.applyWith, doc: STORM, text: 'x' })).message).toContain('was made for "The Landing", and this call names "The Storm"');
    const empty = briefOf(brief(harness, 'scene.brief', { doc: FRIEND, instruction: 'Introduce him.' }).data);
    expect(refusalOf(apply(harness, 'scene.apply', { ...empty.applyWith, mode: 'continue', text: 'x' })).message).toContain('was made for mode draft');
    const other = briefOf(brief(harness, 'dialogue.brief', { doc: TAVERN, instruction: 'x' }).data);
    expect(refusalOf(apply(harness, 'scene.apply', { doc: LANDING, mode: 'continue', text: 'x', briefId: other.briefId })).message).toContain('is a dialogue brief');
    const selection = { from: 4, to: 9, exact: 'ferry', prefix: 'The ', suffix: ' was', capturedRevision: 0 };
    const rewrite = briefOf(brief(harness, 'scene.brief', { doc: LANDING, instruction: 'A boat.', mode: 'rewrite_selection', selection }).data);
    const moved = { ...selection, from: 0, to: 3, exact: 'The', prefix: '', suffix: ' fe' };
    expect(refusalOf(apply(harness, 'scene.apply', { ...rewrite.applyWith, selection: moved, text: 'x' })).message).toContain('another selection');
  });

  it('refuses a reply over the in-app output limit, and an empty one, naming the limit, and writes nothing', () => {
    const { state, harness } = seed();
    const before = snapshotOf(state);
    const given = briefOf(brief(harness, 'scene.brief', { doc: LANDING, instruction: 'Carry on.', mode: 'continue' }).data);
    const long = refusalOf(apply(harness, 'scene.apply', { ...given.applyWith, text: 'a'.repeat(16_385) }));
    expect(long.code).toBe('limit-exceeded');
    expect(long.message).toContain('limit 16384');
    const blank = refusalOf(apply(harness, 'scene.apply', { ...given.applyWith, text: '   ' }));
    expect(blank.code).toBe('invalid-params');
    expect(snapshotOf(state)).toBe(before);
    expect(apply(harness, 'scene.apply', { ...given.applyWith, text: 'a'.repeat(16_384) }).ok).toBe(true);
  });

  it('refuses without the host’s confirmation, and for a caller on the external path', () => {
    const { state, harness } = seed();
    const before = snapshotOf(state);
    const given = briefOf(brief(harness, 'scene.brief', { doc: LANDING, instruction: 'Carry on.', mode: 'continue' }).data);
    const params = { ...given.applyWith, text: 'x' };
    expect(refusalOf(run(harness, 'scene.apply', params)).code).toBe('permission-denied');
    expect(refusalOf(harness.external.call({ name: 'scene.apply', callId: 'ext', params }, { turnId: 'ext' })).code).toBe('permission-denied');
    expect(snapshotOf(state)).toBe(before);
  });
});

describe('dialogue.apply', () => {
  it('writes the host’s Ink through the in-app port, and undo restores the container', () => {
    const state = project();
    const { harness } = hostOf(state);
    const before = snapshotOf(state);
    const given = briefOf(brief(harness, 'dialogue.brief', { doc: TAVERN, instruction: 'A thank-you.' }).data);
    expect(given.applyWith).toEqual({ doc: TAVERN, briefId: given.briefId });
    const done = valueOf(apply(harness, 'dialogue.apply', { ...given.applyWith, ink: `${INK}\n` }));
    expect(getBody(state, TAVERN)).toContain('Thanks for the drink.');
    expect(harness.undo.undo(done.undoGroupId ?? '').ok).toBe(true);
    expect(snapshotOf(state)).toBe(before);
  });

  it('places the Ink after the knot fromBeats names, and at the end of the body without it', () => {
    const body = ['=== first ===', 'Hello.', '-> second', '=== second ===', 'Bye.', '-> END', ''].join('\n');
    const make = (): ProjectState => {
      const state = makeState();
      addDocument(state, { id: TAVERN, parentId: 'manuscript', title: 'Tavern', type: 'dialogue', body, now: OPENED });
      return state;
    };
    const positions = (state: ProjectState) => {
      const text = getBody(state, TAVERN);
      return { first: text.indexOf('=== first ==='), reply: text.indexOf('=== reply ==='), second: text.indexOf('=== second ===') };
    };

    const named = make();
    const { harness } = hostOf(named);
    const given = briefOf(brief(harness, 'dialogue.brief', { doc: TAVERN, instruction: 'x', fromBeats: ['first'] }).data);
    expect(given.applyWith).toEqual({ doc: TAVERN, fromBeats: ['first'], briefId: given.briefId });
    valueOf(apply(harness, 'dialogue.apply', { ...given.applyWith, ink: INK }));
    const after = positions(named);
    expect(after.reply).toBeGreaterThan(after.first);
    expect(after.reply).toBeLessThan(after.second);

    const bare = make();
    const other = hostOf(bare);
    const plain = briefOf(brief(other.harness, 'dialogue.brief', { doc: TAVERN, instruction: 'x' }).data);
    expect(plain.applyWith).toEqual({ doc: TAVERN, briefId: plain.briefId });
    valueOf(apply(other.harness, 'dialogue.apply', { ...plain.applyWith, ink: INK }));
    const appended = positions(bare);
    expect(appended.reply).toBeGreaterThan(appended.second);
  });

  it('refuses Ink that does not compile with the dialogue module’s own words, and writes nothing', () => {
    const state = project();
    const { harness } = hostOf(state);
    const before = snapshotOf(state);
    const given = briefOf(brief(harness, 'dialogue.brief', { doc: TAVERN, instruction: 'x' }).data);
    const error = refusalOf(apply(harness, 'dialogue.apply', { ...given.applyWith, ink: ['=== reply ===', '* [Unclosed choice', '-> END'].join('\n') }));
    expect(error.message).toMatch(/compile/i);
    expect(snapshotOf(state)).toBe(before);
    // The brief still stands for a second try.
    expect(apply(harness, 'dialogue.apply', { ...given.applyWith, ink: INK }).ok).toBe(true);
  });

  it('refuses a stale brief when the container changed, naming it by title', () => {
    const state = project();
    const { harness } = hostOf(state);
    const given = briefOf(brief(harness, 'dialogue.brief', { doc: TAVERN, instruction: 'x' }).data);
    const second = briefOf(brief(harness, 'dialogue.brief', { doc: TAVERN, instruction: 'y' }).data);
    valueOf(apply(harness, 'dialogue.apply', { ...second.applyWith, ink: INK }));
    const stale = refusalOf(apply(harness, 'dialogue.apply', { ...given.applyWith, ink: OTHER_INK }));
    expect(stale.code).toBe('revision-conflict');
    expect(stale.message).toContain('"Tavern" has changed since the brief');
  });
});

describe('the rules of the project hold for a brief and an apply as they hold for the in-app tool', () => {
  const secret = (state: ProjectState): string => {
    addDocument(state, { id: 'n_SECRET0001', parentId: CHAPTER_HIDDEN, title: 'The Secret', body: 'The ledger is under the third stone.', synopsis: 'A hidden ledger.', now: OPENED });
    return 'n_SECRET0001';
  };
  const CHAPTER_HIDDEN = 'n_CHAPTR0002';

  it('keeps what a read-deny on scene.draft withholds out of the brief’s messages', () => {
    const state = project();
    secret(state);
    const { harness } = hostOf(state, () => ({ rules: [{ effect: 'deny', tool: 'scene.draft', scope: { subtree: CHAPTER_HIDDEN }, access: 'read', source: 'project' }] }));
    const data = briefOf(brief(harness, 'scene.brief', { doc: LANDING, instruction: 'Carry on.', mode: 'continue', include_forward_outline: true }).data);
    const text = JSON.stringify(data);
    expect(text).not.toContain('third stone');
    expect(text).not.toContain('The Secret');
    // The drop list says how many items the rule kept out, and never which: the count is the layer's note, the names are gone.
    const dropped = data.droppedContext.join('\n');
    expect(dropped).toMatch(/\d+ items? (is|are) withheld by a read rule/);
    expect(dropped).not.toContain('n_SECRET0001');
    expect(dropped).not.toContain('Secret');
  });

  it('keeps it out of a rule written for the brief by name, and out of a dialogue brief', () => {
    const state = project();
    secret(state);
    const rules: RulesProvider = () => ({ rules: [{ effect: 'deny', tool: 'scene.brief', scope: { subtree: CHAPTER_HIDDEN }, access: 'read', source: 'project' }] });
    const { harness } = hostOf(state, rules);
    expect(JSON.stringify(brief(harness, 'scene.brief', { doc: LANDING, instruction: 'Carry on.', mode: 'continue', include_forward_outline: true }).data)).not.toContain('third stone');
  });

  it('does not name a withheld document when the title of an apply is ambiguous, in the check the server runs before it asks', () => {
    const state = project();
    secret(state);
    addDocument(state, { id: 'n_TW1N000001', parentId: 'n_CHAPTR0001', title: 'Twin', body: 'a', now: OPENED });
    addDocument(state, { id: 'n_TW1N000002', parentId: CHAPTER_HIDDEN, title: 'Twin', body: 'b', now: OPENED });
    const ledger = createBriefLedger({ now: () => clock.now() });
    const { harness } = hostOf(state, () => ({ rules: [{ effect: 'deny', tool: 'scene.draft', scope: { subtree: CHAPTER_HIDDEN }, access: 'read', source: 'project' }] }), ledger);
    const given = briefOf(brief(harness, 'scene.brief', { doc: 'n_TW1N000001', instruction: 'x', mode: 'continue' }).data);
    const params = { doc: 'Twin', text: 'x', mode: 'continue', briefId: given.briefId };
    const hidden = harness.withheld('scene.apply');
    expect(hidden.has('n_TW1N000002')).toBe(true);
    const refused = briefRefusal(ledger, 'scene.apply', params, state, hidden);
    expect(JSON.stringify(refused)).not.toContain('n_TW1N000002');
    expect(JSON.stringify(briefRefusal(ledger, 'scene.apply', params, state))).toContain('n_TW1N000002');
  });

  it('does not name a withheld document that an apply reaches by a unique title prefix, nor a focus that has become withheld', () => {
    const state = project();
    secret(state);
    const ledger = createBriefLedger({ now: () => clock.now() });
    const { harness } = hostOf(state, () => ({ rules: [{ effect: 'deny', tool: 'scene.draft', scope: { subtree: CHAPTER_HIDDEN }, access: 'read', source: 'project' }] }), ledger);
    const given = briefOf(brief(harness, 'scene.brief', { doc: LANDING, instruction: 'x', mode: 'continue' }).data);
    const hidden = harness.withheld('scene.apply');
    const params = { doc: 'The Secret', text: 'x', mode: 'continue', briefId: given.briefId };
    // The server's check leaves it to the gate; the held check, if reached, refuses without a title.
    expect(briefRefusal(ledger, 'scene.apply', params, state, hidden)).toBeUndefined();
    const held = heldBrief(ledger, 'scene.apply', params, state, hidden);
    expect(held.ok).toBe(false);
    expect(JSON.stringify(held)).not.toContain('Secret');
    // A brief made for a document a rule later withholds does not name it when the apply names another.
    const toSecret = ledger.mint({ kind: 'scene', focus: 'n_SECRET0001', revision: 1, digest: 'd', mode: 'continue' });
    const elsewhere = briefRefusal(ledger, 'scene.apply', { doc: LANDING, text: 'x', mode: 'continue', briefId: toSecret.id }, state, hidden);
    expect(elsewhere?.code).toBe('invalid-params');
    expect(JSON.stringify(elsewhere)).not.toContain('Secret');
  });

  it('refuses a brief and an apply aimed at a withheld or locked document, as the in-app tool is refused', () => {
    const state = project();
    const id = secret(state);
    const { harness } = hostOf(state, () => ({
      rules: [
        { effect: 'deny', tool: 'scene.draft', scope: { subtree: CHAPTER_HIDDEN }, access: 'read', source: 'project' },
        { effect: 'deny', tool: 'scene.draft', scope: { subtree: 'n_CHAPTR0001' }, access: 'write', source: 'project', note: 'Locked' },
      ],
    }));
    const hidden = refusalOf(harness.external.call({ name: 'scene.brief', callId: 'h1', params: { doc: id, instruction: 'x', mode: 'continue' } }, { turnId: 't' }));
    expect(hidden.code).toBe('permission-denied');
    expect(JSON.stringify(hidden)).not.toContain('third stone');
    // A write-lock leaves the brief (a read) alone, and refuses the apply.
    const given = briefOf(brief(harness, 'scene.brief', { doc: LANDING, instruction: 'Carry on.', mode: 'continue' }).data);
    const locked = refusalOf(apply(harness, 'scene.apply', { ...given.applyWith, text: 'x' }));
    expect(locked.code).toBe('permission-denied');
    expect(locked.message).toContain('Locked');
    expect(getBody(state, LANDING)).toBe('The ferry was late, as always.');
  });
});

describe('coherence.brief and coherence.apply', () => {
  const scope = { mode: 'full' as const };
  const extractionFor = (docId: string): string => {
    if (docId === LANDING) {
      return JSON.stringify({ spans: [{ docId, from: 0, to: 30, quote: 'The ferry was late, as always.', category: 'factual', note: 'ferry timing' }] });
    }
    if (docId === STORM) {
      return JSON.stringify({ spans: [{ docId, from: 12, to: 28, quote: 'The lamp failed.', category: 'factual', note: 'lamp state' }] });
    }
    return JSON.stringify({ spans: [] });
  };
  const extractionParams = {
    [LANDING]: extractionFor(LANDING),
    [STORM]: extractionFor(STORM),
  };
  const verificationReply = JSON.stringify({
    verdicts: [{
      pairId: 'p1',
      verdict: 'contradictory',
      reasoning: 'The ferry timing conflicts with the lamp failure.',
      evidence: [
        { docId: LANDING, from: 0, to: 30, quote: 'The ferry was late, as always.' },
        { docId: STORM, from: 12, to: 28, quote: 'The lamp failed.' },
      ],
      factGroup: { entity: 'Elena', attribute: 'arrival' },
    }],
  });

  function briefCoherence(harness: Harness) {
    return valueOf(harness.external.call({ name: 'coherence.brief', callId: callId('coherence-brief'), params: { scope, categories: ['factual'] } }, { turnId: 'mcp-turn' })).data as {
      briefId: string;
      outputSchema: unknown;
      documents: { docId: string; prompt: { system: string; user: string; jsonSchemaHint: unknown } }[];
      applyWith: Record<string, unknown>;
    };
  }

  it('returns extraction prompts, then verification prompts, and only the complete apply writes derived findings', () => {
    const state = project();
    const { harness } = hostOf(state);
    const given = briefCoherence(harness);
    expect(given.outputSchema).toEqual(given.documents[0]?.prompt.jsonSchemaHint);
    expect(given.documents.map((document) => document.docId)).toEqual([LANDING, STORM]);
    expect(given.documents[0]?.prompt.user).toContain('The ferry was late, as always.');
    expect(given.documents[0]?.prompt.system).toContain('factual');

    const extracted = valueOf(harness.external.call({
      name: 'coherence.apply',
      callId: callId('coherence-extracted'),
      params: { ...given.applyWith, extraction: extractionParams },
    }, { turnId: 'mcp-turn' })).data as { phase: string; outputSchema: unknown; applyWith: Record<string, unknown>; batches: { pairIds: string[]; prompt: { system: string; user: string; jsonSchemaHint: unknown } }[] };
    expect(extracted.phase).toBe('verification');
    expect(extracted.batches).toHaveLength(1);
    expect(extracted.outputSchema).toEqual(extracted.batches[0]?.prompt.jsonSchemaHint);
    expect(extracted.batches[0]?.pairIds).toEqual(['p1']);
    expect(extracted.batches[0]?.prompt.user).toContain('The ferry was late, as always.');
    expect(extracted.batches[0]?.prompt.user).toContain('The lamp failed.');
    expect(state.coherence?.runs ?? []).toEqual([]);
    expect(state.coherence?.findings ?? []).toEqual([]);

    const completed = apply(harness, 'coherence.apply', { ...extracted.applyWith, extraction: extractionParams, verification: [verificationReply] });
    const data = valueOf(completed).data as { phase: string; runId: string; findingsUpserted: number; status: string };
    expect(data).toMatchObject({ phase: 'complete', findingsUpserted: 1, status: 'complete' });
    expect(state.coherence?.runs).toHaveLength(1);
    expect(state.coherence?.runs[0]).toMatchObject({ kind: 'llm', model: 'external-model', status: 'complete', checkIds: ['llm:factual'] });
    expect(state.coherence?.findings).toHaveLength(1);
    expect(state.coherence?.findings[0]).toMatchObject({
      class: 'llm',
      checkId: 'llm:factual',
      severity: 'error',
      factGroup: `${ENTRY.toLowerCase()}|arrival`,
      reasoning: 'The ferry timing conflicts with the lamp failure.',
    });
    expect(state.coherence?.findings[0]?.evidence).toEqual([
      { docId: LANDING, quote: 'The ferry was late, as always.', from: 0, to: 30 },
      { docId: STORM, quote: 'The lamp failed.', from: 12, to: 28 },
    ]);
    expect((state.coherence?.reviewState as Record<string, { lastReviewedRevision: number }>)[LANDING]?.lastReviewedRevision).toBe(getRevision(state, LANDING));
  });

  it('matches the extraction and verification prompts the in-app review sends, byte for byte', async () => {
    const { computeReview, emptyCoherenceFile, planReview } = await import('@caotang/coherence');
    const { reviewContextOf } = await import('../src/coherence-review-context.js');
    const state = project();
    const { harness } = hostOf(state);
    const given = briefCoherence(harness);
    const file = emptyCoherenceFile();
    const plan = planReview(state, file, { scope, categories: ['factual'] }, reviewContextOf(state));
    const calls: { system: string; user: string; jsonSchemaHint: unknown }[] = [];
    let extractionIndex = 0;
    const extractionOrder = [LANDING, STORM];
    const model = {
      model: 'capture',
      complete: async (request: { system: string; user: string; jsonSchemaHint: unknown }) => {
        calls.push(request);
        if (request.system.includes('continuity extractor')) {
          const docId = extractionOrder[extractionIndex] ?? FRIEND;
          extractionIndex += 1;
          return { content: extractionFor(docId) };
        }
        return { content: verificationReply };
      },
    };
    const computed = await computeReview(state, file, plan, { model, approved: true, context: reviewContextOf(state) });
    expect(computed.status).toBe('complete');
    expect(calls).toHaveLength(3);
    expect(given.documents.map((document) => document.prompt)).toEqual(calls.slice(0, 2));

    const extracted = valueOf(harness.external.call({
      name: 'coherence.apply',
      callId: callId('coherence-byte-extraction'),
      params: { ...given.applyWith, extraction: extractionParams },
    }, { turnId: 'mcp-turn' })).data as { batches: { prompt: { system: string; user: string; jsonSchemaHint: unknown } }[] };
    expect(extracted.batches[0]?.prompt).toEqual(calls[2]);
  });

  it('records an empty review only when verification is an explicit empty list', () => {
    const state = project();
    const { harness } = hostOf(state);
    const given = briefCoherence(harness);
    const empty = Object.fromEntries(given.documents.map((document) => [document.docId, JSON.stringify({ spans: [] })]));
    const prepared = valueOf(harness.external.call({
      name: 'coherence.apply',
      callId: callId('coherence-empty-prepare'),
      params: { ...given.applyWith, extraction: empty },
    }, { turnId: 'mcp-turn' })).data as { phase: string; batches: unknown[]; applyWith: Record<string, unknown> };
    expect(prepared).toMatchObject({ phase: 'verification', batches: [] });
    expect(state.coherence?.runs ?? []).toEqual([]);

    const completed = apply(harness, 'coherence.apply', { ...prepared.applyWith, extraction: empty, verification: [] });
    expect(valueOf(completed).data).toMatchObject({ phase: 'complete', findingsUpserted: 0, status: 'complete' });
    expect(state.coherence?.runs).toHaveLength(1);
    expect(state.coherence?.findings ?? []).toEqual([]);
  });

  it('refuses a verification batch that does not judge every pair before anything is recorded', () => {
    const state = project();
    const { harness } = hostOf(state);
    const given = briefCoherence(harness);
    const prepared = valueOf(harness.external.call({
      name: 'coherence.apply',
      callId: callId('coherence-incomplete-prepare'),
      params: { ...given.applyWith, extraction: extractionParams },
    }, { turnId: 'mcp-turn' })).data as { applyWith: Record<string, unknown> };
    const incomplete = JSON.stringify({ verdicts: [] });
    const refused = apply(harness, 'coherence.apply', { ...prepared.applyWith, extraction: extractionParams, verification: [incomplete] });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.message).toContain('judged 0 of 1 pairs');
    expect(state.coherence?.runs ?? []).toEqual([]);
    expect(state.coherence?.findings ?? []).toEqual([]);
  });

  it('refuses verification prompts over the response cap before returning them', () => {
    const state = project();
    const extraction: Record<string, string> = {};
    for (const docId of [LANDING, STORM]) {
      let body = '';
      const spans: { docId: string; from: number; to: number; quote: string; category: string }[] = [];
      for (let index = 0; index < 20; index += 1) {
        const label = `${docId}-fact-${index}-`;
        const quote = `${label}${'x'.repeat(300 - label.length)}`;
        spans.push({ docId, from: body.length, to: body.length + quote.length, quote, category: 'factual' });
        body = `${body}${quote}\n`;
      }
      setBody(state, docId, body);
      extraction[docId] = JSON.stringify({ spans });
    }
    const { harness } = hostOf(state);
    const given = briefCoherence(harness);
    const refused = refusalOf(harness.external.call({
      name: 'coherence.apply',
      callId: callId('coherence-over-cap'),
      params: { ...given.applyWith, extraction },
    }, { turnId: 'mcp-turn' }));
    expect(refused.code).toBe('limit-exceeded');
    expect(refused.message).toContain('32,000-token response cap');
    expect(refused.correctiveHint).toContain('narrow the scope');
    expect(state.coherence?.runs ?? []).toEqual([]);
    expect(state.coherence?.findings ?? []).toEqual([]);
  });

  it('refuses a scope over the twenty-document guard before a brief is minted', () => {
    const state = project();
    for (let index = 0; index < 19; index += 1) addDocument(state, { id: `n_REVIEW${String(index).padStart(4, '0')}`, parentId: 'manuscript', title: `Review ${index}`, body: `Fact ${index}.`, now: OPENED });
    const { harness } = hostOf(state);
    const refused = refusalOf(harness.external.call({ name: 'coherence.brief', callId: callId('coherence-over-guard'), params: { scope, categories: ['factual'] } }, { turnId: 'mcp-turn' }));
    expect(refused.code).toBe('invalid-params');
    expect(refused.message).toContain('20-document guard');
    expect(refused.correctiveHint).toContain('one document at a time');
  });

  it('bounds parser notes before publishing and returning a completed review', () => {
    const state = project();
    const { harness } = hostOf(state);
    const given = briefCoherence(harness);
    const valid = (JSON.parse(verificationReply) as { verdicts: unknown[] }).verdicts[0];
    const padded = JSON.stringify({ verdicts: [valid, ...Array.from({ length: 500 }, () => ({ pairId: 'unknown-pair' }))] });
    const prepared = valueOf(harness.external.call({
      name: 'coherence.apply',
      callId: callId('coherence-notes-prepare'),
      params: { ...given.applyWith, extraction: extractionParams },
    }, { turnId: 'mcp-turn' })).data as { applyWith: Record<string, unknown> };
    const completed = apply(harness, 'coherence.apply', { ...prepared.applyWith, extraction: extractionParams, verification: [padded] });
    expect(completed.ok).toBe(true);
    const notes = state.coherence?.runs[0]?.notes ?? [];
    expect(notes.join('\n').length).toBeLessThan(4300);
    expect(notes.at(-1)).toContain('further parser notes were omitted');
    expect(state.coherence?.findings).toHaveLength(1);
  });

  it('binds verification replies to the extraction that formed their prompts', () => {
    const state = project();
    const { harness } = hostOf(state);
    const given = briefCoherence(harness);
    const direct = refusalOf(harness.external.call({
      name: 'coherence.apply',
      callId: callId('coherence-unprepared'),
      params: { ...given.applyWith, extraction: extractionParams, verification: [verificationReply] },
    }, { turnId: 'mcp-turn' }));
    expect(direct.message).toContain('has not formed verification prompts');

    const prepared = valueOf(harness.external.call({
      name: 'coherence.apply',
      callId: callId('coherence-binding-prepare'),
      params: { ...given.applyWith, extraction: extractionParams },
    }, { turnId: 'mcp-turn' })).data as { applyWith: Record<string, unknown> };
    expect(prepared.applyWith['briefId']).not.toBe(given.briefId);
    const substituted = { ...extractionParams, [STORM]: JSON.stringify({ spans: [] }) };
    const wrong = refusalOf(harness.external.call({
      name: 'coherence.apply',
      callId: callId('coherence-wrong-extraction'),
      params: { ...prepared.applyWith, extraction: substituted, verification: [verificationReply] },
    }, { turnId: 'mcp-turn' }));
    expect(wrong.message).toContain('another extraction');
    expect(state.coherence?.runs ?? []).toEqual([]);
    expect(state.coherence?.findings ?? []).toEqual([]);
  });

  it('refuses malformed extraction and verification replies before anything is recorded', () => {
    const state = project();
    const { harness } = hostOf(state);
    const given = briefCoherence(harness);
    const malformed = refusalOf(harness.external.call({
      name: 'coherence.apply',
      callId: callId('coherence-bad-extraction'),
      params: { ...given.applyWith, extraction: { ...extractionParams, [LANDING]: 'not json' } },
    }, { turnId: 'mcp-turn' }));
    expect(malformed.message).toContain('the reply is not JSON');

    const prepared = valueOf(harness.external.call({
      name: 'coherence.apply',
      callId: callId('coherence-malformed-prepare'),
      params: { ...given.applyWith, extraction: extractionParams },
    }, { turnId: 'mcp-turn' })).data as { applyWith: Record<string, unknown> };
    const badVerification = refusalOf(harness.external.call({
      name: 'coherence.apply',
      callId: callId('coherence-bad-verification'),
      params: { ...prepared.applyWith, extraction: extractionParams, verification: ['not json'] },
    }, { turnId: 'mcp-turn' }));
    expect(badVerification.message).toContain('the reply is not JSON');
    expect(state.coherence?.runs ?? []).toEqual([]);
    expect(state.coherence?.findings ?? []).toEqual([]);
  });

  it('refuses a malformed scope in ask-rule preflight instead of throwing', () => {
    const state = project();
    const ledger = createBriefLedger({ now: () => clock.now() });
    const { harness } = hostOf(state, undefined, ledger);
    const given = briefCoherence(harness);
    const error = coherenceBriefRefusal(ledger, { ...given.applyWith, scope: null, extraction: extractionParams }, state);
    expect(error?.code).toBe('invalid-params');
    expect(error?.message).toContain('scope object');
  });

  it('refuses a stale brief after a scoped document changes', () => {
    const state = project();
    const { harness } = hostOf(state);
    const given = briefCoherence(harness);
    setBody(state, STORM, `${getBody(state, STORM)}\nAgain.`);
    const refused = refusalOf(harness.external.call({
      name: 'coherence.apply',
      callId: callId('coherence-stale'),
      params: { ...given.applyWith, extraction: extractionParams },
    }, { turnId: 'mcp-turn' }));
    expect(refused.code).toBe('revision-conflict');
    expect(refused.message).toContain('The Storm');
  });
});
