/**
 * Remember this device (P8): the master key wrapped under a non-extractable device key. The store is a port, so
 * these tests bind it to memory; the browser binds it to IndexedDB. The wrapping key must never be extractable.
 */
import { describe, expect, it } from 'vitest';
import {
  CryptoError,
  SecretKey,
  forgetDevice,
  rememberDevice,
  unlockRememberedDevice,
  type DeviceWrapRecord,
  type DeviceWrapStore,
} from '../src/index.js';

class MemoryStore implements DeviceWrapStore {
  record: DeviceWrapRecord | null = null;
  async load(): Promise<DeviceWrapRecord | null> {
    return this.record;
  }
  async save(record: DeviceWrapRecord): Promise<void> {
    this.record = record;
  }
  async clear(): Promise<void> {
    this.record = null;
  }
}

const account = '00000000-0000-4000-8000-000000000001';
const master = (): SecretKey => new SecretKey('master', Uint8Array.from({ length: 32 }, (_, i) => i));

describe('remember this device', () => {
  it('wraps the master key and unlocks back to the same bytes', async () => {
    const store = new MemoryStore();
    const key = master();
    await rememberDevice(key, account, store);
    const unlocked = await unlockRememberedDevice(store, account);
    expect(unlocked?.export()).toEqual(key.export());
    expect(unlocked?.role).toBe('master');
  });

  it('keeps the wrapping key non-extractable, usable only to encrypt and decrypt', async () => {
    const store = new MemoryStore();
    await rememberDevice(master(), account, store);
    const wrapping = store.record!.key;
    expect(wrapping.extractable).toBe(false);
    expect(wrapping.type).toBe('secret');
    expect([...wrapping.usages].sort()).toEqual(['decrypt', 'encrypt']);
    expect(store.record!.wrapped).toHaveLength(1 + 12 + 32 + 16);
  });

  it('returns null when the device remembers nothing, and after forgetting', async () => {
    const store = new MemoryStore();
    expect(await unlockRememberedDevice(store, account)).toBeNull();
    await rememberDevice(master(), account, store);
    await forgetDevice(store);
    expect(store.record).toBeNull();
    expect(await unlockRememberedDevice(store, account)).toBeNull();
  });

  it('refuses a tampered wrap and a truncated one', async () => {
    const store = new MemoryStore();
    await rememberDevice(master(), account, store);
    const wrapped = store.record!.wrapped.slice();
    wrapped[wrapped.length - 1] = (wrapped[wrapped.length - 1] ?? 0) ^ 1;
    store.record = { key: store.record!.key, wrapped };
    await expect(unlockRememberedDevice(store, account)).rejects.toBeInstanceOf(CryptoError);
    store.record = { key: store.record!.key, wrapped: new Uint8Array(4) };
    await expect(unlockRememberedDevice(store, account)).rejects.toThrow(/short/);
  });

  it('binds the wrap to the account, so another account\'s row does not open', async () => {
    const store = new MemoryStore();
    await rememberDevice(master(), account, store);
    expect(store.record!.wrapped[0]).toBe(1);
    await expect(unlockRememberedDevice(store, '00000000-0000-4000-8000-000000000002')).rejects.toMatchObject({ code: 'unauthentic' });
    expect((await unlockRememberedDevice(store, account))?.export()).toEqual(master().export());
    await expect(rememberDevice(master(), 'a\0b', store)).rejects.toMatchObject({ code: 'invalid-argument' });
  });

  it('forgets a wrap made before the account binding, so the next unlock asks for the passphrase', async () => {
    const store = new MemoryStore();
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    const nonce = new Uint8Array(12).fill(7);
    const body = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, additionalData: new TextEncoder().encode('caotang/v1/remember-device') }, key, master().export().slice()));
    const wrapped = new Uint8Array(12 + body.length);
    wrapped.set(nonce);
    wrapped.set(body, 12);
    store.record = { key, wrapped };
    expect(await unlockRememberedDevice(store, account)).toBeNull();
    expect(store.record).toBeNull();
  });

  it('refuses to wrap a key that is not the master key', async () => {
    const store = new MemoryStore();
    await expect(rememberDevice(new SecretKey('project', new Uint8Array(32)), account, store)).rejects.toBeInstanceOf(CryptoError);
  });

  it('uses a fresh wrapping key each time', async () => {
    const a = new MemoryStore();
    const b = new MemoryStore();
    const key = master();
    await rememberDevice(key, account, a);
    await rememberDevice(key, account, b);
    expect(a.record!.wrapped).not.toEqual(b.record!.wrapped);
    expect((await unlockRememberedDevice(a, account))?.export()).toEqual(key.export());
    expect((await unlockRememberedDevice(b, account))?.export()).toEqual(key.export());
  });
});