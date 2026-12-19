import { fileURLToPath } from 'node:url';
import { expect, type BrowserContext, type Locator, type Page, type Request, type TestInfo } from '@playwright/test';
import type * as UiAgentModule from '../apps/desktop/test/ui-agent-fixture.js';

import { agent } from './agent-page.js';
import { fakeEndpoint, useFakeEndpoint as configureEndpoint, type FakeAnswer, type FakeReply, type FakeRequest } from './endpoint.js';
import { binderTitle, openSample, waitForSaved } from './support.js';

/**
 * What the agent and run specs share beyond the agent page object: a scripted model turn that discovers and calls its tools, an ask
 * answered, and the readers of what a turn wrote. Not a spec file: it is imported.
 */

/** Rename the row or card that is in rename mode, as the writer does: the field is named for the placeholder it was given. */
export async function nameIt(page: Page, title: string): Promise<void> {
  const field = page.getByRole('textbox', { name: 'Rename Untitled' });
  await expect(field).toBeFocused();
  await field.fill(title);
  await page.keyboard.press('Enter');
}

/** A chapter, from the binder's own New folder button. With no part selected, a new folder goes beside the selected chapter, into the manuscript. */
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

/** Routes the fake endpoint through `reply` and makes it the active provider (this loads the app). */
export async function answerWith(page: Page, reply: FakeReply): Promise<void> {
  await fakeEndpoint(page, reply);
  await configureEndpoint(page);
}

/** `answerWith` that counts the requests `reply` answers; returns the count so far. */
export async function countedEndpoint(page: Page, reply: FakeReply): Promise<() => number> {
  let requests = 0;
  await answerWith(page, (request) => { requests += 1; return reply(request); });
  return () => requests;
}

/** The sample project, opened by the first-run demo, with `reply` answering as the active endpoint; with `intent`, sent from the panel. */
export async function sampleWith(page: Page, reply: FakeReply, intent?: string): Promise<void> {
  await answerWith(page, reply);
  await openSample(page, { goto: false });
  if (intent !== undefined) await agent(page).send(intent);
}

/**
 * The sample with its demo turn done and the panel idle, `reply` answering as the active endpoint. Returns the requests the endpoint
 * is sent from then on: the demo's own run is the built-in provider's.
 */
export async function recordedSample(page: Page, reply: FakeReply): Promise<FakeRequest[]> {
  const seen: FakeRequest[] = [];
  await answerWith(page, (request) => { seen.push(request); return reply(request); });
  await openSample(page, { goto: false });
  await expect(page.locator('.agent-turn')).toHaveCount(1);
  await expect(page.locator('.agent-report-text')).toHaveCount(1);
  await expect(page.getByTestId('agent-panel')).toHaveAttribute('data-state', 'idle');
  seen.length = 0;
  return seen;
}

/** The text after "Request: " in the request's user messages, up to the line's end. */
export function requestOf(user: string): string {
  const at = user.indexOf('Request: ');
  if (at === -1) return '';
  const rest = user.slice(at + 'Request: '.length);
  const end = rest.indexOf('\n');
  return end === -1 ? rest : rest.slice(0, end);
}

/** A plain answer of `text` on the request's own wire: a native reply when it declares tools, else the JSON envelope. */
export function plainAnswer(request: FakeRequest, text: string): string | FakeAnswer {
  return request.tools !== undefined ? { text } : JSON.stringify({ reply: text });
}

/**
 * Holds every POST to the fake endpoint that `when` accepts until `release()`, the later fake routes answering it then;
 * `requested()` says whether one has come. A request the page abandons (a reload) is dropped.
 */
export async function holdPosts(page: Page, when: (request: Request) => boolean = () => true) {
  let release = (): void => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  let requested = false;
  await page.route('https://127.0.0.1:5999/**', async (route) => {
    if (route.request().method() === 'POST' && when(route.request())) {
      requested = true;
      await held;
    }
    try { await route.fallback(); } catch { return; }
  });
  return { release, requested: () => requested };
}

/** Holds every request matching `pattern` until `release()`, and counts them; `started` settles at the first. */
export async function holdRoute(target: Page | BrowserContext, pattern: string | RegExp) {
  let release = (): void => {};
  let entered = (): void => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  const started = new Promise<void>((resolve) => { entered = resolve; });
  let starts = 0;
  await target.route(pattern, async (route) => {
    starts++;
    entered();
    await held;
    await route.continue();
  });
  return { started, release, starts: () => starts };
}

/** Screenshots `target` (the page, or one element) into the test's output as `name`, and attaches it as `label`. */
export async function attachShot(target: Page | Locator, testInfo: TestInfo, name: string, label: string): Promise<void> {
  const path = testInfo.outputPath(name);
  await target.screenshot({ path });
  await testInfo.attach(label, { path, contentType: 'image/png' });
}

type UiAgent = typeof UiAgentModule;
const uiAgentUrl = `/@fs/${fileURLToPath(new URL('../apps/desktop/test/ui-agent-fixture.ts', import.meta.url)).replaceAll('\\', '/').replace(/^\/+/, '')}`;

/** What the UI SDK (ui-agent-fixture.ts) lists on the page. */
export async function sdkSnapshot(page: Page) {
  return page.evaluate(async (url) => (await import(/* @vite-ignore */ url) as UiAgent).agent.snapshot(), uiAgentUrl);
}

/** Runs one UI SDK step, `action` on the entry `ref`, and returns what the SDK answered. */
export async function sdkAct(page: Page, ref: string, action: string, args: unknown[] = []) {
  return page.evaluate(async ({ url, ref, action, args }) => {
    const { agent } = await import(/* @vite-ignore */ url) as UiAgent;
    return agent.act({ steps: [{ ref, action, args }] });
  }, { url: uiAgentUrl, ref, action, args });
}

/** Approves the UI SDK's next paid request, as the person at the page would. */
export async function sdkApprove(page: Page): Promise<void> {
  await page.evaluate(async (url) => (await import(/* @vite-ignore */ url) as UiAgent).approve(), uiAgentUrl);
}

/** The UI SDK's entry labelled `label`, and what pressing it through the SDK returned. */
export async function pressThroughSdk(page: Page, label: string) {
  const entry = (await sdkSnapshot(page)).find((candidate) => candidate.label === label);
  expect(entry).toBeDefined();
  return { entry, result: await sdkAct(page, entry!.ref, 'press') };
}
