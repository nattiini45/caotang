import { expect, type Page } from '@playwright/test';

/**
 * What the agent specs that call a connected MCP server share: the in-page fixture's two story-bible tools, a scripted tool call, the
 * qualified name a loaded server tool goes by, and the fixture connected from Settings as a writer would. Not a spec file: it is imported.
 */

/** The fixture's read-only lookup. */
export const SEARCH_LORE = { name: 'search_lore', description: 'Finds entries in the story bible.', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } };
/** The fixture's note writer. */
export const WRITE_NOTE = { name: 'write_note', description: 'Writes a note into the story bible.', inputSchema: { type: 'object' } };

/** One tool call of a scripted model answer. */
export const call = (id: string, name: string, args: unknown) => ({ id, name, arguments: JSON.stringify(args) });

/** The qualified name of a loaded server tool, from the tools the request declares. */
export const loaded = (tools: readonly string[] | undefined, tool: string): string => tools?.find((name) => name.startsWith('mcp__') && name.endsWith(`__${tool}`)) ?? `missing_${tool}`;

/**
 * Connects the fixture at `url` as "Story bible" from Settings › MCP & tools: switched on, added and connected. `approval` then decides
 * the rest: `none` leaves the tool list unapproved, `trusted` approves it and trusts its reads, `healthy` also waits for Healthy first.
 */
export async function connectStoryBible(page: Page, url: string, approval: 'none' | 'trusted' | 'healthy' = 'healthy'): Promise<void> {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.getByTestId('settings');
  await settings.getByRole('button', { name: 'MCP & tools' }).click();
  await settings.getByTestId('mcp-master').check();
  const form = settings.getByRole('form', { name: 'Add a server' });
  await form.getByLabel('Name').fill('Story bible');
  await form.getByLabel('Server address (https://…, or http://localhost…)').fill(url);
  await form.getByRole('button', { name: 'Add server' }).click();
  const bible = settings.locator('[data-server="Story bible"]');
  const state = bible.getByTestId('mcp-state');
  await bible.getByRole('button', { name: 'Connect', exact: true }).click();
  if (approval === 'none') await expect(state).toHaveText(/Connected|Healthy/);
  else {
    await expect(state).toHaveText('Connected');
    await bible.getByRole('button', { name: 'Approve this tool list' }).click();
    if (approval === 'healthy') await expect(state).toHaveText('Healthy');
    await bible.getByRole('checkbox', { name: 'Trusted for reads: Story bible' }).check();
  }
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
}
