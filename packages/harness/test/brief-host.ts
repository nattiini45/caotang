/**
 * What the host-model pair tests share: the fixture project, a harness wired as the MCP server wires it, and the calls an
 * external host makes. The pair tests are briefs.test.ts (the goldens and the first-load pairs) and briefs-*.test.ts.
 */

import { textOf, type ChatMessage, type MessageContent } from '@caotang/gateway';
import { addDocument, type ProjectState } from '@caotang/store';
import { expect } from 'vitest';
import { createBriefLedger, createBriefPorts, createProductHarness, type Harness, type RulesProvider } from '../src/index.js';
import { withResultChecks } from '../src/testing.js';
import { createHostModelPorts, hostModelToolEntries } from '../src/tools/host-pair.js';
import { callId, clock, LANDING, makeState, OPENED, run, STORM, valueOf } from './fixtures.js';

export const TAVERN = 'n_TAVERN0001';
export const INK = ['=== reply ===', 'Thanks for the drink.', '-> END'].join('\n');
export const OTHER_INK = ['=== other ===', 'Hello.', '-> END'].join('\n');
export const INSTRUCTIONS ='British spelling. Elena never swears.';

/** The fixture project, with the writer's CAOTANG.md and a dialogue container, so the briefs carry the layers a real project has. */
export function project(): ProjectState {
  const state = makeState();
  state.agentFiles = { instructions: { path: 'CAOTANG.md', text: INSTRUCTIONS }, memory: [], declined: new Map(), unreadable: [] };
  addDocument(state, { id: TAVERN, parentId: 'manuscript', title: 'Tavern', type: 'dialogue', body: '', now: OPENED });
  return state;
}

/** A harness as the MCP server builds it: every host-model pair wired over one ledger, with result checks. */
export function hostOf(state: ProjectState, rules?: RulesProvider, ledger = createBriefLedger({ now: () => clock.now() })) {
  const harness = withResultChecks(createProductHarness({
    state,
    ports: 'external',
    externalWrites: true,
    externalPorts: { ...createBriefPorts({ ledger }), ...createHostModelPorts({ ledger, now: clock.now }) },
    additionalEntries: hostModelToolEntries(),
    clock: clock.now,
    ...(rules === undefined ? {} : { rules }),
  }));
  return { harness, ledger };
}

/** A brief's data, as an external host asks for it and reads it. */
export function brief<T = Brief>(harness: Harness, name: string, params: Record<string, unknown>): T {
  return valueOf(external(harness, name, params)).data as T;
}

/** A call as an external host makes it, under a fresh callId unless the test names one (a replay reuses its id). */
export function external(harness: Harness, name: string, params: Record<string, unknown>, id = callId(name)) {
  return harness.external.call({ name, callId: id, params }, { turnId: 'mcp-turn' });
}

/** An apply, as the host's confirmation lets it through. */
export function apply(harness: Harness, name: string, params: Record<string, unknown>) {
  return run(harness, name, params, { permission: { confirmed: true } });
}

export interface Brief {
  readonly briefId: string;
  readonly applyTool: string;
  readonly messages: ChatMessage[];
  readonly applyWith: Record<string, unknown>;
  readonly droppedContext: string[];
  readonly framing: string;
  readonly expiresAt: string;
}

/**
 * The messages with the envelope ids made one. A turn's envelopes carry its own id, and a brief's the fixed one (a host's prompt has no
 * turn); every other byte is the same.
 */
export const sameBytes = (messages: readonly { readonly role: string; readonly content: MessageContent }[]) =>
  messages.map(({ role, content }) => ({ role, content: textOf(content).split(/ id="[0-9A-F]{12}"/).join(' id="N"') }));

/** A synopsis brief as its result spec shapes it. */
export interface SynopsisBriefData {
  readonly briefId: string;
  readonly docs: readonly { readonly id: string; readonly title: string }[];
  readonly revisions: Readonly<Record<string, number>>;
  readonly calls: readonly { readonly doc: { readonly id: string; readonly title: string }; readonly messages: ChatMessage[]; readonly droppedContext: string[] }[];
  readonly applyWith: Record<string, unknown>;
  readonly applyTool: string;
}

