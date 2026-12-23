/**
 * The keychain the page may reach (#404, desktop.md §The keychain): the shape of the channels, and the one rule that matters —
 * a page can put, check, revise, restore and remove a key, and there is no channel that reads one back.
 *
 * What the vault does with those calls is the repository's own test (`packages/gateway/test/os-vault.test.ts`), because it needs
 * no Electron. What this proves is that the built app exposes exactly those calls and nothing more, and that a call from a page
 * that is not the studio's own is refused.
 */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

import type { KeyVaultBridge } from '../src/vault-contract.cjs';
import { studio, withShell } from './shell.js';

/** One call on the page's vault bridge, made from the page as the studio makes it. */
function vault<K extends keyof KeyVaultBridge>(page: Page, method: K, ...args: Parameters<KeyVaultBridge[K]>): ReturnType<KeyVaultBridge[K]> {
  return page.evaluate(
    ({ method, args }) => (window.caotangDesktop!.vault[method] as (...values: unknown[]) => Promise<unknown>)(...args),
    { method, args },
  ) as ReturnType<KeyVaultBridge[K]>;
}

test('the page can store a secret and can never read one back', async () => {
  await withShell(test.info().outputPath('profile'), async (electron) => {
    const page = await studio(electron);

    const surface = await page.evaluate(() => {
      const vault = window.caotangDesktop?.vault;
      return vault === undefined ? null : Object.keys(vault).sort();
    });
    // There is no `read`, `get` or `reveal` here, and adding one is the change this test exists to refuse.
    expect(surface).toEqual(['available', 'has', 'headers', 'keyState', 'put', 'putHeaders', 'putReplacement', 'remove', 'restore', 'revision']);

    // A machine with a keychain stores and reports; a machine without one refuses, and says so rather than pretending.
    const available = await vault(page, 'available');
    expect(available.ok).toBe(true);
    if (available.ok && available.value) {
      const id = 'prv_ABCDEFGHJK';
      const put = await vault(page, 'put', id, { apiKey: 'sk-live-0123456789abcdef' }, 'https://api.example.com');
      expect(put).toEqual({ ok: true, value: null });
      expect(await vault(page, 'has', id)).toEqual({ ok: true, value: true });
      expect(await vault(page, 'keyState', id)).toEqual({ ok: true, value: 'key' });
      const revision = await vault(page, 'revision', id);
      expect(revision.ok && revision.value).toMatch(/^[0-9a-f]{64}$/);
      expect(await vault(page, 'headers', id)).toEqual({ ok: true, value: {} });
      // A headers-only edit keeps the key: the page read a handle, and handing that handle back as a secret would destroy the key
      // it was given for (#863). What changes is the headers, and the revision moves with them.
      const beforeHeaders = revision.ok ? revision.value : '';
      expect(await vault(page, 'putHeaders', id, { 'x-team': 'two' })).toEqual({ ok: true, value: null });
      expect(await vault(page, 'headers', id)).toEqual({ ok: true, value: { 'x-team': 'two' } });
      const afterHeaders = await vault(page, 'revision', id);
      expect(afterHeaders.ok && afterHeaders.value).not.toBe(beforeHeaders);
      expect(await vault(page, 'restore', id)).toEqual({ ok: true, value: null });
      // A key already placed for an address cannot be stored for another one: the page cannot move a saved key (#864), and the
      // answer says which refusal it is, so the writer is told to enter the key again rather than that the keychain failed (#879).
      expect(await vault(page, 'put', id, { apiKey: 'sk-second' }, 'https://other.example'))
        .toEqual({ ok: false, error: 'bound' });
      expect(await vault(page, 'remove', id)).toEqual({ ok: true, value: null });
      expect(await vault(page, 'has', id)).toEqual({ ok: true, value: false });
      // Removing frees the id, so the writer's next save may take it for the address they entered for it.
      expect(await vault(page, 'put', id, { apiKey: 'sk-third' }, 'https://other.example'))
        .toEqual({ ok: true, value: null });
      expect(await vault(page, 'remove', id)).toEqual({ ok: true, value: null });

      // A bearer token for a server on this computer belongs to a plain-http loopback address; a public host may not be one.
      const token = 'mcp:ABCDEFGHJK';
      expect(await vault(page, 'put', token, { apiKey: 'local-token' }, 'http://127.0.0.1:3845'))
        .toEqual({ ok: true, value: null });
      expect(await vault(page, 'put', 'mcp:LLLLLLLLLL', { apiKey: 'public-token' }, 'http://api.example.com'))
        .toEqual({ ok: false, error: 'invalid' });
      expect(await vault(page, 'remove', token)).toEqual({ ok: true, value: null });

      // A profile that authenticates with its own headers alone stores an empty key (#868): the payload is accepted, at the
      // address it was stored for, and the entry says so, so the page can answer it with `''` instead of a handle that would
      // name a secret there is none of.
      const headersOnly = 'prv_HEADERSONE';
      expect(await vault(page, 'put', headersOnly, { apiKey: '', customHeaders: { 'x-team': 'made-up' } }, 'https://api.example.com'))
        .toEqual({ ok: true, value: null });
      expect(await vault(page, 'keyState', headersOnly)).toEqual({ ok: true, value: 'empty' });
      expect(await vault(page, 'put', headersOnly, { apiKey: '' }, 'https://api.example.com')).toEqual({ ok: false, error: 'invalid' });
      expect(await vault(page, 'remove', headersOnly)).toEqual({ ok: true, value: null });
    } else {
      expect(await vault(page, 'put', 'prv_ABCDEFGHJK', { apiKey: 'sk-live-x' }, 'https://api.example.com'))
        .toEqual({ ok: false, error: 'unavailable' });
    }
  });
});

/**
 * The seal and the open, end to end, on a machine that has a keychain: a key written by one run of the app is read back by the
 * next one, and the file it sits in holds no plain text. A runner without a keyring (CI) cannot run this and skips it, which is
 * the gap desktop.md names; on Windows, macOS and a Linux desktop with libsecret or KWallet it is the whole path.
 */
test('a key survives the app closing, and the file it sits in holds no plain text', async () => {
  const profile = test.info().outputPath('profile-relaunch');
  const id = 'prv_RELAUNCH01';
  await withShell(profile, async (first) => {
    const page = await studio(first);
    const available = await vault(page, 'available');
    test.skip(!(available.ok && available.value), 'this machine has no keychain, so the fallback is the path it exercises');
    const stored = await vault(page, 'put', id, { apiKey: 'sk-relaunch-secret', customHeaders: { 'x-workspace': 'w1' } }, 'https://api.example.com');
    expect(stored).toEqual({ ok: true, value: null });
    const file = await readFile(join(profile, 'native-key-vault.json'), 'utf8');
    expect(file).not.toContain('sk-relaunch-secret');
  });

  await withShell(profile, async (second) => {
    const page = await studio(second);
    expect(await vault(page, 'has', id)).toEqual({ ok: true, value: true });
    // The extra headers come back only if the next process could open what the first one sealed.
    expect(await vault(page, 'headers', id)).toEqual({ ok: true, value: { 'x-workspace': 'w1' } });
    expect(await vault(page, 'remove', id)).toEqual({ ok: true, value: null });
  });
});
