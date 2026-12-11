import { expect, type Page } from '@playwright/test';

import { agent } from './agent-page.js';
import { fakeEndpoint, useFakeEndpoint as configureEndpoint, type FakeAnswer, type FakeReply, type FakeRequest } from './endpoint.js';
import { binderTitle, openSample, waitForSaved } from './support.js';

/**
 * What the agent and run specs share beyond the agent page object: a scripted model turn that discovers and calls its tools, an ask
 * answered, and the readers of what a turn wrote. Not a spec file: it is imported.
 */

async function nameIt(page: Page, title: string): Promise<void> {
  const field = page.getByRole('textbox', { name: 'Rename Untitled' });
  await expect(field).toBeFocused();
  await field.fill(title);
  await page.keyboard.press('Enter');
}

/** A chapter, from the binder's own New folder button. */
export async function newFolderChapter(page: Page, title: string): Promise<void> {
  await page.getByRole('button', { name: 'New folder' }).click();
  await nameIt(page, title);
  await expect(binderTitle(page, title)).toBeVisible();
}

/** A scene in the selected chapter, from the binder's New document button, named once its field has focus; `text` is typed and saved. */
export async function newTypedScene(page: Page, title: string, text: string): Promise<void> {
  await page.getByRole('toolbar', { name: 'Binder actions' }).getByRole('button', { name: 'New document' }).click();
  await nameIt(page, title);
  await page.getByRole('textbox', { name: 'Document text' }).fill(text);
  await waitForSaved(page);
}

/** One tool call a scripted turn makes: the call's id, the tool, and its params. */
export interface ScriptedCall {
  readonly id: string;
  readonly name: string;
  readonly params: unknown;
}

/**
 * A scripted model that discovers its tools with `tool.search` for `query`, makes one `calls` entry per round (each built from the
 * request it answers), and then answers with `answer` of the results. A request that declares no tools (the setup's probe) is
 * answered `Ready.`.
 */
export function toolTurns(query: string, calls: readonly ((request: FakeRequest) => ScriptedCall)[], answer: (request: FakeRequest) => string | FakeAnswer): FakeReply {
  return (request) => {
    if (request.tools === undefined) return 'Ready.';
    if (request.assistantTurns === 0) return { text: '', toolCalls: [{ id: 'discover', name: 'tool.search', arguments: JSON.stringify({ query }) }] };
    const call = calls[request.assistantTurns - 1]?.(request);
    if (call !== undefined) return { text: '', toolCalls: [{ id: call.id, name: call.name, arguments: JSON.stringify(call.params) }] };
    const answered = answer(request);
    return typeof answered === 'string' ? { text: answered } : answered;
  };
}

/** Sends `intent` and waits for the last turn to hold `text`, with the panel idle again. */
export async function askAndExpect(page: Page, intent: string, text: string, timeout = 30000): Promise<void> {
  await agent(page).send(intent);
  const panel = page.getByTestId('agent-panel');
  await expect(panel.locator('.agent-turn').last()).toContainText(text, { timeout });
  await expect(panel).toHaveAttribute('data-state', 'idle');
}

/** The sample project, opened by the first-run demo, with `reply` answering as the active endpoint; with `intent`, sent from the panel. */
export async function sampleWith(page: Page, reply: FakeReply, intent?: string): Promise<void> {
  await fakeEndpoint(page, reply);
  await configureEndpoint(page);
  await openSample(page, { goto: false });
  if (intent !== undefined) await agent(page).send(intent);
}
