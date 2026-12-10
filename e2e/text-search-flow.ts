import { expect, type BrowserContext, type Page } from '@playwright/test';
import { agent } from './agent-page.js';
import { fakeEndpoint, useFakeEndpoint as configureEndpoint, type FakeReply } from './endpoint.js';
import { toolTurns } from './agent-run-support.js';
import { binderTitle, openSample } from './support.js';

/** A model turn that discovers local passage search and calls `text.search` with `params`, recording the tool text of every request it is sent. */
export function searchTurn(received: string[], id: string, params: unknown, answer: (tool: string) => string): FakeReply {
  const turns = toolTurns('find project passages', [() => ({ id, name: 'text.search', params })], (request) => answer(request.tool));
  return (request) => {
    if (request.tools !== undefined) received.push(request.tool);
    return turns(request);
  };
}

export async function searchWhileTyping(page: Page, context: BrowserContext): Promise<void> {
  const sent: string[] = [];
  const violations: string[] = [];
  page.on('console', (message) => { if (message.type() === 'error' && /content.security.policy/i.test(message.text())) violations.push(message.text()); });
  let release!: () => void;
  let started!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const entered = new Promise<void>((resolve) => { started = resolve; });
  let workers = 0;
  await context.route(/text-search\.worker(?:\.ts|-[^/]+\.js)/, async (route) => {
    workers++;
    started();
    await held;
    await route.continue();
  });
  await fakeEndpoint(page, searchTurn(sent, 'search', { query: 'ferry' }, (tool) => (tool.includes('The ferry was late') ? 'The local search returned the ferry passage.' : 'No passage.')));
  try {
    await configureEndpoint(page);
    await openSample(page, { goto: false });
    const panel = page.getByTestId('agent-panel');
    await expect(panel.locator('.agent-turn')).toHaveCount(1);
    await expect(panel).toHaveAttribute('data-state', 'idle');
    await binderTitle(page, 'The Landing').click();
    expect(workers).toBe(0);
    await agent(page).send('Find the ferry passage.');
    await entered;
    const editor = page.getByRole('textbox', { name: 'Document text' });
    await editor.click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type(' The writer keeps typing.');
    await expect(editor).toContainText('The writer keeps typing.');
    expect(sent).toHaveLength(2);
    expect(workers).toBe(1);
    release();
    await expect(panel.locator('.agent-turn').last()).toContainText('The local search returned the ferry passage.');
    await expect(panel).toHaveAttribute('data-state', 'idle');
    expect(sent).toHaveLength(3);
    expect(violations).toEqual([]);
  } finally { release(); }
}
