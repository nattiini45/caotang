/**
 * The zero-key demo answers its three intents and refuses every other request (context-assembly §6). A drafting call the demo did
 * not script gets an error and no text, so no draft can reach a card or a scene (coherence.md §6.3). The app's list is the demo's
 * scripts, then the echo fallback; the planner's own fallback (providers.ts) sits between them and is not part of the gateway.
 */

import { describe, expect, it } from 'vitest';

import { ProviderError } from '../src/index.js';
import type { ChatRequest } from '../src/types.js';
import { DEMO_REFUSAL, DRAFT_PREFIX, PLANNER_PREFIX, createMockProvider, demoScripts, echo, plannerScript, userTextOf } from '../src/mock/index.js';
import { collect } from './helpers.js';

/** The app's script list for the demo provider, without the planner fallback the app puts after the demo scripts. */
const appScripts = [...demoScripts, echo];

const PLAN_FORMAT: ChatRequest['responseFormat'] = { jsonSchemaHint: { title: 'Plan', description: 'A JSON object.' } };

/** A call the way the harness sends one: the role text as the system message, and the assembled task as the user message. */
function call(system: string, user: string, responseFormat: ChatRequest['responseFormat'] = 'text'): ChatRequest {
  return { messages: [{ role: 'system', content: system }, { role: 'user', content: user }], responseFormat };
}

/** A drafting call for a brief in a document the demo does not script. */
const draftingCall = (brief: string): ChatRequest =>
  call(`${DRAFT_PREFIX} Write the prose for the scene described below. Output the prose only.`, `Document "The Ferry":\nMode: rewrite_selection\nBrief: ${brief}`);

/** A planner call: its system message names the agent, and it asks for a JSON object. */
const plannerCall = (intent: string): ChatRequest => call(`${PLANNER_PREFIX} Plan the steps.`, `Request: ${intent}`, PLAN_FORMAT);

/** What a provider running `scripts` answers a call with: the text it streamed, and the error it raised, if any. */
async function answer(request: ChatRequest, scripts = appScripts): Promise<{ readonly text: string; readonly error: unknown }> {
  const { chunks, error } = await collect(createMockProvider({ scripts }).complete(request));
  return { text: chunks.map((chunk) => chunk.delta ?? '').join(''), error };
}

/** The demo refused the call: no text, and the demo's words. */
async function expectRefused(request: ChatRequest): Promise<void> {
  const { text, error } = await answer(request);
  expect(text).toBe('');
  expect((error as ProviderError | undefined)?.message).toBe(DEMO_REFUSAL);
}

