/**
 * The mock the product runs its demo provider on: the three demo intents, a fixed answer for anything else from the planner, and the
 * echo fallback. The app and the SDK's `provider: 'mock'` both build it here, so there is one script list, not a copy per host.
 */

import { textOf } from '../parts.js';
import { DEMO_REFUSAL, demoScripts, plannerScript, userTextOf } from './agent-scripts.js';
import { createMockProvider, type MockProvider } from './mock-provider.js';
import { echo } from './scripts.js';

/**
 * What the demo provider says to anything outside its three demo intents: the same words the gateway's demo refuses a drafting call
 * with, held once in the gateway's mock (`DEMO_REFUSAL`), so a copy change cannot leave the planner's reply and the refusal apart.
 */
export const DEMO_FALLBACK_REPLY = DEMO_REFUSAL;


/**
 * The home agent's zero-key answer: it cannot reason, but it can run the bundled-guide search the home harness offers. The
 * first planner call makes that one read; the call after its result gives a fixed pointer instead of inventing prose.
 */
const homePlanner = plannerScript((req) => {
  const wire = JSON.stringify(req.messages);
  if (!wire.includes('help.search')) return undefined;
  const users = req.messages.filter((message) => message.role === 'user').map((message) => textOf(message.content));
  const toolRan = (users.at(-1) ?? '').startsWith('Tool results:');
  const user = users.filter((message) => !message.startsWith('Tool results:')).at(-1) ?? userTextOf(req);
  const create = /create(?: a)? project(?: called| named)?\s+["“]?([^"”.\n]+?)["”]?(?:\.|\n|$)/i.exec(user);
  if (create !== null) {
    const title = (create[1] ?? '').trim();
    if (!toolRan) {
      return JSON.stringify({ steps: [{ tool: 'setup.createProject', params: { title, location: 'browser' }, expect: `create the project “${title}” after confirmation` }] });
    }
    return JSON.stringify({ reply: `The demo created “${title}” after your confirmation. Caotang is opening it now.` });
  }
  if (!toolRan) {
    return JSON.stringify({ steps: [{ tool: 'help.search', params: { query: user.slice(0, 300), limit: 3 }, expect: 'answer the question from the bundled guide' }] });
  }
  return JSON.stringify({ reply: 'The demo searched the bundled guide. The relevant sections are quoted in the step above; the setup actions there can open provider settings, create a project, or import a file, each after your confirmation.' });
});

export function appMockProvider(): MockProvider {
  return createMockProvider({
    scripts: [...demoScripts, homePlanner, plannerScript(() => JSON.stringify({ reply: DEMO_FALLBACK_REPLY })), echo],
  });
}
