/**
 * Remember this device (P8) — [hosted.md §2](../../../docs/architecture/hosted.md), plan §4.4. After the first
 * passphrase unlock the master key is wrapped under a non-extractable WebCrypto key kept on the device, so the
 * passphrase is needed once per device. The wrapping key never leaves as bytes; script in the page can use it
 * while the app is open, the same limit as the provider-key vault. The storage is a port; the browser binds it
 * to IndexedDB. Signing out everywhere revokes the session, and {@link forgetDevice} removes the wrapping key.
 *
 * The wrap is bound to the account it was made for, so a store that returns another account's row fails to open.
 */
import { KEY_BYTES, NONCE_BYTES, TAG_BYTES, associatedData } from './aead.js';
import { buf, concat, systemRandom, type RandomBytes } from './bytes.js';
import { CryptoError } from './errors.js';
import { SecretKey } from './keys.js';

/** The first byte of a remembered wrap; a wrap without it predates the account binding and is forgotten. */
const DEVICE_WRAP_FORMAT_TAG = 1;

const rememberAd = (accountId: string): Uint8Array => associatedData('caotang/v1/remember-device', accountId);

/** The non-extractable wrapping key and the master key sealed under it, as the device keeps them. */
export interface DeviceWrapRecord {
  readonly key: CryptoKey;
  /** format(1) ‖ nonce(12) ‖ ciphertext ‖ tag(16). */
  readonly wrapped: Uint8Array;
}

/** Where the device keeps its wrapping key. The browser implements this over IndexedDB. */
export interface DeviceWrapStore {
  load(): Promise<DeviceWrapRecord | null>;
  save(record: DeviceWrapRecord): Promise<void>;
  clear(): Promise<void>;
}

/** Wraps the master key for one account under a fresh non-extractable device key and stores it. */
export async function rememberDevice(master: SecretKey, accountId: string, store: DeviceWrapStore, random: RandomBytes = systemRandom): Promise<void> {
  if (master.role !== 'master') throw new CryptoError('invalid-argument', 'remember-device wraps the master key');
  const ad = rememberAd(accountId);
  const key = await globalThis.crypto.subtle.generateKey({ name: 'AES-GCM', length: KEY_BYTES * 8 }, false, ['encrypt', 'decrypt']);
  const nonce = random(NONCE_BYTES);
  if (nonce.length !== NONCE_BYTES) throw new CryptoError('invalid-argument', 'the nonce source returned the wrong length');
  const sealed = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: buf(nonce), additionalData: buf(ad), tagLength: TAG_BYTES * 8 },
    key,
    buf(master.export()),
  );
  await store.save({ key, wrapped: concat(Uint8Array.of(DEVICE_WRAP_FORMAT_TAG), nonce, new Uint8Array(sealed)) });
}

/**
 * Returns the master key the device remembers for this account, or null when it remembers none. A wrap made before
 * the account binding (no format byte, so exactly nonce ‖ key ‖ tag long) is cleared and reads as none, so the next
 * unlock asks for the passphrase once and remembers the device again.
 */
export async function unlockRememberedDevice(store: DeviceWrapStore, accountId: string): Promise<SecretKey | null> {
  const ad = rememberAd(accountId);
  const record = await store.load();
  if (record === null) return null;
  const { key, wrapped } = record;
  if (wrapped.length === NONCE_BYTES + KEY_BYTES + TAG_BYTES) {
    await store.clear();
    return null;
  }
  if (wrapped.length < 1 + NONCE_BYTES + TAG_BYTES) throw new CryptoError('bad-format', 'the remembered key is too short');
  if (wrapped[0] !== DEVICE_WRAP_FORMAT_TAG) throw new CryptoError('bad-format', `unknown remembered key format ${wrapped[0]}`);
  const nonce = wrapped.subarray(1, 1 + NONCE_BYTES);
  const body = wrapped.subarray(1 + NONCE_BYTES);
  try {
    const plain = await globalThis.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: buf(nonce), additionalData: buf(ad), tagLength: TAG_BYTES * 8 },
      key,
      buf(body),
    );
    return new SecretKey('master', new Uint8Array(plain));
  } catch {
    throw new CryptoError('unauthentic', 'the remembered key did not authenticate');
  }
}

/** Removes the device's wrapping key; the next unlock needs the passphrase again. */
export async function forgetDevice(store: DeviceWrapStore): Promise<void> {
  await store.clear();
}
