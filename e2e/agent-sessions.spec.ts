import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './test.js';
import { sdkAct, sdkApprove, sdkSnapshot, answerWith } from './agent-run-support.js';
import { endpointRoute, FAKE_ENDPOINT, fakeEndpoint, type FakeReply } from './endpoint.js';
import { createProject, idbGet, idbPut, openSettings, projectTrace, waitForSaved } from './support.js';

const WORDS = {
  en: {
    send: 'Send', projectName: 'Project name', createProject: 'Create project', edit: 'Edit', editProvider: 'Edit provider', saveChanges: 'Save changes',
    close: 'Close', noRequest: 'No request was sent.', compactChat: 'Compact Chat conversation', providerSettings: 'Open provider settings',
    startNewSession: 'Start a new session', role: 'Conversation role', focus: 'Compaction focus (optional)', compact: 'Compact',
    headings: ["Writer's standing requests", 'Decisions', 'Done', 'Open threads'], editSummary: 'Edit summary', summary: 'Session summary',
    saveSummary: 'Save summary', cancel: 'Cancel', open: 'Open', editedByYou: 'Edited by you', compaction: 'Conversation compaction',
    newSession: 'New session', fork: /^Fork from here/, fork1: '· fork 1', openSession: /^Open session/, deleteSession: /^Delete session /,
  },
  de: {
    send: 'Senden', projectName: 'Projektname', createProject: 'Projekt erstellen', edit: 'Bearbeiten', editProvider: 'Anbieter bearbeiten', saveChanges: 'Änderungen speichern',
    close: 'Schließen', noRequest: 'Es wurde keine Anfrage gesendet.', compactChat: 'Chat-Gespräch zusammenfassen', providerSettings: 'Anbietereinstellungen öffnen',
    startNewSession: 'Neue Sitzung beginnen', role: 'Gesprächsrolle', focus: 'Schwerpunkt der Zusammenfassung (optional)', compact: 'Zusammenfassen',
    headings: ['Dauerhafte Wünsche', 'Entscheidungen', 'Erledigt', 'Offene Fäden'], editSummary: 'Zusammenfassung bearbeiten', summary: 'Sitzungszusammenfassung',
    saveSummary: 'Zusammenfassung speichern', cancel: 'Abbrechen', open: 'Öffnen', editedByYou: 'Von Ihnen bearbeitet', compaction: 'Gesprächszusammenfassung',
    newSession: 'Neue Sitzung', fork: /^Ab hier abzweigen/, fork1: '· Abzweigung 1', openSession: /^Sitzung .* öffnen$/, deleteSession: /^Sitzung .* löschen$/,
  },
} as const;

type Words = (typeof WORDS)[keyof typeof WORDS];

/** A model that records each request's user text and answers a compaction with its four sections, anything else with one sentence. */
function memoryModel(requests: string[]): FakeReply {
  return (request) => {
    requests.push(request.user);
    return request.system.startsWith("Summarise this role's earlier conversation")
      ? JSON.stringify({ standingRequests: 'Keep the storm.', decisions: 'Use the lighthouse.', done: 'Read the opening.', openThreads: 'Find the letter.' })
      : 'The ferryman knows about the letter.';
  };
}

/** Sends `intent` from the panel and waits for its turn to finish, with the panel idle again. */
async function sendAndSettle(panel: Locator, intent: string, send = 'Send'): Promise<void> {
  await panel.getByRole('combobox', { name: /^(Intent|Absicht)$/ }).fill(intent);
  await panel.getByRole('button', { name: send, exact: true }).click();
  await expect(panel.locator('.agent-turn').last()).toHaveClass(/is-done/);
  await expect(panel).toHaveAttribute('data-state', 'idle');
}

