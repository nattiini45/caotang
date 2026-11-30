/**
 * A chapter approval binds the opaque revision of a sealed credential entry (provider-gateway §7). Opening a v1 entry rewrites it
 * as v2 under a fresh IV; that migration-only rewrite keeps an approval valid, and any real change still refuses it.
 */

import { describe, expect, it } from 'vitest';
import { createKeyStore, createMemoryVaultPort, type KeyVaultPort } from '../src/index.js';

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
    expect(await store.credentialRevision(ID)).not.toBe(approved);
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
