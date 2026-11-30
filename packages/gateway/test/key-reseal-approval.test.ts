/**
 * A chapter approval binds the opaque revision of a sealed credential entry (provider-gateway §7). Opening a v1 entry rewrites it
 * as v2 under a fresh IV; that migration-only rewrite keeps an approval valid, and any real change still refuses it.
 */

import { describe, expect, it } from 'vitest';
import { MemoryIndexedDb } from '@caotang/store';
import { createGateway, createIndexedDbVaultPort, createKeyStore, createManualClock, createMemoryVaultPort, createProfileStore, type KeyVaultPort } from '../src/index.js';
import { collect, delta, finish, ScriptedFetch, sseResponse, userMessage } from './helpers.js';

const ID = 'prv_R111111111';
const LEGACY = 'sk-legacy-key-000001';

async function plantLegacy(port: KeyVaultPort): Promise<void> {
  const seeding = createKeyStore(port);
  await seeding.put(ID, 'placeholder', 'https://api.example.com');
  const wrapping = (await port.getWrappingKey())!;
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const sealed = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(`caotang:provider-key:${ID}`) },
    wrapping,
    new TextEncoder().encode(LEGACY),
  );
  await port.putEntry(ID, { iv, ciphertext: new Uint8Array(sealed) });
}

async function approvedLegacy() {
  const port = createMemoryVaultPort();
  await plantLegacy(port);
  const store = createKeyStore(port);
  const approved = await store.credentialRevision(ID);
  return { port, store, approved };
}

describe('a chapter approval across a legacy credential reseal', () => {
  it('stays valid after an ordinary read migrates the entry under a new IV', async () => {
    const { store, approved } = await approvedLegacy();
    expect(await store.reveal(ID)).toBe(LEGACY);
    expect(await store.credentialRevision(ID)).toBe(approved);
    expect(await store.revealPayload(ID, approved)).toEqual({ apiKey: LEGACY });
  });

  it('stays valid when two reads migrate the entry concurrently', async () => {
    const { store, approved } = await approvedLegacy();
    await Promise.all([store.reveal(ID), store.reveal(ID), store.revealPayload(ID)]);
    expect(await store.revealPayload(ID, approved)).toEqual({ apiKey: LEGACY });
  });

  it('refuses after the key is edited, even back to the same value', async () => {
    const { store, approved } = await approvedLegacy();
    await store.reveal(ID);
    await store.put(ID, LEGACY, 'https://api.example.com');
    expect(await store.credentialRevision(ID)).not.toBe(approved);
    await expect(store.revealPayload(ID, approved)).rejects.toMatchObject({ name: 'EgressDeniedError' });
  });

  it('refuses after a custom header is added', async () => {
    const { store, approved } = await approvedLegacy();
    await store.reveal(ID);
    await store.putPayload(ID, { apiKey: LEGACY, customHeaders: { 'x-tenant': 'sample-tenant' } }, 'https://api.example.com');
    await expect(store.revealPayload(ID, approved)).rejects.toMatchObject({ name: 'EgressDeniedError' });
  });

  it('refuses after the credential is revoked', async () => {
    const { store, approved } = await approvedLegacy();
    await store.reveal(ID);
    await store.remove(ID);
    await expect(store.revealPayload(ID, approved)).rejects.toMatchObject({ name: 'EgressDeniedError' });
  });

  it('refuses when another tab wrote a changed key after this tab migrated', async () => {
    const { port, store, approved } = await approvedLegacy();
    await store.reveal(ID);
    await createKeyStore(port).put(ID, 'sk-replaced-key-000002', 'https://api.example.com');
    await expect(store.revealPayload(ID, approved)).rejects.toMatchObject({ name: 'EgressDeniedError' });
  });

  it('fails closed in a store that did not perform the migration itself', async () => {
    const { port, store, approved } = await approvedLegacy();
    await store.reveal(ID);
    await expect(createKeyStore(port).revealPayload(ID, approved)).rejects.toMatchObject({ name: 'EgressDeniedError' });
  });
});