test('UI SDK can inspect and operate memory without bypassing paid-request approval', async ({ page }) => {
  const requests: string[] = [];
  await fakeEndpoint(page, memoryModel(requests));
  await prepareProviderPreferences(page, 'en');
  await createProject(page, 'Agent memory');
  await openAgent(page, 'classic');
  const panel = page.getByTestId('agent-panel');
  for (const intent of ['Keep the storm.', 'Use the lighthouse.', 'Who knows about the letter?']) await sendAndSettle(panel, intent);
  const act = (ref: string, action: string, args?: unknown[]) => sdkAct(page, ref, action, args);
  const opened = await act('Conversation memory', 'toggle');
  expect(opened.ok, JSON.stringify(opened)).toBe(true);
  const entries = await sdkSnapshot(page);
  for (const entry of entries) expect(entry.label, `${entry.component} ${entry.ref} has no name`).toBeTruthy();
  for (const label of ['Conversation memory', 'Conversation role', 'Compaction focus (optional)', 'Compact']) {
    expect(entries.map((entry) => entry.label)).toContain(label);
  }
  const role = entries.find((entry) => entry.label === 'Conversation role');
  const choice = role?.items?.find((item) => item.label === 'Drafting');
  expect(choice).toBeDefined();
  expect((await act('Conversation role', 'setValue', [choice!.value])).ok).toBe(true);
  await expect(panel.getByTestId('agent-memory').getByRole('button', { name: 'Compact', exact: true })).toBeDisabled();
  expect((await act('Conversation role', 'setValue', [role!.items!.find((item) => item.label === 'Chat')!.value])).ok).toBe(true);
  expect((await act('Compaction focus (optional)', 'setValue', ['Keep the lighthouse decision.'])).ok).toBe(true);
  const beforeCompact = requests.length;
  expect((await act('Compact', 'press')).ok).toBe(false);
  expect(requests).toHaveLength(beforeCompact);
  await sdkApprove(page);
  expect((await act('Compact', 'press')).ok).toBe(true);
  const memory = panel.getByTestId('agent-memory');
  await expect(memory.locator('.agent-memory-text')).toContainText('Keep the storm.');
  await expect(panel).toHaveAttribute('data-state', 'idle');
  expect(requests).toHaveLength(beforeCompact + 1);
  expect(requests.at(-1)).toContain('Keep the lighthouse decision.');
  expect((await act('Edit summary', 'press')).ok).toBe(true);
  await expect(memory.getByLabel('Session summary', { exact: true })).toBeFocused();
  expect((await act('Session summary', 'setValue', ['x'.repeat(2401)])).ok).toBe(true);
  await expect(memory.getByRole('button', { name: 'Save summary', exact: true })).toBeDisabled();
  expect((await act('Session summary', 'setValue', ['The writer chose the harbour.'])).ok).toBe(true);
  expect((await act('Save summary', 'press')).ok).toBe(true);
  await expect(memory.locator('.agent-memory-text')).toHaveText('The writer chose the harbour.');
  await expect(memory.getByRole('button', { name: 'Edit summary', exact: true })).toBeFocused();
  expect((await act('Edit summary', 'press')).ok).toBe(true);
  expect((await act('Cancel', 'press')).ok).toBe(true);
  await expect(memory.getByRole('button', { name: 'Edit summary', exact: true })).toBeFocused();
  expect((await act('Edit summary', 'press')).ok).toBe(true);
  expect((await act('Session summary', 'setValue', ['## My ending\nThe lighthouse is closed.'])).ok).toBe(true);
  expect((await act('Save summary', 'press')).ok).toBe(true);
  await expect(memory.locator('.agent-memory-text > strong')).toHaveText('My ending');
  await expect(memory.locator('.agent-memory-text')).toContainText('The lighthouse is closed.');
  expect(requests).toHaveLength(beforeCompact + 1);
});

async function openAgent(page: Page, shell: string): Promise<void> {
  if (shell === 'modern') await page.keyboard.press('Control+j');
  else await page.getByTestId('agent-panel').locator('.agent-toggle').click();
  await expect(page.getByTestId('agent-sessions')).toHaveAttribute('data-state', 'ready');
}

/** Opens Settings on `tab`; Modern closes its agent window first, since the companion covers the ornament's More menu. */
async function openSettingsFrom(page: Page, shell: 'classic' | 'modern', lang: 'en' | 'de', tab: string): Promise<Locator> {
  if (shell === 'modern') await page.getByTestId('agent-close').click();
  return openSettings(page, { shell, lang, tab });
}

/**
 * Makes a generic fake-endpoint profile the active provider, with the interface in `language`, by writing the app's own settings
 * once its first-run mock profile is stored; then reloads so the app reads them.
 */
