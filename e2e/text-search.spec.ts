import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { agent } from './agent-page.js';
import { askAndExpect } from './agent-run-support.js';
import { fakeEndpoint, useFakeEndpoint } from './endpoint.js';
import { openSample, projectIdOf, projectTrace } from './support.js';
import { searchTurn, searchWhileTyping } from './text-search-flow.js';
import type * as Store from '../packages/store/src/index.js';
import type { TextSearchRequest } from '../apps/desktop/src/app/text-search-protocol.js';

const STORE_URL = `/@fs/${fileURLToPath(new URL('../packages/store/src/index.ts', import.meta.url)).replaceAll('\\', '/').replace(/^\/+/, '')}`;

/** The sample project, opened by the first-run demo once the fake endpoint is set up, with its scan recorded and the agent idle. */
async function openScannedSample(page: Page): Promise<void> {
  await openSample(page, { goto: false });
  await expect.poll(() => projectTrace(page)).toContain('coherence.scan');
  await expect(page.getByTestId('agent-panel')).toHaveAttribute('data-state', 'idle');
}

test('cold local passage search leaves typing responsive under the development CSP', async ({ page, context }) => {
  await searchWhileTyping(page, context);
});

test('a codex-only search sends no binder text to the worker and leaves the manuscript unchanged', async ({ page }) => {
  await page.addInitScript(() => {
    const original = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message: unknown, options?: StructuredSerializeOptions | Transferable[]) {
      const request = message as TextSearchRequest;
      if (Array.isArray(request?.params?.['fields']) && request.params['fields'].every((field) => field === 'codex')) {
        (globalThis as unknown as { searchProjection: unknown }).searchProjection = { documents: request.state.documents.size, text: request.state.manifest.tree.some((node) => node.synopsis !== '' || node.notes !== '') };
      }
      return original.call(this, message, Array.isArray(options) ? { transfer: options } : options);
    };
  });
  await fakeEndpoint(page, searchTurn([], 'codex', { query: 'keeper', fields: ['codex'] }, (tool) => (tool.includes('"field":"codex"') ? 'The local codex search returned the keeper.' : 'No codex result.')));
  await useFakeEndpoint(page);
  await openScannedSample(page);
  const before = await projectTrace(page);
  await askAndExpect(page, 'Find the keeper in the codex only.', 'The local codex search returned the keeper.');
  expect(await page.evaluate(() => (globalThis as unknown as { searchProjection: unknown }).searchProjection)).toEqual({ documents: 0, text: false });
  expect(await projectTrace(page)).toEqual(before);
});

test('a scoped read-ask waits for approval before starting local passage search', async ({ page }) => {
  const received: string[] = [];
  let workers = 0;
  page.on('worker', () => { workers++; });
  await fakeEndpoint(page, searchTurn(received, 'find-ferry', { query: 'ferry' }, (tool) => (tool.includes('The ferry was late') ? 'The approved search found the ferry.' : 'No passage.')));
  await useFakeEndpoint(page);
  await openScannedSample(page);
  const panel = page.getByTestId('agent-panel');
  const projectId = await projectIdOf(page);
  if (projectId === null) throw new Error('The sample project must be open.');
  await page.getByRole('button', { name: 'Projects', exact: true }).click();
  await page.evaluate(async ({ url, projectId }) => {
    const store = await import(/* @vite-ignore */ url) as typeof Store;
    const runtime = await store.openRuntimeStore(indexedDB);
    try {
      const state = await store.readProjectState(runtime, projectId);
      const folder = state.manifest.tree.find((node) => node.title === 'Chapter 1')!;
      state.manifest.agent = { ...state.manifest.agent, rules: [{ tool: 'text.search', effect: 'ask', access: 'read', scope: { subtree: folder.id } }] };
      await store.writeProjectState(runtime, state);
    } finally { runtime.close(); }
  }, { url: STORE_URL, projectId });
  await page.reload();
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await panel.getByRole('button', { name: 'Agent', exact: true }).click();
  await expect(panel).toHaveAttribute('data-state', 'idle');
  await agent(page).send('Find the ferry passage.');
  const card = agent(page).planCard();
  await expect(card).toBeVisible();
  await expect(card).toContainText('text.search');
  expect(received).toHaveLength(2);
  expect(workers).toBe(0);
  await agent(page).approve();
  await expect(panel.locator('.agent-turn').last()).toContainText('The approved search found the ferry.');
  expect(received).toHaveLength(3);
  expect(workers).toBe(1);
});

test('the agent discovers local passage search and reads its result without a manuscript write', async ({ page }) => {
  const received: string[] = [];
  await fakeEndpoint(page, searchTurn(received, 'find-ferry', { query: 'ferry', fields: ['body'] }, (tool) => (tool.includes('The ferry was late') ? 'The ferry first appears in The Landing.' : 'The ferry passage was not returned.')));
  await useFakeEndpoint(page);
  await openScannedSample(page);
  const before = await projectTrace(page);
  await askAndExpect(page, 'Where did I first mention the ferry?', 'The ferry first appears in The Landing.');
  expect(received).toHaveLength(3);
  const result = JSON.parse(received.at(-1)!.split('\n').at(-1)!);
  expect(result).toMatchObject({ ok: true, data: { total: 1, truncated: false, hits: [{ field: 'body', title: 'The Landing', snippet: { text: 'The ferry was late, as always.' } }] } });
  expect(await projectTrace(page)).toEqual(before);
  await expect(agent(page).planCard()).toHaveCount(0);
  await expect(page.getByTestId('checkpoint')).toHaveCount(0);
});
