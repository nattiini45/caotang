/**
 * The sealed provider-key vault — hosted.md §2.4 and §2.5, plan §4.5. Provider keys and the profiles they belong to
 * live under a key derived from the master key under a label no project key uses, so a vault value can never be opened
 * as a file and the reverse. Plaintext keys never leave the browser unsealed: the server stores one opaque object per
 * account and cannot tell which profiles exist.
 *
 * Two seals, for two different mistakes. The outer seal binds the whole vault to the account and the version the server
 * holds, so a replayed or moved vault fails to open. Each profile's entry carries its own seal bound to the account, the
 * profile id and the endpoint origin, so a key cannot be read as another profile's, or as the same provider at another
 * address — a bug or an altered manifest inside the page fails the same way an altered byte does.
 */
import { KEY_BYTES, NONCE_BYTES, TAG_BYTES, aeadOpen, aeadOpenWith, aeadSeal, aeadSealWith, associatedData } from './aead.js';
import { buf, type RandomBytes } from './bytes.js';
import { CryptoError } from './errors.js';
import { deriveVaultKey, type SecretKey } from './keys.js';
import { paddedLength } from './seal.js';

/** The vault's own format byte, so a vault value is refused by the file and manifest readers and the reverse. */
export const VAULT_FORMAT_TAG = 2;

/**
 * The format byte of the vault container as the server holds it: the container framed and padded to the file buckets
 * ({@link paddedLength}), so its size moves only when it crosses a bucket. A container sealed under
 * {@link VAULT_FORMAT_TAG} predates the padding and still opens unpadded.
 */
export const VAULT_CONTAINER_FORMAT_TAG = 3;

/** The largest sealed vault the account server stores (sync-server.md), so the top bucket stops there. */
export const MAX_SEALED_VAULT_BYTES = 64 * 1024;
const MAX_FRAMED = MAX_SEALED_VAULT_BYTES - 1 - NONCE_BYTES - TAG_BYTES;
const FRAME_BYTES = 4;

/** The file bucket, except that the bucket past the server's cap is cut to exactly the cap. */
function vaultPaddedLength(framed: number): number {
  return Math.min(paddedLength(framed), Math.max(MAX_FRAMED, framed));
}

function padVault(entries: Uint8Array): Uint8Array {
  const framed = FRAME_BYTES + entries.length;
  if (framed > MAX_FRAMED) throw new CryptoError('invalid-argument', `a sealed vault is at most ${MAX_SEALED_VAULT_BYTES} bytes`);
  const out = new Uint8Array(vaultPaddedLength(framed));
  new DataView(out.buffer).setUint32(0, entries.length);
  out.set(entries, FRAME_BYTES);
  return out;
}

function unpadVault(framed: Uint8Array): Uint8Array {
  if (framed.length < FRAME_BYTES) throw new CryptoError('bad-format', 'the sealed frame is too short');
  const length = new DataView(framed.buffer, framed.byteOffset, framed.byteLength).getUint32(0);
  if (FRAME_BYTES + length > framed.length || vaultPaddedLength(FRAME_BYTES + length) !== framed.length) {
    throw new CryptoError('bad-format', 'the sealed frame is not padded to its bucket');
  }
  return framed.slice(FRAME_BYTES, FRAME_BYTES + length);
}

/** What the whole vault is bound to: the account, and the version the server holds it at. */
export interface VaultContext {
  readonly accountId: string;
  readonly version: number;
}

/** What one profile's entry is bound to: the account, the profile, and the endpoint it may be sent to. */
export interface VaultEntryContext {
  readonly accountId: string;
  readonly profileId: string;
  readonly origin: string;
}

function vaultAd(ctx: VaultContext): Uint8Array {
  if (!Number.isSafeInteger(ctx.version) || ctx.version < 1) {
    throw new CryptoError('invalid-argument', `a vault version is a positive integer, not ${ctx.version}`);
  }
  return associatedData('caotang/v1/vault', ctx.accountId, ctx.version);
}

function entryAd(ctx: VaultEntryContext): Uint8Array {
  return associatedData('caotang/v1/vault-entry', ctx.accountId, ctx.profileId, ctx.origin);
}