const SCENE = 'n_SCRN000001';
const BODY = 'INT. HARBOUR - NIGHT\n\nELENA waits.\n\nELENA\nI was gone nine years.\n';
const SHOTS_REPLY = JSON.stringify({ shots: [
  { shotSize: 'WS', cameraAngle: 'eye', cameraMovement: 'static', action: 'Elena waits at the harbour.', durationSec: 4, dialogueQuotes: ['ELENA waits.'] },
] });
export const PROMPT_REPLY = JSON.stringify({ subject: 'Elena', action: 'waits at the harbour', context: 'night', style: 'quiet realism' });

/** The fixture project with one storyboard shot, derived through shots.apply as a host would derive it. */
export function stateWithShot() {
  const state = project();
  addDocument(state, { id: SCENE, parentId: 'manuscript', title: 'Harbour', kind: 'screenplay', body: BODY, now: OPENED });
  const host = hostOf(state);
  const given = brief(host.harness, 'shots.brief', { doc: 'Harbour' });
  valueOf(apply(host.harness, 'shots.apply', { ...given.applyWith, reply: SHOTS_REPLY }));
  const shot = state.manifest.tree.find((node) => node.type === 'shot');
  if (shot === undefined) throw new Error('fixture made no shot');
  return { state, ...host, shotId: shot.id };
}

/** A runway-gen4 prompt drafted into the shot through prompt.brief and prompt.apply, as a variant needs one first. */
export function draftPrompt(harness: Harness, shotId: string, reply = PROMPT_REPLY) {
  const drafted = brief(harness, 'prompt.brief', { shot: shotId, vendor: 'runway-gen4' });
  return valueOf(apply(harness, 'prompt.apply', { ...drafted.applyWith, reply }));
}

/** Holds that the findings inbox has no run and no finding: nothing was recorded. */
export function expectNothingRecorded(state: ProjectState): void {
  expect(state.coherence?.runs ?? []).toEqual([]);
  expect(state.coherence?.findings ?? []).toEqual([]);
}

/** The coherence pair’s fixture: a full-scope factual review of the two chapters, and the replies a host model gives. */
const scope = { mode: 'full' as const };
export const extractionFor = (docId: string): string => {
  if (docId === LANDING) {
    return JSON.stringify({ spans: [{ docId, from: 0, to: 30, quote: 'The ferry was late, as always.', category: 'factual', note: 'ferry timing' }] });
  }
  if (docId === STORM) {
    return JSON.stringify({ spans: [{ docId, from: 12, to: 28, quote: 'The lamp failed.', category: 'factual', note: 'lamp state' }] });
  }
  return JSON.stringify({ spans: [] });
};
export const extractionParams = {
  [LANDING]: extractionFor(LANDING),
  [STORM]: extractionFor(STORM),
};
export const verificationReply = JSON.stringify({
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

type Prompt = { system: string; user: string; jsonSchemaHint: unknown };

/** What an extraction-only coherence.apply returns: the verification prompts, and the arguments to send back with their replies. */
export type VerificationPhase = {
  readonly phase: string;
  readonly outputSchema: unknown;
  readonly applyWith: Record<string, unknown>;
  readonly batches: readonly { readonly pairIds: string[]; readonly prompt: Prompt }[];
};

/** An extraction-only coherence.apply, under the callId `name`. */
export function verificationPhase(harness: Harness, applyWith: Record<string, unknown>, name: string, extraction: Record<string, string> = extractionParams): VerificationPhase {
  return valueOf(external(harness, 'coherence.apply', { ...applyWith, extraction }, callId(name))).data as VerificationPhase;
}

export function briefCoherence(harness: Harness) {
  return valueOf(external(harness, 'coherence.brief', { scope, categories: ['factual'] }, callId('coherence-brief'))).data as {
    briefId: string;
    outputSchema: unknown;
    documents: { docId: string; prompt: Prompt }[];
    applyWith: Record<string, unknown>;
  };
}
