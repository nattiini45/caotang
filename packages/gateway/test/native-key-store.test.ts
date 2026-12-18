/**
 * The key store of a host that keeps the keys itself — desktop.md §The keychain. What is asserted here is the whole promise:
 * the page can store, replace, check and remove a key, and what it gets back when it asks for one is a handle, never the key.
 */

import { describe, expect, it } from 'vitest';
import { keyHandle, nativeKeyStore, type NativeKeyVault } from '../src/index.js';
import type { KeyPayload } from '../src/keys/key-store.js';

const ORIGIN = 'https://api.example.com';

/** A vault that behaves like the main process's: it holds payloads, and answers revisions the way a sealed record does. */
function vault(): NativeKeyVault & { readonly held: Map<string, KeyPayload>; readonly undos: string[]; readonly pairings: Map<string, string> } {
  const held = new Map<string, KeyPayload>();
  const pairings = new Map<string, string>();
  const undos: string[] = [];
  let saved: Map<string, KeyPayload> = new Map();
  const replace: NativeKeyVault['putReplacement'] = async (id, payload, origin) => {
    saved = new Map(held);
    pairings.set(id, origin);
    held.set(id, payload);
  };
  return {
    held,
    undos,
    pairings,
    available: async () => true,
    async put(id, payload, origin) {
      const bound = pairings.get(id);
      if (bound !== undefined && bound !== origin) throw new Error(`The key ${id} belongs to ${bound}.`);
      await replace(id, payload, origin);
    },
    putReplacement: replace,
    async putHeaders(id, headers) {
      const payload = held.get(id);
      if (payload === undefined) return;
      held.set(id, { apiKey: payload.apiKey, ...(Object.keys(headers).length === 0 ? {} : { customHeaders: { ...headers } }) });
    },
    async headers(id) {
      const payload = held.get(id);
      return payload === undefined ? undefined : { ...(payload.customHeaders ?? {}) };
    },
    async keyState(id) {
      const payload = held.get(id);
      return payload === undefined ? 'none' : payload.apiKey === '' ? 'empty' : 'key';
    },
    async revision(id) {
      const payload = held.get(id);
      return payload === undefined ? 'empty' : `rev-${payload.apiKey}`;
    },
    has: async (id) => held.has(id),
    async remove(id) {
      held.delete(id);
    },
    async restore(id) {
      undos.push(id);
      held.clear();
      for (const [key, payload] of saved) held.set(key, payload);
    },
  };
}

/** A native key store over a fresh vault, and the vault itself. */
const hosted = () => {
  const held = vault();
  return { held, store: nativeKeyStore(held) };
};

const ID = 'prv_ABCDEFGHJK';
const TOKEN = 'mcp:one-token';
const KEY = 'sk-live-0123456789abcdef';