/** Seals one profile's key material under the vault key. */
export async function sealVaultEntry(master: SecretKey, ctx: VaultEntryContext, entry: Uint8Array, random?: RandomBytes): Promise<Uint8Array> {
  return aeadSeal(await deriveVaultKey(master), entryAd(ctx), entry, random, VAULT_FORMAT_TAG);
}

/** Refuses an entry sealed for another account, another profile or another origin, and any altered byte. */
export async function openVaultEntry(master: SecretKey, ctx: VaultEntryContext, sealed: Uint8Array): Promise<Uint8Array> {
  return aeadOpen(await deriveVaultKey(master), entryAd(ctx), sealed, VAULT_FORMAT_TAG);
}

/**
 * Seals the vault itself at one version. `entries` is the caller's own layout of already sealed profile entries; the
 * vault key never sees a plaintext provider key.
 */
export async function sealVault(master: SecretKey, ctx: VaultContext, entries: Uint8Array, random?: RandomBytes): Promise<Uint8Array> {
  return aeadSeal(await deriveVaultKey(master), vaultAd(ctx), padVault(entries), random, VAULT_CONTAINER_FORMAT_TAG);
}

/** Refuses a vault from another account or another version, and any altered byte. */
export async function openVault(master: SecretKey, ctx: VaultContext, sealed: Uint8Array): Promise<Uint8Array> {
  const key = await deriveVaultKey(master);
  if (sealed[0] === VAULT_FORMAT_TAG) return aeadOpen(key, vaultAd(ctx), sealed, VAULT_FORMAT_TAG);
  return unpadVault(await aeadOpen(key, vaultAd(ctx), sealed, VAULT_CONTAINER_FORMAT_TAG));
}

/** What the server stores for a vault of this many plaintext bytes: the bucket its framed length pads to, sealed. */
export function sealedVaultLength(plaintextLength: number): number {
  return 1 + NONCE_BYTES + vaultPaddedLength(FRAME_BYTES + plaintextLength) + TAG_BYTES;
}

/**
 * The vault key as a non-extractable AES-GCM key. A host that holds the master key can derive it once and hand this over,
 * so the code that seals and opens the vault — another frame, say — never holds the master key or the vault key's bytes.
 * `crypto.subtle.exportKey` on the result throws.
 */
export async function importVaultKey(master: SecretKey): Promise<CryptoKey> {
  const raw = await deriveVaultKey(master);
  if (raw.length !== KEY_BYTES) throw new CryptoError('invalid-argument', `an AES-256 key is ${KEY_BYTES} bytes, not ${raw.length}`);
  return globalThis.crypto.subtle.importKey('raw', buf(raw), 'AES-GCM', false, ['encrypt', 'decrypt']);
}

/** {@link sealVaultEntry} for a host holding the imported key rather than the master key. */
export async function sealVaultEntryWith(key: CryptoKey, ctx: VaultEntryContext, entry: Uint8Array, random?: RandomBytes): Promise<Uint8Array> {
  return aeadSealWith(key, entryAd(ctx), entry, random, VAULT_FORMAT_TAG);
}

export async function openVaultEntryWith(key: CryptoKey, ctx: VaultEntryContext, sealed: Uint8Array): Promise<Uint8Array> {
  return aeadOpenWith(key, entryAd(ctx), sealed, VAULT_FORMAT_TAG);
}

export async function sealVaultWith(key: CryptoKey, ctx: VaultContext, entries: Uint8Array, random?: RandomBytes): Promise<Uint8Array> {
  return aeadSealWith(key, vaultAd(ctx), padVault(entries), random, VAULT_CONTAINER_FORMAT_TAG);
}

export async function openVaultWith(key: CryptoKey, ctx: VaultContext, sealed: Uint8Array): Promise<Uint8Array> {
  if (sealed[0] === VAULT_FORMAT_TAG) return aeadOpenWith(key, vaultAd(ctx), sealed, VAULT_FORMAT_TAG);
  return unpadVault(await aeadOpenWith(key, vaultAd(ctx), sealed, VAULT_CONTAINER_FORMAT_TAG));
}