async function prepareProviderPreferences(page: Page, language: string): Promise<void> {
  await page.goto('/');
  await expect(page.getByLabel('Project name')).toBeVisible();
  await expect.poll(async () => {
    const profiles = (await idbGet<{ value: Record<string, unknown>[] }>(page, 'caotang-app', 'kv', 'profiles'))?.value;
    const settings = (await idbGet<{ value: Record<string, unknown> }>(page, 'caotang-app', 'kv', 'settings'))?.value;
    const initial = profiles?.find((profile) => profile['kind'] === 'mock' && profile['isActive'] === true);
    const provider = settings?.['provider'] as { activeProfileId?: unknown } | undefined;
    if (profiles === undefined || initial === undefined || provider?.activeProfileId !== initial['id']) return false;
    const id = 'prv_0000000000';
    await idbPut(page, 'caotang-app', 'kv', { key: 'profiles', value: [
      ...profiles.map((profile) => ({ ...profile, isActive: false })),
      { id, name: 'Fake endpoint', kind: 'endpoint', preset: 'generic', baseUrl: FAKE_ENDPOINT, defaultModel: 'test-model', hasKey: false, isActive: true,
        responseFormat: { supportsJsonObject: true, probedAt: Date.now() } },
    ] });
    await idbPut(page, 'caotang-app', 'kv', { key: 'settings', value: { ...settings, interfaceLanguage: language, provider: { activeProfileId: id } } });
    return true;
  }).toBe(true);
  await page.reload();
}

test('settled sessions survive reload, continue their L6 and fork without a manuscript write', async ({ page }) => {
  const requests: string[] = [];
  await answerWith(page, (request) => { requests.push(request.user); return 'The ferryman knows about the letter.'; });
  await createProject(page, 'Session Book');
  await openAgent(page, 'classic');
  const panel = page.getByTestId('agent-panel');
  await sendAndSettle(panel, 'Who knows about the letter?');
  await expect(panel.locator('.agent-turn')).toHaveCount(1);
  const turnId = await panel.locator('.agent-turn').getAttribute('data-turn');
  await page.reload();
  await page.getByRole('listitem').filter({ hasText: 'Session Book' }).getByRole('button', { name: 'Open', exact: true }).click();
  await openAgent(page, 'classic');
  await expect(panel.getByTestId('stored-turn')).toHaveText('From an earlier visit');
  await expect(panel.locator('.agent-turn')).toHaveAttribute('data-turn', turnId!);
  await sendAndSettle(panel, 'Now tell me who does not.');
  await expect(panel.locator('.agent-turn')).toHaveCount(2);
  expect(requests.at(-1)).toContain('Intent: Who knows about the letter?');
  expect(requests.at(-1)).toContain('The ferryman knows about the letter.');
  const beforeFork = await projectTrace(page);
  await panel.getByTestId('turn-menu').first().getByRole('button', { name: /Turn actions for/ }).click();
  await panel.getByRole('button', { name: /^Fork from here/ }).click();
  await expect(panel.getByTestId('agent-sessions')).toHaveAttribute('data-state', 'ready');
  await expect(panel.locator('.agent-turn')).toHaveCount(1);
  expect(await projectTrace(page)).toEqual(beforeFork);
  await panel.getByTestId('agent-sessions').locator('.agent-session-trigger').click();
  await expect(panel.locator('.agent-session-list > li')).toHaveCount(2);
  await expect(panel.getByTestId('agent-sessions')).toContainText('Forked from');
});