describe('a key the host holds', () => {
  it('answers a stored key with a handle, never with the key', async () => {
    const store = nativeKeyStore(vault());
    await store.put(ID, KEY, ORIGIN);
    expect(await store.has(ID)).toBe(true);
    expect(await store.reveal(ID)).toBe(keyHandle(ID));
    expect(JSON.stringify(await store.revealPayload(ID))).not.toContain(KEY);
  });

  it('answers an unknown key with nothing, so a profile without one is named instead of tried', async () => {
    const store = nativeKeyStore(vault());
    expect(await store.reveal(ID)).toBeUndefined();
    expect(await store.revealPayload(ID)).toBeUndefined();
    expect(await store.has(ID)).toBe(false);
    expect(await store.credentialRevision(ID)).toBe('empty');
  });

  it('gives the page the extra header values it typed, and still not the key', async () => {
    const store = nativeKeyStore(vault());
    await store.putPayload(ID, { apiKey: KEY, customHeaders: { 'x-workspace': 'w1' } }, ORIGIN);
    const payload = await store.revealPayload(ID);
    expect(payload).toEqual({ apiKey: keyHandle(ID), customHeaders: { 'x-workspace': 'w1' } });
  });

  it('keeps the stored key when the payload it was given comes back with the handle in it (#863)', async () => {
    const { held, store } = hosted();
    await store.putPayload(ID, { apiKey: KEY, customHeaders: { 'x-team': 'one' } }, ORIGIN);
    // Reading a key and writing it back is how an edit that changes only the headers arrives: the key it saw is the handle.
    const read = await store.revealPayload(ID);
    expect(read?.apiKey).toBe(keyHandle(ID));
    await store.putPayload(ID, { ...read!, customHeaders: { 'x-team': 'two' } }, ORIGIN);
    // The stored secret is untouched, and the headers are the ones the edit wrote.
    expect(held.held.get(ID)?.apiKey).toBe(KEY);
    expect(held.held.get(ID)?.customHeaders).toEqual({ 'x-team': 'two' });
    expect(JSON.stringify(await store.revealPayload(ID))).not.toContain(KEY);
  });

  it('answers a headers-only entry with its empty key, and keeps it when the payload comes back (#868)', async () => {
    const { held, store } = hosted();
    await store.putPayload(ID, { apiKey: '', customHeaders: { 'x-workspace': 'w1' } }, ORIGIN);
    // The page stored an empty key, so the empty key is what it reads back: a handle would name a secret there is none of.
    const read = await store.revealPayload(ID);
    expect(read).toEqual({ apiKey: '', customHeaders: { 'x-workspace': 'w1' } });
    expect(await store.reveal(ID)).toBe('');
    // Writing the payload back with new headers keeps the entry and its empty key.
    await store.putPayload(ID, { ...read!, customHeaders: { 'x-workspace': 'w2' } }, ORIGIN);
    expect(held.held.get(ID)).toEqual({ apiKey: '', customHeaders: { 'x-workspace': 'w2' } });
    // A handle is still not a secret, whatever else the entry holds.
    await expect(store.put(ID, keyHandle(ID), ORIGIN)).rejects.toThrow(/handle is not a secret/u);
    expect(held.held.get(ID)).toEqual({ apiKey: '', customHeaders: { 'x-workspace': 'w2' } });
  });

  it('refuses a handle where a key belongs, because a handle names a secret rather than being one', async () => {
    const { held, store } = hosted();
    await expect(store.put(ID, keyHandle(ID), ORIGIN)).rejects.toThrow(/handle is not a secret/u);
    expect(held.held.has(ID)).toBe(false);
  });

  it('remaps a handle at a new id, because the handle is the id and not the key', async () => {
    const store = nativeKeyStore(vault());
    await store.put(ID, KEY, ORIGIN);
    const handle = await store.reveal(ID);
    if (handle === undefined) throw new Error('the store revealed no handle for a key it holds');
    await store.put('prv_ZZZZZZZZZZ', handle, ORIGIN);
    expect(await store.reveal('prv_ZZZZZZZZZZ')).toBe(keyHandle('prv_ZZZZZZZZZZ'));
  });

  it('revises when the key changes, and refuses an approval that names the old one', async () => {
    const { store } = hosted();
    await store.put(ID, KEY, ORIGIN);
    const revision = await store.credentialRevision(ID);
    await store.put(ID, 'sk-live-second', ORIGIN);
    expect(await store.credentialRevision(ID)).not.toBe(revision);
    await expect(store.revealPayload(ID, revision)).rejects.toThrow(/approved provider credentials changed/);
    expect(await store.revealPayload(ID, await store.credentialRevision(ID))).toBeDefined();
  });

  it('can put back what a failed replace overwrote, without ever reading the key', async () => {
    const { held, store } = hosted();
    await store.put(TOKEN, 'old-token', ORIGIN);
    await store.put(TOKEN, 'new-token', ORIGIN);
    expect(held.held.get(TOKEN)?.apiKey).toBe('new-token');
    await store.restore!(TOKEN);
    expect(held.undos).toEqual([TOKEN]);
    expect(held.held.get(TOKEN)?.apiKey).toBe('old-token');
  });

  it('removes a key, and then answers nothing for it', async () => {
    const { held, store } = hosted();
    await store.put(ID, KEY, ORIGIN);
    await store.remove(ID);
    expect(held.held.has(ID)).toBe(false);
    expect(await store.reveal(ID)).toBeUndefined();
  });

  it('cannot list its ids: the host owns the keychain, and a page that could list them learns only names', async () => {
    const store = nativeKeyStore(vault());
    expect(store.entryIds).toBeUndefined();
  });
});
