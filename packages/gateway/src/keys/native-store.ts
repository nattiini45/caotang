/**
 * The key store of a host that keeps the keys itself — the desktop app's main process holding them in the operating
 * system's keychain ([desktop.md §The keychain](../../../docs/architecture/desktop.md#the-keychain-404)).
 *
 * It answers the same {@link KeyStore} the browser's store does, and one thing differently, on purpose: nothing it returns
 * is a secret. `reveal` answers the *handle* of a stored key, and the adapter puts that handle where the key would go; the
 * host swaps it for the secret at the last moment, once it has checked that the address is one this key belongs to
 * ([native-egress.ts](../native-egress.ts)). So the page can make a call with a key and never learn what the key is: a
 * script in the page can *use* a stored key while the app is open, and cannot take it away.
 *
 * The payload the writer typed — a key, and a generic endpoint's extra headers — is stored whole by the host. The extra
 * header *values* come back to the page, because the writer typed them here and the form shows them; the key does not. An entry
 * that holds no key at all — a generic profile that authenticates with its own headers alone — answers with that empty key
 * rather than with a handle, since a handle names a secret there is none of (#868).
 */

import { keyHandle } from '../native-egress.js';
import type { KeyStore } from './key-store.js';
import type { OsKeyVault } from './os-vault.js';

/**
 * What the host's vault does: the keychain's own methods that the main process must offer for the page to have a key store at
 * all. The host's own reads of a secret (`read`, `readFor`) and of where a key belongs are not here, because they happen inside
 * the host, where no page can ask for them. `putHeaders` is what a headers-only edit uses: the page hands back the payload it was
 * given, whose key is the handle, and sealing that handle over the real key would destroy it (the handle names a secret).
 */
export type NativeKeyVault = Pick<
  OsKeyVault,
  'available' | 'put' | 'putReplacement' | 'putHeaders' | 'headers' | 'keyState' | 'revision' | 'has' | 'remove' | 'restore'
>;

/** What `reveal` answers for a stored key: a handle, never the key. */
export function nativeKeyStore(vault: NativeKeyVault): KeyStore {
  /**
   * The key a page is answered with, or undefined for an id that holds nothing. A headers-only entry holds an empty key, and that
   * is the key it answers with (#868): a handle names a secret, and there is none, so a caller would put that handle in a request
   * for the host to swap for nothing.
   */
  const shownKey = async (id: string): Promise<string | undefined> => {
    const state = await vault.keyState(id);
    return state === 'none' ? undefined : state === 'empty' ? '' : keyHandle(id);
  };

  return {
    async put(id, apiKey, origin) {
      // A handle names a stored key; it is not one. Sealing it would replace the secret with its own name, which nothing can open.
      if (apiKey === keyHandle(id)) throw new Error('A key handle is not a secret. This store keeps the key itself, so it cannot be set from what it returned.');
      await vault.put(id, { apiKey }, origin);
    },

    async putPayload(id, payload, origin) {
      // Reading a payload and writing it back is how an edit that touches only the headers arrives: its key is this store's own
      // handle. The stored secret stays, and only the headers move (native-key-store.test.ts, #863). A headers-only entry comes
      // back with its empty key instead, and storing that payload again keeps the entry and its headers (#868).
      if (payload.apiKey === keyHandle(id)) {
        await vault.putHeaders(id, payload.customHeaders ?? {});
        return;
      }
      await vault.put(id, payload, origin);
    },

    async putPayloadForNewOrigin(id, payload, origin) {
      // Moving an id to a new address needs a secret the writer typed for it. A handle names the secret already stored, so the
      // stored key has no new address to move to, and sealing the handle would destroy it.
      if (payload.apiKey === keyHandle(id)) throw new Error('A key handle is not a secret. Enter the key again for the new endpoint.');
      await vault.putReplacement(id, payload, origin);
    },

    reveal: shownKey,

    async revealPayload(id, expectedRevision) {
      if (expectedRevision !== undefined && await vault.revision(id) !== expectedRevision) {
        throw new Error('The approved provider credentials changed. This attempt was not sent.');
      }
      const apiKey = await shownKey(id);
      if (apiKey === undefined) return undefined;
      const headers = await vault.headers(id);
      if (headers === undefined) return undefined;
      return { apiKey, ...(Object.keys(headers).length === 0 ? {} : { customHeaders: headers }) };
    },

    credentialRevision: (id) => vault.revision(id),
    has: (id) => vault.has(id),
    remove: (id) => vault.remove(id),
    restore: (id) => vault.restore(id),
  };
}