for (const variant of [
  { shell: 'modern', language: 'en', width: 1280, height: 900, theme: 'dark' },
  { shell: 'modern', language: 'de', width: 390, height: 844, theme: 'light' },
  { shell: 'classic', language: 'en', width: 1280, height: 900, theme: 'light' },
  { shell: 'classic', language: 'de', width: 390, height: 844, theme: 'dark' },
] as const) {
  const words: Words = WORDS[variant.language];
  const tag = variant.shell === 'modern' ? '@modern' : [];

  /** Stores the variant's shell and theme, routes nothing yet, and makes the fake endpoint the active provider in its language. */
  const prepare = async (page: Page, route: () => Promise<void>): Promise<void> => {
    await page.addInitScript(({ shell, theme }) => {
      localStorage.setItem('caotang.interface', shell);
      localStorage.setItem('caotang.theme', theme);
    }, variant);
    await route();
    await prepareProviderPreferences(page, variant.language);
  };

  /** Creates the project `name` from the projects screen in the variant's language. */
  const createNamed = async (page: Page, name: string): Promise<void> => {
    await page.getByLabel(words.projectName).fill(name);
    await page.getByRole('button', { name: words.createProject, exact: true }).click();
  };

  test(`${variant.shell} ${variant.language} window recovery sends nothing and offers explicit actions at ${variant.width}px`, { tag }, async ({ page }, testInfo) => {
    const requests: string[] = [];
    await prepare(page, () => endpointRoute(page, 'https://127.0.0.1:5999', (request) => { requests.push(request.user); return 'Not sent.'; }, [{ id: 'test-model', context_length: 100 }]));
    await createNamed(page, 'Window Book');
    await waitForSaved(page);
    await openAgent(page, variant.shell);
    const settings = await openSettingsFrom(page, variant.shell, variant.language, 'providers');
    await settings.locator('[data-profile="Fake endpoint"]').getByRole('button', { name: words.edit, exact: true }).click();
    await settings.getByRole('form', { name: words.editProvider }).getByRole('button', { name: words.saveChanges, exact: true }).click();
    await expect(settings.locator('[data-profile="Fake endpoint"]')).toHaveAttribute('data-state', 'verified');
    await settings.getByRole('button', { name: words.close, exact: true }).click();
    const panel = page.getByTestId('agent-panel');
    if (variant.shell === 'modern') await page.getByTestId('modern-ask').click();
    const manuscript = await projectTrace(page);
    await panel.getByRole('combobox', { name: /^(Intent|Absicht)$/ }).fill('Tell me about the lighthouse.');
    await panel.getByRole('button', { name: words.send, exact: true }).click();
    const recovery = panel.locator('.askback');
    await expect(recovery).toContainText(words.noRequest);
    await expect(recovery).toContainText('100');
    await expect(recovery.getByRole('button', { name: words.compactChat, exact: true })).toBeDisabled();
    expect(requests).toEqual([]);
    expect(await projectTrace(page)).toEqual(manuscript);
    await page.setViewportSize({ width: variant.width, height: variant.height });
    await recovery.scrollIntoViewIfNeeded();
    expect(await recovery.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await page.screenshot({ animations: 'disabled', path: testInfo.outputPath(`memory-${variant.shell}-${variant.language}-window.png`) });
    await recovery.getByRole('button', { name: words.providerSettings, exact: true }).click();
    await expect(settings.locator('[data-section="providers"]')).toHaveAttribute('aria-current', 'page');
    await settings.getByRole('button', { name: words.close, exact: true }).click();
    await expect(panel).toBeVisible();
    await recovery.getByRole('button', { name: words.startNewSession, exact: true }).click();
    await expect(panel.locator('.agent-turn')).toHaveCount(0);
    expect(requests).toEqual([]);
    expect(await projectTrace(page)).toEqual(manuscript);
  });

  const prepareMemorySession = async (page: Page) => {
    const requests: string[] = [];
    await prepare(page, () => fakeEndpoint(page, memoryModel(requests)));
    await createNamed(page, 'Memory Book');
    await waitForSaved(page);
    await openAgent(page, variant.shell);
    const panel = page.getByTestId('agent-panel');
    for (const intent of ['Keep the storm.', 'Use the lighthouse.', 'Who knows about the letter?']) await sendAndSettle(panel, intent, words.send);
    const memory = panel.getByTestId('agent-memory');
    return { requests, panel, memory };
  };

  test(`${variant.shell} ${variant.language} compaction summary editing and validation at ${variant.width}px`, { tag }, async ({ page }, testInfo) => {
    const { requests, panel, memory } = await prepareMemorySession(page);
    await memory.locator('[data-slot="collapsible-trigger"]').click();
    const roles = memory.getByRole('radiogroup', { name: words.role, exact: true });
    await expect(roles.getByRole('radio')).toHaveCount(3);
    const chat = roles.getByRole('radio', { name: 'Chat', exact: true });
    await expect(chat).toBeChecked();
    await chat.press('ArrowRight');
    await expect(roles.getByRole('radio').nth(1)).toBeChecked();
    await roles.getByRole('radio').nth(1).press('ArrowLeft');
    await expect(chat).toBeChecked();
    expect(await chat.evaluate((element) => getComputedStyle(element).backgroundColor)).not.toBe(await roles.getByRole('radio').nth(1).evaluate((element) => getComputedStyle(element).backgroundColor));
    await memory.getByLabel(words.focus).fill('Keep the lighthouse decision.');
    const manuscript = await projectTrace(page);
    await memory.getByRole('button', { name: words.compact, exact: true }).click();
    await expect(memory.locator('.agent-memory-text')).toContainText('Keep the storm.');
    await expect(memory.locator('.agent-memory-text > strong')).toHaveText([...words.headings]);
    await expect(panel).toHaveAttribute('data-state', 'idle');
    expect(requests.at(-1)).toContain('Keep the lighthouse decision.');
    expect(await projectTrace(page)).toEqual(manuscript);
    await page.setViewportSize({ width: variant.width, height: variant.height });
    await memory.locator('[data-slot="collapsible-trigger"]').scrollIntoViewIfNeeded();
    // The narrow layout's drawer is the shared tree's rail, in the page but hidden until its chunk is in (#698), so its being there
    // says nothing; the scrim is that chunk's own, and is in the page once the narrow layout has rendered.
    if (variant.shell === 'modern' && variant.width < 960) await expect(page.getByTestId('modern-narrow-scrim')).toHaveCount(1);
    await expect(page.locator('.status-line[data-panel-state="loading"]')).toHaveCount(0);
    await page.screenshot({ animations: 'disabled', path: testInfo.outputPath(`memory-${variant.shell}-${variant.language}-summary.png`) });
    const editSummary = memory.getByRole('button', { name: words.editSummary, exact: true });
    await editSummary.click();
    const editor = memory.getByLabel(words.summary, { exact: true });
    await expect(editor).toBeFocused();
    expect(await editor.inputValue()).toContain("## Writer's standing requests\nKeep the storm.");
    await editor.fill('x'.repeat(2401));
    const save = memory.getByRole('button', { name: words.saveSummary, exact: true });
    await expect(save).toBeDisabled();
    await save.evaluate((element) => element.scrollIntoView({ block: 'center', inline: 'nearest' }));
    await expect(save).toBeInViewport({ ratio: 1 });
    await page.screenshot({ animations: 'disabled', path: testInfo.outputPath(`memory-${variant.shell}-${variant.language}-limit.png`) });
    await editor.fill('The writer chose the harbour instead.');
    const beforeEdit = requests.length;
    await save.click();
    await expect(memory.locator('.agent-memory-text')).toHaveText('The writer chose the harbour instead.');
    await expect(editSummary).toBeFocused();
    await editSummary.click();
    await memory.getByRole('button', { name: words.cancel, exact: true }).click();
    await expect(editSummary).toBeFocused();
    expect(requests).toHaveLength(beforeEdit);
    expect(await memory.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  });

  test(`${variant.shell} ${variant.language} edited compaction summary survives reload, activity and New session at ${variant.width}px`, { tag }, async ({ page }, testInfo) => {
    const { panel, memory } = await prepareMemorySession(page);
    await memory.locator('[data-slot="collapsible-trigger"]').click();
    await memory.getByLabel(words.focus).fill('Keep the lighthouse decision.');
    await memory.getByRole('button', { name: words.compact, exact: true }).click();
    await expect(memory.locator('.agent-memory-text')).toContainText('Keep the storm.');
    await expect(panel).toHaveAttribute('data-state', 'idle');
    await page.setViewportSize({ width: variant.width, height: variant.height });
    await memory.getByRole('button', { name: words.editSummary, exact: true }).click();
    await memory.getByLabel(words.summary, { exact: true }).fill('The writer chose the harbour instead.');
    await memory.getByRole('button', { name: words.saveSummary, exact: true }).click();
    await expect(memory.locator('.agent-memory-text')).toHaveText('The writer chose the harbour instead.');
    await page.reload();
    await page.getByRole('listitem').filter({ hasText: 'Memory Book' }).getByRole('button', { name: words.open, exact: true }).click();
    if (variant.shell === 'modern') {
      await page.getByTestId('modern-ask').click();
      await expect(panel).toBeVisible();
      await expect(panel.getByTestId('agent-sessions')).toHaveAttribute('data-state', 'ready');
    } else await openAgent(page, variant.shell);
    await memory.locator('[data-slot="collapsible-trigger"]').click();
    await expect(memory.locator('.agent-memory-text')).toHaveText('The writer chose the harbour instead.');
    await expect(memory).toContainText(words.editedByYou);
    const activity = panel.locator('.agent-report').getByTestId('compaction-activity');
    await panel.locator('.agent-report').getByRole('button', { name: words.compaction, exact: true }).click();
    await expect(activity).toHaveAttribute('data-status', 'replied');
    await expect(activity).toContainText('test-model');
    await expect(activity).toContainText('Fake endpoint');
    await activity.scrollIntoViewIfNeeded();
    await page.screenshot({ animations: 'disabled', path: testInfo.outputPath(`memory-${variant.shell}-${variant.language}-activity.png`) });
    await memory.locator('[data-slot="collapsible-trigger"]').click();
    await panel.getByTestId('agent-sessions').locator('.agent-session-trigger').click();
    await panel.getByRole('button', { name: words.newSession, exact: true }).click();
    await expect(memory).toHaveCount(0);
  });

  const prepareThreeSessions = async (page: Page): Promise<void> => {
    await prepare(page, () => fakeEndpoint(page, () => 'The ferryman knows about the letter.'));
    await createNamed(page, 'Session Book');
    await expect(page.getByRole('tree', { name: 'Binder' }).or(page.getByTestId('modern-binder-bar')).first()).toBeVisible();
    await waitForSaved(page);
    await openAgent(page, variant.shell);
    const panel = page.getByTestId('agent-panel');
    await sendAndSettle(panel, 'Keep the lighthouse and the storm in mind.', words.send);
    await expect(panel.locator('.agent-turn')).toHaveCount(1);
    if (variant.language === 'de') await expect(page.locator('html')).toHaveAttribute('lang', 'de');
    await panel.getByTestId('turn-menu').getByRole('button').click();
    await panel.getByRole('button', { name: words.fork }).click();
    await expect(panel.getByTestId('agent-sessions')).toHaveAttribute('data-state', 'ready');
    const picker = panel.getByTestId('agent-sessions');
    await picker.locator('.agent-session-trigger').click();
    await picker.getByRole('button', { name: words.newSession, exact: true }).click();
    await expect(picker).toHaveAttribute('data-state', 'ready');
    await expect(panel.locator('.agent-turn')).toHaveCount(0);
    await sendAndSettle(panel, 'Remember the ferryman’s route.', words.send);
    await picker.locator('.agent-session-trigger').click();
    await picker.locator('li').filter({ hasText: words.fork1 }).getByRole('button', { name: words.openSession }).click();
  };

  test(`${variant.shell} ${variant.language} sessions stay bounded and return focus at ${variant.width}px`, { tag }, async ({ page }, testInfo) => {
    await prepareThreeSessions(page);
    const panel = page.getByTestId('agent-panel');
    await page.setViewportSize({ width: variant.width, height: variant.height });
    const sessions = panel.getByTestId('agent-sessions');
    await expect(sessions).toHaveAttribute('data-open', 'false');
    await page.screenshot({ animations: 'disabled', path: testInfo.outputPath(`sessions-${variant.shell}-${variant.language}-${variant.width}-default.png`) });
    const toggle = sessions.locator('.agent-session-trigger');
    await toggle.click();
    await expect(sessions).toHaveAttribute('data-open', 'true');
    await expect(sessions.locator('.agent-session-list > li')).toHaveCount(3);
    const content = sessions.locator('.agent-sessions-content');
    await expect(content).toBeVisible();
    expect(await content.evaluate((element) => element.clientHeight)).toBeLessThanOrEqual(variant.height * 0.3);
    expect(await content.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const panel = element.closest('.agent')!.getBoundingClientRect();
      const inPanel = document.documentElement.dataset['shell'] !== 'modern' ||
        (box.top >= panel.top && box.bottom <= panel.bottom && box.left >= panel.left && box.right <= panel.right);
      return box.top >= 0 && box.bottom <= innerHeight && inPanel;
    })).toBe(true);
    if (variant.language === 'de') await expect(sessions.locator('.agent-session-actions > button').filter({ hasText: /^Öffnen$/ })).toHaveCount(3);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await expect(panel.getByRole('combobox', { name: /^(Intent|Absicht)$/ })).toBeInViewport();
    await page.screenshot({ animations: 'disabled', path: testInfo.outputPath(`sessions-${variant.shell}-${variant.language}-${variant.width}-opened.png`) });
    const list = sessions.locator('.agent-session-list');
    const fork = list.locator('li[aria-current="true"]');
    await fork.locator('strong').scrollIntoViewIfNeeded();
    await expect(fork.locator('strong')).toBeInViewport({ ratio: 1 });
    await page.screenshot({ animations: 'disabled', path: testInfo.outputPath(`sessions-${variant.shell}-${variant.language}-${variant.width}-opened-fork.png`) });
    await list.hover();
    const beforeWheel = await list.evaluate((element) => element.scrollTop);
    await page.mouse.wheel(0, 1000);
    await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeGreaterThan(beforeWheel);
    await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    let remaining = await list.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop);
    for (let wheel = 1; remaining > 1 && wheel < 5; wheel++) {
      const { top, distance } = await list.evaluate((element) => ({
        top: element.scrollTop,
        distance: element.scrollHeight - element.clientHeight - element.scrollTop,
      }));
      remaining = distance;
      if (remaining <= 1) break;
      await page.mouse.wheel(0, 1000);
      await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeGreaterThan(top);
      remaining = await list.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop);
    }
    if (remaining > 1) throw new Error('the saved-session list did not reach its measured bottom within five native wheels');
    const last = list.locator('li').last();
    const lastOpen = last.locator('.agent-session-actions > button').first();
    await expect(lastOpen).toBeInViewport({ ratio: 1 });
    await content.getByRole('button', { name: words.newSession, exact: true }).focus();
    for (let index = 0; index < 12 && !(await lastOpen.evaluate((element) => element === document.activeElement)); index++) await page.keyboard.press('Tab');
    await expect(lastOpen).toBeFocused();
    // A keyboard-focused row action is scrolled in with the list's scroll margin, not flush against its edge: a flush
    // alignment is a whole-pixel snap of a fractional offset, so the control can hang a fraction outside the visible
    // list (#1199). The margin is --space-2, and the snap costs up to half a pixel.
    expect(await lastOpen.evaluate((element) => element.closest('.agent-session-list')!.getBoundingClientRect().bottom - element.getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(2);
    await expect(lastOpen).toBeInViewport({ ratio: 1 });
    await page.screenshot({ animations: 'disabled', path: testInfo.outputPath(`sessions-${variant.shell}-${variant.language}-${variant.width}-opened-last.png`) });
    await toggle.press('Escape');
    await expect(sessions).toHaveAttribute('data-open', 'false');
    await expect(toggle).toBeFocused();
  });

  test(`${variant.shell} ${variant.language} session Data fits at ${variant.width}px`, { tag }, async ({ page }, testInfo) => {
    await prepareThreeSessions(page);
    const settings = await openSettingsFrom(page, variant.shell, variant.language, 'data');
    await expect(settings.getByTestId('agent-session-storage')).toBeVisible();
    await page.setViewportSize({ width: variant.width, height: variant.height });
    await settings.locator('#settings-agent-sessions').evaluate((element) => element.scrollIntoView({ block: 'start' }));
    await page.screenshot({ animations: 'disabled', path: testInfo.outputPath(`sessions-${variant.shell}-${variant.language}-${variant.width}-data.png`) });
  });

  test(`${variant.shell} ${variant.language} session turn actions and deletion fit at ${variant.width}px`, { tag }, async ({ page }, testInfo) => {
    await prepareThreeSessions(page);
    const panel = page.getByTestId('agent-panel');
    await page.setViewportSize({ width: variant.width, height: variant.height });
    const sessions = panel.getByTestId('agent-sessions');
    const toggle = sessions.locator('.agent-session-trigger');
    const menu = panel.getByTestId('turn-menu');
    await menu.getByRole('button').click();
    const actions = menu.getByRole('group');
    await actions.scrollIntoViewIfNeeded();
    expect(await actions.evaluate((element) => Array.from(element.querySelectorAll('button')).every((button) => {
      const [label, hint] = button.children;
      return label !== undefined && hint !== undefined && hint.getBoundingClientRect().top >= label.getBoundingClientRect().bottom;
    }))).toBe(true);
    await page.screenshot({ animations: 'disabled', path: testInfo.outputPath(`sessions-${variant.shell}-${variant.language}-${variant.width}-turn-actions.png`) });
    await menu.locator('.turn-menu-toggle').press('Escape');
    await toggle.click();
    const current = sessions.locator('li[aria-current="true"]');
    await current.locator('.agent-session-actions > details > summary').click();
    await current.getByRole('button', { name: words.deleteSession }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.screenshot({ animations: 'disabled', path: testInfo.outputPath(`sessions-${variant.shell}-${variant.language}-${variant.width}-delete.png`) });
  });
}
