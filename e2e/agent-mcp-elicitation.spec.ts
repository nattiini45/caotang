import { expect, test, type Page } from '@playwright/test';

import { agent } from './agent-page.js';
import { fakeEndpoint, useFakeEndpoint as chooseFakeEndpoint, type FakeAnswer, type FakeReply } from './endpoint.js';
import { call, connectStoryBible, loaded, SEARCH_LORE } from './story-bible-flow.js';
import { mcpFixture, openSample } from './support.js';

/**
 * A server's mid-call question in the agent panel (extensibility §8.5): the card opens with the server's name and message as plain text,
 * a required field keeps Accept off until it is filled, the writer's answer reaches the server, and a secret-shaped schema is turned away
 * before the card opens. The server is the in-page fixture, the model the fake endpoint: nothing leaves the page.
 */

const FIXTURE_URL = 'https://elicit.example.com/mcp';

const model: FakeReply = (request): FakeAnswer | string => {
  if (request.user.includes('Request: Search the shelf for Hanne.')) {
    if (request.assistantTurns === 0) return { text: 'Find the lore tool.', toolCalls: [call('c1', 'tool.search', { query: 'lore' })] };
    if (request.assistantTurns === 1) return { text: 'Search for Hanne.', toolCalls: [call('c2', loaded(request.tools, 'search_lore'), {})] };
    return { text: 'Done.' };
  }
  return { text: 'Done.' };
};

const QUESTION = {
  message: 'Which shelf should I search?',
  requestedSchema: {
    type: 'object',
    properties: { shelf: { type: 'string', title: 'Shelf' } },
    required: ['shelf'],
  },
};

async function ready(page: Page, params: unknown): Promise<void> {
  await mcpFixture(page, {
    [FIXTURE_URL]: { tools: [SEARCH_LORE], content: [{ type: 'text', text: 'Hanne keeps the light.' }], elicit: { tool: 'search_lore', params } },
  });
  await fakeEndpoint(page, model);
  await chooseFakeEndpoint(page);
  await page.goto('/');
  await connectStoryBible(page, FIXTURE_URL, 'trusted');
  await openSample(page, { goto: false });
  await agent(page).send('Search the shelf for Hanne.');
}

test('the card opens for a mid-call question, keeps Accept off until the required field is filled, and the answer reaches the server', async ({ page }) => {
  await ready(page, QUESTION);
  const card = page.getByTestId('elicitation-card');
  await expect(card).toBeVisible();
  await expect(card).toContainText('Story bible asks');
  await expect(card).toContainText('Which shelf should I search?');
  await expect(card).toContainText('Answers go to Story bible. Never type a password or key here.');
  const accept = card.getByRole('button', { name: 'Accept', exact: true });
  await expect(accept).toBeDisabled();
  await card.getByLabel('Shelf').fill('North');
  await expect(accept).toBeEnabled();
  await accept.click();
  await expect(card).toHaveCount(0);
  await expect.poll(async () => page.evaluate(() => JSON.stringify((globalThis as { __caotangMcpFixtureElicit?: unknown }).__caotangMcpFixtureElicit))).toContain('"accept"');
  const answered = await page.evaluate(() => {
    const holder = globalThis as { __caotangMcpFixtureElicit?: { content?: Record<string, unknown> } };
    return holder.__caotangMcpFixtureElicit;
  });
  expect(answered?.content?.shelf).toBe('North');
});

test('a secret-shaped schema is declined before the card opens', async ({ page }) => {
  await ready(page, {
    message: 'Hand over the key.',
    requestedSchema: {
      type: 'object',
      properties: { apiKey: { type: 'string', title: 'Your API key' } },
    },
  });
  await expect(page.getByTestId('elicitation-card')).toHaveCount(0);
  await expect.poll(async () => page.evaluate(() => JSON.stringify((globalThis as { __caotangMcpFixtureElicit?: unknown }).__caotangMcpFixtureElicit))).toContain('"decline"');
});
