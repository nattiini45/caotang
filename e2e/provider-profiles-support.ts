import { expect, type Locator, type Page, type Request } from '@playwright/test';

import { sumUsage, type DayUsageRow } from '../packages/gateway/src/index.js';

import { FAKE_ENDPOINT } from './endpoint.js';
import { chooseInterfaceLanguage, idbGet, idbPut } from './support.js';

/**
 * The provider records the settings specs seed and read back: profiles and usage in the app's IndexedDB, sealed keys in the key
 * vault, and a stubbed api.openai.com. Each is written exactly as the app's own restore reads it.
 */

export type Profile = Record<string, unknown>;

/** The headers a stubbed provider answers with, so a page on another origin may read it. */
export const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
};

/** The profile records as the app's IndexedDB persists them (the `kv` store's 'profiles' value). */
export async function storedProfiles(page: Page): Promise<Profile[]> {
  return (await idbGet<{ value?: Profile[] }>(page, 'caotang-app', 'kv', 'profiles'))?.value ?? [];
}

export async function storedProfile(page: Page, name: string): Promise<Profile | undefined> {
  return (await storedProfiles(page)).find((profile) => profile['name'] === name);
}

/** A generic endpoint profile record as a restore reads it back; `fields` adds or overrides columns. */
export function endpointProfile(id: string, name: string, fields: Profile = {}): Profile {
  return { id, name, kind: 'endpoint', preset: 'generic', baseUrl: FAKE_ENDPOINT, defaultModel: 'test-model', hasKey: false, isActive: true, ...fields };
}

/**
 * Loads the app and returns its profiles once the first-run demo profile is stored. The app writes that profile after the page
 * loads, so a seed written before it lands would be overwritten by the app's own persist.
 */
async function demoProfiles(page: Page): Promise<Profile[]> {
  await page.goto('/');
  await expect(page.getByTestId('open-settings')).toBeAttached();
  await expect.poll(async () => (await storedProfiles(page)).some((profile) => profile['kind'] === 'mock')).toBe(true);
  return storedProfiles(page);
}

/**
 * Writes extra profile records (and a sealed key per profile id in `keys`) beside the demo profile, and reloads, so the app's own
 * restore path reads them. A profile saved before request parameters (or written by the SDK) holds the temperature column and no
 * params flag.
 */
export async function seedProfiles(page: Page, records: readonly Profile[], keys: Readonly<Record<string, string>> = {}): Promise<void> {
  const profiles = await demoProfiles(page);
  await idbPut(page, 'caotang-app', 'kv', { key: 'profiles', value: [...profiles, ...records] });
  for (const [profileId, apiKey] of Object.entries(keys)) await seedKey(page, profileId, apiKey);
  await page.reload();
}

/** Writes usage `rows` on the demo profile (and a price on that profile, when given), and reloads. */
export async function seedUsage(page: Page, rows: readonly DayUsageRow[], price?: { prompt: number; completion: number }): Promise<void> {
  const profiles = await demoProfiles(page);
  const profileId = profiles.find((profile) => profile['kind'] === 'mock')?.['id'];
  if (typeof profileId !== 'string') throw new Error('The demo fixture has no profile.');
  await idbPut(page, 'caotang-app', 'kv', { key: 'usage', value: { version: 1, days: rows.map((row) => ({ ...row, profileId })), turns: [] } });
  if (price !== undefined) {
    await idbPut(page, 'caotang-app', 'kv', { key: 'profiles', value: profiles.map((profile) => profile['id'] === profileId ? { ...profile, pricePer1k: price } : profile) });
  }
  await page.reload();
}

export function usageDay(overrides: Partial<DayUsageRow> = {}): DayUsageRow {
  return { ...sumUsage([]), version: 1, date: '2026-11-10', profileId: 'fixture', model: '@SUM(A1)', role: 'chat', requests: 1, promptTokens: 1000, completionTokens: 200, cachedPromptTokens: 400, reasoningTokens: 50, costUsd: 0.042, ...overrides };
}

/**
 * Seals a key into the app's own key-vault database, the way provider-gateway §7 stores one: AES-GCM under the wrapping key in
 * 'wrap', the v2 envelope in 'entries' with the profile id bound as additional data. A profile seeded with `hasKey` on a preset that
 * requires one restores only when this entry exists, never from a plaintext key.
 */
async function seedKey(page: Page, profileId: string, apiKey: string): Promise<void> {
  await page.evaluate(async ({ profileId, apiKey }) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('caotang-provider-keys', 1);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains('wrap')) d.createObjectStore('wrap', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('entries')) d.createObjectStore('entries', { keyPath: 'profileId' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const fresh = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    const wrap = await new Promise<CryptoKey>((resolve, reject) => {
      const tx = db.transaction('wrap', 'readwrite');
      const store = tx.objectStore('wrap');
      const get = store.get('wrapping-key');
      let stored = fresh;
      get.onsuccess = () => {
        const existing = (get.result as { key?: CryptoKey } | undefined)?.key;
        if (existing !== undefined) stored = existing;
        else store.put({ id: 'wrapping-key', key: fresh });
      };
      tx.oncomplete = () => resolve(stored);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const sealed = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(`caotang:provider-key:${profileId}`) },
      wrap,
      new TextEncoder().encode(JSON.stringify({ v: 2, apiKey })),
    );
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('entries', 'readwrite');
      tx.objectStore('entries').put({ profileId, iv, ciphertext: new Uint8Array(sealed) });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, { profileId, apiKey });
}

/** Switches the interface language from Settings' Appearance section, and comes back to Providers. */
export async function switchLanguage(page: Page, settings: Locator, locale: string): Promise<void> {
  await settings.locator('[data-section="appearance"]').click();
  await chooseInterfaceLanguage(page, settings, locale);
  await expect(page.locator('html')).toHaveAttribute('lang', locale);
  await settings.locator('[data-section="providers"]').click();
}

/** Hands each request to `url` to `take`, then lets the routes beneath answer it: a capture on top of a fake, asserted AND answered. */
export async function captureRequests(page: Page, url: string, take: (request: Request) => void): Promise<void> {
  await page.route(url, async (route) => {
    take(route.request());
    await route.fallback();
  });
}

/**
 * Stubs every api.openai.com call: the model list answers gpt-6.1-sol, a Responses call goes to `responses` (and is answered with a
 * streamed "Done.") when one is given, and anything else is a 404.
 */
export async function openaiRoute(page: Page, responses?: (body: Record<string, unknown>) => void): Promise<void> {
  await page.route('https://api.openai.com/**', async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: CORS });
      return;
    }
    const url = new URL(request.url());
    if (request.method() === 'GET' && url.pathname.endsWith('/models')) {
      await route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'application/json' }, body: JSON.stringify({ data: [{ id: 'gpt-6.1-sol' }] }) });
      return;
    }
    if (responses !== undefined && request.method() === 'POST' && url.pathname.endsWith('/responses')) {
      responses(JSON.parse(request.postData() ?? '{}') as Record<string, unknown>);
      const answer = [
        'data: {"type":"response.output_text.delta","delta":"Done."}\n\n',
        'data: {"type":"response.completed","response":{"usage":{"input_tokens":40,"output_tokens":4}}}\n\n',
        'data: [DONE]\n\n',
      ].join('');
      await route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'text/event-stream' }, body: answer });
      return;
    }
    await route.fulfill({ status: 404, headers: CORS, body: 'not found' });
  });
}