describe('a stamped gateway call across a legacy credential reseal', () => {
  it('sends after an ordinary read migrated the approved v1 entry, and refuses after an edit', async () => {
    const port = createMemoryVaultPort();
    const keys = createKeyStore(port);
    const profiles = createProfileStore({ keys });
    const net = new ScriptedFetch().push(() => sseResponse([delta('ok'), finish('stop'), '[DONE]']));
    const gateway = createGateway({ profiles, keys, clock: createManualClock(0), fetch: net.fn, random: () => 0.5, supportsAddressSpace: () => false, loopbackPermission: async () => undefined });
    const profile = await profiles.create({ name: 'Test endpoint', kind: 'endpoint', baseUrl: 'https://a.example/v1', apiKey: 'placeholder', defaultModel: 'model-x' });
    const wrapping = (await port.getWrappingKey())!;
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const sealed = await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(`caotang:provider-key:${profile.id}`) }, wrapping, new TextEncoder().encode(LEGACY));
    await port.putEntry(profile.id, { iv, ciphertext: new Uint8Array(sealed) });
    const route = gateway.resolveRequestRoute({ profileId: profile.id });
    if (route === undefined) throw new Error('no route');
    const approved = { ...route.expected, credentialRevision: await gateway.credentialRevision(profile.id) };

    expect(await keys.reveal(profile.id)).toBe(LEGACY);
    expect(await gateway.credentialRevision(profile.id)).toBe(approved.credentialRevision);
    const sent = await collect(gateway.complete({ ...userMessage('chapter'), turnId: 'chapter', profileId: profile.id, expectedRoute: approved }));
    expect(sent.error).toBeUndefined();
    expect(net.calls).toHaveLength(1);

    await keys.put(profile.id, 'sk-replaced-key-000002', 'https://a.example');
    const refused = await collect(gateway.complete({ ...userMessage('chapter'), turnId: 'edited', profileId: profile.id, expectedRoute: approved }));
    expect(refused.error).toMatchObject({ message: expect.stringContaining('provider credentials changed') });
    expect(net.calls).toHaveLength(1);
  });
});

describe('a legacy reseal racing an edit', () => {
  it('leaves the edit in place and carries no approval over', async () => {
    const port = createMemoryVaultPort();
    await plantLegacy(port);
    const racing: KeyVaultPort = {
      ...port,
      async replaceEntryIf(profileId, current, next) {
        await createKeyStore(port).put(profileId, 'sk-edited-key-000003', 'https://api.example.com');
        return port.replaceEntryIf!(profileId, current, next);
      },
    };
    const store = createKeyStore(racing);
    const approved = await store.credentialRevision(ID);
    expect(await store.reveal(ID)).toBe(LEGACY);
    expect(await store.reveal(ID)).toBe('sk-edited-key-000003');
    expect(await store.credentialRevision(ID)).not.toBe(approved);
    await expect(store.revealPayload(ID, approved)).rejects.toMatchObject({ name: 'EgressDeniedError' });
  });

  it('replaces an IndexedDB entry only while it is still the one that was read', async () => {
    const port = createIndexedDbVaultPort({ factory: new MemoryIndexedDb() });
    const first = { iv: new Uint8Array([1]), ciphertext: new Uint8Array([2]) };
    const second = { iv: new Uint8Array([3]), ciphertext: new Uint8Array([4]) };
    await port.putEntry(ID, first);
    expect(await port.replaceEntryIf!(ID, second, second)).toBe(false);
    expect(await port.replaceEntryIf!(ID, first, second)).toBe(true);
    expect(await port.getEntry(ID)).toEqual(second);
    expect(await port.replaceEntryIf!('prv_MISSING000', first, second)).toBe(false);
  });
});