describe('the zero-key demo refuses what its three intents do not answer', () => {
  it('refuses a drafting call for any other brief with the demo words, and no text', async () => {
    const { text, error } = await answer(draftingCall('Name the POV character.'));
    expect(text).toBe('');
    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).kind).toBe('provider');
    expect((error as ProviderError).message).toBe(DEMO_REFUSAL);
  });

  it('never answers a drafting call with the echo of its prompt, so a project overview cannot become a draft', async () => {
    const { text, error } = await answer(draftingCall('Rewrite the passage about the ferry.'));
    expect(text).not.toContain('Document "The Ferry"');
    expect(text).toBe('');
    expect(error).toBeDefined();
  });

  it('still answers the opening-scene brief of its own intent with its draft', async () => {
    const { text, error } = await answer(call(
      `${DRAFT_PREFIX} Write the prose for the scene described below.`,
      'Document "The Friend":\nMode: draft\nBrief: The friend arrives by boat, soaked, with news of Elena.',
    ));
    expect(error).toBeUndefined();
    expect(text).toContain('The ferry came in on the evening tide');
  });

  it('answers the synopsis of its own chapters, and refuses a scene draft of one of them', async () => {
    const answered = await answer(call(`${DRAFT_PREFIX} Write a synopsis of the document below.`, 'Document "The Landing":\nBrief: write the synopsis of this document.'));
    expect(answered.text).toContain('Elena comes back');
    await expectRefused(call(`${DRAFT_PREFIX} Write the prose for the scene described below.`, 'Document "The Landing":\nMode: draft\nBrief: Open with the storm.'));
  });

  it('matches no demo script for a planner call it does not know, so the planner fallback the app adds is what answers it', async () => {
    // The app answers such a planner call with a plain reply (providers.ts, its own test is in e2e/unit/agent-demo-provider.spec.ts).
    // Here: the demo scripts take no such call, and the refusal must not take it either, or the reply would be an error.
    const planner = plannerCall('Something the demo does not know.');
    expect(userTextOf(planner)).toContain('Something the demo does not know.');
    expect(demoScripts.some((script) => script.match(planner))).toBe(false);
    const fallback = plannerScript(() => JSON.stringify({ reply: DEMO_REFUSAL }));
    const { text, error } = await answer(planner, [...demoScripts, fallback, echo]);
    expect(error).toBeUndefined();
    expect(text).toBe(JSON.stringify({ reply: DEMO_REFUSAL }));
  });

  // The demo's continuity intent runs the deterministic coherence.scan, a read with no model call, so the model-backed continuity.scan
  // is not one of its intents any more: its call is refused like any other the demo did not script.
  it('refuses a model-backed continuity scan, which none of its intents sends, whichever aspects it names', async () => {
    for (const aspects of ['timeline', 'timeline, characters']) {
      await expectRefused(call(
        `${DRAFT_PREFIX} Check the documents below for continuity problems.`,
        `Check these documents for continuity problems in these aspects: ${aspects}.\nDocument "The Storm":`,
        { jsonSchemaHint: { title: 'Continuity findings', description: 'Exactly one JSON object with a "findings" list.' } },
      ));
    }
  });

  /** The focus frame of a rewrite_selection call (context-assembly, the focus layer): the document line, then the selection. */
  const rewrite = (title: string, passage: string, preceding = 'The ferry was late, as always.', precedingLength = 40): ChatRequest => call(
    `${DRAFT_PREFIX} Rewrite the selected passage. Output the prose only.`,
    `Document: ${title} (rewrite selection; ${precedingLength} characters of preceding text, then the selection of ${passage.length} characters)\n\nPreceding text:\n${preceding}\n\nSelection to rewrite:\n${passage}\n\n# Task\n\nRewrite this passage so it no longer conflicts with the rest of the story.`,
  );

  it('rewrites a demo statement in its own demo document for Fix with agent, and refuses any other rewrite', async () => {
    const own = await answer(rewrite('The Landing', 'The ferry was late, as always.'));
    expect(own.error).toBeUndefined();
    // Each statement gets its own rewrite, about the same event: the Landing's is about the ferry, the Storm's about the lamp.
    expect(own.text).toBe('The ferry was late, held at the mainland until the storm had passed.');
    const storm = await answer(rewrite('The Storm', 'The lamp failed.'));
    expect(storm.error).toBeUndefined();
    expect(storm.text).toBe('The lamp failed once the ferry was already in.');
    await expectRefused(rewrite('The Landing', 'the lamp stayed dark'));
  });

  it('refuses a rewrite of the same demo sentence in a document that is not the demo manuscript', async () => {
    // The writer's own scene can hold the sentence the demo rewrites. Only its own document gets the demo's rewrite, so this is refused.
    await expectRefused(rewrite('The Lamp', 'The lamp failed.', '(none)', 0));
  });

  it('refuses a structured drafting call the demo did not script, too', async () => {
    await expectRefused(call(`${DRAFT_PREFIX} Reply with one JSON object.`, 'Document "The Ferry":\nBrief: Check the timeline.', { jsonSchemaHint: { title: 'x', description: 'x' } }));
  });
});

describe('the zero-key demo draft, after the loop refuses its step', () => {
  // The loop calls the planner again after a refused step, with the refusal as its last message (harness loop: "Step 1 (...) was
  // refused"). The demo's reply must say no draft was made: it used to say "Drafted the opening scene of The Friend." unconditionally.
  it.each([
    ['an opening-scene step with the words that no draft was made', 'Draft the opening scene of The Friend.', 'scene.draft', { doc: 'The Friend' }, 'The Friend', 'Drafted', 'No draft was made'],
    ['a synopsis step with the words that no synopses were written', 'Fill in the synopses for Chapter 1.', 'synopsis.fill', { docs: ['The Landing', 'The Storm'] }, 'The Landing', 'Filled', 'No synopses were written'],
  ])('answers a refused %s, never with a success', async (_name, request, tool, params, doc, success, notMade) => {
    const afterRefusal: ChatRequest = {
      messages: [
        { role: 'system', content: `${PLANNER_PREFIX} Plan the steps.` },
        { role: 'user', content: `Request: ${request}` },
        { role: 'assistant', content: JSON.stringify({ steps: [{ tool, params, expect: 'x' }] }) },
        { role: 'user', content: `Step 1 (${tool}) was refused: no document is called ${doc}.` },
      ],
      responseFormat: PLAN_FORMAT,
    };
    const { text, error } = await answer(afterRefusal);
    expect(error).toBeUndefined();
    const reply = (JSON.parse(text) as { reply: string }).reply;
    expect(reply).not.toContain(success);
    expect(reply).toContain(notMade);
    expect(reply).toContain(doc);
  });

  it('keeps the wording of the refusal on the Settings page the writer uses, not the first-run card that can be dismissed', () => {
    expect(DEMO_REFUSAL).toContain('Settings > Providers');
    expect(DEMO_REFUSAL).not.toContain('first-run card');
  });
});
